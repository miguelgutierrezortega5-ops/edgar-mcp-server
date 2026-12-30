/* Which headlines count and what symbol each one is about. Used by entorno.mjs; no network here. */
const DAY = 864e5;
export const FEEDS = [
  ["MarketWatch", "en", "https://feeds.content.dowjones.io/public/rss/mw_topstories"], ["The Wall Street Journal", "en", "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain"],
  ["The Wall Street Journal", "en", "https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness"], ["The Wall Street Journal", "en", "https://feeds.content.dowjones.io/public/rss/RSSWSJD"],
  ["CNBC", "en", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258"], ["Seeking Alpha", "en", "https://seekingalpha.com/market_currents.xml"],
  ["Investing.com", "en", "https://www.investing.com/rss/news_25.rss"], ["Nikkei Asia", "en", "https://asia.nikkei.com/rss/feed/nar"], ["The Korea Herald", "en", "https://www.koreaherald.com/rss/newsAll"],
  ["Expansión", "es", "https://expansion.mx/rss/mercados"], ["El Financiero", "es", "https://www.elfinanciero.com.mx/arc/outboundfeeds/rss/category/mercados/?outputType=xml"], ["Bloomberg Línea", "es", "https://www.bloomberglinea.com/arc/outboundfeeds/rss/?outputType=xml"],
  ["Investing.com", "es", "https://mx.investing.com/rss/news_25.rss"], ["Reserva Federal", "en", "https://www.federalreserve.gov/feeds/press_all.xml"], ["BEA", "en", "https://apps.bea.gov/rss/rss.xml"], ["BLS", "en", "https://www.bls.gov/feed/bls_latest.rss"],
];
export const OPINION = /better (buy|stock|dividend)|(should|could|would|can) you|is (it|now|this|[\w&. ]+ stock) (a|too|time|still)|stocks? (to (buy|own|watch|hold)|that|for)|\$\d[\d,]* (to invest|into|in)|millionaire|retire|forever|vs\.? |which .+(stock|company)|prediction|here'?s (how|why|what)|why i\b|my (top|favorite)|undervalued|overvalued|bull case|bear case|buy the dip|reasons? (to|why)|no-brainer|magnificent|skyrocket|incredible|(great|bad) news|one thing|big reason|where i stand|heavily search|trending stock|(need|facts|what) to know|you should know|key insights|facts to note|some information|(larger|bigger) (drop|fall|gain|decline)|(dips?|declines?|drops?|falls?|gains?|rises?|ascends?) (more than|while)|outpaces|etf (in|out)flow|option activity|shares cross|analyst blog|(research|stock|analyst) reports|brokers suggest|dow movers|\?$|^sa asks|sentiment survey|stocks to watch|momentum grades/i;
export const MARKET = /trump|\bfed\b|tariff|arancel|china|chip|\bAI\b|\bIA\b|rate|tasa|inflaci|inflation|\boil\b|crude|petr[oó]leo|gold|\boro\b|dollar|d[oó]lar|peso\b|bond|bono|stock|bolsa|acciones|earnings|recesi|recession|economy|econom[ií]a|treasury|banxico|hacienda|t-mec|usmca|\bwar\b|guerra|iran|irán|russia|rusia|bitcoin|credit|\bdram\b|\bnand\b|memory|memoria/i;
export const text = (s) => String(s ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[e]).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

/** The stories of a feed: {h: title, m: outlet, u: link, t: time, l: language, d: summary}, not older than four days. */
export function parse(xml, outlet, lang, now) {
  const pick = (x, tag) => text((new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(x) ?? [])[1]);
  return xml.split(/<item[\s>]/).slice(1).map((x) => {
    const when = pick(x, "pubDate") || pick(x, "dc:date"), t = Date.parse(/^\d{4}-\d\d-\d\d \d/.test(when) ? `${when.replace(" ", "T")}Z` : when);
    return { h: pick(x, "title"), m: outlet, u: pick(x, "link"), t: Number.isFinite(t) ? t : null, l: lang, d: pick(x, "description").slice(0, 260) };
  }).filter((x) => x.h && /^https:\/\//.test(x.u) && (x.t === null || (now - x.t < 4 * DAY && x.t < now + DAY)));
}

/** The news that Seeking Alpha files under one symbol, from the feed it offers for personal use (seekingalpha.com/about/feeds). Its articles
 * are opinions, and a story filed under many symbols is about none of them unless the title names it. */
export const symbolFeed = (k) => `https://seekingalpha.com/api/sa/combined/${{ "000660.KS": "SKHY", "005930.KS": "SSNLF" }[k] ?? k.replace("-", ".")}.xml`;
export function symbolNews(xml, named, now) {
  return xml.split(/<item[\s>]/).slice(1).flatMap((x) => {
    const id = /MarketCurrent:(\d+)/.exec(x)?.[1], h = text((/<title>([\s\S]*?)<\/title>/.exec(x) ?? [])[1]), t = Date.parse((/<pubDate>([^<]*)/.exec(x) ?? [])[1]), tags = x.split("<sa:symbol>").length - 1;
    return id && h && now - t < 5 * DAY && !OPINION.test(h) && (tags <= 7 || named?.test(h)) ? [{ h, m: "Seeking Alpha", u: `https://seekingalpha.com/news/${id}`, t, l: "en" }] : [];
  });
}

/** Words that identify a symbol in a headline; the rest use the first words of their name. */
const MEMORY = "DRAM|NAND|HBM|[Mm]emory[- ](chips?|prices?|makers?)|(chips?|precios) de memoria";
const NAMES = { "MU": `Micron|${MEMORY}`, "000660.KS": `SK [Hh]ynix|${MEMORY}`, "005930.KS": `Samsung(?! (Biologics|SDI|Life|C&T|Heavy))|${MEMORY}`, "NVDA": "NVIDIA|Nvidia", "GOOGL": "Alphabet|Google", "TSM": "TSMC|Taiwan Semiconductor", "XYZ": "Block Inc|Cash App|Jack Dorsey", "KO": "Coca[- ]Cola", "JNJ": "Johnson & Johnson|J&J", "BE": "Bloom Energy", "TMUS": "T-Mobile", "AMX": "América Móvil|America Movil", "FMX": "FEMSA", "HON": "Honeywell", "USB": "U\\.?S\\.? Bancorp", "TBBB": "Tiendas 3B|BBB Foods", "VIST": "Vista Energy", "ALPEKA.MX": "Alpek",
  "NAFTRACISHRS.MX": "BMV|Bolsa [Mm]exicana|S&P/BMV", "^SOX": "[Cc]hip stocks|[Cc]hipmakers?|[Ss]emiconductor(s|es)?", "^NDX": "Nasdaq", "^GSPC": "S&P 500|Wall Street", "^TNX": "Treasury yields?|bonos del Tesoro", "MXN=X": "[Pp]eso mexicano|[Mm]exican peso|[Tt]ipo de cambio|Dólar (abre|cierra|hoy)|Peso(?! (chileno|argentino|colombiano|dominicano))", "GLD": "[Gg]old|[Oo]ro", "XBI": "[Bb]iotech(s|nolog[ií]a)?", "XLE": "[Oo]il|[Pp]etróleo|OPEC|OPEP", "^KS11": "KOSPI|Kospi", "^N225": "Nikkei 225|Tokyo stocks" };
export const isCompany = ([k, u]) => !u.etf && !["idx", "vol", "tasa", "ref", "fx", "no"].includes(u.t) && !k.includes(".");
/** {SYMBOL: pattern that recognises it in a title}. */
export const matchers = (uni) => Object.fromEntries(Object.entries(uni).filter(([k, u]) => NAMES[k] || isCompany([k, u]) || k.endsWith(".KS")).map(([k, u]) => [k, new RegExp(`(^|[^\\w])(${NAMES[k] ?? u.n.replace(/\s*\(.*\)/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w])`)]));

const words = (s) => new Set(s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9%$.]{4,}/g) ?? []);
/** Share of the shorter headline's words that the other one has. */
export function alike(a, b) { const x = words(a), y = words(b); let c = 0; for (const w of x) if (y.has(w)) c++; return c / Math.max(1, Math.min(x.size, y.size)); }

/** The n newest stories, at most three of one outlet while there are others. */
export function newest(list, n, each = 3) {
  const all = [...list].sort((a, b) => (b.t ?? 0) - (a.t ?? 0)), seen = {}, first = all.filter((x) => (seen[x.m] = (seen[x.m] ?? 0) + 1) <= each).slice(0, n);
  return [...first, ...all.filter((x) => !first.includes(x)).slice(0, n - first.length)].sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
}
