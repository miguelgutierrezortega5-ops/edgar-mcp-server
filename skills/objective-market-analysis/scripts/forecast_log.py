#!/usr/bin/env python3
"""Forecast log: record every probabilistic claim, resolve it against prices, score calibration.

Two kinds of forecast:
  prob   a binary event with a probability, e.g. "^SOX return over 5 trading days <= -3%" with p=0.35
  range  an interval with a stated coverage, e.g. "ASML next-day return between +4% and +9%" (coverage 0.8)

Commands
  add      python3 forecast_log.py add --kind prob --symbol ^SOX --horizon 5 --op le --threshold -0.03 --prob 0.35 --claim "SOX cae ≥3% en 5 días"
           python3 forecast_log.py add --kind range --symbol ASML --horizon 1 --low 0.04 --high 0.09 --coverage 0.8 --claim "..."
           Add --start-date/--start-price for a past forecast, and --outcome/--realized to record one already resolved.
  resolve  python3 forecast_log.py resolve        (fills outcomes whose horizon has passed, once two sources agree on the close)
  verify   python3 forecast_log.py verify         (checks every graded forecast against a second source; --write saves the result)
  score    python3 forecast_log.py score          (Brier score, what it would be if the probabilities were exact,
                                                   calibration by bucket, range coverage, every miss)

No forecast is graded on Yahoo's word alone: closes.mjs (needs Node and npm run build) brings Nasdaq, the Fed, the Mexican
exchange and the central banks. A close that only one source has waits up to a week for another; one that they dispute waits for a
person. Each graded row keeps its `sources`.

Log: JSON lines; path from --log (default ./forecasts.jsonl). In the edgar-mcp-server repo use calibration/forecasts.jsonl and commit it.
"""

import argparse
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

UA = "Mozilla/5.0 (objective-market-analysis)"
CLOSES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "closes.mjs")


def session(d):
    """Whether New York trades on a date, by its exchange's rules (Juneteenth is a holiday since 2022)."""
    y, m, wd = d.year, d.month, d.weekday()
    if wd > 4 or (m, wd, (d.day + 6) // 7) in ((1, 0, 3), (2, 0, 3), (9, 0, 1), (11, 3, 4)) or (m, wd) == (5, 0) and d.day > 24:
        return False
    for x in (date(y, 1, 1), date(y, 6, 19), date(y, 7, 4), date(y, 12, 25)):  # on a Saturday they move to Friday; on a Sunday, to Monday
        if d == x + timedelta(days={5: -1, 6: 1}.get(x.weekday(), 0)):
            return False
    a, b, c = y % 19, y // 100, y % 100
    h = (19 * a + b - b // 4 - (b - (b + 8) // 25 + 1) // 3 + 15) % 30
    n = (32 + 2 * (b % 4) + 2 * (c // 4) - h - c % 4) % 7
    k = h + n - 7 * ((a + 11 * h + 22 * n) // 451) + 114
    return d != date(y, k // 31, k % 31 + 1) - timedelta(days=2)  # Good Friday


def add_sessions(d, h):
    """The date h sessions of New York after d."""
    while h:
        d += timedelta(days=1)
        h -= session(d)
    return d


def due(fc):
    """The date a claim names. It counts New York's sessions for every symbol: currencies trade on its holidays and Mexico has others."""
    return add_sessions(date.fromisoformat(fc["start_date"]), fc["horizon"]).isoformat()


def due_on(days, d, sym):
    """The date whose close grades a forecast due on d: that one or, where another country's market did not open, its last one before.
    None while it is not known: a gap in the history of a New York symbol is a missing figure."""
    if d in days:
        return d
    abroad = not re.fullmatch(r"\^?[A-Z][A-Z-]*", sym)
    return max((x for x in days if x < d), default=None) if abroad and days and max(days) > d else None


def closes(sym, start):
    p1 = int(datetime.fromisoformat(start).replace(tzinfo=timezone.utc).timestamp()) - 86400 * 7
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}"
           f"?period1={p1}&period2={int(datetime.now(timezone.utc).timestamp())}&interval=1d")
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r:
        res = json.load(r)["chart"]["result"][0]
    # While a session is open its daily bar holds the live price, not a close: leave it out.
    session, now, quoted = res["meta"].get("currentTradingPeriod", {}).get("regular", {}), datetime.now(timezone.utc).timestamp(), res["meta"].get("regularMarketTime")
    # So does it for some minutes after the bell where quotes come up to 20 minutes late (lagging in closes.mjs).
    late = 0 <= now - session.get("end", 0) < 1500 and (quoted or 0) < session["end"] - 60
    open_from = session.get("start") if now < session.get("end", 0) or late else None
    ts, quote, out = res.get("timestamp") or [], res["indicators"]["quote"][0], {}
    if sym.endswith("=X"):  # a currency's daily "close" is that of the day before: use the next bar's opening, the evening in New York
        return [(datetime.fromtimestamp(t + 21600, tz=timezone.utc).date().isoformat(), float(o)) for t, o in zip(ts, quote["open"][1:]) if o]
    off = res["meta"].get("gmtoffset", 0)
    for t, c in zip(ts, quote["close"]):
        if c is not None and not (open_from and t >= open_from):
            out[datetime.fromtimestamp(t + off, tz=timezone.utc).date().isoformat()] = float(c)
    if quoted and res["meta"].get("regularMarketPrice") and not late and not session.get("start", 0) <= now < session.get("end", 0):
        # around midnight in New York the day's bar is empty: the quote of a finished session is its close
        out.setdefault(datetime.fromtimestamp(quoted + off, tz=timezone.utc).date().isoformat(), float(res["meta"]["regularMarketPrice"]))
    return sorted(out.items())


def every_source(symbols, since):
    """{symbol: {date: {"c": close, "ok": [sources that agree], "no": [sources that do not], "s": {source: close}}}}; None if it cannot run."""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            fn = os.path.join(tmp, "closes.json")
            done = subprocess.run(["node", CLOSES, *sorted(symbols), "--since", since, "--json", fn], capture_output=True, text=True, timeout=240)
            if not os.path.exists(fn):
                raise OSError(done.stderr.strip()[-160:])
            with open(fn) as f:
                return json.load(f)["q"]
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        print(f"Sin segunda fuente: {str(e)[:160]}", file=sys.stderr)
        return None


def read(path):
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


def write(path, rows):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def judge(fc, realized):
    if fc["kind"] == "prob":
        th = fc["threshold"]
        return int({"le": realized <= th, "lt": realized < th, "ge": realized >= th, "gt": realized > th}[fc["op"]])
    return int(fc["low"] <= realized <= fc["high"])


def cmd_add(a):
    rows = read(a.log)
    start_date, start_price = a.start_date, a.start_price
    if not start_price:
        px = closes(a.symbol, start_date or datetime.now(timezone.utc).date().isoformat())
        start_date, start_price = px[-1] if not start_date else next((d, c) for d, c in reversed(px) if d <= start_date)
    fc = {
        "id": max([r["id"] for r in rows], default=0) + 1,
        "created": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "kind": a.kind, "claim": a.claim, "symbol": a.symbol, "horizon": a.horizon,
        "start_date": start_date or datetime.now(timezone.utc).date().isoformat(), "start_price": start_price,
    }
    if a.kind == "prob":
        fc.update(op=a.op, threshold=a.threshold, prob=a.prob)
        if a.ref is not None:
            fc["ref"] = a.ref
    else:
        fc.update(low=a.low, high=a.high, coverage=a.coverage)
    if a.realized is not None:
        fc.update(realized=a.realized, outcome=judge(fc, a.realized), resolved=datetime.now(timezone.utc).date().isoformat())
    if a.note:
        fc["note"] = a.note
    rows.append(fc)
    write(a.log, rows)
    print(json.dumps(fc, ensure_ascii=False))


def cmd_resolve(a):
    rows, ready, px = read(a.log), [], {}
    for fc in rows:
        d = due(fc)
        if "outcome" in fc or date.today().isoformat() < d:
            continue
        k = (fc["symbol"], fc["start_date"])
        px[k] = px[k] if k in px else closes(*k)
        if px[k] and px[k][-1][0] >= d:
            ready.append((fc, d))
    seen = (every_source({fc["symbol"] for fc, _ in ready}, min(fc["start_date"] for fc, _ in ready)) if ready else {}) or {}
    changed = waiting = 0
    for fc, d in ready:
        mine = {x: {"c": c, "ok": ["yahoo"], "no": []} for x, c in px[(fc["symbol"], fc["start_date"])]}
        days = {x: y for x, y in {**mine, **seen.get(fc["symbol"], {})}.items() if x > fc["start_date"]}
        on = due_on(days, d, fc["symbol"])
        x = days.get(on)
        if not x or len(x["ok"]) < 2 and (x["no"] or (date.today() - date.fromisoformat(on)).days < 7):
            waiting += 1
            print(f"- #{fc['id']} espera " + (f"otra fuente ({fc['symbol']}, {on}): {'no coinciden ' + str(x['s']) if x['no'] else 'solo la tiene ' + x['ok'][0]}" if x else f"el cierre del {d} ({fc['symbol']})"))
            continue
        fc["realized"] = x["c"] / fc["start_price"] - 1
        fc["outcome"] = judge(fc, fc["realized"])
        fc["resolved"], fc["sources"] = on, x["ok"]
        changed += 1
    write(a.log, rows)
    print(f"Resueltos: {changed}. Pendientes: {sum(1 for r in rows if 'outcome' not in r)}" + (f", {waiting} de ellos en espera de una segunda fuente." if waiting else "."))


def cmd_verify(a):
    """Recomputes every graded forecast with the close that the sources agree on, and says what would change."""
    rows = read(a.log)
    graded = [r for r in rows if "outcome" in r]
    seen = every_source({r["symbol"] for r in graded}, min(r["start_date"] for r in graded)) if graded else {}
    if seen is None:
        return 1
    two, moved, lone = 0, [], []
    for r in graded:
        days = {d: x for d, x in seen.get(r["symbol"], {}).items() if d > r["start_date"]}
        on = due_on(days, due(r), r["symbol"])
        x = days.get(on)
        if not x or len(x["ok"]) < 2:
            lone.append(r["id"])
            continue
        two += 1
        now = x["c"] / r["start_price"] - 1
        if abs(now - r["realized"]) > 0.0005:
            moved.append(f"#{r['id']} {r['symbol']} {on}: {r['realized']:+.4f} → {now:+.4f}" + (f", el resultado cambia de {r['outcome']} a {judge(r, now)}" if judge(r, now) != r["outcome"] else ""))
        r["sources"] = x["ok"]
        if a.write:
            r["realized"], r["outcome"], r["resolved"] = now, judge(r, now), on
    print(f"Calificados: {len(graded)}. Con dos o más fuentes que coinciden: {two}. Sin segunda fuente: {lone or 'ninguno'}.")
    print("\n".join(["Diferencias mayores a 0.05 puntos:", *moved]) if moved else "Ningún resultado cambia.")
    if a.write:
        write(a.log, rows)
    return 0


def cmd_score(a):
    rows = read(a.log)
    probs = [r for r in rows if r["kind"] == "prob" and "outcome" in r]
    ranges = [r for r in rows if r["kind"] == "range" and "outcome" in r]
    pending = [r for r in rows if "outcome" not in r]
    print(f"Pronósticos: {len(rows)} | resueltos {len(probs) + len(ranges)} | pendientes {len(pending)}")
    if probs:
        brier = sum((r["prob"] - r["outcome"]) ** 2 for r in probs) / len(probs)
        base = sum(r["outcome"] for r in probs) / len(probs)
        ref = sum((base - r["outcome"]) ** 2 for r in probs) / len(probs)
        print(f"Brier (0 = perfecto, 0.25 = decir 50% siempre): {brier:.3f} con n={len(probs)}; referencia de frecuencia base {ref:.3f}")
        # What the same forecasts would score if every stated probability were exactly right: separates
        # luck from miscalibration. Independent draws; forecasts written the same week widen the band.
        rng = random.Random(0)
        sims = sorted(sum((r["prob"] - (rng.random() < r["prob"])) ** 2 for r in probs) / len(probs) for _ in range(20000))
        exp = sum(r["prob"] * (1 - r["prob"]) for r in probs) / len(probs)
        print(f"Si las probabilidades dadas fueran exactas: Brier esperado {exp:.3f}, rango 90% {sims[1000]:.3f}–{sims[18999]:.3f}; "
              f"{sum(1 for b in sims if b >= brier) / len(sims):.0%} de las veces saldría {brier:.3f} o peor")
        for name, grp in (("dirección (umbral 0)", [r for r in probs if r["threshold"] == 0]),
                          ("magnitud (umbral distinto de 0)", [r for r in probs if r["threshold"] != 0])):
            if grp:
                print(f"- {name}: Brier {sum((r['prob'] - r['outcome']) ** 2 for r in grp) / len(grp):.3f} con n={len(grp)}; "
                      f"esperado si exactas {sum(r['prob'] * (1 - r['prob']) for r in grp) / len(grp):.3f}")
        refs = [r for r in probs if r.get("ref") is not None]
        if refs:
            b_own = sum((r["prob"] - r["outcome"]) ** 2 for r in refs) / len(refs)
            b_ref = sum((r["ref"] - r["outcome"]) ** 2 for r in refs) / len(refs)
            print(f"Habilidad contra la frecuencia histórica de cada evento (n={len(refs)}): {1 - b_own / b_ref:+.0%} (Brier {b_own:.3f} contra {b_ref:.3f})")
        print("| Probabilidad dada | n | Frecuencia real |")
        print("|---|---|---|")
        for lo in (0, .2, .4, .6, .8):
            b = [r for r in probs if lo <= r["prob"] < lo + .2 or (lo == .8 and r["prob"] == 1)]
            if b:
                print(f"| {lo:.0%}–{lo + .2:.0%} | {len(b)} | {sum(r['outcome'] for r in b) / len(b):.0%} |")
    if ranges:
        hit = sum(r["outcome"] for r in ranges) / len(ranges)
        nominal = [r["coverage"] for r in ranges if r.get("coverage")]
        print(f"Rangos: aciertos {hit:.0%} (n={len(ranges)}) frente a cobertura declarada media {sum(nominal) / len(nominal):.0%}" if nominal else f"Rangos: aciertos {hit:.0%} (n={len(ranges)})")
    misses = [r for r in rows if "outcome" in r and ((r["kind"] == "range" and r["outcome"] == 0) or (r["kind"] == "prob" and abs(r["prob"] - r["outcome"]) >= 0.5))]
    for r in misses:
        print(f"- Fallo #{r['id']} ({r['start_date']}): {r['claim']} → realizado {r['realized'] * 100:+.1f}%")
    for r in pending:
        print(f"- Pendiente #{r['id']} ({r['start_date']}, {r['horizon']} días): {r['claim']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--log", default="forecasts.jsonl")
    sub = ap.add_subparsers(dest="cmd", required=True)
    ad = sub.add_parser("add")
    ad.add_argument("--kind", choices=["prob", "range"], required=True)
    ad.add_argument("--claim", required=True)
    ad.add_argument("--symbol", required=True)
    ad.add_argument("--horizon", type=int, required=True, help="sesiones de Nueva York, para cualquier símbolo")
    ad.add_argument("--op", choices=["le", "lt", "ge", "gt"])
    ad.add_argument("--threshold", type=float)
    ad.add_argument("--prob", type=float)
    ad.add_argument("--low", type=float)
    ad.add_argument("--high", type=float)
    ad.add_argument("--coverage", type=float)
    ad.add_argument("--start-date")
    ad.add_argument("--start-price", type=float)
    ad.add_argument("--realized", type=float, help="retorno realizado si ya se conoce")
    ad.add_argument("--note")
    ad.add_argument("--ref", type=float, help="frecuencia histórica del evento (clim de calibrate.py), para medir habilidad")
    sub.add_parser("resolve")
    ve = sub.add_parser("verify")
    ve.add_argument("--write", action="store_true", help="guarda las fuentes y el resultado confirmado")
    sub.add_parser("score")
    a = ap.parse_args()
    if a.cmd == "add":
        if a.kind == "prob" and None in (a.op, a.threshold, a.prob):
            ap.error("prob necesita --op, --threshold y --prob")
        if a.kind == "range" and None in (a.low, a.high):
            ap.error("range necesita --low y --high")
        cmd_add(a)
    elif a.cmd == "resolve":
        cmd_resolve(a)
    elif a.cmd == "verify":
        return cmd_verify(a)
    else:
        cmd_score(a)


if __name__ == "__main__":
    sys.exit(main())
