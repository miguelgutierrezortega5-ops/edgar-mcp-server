#!/usr/bin/env python3
"""Computes everything the Mesa app shows: risk, forecasts, track record, price series and session quotes.

Usage (from the repo, after npm run build):
  python3 apps/mesa/sync.py --salida DIR [--cartera cartera.json [--operaciones ops.json] [--cierres cierres.json]]
                            [--fuentes fuentes.json] [--dividendos dividendos.json] [--extra otras.json]
                            [--z] [--sin-opciones | --iv opciones.json] [--cetes 6.35] [--prima 4.5]

Writes JSON documents into DIR (never into the repo): riesgo, pronosticos, historial, series, cotiz, fuentes, dividendos, and cierres
when --cartera is given; --z also writes z20.json and z125.json, the joint history the simulator uses.
The portfolio, its change log and the earlier closes are the app's own documents, e.g.
{"posiciones": [{"k": "SPY", "q": 6, "c": 80000}], "efectivo": 1000, "desde": "2026-12-04"}.

Method (see skills/objective-market-analysis/references/calibration-backtest.md): each asset's past h-day moves in pesos are
divided by the volatility known that day and rescaled to today's volatility (half recent history, half option-implied), on
common dates so that correlations are kept. Every stock gets the same expected return (Cetes + premium): none is rewarded
for its past rise.

No figure rests on Yahoo alone. The dollar and Cboe's volatility indices come from the Fed's official series; the latest
closes are compared with Nasdaq, the Mexican exchange, the Treasury and the central banks (closes.mjs), and the majority
decides. --z also compares ten years of history. `NO COINCIDEN` lines need a third source: look it up in a connector
and pass it with --extra, e.g. {"eodhd": {"KO": {"2026-12-22": 93.28}}}.
"""
import argparse, base64, bisect, html, json, math, os, random, re, struct, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from multiprocessing import get_context
from statistics import mean
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
UA = {"User-Agent": "Mozilla/5.0 (objective-market-analysis)"}
NY, LAM = ZoneInfo("America/New_York"), 0.94
START = date(2007, 11, 26)
HOLIDAYS = {date.fromisoformat(x) for x in (
    "2026-01-01 2026-01-19 2026-02-16 2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26 2026-12-25 "
    "2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24 "
    "2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25").split()}
EARLY = {date.fromisoformat(x) for x in "2026-11-27 2026-12-24 2027-11-26 2028-07-03 2028-11-24".split()}


FIRST_CETES = {"2026-12-03": 6.20}  # auction of 1 December, older than the first table that was read
CETES_URL = "https://www.banxico.org.mx/SieInternet/consultarDirectorioInternetAction.do?sector=22&accion=consultarCuadro&idCuadro=CF107&locale=es"


def session(d):
    return d.weekday() < 5 and d not in HOLIDAYS


def add_sessions(d, h):
    while h:
        d += timedelta(days=1)
        h -= session(d)
    return d


def close_utc(d):
    return datetime(d.year, d.month, d.day, 13 if d in EARLY else 16, tzinfo=NY).astimezone(timezone.utc)


def quant(xs, p):
    k = p * (len(xs) - 1)
    lo = int(k)
    return xs[lo] + (xs[min(lo + 1, len(xs) - 1)] - xs[lo]) * (k - lo)


def get(url, tries=3, read=json.load):
    for k in range(tries):
        try:
            return read(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40))
        except Exception as e:
            err = e
            time.sleep(1 + k)
    raise err


def chart(sym, cache):
    """Daily history from 1998: {date: (close, adjusted close)}, the live meta block and the splits."""
    fn = os.path.join(cache, sym.replace("^", "_").replace("=", "_") + ".json")
    if os.path.exists(fn) and time.time() - os.path.getmtime(fn) < 300:
        r = json.load(open(fn))
    else:
        p1 = int(datetime(1998, 1, 1, tzinfo=timezone.utc).timestamp())
        r = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?period1={p1}&period2={int(time.time())}&interval=1d&events=split")["chart"]["result"][0]
        json.dump(r, open(fn, "w"))
    q = r["indicators"]["quote"][0]["close"]
    if sym.endswith("=X"):  # a currency's daily "close" is that of the day before since 2018 and its dates are a day off in summer
        o = r["indicators"]["quote"][0]["open"]  # midnight in London: the evening before in New York
        return {datetime.fromtimestamp(t + 6 * 3600, tz=timezone.utc).date(): (x, x) for t, x in zip(r["timestamp"], o[1:]) if x}, r["meta"], {}
    a = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") or q
    off = r["meta"].get("gmtoffset", 0)
    return {datetime.fromtimestamp(t + off, tz=timezone.utc).date(): (x, y) for t, x, y in zip(r["timestamp"], q, a) if x and y}, r["meta"], (r.get("events") or {}).get("splits") or {}


def holdings_on(d, pf, ops):
    """The portfolio as it was at the close of day d: undoes, newest first, every change made after it."""
    cur = pf
    for o in ops:
        traded = (o.get("op") or {}).get("f")  # a trade counts on its own date, even if it was registered later
        if traded <= d.isoformat() if traded else datetime.fromisoformat(o["t"].replace("Z", "+00:00")) <= close_utc(d):
            break
        cur = o["antes"]
    return cur


def account_closes(done, pf, ops, fxc, raw, agreed):
    """Adds to the saved closes, {day: {...}}, those that are missing. One with a price that a single source gave is provisional (the Mexican
    exchange publishes its closing price an hour or more after the others): during the next five sessions every run works it out again."""
    recent = sorted(fxc)[-5:]
    for d in sorted(fxc):
        k, held, tot = d.isoformat(), holdings_on(d, pf, ops), 0.0
        old = done.get(k)
        sure, of = (old or {}).get("f", (0, 0))
        if k < pf.get("desde", k) or old and not (d in recent and sure < of):
            continue
        for p in held["posiciones"]:
            h = raw.get(p["k"]) or {}
            ks = [x for x in h if x <= d]
            if not ks:
                break  # a symbol without prices would understate the account: leave the day out
            tot += p["q"] * h[max(ks)][0] * (1 if p["k"].endswith(".MX") else fxc[d])
        else:
            sure = sum(agreed(p["k"], d) > 1 for p in held["posiciones"])
            done[k] = {**(old or {}), **dict(d=k, inv=round(tot, 2), ef=held["efectivo"], total=round(tot + held["efectivo"], 2), fx=round(fxc[d], 4), f=[sure, len(held["posiciones"])])}


def beside_market(done, spy, ops):
    """Adds to each saved close what the app needs to compare the account with the market: `sp`, the S&P 500 fund in dollars, and `ap`,
    the pesos that came in or out of the account by that close, as the app wrote them in its change log."""
    days, moved = sorted(date.fromisoformat(d) for d in done), {}
    for o in ops:
        d = next((d for d in days if close_utc(d) >= datetime.fromisoformat(o["t"].replace("Z", "+00:00"))), None)
        if d and o.get("ap"):
            moved[d] = round(moved.get(d, 0) + o["ap"], 2)
    since = ops[-1]["t"][:10] if len(ops) >= 40 else ""  # a full log has lost older changes: their days keep what was saved
    for d in days:
        r = done[d.isoformat()]
        if d in spy:
            r.setdefault("sp", round(spy[d][0], 4))
        if d.isoformat() > since:
            r.pop("ap", None)
            if moved.get(d):
                r["ap"] = moved[d]


def auctions(text, saved=()):
    """28-day Cetes, [[settlement date, % a year], ...]: Banxico's table shows the last three weekly auctions, what was saved before is kept."""
    t = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"(?s)<(script|style).*?</\1>", "", text))))
    block = t.partition("Mostrar elementos de Cetes a 28 días")[2].partition("Mostrar elementos de Cetes a 91")[0]
    m = re.search(r"Observaciones de Tasa de rendimiento 3/ ((?:\d\d/\d\d/\d{4} )+)((?:\d+\.\d\d(?: ?\d{3})? |N/E )+)", block)
    if not m:
        raise ValueError("la tabla de subastas cambió de forma")
    days, rates = m[1].split(), re.findall(r"\d+\.\d\d|N/E", m[2])
    if len(days) != len(rates):
        raise ValueError(f"{len(days)} fechas y {len(rates)} tasas")
    new = {f"{d[6:]}-{d[3:5]}-{d[:2]}": float(r) for d, r in zip(days, rates) if r != "N/E" and 1 < float(r) < 40}
    return [[d, r] for d, r in sorted({**FIRST_CETES, **dict(saved), **new}.items())]


def fx_closes():
    """USD/MXN at each US close, from hourly bars. Only used when closes.mjs cannot run."""
    r = get("https://query1.finance.yahoo.com/v8/finance/chart/MXN=X?range=60d&interval=1h")["chart"]["result"][0]
    ts, cl = r["timestamp"], r["indicators"]["quote"][0]["close"]
    bars = [(t, c) for t, c in zip(ts, cl) if c]
    out = {}
    d = datetime.fromtimestamp(bars[0][0], tz=timezone.utc).date() + timedelta(days=1)
    now = datetime.now(timezone.utc)
    while d <= now.astimezone(NY).date():
        if session(d) and close_utc(d) <= now:
            end = close_utc(d).timestamp()
            prev = [c for t, c in bars if t < end]
            if prev:
                out[d] = prev[-1]
        d += timedelta(days=1)
    return out, bars[-1][1]


def vol_path(r, H):
    """Function i -> daily variance known at day i for horizon H (r[0] is a placeholder)."""
    n = len(r)
    v = sum(x * x for x in r[1:61]) / 60
    e, cs = [0.0] * n, [0.0] * n
    e[0] = v
    for i in range(1, n):
        v = LAM * v + (1 - LAM) * r[i] ** 2
        e[i], cs[i] = v, cs[i - 1] + r[i] ** 2

    def f(i):
        y1 = (cs[i] - cs[max(0, i - 252)]) / min(252, max(i, 1))
        if H <= 40:
            return (e[i] + y1) / 2
        y3 = (cs[i] - cs[max(0, i - 756)]) / min(756, max(i, 1))
        level = (y1 + y3) / 2
        return level + (e[i] - level) * (1 - 0.97 ** H) / (H * 0.03)
    return f


CLOSES = os.path.join(REPO, "skills/objective-market-analysis/scripts/closes.mjs")
OFFICIAL = ("MXN=X", "^VIX", "^VXN", "^VIX3M")  # the Fed publishes their official history


def other_sources(fn, uni, syms, since, mine=None, extra=None):
    """Closes of every provider: {symbol: {date: {c, ok, no, s}}} and the sources that failed. mine = Yahoo's, if already here."""
    args = ["node", CLOSES, *(s + (":etf" if uni.get(s, {}).get("etf") else "") for s in syms), "--since", since.isoformat(), "--json", fn]
    px = {**(extra or {}), **({"yahoo": mine} if mine else {})}
    if mine:
        args.append("--no-yahoo")
    if px:
        json.dump(px, open(fn + ".in", "w"))
        args += ["--extra", fn + ".in"]
    try:
        if os.path.exists(fn):
            os.remove(fn)
        done = subprocess.run(args, cwd=REPO, capture_output=True, text=True, timeout=240)
        if not os.path.exists(fn):
            raise OSError(done.stderr.strip()[-160:] or "sin respuesta")
        r = json.load(open(fn))
        return r["q"], r["fallas"]
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        print("no se pudo consultar otras fuentes:", str(e)[:160], file=sys.stderr)
        return {}, {"todas": str(e)[:120]}


class Sources:
    """Replaces and confirms Yahoo's closes before anything is computed with them."""

    def __init__(self, uni, out, extra=None, saved=None):
        self.uni, self.out, self.extra, self.saved, self.q, self.fallas = uni, out, dict(extra or {}), saved or {}, {}, {}
        for k, rows in self.saved.items():  # some sources only publish the current day, so what they said before is kept
            for d, _, s, *_ in rows:
                for src, p in s.items():
                    if src != "yahoo":
                        self.extra.setdefault(src, {}).setdefault(k, {}).setdefault(d, p)

    @staticmethod
    def hours(meta):
        """Start and end of today's session. For Yahoo Seoul still ends at 15:00; since 2016 it ends at 15:30."""
        s = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
        start, end = s.get("start", 0), s.get("end", 0)
        return start, max(end, start + 23400) if end and meta.get("exchangeTimezoneName") == "Asia/Seoul" else end

    @staticmethod
    def lagging(meta):
        """Some exchanges' quotes come up to 20 minutes late: right after the bell the last price is still one from before it (closes.mjs)."""
        end = Sources.hours(meta)[1]
        return end > 0 and 0 <= time.time() - end < 25 * 60 and (meta.get("regularMarketTime") or 0) < end - 60

    @staticmethod
    def finished(raw, meta):
        """Dates with a close: during a session, today's bar holds a price."""
        start, end = Sources.hours(meta)
        end = datetime.fromtimestamp(start + meta.get("gmtoffset", 0), tz=timezone.utc).date() if time.time() < end or Sources.lagging(meta) else date.max
        return [d for d in sorted(raw) if d < end]

    @staticmethod
    def last_close(raw, meta):
        """Around midnight in New York Yahoo leaves the day's bar empty, and some days stay so: its quote of a finished session is the
        close."""
        (start, end), t = Sources.hours(meta), meta.get("regularMarketTime")
        if raw and t and meta.get("regularMarketPrice") and not start <= time.time() < end and not Sources.lagging(meta):
            day = datetime.fromtimestamp(t + meta.get("gmtoffset", 0), tz=timezone.utc).date()
            if day not in raw:
                near = raw[max(raw)]
                raw[day] = (meta["regularMarketPrice"], meta["regularMarketPrice"] * near[1] / near[0])

    def remember(self, k, raw):
        """Closes Yahoo gave on their day and has since lost, from the app's saved document, on today's scale (a split may have come after)."""
        mine = {date.fromisoformat(r[0]): r[2]["yahoo"] for r in self.saved.get(k, []) if "yahoo" in r[2]}
        scale = next((raw[d][0] / p for d, p in mine.items() if d in raw), None)
        for d, p in mine.items():
            if scale and d not in raw:
                near = raw[max(raw)]
                raw[d] = (p * scale, p * scale * near[1] / near[0])

    def apply(self, raw, meta):
        fx, today = "MXN=X", datetime.now(NY).date()
        for k in raw:
            if k != fx:
                self.last_close(raw[k], meta.get(k, {}))  # what Yahoo says now goes before what it said when a session saved it
                self.remember(k, raw[k])
        since, old = today - timedelta(days=14), other_sources(os.path.join(self.out, "oficial.json"), self.uni, OFFICIAL, date(1998, 1, 1), extra=self.extra)[0]
        for k in OFFICIAL:
            if k == fx:  # today's fixing in Frankfurt is not a close
                old[k] = {d: x for d, x in old.get(k, {}).items() if d < today.isoformat() or "yahoo" in x["s"]}
            days = {date.fromisoformat(d): (x["c"], x["c"]) for d, x in old.get(k, {}).items()}
            if len(days) > 2000:
                raw[k] = days if k == fx else {**raw.get(k, {}), **days}
        if old.get(fx):  # at the US close since 2024, at noon (the Fed) before
            self.fxc = {date.fromisoformat(d): x["c"] for d, x in old[fx].items() if "yahoo" in x["s"] and d >= (today - timedelta(days=60)).isoformat()}
            self.fxnow = meta[fx]["regularMarketPrice"]
        else:
            self.fxc, self.fxnow = fx_closes()
            raw[fx] = {**raw.get(fx, {}), **{d: (v, v) for d, v in self.fxc.items()}}
        mine = {k: {d.isoformat(): raw[k][d][0] for d in self.finished(raw[k], meta.get(k, {})) if d >= since} for k in raw if k in self.uni and k != fx}
        q, self.fallas = other_sources(os.path.join(self.out, "recientes.json"), self.uni, list(mine), since, mine, self.extra)
        self.q = {k: v for k, v in q.items() if k in mine}
        self.q[fx] = {d: x for d, x in old.get(fx, {}).items() if d >= since.isoformat()}
        for k, days in self.q.items():
            for d, x in days.items():
                day, had = date.fromisoformat(d), raw[k].get(date.fromisoformat(d))
                if x["no"]:
                    print(f"NO COINCIDEN {k} {d}: " + ", ".join(f"{s} {p:g}" for s, p in x["s"].items()) + f". Se usa {x['c']:g}" + ("" if len(x["ok"]) > 1 else ", sin confirmar"))
                if k != fx and (had is None or "yahoo" in x["no"] or k.endswith(".MX")):  # empty in Yahoo, contradicted, or the exchange's own
                    near = had or raw[k][max(raw[k])]
                    raw[k][day] = (x["c"], near[1] * x["c"] / near[0] if had else x["c"] * near[1] / near[0])

    def agreed(self, k, d):
        """How many sources agree on a close."""
        return len(self.q.get(k, {}).get(d.isoformat(), {}).get("ok", []))

    def document(self, now, past=None):
        """The last two closes of every symbol with what each source says, for the app."""
        q = {}
        for k, days in self.q.items():
            r7 = lambda o: {s: float(f"{p:.7g}") for s, p in o.items()}
            q[k] = [[d, float(f"{days[d]['c']:.7g}"), r7(days[d]["s"]), *([r7(days[d]["h"])] if "h" in days[d] else [])] for d in sorted(days)[-2:][::-1]]
        return dict(t=now, q=q, fallas=self.fallas, **({"historia": past} if past else {}))


def dividends(out, uni, saved=None):
    """Dividends of every US symbol from Yahoo and Nasdaq, for the app. What was saved before is kept: on the ex-date the cut of the
    previous close is the only source for New York's shares, and payment dates of foreign companies come from their own notices."""
    fn, near = os.path.join(out, "dividendos_crudos.json"), os.path.join(out, "recientes.json")
    args = ["node", CLOSES.replace("closes.mjs", "dividends.mjs"), *(s + (":etf" if u.get("etf") else "") for s, u in uni.items() if re.fullmatch(r"[A-Z][A-Z-]*", s)), "--json", fn]
    try:
        if os.path.exists(fn):
            os.remove(fn)
        done = subprocess.run(args + (["--closes", near] if os.path.exists(near) else []), cwd=REPO, capture_output=True, text=True, timeout=120)
        if not os.path.exists(fn):
            raise OSError(done.stderr.strip()[-160:] or "sin respuesta")
        new = json.load(open(fn))
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        print("no se pudo consultar los dividendos:", str(e)[:160], file=sys.stderr)
        new = dict(d={}, sig={}, fallas={"todas": str(e)[:120]})
    limit, rows = (date.today() - timedelta(days=430)).isoformat(), {}
    for doc in (saved or {}, new):  # the second one wins
        for k, days in doc.get("d", {}).items():
            for ex, s, *more in days:
                if k in uni and ex >= limit:
                    r = rows.setdefault(k, {}).setdefault(ex, [ex, {}, None, None])
                    r[1].update({n: float(f"{x:.6g}") for n, x in s.items()})
                    r[2], r[3] = (more[0] if more else None) or r[2], (more[1] if len(more) > 1 else None) or r[3]
    d = {k: [r if r[3] else r[:3] for _, r in sorted(days.items(), reverse=True)] for k, days in sorted(rows.items())}
    return dict(d=d, sig=new["sig"] or (saved or {}).get("sig", {})), new["fallas"]


def history_check(sources, raw, uni):
    """Ten years of daily closes in Yahoo against Nasdaq and the Fed. A close is wrong when it leaves and returns in one day; a
    lasting change of level is a spin-off that each provider adjusts in its own way."""
    since = datetime.now(NY).date() - timedelta(days=3652)
    keys = [k for k, u in uni.items() if k in raw and u.get("t") not in ("vol", "tasa", "fx") and not k.endswith((".MX", ".KS")) and k != "^KS11"]
    q, _ = other_sources(os.path.join(sources.out, "historia_cruda.json"), uni, keys, since, {k: {d.isoformat(): v[0] for d, v in raw[k].items() if d >= since} for k in keys})
    n, seen, bad, moved = 0, set(), [], 0
    for k, days in q.items():
        for src in ("nasdaq", "fed"):
            both = [(d, days[d]["s"]["yahoo"], days[d]["s"][src]) for d in sorted(days) if "yahoo" in days[d]["s"] and src in days[d]["s"]]
            n += len(both)
            seen |= {k} if both else set()
            level = both[0][1] / both[0][2] if both else 1
            for i in range(1, len(both) - 1):
                here, after = (both[j][1] / both[j][2] for j in (i, i + 1))
                if abs(here / level - 1) > 0.005 and abs(after / level - 1) < 0.004:
                    bad.append([k, both[i][0], both[i][1], both[i][2], src])  # gone the next day: that close is wrong
                    continue
                moved += abs(here / level - 1) > 0.005
                level = here
    return dict(t=datetime.now(timezone.utc).isoformat(timespec="seconds"), desde=since.isoformat(), n=n, claves=len(seen), malos=len(bad), ajustes=moved, lista=bad[:30]) if n else None


class Model:
    """Joint filtered history of every symbol, in pesos."""

    def __init__(self, uni, cache, cetes, prima, sources=None):
        self.uni, self.cetes, self.prima = uni, cetes / 100, prima / 100
        need = [k for k, u in uni.items() if u.get("t") not in ("vol", "tasa", "ref", "fx")]
        proxies = {u["px"][0] for u in uni.values() if "px" in u}
        self.syms = need
        allsym = sorted(set(uni) | proxies | {"SPY", "MXN=X"})
        with ThreadPoolExecutor(8) as ex:
            got = dict(zip(allsym, ex.map(lambda s: self.safe(s, cache), allsym)))
        self.raw = {s: v[0] for s, v in got.items() if v}
        self.meta = {s: v[1] for s, v in got.items() if v}
        self.events = {s: v[2] for s, v in got.items() if v}
        self.missing = [s for s, v in got.items() if not v]
        if sources:
            sources.apply(self.raw, self.meta)
        self.cal = sorted(d for d in self.raw["SPY"] if d >= START)
        self.n = len(self.cal)
        fx = self.asof({d: v[1] for d, v in self.raw["MXN=X"].items()})
        self.fxr = [0.0] + [math.log(fx[i] / fx[i - 1]) for i in range(1, self.n)]
        self.usd = {}
        for s in need:
            if s in self.raw:
                self.usd[s] = self.returns(s)

    @staticmethod
    def safe(s, cache):
        try:
            return chart(s, cache)
        except Exception as e:
            print("sin datos:", s, str(e)[:80], file=sys.stderr)
            return None

    def asof(self, m):
        ks = sorted(m)
        out = []
        for d in self.cal:
            i = bisect.bisect_right(ks, d) - 1
            out.append(m[ks[i]] if i >= 0 else None)
        return out

    def returns(self, s):
        v = self.asof({d: x[1] for d, x in self.raw[s].items()})
        r = [None] + [math.log(v[i] / v[i - 1]) if v[i] and v[i - 1] else None for i in range(1, self.n)]
        if "px" in self.uni[s]:
            b, k = self.uni[s]["px"]
            w = self.asof({d: x[1] for d, x in self.raw[b].items()})
            r = [x if x is not None else (k * math.log(w[i] / w[i - 1]) if i and w[i] and w[i - 1] else None) for i, x in enumerate(r)]
        return [x if x is not None else 0.0 for x in r]

    def splits(self, s, since):
        """[(date, new units, old units)] from that date on."""
        ev = ((datetime.fromtimestamp(e["date"], tz=timezone.utc).date(), e["numerator"], e["denominator"]) for e in self.events.get(s, {}).values())
        return sorted(x for x in ev if x[0] >= since)

    def kind(self, s):
        return self.uni.get(s, {}).get("t", "acc")

    def mxn(self, s):
        if s.endswith(".MX") or self.kind(s) == "idx":
            return self.usd[s]
        return [a + b for a, b in zip(self.usd[s], self.fxr)]

    def z(self, r, H):
        f, n = vol_path(r, H), self.n
        c = [0.0] * n
        for i in range(1, n):
            c[i] = c[i - 1] + r[i]
        out = []
        for j in range(252, n - H):
            v = f(j)
            out.append((c[j + H] - c[j]) / math.sqrt(v * H) if v > 1e-10 else 0.0)
        m = mean(out)
        return [x - m for x in out], math.sqrt(f(n - 1) * H)

    def drift(self, s, H):
        yr, k = H / 252, self.kind(s)
        if k == "idx":
            return (0.041 + self.prima) * yr
        return (self.cetes + (self.prima if k == "acc" else 0)) * yr


def scale(m, iv, s, H):
    """Volatility multiplier toward the option market: sqrt((1 + k^2) / 2), k = implied / model."""
    key = "20" if H <= 40 else "125"
    b = m.uni[s].get("iv", s)
    x = (iv.get(b) or {}).get(key)
    if not x or b not in m.usd:
        return 1.0, None
    sd = math.sqrt(vol_path(m.usd[b], H)(m.n - 1) * H)
    k = x["iv"] * math.sqrt(x["dias"] / 365) / sd if sd else 1.0
    k *= math.sqrt(H * 365 / 252 / x["dias"])  # same horizon on both sides
    return math.sqrt((1 + k * k) / 2), k


def coverage(m, weights, cash, H, start=1000):
    """How the simulator would have done with today's weights: at each past date it only sees windows already finished.

    One test every H sessions, so the results do not overlap. `extra` is how much more the holdings rose than the model
    assumes (they are held because they rose); abajo2 and arriba2 repeat the count without it, which tests the width.
    """
    n, rate, acc = m.n, m.cetes * H / 252, (m.cetes + m.prima) * H / 252
    hist = {}
    for s in weights:
        r = m.mxn(s)
        f, c, z = vol_path(r, H), [0.0] * n, [0.0] * n
        for i in range(1, n):
            c[i] = c[i - 1] + r[i]
        for j in range(252, n - H):
            v = f(j)
            z[j] = (c[j + H] - c[j]) / math.sqrt(v * H) if v > 1e-10 else 0.0
        hist[s] = (c, f, z)
    rows = []
    for t in range(start, n - H, H):
        k = t - H + 1 - 252  # windows finished by day t
        port, real = [cash * rate] * k, cash * rate
        for s, w in weights.items():
            c, f, z = hist[s]
            past = z[252:252 + k]
            mz, sd = sum(past) / k, math.sqrt(f(t) * H)
            x = [math.exp((v - mz) * sd) for v in past]
            g = (1 + (rate if m.kind(s) == "no" else acc)) / (sum(x) / k)
            port = [a + w * (b * g - 1) for a, b in zip(port, x)]
            real += w * (math.exp(c[t + H] - c[t]) - 1)
        port.sort()
        rows.append((m.cal[t], real, quant(port, 0.05), quant(port, 0.95), quant(port, 0.5), sum(p < 0 for p in port) / k))
    N = len(rows)
    if N < 20:
        return None
    extra = mean(r[1] - r[4] for r in rows)
    part = lambda hit: round(sum(map(hit, rows)) / N, 3)
    return dict(n=N, desde=rows[0][0].isoformat(), hasta=rows[-1][0].isoformat(), abajo=part(lambda r: r[1] < r[2]), arriba=part(lambda r: r[1] > r[3]),
                perdio=part(lambda r: r[1] < 0), dicho=round(mean(r[5] for r in rows), 3), extra=round(extra, 4),
                abajo2=part(lambda r: r[1] - extra < r[2]), arriba2=part(lambda r: r[1] - extra > r[3]))


def coverage_one(job):
    s, H, start = job
    return coverage(coverage_alone.model, {s: 1.0}, 0.0, H, start)


def coverage_alone(m, H=20):
    """The same count for every symbol on its own, since it has its own prices, all together: whether the risk that the page
    shows for a single position holds."""
    jobs = [(s, H, max(1000, bisect.bisect_left(m.cal, min(m.raw[s])))) for s in m.usd if m.kind(s) in ("acc", "no")]
    coverage_alone.model = m
    with ProcessPoolExecutor(mp_context=get_context("fork")) as ex:  # the forks share the model
        got = [c for c in ex.map(coverage_one, jobs, chunksize=4) if c]
    n = sum(c["n"] for c in got)
    return dict(n=n, simbolos=len(got), desde=min(c["desde"] for c in got), **{k: round(sum(c["n"] * c[k] for c in got) / n, 3) for k in ("abajo", "arriba", "perdio", "dicho")}) if n else None


def options(uni, targets, out):
    script = os.path.join(REPO, "skills/objective-market-analysis/scripts/nasdaq_options.mjs")
    syms = sorted({u.get("iv", k) for k, u in uni.items() if u.get("t") not in ("vol", "tasa", "ref", "fx") and not k.endswith(".MX")} - {"^NDX", "^SOX", "^GSPC"})
    args = ["node", script, *[s + (":etf" if uni.get(s, {}).get("etf") else "") for s in syms], "--near", ",".join(f"{h}={d}" for h, d in targets.items()), "--levels", "-20,-10,-5,0,5,10,20", "--json", out]
    try:
        subprocess.run(args, cwd=REPO, capture_output=True, text=True, timeout=240)
        return json.load(open(out))
    except Exception as e:
        print("opciones no disponibles:", str(e)[:120], file=sys.stderr)
        return {}


INDICES = (("^NDX", "^VXN", "QQQ"), ("^SOX", None, "SMH"), ("^GSPC", "^VIX", "SPY"))  # index, its volatility index, its options
LEVELS = (-0.20, -0.10, -0.05, 0.0, 0.05, 0.10, 0.20)


def index_history(m, ix, vx, H):
    """Dates, cumulative log price and daily variance (from prices, and averaged with the volatility index if there is one)."""
    px = {d: x[0] for d, x in m.raw[ix].items()}
    vol = {d: x[0] for d, x in m.raw[vx].items()} if vx else None
    ds = sorted(d for d in px if vol is None or d in vol)
    r = [0.0] + [math.log(px[ds[i]] / px[ds[i - 1]]) for i in range(1, len(ds))]
    c = [0.0] * len(ds)
    for i in range(1, len(ds)):
        c[i] = c[i - 1] + r[i]
    f = vol_path(r, H)
    return ds, c, f, (lambda i: (f(i) + (vol[ds[i]] / 100) ** 2 / 252) / 2) if vol else f


def odds_test(m, H, start=1250):
    """The odds of index_odds at past dates, without options (no history) and seeing only windows already finished."""
    def chance(xs, t):  # xs sorted
        if t < 0:
            return bisect.bisect_right(xs, t) / len(xs)
        return bisect.bisect_left(xs, 0.0) / len(xs) if t == 0 else 1 - bisect.bisect_left(xs, t) / len(xs)
    rows = []
    for ix, vx, _ in INDICES:
        ds, c, f, g = index_history(m, ix, vx, H)
        n = len(ds)
        z = [(c[j + H] - c[j]) / math.sqrt(g(j) * H) if j >= 252 else 0.0 for j in range(n - H)]
        raw = [math.exp(c[j + H] - c[j]) - 1 for j in range(n - H)]
        for t in range(start, n - H, H):
            past, sd = z[252:t - H + 1], math.sqrt(g(t) * H)
            mz = mean(past)
            a, b = (sorted(math.exp((v - k) * sd) - 1 for v in past) for k in (0.0, mz))
            base = sorted(raw[252:t - H + 1])
            for th in LEVELS:
                hit = raw[t] <= th if th < 0 else (raw[t] < 0 if th == 0 else raw[t] >= th)
                rows.append((ds[t], (0.55 * chance(a, th) + 0.20 * chance(b, th)) / 0.75, chance(base, th), int(hit)))
    err = lambda i: sum((x[i] - x[3]) ** 2 for x in rows)
    cal = []
    for lo, hi, name in ((0, 0.1, "menos de 10%"), (0.1, 0.2, "10 a 20%"), (0.2, 0.3, "20 a 30%"), (0.3, 0.4, "30 a 40%"), (0.4, 1.01, "40% o más")):
        s = [x for x in rows if lo <= x[1] < hi]
        if s:
            cal.append(dict(b=name, n=len(s), dicho=round(mean(x[1] for x in s), 3), real=round(mean(x[3] for x in s), 3)))
    return dict(n=len(rows) // len(LEVELS), desde=min(x[0] for x in rows).isoformat(), mejora=round(1 - err(1) / err(2), 3), cal=cal)


def index_odds(m, iv, H, due):
    """Probability strip for each index: 55% rescaled history with its drift, 20% without, 25% option prices.

    Each index uses its whole history (from 1998, so that 2000-2002 counts), not the joint calendar of the simulator.
    """
    T = LEVELS
    res = []
    for ix, vx, opt in INDICES:
        ds, c, f, g = index_history(m, ix, vx, H)
        n = len(ds)
        idx = range(252, n - H)
        z = [(c[j + H] - c[j]) / math.sqrt(g(j) * H) for j in idx]
        mz = mean(z)
        sd = math.sqrt(g(n - 1) * H)
        x = (iv.get(opt) or {}).get("20" if H <= 40 else "125")
        if x and (H > 40 or not vx):
            sd = math.sqrt((f(n - 1) * H + x["iv"] ** 2 * H / 252) / 2)
        a, b = [math.exp(v * sd) - 1 for v in z], [math.exp((v - mz) * sd) - 1 for v in z]
        base = [math.exp(c[j + H] - c[j]) - 1 for j in idx]
        out = {}
        for t in T:
            hit = (lambda v, t=t: v <= t) if t < 0 else ((lambda v: v < 0) if t == 0 else (lambda v, t=t: v >= t))
            p = [sum(map(hit, xs)) / len(xs) for xs in (a, b, base)]
            o = (x or {}).get("p", {}).get(f"{round(t * 100)}")
            mix = 0.55 * p[0] + 0.20 * p[1]
            out[f"{round(t * 100)}"] = dict(p=round(mix + 0.25 * o if o is not None else mix / 0.75, 3), base=round(p[2], 3), opc=o)
        a.sort()
        b.sort()
        mixq = lambda q: 0.73 * quant(a, q) + 0.27 * quant(b, q)
        res.append(dict(k=ix, n=m.uni[ix]["n"], base=m.meta[ix]["regularMarketPrice"], h=H, vence=due, p=out, indep=len(z) // H, desde=ds[0].isoformat(),
                        p5=round(mixq(0.05), 4), p10=round(mixq(0.10), 4), p50=round(mixq(0.50), 4), p90=round(mixq(0.90), 4), p95=round(mixq(0.95), 4)))
    return res


def plain(claim):
    """A claim without its closing technical note in brackets; the log keeps the whole text."""
    s = claim.rstrip(". ")
    if s.endswith(")"):
        depth = 0
        for i in range(len(s) - 1, 0, -1):
            depth += (s[i] == ")") - (s[i] == "(")
            if depth == 0:
                return s[:i].rstrip(" ,;")
    return claim


LOG = "calibration/forecasts.jsonl"


def all_forecasts():
    """The log of this copy plus what other sessions saved in other branches, so that no session shows an older record."""
    rows = lambda text: [json.loads(x) for x in text.splitlines() if x.strip()]
    git = lambda *a: subprocess.run(["git", "-C", REPO, *a], capture_output=True, text=True, timeout=60)
    key = lambda r: (r["created"], r["symbol"], r["horizon"], r["claim"])
    out = {key(r): r for r in rows(open(os.path.join(REPO, LOG)).read())}
    mine, solved = len(out), 0
    try:
        git("fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*")
        for ref in git("for-each-ref", "--format=%(refname)", "refs/remotes/origin").stdout.split():
            got = git("show", f"{ref}:{LOG}")
            for r in rows(got.stdout) if got.returncode == 0 else []:
                old = out.get(key(r))
                if old is None or ("outcome" in r and "outcome" not in old):
                    solved += old is not None
                    out[key(r)] = r
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        print("no se revisaron las otras ramas:", str(e)[:100], file=sys.stderr)
    if len(out) > mine or solved:
        print(f"REGISTRO atrasado en esta copia: en otras ramas hay {len(out) - mine} pronósticos más y {solved} ya calificados. Tráelos antes de agregar nuevos.")
    return sorted(out.values(), key=lambda r: (r["created"], r["id"]))


def track(rows):
    pr = [r for r in rows if r["kind"] == "prob" and "outcome" in r]
    rg = [r for r in rows if r["kind"] == "range" and "outcome" in r]
    b = lambda xs: sum((r["prob"] - r["outcome"]) ** 2 for r in xs) / len(xs) if xs else None
    rng = random.Random(0)
    sims = sorted(sum((r["prob"] - (rng.random() < r["prob"])) ** 2 for r in pr) / len(pr) for _ in range(8000)) if pr else [0]
    cal = []
    for lo in range(0, 100, 20):
        g = [r for r in pr if lo <= r["prob"] * 100 < lo + 20 + (lo == 80)]
        if g:
            cal.append(dict(b=f"{lo}–{lo + 20}%", n=len(g), dicho=round(mean(r["prob"] for r in g), 3), real=round(mean(r["outcome"] for r in g), 3)))
    ref = [r for r in pr if r.get("ref") is not None]
    hab = 1 - b(ref) / (sum((r["ref"] - r["outcome"]) ** 2 for r in ref) / len(ref)) if ref else None
    items = []
    for r in rows:
        x = dict(i=r["id"], c=plain(r["claim"])[:200], k=r["symbol"], h=r["horizon"], s=r["start_date"], v=add_sessions(date.fromisoformat(r["start_date"]), r["horizon"]).isoformat(), b=round(r["start_price"], 4))
        x.update(dict(p=r["prob"], op=r["op"], th=r["threshold"]) if r["kind"] == "prob" else dict(lo=r["low"], hi=r["high"], cob=r.get("coverage", 0.8)))
        if "outcome" in r:
            x.update(o=r["outcome"], r=round(r["realized"], 4), d=r.get("resolved"), f=r.get("sources"))
        items.append(x)
    return dict(dobles=sum(len(r.get("sources") or []) > 1 for r in pr + rg), brier=round(b(pr), 3) if pr else None, esperado=round(sum(r["prob"] * (1 - r["prob"]) for r in pr) / len(pr), 3) if pr else None,
                banda=[round(sims[int(0.05 * len(sims))], 3), round(sims[int(0.95 * len(sims)) - 1], 3)], n=len(pr), nr=len(rg), aciertos_rango=round(mean(r["outcome"] for r in rg), 3) if rg else None,
                direccion=[round(b([r for r in pr if r["threshold"] == 0]) or 0, 3), sum(r["threshold"] == 0 for r in pr)], magnitud=[round(b([r for r in pr if r["threshold"] != 0]) or 0, 3), sum(r["threshold"] != 0 for r in pr)],
                habilidad=round(hab, 3) if hab is not None else None, cal=cal, items=items)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--salida", required=True)
    ap.add_argument("--cartera")
    ap.add_argument("--operaciones", help="the app's change log, to value past closes with the holdings of that day")
    ap.add_argument("--cierres", help="closes already saved: they are kept, and only the missing days and the provisional ones are worked out")
    ap.add_argument("--z", action="store_true")
    ap.add_argument("--sin-opciones", action="store_true")
    ap.add_argument("--iv", help="reuse an options file written by an earlier run")
    ap.add_argument("--cetes", type=float, help="28-day Cetes; by default, the last auction in Banxico's table")
    ap.add_argument("--prima", type=float, default=4.5)
    ap.add_argument("--extra", help="closes from a connector, to settle a NO COINCIDEN")
    ap.add_argument("--dividendos", help="the dividendos document already saved: its sources and payment dates are kept")
    ap.add_argument("--fuentes", help="the fuentes document already saved: its ten-year check is kept, and its closes fill the days Yahoo has lost")
    a = ap.parse_args()
    out = a.salida
    cache = os.path.join(out, "cache")
    os.makedirs(cache, exist_ok=True)
    if os.path.commonpath([os.path.abspath(out), REPO]) == REPO:
        sys.exit("--salida must be outside the repository: the output can hold private data")
    save = lambda name, d: json.dump(d, open(os.path.join(out, name + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
    uni = json.load(open(os.path.join(HERE, "universo.json")))["simbolos"]
    t0 = time.time()
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    known = json.load(open(a.fuentes)) if a.fuentes else {}
    src = Sources(uni, out, json.load(open(a.extra)) if a.extra else None, known.get("q"))
    cetes = known.get("cetes") or []
    try:
        cetes = auctions(get(CETES_URL, 2, lambda r: r.read().decode("utf8", "replace")), cetes)
    except Exception as e:
        print("Banxico no dio la subasta de Cetes:", str(e)[:120], file=sys.stderr)
    a.cetes = a.cetes or (cetes[-1][1] if cetes else sys.exit("Falta la tasa de Cetes: pásala con --cetes"))
    m = Model(uni, cache, a.cetes, a.prima, src)
    today = m.cal[-1]
    due = {str(h): add_sessions(today, h) for h in (20, 125)}
    ivf = a.iv or os.path.join(out, "opciones.json")
    iv = json.load(open(a.iv)) if a.iv else ({} if a.sin_opciones else options(uni, due, ivf))
    risk = dict(t=now, base=today.isoformat(), cetes=a.cetes, prima=a.prima, costo=0.29, isr=10, h={})
    for H in (20, 125):
        sig, local, zs, ks = {}, {}, {}, {}
        for s in m.syms:
            if s not in m.usd:
                continue
            mu, k = scale(m, iv, s, H)
            z, sd = m.z(m.mxn(s), H)
            sig[s] = round(sd * mu, 5)
            zs[s] = z
            if k:
                ks[s] = round(k, 2)
            lz, lsd = (z, sd) if s.endswith(".MX") or m.kind(s) == "idx" else m.z(m.usd[s], H)
            raw = [math.exp(x * lsd * mu) - 1 for x in lz]
            d = ((m.cetes if s.endswith(".MX") else 0.041) + (m.prima if m.kind(s) != "no" else 0)) * H / 252
            av = mean(raw)
            y = sorted((1 + x) * (1 + d) / (1 + av) - 1 for x in raw)
            local[s] = dict(bajo=round(sum(x < 0 for x in y) / len(y), 3), p5=round(quant(y, .05), 4), p50=round(quant(y, .5), 4), p95=round(quant(y, .95), 4), vol=round(lsd * mu / math.sqrt(H / 252), 3))
        risk["h"][str(H)] = dict(vence=due[str(H)].isoformat(), sig=sig, local=local, impl=ks)
        fz, fsd = m.z(m.fxr, H)
        risk["h"][str(H)]["sig"]["USD"] = round(fsd, 5)
        zs["USD"] = fz
        if a.z:
            names = list(zs)
            n = len(zs["SPY"])
            buf = bytearray()
            for s in names:
                buf += struct.pack(f"<{n}h", *[max(-32767, min(32767, round(x * 1000))) for x in zs[s]])
            save(f"z{H}", dict(simbolos=names, n=n, escala=1000, desde=m.cal[252].isoformat(), hasta=m.cal[-1 - H].isoformat(), indep=n // H, b64=base64.b64encode(bytes(buf)).decode()))
    risk["tipo"] = {s: m.kind(s) for s in m.usd} | {"USD": "usd"}
    risk["solas"] = coverage_alone(m)
    save("riesgo", risk)
    save("pronosticos", dict(t=now, indices=index_odds(m, iv, 20, due["20"].isoformat()) + index_odds(m, iv, 125, due["125"].isoformat()),
                             prueba={str(H): odds_test(m, H) for H in (20, 125)}))
    save("historial", dict(t=now, **track(all_forecasts())))
    days = m.cal[-252:]
    ser = {}
    for s in uni:
        if s in m.raw and uni[s].get("t") not in ("ref",):
            v = m.asof({d: x[0] for d, x in m.raw[s].items()})[-252:]
            ser[s] = [None if x is None else float(f"{x:.5g}") for x in v]
    save("series", dict(t=now, fechas=[d.isoformat() for d in days], s=ser))
    fxc, fxnow = src.fxc, src.fxnow
    past = history_check(src, m.raw, uni) if a.z else known.get("historia")
    save("fuentes", src.document(now, past) | dict(cetes=cetes))
    q = {}
    for s in uni:
        if s in m.raw:
            seen = m.meta[s].get("regularMarketTime")
            # Yahoo sometimes leaves the current day's bar empty, so the previous close is looked up by date, not by position
            day = datetime.fromtimestamp((seen or time.time()) + m.meta[s].get("gmtoffset", 0), tz=timezone.utc).date()
            before = [d for d in m.raw[s] if d < day]
            close = m.raw[s][day][0] if src.agreed(s, day) > 1 else m.meta[s]["regularMarketPrice"]  # the agreed close, once there is one
            q[s] = [round(close, 4), round(m.raw[s][max(before)][0], 4), seen]
    q["MXN=X"][0] = round(fxnow, 4)
    save("cotiz", dict(t=now, q=q, fx=round(fxnow, 4)))
    paid, unread = dividends(out, uni, json.load(open(a.dividendos)) if a.dividendos else None)
    save("dividendos", dict(t=now, **paid))
    cut = [f"{k} {r[1]}" for k, days in paid["d"].items() for r in days if r[0] == today.isoformat()]
    if a.cartera:
        pf = json.load(open(a.cartera))
        ops = json.load(open(a.operaciones)).get("items", []) if a.operaciones else []
        done = {r["d"]: r for r in json.load(open(a.cierres)).get("dias", [])} if a.cierres else {}
        account_closes(done, pf, ops, fxc, m.raw, src.agreed)
        beside_market(done, m.raw["SPY"], ops)
        save("cierres", dict(t=now, dias=[done[d] for d in sorted(done)][-400:]))
        worth = {}
        for p in pf["posiciones"]:
            if p["k"] in m.usd and p["k"] in q:
                worth[p["k"]] = worth.get(p["k"], 0) + p["q"] * q[p["k"]][0] * (1 if p["k"].endswith(".MX") else fxnow)
        total = sum(worth.values()) + pf["efectivo"]
        if worth and total > 0:
            risk["prueba"] = {str(H): coverage(m, {k: v / total for k, v in worth.items()}, pf["efectivo"] / total, H) for H in (20, 125)}
            save("riesgo", risk)
        for p in pf["posiciones"]:  # prices are already adjusted for splits, the units typed by the person are not
            for x in m.splits(p["k"], today - timedelta(days=30)):
                print(f"SPLIT de {p['k']}: {x[1]:g} por {x[2]:g} el {x[0]}. Confirma que los títulos de la cartera ya estén ajustados.")
    if cut or unread:
        print("dividendos que dejan el precio hoy:", "; ".join(cut) or "ninguno", f"| no respondieron {unread}" if unread else "")
    miss = [s for s in m.syms if s not in m.usd]
    last = max((max(x) for x in src.q.values() if x), default="ninguno")
    two = sum(len(x[max(x)]["ok"]) > 1 for x in src.q.values() if x)
    print(f"fuentes: {two} de {len(src.q)} últimos cierres ({last}) confirmados por dos o más" + (f" | fallaron {src.fallas}" if src.fallas else "")
          + (f" | historia: {past['n']:,} cierres de 10 años comparados, {past['malos']} distintos" if past else "") + f" | Cetes {a.cetes:g}%" + (f", colocados el {cetes[-1][0]}" if cetes else ""))
    print(f"listo en {time.time() - t0:.0f} s | base {today} | vencen {due['20']} y {due['125']} | opciones {sum(1 for v in iv.values() if v)} simbolos | sin historia {miss or 'ninguna'} | sin datos {m.missing or 'ninguno'}")


if __name__ == "__main__":
    main()
