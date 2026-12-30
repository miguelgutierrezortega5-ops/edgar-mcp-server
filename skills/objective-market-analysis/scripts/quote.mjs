// Last session and price now (pre- and after-market included), from Yahoo's chart API, next to Nasdaq's own price of US shares, funds,
// ^NDX and ^SOX. "AÚN NO ES EL CIERRE" marks a price from before the bell of an exchange that quotes 20 minutes late: ask again after
// that time. "NO COINCIDE" marks a gap over 0.3% (1.5% after hours); "sin segunda fuente", what Nasdaq does not have: confirm that one elsewhere.
// Usage: node quote.mjs [--since YYYY-MM-DD] SYM...   (Nasdaq needs npm run build in the repo)
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hoursOf, lagging } from "./closes.mjs";

const H = { headers: { "User-Agent": "Mozilla/5.0 (objective-market-analysis)" } };
const args = process.argv.slice(2);
const i = args.indexOf("--since");
const since = i >= 0 ? args.splice(i, 2)[1] : null;
const chart = async (s, q) => (await (await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?${q}`, H)).json()).chart.result[0];
const pct = (a, b) => `${a / b >= 1 ? "+" : ""}${((a / b - 1) * 100).toFixed(2)}%`;
const day = (t, off) => new Date((t + off) * 1000).toISOString().slice(0, 10);
const INDEX = { "^NDX": "NDX", "^SOX": "SOX" };

/** {SYMBOL: price} from Nasdaq, 18 symbols per request (its limit is 20). It must be told what is a fund, so what it does not find among shares is asked again. */
async function nasdaq(list) {
  const out = {}, here = path.dirname(fileURLToPath(import.meta.url));
  let httpGet, left = list.filter((s) => INDEX[s] || /^[A-Z][A-Z-]*$/.test(s));
  for (const up of ["../../../dist", "../../../../dist"]) { try { ({ httpGet } = await import(pathToFileURL(path.resolve(here, up, "services/http.js")).href)); break; } catch { /* try the next location */ } }
  if (!httpGet) return out;
  for (const kind of ["stocks", "etf"]) {
    const name = (s) => INDEX[s] ?? s.replace("-", ".");
    for (let k = 0; k < left.length; k += 18) {
      const part = left.slice(k, k + 18);
      try {
        const r = await httpGet("nasdaq", `/api/quote/watchlist?${part.map((s) => `symbol=${name(s).toLowerCase()}%7c${INDEX[s] ? "index" : kind}`).join("&")}`);
        for (const s of part) { const p = Number(String((r.data ?? []).find((x) => x?.symbol === name(s))?.lastSalePrice ?? "").replace(/[$,]/g, "")); if (p > 0) out[s] = p; }
      } catch { /* without it the row says that there is no second source */ }
    }
    left = left.filter((s) => !out[s]);
  }
  return out;
}

const second = nasdaq(args);
const rows = await Promise.all(args.map(async (s) => {
  try {
    const [d, m] = await Promise.all([chart(s, "range=1mo&interval=1d"), chart(s, "range=1d&interval=1m&includePrePost=true")]);
    const fx = s.endsWith("=X"), off = fx ? 21600 : d.meta.gmtoffset ?? 0, q = d.indicators.quote[0]; // a currency's daily close is that of the day before: its day ends at the next bar's opening
    const days = new Map(d.timestamp.map((t, k) => [day(t, off), fx ? q.open[k + 1] : q.close[k]]).filter((x) => x[1] != null));
    const c = m.indicators.quote[0].close || [], R = m.meta;
    let k = c.length - 1;
    while (k >= 0 && c[k] == null) k--;
    const close = R.regularMarketPrice, date = day(R.regularMarketTime, off); // the last session, open or finished
    days.set(date, close); // its daily bar can be empty
    const before = [...days].filter((x) => x[0] < date).sort().at(-1);
    // Some past days stay empty in the daily history: the previous close that comes with the quote is the right reference, except in
    // some Asian indices, where it is older. The day it belongs to is printed so that a stale one shows.
    const prev = !fx && R.chartPreviousClose > 0 ? R.chartPreviousClose : before[1];
    const of = [...days].filter((x) => x[0] < date && Math.abs(x[1] / prev - 1) < 1e-4).sort().at(-1)?.[0].slice(5) ?? "sin barra diaria";
    const last = k >= 0 ? c[k] : close, late = k >= 0 && !fx && m.timestamp[k] > R.regularMarketTime + 120;
    const T = hoursOf(R), now = Date.now() / 1000, open = now >= T.start && now < T.end; // after hours each one shows another trade
    const other = (await second)[s], agree = other && [last, close].some((x) => Math.abs(other / x - 1) <= (open ? 0.003 : 0.015));
    const base = since ? [...days].filter((x) => x[0] <= since).sort().at(-1) : null;
    return `${s.padEnd(10)} ${date.slice(5)} ${close.toFixed(2)} ${pct(close, prev)} (antes ${prev.toFixed(2)}, ${of})`
      + ` @${new Date(R.regularMarketTime * 1000).toISOString().slice(11, 16)}Z${open ? " en vivo" : lagging(R, now) ? " AÚN NO ES EL CIERRE" : ""}`
      + (agree ? ` = nasdaq ${other}` : other ? ` NO COINCIDE nasdaq ${other}` : " sin segunda fuente")
      + (late ? ` | fuera de horario ${last.toFixed(2)} ${pct(last, close)} @${new Date(m.timestamp[k] * 1000).toISOString().slice(11, 16)}Z` : "")
      + (base ? ` | vs ${base[0]} ${pct(last, base[1])}` : "")
      + ` | ${[...days].sort().slice(-4).map((x) => x[0].slice(5) + " " + x[1].toFixed(2)).join(", ")}`;
  } catch (e) {
    return `${s} ERROR ${String(e).slice(0, 80)}`;
  }
}));
console.log(rows.join("\n"));
process.exit(0);
