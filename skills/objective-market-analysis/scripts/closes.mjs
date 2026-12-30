#!/usr/bin/env node
/**
 * Closing prices from several independent sources, and whether they agree: no figure should rest on one provider.
 *
 * Usage (from the repo, after npm run build):
 *   node scripts/closes.mjs NVDA XBI:etf ^NDX ^VIX MXN=X ALPEKA.MX
 *   node scripts/closes.mjs NVDA KO --since 2026-12-01 --json out.json [--extra other.json] [--no-yahoo]
 *
 * Sources:
 *   yahoo    every symbol. For MXN=X, the hourly price when New York closes, 16:00 or 13:00 (two years and a half): its daily "close" is that of
 *            the day before since 2018, and its dates are a day off in summer. Do not use it.
 *   nasdaq   US shares and funds (":etf" after the symbol saves a request); ^NDX, ^SOX and ^IXIC. Its history has the day some hours
 *            later, and its page of an index can show a price of mid-session under the day's date: until then it counts only when it
 *            is the very same close that another source gives (sameClose).
 *   fed      FRED's copies of the official series: ^GSPC, ^NDX, ^IXIC, ^DJI, ^N225, Cboe's ^VIX, ^VXN and ^VIX3M, ^TNX and the
 *            dollar at noon. A day late; the dollar, once a week.
 *   tesoro   ^TNX (US Treasury).   banxico, bce   MXN=X, fixed at noon in Mexico and early in the afternoon in Frankfurt.
 *   bmv      .MX symbols: the closing price that the Mexican exchange publishes, for the latest session. Yahoo's quote repeats it (averaged).
 * --extra adds closes found elsewhere (a connector, a page, an earlier run): {"eodhd": {"KO": {"2026-12-22": 93.28}}}. What a
 * source answers now replaces what --extra says of it on the same day.
 * EODHD's daily closes are its own, except those of some indices (the Kospi), which it takes from Yahoo and are left out (independent);
 * its live price is a copy of Yahoo's too and confirms nothing.
 * Do not add sources whose rules or servers refuse automatic reading: Stooq, CNBC, Cboe, Naver, Google News.
 *
 * The central banks fix the dollar at other hours of the day, so each is compared with the market price of its own hour (h).
 *
 * --json writes {t, q: {SYMBOL: {DATE: {c, ok, no, s, h?}}}, fallas}: s = {source: close}, ok = the sources that agree, no = those
 * that do not, c = the close to use (see settle). A price seen during the session or after hours is not a close and is left out.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "), DAY = 864e5;
const NASDAQ_INDEX = { "^NDX": "NDX", "^SOX": "SOX", "^IXIC": "COMP" };
const FRED = [{ "^GSPC": "SP500", "^NDX": "NASDAQ100", "^IXIC": "NASDAQCOM", "^DJI": "DJIA", "^VIX": "VIXCLS", "^VXN": "VXNCLS", "^VIX3M": "VXVCLS", "^N225": "NIKKEI225" },
  { "^TNX": "DGS10", "MXN=X": "DEXMXUS" }]; // one request per group: FRED only joins series of the same kind
const OFFICIAL = { "^VIX": "fed", "^VXN": "fed", "^VIX3M": "fed" }; // Cboe's own closes; Yahoo has frozen and wrong days there
const FIXING = { fed: [12, "America/New_York"], banxico: [12, "America/Mexico_City"], bce: [14, "Europe/Berlin"] }; // hour of each official dollar
export const RANK = ["yahoo", "nasdaq", "bmv", "fed", "tesoro", "eodhd", "fmp", "google", "banxico", "bce"];

const num = (x) => { const v = Number(String(x ?? "").replace(/[$,%\s]/g, "")); return Number.isFinite(v) && v > 0 ? v : null; };
const isUs = (k) => /^[A-Z][A-Z-]*$/.test(k);
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** Largest relative gap between two closes that count as the same. */
export function tolerance(k) {
  if (k === "MXN=X") return 0.004;
  if (k === "^TNX" || OFFICIAL[k]) return 0.012; // two measures of the 10-year yield; settlement minutes of volatility
  if (k.endsWith(".MX")) return 0.01; // the Mexican exchange averages the last ten minutes; the others keep the last trade
  return k.startsWith("^") ? 0.002 : 0.003;
}

/** {c, ok, no} from {source: close}. The largest group of sources that agree wins; on a tie Yahoo's group stays, because the
 * rest of its history is the one in use, and `no` says that somebody disagrees. Official series, and the Mexican exchange for its
 * own shares, decide on their own.
 * h = {source: the market price at the hour of that source's fixing}; without it, another hour is worth 1.2% of the dollar. */
export function settle(k, s, h = {}) {
  const names = Object.keys(s).sort((a, b) => (RANK.indexOf(a) + 1 || 99) - (RANK.indexOf(b) + 1 || 99));
  const same = (a, b) => {
    const [x, y] = [a, b].map((n) => (FIXING[n] && k === "MXN=X" ? h[n] && s.yahoo && (s[n] / h[n]) * s.yahoo : s[n])); // moved to 16:00
    return x && y ? Math.abs(x / y - 1) <= tolerance(k) : Math.abs(s[a] / s[b] - 1) <= 0.012;
  };
  const groups = names.map((a) => names.filter((b) => same(a, b)));
  const own = k.endsWith(".MX") ? "bmv" : OFFICIAL[k], boss = own in s ? own : null; // the exchange that computes or trades it
  const ok = boss ? groups[names.indexOf(boss)] : groups.reduce((best, g) => (g.length > best.length ? g : best), []);
  return { c: s[boss ?? ok[0]], ok, no: names.filter((n) => !ok.includes(n)) };
}

/** The date of a price that Nasdaq labels as a close: "Closed at Dec 22, 2026 4:00 PM ET". Any other label is a trade. */
export function closeDate(stamp) {
  const m = /^Closed at ([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) \d{1,2}:\d{2} [AP]M ET$/.exec(stamp ?? "");
  return m ? `${m[3]}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
}

/** Hour of New York at which a session ends: 13 on the day after Thanksgiving and on the eves of Independence Day and Christmas that
 * fall from Monday to Thursday (on a Friday, that eve is the holiday itself). */
export function closingHour(d) {
  const [, m, day] = d.split("-").map(Number), week = new Date(`${d}T12:00:00Z`).getUTCDay();
  return (((m === 7 && day === 3) || (m === 12 && day === 24)) && week > 0 && week < 5) || (m === 11 && week === 5 && day >= 23 && day <= 29) ? 13 : 16;
}

/** The date with which such a label begins, "Dec 24, 2026". */
const dayOf = (stamp) => { const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/.exec(stamp ?? ""); return m ? `${m[3]}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };

/** Index pages {SYMBOL: [date, price]} that repeat a close another source already gives: {SYMBOL: {date: price}}. Any other price may be
 * one of mid-session, so it neither confirms nor contradicts. */
export function sameClose(px, pages) {
  const others = Object.entries(px).filter(([src]) => src !== "nasdaq").map(([, all]) => all);
  return Object.fromEntries(Object.entries(pages).filter(([k, [d, p]]) => !px.nasdaq?.[k]?.[d] && others.some((all) => Math.abs(p / all[k]?.[d] - 1) <= 5e-5)).map(([k, [d, p]]) => [k, { [d]: p }]));
}

/** Hours of today's session in Yahoo's chart, {start, end} in seconds. For Yahoo Seoul still ends at 15:00; since 2016 it ends at 15:30. */
export function hoursOf(meta) {
  const { start = 0, end = 0 } = meta?.currentTradingPeriod?.regular ?? {};
  return { start, end: meta?.exchangeTimezoneName === "Asia/Seoul" && end ? Math.max(end, start + 6.5 * 3600) : end };
}
/** Some exchanges' quotes come up to 20 minutes late (Seoul, Taipei, Mexico, Cboe's indices): right after the bell Yahoo's last price is
 * still one from before it, and not the close. meta: that of its chart; now: in seconds. */
export function lagging(meta, now) {
  const { end } = hoursOf(meta);
  return end > 0 && now >= end && now < end + 25 * 60 && !(meta.regularMarketTime >= end - 60);
}

/** Mexico's closing price averages the last ten minutes. Yahoo's quote carries it, after the bell and as the previous close until the
 * next one, while its daily bars keep the last trade. meta: that of a one-day chart; bars: {date: close}. Returns {date: price}. */
export function averaged(meta, bars, now) {
  const day = (t) => iso((t + (meta.gmtoffset ?? 0)) * 1000), d = meta.regularMarketTime ? day(meta.regularMarketTime) : "", { start, end } = hoursOf(meta);
  const before = Object.keys(bars).filter((x) => x < d).sort().at(-1), over = now >= end ? !lagging(meta, now) : d < day(start), out = {};
  const keep = (x, p) => { if (p > 0 && (bars[x] ? Math.abs(p / bars[x] - 1) <= tolerance(".MX") : x === d)) out[x] = p; };
  if (before) keep(before, meta.chartPreviousClose);
  if (d && over) keep(d, meta.regularMarketPrice);
  return out;
}

const clocks = {};
/** Instant of an hour of the day in a time zone. */
export function instant(d, hour, zone) {
  const f = (clocks[zone] ??= new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "2-digit" })), t = Date.parse(`${d}T12:00:00Z`);
  return t + (hour - 12) * 36e5 - (((Number(f.format(t)) - 12 + 36) % 24) - 12) * 36e5;
}

/** Runs one job per item, a few at a time. */
async function each(items, n, job) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await job(queue.shift()); }));
}

/** Every source as a function (symbols, first date, the project's GET, hours) => {SYMBOL: {date: close}}. */
const SOURCES = {
  async yahoo(list, from, get, hours) {
    const out = {}, now = Date.now(), chart = async (k, q) => (await get("yahoo", `/v8/finance/chart/${encodeURIComponent(k)}?${q}`)).chart.result[0];
    await each(list, 8, async ([k]) => {
      if (k === "MXN=X") {
        const long = now - Date.parse(from) > 50 * DAY, r = await chart(k, `range=${long ? 730 : 60}d&interval=1h`), at = r.timestamp.map((t) => t * 1000), px = r.indicators.quote[0].close;
        const price = (t) => { // the last bar that began before t, if it is recent
          let lo = 0, hi = at.length;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] < t) lo = mid + 1; else hi = mid; }
          while (lo > 0 && !(px[lo - 1] > 0)) lo--;
          return t <= now && lo > 0 && t - at[lo - 1] < 3 * 36e5 ? px[lo - 1] : null;
        };
        for (let t = Math.max(Date.parse(from), at[0] + DAY); t <= now; t += DAY) {
          const d = iso(t), p = [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()) ? null : price(instant(d, closingHour(d), "America/New_York"));
          if (!p) continue;
          (out[k] ??= {})[d] = p;
          hours[d] = Object.fromEntries(Object.entries(FIXING).map(([src, [h, zone]]) => [src, price(instant(d, h, zone))]).filter((x) => x[1]));
        }
        return;
      }
      const r = await chart(k, `period1=${Date.parse(from) / 1000 - 86400}&period2=${Math.ceil(now / 1000)}&interval=1d`), s = hoursOf(r.meta);
      const late = lagging(r.meta, now / 1000), live = now / 1000 < s.end || late ? s.start : Infinity; // the bar of an open session holds a price, not a close
      for (const [i, t] of (r.timestamp ?? []).entries()) {
        const d = iso((t + (r.meta.gmtoffset ?? 0)) * 1000), p = r.indicators.quote[0].close[i];
        if (p > 0 && t < live && d >= from) (out[k] ??= {})[d] = p;
      }
      // Around midnight in New York it leaves the day's bar empty; its quote of a finished session is the close.
      const m = r.meta, open = now / 1000 >= s.start && now / 1000 < s.end, d = m.regularMarketTime ? iso((m.regularMarketTime + (m.gmtoffset ?? 0)) * 1000) : "";
      if (!open && !late && d >= from && m.regularMarketPrice > 0) (out[k] ??= {})[d] ??= m.regularMarketPrice;
    });
    return out;
  },
  async nasdaq(list, from, get, hours, pages) {
    const out = {}, today = iso(Date.now() + DAY);
    await each(list.filter(([k]) => isUs(k) || NASDAQ_INDEX[k]), 6, async ([k, kind]) => {
      const s = NASDAQ_INDEX[k] ?? k.replace("-", "."), px = {};
      for (const cls of NASDAQ_INDEX[k] ? ["index"] : kind === "etf" ? ["etf"] : ["stocks", "etf"]) {
        const h = await get("nasdaq", `/api/quote/${s}/historical?assetclass=${cls}&fromdate=${from}&todate=${today}&limit=9999`);
        for (const r of h.data?.tradesTable?.rows ?? []) if (num(r.close)) px[`${r.date.slice(6)}-${r.date.slice(0, 2)}-${r.date.slice(3, 5)}`] = num(r.close);
        if (!Object.keys(px).length) continue;
        // The history takes some hours to include the day; the quote page shows its close since the bell.
        const q = (await get("nasdaq", `/api/quote/${s}/info?assetclass=${cls}`)).data;
        if (cls === "index") { const d = dayOf(q?.primaryData?.lastTradeTimestamp), p = num(q?.primaryData?.lastSalePrice); if (d && p) pages[k] = [d, p]; break; }
        for (const x of [q?.primaryData, q?.secondaryData]) { const d = closeDate(x?.lastTradeTimestamp); if (d && num(x.lastSalePrice)) px[d] ??= num(x.lastSalePrice); }
        break;
      }
      if (Object.keys(px).length) out[k] = px;
    });
    return out;
  },
  async fed(list, from, get) {
    const out = {}, want = new Set(list.map(([k]) => k));
    for (const set of FRED) {
      const pairs = Object.entries(set).filter(([k]) => want.has(k));
      if (!pairs.length) continue;
      const text = await get("fred", `/graph/fredgraph.csv?id=${pairs.map((p) => p[1]).join(",")}&cosd=${pairs.map(() => from).join(",")}`, "text");
      const [head, ...rows] = text.trim().split(/\r?\n/).map((l) => l.split(","));
      for (const [k, id] of pairs) { const c = head.indexOf(id); for (const r of rows) if (num(r[c]) && r[0] >= from) (out[k] ??= {})[r[0]] = num(r[c]); }
      await new Promise((ok) => setTimeout(ok, 1100)); // its rules ask for one request a second
    }
    return out;
  },
  async tesoro(list, from, get) {
    if (!list.some(([k]) => k === "^TNX")) return {};
    const out = {}, first = Math.max(Number(from.slice(0, 4)), new Date().getUTCFullYear() - 1);
    for (let y = first; y <= new Date().getUTCFullYear(); y++) {
      const text = await get("treasury", `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`, "text");
      const [head, ...rows] = text.trim().split(/\r?\n/).map((l) => l.replace(/"/g, "").split(",")), c = head.indexOf("10 Yr");
      for (const r of rows) { const d = `${r[0].slice(6)}-${r[0].slice(0, 2)}-${r[0].slice(3, 5)}`; if (num(r[c]) && d >= from) out[d] = num(r[c]); }
    }
    return { "^TNX": out };
  },
  async banxico(list, from, get) {
    if (!list.some(([k]) => k === "MXN=X")) return {};
    const text = (await get("banxico", "/tipcamb/tipCamMIAction.do?idioma=sp", "text")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), out = {};
    for (const m of text.matchAll(/(\d\d)\/(\d\d)\/(\d{4}) (\d+\.\d{4})/g)) if (`${m[3]}-${m[2]}-${m[1]}` >= from) out[`${m[3]}-${m[2]}-${m[1]}`] = num(m[4]);
    return { "MXN=X": out };
  },
  async bce(list, from, get) {
    if (!list.some(([k]) => k === "MXN=X")) return {};
    const text = await get("ecb", "/stats/eurofxref/eurofxref-hist-90d.xml", "text"), out = {};
    for (const b of text.split("<Cube time=").slice(1)) {
      const d = b.slice(1, 11), rate = (c) => num(new RegExp(`currency=["']${c}["'] rate=["']([\\d.]+)`).exec(b)?.[1]);
      if (d >= from && rate("USD") && rate("MXN")) out[d] = Math.round((rate("MXN") / rate("USD")) * 1e4) / 1e4;
    }
    return { "MXN=X": out };
  },
  async bmv(list, from, get) {
    if (!list.some(([k]) => k.endsWith(".MX"))) return {};
    const page = async (id) => { const t = await get("bmv", `/es/Grupo_BMV/BmvJsonGeneric?idSitioPagina=${id}`, "text"); return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)).response; };
    const [board, home] = await Promise.all([page(4), page(5)]), ipc = home.indices.indicesHome.find((x) => x.nombre === "S&P/BMV IPC");
    if (ipc?.estatus !== "Definitivo") return {}; // the session has not finished
    const d = iso(ipc.datosEstadistica.fecha), px = Object.fromEntries(Object.values(board.resultado).flat().map((x) => [`${x.cveCorta}${x.cveSerie}`.replace("*", "") + ".MX", num(x.datosEstadistica?.ppp)]));
    return Object.fromEntries(list.filter(([k]) => px[k] && d >= from).map(([k]) => [k, { [d]: px[k] }]));
  },
};

/** A connector's closes without the symbols that it copies from Yahoo: those arrive as Yahoo's 32-bit version of a figure with two
 * decimals (5139.0898 for 5139.09). One such close gives the whole symbol away. */
export function independent(all) {
  const copied = (p) => { const r = Math.round(p * 100) / 100; return p !== r && Math.abs(Math.fround(r) - p) < 6e-5; };
  return Object.fromEntries(Object.entries(all).filter(([, days]) => !Object.values(days).some(copied)));
}

/** Joins the sources by symbol and date. Nasdaq's history repeats the close of the day before or after now and then: a price
 * that is alone and equal to its neighbour is not counted. */
export function join(px, hours = {}) {
  const q = {}, repeated = [];
  for (const [src, all] of Object.entries(px)) for (const [k, days] of Object.entries(all)) for (const [d, p] of Object.entries(days)) ((q[k] ??= {})[d] ??= {})[src] = p;
  for (const [k, days] of Object.entries(q)) for (const [d, s] of Object.entries(days)) {
    const h = k === "MXN=X" ? hours[d] : undefined;
    let r = settle(k, s, h);
    for (const src of ["nasdaq", "yahoo"]) {
      if (Object.keys(s).length < 2 || r.ok.length > 1 || !(src in s)) continue;
      const own = Object.keys(px[src][k]).sort(), i = own.indexOf(d);
      if (s[src] !== px[src][k][own[i - 1]] && s[src] !== px[src][k][own[i + 1]]) continue;
      repeated.push(`${k} ${d} ${src}`);
      delete s[src];
      r = settle(k, s);
    }
    const used = h && Object.fromEntries(Object.entries(h).filter(([src]) => src in s));
    days[d] = { ...r, s, ...(used && Object.keys(used).length ? { h: used } : {}) };
  }
  return { q, repeated };
}

/** list: [[SYMBOL, "etf"?], ...]. Returns {t, q, fallas, repetidos}; a source that fails is named in `fallas` and skipped. */
export async function closes(list, { since, extra = {}, yahoo = true } = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let httpGet;
  for (const up of ["../../../dist", "../../../../dist"]) { try { ({ httpGet } = await import(pathToFileURL(path.resolve(here, up, "services/http.js")).href)); break; } catch { /* try the next location */ } }
  if (!httpGet) throw new Error("dist/ not found: run npm run build in the repo first.");
  const from = since ?? iso(Date.now() - 14 * DAY), get = (host, p, as = "json") => httpGet(host, p, { as }), px = { ...extra }, fallas = {}, hours = {}, pages = {};
  if (px.eodhd) px.eodhd = independent(px.eodhd);
  const add = (name, got) => { px[name] = { ...px[name] }; for (const [k, days] of Object.entries(got)) px[name][k] = { ...px[name][k], ...days }; }; // over what --extra brought
  // The official sites answer in a few seconds or, when they are down for maintenance, after three long attempts: do not wait for those.
  const patience = Date.now() - Date.parse(from) > 60 * DAY ? 120e3 : 20e3;
  const inTime = (name, p) => (name === "yahoo" || name === "nasdaq" ? p : Promise.race([p, new Promise((_, no) => { setTimeout(no, patience, new Error("no respondió a tiempo")).unref(); })]));
  await Promise.all(Object.entries(SOURCES).filter(([n]) => yahoo || n !== "yahoo").map(async ([name, read]) => {
    try { add(name, await inTime(name, read(list, from, get, hours, pages))); } catch (e) { fallas[name] = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 140); }
  }));
  await each(list.filter(([k]) => k.endsWith(".MX") && px.yahoo?.[k]), 8, async ([k]) => {
    try { Object.assign(px.yahoo[k], averaged((await get("yahoo", `/v8/finance/chart/${encodeURIComponent(k)}?range=1d&interval=1d`)).chart.result[0].meta, px.yahoo[k], Date.now() / 1000)); } catch { /* its bar stays: the last trade */ }
  });
  add("nasdaq", sameClose(px, pages));
  let r = join(structuredClone(px), hours);
  const newest = Object.values(px.nasdaq ?? {}).flatMap(Object.keys).sort().at(-1), lacks = ([k]) => isUs(k) && !px.nasdaq?.[k]?.[newest];
  const doubt = list.filter((x) => (isUs(x[0]) || NASDAQ_INDEX[x[0]]) && (lacks(x) || Object.values(r.q[x[0]] ?? {}).some((y) => y.no.includes("nasdaq") || (y.no.length && y.ok[0] === "nasdaq"))));
  if (newest && doubt.length) { // some of its servers answer with a price from earlier in the day, or with nothing: ask again before raising an alarm
    await new Promise((ok) => setTimeout(ok, 1500));
    try { add("nasdaq", await SOURCES.nasdaq(doubt, from, get, hours, pages)); r = join(px, hours); } catch { /* the first answer stands */ }
  }
  return { t: new Date().toISOString(), q: r.q, fallas, repetidos: r.repeated };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const since = opt("--since"), out = opt("--json"), extra = opt("--extra"), yahoo = !args.includes("--no-yahoo"), list = args.filter((a) => !a.startsWith("--")).map((a) => a.split(":"));
  if (!list.length) { console.error("Usage: node closes.mjs SYM[:etf]... [--since YYYY-MM-DD] [--json FILE] [--extra FILE] [--no-yahoo]"); process.exit(1); }
  const r = await closes(list, { since, yahoo, extra: extra ? JSON.parse(fs.readFileSync(extra, "utf8")) : {} });
  if (out) fs.writeFileSync(out, JSON.stringify(r));
  let two = 0, against = 0;
  for (const [k] of list) {
    const d = Object.keys(r.q[k] ?? {}).sort().at(-1), x = r.q[k]?.[d];
    if (!x) { console.log(`${k.padEnd(16)} sin datos`); continue; }
    two += x.ok.length > 1; against += x.no.length > 0;
    if (list.length <= 25 || x.no.length || x.ok.length < 2) console.log(`${k.padEnd(16)} ${d}  ${String(+x.c.toFixed(4)).padEnd(11)} ${x.ok.length > 1 ? `confirmado por ${x.ok.length}` : x.no.length ? "NO COINCIDEN" : "una sola fuente"}: ${Object.entries(x.s).map(([s, p]) => `${s} ${+p.toFixed(4)}${x.h?.[s] ? ` (el mercado a esa hora, ${+x.h[s].toFixed(4)})` : ""}${x.no.includes(s) && x.ok.length > 1 ? " (no coincide)" : ""}`).join(", ")}`);
  }
  console.log(`${two} de ${list.length} con dos o más fuentes que coinciden; ${against} con alguna que no.${r.repetidos.length ? ` Cierres repetidos descartados: ${r.repetidos.slice(0, 6).join("; ")}.` : ""}${Object.keys(r.fallas).length ? ` Fuentes que no respondieron: ${JSON.stringify(r.fallas)}` : ""}`);
  process.exit(0);
}
