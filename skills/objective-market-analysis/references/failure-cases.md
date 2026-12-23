# Failure cases (October 2026)

These are real errors from the conversation that produced this skill. Four of them made the picture look better than the data; one went the other way, too pessimistic. The point is calibration, not pessimism.

## 1. The user's hypothesis was answered with reasons it would not happen

- **What happened.** Before the week of 12 October the user said semiconductors could correct on Monday. The analysis led with why a decline was not likely. By Thursday the SOX was down 7.9% for the week, with seven sessions down in a row; ASML was −6.9% and NVDA −5.3%.
- **What the data said.**
  - Running `riskstats.py ^SOX` on 15 October showed that after streaks of 7 or more down days, the SOX was lower 5 days later in 71% of cases (15 independent episodes, full history).
  - After 5-day drops as large as this one, P5 over 5 days was −11.4%.
- **Correct handling.**
  - Make the user's hypothesis event #1.
  - Report its base rate, conditional rates and the flagged adverse sample before any counter-argument.

## 2. Earnings reaction estimated against the softer consensus

- **What happened.** ASML's third-quarter reaction was estimated at +4% to +9%. The comparison used Alpha Vantage's consensus (revenue €11.66 bn, Q4 €14.0 bn) instead of LSEG's (€11.72 bn, €14.2 bn). The US shares closed −3.9%.
- **Correct handling.**
  - Use the most demanding credible consensus and name it.
  - Give a symmetric distribution of earnings-day moves from the stock's own history (past reactions, average absolute move, share of up days), not a one-sided range.
  - Log the range with its stated coverage.
  - Read the priced move first: `options_get_implied_move` with `event_date`. For LLY's 29 October report the options priced a ±7.9% straddle (±7.2% from the event alone) on 16 October.

## 3. An inflation surprise reported with the milder measure

- **What happened.** The September PPI was reported as core +0.5% vs a +0.4% forecast. That was the measure excluding food, energy and trade. The measure markets trade, excluding food and energy, was +0.7% vs +0.3% expected: the largest rise in four years. The headline was also framed as "driven by energy" before the core figure was given.
- **Correct handling.**
  - Lead with the market's measure vs consensus, then the others.
  - Attribute to energy only after the core number is shown to be benign.
  - Take the consensus from `calendar_get_economic_events`. For this release it listed core PPI at 0.3% and headline PPI at 0.6%; my search had not found one.

## 4. "History favours a rebound" from a benign sample

- **What happened.** After the SOX fell 4.3% on 14 October, the answer said history favoured a rebound within 1–2 weeks. That was 63% of cases, using data since 2010.
- **What else the data said.**
  - The full history (with 2000–02 and 2008) gave a next-day rebound rate of 54%, and in a quarter of cases a further drop of 9% within 10 days.
  - The streak sample (case 1) pointed the other way.
- **Correct handling.**
  - Show every sample with its independent n.
  - Flag the adverse one.
  - Report the intermediate drawdown next to any rebound rate.
  - Ban "la historia favorece" without a number and its sample.

## 5. Analyst targets used as anchors

- **What happened.** An "entry point" analysis quoted consensus price targets: MU +77%, GS +25%, LLY +13%.
- **Why it's wrong.** Targets are structurally optimistic and lag price (see source-biases.md).
- **Correct handling.**
  - Present targets as crowd-sentiment data in the herding panel.
  - Never present them as an expected return.

## 6. The opposite error: too pessimistic

- **What happened.** At midnight on 15 October the estimate for the portfolio at the open was a clear loss, based on futures and the Asian sell-off. The day closed almost flat after an intraday reversal.
- **Lesson.** Point estimates from overnight futures ignore the session's spread of outcomes.
- **Correct handling.** Give the distribution, e.g. the portfolio's 1-day P5/median/P95 from `riskstats.py --portfolio … --horizons 1`, centred on the futures-implied move.

## 7. Fed odds taken from press wording

- **What happened.** After the September CPI, the answer quoted a Reuters sentence ("~49% chance") whose wording was ambiguous between holding and hiking.
- **Correct handling.** Read `rates_get_fed_probabilities`, which gives two independent markets. On 16 October, fed funds futures priced 28% and Kalshi 29% for a hike on 28 October. Report both, and never relay press-reported odds.

## 8. A market update built without the news connector

- **What happened.** On 16 October the market update took all company news from web search and skipped Fiscal.ai, the tier-1 source for news, report dates and estimates. The user caught it.
- **What it missed.**
  - Lam Research's September-quarter consensus from Fiscal.ai: EPS $2.30 (from company guidance) against Zacks' $2.17, and revenue $8.2B against $6.72B the quarter before.
  - Confirmed report dates and sessions for the holdings.
- **A second lesson from the same call.** Fiscal.ai's NVDA summary was wrong (a "$16.1 billion" revenue beat a month before the report). Machine-written summaries need a second source before any figure is quoted.
- **Correct handling.** Step 2d in SKILL.md.

## 9. Calm option prices read as lower risk

- **What happened.** On 21 October, after a three-day rebound, the update said the risk of an immediate crash had fallen. It cited stress gauges back at normal levels: SMH skew −0.4 points, put/call volume 0.40x, VIX/VIX3M 0.89. SMH options paid 7% for a fall of 5% or more by 23 October.
- **What followed.** The next day Lam Research's guidance, capped by supply constraints, took the SOX down 6.7% and ASML 6.9%. SMH closed the week 5.3% below Wednesday. The 15% forecast of a 5% SOX drop came true, and so did both 45% "lower" forecasts.
- **The error.** The adverse historical sample for the same state (SOX about 24% below its high) gave 18% for a 5% weekly drop. Options at 7% were below history, which step 2b reads as complacency. The update read them as safety. Gauges that normalise after three up days measure positioning, not the risk of the next catalyst.
- **Correct handling.**
  - When implied odds fall below the adverse historical row, report both numbers and call the gap complacency.
  - Keep the downside scenario at least at the historical figure until a catalyst has passed, not until the gauges calm.

## 10. A single provider taken at its word (found on 22 December 2026)

- **What happened.** Every price, the risk model and the grading of forecasts rested on Yahoo. When the user asked for other
  sources, comparing them showed three errors that no single source could reveal:
  - The dollar: since 2018 Yahoo's daily close of `MXN=X` is that of the day before, and its dates are a day off in summer. The
    model missed that the dollar usually rises on the day stocks fall, and overstated the risk in pesos of calm assets: the worst
    case in 20 at one month was 11% too large for the S&P 500 and 26% for Mexican shares in dollars, and little changed for chips.
  - The VIX: wrong on some days (20.37 on 6 February 2026, against Cboe's 17.76).
  - Four forecasts had been graded on 30 October with a price from the middle of the session (SOX −2.5% instead of −0.8%). No
    outcome changed.
- **Correct handling.** Two sources for every key figure (`closes.mjs`), the official one when there is one, and `forecast_log.py`
  grades only what two sources confirm. When a source is added, compare its history too, not only today's price.
