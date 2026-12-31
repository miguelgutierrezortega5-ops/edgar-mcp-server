# Mesa de mercado

A phone app for one investor: what the account is worth now, what moved it, how likely each outcome is, a simulator for
changes and a desk of analysts that answers questions. It is a private claude.ai artifact (HTML, no server). It cannot
trade: GBM offers no public API, so holdings are typed in the app or sent to the chat as a screenshot.

**Nothing private belongs in this folder.** The portfolio, the artifact's link, the price sheet's id and the scheduled
task ids live in the app's own database. To find the app from any session, list the artifacts and look for
"Mesa de mercado".

| File | What it is |
| --- | --- |
| `index.html`, `app.js` | The page: five tabs (Hoy, Pronóstico, Mesa, Simular, Cartera), live prices, forms |
| `engine.js` | Every calculation: market clock, price sheet, account, simulator, alerts, Spanish formats. Tested by `test/mesa.test.mjs` |
| `universo.json` | Symbols the app knows: Google ticker, Mexican (SIC) ticker, sector, proxies for short histories |
| `hoja.py` | Writes the CSV that becomes the live price sheet (GOOGLEFINANCE formulas) in Google Drive |
| `sync.py` | Computes risk, index odds, track record, series and closes, and compares every price between sources; run by the analysis session |
| `mexico.py` | Measures how far New York's shares trade in Mexico from their New York price, and how often. Once a month |
| `entorno.mjs` | Gathers market gauges, headlines and official filings, each with its source and date |
| `titulares.mjs` | The news feeds, the words that tie a headline to a symbol, and what is left out |
| `resumen.mjs` | Prints the account, risk, scenarios and alerts from the same documents and engine as the page |

## Where the numbers come from

- **Live prices:** a Google Sheet with public tickers, read through the viewer's Google Drive connector every minute
  while the market is open. US prices have no delay, Mexico 20 minutes, Cboe indices about 15.
- **Second live source:** FMP's free plan, for the few companies it covers, the S&P 500, the VIX and the dollar, every 20 minutes
  at most, and the same share's price in Mexico (SIC) converted to dollars.
- **What an order in Mexico should cost:** New York's live price times the dollar. The person types the price that GBM shows and the page
  says how far it is, what that is in pesos, and how unusual: `mexico.py` measured 37,000 trades of October to December 2026 against New
  York in the same five minutes, and 19 of 20 were within 0.55% (1.2% in the first half hour). There is no alarm on Mexico's last trade:
  it comes 20 minutes late, and 86 of 100 gaps above 1.5% seen that way were New York's own movement.
- **No price rests on Yahoo alone.** `sync.py` compares each close (through the skill's `closes.mjs`) with Nasdaq, the Mexican
  exchange, the Treasury, Banco de México, the ECB and the Fed; the page adds Google and FMP. The majority decides. Each symbol's
  sheet lists who said what, and Cartera sums it up. The dollar and Cboe's indices come from official series, because Yahoo's
  daily dollar is a day late and its VIX has wrong days. `--z` repeats the comparison over ten years.
  Some nights Yahoo leaves the day's close empty, or loses it for good, and the Mexican exchange only publishes the current day: the
  closes already saved in `mercado/fuentes` (`--fuentes`) fill those gaps, so always pass that document.
  Seoul, Taipei, Mexico and Cboe quote up to 20 minutes late: right after their bell the last price is not the close, and no script takes
  it for one (`lagging`); `quote.mjs` marks it as "AÚN NO ES EL CIERRE". Yahoo has Seoul closing at 15:00: it does at 15:30 (`hoursOf`).
- **Fallback:** the prices saved by the last session (`cotiz`). Every screen says which one it is using and its hour.
- **Day's change:** units held since the previous close × (price × dollar now − previous close × dollar at that close),
  plus what was bought or sold today at the price paid. The dollar at the close comes from `cierres`. Once a session has saved a
  close, that day is told with the dollar of the close (`atClose`), as in the written alerts, and what the dollar does later goes
  on its own line until the next session opens.
- **Dividends:** from Yahoo and Nasdaq (the skill's `dividends.mjs`). On the ex-date a share trades without its dividend, and some
  sources lower the previous close by that amount while others do not: `asTraded` puts back the price it did close at, so the change
  in pesos is what the account lost, and the dividend is shown apart as money owed. A limit counts the change with the dividend. Each
  one belongs to whoever held the share the day before; they are not in the total until the person updates the cash. Dates marked
  as estimated repeat last year's (within 7 days in 95% of 1,013 cases of ten years); irregular payers get none.
- **Simulator:** 20 or 125-session windows since 2008 on common dates, in pesos, rescaled to today's volatility (half
  history, half options). All stocks get the same expected return. `engine.js` reproduces `sync.py` to the peso.
- **Backtest:** with today's holdings, `sync.py` repeats the simulator on one date every 20 (and 125) sessions since 2011, with
  only the windows finished by then, and counts how often the result fell outside its 5–95% range. The app shows it next
  to the forecasts. Today's holdings are known winners, so it also reports the count without that extra gain.
- **Against the market:** the Cartera tab puts the account, since its first saved close, beside the same money in the S&P 500 (its fund SPY,
  in pesos, with dividends), in 28-day Cetes renewed at each auction, and in both, split as the account was between shares and cash on
  the first day (`versus`). The last one is the fair rival: what is left of the difference comes from the positions. The account gets the
  interest of its cash and the dividends that its total does not show yet. Money that comes in or goes out does so on the same day in the
  four. `Sim.apart` says how far apart the positions and the index end by chance alone; tested every 20 sessions since 2011 with one
  portfolio, 3% ended below that range and 2% above it (5% expected), leaving out the extra gain of holdings already known to have won.
- **Deposits:** when the person types their cash, the app proposes how much of the change is a deposit or a withdrawal and how much is
  interest and dividends (`deposit`), and they can correct it. It is saved as `ap` with the change, and `sync.py` copies it to the close.
- **Each position on its own:** the Cartera tab shows what 100 pesos in each one risk in a month (`Sim.alone`), and the quick answers
  receive it. `sync.py` runs the same backtest for every symbol by itself and saves the count in `riesgo.solas`: over 10,122 cases
  since 2011, 4.9% ended below the 5–95% range and 7.9% above it.
- **Index odds:** 55% rescaled history since 1998, 20% the same without its drift, 25% option prices. `sync.py` also computes
  them, without options, at every past date since 2002 and compares them with what happened (`prueba`).
- **Alarms on the data itself:** a price that the second source contradicts, a move above 30% without confirmation, a price
  that no longer matches the last session's (a split) and an account that does not match the previous close by more than 1%.

## Database

Rules: the root is readable and writable by the owner only; `data/users/<owner>` is private. From a session use the
`ArtifactData` tool, collection `data/users/me`. Read a document before writing it and pass `if_version`.

| Document | Written by | Content |
| --- | --- | --- |
| `mercado/riesgo`, `pronosticos`, `historial`, `series` | `sync.py` | Volatilities and drifts (and `prueba`, the backtest of the current holdings, and `solas`, that of each symbol by itself), index odds, forecast log and score (`tipos` and `sesgo`: rises and falls apart, with what luck alone would give), one year of closes |
| `mercado/fuentes` | `sync.py` | `q: {SYMBOL: [[date, close, {source: price}, {source: market price at that source's hour}?], the day before]}`, `historia` (the ten-year comparison), `cetes: [[settlement date, % a year], ...]`, `fallas` |
| `mercado/dividendos` | `sync.py` | `d: {SYMBOL: [[ex-date, {source: dollars per share}, payment date or null, note?], ...]}`, `sig: {SYMBOL: [estimated ex-date, dollars or null]}`. A session may add the payment date or a `sec` amount from the company's own notice: later runs keep it |
| `mercado/termometro`, `titulares` | `entorno.mjs` | Gauges with value, percentile, source and date; headlines and SEC filings by symbol |
| `mercado/sic` | `mexico.py` | `desde, hasta, dias`; `todas` and `apertura`: `[trades, median gap, gap that 19 of 20 stay under, share above 1.5%]`; `k: {SYMBOL: [days with trades, the same four]}` |
| `mercado/noticias` | session | `items: [{t, x: text in Spanish, k?: symbols, m: [{n: outlet, u: link}]}]`. Only facts with two outlets or an official source |
| `mercado/agenda` | session | `items: [{t: ISO instant or f: date, n, nota?, k?: symbol(s), conf?: false}]` |
| `mercado/ideas` | session | Cheap-stock filter: `titulo, nota, vence, filas[]` |
| `data/users/me/cartera` | **the person, in the app** | `posiciones: [{k, n, q, c, g}], efectivo, efe, tasa, act, desde`; `efe` is the day the cash was typed: dividends paid later are not in it. A session changes it only when the person sends a newer portfolio in the chat |
| `data/users/me/operaciones` | app | Change log, newest first, 40 at most; `antes` is the portfolio before each change, `ap` the pesos that came in (or out, negative) with it |
| `data/users/me/cierres` | `sync.py` | Account value and dollar at each US close, with `sp`, the S&P 500 fund, and `ap`, the money that came in or out. `f: [positions with two sources, positions]`: while the first is smaller the day is provisional, and the runs of the next five sessions work it out again; after that it never changes |
| `data/users/me/cotiz` | `sync.py` | Last prices seen by a session |
| `data/users/me/mesa` | session | Last meeting: `titulo, correccion?, resumen, roles[{r, dice, puntos[{e, x}]}], baja[], sube[], invalida[]` |
| `data/users/me/alertas` | session | `items: [{t, titulo, txt, urgente}]`, newest first, 14 at most |
| `data/users/me/config` | session and app | `hoja` (sheet id), `despertador` (task the app fires), `fmp`, `umbrales` (alert limits, edited in the app) |
| `data/users/me/buzon/pedidos/*` | app, answered by the session | `{t, tipo, estado, q}`; the session adds `r` (Markdown), `tr`, `estado: "listo"` |

## Updating it from a session

```bash
D=<a directory outside the repository>
# 1. save cartera, operaciones and cierres from the database into $D (ArtifactData get, out_dir)
python3 apps/mesa/sync.py --salida $D/sal --cartera $D/cartera.json --operaciones $D/operaciones.json --cierres $D/cierres.json --fuentes $D/fuentes.json --dividendos $D/dividendos.json
node apps/mesa/entorno.mjs --salida $D/sal                # then read the whole of $D/sal/lectura.txt and write noticias.json
node apps/mesa/resumen.mjs $D [--mover EF:SPY:10000]      # the same numbers the app shows, to write an alert or an answer
# 2. write riesgo, pronosticos, historial, series, fuentes, dividendos, termometro, titulares, noticias (mercado) and cotiz, cierres
#    (data/users/me) in one ArtifactData batch
```

**In a scheduled run nobody is there to answer.** Until the alert is in the app and on the phone, use only this repository's scripts,
web search, page reading and the `Artifact` tools. A data connector (EODHD, FMP, Fiscal.ai, Alpha Vantage, TipRanks, Drive) or a tool
that manages scheduled tasks may ask for approval, and that stops the run: they go last. If the session restarts halfway, go on from the
last finished step; never end the turn with the work half done.

Even writing to the database can wait for an approval: on the night of 23 December it held the alert for an hour. So the order is: the
notification to the phone, the alert written in the chat, the `ArtifactData` batch, and then whatever else. When a write comes back as
not approved after a restart, nothing was saved: send the same batch again.

Leave the tools that manage scheduled tasks out of a run altogether, even to read the list: on 30 December that one call waited eight and a
half hours for an answer and left the afternoon's work half done, although the project's settings allow it.

**EODHD** (allowed since 23 December 2026, as long as it answers) confirms the same afternoon what the Fed publishes a day later, and
SK Hynix and Samsung, which have nobody else. One call per symbol to `get_historical_stock_prices` with `start_date` three days ago: `^GSPC` is
GSPC.INDX, `^VIX` VIX.INDX, `^VIX3M` VIX3M.INDX, `^VXN` VXN.INDX (a day late), `000660.KS` 000660.KO, `005930.KS`
005930.KO. The free plan gives 20 calls a day, from 4 PM Pacific. Write them as `{"eodhd": {SYMBOL: {DATE: close}}}`, run `sync.py`
again with `--extra` and update `mercado/fuentes`.
- Use the daily closes only. Its live price is a copy of Yahoo's, down to the hour and the rounding, so it confirms nothing. The daily
  close is its own: on 6 February 2026 Yahoo had the VIX at 20.37, and EODHD at 17.76, like Cboe. The Kospi (KS11.INDX) is not: it comes
  from Yahoo, in 32 bits (5139.0898 for 5139.09). `closes.mjs` leaves out any symbol with such a close; confirm the Kospi in the press.
- When the Mexican exchange's page does not answer, its shares are there too, as SYMBOL.MX. On some days that is the last trade
  and not the official price (2 of 5 in December 2026); the one used is Yahoo's quote, which repeats the exchange's.
- `get_historical_dividends` brings the payment dates of New York's shares. Add them to `mercado/dividendos` under `eodhd`. For Brazil it
  seems to give the amount after that country's withholding.

When `sync.py` prints `NO COINCIDEN`, get the close from a third source (the exchange's page; with the person present, EODHD's connector covers Mexico and Korea too), save it as
`{"SOURCE": {"SYMBOL": {"2026-12-22": 14.33}}}` and run it again with `--extra`. Do not write `cierres` for a day in dispute.

The forecast log lives in `calibration/forecasts.jsonl`, and each session commits it to its own branch. `sync.py` joins the logs of
every branch, so the app always shows them all. When it prints `REGISTRO atrasado`, copy the newest file into this branch
(`git show origin/BRANCH:calibration/forecasts.jsonl`) before adding forecasts, so that their numbers do not repeat.

When `sync.py` prints `SPLIT de …`, confirm it in a second source and compare its date with the last change of `cartera`. If the
units are still the old ones, multiply them by the ratio (the cost stays), add the change to `operaciones` with its `antes`
so that it can be undone, and tell the person. If the account does not match the previous close, find out why before
writing `cierres`.

The rate of Cetes, which sets what cash earns, comes from Banco de México's table of weekly auctions (Tuesdays); `mercado/fuentes` keeps
the older ones. Check a new rate in a second source before quoting it. `--cetes` replaces it when the table does not answer.

When the person sends a newer portfolio in the chat, add to `operaciones` the entry that the app would have written, with its `antes` and
its `ap` (the new total minus the old one at the same prices, minus interest and dividends): without it a deposit would look like a gain.

`sync.py` accepts the files exactly as `ArtifactData` saves them. Once a month run `mexico.py --salida $D/sal` and write
`mercado/sic`. Add `--z` once a month to renew the simulator's
history and the ten-year comparison between sources, and publish `z20.json` and `z125.json` again next to the page. The page itself is published with the
`Artifact` tool: `index.html` plus `engine.js`, `app.js`, `universo.json` and the two history files; leave
`capabilities` out to keep the declared ones.

Every December, add the next year's holidays: New York's in `engine.js` (`CLOSED`, `EARLY`) and its early closes in `sync.py`
(`EARLY`; its holidays follow the exchange's rules in `forecast_log.py`), and in `MX_CLOSED` the days on which only Mexico closes (the exchange's calendar at bmv.com.mx, or the CNBV rules
in the Diario Oficial). On those days nothing trades in the SIC.

## Agregar una emisora

1. Add it to `universo.json` (name, Google ticker, SIC ticker, sector; `px` if its history starts after 2008).
2. `python3 apps/mesa/hoja.py OUT.csv` and upload the CSV to Google Drive as a spreadsheet; read it back and check that the
   price, the hour and the SIC price are right (the sheet takes a few seconds to fill in).
3. `sync.py --z`, publish the page with the new `universo.json` and history files, and write the documents.
4. Put the new sheet's id in `config.hoja`. The old sheet can be deleted.

## Checks before publishing

`npm test` covers the calculations. For the page, open it at 360, 390 and 700 px in both themes, with and without
prices, and with the market closed. Text from the database, connectors or Claude is always escaped (`h` templates and
`md()` in `app.js`): never insert it as HTML.
