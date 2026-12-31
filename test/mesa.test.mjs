// Calculations of the Mesa app (apps/mesa/engine.js). Example data only: no real portfolio belongs in this repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";

import { averaged, closeDate, closingHour, hoursOf, independent, instant, join, lagging, sameClose, settle } from "../skills/objective-market-analysis/scripts/closes.mjs";
import { cut, expected, quoted } from "../skills/objective-market-analysis/scripts/dividends.mjs";
import { FEEDS, matchers, newest, OPINION, parse, symbolFeed, symbolNews } from "../apps/mesa/titulares.mjs";

await import("../apps/mesa/engine.js");
const M = globalThis.Mesa;
M.zone = M.PT;
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const at = (s) => Date.parse(s);

test("market clock: open, closed, weekend, holiday, early close and daylight saving", () => {
  const open = M.market(at("2026-12-22T19:00:00Z"));
  assert.deepEqual([open.phase, open.day, open.prev, open.isToday], ["abierto", "2026-12-22", "2026-12-21", true]);
  assert.equal(M.clock(open.closes).replace("\u00a0", " "), "1:00 PM");
  assert.equal(M.market(at("2026-12-22T14:00:00Z")).phase, "antes");
  assert.equal(M.market(at("2026-12-22T14:00:00Z")).day, "2026-12-21");
  const eve = M.market(at("2026-12-24T18:30:00Z")); // 13:30 in New York, after the early close
  assert.deepEqual([eve.phase, eve.early, eve.nextDay], ["despues", true, "2026-12-28"]);
  assert.deepEqual([M.market(at("2026-12-25T17:00:00Z")).phase, M.market(at("2026-12-26T17:00:00Z")).day], ["cerrado", "2026-12-24"]);
  assert.equal(new Date(M.market(at("2027-07-14T12:00:00Z")).nextOpen).toISOString(), "2027-07-14T13:30:00.000Z"); // summer time
  assert.equal(M.shift("2026-12-24", 1), "2026-12-28");
  const candle = M.market(at("2027-02-01T16:00:00Z")), eve2 = M.market(at("2027-01-29T22:00:00Z")); // Mexico rests, New York opens
  assert.deepEqual([candle.open, candle.mxOff, eve2.mxOff, eve2.mxOffNext, open.mxOff, open.mxOffNext], [true, true, false, true, false, false]);
  assert.equal(M.shift("2026-12-22", 20), "2027-01-22");
  assert.equal(M.sessionsBetween("2026-12-22", "2027-01-22"), 20);
});

const SHEET = `clave,fuente,precio,previo,hora,retraso,sic,sic_hora
MSFT,NASDAQ:MSFT,457.46,458.76,2026-12-22 14:27:11,0,9154.99,2026-12-22 12:53:47
XLP,NYSEARCA:XLP,"1,087.75",87.26,2026-12-22 14:27:58,0,#N/A,#N/A
NAFTRACISHRS.MX,BMV:NAFTRACISHRS,70.69,69.59,2026-12-22 13:00:55,20,,
^VIX,INDEXCBOE:VIX,17.33,17,2026-12-22 13:13:01,54000,,
^TNX,INDEXCBOE:TNX,50.05,50.1,2026-12-22 13:12:14,54000,,
005930.KS,KRX:005930,178900,185600,2026-12-22 15:30:09,20,,
SPY,NYSEARCA:SPY,#N/A,731.48,#N/A,#N/A,14529.92,2026-12-22 13:05:40
MXN=X,CURRENCY:USDMXN,19.95258,19.94455,2026-12-22 11:29:10,0,,`;

test("price sheet: time zone of each exchange, delays, missing prices and quoted numbers", () => {
  const { quotes: q, bad } = M.readSheet(SHEET), utc = (k) => new Date(q[k].t).toISOString();
  assert.equal(utc("MSFT"), "2026-12-22T19:27:11.000Z");
  assert.equal(utc("NAFTRACISHRS.MX"), "2026-12-22T19:00:55.000Z");
  assert.equal(utc("^VIX"), "2026-12-22T19:13:01.000Z");
  assert.equal(utc("005930.KS"), "2026-12-22T06:30:09.000Z");
  assert.equal(utc("MXN=X"), "2026-12-22T19:29:10.000Z");
  assert.deepEqual([q["^VIX"].lag, q["NAFTRACISHRS.MX"].lag, q.MSFT.lag], [15, 20, 0]);
  near(q["^TNX"].p, 5.005);
  assert.equal(q.XLP.p, 1087.75);
  assert.deepEqual([q.MSFT.sic, q.XLP.sic], [9154.99, null]);
  assert.deepEqual(bad, ["SPY"]);
  assert.deepEqual([q.SPY.p, q.SPY.sic], [null, 14529.92]);
  assert.throws(() => M.readSheet("<html>error</html>"));
  const saved = M.readSaved({ t: "2026-12-22T18:00:00Z", q: { SPY: [727, 731, 1797966000], MSFT: [1, 1, 1] } }), all = M.merge(q, saved);
  assert.deepEqual([all.SPY.p, all.SPY.src, all.SPY.sic, all.MSFT.p], [727, "sesión", 14529.92, 457.46]);
  // a sheet that stopped refreshing must not hide a later saved price
  assert.equal(M.merge(q, { MSFT: { ...q.MSFT, p: 460, t: q.MSFT.t + 36e5, src: "sesión" } }).MSFT.p, 460);
  assert.equal(M.merge(q, { MSFT: { ...q.MSFT, p: 460, t: q.MSFT.t + 60e3, src: "sesión" } }).MSFT.p, 457.46);
  near(M.readSheet("clave,fuente,precio,previo,hora,retraso,sic,sic_hora\n^TNX,INDEXCBOE:TNX,5.005,5.01,,0,,").quotes["^TNX"].p, 5.005);
});

const T = at("2026-12-22T19:00:00Z"), DAY = "2026-12-22";
const QUOTES = { MSFT: { p: 102, prev: 100, t: T, zone: M.NY }, XLP: { p: 50, prev: 40, t: T, zone: M.NY }, "NAFTRACISHRS.MX": { p: 70, prev: 69, t: T, zone: M.MX }, "MXN=X": { p: 20, prev: 19.9 } };

test("account: price effect, dollar effect and trades made the same day", () => {
  const pf = { posiciones: [{ k: "MSFT", n: "Microsoft", q: 10, c: 19000, g: "Tecnología" }, { k: "NAFTRACISHRS.MX", n: "NAFTRAC", q: 5, c: 300, g: "México" }], efectivo: 1000 };
  const v = M.value(pf, QUOTES, 19, DAY);
  assert.equal(v.total, 10 * 102 * 20 + 5 * 70 + 1000);
  near(v.dFx, 10 * 100 * (20 - 19)); near(v.dPrice, 10 * 2 * 20 + 5); near(v.d, 10 * (102 * 20 - 100 * 19) + 5);
  near(v.rows[0].gain, 10 * 102 * 20 - 19000);
  // four of the ten shares were bought today at 101 dollars
  near(M.value(pf, QUOTES, 19, DAY, [{ tipo: "compra", k: "MSFT", q: 4, mxn: 4 * 101 * 20 }]).rows[0].d, 6 * (102 * 20 - 100 * 19) + 4 * 20);
  // a position sold out today still counts
  const sold = M.value({ posiciones: [], efectivo: 1000 }, QUOTES, 19, DAY, [{ tipo: "venta", k: "XLP", n: "Consumo", q: 5, mxn: 5 * 45 * 20 }]);
  near(sold.d, 5 * (45 * 20 - 40 * 19)); assert.equal(sold.closed[0].k, "XLP");
  // a price from an earlier session brings no change of its own, only the dollar's
  const old = M.value(pf, { ...QUOTES, MSFT: { ...QUOTES.MSFT, t: T - M.DAY } }, 19, DAY);
  near(old.rows[0].d, 10 * 102 * (20 - 19));
  // no price: the cost stands in, and it says so
  const none = M.value({ posiciones: [{ k: "META", q: 1, c: 12000 }], efectivo: 0 }, QUOTES, 19, DAY);
  assert.deepEqual([none.total, none.missing, none.rows[0].estimated], [12000, ["META"], true]);
});

test("account: the session is told with the dollar of its close, and what the dollar does later apart", () => {
  const pf = { posiciones: [{ k: "MSFT", n: "Microsoft", q: 10, c: 19000, g: "Tecnología" }], efectivo: 1000 }, later = at("2026-12-22T22:00:00Z"), mk = M.market(later);
  const dias = [{ d: "2026-12-21", fx: 19, total: 10 * 100 * 19 + 1000 }, { d: DAY, fx: 19.5, total: 10 * 102 * 19.5 + 1000 }];
  const now = M.value(pf, QUOTES, 19, DAY), day = M.atClose(pf, QUOTES, 19, mk, [], {}, dias);
  near(day.total, dias[1].total); near(day.d, dias[1].total - dias[0].total); near(now.total - day.total, 10 * 102 * (20 - 19.5));
  near(day.rows[0].d, 10 * (102 * 19.5 - 100 * 19)); assert.equal(day.rows[0].dPct, now.rows[0].dPct);
  // with the market open, or before a session saves the close, there is nothing to tell apart
  assert.equal(M.atClose(pf, QUOTES, 19, M.market(T), [], {}, dias), null);
  assert.equal(M.atClose(pf, QUOTES, 19, mk, [], {}, dias.slice(0, 1)), null);
  assert.equal(M.atClose(pf, {}, 19, mk, [], {}, dias), null);
  // the next morning, before the open, it is still that session
  near(M.atClose(pf, QUOTES, 19, M.market(at("2026-12-23T13:00:00Z")), [], {}, dias).d, day.d);
  // each stretch of the dollar is held against the limit on its own
  const usd = (limit, late) => M.attention({ val: day, late, quotes: QUOTES, limits: { usd: limit, cuenta: 99 }, agenda: null, now: later, mk, check: {} }).filter((x) => x.k === M.FX).map((x) => x.txt.replace(/[\u2060\u00a0]/g, ""));
  assert.deepEqual(usd(2, now), ["El dólar se movió +2.6% hoy, a 19.50.", "El dólar se movió +2.6% después del cierre, a 20.00."]);
  assert.equal(usd(2, null).length, 1); assert.equal(usd(3, now).length, 0);
});

test("account beside the market: the same money on the same days in the S&P 500, in Cetes and in the account's own mix", () => {
  const rates = [["2026-12-03", 6], ["2026-12-31", 12]], c = (days, r) => 1 + (r / 100) * (days / 360);
  near(M.cetes(rates, "2026-12-04", "2026-12-14"), c(10, 6), 1e-12);
  near(M.cetes(rates, "2026-12-04", "2027-01-13"), c(28, 6) * c(12, 12), 1e-12); // renewed on 1 January at the rate of the last auction
  near(M.cetes(rates, "2026-11-20", "2026-11-30"), c(10, 6), 1e-12); // before the first known auction, its rate
  assert.equal(M.cetes(rates, "2026-12-14", "2026-12-14"), 1);
  const dias = [{ d: "2026-12-04", inv: 600, ef: 400, total: 1000, fx: 20, sp: 100 }, { d: "2026-12-07", inv: 600, ef: 900, total: 1500, fx: 20, sp: 105, ap: 500 }, { d: "2026-12-14", inv: 640, ef: 900, total: 1540, fx: 21, sp: 110 }];
  const v = M.versus(dias, rates, [["2026-12-04", 9], ["2026-12-08", 1.1], ["2026-12-15", 9]], 5), div = 1 + 1.1 / 110; // only the dividend of the period, bought at the next close on record
  assert.deepEqual([v.from, v.to, v.n, v.put, v.w], ["2026-12-04", "2026-12-14", 6, 1500, 0.6]);
  near(v.me, 1540 + 5 - 1500, 1e-9); // the deposit is not a gain
  near(v.spy, (1000 * ((110 * 21) / (100 * 20)) + 500 * ((110 * 21) / (105 * 20))) * div - 1500, 1e-9);
  near(v.cetes, 1000 * c(10, 6) + 500 * c(7, 6) - 1500, 1e-9);
  near(v.mix, 0.6 * v.spy + 0.4 * v.cetes, 1e-9);
  const same = M.versus([{ ...dias[0] }, { ...dias[2], inv: 600 * ((110 * 21) / 2000), ef: 400 * c(10, 6), total: 600 * ((110 * 21) / 2000) + 400 * c(10, 6) }], rates);
  near(same.me, same.mix, 1e-9); // an account that holds the mix ties with it
  assert.equal(M.versus(dias.slice(0, 1), rates), null);
  assert.equal(M.versus(dias, []), null);
  assert.equal(M.versus([dias[0], { ...dias[1], sp: undefined }, dias[2]], rates), null); // a deposit on a day without price
  // what the account earned and its total does not show yet
  const divs = [{ state: "pagado", ex: "2026-12-08", mxn: 10 }, { state: "pendiente", ex: "2026-12-09", mxn: 7 }, { state: "incluido", ex: "2026-12-08", mxn: 3 }, { state: "anunciado", ex: "2026-12-20", mxn: 4 }, { state: "pagado", ex: "2026-12-02", mxn: 6, guess: true }, { state: "pendiente", ex: "2026-12-15", mxn: 8 }];
  const own = M.unseen(dias, rates, { efe: "2026-12-07" }, divs);
  assert.equal(own.dividends, 17); near(own.interest, 900 * (c(7, 6) - 1), 1e-9); // since the cash was typed
  near(M.unseen(dias, rates, { efe: "2026-11-01" }, []).interest, 900 * (c(10, 6) - 1), 1e-9); // never before the first close
  assert.equal(M.unseen(dias, rates, { efe: "2026-12-20" }, []).interest, 0);
  const docs = { cierres: { dias }, fuentes: { cetes: rates }, dividendos: { d: { SPY: [["2026-12-08", { yahoo: 1.1 }, null]] } }, cartera: { efe: "2026-12-07" } }, b = M.beside(docs, divs);
  near(b.me, 1540 + own.interest + 17 - 1500, 1e-9); near(b.spy, v.spy, 1e-9); assert.equal(b.dividends, 17);
  assert.equal(M.beside({ ...docs, fuentes: {} }, divs), null); assert.equal(M.beside({}, []), null);
});

test("alarms: splits and an account that does not match the previous close", () => {
  const pf = { posiciones: [{ k: "MSFT", n: "Microsoft", q: 10, c: 19000, g: "Tecnología" }], efectivo: 1000 }, fx = 19, prior = { d: "2026-12-21", total: 10 * 100 * fx + 1000 };
  const v = M.value(pf, QUOTES, fx, DAY);
  near(M.mismatch(v, prior), 0);
  // the same units bought today do not break the match, a deposit makes it impossible to tell
  const more = { ...pf, posiciones: [{ ...pf.posiciones[0], q: 14 }], efectivo: 1000 - 80 };
  near(M.mismatch(M.value(more, QUOTES, fx, DAY, [{ tipo: "compra", k: "MSFT", q: 4, mxn: 80 }]), prior, [{ t: "2026-12-22T18:00:00Z", op: { f: DAY } }]), 0);
  assert.equal(M.mismatch(v, prior, [{ t: "2026-12-22T18:00:00Z", tipo: "efectivo" }]), null);
  assert.equal(M.mismatch(v, prior, [{ t: "2026-12-22T18:00:00Z", op: { f: "2026-12-18" } }]), null, "a trade registered late");
  // 10-for-1 split: price and previous close fall together, the registered units do not
  const split = { ...QUOTES, MSFT: { p: 10.2, prev: 10, t: T, zone: M.NY } }, w = M.value(pf, split, fx, DAY), saved = { MSFT: { p: 100, prev: 99, t: T - M.DAY } };
  assert.match(M.doubt("MSFT", split.MSFT, {}, saved), /puede ser un split/);
  assert.equal(M.doubt("MSFT", QUOTES.MSFT, {}, saved), null);
  const said = M.attention({ val: w, quotes: split, limits: {}, agenda: null, now: T, mk: M.market(T), check: {}, saved, gap: M.mismatch(w, prior) }).map((a) => a.txt);
  assert.ok(said.some((x) => x.includes("no cuadra con el cierre anterior: faltan $17,100")) && said.some((x) => x.includes("puede ser un split")));
});

test("typed amounts, with a decimal point or a decimal comma", () => {
  for (const [s, v] of [["5,800.50", 5800.5], ["$5800.5", 5800.5], ["5800,50", 5800.5], ["5.800,50", 5800.5], ["5,800", 5800], ["1,234,567", 1234567], ["1,5", 1.5], ["0,125", 0.125], [" 75 404.76 MXN", 75404.76], ["3", 3], ["3.", 3], [".5", 0.5], ["0", 0]]) assert.equal(M.typed(s), v, s);
  for (const s of ["", "   ", "abc", "-5", "5,800,50", "12,34,567", "1.2.3", "5..2", null, undefined]) assert.equal(M.typed(s), null, String(s));
});

test("a change of cash: interest and dividends are not a deposit, and deposits are round figures", () => {
  const f = (change, own = 500) => M.deposit(change, own, 170);
  assert.deepEqual([f(255), f(500), f(660), f(0), f(-100)], [0, 0, 0, 0, 0]);
  assert.deepEqual([f(5255), f(-4745), f(10500), f(1200), f(20000)], [5000, -5000, 10000, 1000, 20000]);
  assert.deepEqual([f(3700, 0), f(-3700, 0), f(1234, 0), f(-261, 0)], [3700, -3700, 1250, -250]); // 20 pesos off is still round
  assert.equal(f(1277, 0), 1277);
});

test("registering purchases and sales: average cost, cash and errors", () => {
  const pf = { posiciones: [{ k: "MSFT", n: "Microsoft", q: 2, c: 100, g: "Tecnología" }], efectivo: 500 };
  const a = M.trade(pf, { tipo: "compra", k: "MSFT", q: 1, mxn: 80 });
  assert.deepEqual([a.posiciones[0].q, a.posiciones[0].c, a.efectivo, pf.efectivo], [3, 180, 420, 500]);
  const b = M.trade(a, { tipo: "venta", k: "MSFT", q: 1, mxn: 70 });
  assert.deepEqual([b.posiciones[0].q, b.posiciones[0].c, b.efectivo], [2, 120, 490]);
  assert.equal(M.trade(b, { tipo: "venta", k: "MSFT", q: 2, mxn: 100 }).posiciones.length, 0);
  assert.equal(M.trade(pf, { tipo: "compra", k: "SPY", n: "S&P 500", g: "Bolsa amplia", q: 1, mxn: 10 }).posiciones[1].n, "S&P 500");
  assert.throws(() => M.trade(pf, { tipo: "venta", k: "MSFT", q: 3, mxn: 100 }), /títulos/);
  assert.throws(() => M.trade(pf, { tipo: "compra", k: "SPY", q: 1, mxn: 501 }), /efectivo/);
  assert.throws(() => M.trade(pf, { tipo: "compra", k: "SPY", q: 0, mxn: 10 }), /cero/);
});

/** Synthetic history: `n` windows, one row of z-scores per symbol. */
function history(rows) {
  const n = Object.values(rows)[0].length, all = new Int16Array(Object.values(rows).flat().map((x) => Math.round(x * 1000)));
  return { simbolos: Object.keys(rows), n, escala: 1000, indep: 10, b64: Buffer.from(all.buffer).toString("base64") };
}
const RISK = { cetes: 6.21, prima: 4.5, tipo: { SPY: "acc", GLD: "no", "^SOX": "idx" }, h: { 20: { vence: "2027-01-22", sig: { SPY: 0.05, GLD: 0.03, "^SOX": 0.1 } } } };
const wave = Array.from({ length: 200 }, (_, i) => ((i % 41) - 20) / 10);

test("simulator: expected return, quantiles, costs and comparison", () => {
  const sim = new M.Sim(history({ SPY: wave, GLD: wave.map((x) => -x), "^SOX": wave }), RISK, 20);
  near(M.mean(sim.returns("SPY")), ((0.0621 + 0.045) * 20) / 252, 1e-12); // every stock gets Cetes + the premium
  near(M.mean(sim.returns("GLD")), (0.0621 * 20) / 252, 1e-12);
  near(M.mean(sim.returns("SPY", true)), 0, 1e-12);
  near(sim.cash(), (0.0621 * 31) / 360, 1e-12);
  const only = sim.stats(sim.run({}, 1000));
  assert.deepEqual([only.loss, only.median === only.p5, only.p95 === only.p5], [0, true, true]);
  const s = sim.stats(sim.run({ SPY: 1000 }, 0)), x = Array.from(sim.returns("SPY")).sort((a, b) => a - b).map((r) => 1000 * r);
  near(s.p5, x[9] + (x[10] - x[9]) * (0.05 * 199 - 9), 1e-9);
  near(s.worst, M.mean(x.slice(0, 10)), 1e-9); near(s.best, M.mean(x.slice(-10)), 1e-9);
  near(s.loss, x.filter((v) => v < 0).length / 200);
  // the same 100 pesos in each one: worst first, no repeats, and nothing invented for a symbol without history
  const alone = sim.alone(["GLD", "SPY", "META", "SPY"]), spy = alone.find((a) => a.k === "SPY");
  assert.deepEqual(alone.map((a) => a.k).sort(), ["GLD", "SPY"]); assert.ok(alone[0].worst <= alone[1].worst);
  near(spy.worst * 10, s.worst, 1e-9); near(spy.best * 10, s.best, 1e-9); near(spy.loss, s.loss);
  // chance between the account and the index: none for the index itself, both sides otherwise, growing with the root of time
  assert.deepEqual(sim.apart({ SPY: 500 }, 20).map((v) => Math.round(v * 1e6) / 1e6 + 0), [0, 0]);
  const [lo, hi] = sim.apart({ GLD: 1000 }, 20), far = sim.apart({ GLD: 1000 }, 80); // here gold does the opposite of the index
  assert.ok(lo < -100 && hi > 100); near(far[0], 2 * lo, 1e-9); near(far[1], 2 * hi, 1e-9);
  const gap = Array.from(sim.returns("GLD", true), (g, i) => 1000 * (g - sim.returns("SPY", true)[i])).sort((a, b) => a - b);
  near(lo, M.quantile(gap, 0.05), 1e-9); near(hi, M.quantile(gap, 0.95), 1e-9);
  const val = { rows: [{ k: "SPY", v: 1000, c: 800 }], cash: 500 };
  const plan = M.applyMoves(val, [{ de: "SPY", a: "GLD", m: 400 }, { de: "EF", a: "SPY", m: 9999 }]);
  const net = 400 * (1 - M.FEE), fees = 400 * M.FEE + net * M.FEE + 500 * M.FEE;
  near(plan.cost, fees); near(plan.gain, 400 - 320); near(plan.tax, 8); near(plan.cash, 0);
  near(plan.amounts.SPY, 600 + 500 * (1 - M.FEE)); near(plan.amounts.GLD, net * (1 - M.FEE));
  assert.equal(plan.applied[1].m, 500); // never more than what is there
  const c = M.compareMoves(sim, val, [{ de: "SPY", a: "EF", m: 1000 }]);
  assert.equal(c.after.p5, c.after.p95); near(c.after.median, (1500 - 1000 * M.FEE) * sim.cash() - 1000 * M.FEE, 1e-9);
  assert.deepEqual(M.compareMoves(sim, val, [{ de: "EF", a: "META", m: 100 }]).unknown, ["META"]);
  const bands = sim.scenarios({ SPY: 1000 }, 0, "^SOX", [[null, -0.1], [-0.1, 0], [0, 0.1], [0.1, null]]);
  near(bands.reduce((a, b) => a + b.p, 0), 1);
  assert.ok(bands[0].mean < bands[1].mean && bands[2].mean < bands[3].mean);
});

test("alerts: limits, levels, second source and dates", () => {
  const now = T, mk = M.market(now), pf = { posiciones: [{ k: "XLP", n: "Consumo", q: 1, c: 700, g: "Consumo" }], efectivo: 0 };
  const quotes = { ...QUOTES, "^SOX": { p: 9500, prev: 10000, t: T, zone: M.NY }, "^VIX": { p: 26, prev: 20, t: T }, "^VIX3M": { p: 25, prev: 21, t: T } };
  const val = M.value(pf, quotes, 19.9, DAY), agenda = { items: [{ t: "2026-12-23T13:30:00Z", n: "Dato de EE. UU." }, { f: "2027-01-20", n: "Lejano" }] };
  const run = (limits, check) => M.attention({ val, quotes, limits, agenda, now, mk, check }).map((a) => `${a.lvl}: ${a.txt.replace(/[\u2060\u00a0]/g, "")}`);
  const all = run({ niveles: [{ k: "^SOX", n: "Chips", v: 9600, dir: "abajo" }, { k: "^SOX", n: "Chips", v: 10002, dir: "arriba" }] }, {});
  assert.ok(all.some((x) => x.startsWith("urgente: Tu cuenta se movió +25")));
  assert.ok(all.some((x) => x.includes("índice de chips se movió −5.0% hoy")));
  assert.ok(all.some((x) => x.includes("VIX, que mide el miedo, está en 26.0")) && all.some((x) => x.includes("supera al de 3 meses (1.04)")));
  assert.equal(all.filter((x) => x.includes("cruzó")).length, 1);
  assert.ok(all.at(-1).endsWith("Dato de EE. UU.") && !all.some((x) => x.includes("Lejano")));
  assert.ok(run({}, { XLP: { p: 52, t: T } }).some((x) => x.startsWith("dato: Consumo: la segunda fuente")));
  assert.equal(M.doubt("XLP", { p: 50, prev: 30, t: T }, {}), "cambio mayor a 30% sin confirmar");
  assert.equal(M.doubt("MXN=X", { p: 199.5, prev: 19.9, t: T }, {}), "tipo de cambio fuera de rango");
});

test("pending forecasts: where each one stands", () => {
  const f = { k: "MSFT", b: 100, op: "le", th: -0.05 };
  assert.deepEqual([M.standing(f, QUOTES).hit, M.standing({ ...f, op: "ge", th: 0.02 }, QUOTES).hit], [false, true]);
  assert.equal(M.standing({ k: "MSFT", b: 100, lo: 0, hi: 0.01 }, QUOTES).hit, false);
  assert.equal(M.standing({ k: "NADA", b: 1, op: "le", th: 0 }, QUOTES), null);
});

test("index odds: whole numbers that add up to 100 and to the chance of ending lower", () => {
  const p = (a) => Object.fromEntries(["-10", "-5", "0", "5", "10"].map((k, i) => [k, { p: a[i] }]));
  for (const a of [[0.094, 0.186, 0.328, 0.49, 0.24], [0.194, 0.31, 0.424, 0.406, 0.284], [0.058, 0.17, 0.386, 0.28, 0.05], [0, 0, 0, 0.2, 0.1], [0.4, 0.6, 0.9, 0.05, 0.05]]) {
    const w = M.bands(p(a));
    assert.equal(w.reduce((x, y) => x + y, 0), 100);
    assert.equal(w[0] + w[1] + w[2], Math.round(a[2] * 100));
    assert.ok(w.every((x) => Number.isInteger(x) && x >= 0));
  }
  assert.deepEqual(M.share([1, 1, 1], 100), [34, 33, 33]);
});

test("numbers and dates in Spanish", () => {
  const t = (s) => s.replace(/\u2060/g, "").replace(/\u00a0/g, " "), now = T;
  assert.deepEqual([t(M.money(-1234.4)), t(M.money(1234.6, true)), t(M.money(-0.3, true)), M.money(NaN)], ["−$1,234", "+$1,235", "$0", "–"]);
  assert.deepEqual([t(M.pct(-0.0123)), t(M.pct(0.0041, 2)), t(M.pct(0.00001))], ["−1.2%", "+0.41%", "0.0%"]);
  assert.deepEqual([M.prob(0.004), M.prob(0.995), M.prob(0.42), M.outOf(0.42), M.outOf(0.03)], ["menos de 1%", "más de 99%", "42%", "4 de cada 10", "3 de cada 100"]);
  assert.deepEqual(["2026-12-23T13:30:00Z", "2026-12-22T13:30:00Z", "2026-12-21T13:30:00Z"].map((x) => t(M.when({ t: x }, now))), ["Mañana 5:30 AM", "Hoy 5:30 AM", "Ayer 5:30 AM"]);
  assert.equal(M.when({ f: "2027-01-26" }, now), "Martes 26 ene");
});

test("several sources: the majority decides, the official series rules volatility, the dollar is compared at its own hour", () => {
  assert.deepEqual(settle("KO", { yahoo: 93.28, nasdaq: 93.28 }), { c: 93.28, ok: ["yahoo", "nasdaq"], no: [] });
  assert.deepEqual(settle("KO", { yahoo: 95, nasdaq: 93.28, eodhd: 93.29 }), { c: 93.28, ok: ["nasdaq", "eodhd"], no: ["yahoo"] });
  assert.deepEqual(settle("KO", { yahoo: 95, nasdaq: 93.28 }), { c: 95, ok: ["yahoo"], no: ["nasdaq"] }); // one against one: nobody is confirmed
  assert.deepEqual(settle("^VIX", { yahoo: 20.37, fed: 17.76 }), { c: 17.76, ok: ["fed"], no: ["yahoo"] });
  assert.deepEqual(settle("^VIX", { yahoo: 17.35 }), { c: 17.35, ok: ["yahoo"], no: [] });
  assert.deepEqual(settle("ALPEKA.MX", { yahoo: 14.29, bmv: 14.33 }), { c: 14.33, ok: ["yahoo", "bmv"], no: [] }); // the exchange's own closing price
  assert.deepEqual(settle("ALPEKA.MX", { yahoo: 14.61, bmv: 14.66 }), { c: 14.66, ok: ["yahoo", "bmv"], no: [] }); // last trade against the average of the last minutes
  assert.deepEqual(settle("ALPEKA.MX", { yahoo: 15, bmv: 14.33 }), { c: 14.33, ok: ["bmv"], no: ["yahoo"] });
  // Frankfurt fixed 20.03 when the market was at 20.02 and it closed at 19.95: they agree; at 19.80 they would not
  const s = { yahoo: 19.9534, banxico: 19.964, bce: 20.0315 };
  assert.deepEqual(settle("MXN=X", s, { banxico: 19.9646, bce: 20.0241 }), { c: 19.9534, ok: ["yahoo", "banxico", "bce"], no: [] });
  assert.deepEqual(settle("MXN=X", s, { banxico: 19.9646, bce: 19.8 }).no, ["bce"]);
  assert.deepEqual(settle("MXN=X", { fed: 19.5 }), { c: 19.5, ok: ["fed"], no: [] });
});

test("several sources: right after the bell a delayed quote is not the close yet", () => {
  const end = 1798525800, meta = (t) => ({ regularMarketTime: t, currentTradingPeriod: { regular: { start: end - 23400, end } } });
  assert.deepEqual([lagging(meta(end - 660), end + 660), lagging(meta(end - 1200), end)], [true, true]); // eleven minutes after it, with a price from eleven minutes before
  assert.deepEqual([lagging(meta(end - 20), end + 660), lagging(meta(end), end + 1)], [false, false]); // a trade at the bell is the close
  assert.deepEqual([lagging(meta(end - 660), end + 1500), lagging(meta(end - 660), end - 1), lagging({}, end), lagging(undefined, end)], [false, false, false, false]); // later on, the last trade of the day is
  // Seoul, on 30 December at 15:41 with the price of 15:20: Yahoo has it closing at 15:00
  const seoul = (t) => ({ exchangeTimezoneName: "Asia/Seoul", regularMarketTime: t, currentTradingPeriod: { regular: { start: 1798588800, end: 1798610400 } } });
  assert.equal(hoursOf(seoul(0)).end, 1798612200);
  assert.deepEqual([lagging(seoul(1798611600), 1798612860), lagging(seoul(1798612200), 1798612860), lagging(seoul(1798611600), 1798613700)], [true, false, false]);
});

test("several sources: Mexico's closing price is the one in Yahoo's quote, not that of its daily bar", () => {
  const t = (d, h) => at(`${d}T${h}:00Z`) / 1000, bars = { "2026-12-23": 50.2, "2026-12-28": 50.5, "2026-12-29": 51 }; // the last trade of each day
  const meta = (d, h, price, before, session) => ({ gmtoffset: -21600, regularMarketTime: t(d, h), regularMarketPrice: price, chartPreviousClose: before, currentTradingPeriod: { regular: { start: t(session, "14:30"), end: t(session, "21:00") } } });
  const during = meta("2026-12-29", "17:40", 51.3, 50.4, "2026-12-29"), after = meta("2026-12-29", "21:00", 51.1, 50.4, "2026-12-29");
  assert.deepEqual(averaged(during, bars, t("2026-12-29", "18:00")), { "2026-12-28": 50.4 }); // the price of an open session is not a close
  assert.deepEqual(averaged(after, bars, t("2026-12-29", "21:30")), { "2026-12-28": 50.4, "2026-12-29": 51.1 });
  assert.deepEqual(averaged({ ...after, regularMarketTime: t("2026-12-29", "20:40") }, bars, t("2026-12-29", "21:10")), { "2026-12-28": 50.4 }); // it comes 20 minutes late
  assert.deepEqual(averaged(meta("2026-12-29", "21:00", 51.1, 50.4, "2026-12-30"), bars, t("2026-12-30", "09:00")), { "2026-12-28": 50.4, "2026-12-29": 51.1 }); // before the next opening
  assert.deepEqual(averaged({ ...after, chartPreviousClose: 45 }, { "2026-12-28": 50.5 }, t("2026-12-29", "21:30")), { "2026-12-29": 51.1 }); // a dividend's cut is not a close; the day's bar can be empty
  assert.deepEqual(averaged({}, bars, t("2026-12-29", "21:30")), {});
});

test("several sources: a connector's close that is a copy of Yahoo's confirms nothing", () => {
  const own = { "^VIX": { "2026-12-24": 14.82 }, KO: { "2026-12-24": 94.075 }, "005930.KS": { "2026-12-24": 183700 } };
  assert.deepEqual(independent({ ...own, "^KS11": { "2026-12-24": 5246.4302, "2026-12-28": 5139.09 } }), own); // 5246.43 in 32 bits
  assert.deepEqual(independent({ X: { a: 5139.0898 }, Y: { a: 5139.0891 } }), { Y: { a: 5139.0891 } });
});

test("several sources: dates, repeated closes and gaps", () => {
  assert.equal(closeDate("Closed at Dec 22, 2026 4:00 PM ET"), "2026-12-22");
  assert.equal(closeDate("Closed at Dec 2, 2026 1:00 PM ET"), "2026-12-02");
  assert.equal(closeDate("Dec 22, 2026"), null); // an index: it can be a price of mid-session
  assert.equal(closeDate("Dec 22, 2026 6:29 PM ET"), null); // after hours
  assert.equal(new Date(instant("2026-12-22", 16, "America/New_York")).toISOString(), "2026-12-22T21:00:00.000Z");
  const early = ["2024-07-03", "2024-11-29", "2024-12-24", "2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]; // the calendar of the New York exchange
  const all = Array.from({ length: 5 * 366 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10)).filter((d) => d < "2029" && ![0, 6].includes(new Date(d).getUTCDay()));
  assert.deepEqual(all.filter((d) => closingHour(d) === 13), early);
  assert.equal(new Date(instant("2026-07-14", 16, "America/New_York")).toISOString(), "2026-07-14T20:00:00.000Z");
  assert.equal(new Date(instant("2026-07-14", 14, "Europe/Berlin")).toISOString(), "2026-07-14T12:00:00.000Z");
  const px = { yahoo: { "^NDX": { "2026-12-24": 28003.509765625 }, "^SOX": { "2026-12-24": 9743.25 } }, nasdaq: { "^IXIC": { "2026-12-24": 25187.15 } } };
  assert.deepEqual(sameClose(px, { "^NDX": ["2026-12-24", 28003.51], "^SOX": ["2026-12-24", 9770.1], "^IXIC": ["2026-12-24", 25187.15], "^DJI": ["2026-12-24", 1] }), { "^NDX": { "2026-12-24": 28003.51 } }); // a price of mid-session proves nothing
  const { q, repeated } = join({ yahoo: { GLD: { "2026-04-17": 445.93, "2026-04-20": 442.09, "2026-04-21": 429.57 } }, nasdaq: { GLD: { "2026-04-17": 445.93, "2026-04-20": 445.93, "2026-04-21": 429.57 } } });
  assert.deepEqual(q.GLD["2026-04-20"], { c: 442.09, ok: ["yahoo"], no: [], s: { yahoo: 442.09 } }); // Nasdaq repeated the day before
  assert.deepEqual([repeated, q.GLD["2026-04-21"].ok.length], [["GLD 2026-04-20 nasdaq"], 2]);
});

test("who confirms a price: the session's sources, Google's close or previous close, FMP and the Mexican price", () => {
  const doc = { q: { KO: [["2026-12-22", 93.28, { yahoo: 93.28, nasdaq: 93.28 }]], "MXN=X": [["2026-12-22", 19.9534, { yahoo: 19.9534, bce: 20.0315 }, { bce: 20.0241 }]], "^GSPC": [["2026-12-22", 7318.07, { yahoo: 7318.07 }]] } };
  const g = (p, prev, t) => ({ KO: { p, prev, t: at(t), zone: M.NY, src: "Google" } }), names = (e) => e.list.filter((x) => x.ok).map((x) => x.src);
  assert.deepEqual(names(M.evidence("KO", doc, g(93.28, 92.78, "2026-12-22T21:00:00Z"), {})), ["yahoo", "nasdaq", "google"]);
  assert.deepEqual(names(M.evidence("KO", doc, g(94.5, 93.28, "2026-12-23T16:00:00Z"), {})), ["yahoo", "nasdaq", "google"]); // next day: its previous close
  assert.equal(M.evidence("KO", doc, g(92.9, 92.78, "2026-12-22T18:00:00Z"), {}).list.length, 2); // a price of the session is not a close
  assert.equal(M.evidence("KO", doc, g(94.5, 93.9, "2026-12-24T16:00:00Z"), {}).list.length, 2); // two days later it says nothing of that close
  assert.equal(M.evidence("KO", doc, {}, { KO: { p: 93.3, t: at("2026-12-22T21:00:00Z") } }).n, 3);
  assert.deepEqual([M.evidence("^GSPC", doc, {}, {}).n, M.evidence("MSFT", doc, {}, {})], [1, null]);
  assert.equal(M.evidence("MXN=X", doc, {}, {}).n, 2);
  const bad = M.evidence("KO", doc, g(97, 92.78, "2026-12-22T21:00:00Z"), {});
  assert.match(M.doubt("KO", { p: 97, t: at("2026-12-22T21:00:00Z") }, {}, {}, bad), /Google da 97\.00 como cierre del 22 dic y otras 2 fuentes dan 93\.28/);
  assert.match(M.doubt("^GSPC", { p: 7318 }, {}, {}, M.evidence("^GSPC", { q: { "^GSPC": [["2026-12-22", 7318.07, { yahoo: 7318.07, fed: 7250 }]] } }, {}, {})), /no coinciden/);
  const q = { p: 93.4, t: at("2026-12-23T16:00:00Z"), sic: 1866, sicT: at("2026-12-23T15:45:00Z") }, live = M.liveProof("KO", q, { KO: { p: 93.41, t: at("2026-12-23T15:58:00Z") } }, 19.95);
  assert.deepEqual(live.map((x) => [x.src, x.ok]), [["fmp", true], ["sic", true]]);
  assert.deepEqual(M.liveProof("KO", { ...q, sicT: at("2026-12-22T19:00:00Z") }, {}, 19.95), []);
});

test("the price that GBM shows, next to New York's in pesos", () => {
  const every = [37000, 0.0011, 0.0055, 0.0063], calm = [3500, 0.0009, 0.0038, 0], wild = [64, 0.0067, 0.0449, 0.2344], rare = [18, 0.0018, 0.0317, 0.0556];
  const level = (price, own) => { const x = M.offer(price, 1000, own, every); return [x.level, x.mine]; };
  assert.deepEqual([level(1003, calm), level(1005, calm), level(1005, rare), level(1006, rare)], [["normal", true], ["alto", true], ["normal", false], ["alto", false]]); // 18 trades measure nothing: all of them do
  assert.deepEqual([level(991, wild), level(1016, wild), level(984, calm), level(1101, calm), level(660, calm)], [["normal", true], ["raro", true], ["raro", true], ["error", true], ["error", true]]);
  const x = M.offer(1021, 1000, calm, every);
  near(x.gap, 0.021); near(x.each, 21);
  assert.deepEqual([x.p95, x.over, M.offer(979, 1000, calm, every).each], [0.0038, 0, -21]);
  assert.deepEqual([M.offer(0, 1000), M.offer(null, 1000), M.offer(1000, 0), M.offer(1000, undefined)], [null, null, null, null]);
  const bare = M.offer(1010, 1000); // before the measure is loaded nothing is called usual
  assert.deepEqual([bare.p95, bare.over, bare.level], [null, null, "normal"]);
});

test("mexico.py: each trade against New York's price and the dollar of the same minutes", () => {
  const code = `
import sys
from datetime import datetime, timezone
sys.path.insert(0, "apps/mesa")
import mexico as m
at = lambda d, h: int(datetime.fromisoformat(f"2026-12-{d}T{h}+00:00").timestamp())
days = (14, 15, 16)
ny = [(at(d, h), p) for d in days for h, p in (("14:30", 100.0), ("14:35", 101.0), ("16:00", 102.0), ("16:20", 110.0))]
fx = [(at(d, h), 20.0) for d in days for h in ("14:25", "15:50", "16:20")]
mx = [(at(14, "14:35"), 2020.0 * 1.03), (at(14, "16:00"), 2040.0 * 1.001), (at(15, "16:05"), 2040.0 * 0.998), (at(15, "13:00"), 2000.0)]
g = m.gaps(mx, ny, fx)
assert [(t, round(x, 6), first) for t, x, first in g] == [(at(14, "14:35"), 0.03, True), (at(14, "16:00"), 0.001, False), (at(15, "16:05"), -0.002, False)], g  # before New York opens there is nothing to compare with
assert m.gaps([(at(14, "16:00"), 2040.0)], [(at(14, "14:30"), 100.0)], fx) == []  # New York's price is too old
doc = m.document({"A": mx, "B": [(at(16, "16:00"), 2040.0), (at(11, "16:00"), 1.0)], "C": []}, {"A": ny, "B": ny, "C": ny}, fx, "now")
assert (doc["desde"], doc["hasta"], doc["dias"]) == ("2026-12-14", "2026-12-16", 3), doc  # the 11th is before the first day that all of them have
assert doc["k"] == {"A": [2, 3, 0.002, 0.03, 0.3333], "B": [1, 1, 0.0, 0.0, 0.0], "C": [0, 0, None, None, None]}, doc["k"]
assert doc["todas"][0] == 4 and doc["apertura"] == [1, 0.03, 0.03, 1.0], doc
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("headlines: the news of one symbol, without opinions nor stories about everybody", () => {
  const now = at("2026-12-30T22:00:00Z"), uni = JSON.parse(fs.readFileSync(new URL("../apps/mesa/universo.json", import.meta.url), "utf8")).simbolos, named = matchers(uni);
  const item = (title, guid, when, tags) => `<item><title>${title}</title><link>https://seekingalpha.com/symbol/MU/news?source=feed</link><guid isPermaLink="false">https://seekingalpha.com/${guid}</guid><pubDate>${when}</pubDate>${"<sa:stock><sa:symbol>X</sa:symbol></sa:stock>".repeat(tags)}</item>`;
  const rss = `<rss><channel><title>Micron</title>${[
    item("DRAM price gains to slow in Q1, NAND flash prices set to decline", "MarketCurrent:11", "Tue, 29 Dec 2026 05:58:00 -0500", 4),
    item("Micron: The Upside Is Limited", "Article:12", "Tue, 29 Dec 2026 13:07:24 -0500", 1), // an opinion
    item("Chip stocks under pressure as a bill advances", "MarketCurrent:13", "Mon, 28 Dec 2026 05:21:00 -0500", 24), // about a whole sector
    item("Micron &amp; others lead a rally", "MarketCurrent:14", "Mon, 28 Dec 2026 06:21:00 -0500", 24), // filed under many, but it names it
    item("SA Asks: Which chipmakers look cheap?", "MarketCurrent:15", "Mon, 28 Dec 2026 07:21:00 -0500", 2),
    item("Micron opens a plant", "MarketCurrent:16", "Mon, 21 Dec 2026 07:21:00 -0500", 1)].join("")}</channel></rss>`; // old
  assert.deepEqual(symbolNews(rss, named.MU, now).map((x) => [x.h, x.u, x.t]), [
    ["DRAM price gains to slow in Q1, NAND flash prices set to decline", "https://seekingalpha.com/news/11", at("2026-12-29T10:58:00Z")],
    ["Micron & others lead a rally", "https://seekingalpha.com/news/14", at("2026-12-28T11:21:00Z")]]);
  assert.deepEqual(symbolNews("", named.MU, now), []); // the feed did not answer
  assert.deepEqual([symbolFeed("000660.KS"), symbolFeed("BRK-B")].map((u) => u.split("/").at(-1)), ["SKHY.xml", "BRK.B.xml"]);
  // the price of memory is news of the three that make it, whoever the title names
  for (const h of ["DRAM price gains to slow in Q1", "Apple to pay more for mobile memory chips", "Suben los precios de memoria"]) assert.deepEqual(["MU", "000660.KS", "005930.KS", "AMD"].map((k) => named[k].test(h)), [true, true, true, false], h);
  assert.deepEqual([named["000660.KS"].test("SK hynix begins mass production"), named["005930.KS"].test("Samsung Biologics wins a contract")], [true, false]);
  const feed = parse(`<item><title><![CDATA[Fed &#8216;patient&#8217;]]></title><link>https://x.com/a</link><pubDate>Wed, 30 Dec 2026 16:11:00 GMT</pubDate></item><item><title>Old</title><link>https://x.com/b</link><pubDate>Thu, 25 Jun 2026 16:05:00 GMT</pubDate></item>`, "X", "en", now);
  assert.deepEqual(feed.map((x) => [x.h, x.m, x.l]), [["Fed ‘patient’", "X", "en"]]);
  assert.ok(OPINION.test("4 stocks to watch on Wednesday") && !OPINION.test("Company moves ahead with $5.5 billion settlement"));
  assert.ok(FEEDS.every(([m, l, u]) => m && ["en", "es"].includes(l) && u.startsWith("https://")));
  // three of one outlet at most while others have something to say, and always the newest first
  const x = (m, t) => ({ m, t }), all = [x("A", 9), x("A", 8), x("A", 7), x("A", 6), x("B", 5), x("C", 1)];
  assert.deepEqual(newest(all, 5).map((y) => y.t), [9, 8, 7, 5, 1]);
  assert.deepEqual(newest(all.slice(0, 5), 5).map((y) => y.t), [9, 8, 7, 6, 5]);
});

test("symbol list: every entry is usable by the sheet, the simulator and the page", () => {
  const u = JSON.parse(fs.readFileSync(new URL("../apps/mesa/universo.json", import.meta.url), "utf8")).simbolos;
  assert.ok(Object.keys(u).length >= 60);
  for (const [k, s] of Object.entries(u)) {
    assert.ok(s.n && /^[A-Z]+:/.test(s.g), k);
    if (!["idx", "vol", "tasa", "ref", "fx"].includes(s.t)) assert.ok(s.gr, `${k} needs a sector`);
  }
});

test("sync.py: closes of an open session, a disputed close and the ten-year comparison", () => {
  const code = `
import sys, time
from datetime import date
sys.path.insert(0, "apps/mesa")
import sync
d = [date(2026, 12, x) for x in (17, 18, 21, 22)]
raw = {x: (100.0 + i, 90.0 + i) for i, x in enumerate(d)}
start = int(sync.datetime(2026, 12, 22, 14, 30, tzinfo=sync.timezone.utc).timestamp())
sync.time.time = lambda: start + 3600
assert sync.Sources.finished(raw, {"gmtoffset": -18000, "currentTradingPeriod": {"regular": {"start": start, "end": start + 23400}}}) == d[:3]
sync.time.time = lambda: start + 30000
assert sync.Sources.finished(raw, {"gmtoffset": -18000, "currentTradingPeriod": {"regular": {"start": start, "end": start + 23400}}}) == d
s = sync.Sources({"KO": {}}, "")
s.q = {"KO": {"2026-12-21": {"c": 50.0, "ok": ["nasdaq", "eodhd"], "no": ["yahoo"], "s": {}}, "2026-12-22": {"c": 103.0, "ok": ["yahoo"], "no": [], "s": {"yahoo": 103.0}}}}
assert (s.agreed("KO", d[2]), s.agreed("KO", d[3]), s.agreed("PEP", d[3])) == (2, 1, 0)
assert s.document("t")["q"]["KO"][0][:2] == ["2026-12-22", 103.0]
saved = {"KO": [["2026-12-22", 103.0, {"yahoo": 103.0, "nasdaq": 103.1}], ["2026-12-21", 102.0, {"yahoo": 102.0}]], "FUERA": [["2026-12-22", 1.0, {"bmv": 1.0}]]}
s = sync.Sources({"KO": {}}, "", {"nasdaq": {"KO": {"2026-12-22": 103.2}}}, saved)
assert s.extra == {"nasdaq": {"KO": {"2026-12-22": 103.2}}, "bmv": {"FUERA": {"2026-12-22": 1.0}}}, s.extra  # what is given wins over what was saved
lost = {x: v for x, v in raw.items() if x != d[3]}
s.remember("KO", lost)
assert lost[d[3]][0] == 103.0 and abs(lost[d[3]][1] / 103.0 - 92 / 102) < 1e-9, lost  # a close that Yahoo gave and then lost
half = {x: (v[0] / 2, v[1] / 2) for x, v in raw.items() if x != d[3]}
s.remember("KO", half)
assert half[d[3]][0] == 51.5, half  # and a 2-for-1 split since then
alone = {date(2026, 12, 17): (100.0, 90.0)}
s.remember("KO", alone)
assert list(alone) == [date(2026, 12, 17)], alone  # without a shared day there is no scale: nothing is filled
quote = {"gmtoffset": -18000, "regularMarketTime": start + 23401, "regularMarketPrice": 104.0, "currentTradingPeriod": {"regular": {"start": start, "end": start + 23400}}}
for clock, n in ((start + 3600, 3), (start + 30000, 4)):  # an empty bar takes the quote once the session has finished, not before
    sync.time.time = lambda: clock
    empty = {x: v for x, v in raw.items() if x != d[3]}
    sync.Sources.last_close(empty, quote)
    assert len(empty) == n and (n == 3 or empty[d[3]][0] == 104.0), empty
# an exchange that quotes 20 minutes late: just after the bell neither its bar nor its quote is the close
slow = {**quote, "regularMarketTime": start + 23400 - 660, "regularMarketPrice": 103.7}
for clock, n in ((start + 23400 + 600, 3), (start + 23400 + 1500, 4)):
    sync.time.time = lambda: clock
    empty = {x: v for x, v in raw.items() if x != d[3]}
    sync.Sources.last_close(empty, slow)
    assert (len(empty), len(sync.Sources.finished(raw, slow))) == (n, n), (clock, empty)
seoul = {"exchangeTimezoneName": "Asia/Seoul", "gmtoffset": 32400, "regularMarketTime": 1798611600, "regularMarketPrice": 1.0, "currentTradingPeriod": {"regular": {"start": 1798588800, "end": 1798610400}}}
for clock, n in ((1798610460, 1), (1798612860, 1), (1798613700, 2)):  # at 15:01 it is still open, at 15:41 the price is that of 15:20
    sync.time.time = lambda: clock
    bars = {date(2026, 12, 29): (2.0, 2.0), date(2026, 12, 30): (1.0, 1.0)}
    assert len(sync.Sources.finished(bars, seoul)) == n, clock
sync.time.time = lambda: start + 30000
# what Yahoo says now of a finished session goes before what a session saved
sync.other_sources, sync.fx_closes, official = (lambda *a, **k: ({}, {})), (lambda: ({}, 19.9)), sync.other_sources
s, now = sync.Sources({"KO": {}}, "", None, {"KO": [["2026-12-22", 103.7, {"yahoo": 103.7}], ["2026-12-21", 102.0, {"yahoo": 102.0}]]}), {"KO": {x: v for x, v in raw.items() if x != d[3]}}
s.apply(now, {"KO": quote})
assert now["KO"][d[3]][0] == 104.0, now
sync.other_sources = official
s = sync.Sources({"KO": {}}, "")
days = [date(2026, 1, x) for x in range(1, 13)]
def fake(fn, uni, syms, since, mine=None, extra=None):
    other = {x.isoformat(): 100.0 for x in days}; other["2026-01-05"] = 110.0  # one wrong close
    for x in days[8:]: other[x.isoformat()] = 200.0  # a spin-off that only one provider adjusts
    return {"KO": {x: {"c": 100.0, "ok": [], "no": [], "s": {"yahoo": 100.0, "nasdaq": p}} for x, p in other.items()}}, {}
sync.other_sources = fake
r = sync.history_check(s, {"KO": {x: (100.0, 100.0) for x in days}}, {"KO": {}})
assert (r["n"], r["malos"], r["ajustes"], r["lista"][0][:2]) == (12, 1, 1, ["KO", "2026-01-05"]), r
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("sync.py: the Cetes auctions and what each close keeps to compare the account with the market", () => {
  const code = `
import sys
from datetime import date
sys.path.insert(0, "apps/mesa")
import sync
cell = lambda name, vals: f"<tr><td>Observaciones de {name}</td><td>10/12/2026</td><td>17/12/2026</td><td>24/12/2026</td>" + "".join(f"<td>{v}</td>" for v in vals) + "</tr>"
page = "<script>Mostrar elementos de Cetes a 28 días 9.99</script><a>Mostrar elementos de Cetes a 28 d&iacute;as</a>" + cell("Plazo en días", ["28 <i>.00000</i>"] * 3) + cell("Tasa de rendimiento 3/", ["6.20 <i>000</i>", "N/E", "6.35 <i>000</i>"]) + "<a>Mostrar elementos de Cetes a 91 días</a>" + cell("Tasa de rendimiento 3/", ["7.01 000"] * 3)
assert sync.auctions(page, [["2026-11-26", 6.19], ["2026-12-10", 6.5]]) == [["2026-11-26", 6.19], ["2026-12-03", 6.2], ["2026-12-10", 6.2], ["2026-12-24", 6.35]]
for bad in ("<p>otra tabla</p>", page.replace("<td>24/12/2026</td>", "", 2).replace("N/E", "6.21 000")):
    try:
        sync.auctions(bad)
        raise SystemExit("una tabla distinta debe fallar")
    except ValueError:
        pass
days = ["2026-12-21", "2026-12-22", "2026-12-23"]
done = {d: dict(d=d, total=1.0) for d in days} | {"2026-12-24": dict(d="2026-12-24", total=1.0, sp=7.0, ap=99.0)}
spy = {date(2026, 12, 21): (700.0, 1), date(2026, 12, 23): (702.12344, 1), date(2026, 12, 24): (703.0, 1)}
ops = [dict(t="2026-12-23T21:30:00Z", ap=-50.0), dict(t="2026-12-22T21:00:00Z", ap=10.0), dict(t="2026-12-22T20:59:00Z", ap=5.5), dict(t="2026-12-20T01:00:00Z"), dict(t="2026-12-19T01:00:00Z", ap=3.0)]
sync.beside_market(done, spy, ops)
# after the bell it belongs to the next close; Saturday's goes to Monday; a price already saved stays; an undone deposit goes away
assert [(r.get("sp"), r.get("ap")) for r in done.values()] == [(700.0, 3.0), (None, 15.5), (702.1234, None), (7.0, -50.0)], done
full = [dict(t="2026-12-23T15:00:00Z")] * 40
done["2026-12-21"]["ap"], done["2026-12-24"]["ap"] = 3.0, 1.0
sync.beside_market(done, spy, full)
assert [r.get("ap") for r in done.values()] == [3.0, 15.5, None, None], done  # what a full log has forgotten is kept
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("sync.py: a close stays provisional until every price has two sources", () => {
  const code = `
import sys
from datetime import date
sys.path.insert(0, "apps/mesa")
import sync
D = [date(2026, 12, x) for x in (15, 16, 17, 18, 21, 22, 23)]
fxc = {d: 20.0 for d in D}
raw = {"MSFT": {d: (100.0, 1) for d in D}, "WALMEX.MX": {d: (50.0, 1) for d in D}}
two = lambda k, d: 2 if k == "MSFT" or d != D[-1] else 1  # today only one source has the Mexican share
pf = dict(desde="2026-12-16", efectivo=10.0, posiciones=[dict(k="MSFT", q=2), dict(k="WALMEX.MX", q=3)])
done = {"2026-12-16": dict(d="2026-12-16", total=1.0, f=[1, 2]), "2026-12-17": dict(d="2026-12-17", total=2.0, f=[1, 2], ap=7.0), "2026-12-18": dict(d="2026-12-18", total=3.0, f=[2, 2]), "2026-12-21": dict(d="2026-12-21", total=4.0)}
sync.account_closes(done, pf, [], fxc, raw, two)
got = lambda: {k: (r["total"], tuple(r.get("f", ()))) for k, r in sorted(done.items())}
# before the first record, nothing; six sessions back, or without a count, what was saved stays; a provisional one is worked out again
assert got() == {"2026-12-16": (1.0, (1, 2)), "2026-12-17": (4160.0, (2, 2)), "2026-12-18": (3.0, (2, 2)), "2026-12-21": (4.0, ()), "2026-12-22": (4160.0, (2, 2)), "2026-12-23": (4160.0, (1, 2))}, got()
assert done["2026-12-17"]["ap"] == 7.0
raw["WALMEX.MX"][D[-1]] = (51.0, 1)  # the exchange publishes its price: the day changes once and is then final
sync.account_closes(done, pf, [], fxc, raw, lambda k, d: 2)
assert got()["2026-12-23"] == (4163.0, (2, 2))
raw["WALMEX.MX"][D[-1]] = (60.0, 1)
sync.account_closes(done, pf, [], fxc, raw, lambda k, d: 2)
assert got()["2026-12-23"] == (4163.0, (2, 2))
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("forecast log: every symbol is graded on the date that its claim names", () => {
  const code = `
import json, os, sys, tempfile
from argparse import Namespace
from datetime import date, timedelta
sys.path.insert(0, "skills/objective-market-analysis/scripts")
import forecast_log as f
year = "2026-01-01 2026-01-19 2026-02-16 2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26 2026-12-25"  # as the exchange publishes them
year += " 2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24"
year += " 2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25"
week = [d for d in (date(2026, 1, 1) + timedelta(days=n) for n in range(1096)) if d.weekday() < 5]
assert [d.isoformat() for d in week if not f.session(d)] == year.split()
assert f.due(dict(start_date="2026-12-22", horizon=20)) == "2027-01-22"
days = {"2027-03-12": 1, "2027-03-16": 1}
assert f.due_on(days, "2027-03-15", "WALMEX.MX") == "2027-03-12"  # Mexico does not open that Monday
assert f.due_on(days, "2027-03-15", "MSFT") is None and f.due_on({"2027-03-12": 1}, "2027-03-15", "WALMEX.MX") is None  # a gap in the data; not known yet
# a currency also trades on 1 January and on Martin Luther King's day: its twentieth price comes two days before the date of the claim
every = [d.isoformat() for d in week if "2026-01" in d.isoformat()]
px = {d: 18 + n / 100 for n, d in enumerate(["2025-12-22", "2025-12-23", "2025-12-24", "2025-12-25", "2025-12-26", "2025-12-29", "2025-12-30", "2025-12-31", *every])}
f.closes = lambda sym, start: sorted(px.items())
f.every_source = lambda symbols, since: {"MXN=X": {d: {"c": c, "ok": ["yahoo", "bce"], "no": [], "s": {}} for d, c in px.items()}}
base = dict(id=1, created="", claim="", symbol="MXN=X", horizon=20, start_date="2025-12-22", start_price=18.0)
with tempfile.TemporaryDirectory() as tmp:
    log = os.path.join(tmp, "log.jsonl")
    f.write(log, [dict(base, kind="prob", op="gt", threshold=0.0, prob=0.5), dict(base, id=2, kind="range", low=0.0, high=0.001, coverage=0.9), dict(base, id=3, kind="prob", op="lt", threshold=0.0, prob=0.5, start_date=date.today().isoformat())])
    f.cmd_resolve(Namespace(log=log))
    a, b, c = f.read(log)
due = f.due(base)
assert due == "2026-01-22" and a["resolved"] == b["resolved"] == due and abs(a["realized"] - (px[due] / 18 - 1)) < 1e-12, a
assert (a["outcome"], b["outcome"], a["sources"]) == (1, 0, ["yahoo", "bce"]) and "outcome" not in c
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim().split("\n").at(-1), "ok");
});

test("forecast log: luck moves together, and rises and falls are scored apart", () => {
  const code = `
import sys
from statistics import mean
sys.path.insert(0, "apps/mesa")
import sync
import forecast_log as f
row = lambda sym, op, th, p, o=0, day="2026-12-31": dict(id=1, kind="prob", claim="", symbol=sym, op=op, threshold=th, prob=p, outcome=o, resolved=day, realized=0.0, start_date="2026-12-01", start_price=1.0, horizon=21)
assert [f.kind(row("MSFT", *x, 0.5)) for x in (("ge", 0.05), ("le", -0.05), ("gt", 0.0), ("lt", 0.0), ("ge", -0.05))] == ["sube", "cae", "arriba", "abajo", None]
assert f.kind(row("MXN=X", "gt", 0.0, 0.5)) is None  # the dollar rises when shares fall: it is not optimism
many = [row(f"S{n}", "ge", 0.05, 0.2) for n in range(30)]
alone, both = f.luck(many, 2000, 0.0), f.luck(many, 2000)
wide = lambda s, k="sube": s["kinds"][k][1900] - s["kinds"][k][100]
assert abs(mean(alone["kinds"]["sube"]) - 6) < 0.3 and abs(mean(both["kinds"]["sube"]) - 6) < 0.6  # the mean does not change, the range does
assert 5 <= wide(alone) <= 9 and wide(both) > 1.8 * wide(alone), (wide(alone), wide(both))
# one symbol on one date is one move: either it rises or it falls, and a fall of 10% is also one of 5%
s = f.luck([row("A", "ge", 0.05, 0.5), row("A", "le", -0.05, 0.5)], 500)
assert sum(s["kinds"]["sube"]) + sum(s["kinds"]["cae"]) == 500 and 200 < sum(s["kinds"]["sube"]) < 300 and set(s["brier"]) == {0.25}
s = f.luck([row("A", "le", -0.05, 0.5), row("A", "le", -0.10, 0.5)], 500)
assert set(s["kinds"]["cae"]) == {0, 2}
# two shares fall together more often than one share and an inverse fund, which is 4% of the time when neither knows of the other
both = lambda a, b: mean(x > 0.6 for x in f.luck([row(a, "le", -0.05, 0.2), row(b, "le", -0.05, 0.2)])["brier"])
assert both("A", "B") > 0.055 and both("A", "SOXS") < 0.025, (both("A", "B"), both("A", "SOXS"))
assert f.by_kind([row("SOXS", "ge", 0.0, 0.5)], f.luck([row("SOXS", "ge", 0.0, 0.5)], 10)) == ([], dict(v=0, p=1.0))
t = sync.track(many + [row("B", "le", -0.05, 0.6, 1), row("B", "ge", 0.05, 0.4, 0, "2026-11-30"), row("C", "lt", 0.0, 1.0, 1), row("C", "le", 0.0, 0.58, 1)])
assert [(c["b"], c["n"]) for c in t["cal"]] == [("20–40%", 30), ("40–60%", 2), ("60–80%", 1), ("80–100%", 1)], t["cal"]  # a 60% counts once
assert [(x["k"], x["n"], x["real"]) for x in t["tipos"]] == [("sube", 31, 0.0), ("cae", 1, 1.0), ("abajo", 2, 1.0)] and t["sesgo"]["v"] == 7.2, t["tipos"]
assert t["banda"][0] < t["esperado"] < t["banda"][1] and sync.track([])["tipos"] == [], t
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("sync.py: the backtest of each symbol by itself", () => {
  const code = `
import math, random, sys
from datetime import date, timedelta
sys.path.insert(0, "apps/mesa")
import sync
random.seed(7)
m = sync.Model.__new__(sync.Model)
m.n, m.cetes, m.prima, m.uni = 2600, 0.06, 0.045, {"AAA.MX": {}, "BBB": {}, "NEW": {}, "GLD": {"t": "no"}, "^SOX": {"t": "idx"}}
m.cal = [date(2016, 1, 1) + timedelta(days=i) for i in range(m.n)]
m.fxr = [0.0] + [random.gauss(0, 0.006) for _ in range(m.n - 1)]
m.usd = {s: [0.0] + [random.gauss(0.0004, v) for _ in range(m.n - 1)] for s, v in (("AAA.MX", 0.01), ("BBB", 0.03), ("NEW", 0.02), ("GLD", 0.008), ("^SOX", 0.02))}
m.raw = {s: {m.cal[2300 if s == "NEW" else 0]: 1} for s in m.usd}
r = sync.coverage_alone(m)
one = sync.coverage(m, {"BBB": 1.0}, 0.0, 20)
# NEW has too few sessions of its own and an index is not something to hold: neither counts
assert (r["simbolos"], r["n"], r["desde"]) == (3, 3 * one["n"], one["desde"]), (r, one)
assert 0.01 <= r["abajo"] <= 0.1 and 0.01 <= r["arriba"] <= 0.1 and abs(r["perdio"] - r["dicho"]) < 0.12, r
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), "ok");
});

test("dividends tool: the previous close as Nasdaq adjusts it, the cut of the ex-date and the next date", () => {
  const block = (lastSalePrice, netChange, lastTradeTimestamp) => ({ lastSalePrice, netChange, lastTradeTimestamp });
  const during = quoted({ primaryData: block("$16.37", "+0.2105", "Dec 23, 2026 12:50 PM ET"), secondaryData: null });
  assert.deepEqual([during[0], during[1].toFixed(4)], ["2026-12-23", "16.1595"]);
  const after = quoted({ primaryData: block("$16.3269", "-0.0231", "Dec 23, 2026 4:44 PM ET"), secondaryData: block("$16.35", "+0.1905", "Closed at Dec 23, 2026 4:00 PM ET") });
  assert.deepEqual([after[0], after[1].toFixed(4)], ["2026-12-23", "16.1595"]); // the change after hours is against today's close: not that one
  assert.equal(quoted({ primaryData: block("$16.32", "-0.03", "Dec 23, 2026 4:44 PM ET"), secondaryData: null }), null);
  assert.equal(quoted({ primaryData: block("$16.32", "-0.03", "Dec 24, 2026 8:10 AM ET"), secondaryData: null }), null);
  assert.equal(quoted({ primaryData: block("$16.32", "", "Dec 23, 2026 12:50 PM ET") }), null);
  assert.deepEqual([cut(16.58, 16.1595), cut(93.28, 93.28), cut(93.28, 93.2799), cut(100, 50), cut(16.58, 0)], [0.4205, null, null, null, null]);
  const paid = (list) => list.map(([d, x]) => [d, x ?? 0.5]), regular = paid([["2025-03-14"], ["2025-06-13"], ["2025-09-15"], ["2025-11-28"], ["2026-03-13"], ["2026-06-15"], ["2026-09-15"], ["2026-12-01", 0.53]]);
  assert.deepEqual(expected(regular, "2026-12-23"), ["2027-03-12", 0.53]);
  assert.deepEqual(expected(regular, "2026-12-01")[0], "2027-03-12"); // the day it is paid, the next one is not that same payment
  assert.equal(expected(paid([["2025-04-17"], ["2025-08-26"], ["2026-04-24"], ["2026-06-03"], ["2026-12-09"]]), "2026-12-23"), null);
  assert.deepEqual(expected([["2024-12-16", 1.6], ["2025-06-16", 0.8], ["2025-12-16", 1.6], ["2026-06-15", 0.5], ["2026-12-15", 4.4]], "2026-12-23"), ["2027-06-14", null]);
  assert.equal(expected([], "2026-12-23"), null);
});

test("dividends of the account: who is entitled, what left the price today and no false alarm", () => {
  const doc = { d: { VALE: [["2026-12-23", { yahoo: 0.42, nasdaq: 0.4205 }, "2027-03-01", "En dos partes."], ["2026-12-09", { yahoo: 0.408, sec: 0.4239 }, "2026-12-31"], ["2026-11-20", { yahoo: 1 }, "2026-12-01"]], PEP: [["2026-12-11", { yahoo: 0.5 }, "2026-12-18"], ["2027-01-05", { nasdaq: 0.53 }, "2027-01-20"]] }, sig: { PEP: ["2027-03-12", 0.53], VALE: ["2027-04-23", null] } };
  assert.deepEqual(M.payout(["x", { yahoo: 0.408, sec: 0.4239 }]), { ex: "x", usd: 0.4239, pay: null, note: null, ok: 2, of: 2 });
  assert.equal(M.payout(["x", { yahoo: 0.3, nasdaq: 0.42 }]).ok, 1);
  const cuts = M.cutsOn(doc, "2026-12-23");
  assert.deepEqual(Object.keys(cuts), ["VALE"]);
  const closes = { q: { VALE: [["2026-12-22", 16.58, {}], ["2026-12-21", 16.41, {}]] } }, q = (prev) => ({ VALE: { p: 16.35, prev, t: Date.parse("2026-12-23T18:00:00Z"), zone: M.NY } });
  assert.equal(M.asTraded(q(16.16), closes, cuts).VALE.prev, 16.58); // Google lowers the previous close: the account did have 16.58
  const same = q(16.58);
  assert.equal(M.asTraded(same, closes, cuts), same);
  assert.equal(M.asTraded(q(16.16), { q: { VALE: [["2026-12-21", 16.58, {}]] } }, cuts).VALE.prev, 16.16); // an older close proves nothing
  const pf = { efectivo: 1000, desde: "2026-12-04", posiciones: [{ k: "VALE", n: "Vale", q: 10, c: 3000 }, { k: "PEP", n: "Pepsi", q: 2, c: 3000 }] };
  const quotes = { ...q(16.58), PEP: { p: 93, prev: 93, t: Date.parse("2026-12-23T18:00:00Z"), zone: M.NY }, [M.FX]: { p: 20, prev: 20 } };
  const with0 = M.value(pf, quotes, 20, "2026-12-23"), v = M.value(pf, quotes, 20, "2026-12-23", [], cuts), r = v.rows[0];
  assert.deepEqual([v.total, v.d, r.d], [with0.total, with0.d, with0.rows[0].d]); // owed money is not in the total until it is paid
  assert.deepEqual([r.div.mxn.toFixed(2), r.div.pct.toFixed(4), v.div.toFixed(2), v.rows[1].div], ["84.10", ((16.35 + 0.4205) / 16.58 - 1).toFixed(4), "84.10", null]);
  const bought = M.value(pf, quotes, 20, "2026-12-23", [{ k: "VALE", n: "Vale", tipo: "compra", q: 10, mxn: 3300, f: "2026-12-23" }], cuts);
  assert.equal(bought.rows[0].div, null); // bought on the ex-date: the dividend is of whoever sold
  const big = { VALE: { ...cuts.VALE, usd: 1.2 } }, now = Date.parse("2026-12-23T18:00:00Z"), mk = M.market(now), fall = { ...quotes, VALE: { ...quotes.VALE, p: 15.4 } };
  const warn = (c) => M.attention({ val: M.value(pf, fall, 20, "2026-12-23", [], c), quotes: fall, limits: {}, agenda: null, now, mk, check: {}, live: true, saved: fall }).filter((a) => a.k === "VALE").length;
  assert.deepEqual([warn({}), warn(big)], [1, 0]); // -7.1% in price, +0.1% with the dividend: only the first is an alarm

  // PEP was bought on 14 Dec: its dividend of the 11th is not theirs; VALE doubled on 15 Dec: the one of the 9th is for five shares
  const ops = [{ t: "2026-12-15T18:00:00Z", op: { k: "VALE", f: "2026-12-15" }, antes: { ...pf, posiciones: [{ k: "VALE", n: "Vale", q: 5, c: 1500 }, pf.posiciones[1]] } }, { t: "2026-12-14T18:00:00Z", op: { k: "PEP", f: "2026-12-14" }, antes: { ...pf, posiciones: [{ k: "VALE", n: "Vale", q: 5, c: 1500 }] } }];
  assert.deepEqual([M.heldOn(pf, ops, "2026-12-08").posiciones.length, M.heldOn(pf, ops, "2026-12-14").posiciones[0].q, M.heldOn(pf, ops, "2026-12-22")], [1, 5, pf]);
  const list = M.dividends(doc, pf, ops, now, 20), brief = list.map((x) => [x.k, x.ex, x.q, x.state, x.mxn === null ? null : Math.round(x.mxn)]);
  assert.deepEqual(brief, [["VALE", "2027-04-23", 10, "estimado", null], ["PEP", "2027-03-12", 2, "estimado", 21], ["PEP", "2027-01-05", 2, "anunciado", 21], ["VALE", "2026-12-23", 10, "pendiente", 84], ["VALE", "2026-12-09", 5, "pendiente", 42]]);
  assert.equal(M.dividends(doc, pf, ops, Date.parse("2026-12-31T18:00:00Z"), 20).find((x) => x.ex === "2026-12-09").state, "pagado");
  const dates = M.dividendDates(list, now);
  assert.deepEqual(dates.map((e) => [e.f, e.k]), [["2027-01-05", "PEP"], ["2027-01-20", "PEP"], ["2026-12-31", "VALE"]]); // sixty days ahead
  assert.match(dates[0].n, /^Pepsi reparte dividendo: 0.53 dólares por título$/);
  assert.deepEqual(M.dividends(null, pf, [], now, 20), []);
  // cut before the first day on record: only the one paid after the cash was typed, supposing the same shares
  const early = { d: { PEP: [["2026-12-03", { yahoo: 0.5 }, "2026-12-15"], ["2026-12-02", { yahoo: 0.5 }, null], ["2026-11-20", { yahoo: 0.5 }, "2026-12-01"]] } };
  assert.deepEqual(M.dividends(early, pf, [], now, 20).map((x) => [x.ex, x.state, x.guess]), [["2026-12-03", "pagado", true]]);
  assert.deepEqual(M.dividends(early, { ...pf, efe: "2026-12-20" }, [], now, 20), []); // the cash typed on the 20th already has it
  assert.equal(M.dividends(doc, { ...pf, efe: "2026-12-31" }, ops, Date.parse("2027-01-04T18:00:00Z"), 20).find((x) => x.ex === "2026-12-09").state, "incluido");
  assert.deepEqual([M.cashDay({ act: "2026-12-07T06:05:00Z", origen: "capturas", desde: "2026-12-04" }), M.cashDay({ act: "2026-12-20T06:05:00Z", origen: "app", desde: "2026-12-04" }), M.cashDay(null)], ["2026-12-06", "2026-12-04", null]);
});

test("sync.py: what was saved of a dividend is kept and what is read now wins", () => {
  const code = `
import json, os, sys, tempfile, types
sys.path.insert(0, "apps/mesa")
import sync
def run(args, **k):
    assert "EWW:etf" in args and "^NDX" not in args and "ALPEKA.MX" not in args, args
    json.dump({"d": {"VALE": [["2026-12-23", {"yahoo": 0.41}, None]], "FUERA": [["2026-12-23", {"yahoo": 1}, None]]}, "sig": {"PEP": ["2027-03-12", 0.53]}, "fallas": {}}, open(args[args.index("--json") + 1], "w"))
    return types.SimpleNamespace(stderr="")
sync.subprocess.run = run
uni = {"VALE": {}, "EWW": {"etf": 1}, "PEP": {}, "^NDX": {}, "ALPEKA.MX": {}}
saved = {"d": {"VALE": [["2026-12-23", {"yahoo": 0.4205, "nasdaq": 0.4205}, "2027-03-01", "nota"], ["2020-01-01", {"yahoo": 9}, None]]}}
with tempfile.TemporaryDirectory() as out:
    doc, bad = sync.dividends(out, uni, saved)
    assert doc == {"d": {"VALE": [["2026-12-23", {"yahoo": 0.41, "nasdaq": 0.4205}, "2027-03-01", "nota"]]}, "sig": {"PEP": ["2027-03-12", 0.53]}} and not bad, doc
    def broken(*a, **k): raise OSError("sin red")
    sync.subprocess.run = broken
    doc, bad = sync.dividends(out, uni, saved)
    assert doc["d"]["VALE"][0][1] == {"yahoo": 0.4205, "nasdaq": 0.4205} and bad, (doc, bad)  # without network, what was saved stays
print("ok")
`;
  assert.equal(execFileSync("python3", ["-c", code], { cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(), "ok");
});
