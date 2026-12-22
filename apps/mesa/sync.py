#!/usr/bin/env python3
"""Computes everything the Mesa app shows: risk, forecasts, track record, price series and session quotes.

Usage (from the repo, after npm run build):
  python3 apps/mesa/sync.py --salida DIR [--cartera cartera.json [--operaciones ops.json] [--cierres cierres.json]]
                            [--z] [--sin-opciones | --iv opciones.json] [--cetes 6.35] [--prima 4.5]

Writes JSON documents into DIR (never into the repo): riesgo, pronosticos, historial, series, cotiz, and cierres when
--cartera is given; --z also writes z20.json and z125.json, the joint history the simulator uses.
The portfolio, its change log and the earlier closes are the app's own documents, e.g.
{"posiciones": [{"k": "SPY", "q": 6, "c": 80000}], "efectivo": 1000, "desde": "2026-12-04"}.

Method (see skills/objective-market-analysis/references/calibration-backtest.md): each asset's past h-day moves in pesos are
divided by the volatility known that day and rescaled to today's volatility (half recent history, half option-implied), on
common dates so that correlations are kept. Every stock gets the same expected return (Cetes + premium): none is rewarded
for its past rise.
"""
import argparse, base64, bisect, json, math, os, random, struct, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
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


def get(url, tries=3):
    for k in range(tries):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40))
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


def fx_closes():
    """USD/MXN at each US close, from hourly bars (Yahoo's own daily close for MXN=X is unreliable)."""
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


class Model:
    """Joint filtered history of every symbol, in pesos."""

    def __init__(self, uni, cache, cetes, prima):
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


def options(uni, targets, out):
    script = os.path.join(REPO, "skills/objective-market-analysis/scripts/nasdaq_options.mjs")
    etf = set("SPY RSP QQQ QQQM QLD SMH XLP XLV XLU XLE XLF GLD GLDM IAU TLT BIL EWW AIA XBI".split())
    syms = sorted({u.get("iv", k) for k, u in uni.items() if u.get("t") not in ("vol", "tasa", "ref", "fx") and not k.endswith(".MX")} - {"^NDX", "^SOX", "^GSPC"})
    args = ["node", script, *[s + (":etf" if s in etf else "") for s in syms], "--near", ",".join(f"{h}={d}" for h, d in targets.items()), "--levels", "-20,-10,-5,0,5,10,20", "--json", out]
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
            x.update(o=r["outcome"], r=round(r["realized"], 4), d=r.get("resolved"))
        items.append(x)
    return dict(brier=round(b(pr), 3) if pr else None, esperado=round(sum(r["prob"] * (1 - r["prob"]) for r in pr) / len(pr), 3) if pr else None,
                banda=[round(sims[int(0.05 * len(sims))], 3), round(sims[int(0.95 * len(sims)) - 1], 3)], n=len(pr), nr=len(rg), aciertos_rango=round(mean(r["outcome"] for r in rg), 3) if rg else None,
                direccion=[round(b([r for r in pr if r["threshold"] == 0]) or 0, 3), sum(r["threshold"] == 0 for r in pr)], magnitud=[round(b([r for r in pr if r["threshold"] != 0]) or 0, 3), sum(r["threshold"] != 0 for r in pr)],
                habilidad=round(hab, 3) if hab is not None else None, cal=cal, items=items)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--salida", required=True)
    ap.add_argument("--cartera")
    ap.add_argument("--operaciones", help="the app's change log, to value past closes with the holdings of that day")
    ap.add_argument("--cierres", help="closes already saved: they are kept and only missing days are added")
    ap.add_argument("--z", action="store_true")
    ap.add_argument("--sin-opciones", action="store_true")
    ap.add_argument("--iv", help="reuse an options file written by an earlier run")
    ap.add_argument("--cetes", type=float, default=6.35, help="28-day Cetes, last auction (Tuesdays); 6.35 is that of 2026-12-22")
    ap.add_argument("--prima", type=float, default=4.5)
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
    m = Model(uni, cache, a.cetes, a.prima)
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
    fxc, fxnow = fx_closes()
    q = {}
    for s in uni:
        if s in m.raw:
            seen = m.meta[s].get("regularMarketTime")
            # Yahoo sometimes leaves the current day's bar empty, so the previous close is looked up by date, not by position
            day = datetime.fromtimestamp((seen or time.time()) + m.meta[s].get("gmtoffset", 0), tz=timezone.utc).date()
            before = [d for d in m.raw[s] if d < day]
            q[s] = [round(m.meta[s]["regularMarketPrice"], 4), round(m.raw[s][max(before)][0], 4), seen]
    q["MXN=X"][0] = round(fxnow, 4)
    save("cotiz", dict(t=now, q=q, fx=round(fxnow, 4)))
    if a.cartera:
        pf = json.load(open(a.cartera))
        ops = json.load(open(a.operaciones)).get("items", []) if a.operaciones else []
        done = {r["d"]: r for r in json.load(open(a.cierres)).get("dias", [])} if a.cierres else {}
        for d in sorted(fxc):
            if d.isoformat() in done or d.isoformat() < pf.get("desde", d.isoformat()):
                continue
            held, tot = holdings_on(d, pf, ops), 0.0
            for p in held["posiciones"]:
                h = m.raw.get(p["k"]) or {}
                ks = [x for x in h if x <= d]
                if not ks:
                    break  # a symbol without prices would understate the account: leave the day out
                tot += p["q"] * h[max(ks)][0] * (1 if p["k"].endswith(".MX") else fxc[d])
            else:
                done[d.isoformat()] = dict(d=d.isoformat(), inv=round(tot, 2), ef=held["efectivo"], total=round(tot + held["efectivo"], 2), fx=round(fxc[d], 4))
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
    miss = [s for s in m.syms if s not in m.usd]
    print(f"listo en {time.time() - t0:.0f} s | base {today} | vencen {due['20']} y {due['125']} | opciones {sum(1 for v in iv.values() if v)} simbolos | sin historia {miss or 'ninguna'} | sin datos {m.missing or 'ninguno'}")


if __name__ == "__main__":
    main()
