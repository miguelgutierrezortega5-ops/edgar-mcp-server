// Last session and price now (pre- and after-market included), from Yahoo's chart API. Confirm what you quote with closes.mjs.
// Usage: node quote.mjs [--since YYYY-MM-DD] SYM...
const H = { headers: { "User-Agent": "Mozilla/5.0 (objective-market-analysis)" } };
const args = process.argv.slice(2);
const i = args.indexOf("--since");
const since = i >= 0 ? args.splice(i, 2)[1] : null;
const chart = async (s, q) => (await (await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?${q}`, H)).json()).chart.result[0];
const pct = (a, b) => `${a / b >= 1 ? "+" : ""}${((a / b - 1) * 100).toFixed(2)}%`;
const day = (t, off) => new Date((t + off) * 1000).toISOString().slice(0, 10);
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
    const base = since ? [...days].filter((x) => x[0] <= since).sort().at(-1) : null;
    return `${s.padEnd(10)} ${date.slice(5)} ${close.toFixed(2)} ${pct(close, prev)} (antes ${prev.toFixed(2)}, ${of})`
      + ` @${new Date(R.regularMarketTime * 1000).toISOString().slice(11, 16)}Z`
      + (late ? ` | fuera de horario ${last.toFixed(2)} ${pct(last, close)} @${new Date(m.timestamp[k] * 1000).toISOString().slice(11, 16)}Z` : "")
      + (base ? ` | vs ${base[0]} ${pct(last, base[1])}` : "")
      + ` | ${[...days].sort().slice(-4).map((x) => x[0].slice(5) + " " + x[1].toFixed(2)).join(", ")}`;
  } catch (e) {
    return `${s} ERROR ${String(e).slice(0, 80)}`;
  }
}));
console.log(rows.join("\n"));
