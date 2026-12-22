#!/usr/bin/env python3
"""Writes the CSV that becomes the app's live price sheet in Google Sheets (GOOGLEFINANCE formulas, public tickers only).

Usage: python3 hoja.py OUT.csv [SYM=EXCHANGE:TICKER ...]   # extra symbols are appended
Upload the CSV to Google Drive as a spreadsheet; the app reads it back as CSV and Google refreshes it on each read.
"""
import csv, json, os, sys
U = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "universo.json")))["simbolos"]
extra = dict(a.split("=", 1) for a in sys.argv[2:])
F = '"yyyy-mm-dd hh:mm:ss"'
rows = [["clave", "fuente", "precio", "previo", "hora", "retraso", "sic", "sic_hora"]]
for k, g in [*((k, u["g"]) for k, u in U.items()), *extra.items()]:
    i = len(rows) + 1
    if g.startswith("CURRENCY:"):
        rows.append([k, g, f'=GOOGLEFINANCE(B{i})', f'=INDEX(GOOGLEFINANCE(B{i},"price",WORKDAY(TODAY(),-1)),2,2)', f"=TEXT(NOW(),{F})", 0, "", ""])
        continue
    sic = U.get(k, {}).get("sic")
    rows.append([k, g, f'=GOOGLEFINANCE(B{i},"price")', f'=GOOGLEFINANCE(B{i},"closeyest")', f'=TEXT(GOOGLEFINANCE(B{i},"tradetime"),{F})', f'=GOOGLEFINANCE(B{i},"datadelay")',
                 f'=GOOGLEFINANCE("BMV:{sic}","price")' if sic else "", f'=TEXT(GOOGLEFINANCE("BMV:{sic}","tradetime"),{F})' if sic else ""])
csv.writer(open(sys.argv[1], "w", newline="")).writerows(rows)
print(len(rows) - 1, "claves;", sum(1 for r in rows for c in r if "GOOGLEFINANCE" in str(c)), "formulas (limite de Google: 1000)")
