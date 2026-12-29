#!/usr/bin/env node
/**
 * The app's numbers in the terminal, from the same engine, so that a written alert and the screen never disagree.
 *
 * Usage: node apps/mesa/resumen.mjs DIR [--mover DE:A:PESOS ...] [--sesiones 20|125]
 *   DIR holds what sync.py and entorno.mjs wrote (riesgo, cotiz, pronosticos, fuentes, dividendos, termometro, z20, z125) and the app's own documents
 *   (cartera, cierres, operaciones, config, agenda), as .json files in DIR or in any folder below it.
 *   --mover simulates changes: KEY or EF (cash), e.g. --mover EF:SPY:10000 --mover NVDA:EF:5000
 */
import fs from "node:fs";
import path from "node:path";

await import("./engine.js");
const M = globalThis.Mesa;
M.zone = M.PT;
const print = (s) => console.log(String(s).replace(/\u2060/g, "").replace(/\u00a0/g, " ")); // the page's invisible joiners are of no use here
const args = process.argv.slice(2), moves = [];
let H = "20", dir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--mover") { const [de, a, m] = args[++i].split(":"); moves.push({ de, a, m: Number(m) }); }
  else if (args[i] === "--sesiones") H = args[++i];
  else dir = args[i];
}
if (!dir) { console.error("Usage: node resumen.mjs DIR [--mover DE:A:PESOS ...] [--sesiones 20|125]"); process.exit(1); }

/** The newest document with that name anywhere below DIR: by its own time (t or act), else by the file's. */
const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath ?? f.path, f.name));
function read(name, need = false) {
  const found = files.filter((x) => path.basename(x) === `${name}.json`).map((f) => {
    const d = JSON.parse(fs.readFileSync(f, "utf8")), doc = d && d.data && typeof d.data === "object" && "version" in d ? d.data : d;
    return { doc, t: Date.parse(doc?.t ?? doc?.act) || fs.statSync(f).mtimeMs };
  }).sort((x, y) => y.t - x.t);
  if (!found.length && need) { console.error(`falta ${name}.json en ${dir}`); process.exit(1); }
  return found[0]?.doc ?? null;
}

const now = Date.now(), mk = M.market(now), cartera = read("cartera", true), quotes = M.readSaved(read("cotiz", true)), config = read("config");
const prior = (read("cierres")?.dias ?? []).filter((d) => d.d < mk.day).at(-1), fxPrev = prior && M.sessionsBetween(prior.d, mk.day) <= 1 ? prior.fx : quotes[M.FX]?.prev;
const trades = (read("operaciones")?.items ?? []).map((o) => o.op).filter((o) => o?.f === mk.day), cuts = M.cutsOn(read("dividendos"), mk.day);
const val = M.value(cartera, quotes, fxPrev, mk.day, trades, cuts), ses = M.atClose(cartera, quotes, fxPrev, mk, trades, cuts, read("cierres")?.dias) ?? val; // ses: the session's result, with the dollar of the close
const row = (...c) => print(`| ${c.join(" | ")} |`), day = mk.isToday ? "hoy" : `el ${M.weekday(mk.day)} ${M.shortDate(mk.day)}`;

print(`Bolsa ${mk.open ? "abierta" : "cerrada"}. Precios: ${M.when({ t: new Date(val.newest ?? now).toISOString() }, now)}. Dólar ${M.num(val.fx, 3)}`);
print(`Cuenta ${M.money(ses.total)}${ses === val ? "" : ` al cierre, con el dólar en ${M.num(ses.fx, 3)}`}: ${M.money(ses.d, true)} (${M.pct(ses.dPct, 2)}) ${day}; por precios ${M.money(ses.dPrice, true)}, por el dólar ${M.money(ses.dFx, true)}`);
if (ses !== val) print(`Ahora ${M.money(val.total)}: ${M.money(val.total - ses.total, true)} después del cierre, por el dólar`);
print(`Invertido ${M.money(ses.inv)}, efectivo ${M.money(ses.cash)}, ganancia ${M.money(ses.gain, true)} (${M.pct(ses.gain / ses.cost)})${val.missing.length ? `; sin precio: ${val.missing.join(", ")}` : ""}\n`);
row("Posición", "Valor", "Peso", "Cambio", "Efecto", "Ganancia"); row("---", "---", "---", "---", "---", "---");
for (const r of [...ses.rows, ...ses.closed].sort((a, b) => a.d - b.d)) row(`${r.k} ${r.n}`, M.money(r.v), M.pct(r.w ?? 0, 1, false), M.pct(r.dPct), M.money(r.d, true), r.sold ? "vendida" : M.pct(r.gainPct));

const divs = M.dividends(read("dividendos"), cartera, read("operaciones")?.items, now, val.fx), sum = (st) => M.money(divs.filter((x) => x.state === st).reduce((a, x) => a + (x.mxn ?? 0), 0));
if (divs.some((x) => x.state === "pendiente" || x.state === "pagado")) print(`\nDividendos, antes de impuestos: ${sum("pendiente")} por cobrar y ${sum("pagado")} pagados después de anotar el efectivo el ${M.shortDate(M.cashDay(cartera))}; no están en la cuenta${divs.some((x) => x.guess) ? `. Suponen títulos anteriores al ${M.shortDate(cartera.desde)}: ${divs.filter((x) => x.guess).map((x) => x.n).join(", ")}` : ""}`);
for (const r of val.rows.filter((x) => x.div)) print(`${r.n} cotiza ${day} sin su dividendo de ${M.num(r.div.usd, 4)} USD (${r.div.ok} fuentes): ${M.pct(r.dPct)} en precio, ${M.pct(r.div.pct)} con él, ${M.money(r.div.mxn)} por cobrar`);

const risk = read("riesgo"), z = read(`z${H}`), odds = read("pronosticos");
const vs = M.beside({ cierres: read("cierres"), fuentes: read("fuentes"), dividendos: read("dividendos"), cartera }, divs);
if (vs) {
  const side = (n, x) => `${n} ${M.money(x, true)} (${M.pct(x / vs.put, 2)})`, z20 = read("z20"), am = {};
  for (const r of val.rows) am[r.k] = (am[r.k] ?? 0) + r.v;
  const far = risk && z20 && val.rows.length ? new M.Sim(z20, risk, "20").apart(am, vs.n) : null;
  print(`\nContra el mercado, del cierre del ${M.shortDate(vs.from)} al del ${M.shortDate(vs.to)} (${vs.n} sesiones): ${side("la cuenta", vs.me)}, con ${M.money(vs.interest)} de intereses y ${M.money(vs.dividends)} de dividendos que no están en su saldo; ${side(`la misma mezcla, ${Math.round(vs.w * 100)}% S&P 500 y el resto en Cetes,`, vs.mix)}; ${side("todo S&P 500", vs.spy)}; ${side("todo Cetes", vs.cetes)}`);
  print(`Por sus posiciones ${M.money(vs.me - vs.mix, true)}${far ? `; por puro azar quedaría entre ${M.money(far[0], true)} y ${M.money(far[1], true)} en 9 de cada 10 casos (estimación)` : ""}`);
}
if (risk && z) {
  const sim = new M.Sim(z, risk, H), am = {};
  for (const r of val.rows) am[r.k] = (am[r.k] ?? 0) + r.v;
  const line = (n, s) => row(n, M.prob(s.loss), M.money(s.median, true), M.money(s.p5, true), M.money(s.p95, true), M.money(s.worst, true), M.money(s.best, true));
  print(`\nAl ${M.shortDate(sim.due, true)} (${sim.indep} periodos independientes, estimación)`);
  row("Opción", "P(pierde)", "Mediana", "P5", "P95", "Prom. 5% peor", "Prom. 5% mejor"); row("---", "---", "---", "---", "---", "---", "---");
  line("Como está", sim.stats(sim.run(am, val.cash)));
  line("Como está, sin ganancia extra (adversa)", sim.stats(sim.run(am, val.cash, 0, true)));
  if (moves.length) {
    const c = M.compareMoves(sim, val, moves);
    line(moves.map((m) => `${m.de} a ${m.a} ${M.money(m.m)}`).join(" + "), c.after);
    print(`\nComisión ${M.money(c.plan.cost)}, impuesto estimado ${M.money(c.plan.tax)}, le gana a no mover nada ${M.prob(c.beats)}${c.unknown.length ? `; sin historia propia: ${c.unknown.join(", ")}` : ""}`);
  }
  const each = sim.alone(Object.keys(am)), cents = (x) => `${x.k} pierde ${M.prob(x.loss)}, ${M.money(x.worst, true)} / ${M.money(x.best, true)}`;
  print(`\nPor cada $100, cada una sola (prom. 5% peor / 5% mejor): ${each.slice(0, 5).map(cents).join("; ")}${each.length > 5 ? `; la de menos riesgo, ${cents(each.at(-1))}` : ""}`);
  const past = risk.prueba?.[H];
  if (past) print(`\nPrueba hacia atrás (${past.n} periodos desde ${past.desde}): peor que su P5 ${M.pct(past.abajo, 1, false)}, mejor que su P95 ${M.pct(past.arriba, 1, false)}; perdió ${M.prob(past.perdio)} contra ${M.prob(past.dicho)} dicho`);
  const nd = sim.returns("^NDX"), acc = sim.run(am), mx = M.mean(nd), my = M.mean(acc);
  let xy = 0, xx = 0;
  for (let i = 0; i < sim.n; i++) { xy += (nd[i] - mx) * (acc[i] - my); xx += (nd[i] - mx) ** 2; }
  const usd = val.rows.filter((r) => M.isUsd(r.k)).reduce((s, r) => s + r.v, 0);
  print(`\nSensibilidad: ${M.money(xy / xx / 100)} por 1% del Nasdaq 100; ${M.money((usd / val.fx) * 0.1)} por 10 centavos del dólar`);
  const sox = odds?.indices.find((x) => x.k === "^SOX" && String(x.h) === H)?.p;
  if (sox) {
    const s = sim.scenarios(am, val.cash, "^SOX", [[null, -0.1], [-0.1, 0], [0, 0.1], [0.1, null]]), w = M.bands(sox), p = [w[0], w[1] + w[2], w[3] + w[4], w[5]];
    print(`Según los chips: ${["−10% o peor", "−10 a 0%", "0 a +10%", "+10% o mejor"].map((t, i) => `${t}: ${p[i]}%, ${M.money(s[i].mean, true)}`).join("; ")}`);
  }
}
for (const x of odds?.indices.filter((i) => String(i.h) === H) ?? []) print(`${x.n} al ${M.shortDate(x.vence)}: abajo ${M.prob(x.p["0"].p)}, −5% ${M.prob(x.p["-5"].p)}, −10% ${M.prob(x.p["-10"].p)}, +5% ${M.prob(x.p["5"].p)}, +10% ${M.prob(x.p["10"].p)} (base ${M.num(x.base, 2)})`);
const proof = read("fuentes"), ev = val.rows.map((r) => [r.n, M.evidence(r.k, proof, {}, {})]), alone = ev.filter(([, e]) => !(e?.n > 1)).map(([n, e]) => `${n}${e?.list.length > 1 ? " (no coinciden)" : ""}`);
if (proof) print(`\nFuentes: ${ev.length - alone.length} de ${ev.length} posiciones con dos o más que coinciden, al cierre del ${M.shortDate(ev.map(([, e]) => e?.d ?? "").sort().at(-1) || mk.day)}${alone.length ? `; sin confirmar: ${alone.join(", ")}` : ""}${Object.keys(proof.fallas ?? {}).length ? `. No respondieron: ${Object.keys(proof.fallas).join(", ")}` : ""}`);
const far = (read("termometro")?.items ?? []).filter((x) => x.q !== null && (x.q >= 0.9 || x.q <= 0.1));
if (far.length) print(`Termómetro en extremos: ${far.map((x) => `${x.n} ${x.v} (más alto que en ${Math.round(x.q * 100)} de cada 100 ${x.base}; ${x.s}, ${M.shortDate(x.d)})`).join("; ")}`);
const gap = prior && M.sessionsBetween(prior.d, mk.day) === 1 ? M.mismatch(val, prior, read("operaciones")?.items) : null;
const alerts = M.attention({ val, quotes, limits: config?.umbrales, agenda: { items: [...(read("agenda")?.items ?? []), ...M.dividendDates(divs, now)] }, now, mk, gap, proof });
print(`\nAtención:\n${alerts.map((a) => `- [${a.lvl}] ${a.txt}`).join("\n") || "- nada"}`);
