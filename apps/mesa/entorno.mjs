#!/usr/bin/env node
/* What surrounds the prices: market gauges, headlines and official filings, each with its source and date. Needs npm run build.
 *
 *   node apps/mesa/entorno.mjs --salida DIR
 *
 * Writes into DIR (outside the repository):
 *   termometro.json  {t, items: [{k, n, v, q, base, s, d, x}]}: value, share of its history below it, sources, date, plain reading
 *   titulares.json   {t, k: {SYMBOL: [[title, outlet, link, time, language]]}, sec: {SYMBOL: [[form, date, what, link]]}}
 *   lectura.txt      the same headlines in short lines, those told by several outlets first, for the session that writes
 *                    mercado/noticias: it keeps only what two outlets or an official source say
 * Headlines come from the feeds that each outlet publishes for readers, and from Nasdaq's page of each symbol. Every symbol of
 * universo.json is asked, not only the ones held. Opinion pieces ("better buy", "should you buy") are left out. */
import fs from "node:fs";
import path from "node:path";
import { httpGet } from "../../dist/services/http.js";
import { getPositioning } from "../../dist/signals/cot.js";
import { getEffr, getFedFundsFutures, getFomcMeetings, getKalshiSeries, impliedPath } from "../../dist/signals/fed.js";
import { getFearGreed } from "../../dist/signals/sentiment.js";
import { closes } from "../../skills/objective-market-analysis/scripts/closes.mjs";

const args = process.argv.slice(2), dir = args[args.indexOf("--salida") + 1];
if (!args.includes("--salida") || !dir) { console.error("falta --salida DIR"); process.exit(2); }
process.env.SEC_USER_AGENT ??= "market-data-client/1.1"; // the SEC asks for a contact: set the variable to give one
fs.mkdirSync(dir, { recursive: true });
const uni = JSON.parse(fs.readFileSync(new URL("universo.json", import.meta.url), "utf8")).simbolos;
const now = Date.now(), DAY = 864e5, iso = (t) => new Date(t).toISOString(), today = iso(now).slice(0, 10), fails = {};
const attempt = async (name, f) => { try { return await f(); } catch (e) { fails[name] = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 120); return null; } };

// ---------- Gauges ----------
const below = (xs, v) => xs.filter((x) => x < v).length / xs.length;
const num = (x, d = 1) => x.toFixed(d).replace("-", "−"), day = (d) => `${Number(d.slice(8))} ${"ene feb mar abr may jun jul ago sep oct nov dic".split(" ")[Number(d.slice(5, 7)) - 1]}`;
const RATING = { "extreme fear": "miedo extremo", fear: "miedo", neutral: "neutral", greed: "codicia", "extreme greed": "codicia extrema" };
async function series(id, from) {
  const text = await httpGet("fred", `/graph/fredgraph.csv?id=${id}&cosd=${from}`, { as: "text" });
  return text.trim().split(/\r?\n/).slice(1).map((l) => l.split(",")).filter((r) => r[1] && r[1] !== ".").map((r) => [r[0], Number(r[1])]);
}
async function gauges() {
  const out = [], add = (order, x) => out.push({ order, ...x });
  await Promise.all([
    attempt("miedo y codicia", async () => {
      const f = await getFearGreed();
      add(1, { k: "fg", n: "Miedo y codicia", v: `${Math.round(f.score)} de 100`, q: f.percentile, base: "días del último año", s: "CNN", d: f.asOf.slice(0, 10), x: `Marca ${RATING[f.rating] ?? f.rating}. Hace una semana, ${Math.round(f.oneWeekAgo)}; hace un mes, ${Math.round(f.oneMonthAgo)}.` });
    }),
    attempt("volatilidad", async () => {
      const { q } = await closes([["^VIX"], ["^VIX3M"]], { since: "1990-01-01" }), v = Object.entries(q["^VIX"]).sort(), m = q["^VIX3M"], [d, x] = v.at(-1);
      const both = v.filter(([k]) => m[k]).map(([k, y]) => [k, y.c / m[k].c]), r = both.at(-1);
      add(2, { k: "vix", n: "VIX, el precio del miedo", v: num(x.c), q: below(v.map((y) => y[1].c), x.c), base: "días desde 1990", s: "Cboe, por la Reserva Federal y Yahoo", d, x: `Equivale a esperar que el S&P 500 se mueva menos de ${num(x.c / Math.sqrt(12))}% en un mes, 2 de cada 3 veces.` });
      add(3, { k: "plazo", n: "Miedo de hoy contra el de 3 meses", v: num(r[1], 2), q: below(both.map((y) => y[1]), r[1]), base: "días desde 2007", s: "Cboe, por la Reserva Federal y Yahoo", d: r[0], x: r[1] >= 1 ? "Arriba de 1: se paga más por protegerse ya que a tres meses." : "Abajo de 1 es lo normal; arriba de 1 hay prisa por protegerse." });
    }),
    attempt("Fed", async () => {
      const [all, effr, kalshi] = await Promise.all([getFomcMeetings(), getEffr(), getKalshiSeries("KXFEDDECISION")]), next = all.filter((m) => m.date >= today).slice(0, 3), d = next[0].date;
      const p = impliedPath(effr.rate, next, await getFedFundsFutures(today.slice(0, 7), 6))[0].probs, o = kalshi.find((e) => e.closes?.slice(0, 10) === d)?.outcomes ?? [], k = (re) => o.filter((x) => re.test(x.label)).reduce((a, x) => a + (x.probability ?? 0), 0);
      const fut = { sube: p.hike25 + p.hike50, igual: p.hold, baja: p.cut25 + p.cut50 }, kal = { sube: k(/hike/i), igual: k(/maintain|unchanged/i), baja: k(/cut/i) }, top = Object.entries(fut).sort((a, b) => b[1] - a[1])[0][0];
      const word = { sube: "La Fed sube su tasa", igual: "La Fed deja su tasa igual", baja: "La Fed baja su tasa" }[top], two = o.length > 0;
      add(4, { k: "fed", n: `${word} el ${day(d)}`, v: `${Math.round(fut[top] * 100)}%${two ? ` y ${Math.round(kal[top] * 100)}%` : ""}`, q: null, s: two ? "Futuros de Chicago; Kalshi" : "Futuros de Chicago", d: today, x: two ? `Dos mercados con dinero de por medio, ${Math.abs(fut[top] - kal[top]) < 0.1 ? "coinciden" : "no coinciden: la probabilidad está en disputa"}.` : "Un solo mercado: Kalshi no respondió." });
    }),
    attempt("crédito", async () => {
      const s = await series("BAMLH0A0HYM2", "1996-01-01"), [d, v] = s.at(-1);
      add(5, { k: "credito", n: "Lo que pagan de más las empresas riesgosas", v: `${num(v, 2)} puntos`, q: below(s.map((x) => x[1]), v), base: `días desde ${s[0][0].slice(0, 4)}`, s: "ICE BofA, por la Reserva Federal", d, x: "Sube cuando los acreedores temen que no les paguen." });
    }),
    attempt("curva", async () => {
      const s = await series("T10Y2Y", "1976-06-01"), [d, v] = s.at(-1);
      add(6, { k: "curva", n: "Tasa a 10 años menos tasa a 2 años", v: `${num(v, 2)} puntos`, q: below(s.map((x) => x[1]), v), base: "días desde 1976", s: "Tesoro de EE. UU., por la Reserva Federal", d, x: `${v < 0 ? "Está negativa." : "Positiva es lo normal."} Se hizo negativa antes de cada recesión desde 1980, y también sin que llegara una.` });
    }),
    attempt("amplitud", async () => {
      const { q } = await closes([["SPY", "etf"], ["RSP", "etf"]], { since: iso(now - 3650 * DAY).slice(0, 10) }), ds = Object.keys(q.SPY).filter((d) => q.RSP[d]).sort(), r = ds.map((d) => q.RSP[d].c / q.SPY[d].c), g = r.slice(63).map((x, i) => x / r[i] - 1), v = g.at(-1);
      add(7, { k: "amplitud", n: "La empresa promedio contra el S&P 500, 3 meses", v: `${v >= 0 ? "+" : ""}${num(v * 100)}%`, q: below(g, v), base: "días de 10 años", s: "Yahoo y Nasdaq (RSP y SPY)", d: ds.at(-1), x: v >= 0 ? "La mayoría de las empresas sube más que las gigantes." : "Pocas empresas gigantes cargan con la subida." });
    }),
    ...[["nasdaq100", 8, "Apuestas de fondos en futuros del Nasdaq 100", "a favor de una subida", "a favor de una caída"], ["mxn", 9, "Apuestas de fondos en futuros del peso", "a favor del peso", "a favor del dólar"]].map(([key, order, n, up, down]) => attempt(`futuros ${key}`, async () => {
      const p = await getPositioning(key, 156);
      add(order, { k: key, n, v: `${Math.abs(p.specNet).toLocaleString("en-US")} contratos`, q: p.percentile, base: "semanas de 3 años", s: "CFTC, regulador de EE. UU.", d: p.date, x: `Los fondos que piden prestado para apostar van ${p.specNet >= 0 ? up : down}${p.percentile >= 0.9 || p.percentile <= 0.1 ? ", en un extremo: si se equivocan, salen todos a la vez" : ""}.` });
    })),
  ]);
  return { t: iso(now), items: out.sort((a, b) => a.order - b.order).map(({ order, ...x }) => ({ ...x, q: x.q === null ? null : Math.round(x.q * 1000) / 1000 })) };
}

// ---------- Headlines ----------
const FEEDS = [
  ["MarketWatch", "en", "https://feeds.content.dowjones.io/public/rss/mw_topstories"], ["The Wall Street Journal", "en", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain"],
  ["CNBC", "en", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258"], ["Seeking Alpha", "en", "https://seekingalpha.com/market_currents.xml"],
  ["Investing.com", "en", "https://www.investing.com/rss/news_25.rss"], ["Nikkei Asia", "en", "https://asia.nikkei.com/rss/feed/nar"], ["The Korea Herald", "en", "https://www.koreaherald.com/rss/newsAll"],
  ["Expansión", "es", "https://expansion.mx/rss/mercados"], ["El Financiero", "es", "https://www.elfinanciero.com.mx/arc/outboundfeeds/rss/category/mercados/?outputType=xml"], ["Bloomberg Línea", "es", "https://www.bloomberglinea.com/arc/outboundfeeds/rss/?outputType=xml"],
  ["Investing.com", "es", "https://mx.investing.com/rss/news_25.rss"], ["Reserva Federal", "en", "https://www.federalreserve.gov/feeds/press_all.xml"], ["BEA", "en", "https://apps.bea.gov/rss/rss.xml"], ["BLS", "en", "https://www.bls.gov/feed/bls_latest.rss"],
];
const OPINION = /better (buy|stock|dividend)|(should|could|would|can) you|is (it|now|this|[\w&. ]+ stock) (a|too|time|still)|stocks? (to (buy|own|watch|hold)|that|for)|\$\d[\d,]* (to invest|into|in)|millionaire|retire|forever|vs\.? |which .+(stock|company)|prediction|here'?s (how|why|what)|why i\b|my (top|favorite)|undervalued|overvalued|bull case|bear case|buy the dip|reasons? (to|why)|no-brainer|magnificent|skyrocket|incredible|(great|bad) news|one thing|big reason|where i stand|heavily search|trending stock|(need|facts|what) to know|you should know|key insights|facts to note|some information|(larger|bigger) (drop|fall|gain|decline)|(dips?|declines?|drops?|falls?|gains?|rises?|ascends?) (more than|while)|outpaces|etf (in|out)flow|option activity|shares cross|analyst blog|(research|stock|analyst) reports|brokers suggest|dow movers|\?$/i;
const MARKET = /trump|\bfed\b|tariff|arancel|china|chip|\bAI\b|\bIA\b|rate|tasa|inflaci|inflation|\boil\b|crude|petr[oó]leo|gold|\boro\b|dollar|d[oó]lar|peso\b|bond|bono|stock|bolsa|acciones|earnings|recesi|recession|economy|econom[ií]a|treasury|banxico|hacienda|t-mec|usmca|\bwar\b|guerra|iran|irán|russia|rusia|bitcoin|credit/i;
const text = (s) => String(s ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[e]).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
async function feed([outlet, lang, url]) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; market-data-client)", Accept: "application/rss+xml, application/xml, text/xml, */*" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const pick = (x, tag) => text((new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(x) ?? [])[1]);
  return (await r.text()).split(/<item[\s>]/).slice(1).map((x) => {
    const when = pick(x, "pubDate") || pick(x, "dc:date"), t = Date.parse(/^\d{4}-\d\d-\d\d \d/.test(when) ? `${when.replace(" ", "T")}Z` : when);
    return { h: pick(x, "title"), m: outlet, u: pick(x, "link"), t: Number.isFinite(t) ? t : null, l: lang, d: pick(x, "description").slice(0, 260) };
  }).filter((x) => x.h && /^https:\/\//.test(x.u) && (x.t === null || (now - x.t < 4 * DAY && x.t < now + DAY)));
}
/** Words that identify a symbol in a headline; the rest use the first words of their name. */
const NAMES = { "NVDA": "NVIDIA|Nvidia", "GOOGL": "Alphabet|Google", "TSM": "TSMC|Taiwan Semiconductor", "XYZ": "Block Inc|Cash App|Jack Dorsey", "KO": "Coca[- ]Cola", "JNJ": "Johnson & Johnson|J&J", "BE": "Bloom Energy", "TMUS": "T-Mobile", "AMX": "América Móvil|America Movil", "FMX": "FEMSA", "HON": "Honeywell", "USB": "U\\.?S\\.? Bancorp", "TBBB": "Tiendas 3B|BBB Foods", "VIST": "Vista Energy", "ALPEKA.MX": "Alpek",
  "NAFTRACISHRS.MX": "BMV|Bolsa [Mm]exicana|S&P/BMV", "^SOX": "[Cc]hip stocks|[Cc]hipmakers?|[Ss]emiconductor(s|es)?", "^NDX": "Nasdaq", "^GSPC": "S&P 500|Wall Street", "^TNX": "Treasury yields?|bonos del Tesoro", "MXN=X": "[Pp]eso mexicano|[Mm]exican peso|[Tt]ipo de cambio|Dólar (abre|cierra|hoy)|Peso(?! (chileno|argentino|colombiano|dominicano))", "GLD": "[Gg]old|[Oo]ro", "XBI": "[Bb]iotech(s|nolog[ií]a)?", "XLE": "[Oo]il|[Pp]etróleo|OPEC|OPEP", "^KS11": "KOSPI|Kospi", "^N225": "Nikkei 225|Tokyo stocks" };
const isCompany = ([k, u]) => !u.etf && !["idx", "vol", "tasa", "ref", "fx", "no"].includes(u.t) && !k.includes(".");
const matcher = Object.fromEntries(Object.entries(uni).filter(([k, u]) => NAMES[k] || isCompany([k, u]) || k.endsWith(".KS")).map(([k, u]) => [k, new RegExp(`(^|[^\\w])(${NAMES[k] ?? u.n.replace(/\s*\(.*\)/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w])`)]));

async function headlines() {
  const items = (await Promise.all(FEEDS.map((f) => attempt(`${f[0]} (${f[1]})`, () => feed(f))))).filter(Boolean).flat(), by = {};
  const put = (k, x) => { const l = (by[k] ??= []); if (!l.some((y) => alike(y.h, x.h) > 0.8)) l.push(x); };
  for (const x of items) if (!OPINION.test(x.h)) for (const [k, re] of Object.entries(matcher)) if (re.test(x.h)) put(k, x);
  const queue = Object.entries(uni).filter(isCompany);
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const [k] = queue.shift(), r = await attempt("noticias por emisora", () => httpGet("nasdaq", `/api/news/topic/articlebysymbol?q=${k.toLowerCase()}|stocks&offset=0&limit=12&fallback=true`));
      for (const x of r?.data?.rows ?? []) {
        const m = /(\d+) (minute|hour|day)/.exec(x.ago ?? ""), t = m ? now - Number(m[1]) * { minute: 6e4, hour: 36e5, day: DAY }[m[2]] : Date.parse(`${x.created} 12:00 UTC`);
        // the page lists every story that names the company: keep those about it
        if (Number.isFinite(t) && now - t < 5 * DAY && !OPINION.test(x.title) && (matcher[k]?.test(x.title) || new RegExp(`\\b${k}\\b`).test(x.title))) put(k, { h: text(x.title), m: x.publisher, u: `https://www.nasdaq.com${x.url}`, t, l: "en" });
      }
    }
  }));
  for (const [copy, from] of [["GOOG", "GOOGL"], ["GLDM", "GLD"], ["IAU", "GLD"], ["QQQ", "^NDX"], ["QQQM", "^NDX"], ["QLD", "^NDX"], ["SMH", "^SOX"], ["SPY", "^GSPC"]]) if (by[from]) by[copy] = by[from];
  return { items, by };
}
const words = (s) => new Set(s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9%$.]{4,}/g) ?? []);
/** Share of the shorter headline's words that the other one has. */
function alike(a, b) { const x = words(a), y = words(b); let c = 0; for (const w of x) if (y.has(w)) c++; return c / Math.max(1, Math.min(x.size, y.size)); }

// ---------- Official filings (SEC) ----------
const ITEMS = { 1.01: "firmó un contrato importante", 1.02: "terminó un contrato importante", 1.03: "quiebra", 1.05: "incidente de ciberseguridad", 2.01: "compró o vendió un negocio", 2.02: "publicó resultados", 2.03: "tomó deuda", 2.05: "recorte o reestructura", 2.06: "reconoció una pérdida de valor", 3.01: "aviso de la bolsa sobre su listado", 4.01: "cambió de auditor", 4.02: "sus cuentas pasadas ya no son confiables", 5.01: "cambio de control", 5.02: "cambio de directivos o de su pago", 5.03: "cambió sus estatutos", 5.07: "votación de accionistas", 7.01: "comunicado a inversionistas", 8.01: "otro anuncio" };
const FORMS = { "10-K": "reporte anual", "10-Q": "reporte trimestral", "20-F": "reporte anual", "6-K": "comunicado" };
async function filings() {
  const tickers = Object.values(await httpGet("www", "/files/company_tickers.json")), cik = Object.fromEntries(tickers.map((x) => [x.ticker, String(x.cik_str).padStart(10, "0")])), keys = {}, out = {};
  for (const [k, u] of Object.entries(uni)) if (isCompany([k, u]) && cik[k]) (keys[cik[k]] ??= []).push(k);
  const ids = Object.keys(keys), hits = [], seen = new Set();
  for (let i = 0; i < ids.length; i += 15) { // its search fails now and then: one part must not lose the rest
    const r = await attempt(`SEC, parte ${i / 15 + 1}`, () => httpGet("efts", `/LATEST/search-index?forms=8-K,10-Q,10-K,6-K,20-F&dateRange=custom&startdt=${iso(now - 12 * DAY).slice(0, 10)}&enddt=${today}&ciks=${ids.slice(i, i + 15).join(",")}`));
    hits.push(...(r?.hits?.hits ?? []));
  }
  for (const { _id, _source: s } of hits) {
    const [acc, doc] = _id.split(":"), form = (s.form ?? s.root_forms?.[0] ?? "").replace("/A", "");
    if (seen.has(acc)) continue;
    seen.add(acc);
    const what = form === "8-K" ? (s.items ?? []).map((i) => ITEMS[Number(i)]).filter(Boolean).join("; ") || "anuncio" : FORMS[form] ?? form;
    for (const c of s.ciks ?? []) for (const k of keys[c] ?? []) (out[k] ??= []).push([form, s.file_date, what, `https://www.sec.gov/Archives/edgar/data/${Number(c)}/${acc.replace(/-/g, "")}/${doc}`]);
  }
  for (const k of Object.keys(out)) out[k] = out[k].sort((a, b) => b[1].localeCompare(a[1])).slice(0, 5);
  return out;
}

const [thermo, news, sec] = await Promise.all([gauges(), headlines(), attempt("SEC", filings)]);
const rows = (l, n) => l.sort((a, b) => (b.t ?? 0) - (a.t ?? 0)).slice(0, n).map((x) => [x.h.slice(0, 170), x.m, x.u, x.t ? iso(x.t).slice(0, 16) + "Z" : null, x.l]);
fs.writeFileSync(path.join(dir, "termometro.json"), JSON.stringify(thermo));
fs.writeFileSync(path.join(dir, "titulares.json"), JSON.stringify({ t: iso(now), k: Object.fromEntries(Object.entries(news.by).map(([k, l]) => [k, rows(l, 5)])), sec: sec ?? {} }));
// Stories told by several outlets: groups of headlines that share most of their words.
const groups = [];
for (const x of [...news.items, ...Object.values(news.by).flat()].filter((y, i, a) => a.findIndex((z) => z.u === y.u) === i && !OPINION.test(y.h))) {
  const g = groups.find((y) => y.some((z) => z.l === x.l && alike(z.h, x.h) >= 0.55));
  if (g) g.push(x); else groups.push([x]);
}
const line = (x) => `${x.t ? iso(x.t).slice(5, 16).replace("T", " ") : "sin hora"} | ${x.m} | ${x.h}${x.d ? ` | ${x.d}` : ""} | ${x.u}`, many = groups.filter((g) => new Set(g.map((x) => x.m)).size > 1);
fs.writeFileSync(path.join(dir, "lectura.txt"), [`# Contado por dos o más medios (${many.length})`, ...many.map((g) => g.map(line).join("\n   = ")), "", "# Por emisora", ...Object.entries(news.by).flatMap(([k, l]) => [`## ${k}`, ...l.sort((a, b) => (b.t ?? 0) - (a.t ?? 0)).slice(0, 8).map(line)]), "", "# Otros de las últimas 30 horas", ...news.items.filter((x) => x.t && now - x.t < 30 * 36e5 && MARKET.test(x.h) && !OPINION.test(x.h) && !Object.values(news.by).some((l) => l.includes(x))).sort((a, b) => b.t - a.t).slice(0, 60).map((x) => `${x.m} | ${x.h}`), "", "# Reportes a la SEC", ...Object.entries(sec ?? {}).flatMap(([k, l]) => l.map((x) => `${k} ${x.slice(0, 3).join(" | ")}`))].join("\n"));
console.log(`termómetro: ${thermo.items.length} de 9 indicadores | titulares: ${news.items.length} de ${FEEDS.length} canales, ${Object.keys(news.by).length} claves con noticias, ${many.length} temas en dos o más medios | SEC: ${sec ? Object.values(sec).flat().length : 0} reportes${Object.keys(fails).length ? ` | sin respuesta: ${JSON.stringify(fails)}` : ""}`);
process.exit(0);
