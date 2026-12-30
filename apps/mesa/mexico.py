#!/usr/bin/env python3
"""How far New York's shares trade in Mexico (SIC) from their New York price in pesos, and how often each one trades there.

Usage: python3 apps/mesa/mexico.py --salida DIR      (once a month: Yahoo keeps 60 sessions of 5-minute bars)

Writes sic.json, for `mercado/sic`:
  {t, desde, hasta, dias, todas: [n, median, p95, over], apertura: [same], k: {SYMBOL: [days, n, median, p95, over]}}
n: trades seen, one per 5-minute bar; median and p95: size of the gap; over: share of them more than 1.5% away; apertura: those of the
first half hour of New York.

Each trade is compared with New York's price and the dollar of the same five minutes. A later price would measure something else: with the
20 minutes by which Mexico's quotes come late, 86 of 100 gaps above 1.5% were only New York's own movement (October to December 2026), so
the page never raises an alarm from the last trade in Mexico: it compares the price that the person types at that moment.
"""
import argparse, json, os, sys, time, urllib.parse, urllib.request
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

HERE, MX, FAR = os.path.dirname(os.path.abspath(__file__)), ZoneInfo("America/Mexico_City"), 0.015


def bars(sym):
    """[(second, price)] of the last 60 sessions, every 5 minutes; a bar without a trade has no price."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=60d&interval=5m"
    for k in range(3):
        try:
            r = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (objective-market-analysis)"}), timeout=40))["chart"]["result"][0]
            return [(t, c) for t, c in zip(r.get("timestamp") or [], r["indicators"]["quote"][0].get("close") or []) if c]
        except Exception as e:
            err = e
            time.sleep(1 + k)
    print(f"sin datos de {sym}: {str(err)[:80]}", file=sys.stderr)
    return []


def day(t):
    return datetime.fromtimestamp(t, MX).date().isoformat()


def at(xs, t, old):
    """The price of the bar that holds a moment, or the last one if it is at most `old` seconds before."""
    i = bisect_right(xs, (t, float("inf"))) - 1
    return xs[i][1] if i >= 0 and t - xs[i][0] <= old else None


def gaps(mx, ny, fx):
    """[(second, gap, in New York's first half hour)] of every trade in Mexico that has a price in New York at the same time."""
    first, out = {}, []
    for t, _ in ny:
        first.setdefault(day(t), t)
    for t, p in mx:
        n, f = at(ny, t, 600), at(fx, t, 1800)
        if n and f:
            out.append((t, p / (n * f) - 1, t - first[day(t)] < 1800))
    return out


def summary(xs):
    xs = sorted(abs(x) for x in xs)
    pick = lambda f: round(xs[min(len(xs) - 1, int(f * len(xs)))], 4)
    return [len(xs), pick(0.5), pick(0.95), round(sum(x > FAR for x in xs) / len(xs), 4)] if xs else [0, None, None, None]


def document(mx, ny, fx, now):
    """mx, ny: {SYMBOL: bars}. The days are those on which any of these shares traded in Mexico, since the first one they all could."""
    since = max(day(b[0][0]) for b in [fx, *(b for b in ny.values() if b)])
    mx = {k: [x for x in b if day(x[0]) >= since] for k, b in mx.items()}
    days, g = sorted({day(t) for b in mx.values() for t, _ in b}), {k: gaps(b, ny.get(k) or [], fx) for k, b in mx.items()}
    every = [x for v in g.values() for x in v]
    return dict(t=now, desde=days[0], hasta=days[-1], dias=len(days), todas=summary([x[1] for x in every]), apertura=summary([x[1] for x in every if x[2]]),
                k={k: [len({day(t) for t, _ in b}), *summary([x[1] for x in g[k]])] for k, b in sorted(mx.items())})


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--salida", required=True)
    a = a.parse_args()
    uni = {k: u["sic"] for k, u in json.load(open(os.path.join(HERE, "universo.json"), encoding="utf8"))["simbolos"].items() if u.get("sic")}
    with ThreadPoolExecutor(6) as ex:
        got = dict(zip(names := ["MXN=X", *uni, *(f"{s}.MX" for s in uni.values())], ex.map(bars, names)))
    doc = document({k: got[f"{s}.MX"] for k, s in uni.items()}, {k: got[k] for k in uni}, got["MXN=X"], datetime.now(timezone.utc).isoformat(timespec="seconds"))
    os.makedirs(a.salida, exist_ok=True)
    json.dump(doc, open(os.path.join(a.salida, "sic.json"), "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
    p = lambda x: "–" if x is None else f"{x:.2%}"
    print(f"{doc['desde']} a {doc['hasta']}, {doc['dias']} días | {doc['todas'][0]:,} operaciones: mediana {p(doc['todas'][1])}, 19 de 20 abajo de {p(doc['todas'][2])}, más de 1.5% en {p(doc['todas'][3])}"
          f" | primera media hora: {p(doc['apertura'][2])} y {p(doc['apertura'][3])}")
    print("se operan poco: " + ", ".join(f"{k} {v[0]}" for k, v in sorted(doc["k"].items(), key=lambda x: x[1][0]) if v[0] < doc["dias"] * 0.8))


if __name__ == "__main__":
    main()
