#!/usr/bin/env node
/**
 * Dividends of US shares and funds from two sources: paid, announced, and the one that leaves the price today.
 *
 * Usage (from the repo, after npm run build):
 *   node scripts/dividends.mjs MCD VALE SPY:etf [--json out.json] [--closes closes.json]
 *
 * Sources:
 *   yahoo   amounts by ex-date for the last fourteen months. A new one appears a day or more after its ex-date.
 *   nasdaq  amounts, ex-dates and payment dates, the announced ones included, only of what is listed on Nasdaq.
 *   On the ex-date itself both lower the previous close by the amount. That cut, against the price it did close at, is the only
 *   same-day source for shares of the New York exchange, and it is counted under the name of whoever shows it.
 *
 * --closes takes the file that closes.mjs writes, to spare its requests; without it the closes are asked for here.
 * --json writes {t, d: {SYMBOL: [[ex-date, {source: dollars}, payment date | null], ... newest first]}, sig: {SYMBOL: [ex-date,
 * dollars | null]}, fallas}. Amounts are per share, before taxes. Foreign companies pay in their own currency: the sources convert
 * it on different days and may differ by 5%. sig is an estimate (see expected) for what has no announced date.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closes } from "./closes.mjs";

const DAY = 864e5, MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const num = (x) => { const v = Number(String(x ?? "").replace(/[$,+\s]/g, "")); return String(x ?? "").trim() && Number.isFinite(v) ? v : null; };
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const usDate = (s) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s ?? ""); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const each = async (list, n, f) => { const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await f(q.shift()); })); };

/** [date, previous close as adjusted by Nasdaq] of the session that its quote page describes, from the change it shows. After hours the
 * session is in the secondary block ("Closed at ..."); a price before the opening bell or after the closing one says nothing. */
export function quoted(data) {
  for (const x of [data?.secondaryData, data?.primaryData]) {
    const m = /^(Closed at )?([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ([AP])M ET$/.exec(x?.lastTradeTimestamp ?? ""), p = num(x?.lastSalePrice), ch = num(x?.netChange);
    if (!m || !(p > 0) || ch === null) continue;
    const at = ((Number(m[5]) % 12) + (m[7] === "P" ? 12 : 0)) * 60 + Number(m[6]);
    if (m[1] || (at >= 570 && at < 960)) return [`${m[4]}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, "0")}-${m[3].padStart(2, "0")}`, p - ch];
  }
  return null;
}

/** The dividend that left the price on a session: what it closed at the session before, minus the previous close as adjusted.
 * null when there is none, or when the gap is that of a split. */
export function cut(closed, adjusted) {
  const x = closed - adjusted;
  return closed > 0 && adjusted > 0 && x >= 0.005 && x > closed * 2e-4 && x < closed * 0.25 ? Math.round(x * 1e4) / 1e4 : null;
}

/** Next ex-date of a regular payer, guessed from the calendar of a year ago, or null when it does not keep one. rows: [[ex-date, dollars], ...]
 * of the last two years. Over ten years of 56 symbols it gave a date 1,013 times out of 1,228, within 7 days in 95% of them. */
export function expected(rows, today) {
  const now = Date.parse(today), days = rows.map((r) => Date.parse(r[0])).sort((a, b) => a - b), near = (t, n) => days.some((d) => Math.abs(d - t) <= n * DAY);
  const recent = days.filter((d) => d > now - 350 * DAY); // those whose payment of the year before is still in sight
  if (!recent.length || !recent.every((d) => near(d - 364 * DAY, 7))) return null;
  const next = days.filter((d) => d > now - 385 * DAY).map((d) => d + 364 * DAY).find((t) => t > now && !near(t, 21)); // not the one just paid
  if (!next) return null;
  const [a, b] = [...rows].sort((x, y) => (x[0] < y[0] ? 1 : -1)).map((r) => r[1]);
  return [iso(next), b && Math.abs(a / b - 1) <= 0.25 ? a : null]; // an amount that changes a lot is not guessed
}

/** list: [[SYMBOL, "etf"?], ...]; seen: {SYMBOL: {DATE: {c}}}, the closes of the last days. */
export async function dividends(list, seen) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let httpGet;
  for (const up of ["../../../dist", "../../../../dist"]) { try { ({ httpGet } = await import(pathToFileURL(path.resolve(here, up, "services/http.js")).href)); break; } catch { /* try the next location */ } }
  if (!httpGet) throw new Error("dist/ not found: run npm run build in the repo first.");
  const today = iso(Date.now()), sig = {}, q = seen ?? (await closes(list, { since: iso(Date.now() - 10 * DAY) })).q, out = {}, fallas = {};
  const sessions = [...new Set(Object.values(q).flatMap(Object.keys))].sort(), before = (d) => sessions.filter((x) => x < d).at(-1);
  const add = (k, ex, src, usd, pay) => { if (!ex || !(usd > 0)) return; const r = ((out[k] ??= {})[ex] ??= [ex, {}, null]); r[1][src] ??= usd; r[2] ??= pay ?? null; };
  const fail = (src, k, e) => { (fallas[src] ??= []).push(`${k}: ${String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 80)}`); };
  const leaves = (k, src, at) => { const b = at && q[k]?.[before(at[0])], x = b && cut(b.c, at[1]); if (x) add(k, at[0], src, x); };
  await each(list, 8, async ([k, kind]) => {
    try {
      const chart = async (range) => (await httpGet("yahoo", `/v8/finance/chart/${encodeURIComponent(k)}?range=${range}&interval=1d&events=div`)).chart.result[0];
      const [past, last] = await Promise.all([chart("2y"), chart("1d")]), off = past.meta.gmtoffset ?? 0, from = iso(Date.now() - 430 * DAY);
      const paid = Object.values(past.events?.dividends ?? {}).map((e) => [iso((e.date + off) * 1000), e.amount]), next = expected(paid, today);
      for (const [ex, usd] of paid) if (ex >= from) add(k, ex, "yahoo", usd);
      if (next) sig[k] = next;
      leaves(k, "yahoo", last.meta.chartPreviousClose > 0 && [iso((last.meta.regularMarketTime + off) * 1000), last.meta.chartPreviousClose]);
    } catch (e) { fail("yahoo", k, e); }
  });
  await each(list, 6, async ([k, kind]) => {
    try {
      const s = k.replace("-", "."), cls = kind === "etf" ? "etf" : "stocks";
      const [hist, info] = await Promise.all([httpGet("nasdaq", `/api/quote/${s}/dividends?assetclass=${cls}`), httpGet("nasdaq", `/api/quote/${s}/info?assetclass=${cls}`)]), from = iso(Date.now() - 430 * DAY);
      for (const r of hist.data?.dividends?.rows ?? []) if (usDate(r.exOrEffDate) >= from) add(k, usDate(r.exOrEffDate), "nasdaq", num(r.amount), usDate(r.paymentDate));
      leaves(k, "nasdaq", quoted(info.data));
    } catch (e) { fail("nasdaq", k, e); }
  });
  for (const k of Object.keys(sig)) if (Object.keys(out[k] ?? {}).some((ex) => ex > today)) delete sig[k]; // announced
  return { t: new Date().toISOString(), sig, d: Object.fromEntries(Object.entries(out).map(([k, days]) => [k, Object.values(days).sort((a, b) => (a[0] < b[0] ? 1 : -1))])), fallas };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const file = opt("--json"), given = opt("--closes"), list = args.map((a) => a.split(":"));
  if (!list.length) { console.error("Usage: node dividends.mjs SYM[:etf]... [--json FILE] [--closes FILE]"); process.exit(1); }
  const r = await dividends(list, given ? JSON.parse(fs.readFileSync(given, "utf8")).q : undefined);
  if (file) fs.writeFileSync(file, JSON.stringify(r));
  const today = iso(Date.now()), near = iso(Date.now() - 21 * DAY);
  for (const [k] of list) {
    const rows = (r.d[k] ?? []).filter(([ex]) => ex >= near);
    if (rows.length) console.log(`${k.padEnd(8)} ${rows.map(([ex, s, pay]) => `${ex}${ex > today ? " (anunciado)" : ""} ${Object.entries(s).map(([n, x]) => `${n} ${+x.toFixed(4)}`).join(", ")}${pay ? `, paga ${pay}` : ""}`).join(" | ")}`);
  }
  if (Object.keys(r.fallas).length) console.log("No respondieron:", JSON.stringify(r.fallas).slice(0, 400));
  process.exit(0);
}
