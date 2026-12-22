#!/usr/bin/env node
/**
 * Option-implied volatility and probabilities from Nasdaq's public option chains.
 * Fallback for options_get_implied_move when Cboe refuses the request (HTTP 403).
 *
 * Usage (from the repo, after npm run build):
 *   node scripts/nasdaq_options.mjs NVDA QQQ:etf SMH:etf --dates 2027-01-22,2027-06-17 --levels -10,-5,5,10
 *   node scripts/nasdaq_options.mjs NVDA QQQ:etf --near 20=2027-01-22,125=2027-06-24 --json out.json
 *
 * --dates asks for exact expiries. --near name=date takes the listed expiry closest to each date (within 12 days, or 45
 * when the date is more than 60 days away) and --json writes {SYMBOL: {name: {iv, dias, vence, spot, p: {"-10": 0.07}}}}.
 *
 * Prints, per symbol and expiry: spot, at-the-money implied volatility, one-sigma move to expiry, and the
 * risk-neutral probability of ending at or beyond each level, from the slope of put (down) and call (up) prices.
 * Risk-neutral odds include a risk premium: quote them as "probabilidad que paga el mercado", not as a forecast.
 * The vendor behind this endpoint fails now and then (code 3004), so each request is tried up to 3 times.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const dates = opt("--dates", "").split(",").filter(Boolean).map((d) => ({ name: d, date: d, exact: true }));
for (const x of opt("--near", "").split(",").filter(Boolean)) { const [name, date] = x.split("="); dates.push({ name, date, exact: false }); }
const levels = opt("--levels", "-10,-5,5,10").split(",").map(Number);
const rate = Number(opt("--rate", "0.041"));
const jsonOut = opt("--json", "");
const symbols = args.filter((a) => !a.startsWith("--"));
if (!symbols.length || !dates.length) {
  console.error("Usage: node nasdaq_options.mjs SYM[:etf]... (--dates YYYY-MM-DD[,...] | --near name=YYYY-MM-DD[,...]) [--levels -10,-5,5,10] [--rate 0.041] [--json FILE]");
  process.exit(1);
}

let httpGet;
for (const up of ["../../../dist", "../../../../dist"]) {
  try { ({ httpGet } = await import(pathToFileURL(path.resolve(here, up, "services/http.js")).href)); break; } catch { /* try the next location */ }
}
if (!httpGet) { console.error("dist/ not found: run npm run build in the repo first."); process.exit(1); }

const DAY = 86400000;
const num = (x) => { const v = Number.parseFloat(String(x ?? "").replace(/,/g, "")); return Number.isFinite(v) ? v : null; };
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const cdf = (x) => { // Abramowitz-Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * (Math.abs(x) / Math.SQRT2));
  const e = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + e) / 2 : (1 - e) / 2;
};
const straddle = (F, K, sd) => { const d1 = Math.log(F / K) / sd + sd / 2, d2 = d1 - sd; return F * (2 * cdf(d1) - 1) - K * (2 * cdf(d2) - 1); };
const solve = (F, K, px) => { let lo = 1e-4, hi = 4; for (let i = 0; i < 70; i++) { const m = (lo + hi) / 2; if (straddle(F, K, m) < px) lo = m; else hi = m; } return (lo + hi) / 2; };

async function chain(symbol, cls, from, to) {
  const p = `/api/quote/${symbol}/option-chain?assetclass=${cls}&limit=3000&fromdate=${from}&todate=${to}&excode=oprac&callput=callput&money=all&type=all`;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await Promise.race([httpGet("nasdaq", p, { ttl: 1 }), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 15000))]);
      if (r.data?.table?.rows?.length) return r.data;
    } catch { /* retry */ }
  }
  return null;
}

/** Rows grouped by expiry: {"2027-01-22": [row, ...]} */
function byExpiry(data) {
  const out = {};
  let ex = null;
  for (const r of data?.table?.rows ?? []) {
    if (r.expirygroup) { ex = iso(Date.parse(`${r.expirygroup} UTC`)); continue; }
    if (ex) (out[ex] ??= []).push(r);
  }
  return out;
}

/** Slope of prices around strike K: P(S<K) for puts, P(S>K) for calls (before the discount factor). */
function digital(list, K, sign) {
  const below = list.filter((x) => x[0] < K).slice(-2), above = list.filter((x) => x[0] >= K).slice(0, 2);
  if (!below.length || !above.length) return null;
  const a = below[0], b = above[above.length - 1];
  return (sign * (b[1] - a[1])) / (b[0] - a[0]);
}

function read(rows, spot, expiry) {
  const T = (Date.parse(`${expiry}T21:00:00Z`) - Date.now()) / (365 * DAY);
  if (T <= 0) return null;
  const g = Math.exp(rate * T), C = [], P = [], both = [];
  for (const r of rows) {
    const k = num(r.strike), cb = num(r.c_Bid), ca = num(r.c_Ask), pb = num(r.p_Bid), pa = num(r.p_Ask);
    if (!k) continue;
    const okC = cb && ca && ca - cb <= 0.35 * ca + 0.1, okP = pb && pa && pa - pb <= 0.35 * pa + 0.1;
    if (okC) C.push([k, (cb + ca) / 2]);
    if (okP) P.push([k, (pb + pa) / 2]);
    if (okC && okP) both.push([k, (cb + ca) / 2, (pb + pa) / 2]);
  }
  C.sort((x, y) => x[0] - y[0]); P.sort((x, y) => x[0] - y[0]);
  const atm = both.sort((x, y) => Math.abs(x[1] - x[2]) - Math.abs(y[1] - y[2])).slice(0, 3);
  if (!atm.length) return null;
  const F = atm.reduce((s, [k, c, p]) => s + k + g * (c - p), 0) / atm.length;
  const sd = atm.reduce((s, [k, c, p]) => s + solve(F, k, g * (c + p)), 0) / atm.length;
  const p = {};
  for (const l of levels) {
    const v = l <= 0 ? digital(P, spot * (1 + l / 100), 1) : digital(C, spot * (1 + l / 100), -1);
    p[l] = v === null ? null : Math.round(Math.min(1, Math.max(0, v * g)) * 1000) / 1000;
  }
  return { iv: Math.round((sd / Math.sqrt(T)) * 1e4) / 1e4, sd, dias: Math.round(T * 3650) / 10, vence: expiry, spot, p };
}

async function one(symbol, cls, d) {
  const t = Date.parse(`${d.date}T00:00:00Z`);
  const far = t - Date.now() > 60 * DAY;
  // Near mode widens the window step by step: small windows answer fast and rarely fail; symbols with
  // monthly expiries only need the wide ones.
  for (const w of d.exact ? [0] : far ? [4, 10, 24, 45] : [3, 12]) {
    const data = await chain(symbol, cls, iso(Math.max(Date.now() + 2 * DAY, t - w * DAY)), iso(t + w * DAY));
    const spot = num(/\$([\d,.]+)/.exec(data?.lastTrade ?? "")?.[1]?.replace(/\.$/, ""));
    if (!spot) continue;
    const g = byExpiry(data);
    for (const ex of Object.keys(g).sort((a, b) => Math.abs(Date.parse(a) - t) - Math.abs(Date.parse(b) - t))) {
      const r = read(g[ex], spot, ex);
      if (r) return r;
    }
  }
  return null;
}

const jobs = [], res = {};
for (const item of symbols) for (const d of dates) jobs.push([item, d]);
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const [item, d] = jobs[next++];
    const [symbol, cls = "stocks"] = item.split(":");
    (res[symbol.toUpperCase()] ??= {})[d.name] = await one(symbol.toUpperCase(), cls, d);
  }
}
await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(res));

const pct = (v) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(0)}%`);
console.log(`| Symbol | Expiry | Spot | ATM IV | 1σ move | ${levels.map((l) => (l <= 0 ? `P(≤${l}%)` : `P(≥+${l}%)`)).join(" | ")} |`);
console.log(`|${" --- |".repeat(5 + levels.length)}`);
for (const item of symbols) {
  const s = item.split(":")[0].toUpperCase();
  for (const d of dates) {
    const r = res[s]?.[d.name];
    console.log(r ? `| ${s} | ${r.vence} | ${r.spot.toFixed(2)} | ${pct(r.iv)} | ±${(r.sd * 100).toFixed(1)}% | ${levels.map((l) => pct(r.p[l])).join(" | ")} |` : `| ${s} | ${d.date} | no data |`);
  }
}
process.exit(0);
