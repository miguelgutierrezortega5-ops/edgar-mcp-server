/* Mesa engine: every calculation the app makes, with no page and no network, so that test/mesa.test.mjs can check it.
 * Loaded by index.html as a plain script and by the tests with import(); both read globalThis.Mesa. */
globalThis.Mesa = (() => {
  "use strict";
  const DAY = 864e5, FX = "MXN=X", FEE = 0.0029;
  const NY = "America/New_York", MX = "America/Mexico_City", PT = "America/Los_Angeles";

  // ---------- Clock and market calendar (NYSE; the Mexican exchange follows the same hours) ----------
  const CLOSED = new Set(("2026-12-25 2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 "
    + "2027-12-24 2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25").split(" "));
  const EARLY = new Set("2026-12-24 2027-11-26 2028-07-03 2028-11-24".split(" "));
  /** Sessions of New York on which the Mexican exchange closes (BMV calendar and CNBV rules), so nothing trades in the SIC. */
  const MX_CLOSED = new Set("2027-02-01 2027-03-15 2027-03-25 2027-09-16 2027-11-02 2027-11-15".split(" "));
  const formats = {};
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (t) => new Date(t).toISOString().slice(0, 10);

  function parts(t, tz) {
    const f = formats[tz] ??= new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const o = {};
    for (const p of f.formatToParts(t)) o[p.type] = Number(p.value);
    return o;
  }
  const offset = (t, tz) => {
    const p = parts(t, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(t / 1000) * 1000;
  };
  /** Calendar date (yyyy-mm-dd) of an instant in a time zone. */
  const dateIn = (t, tz) => { const p = parts(t, tz); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; };
  /** Instant (ms) of a wall-clock date and time in a time zone, daylight saving included. */
  const instant = (date, time, tz) => {
    const g = Date.parse(`${date}T${time}Z`);
    return g - offset(g - offset(g, tz), tz);
  };
  const isSession = (d) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w > 0 && w < 6 && !CLOSED.has(d); };
  /** The session n steps after (or before, n < 0) a date. */
  function shift(d, n) {
    let t = Date.parse(`${d}T12:00:00Z`);
    for (let k = Math.abs(n); k > 0;) { t += Math.sign(n) * DAY; if (isSession(iso(t))) k--; }
    return iso(t);
  }
  /** Sessions left from date a (exclusive) to date b (inclusive). */
  function sessionsBetween(a, b) {
    let n = 0;
    for (let t = Date.parse(`${a}T12:00:00Z`) + DAY; iso(t) <= b; t += DAY) if (isSession(iso(t))) n++;
    return n;
  }
  /** phase: abierto | antes | despues | cerrado. day: the session today's prices belong to. mxOff, mxOffNext: Mexico closes
   * today, or on the next session. */
  function market(now) {
    const d = dateIn(now, NY), on = isSession(d);
    const opens = instant(d, "09:30:00", NY), closes = instant(d, EARLY.has(d) ? "13:00:00" : "16:00:00", NY);
    const phase = !on ? "cerrado" : now < opens ? "antes" : now < closes ? "abierto" : "despues";
    const day = on && now >= opens ? d : shift(d, -1);
    const nextDay = on && now < opens ? d : shift(d, 1);
    return { phase, open: phase === "abierto", day, isToday: day === d, prev: shift(day, -1), closes, early: EARLY.has(d), nextDay, nextOpen: instant(nextDay, "09:30:00", NY), mxOff: MX_CLOSED.has(d), mxOffNext: MX_CLOSED.has(nextDay) };
  }

  // ---------- Live price sheet (Google Sheets, exported as CSV) ----------
  const ZONES = { INDEXCBOE: "America/Chicago", BMV: MX, INDEXBMV: MX, KRX: "Asia/Seoul", INDEXNIKKEI: "Asia/Tokyo", TYO: "Asia/Tokyo", CURRENCY: PT };
  const zoneOf = (src) => ZONES[String(src).split(":")[0]] ?? NY;

  function csv(text) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    const s = String(text).replace(/^\ufeff/, "");
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) {
        if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && s[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.length > 1);
  }

  const number = (x) => {
    const s = String(x ?? "").trim();
    if (!/^-?[\d.,]+(e-?\d+)?$/i.test(s)) return null;
    const v = Number(/^\-?\d+,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, ""));
    return Number.isFinite(v) ? v : null;
  };
  const stamp = (x, tz) => {
    const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)$/.exec(String(x ?? "").trim());
    return m ? instant(m[1], m[2], tz) : null;
  };

  /** {KEY: {p, prev, t, lag, sic, sicT, zone, src}} from the exported sheet; rows without a usable price go to `bad`. */
  function readSheet(text) {
    const rows = csv(text), head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
    const at = Object.fromEntries(head.map((h, i) => [h, i]));
    if (at.clave === undefined || at.precio === undefined) throw new Error("hoja sin las columnas clave y precio");
    const quotes = {}, bad = [];
    for (const r of rows.slice(1)) {
      const k = (r[at.clave] ?? "").trim();
      if (!k) continue;
      const zone = zoneOf(r[at.fuente]), p = number(r[at.precio]), div = k === "^TNX" && p > 20 ? 10 : 1; // Google gives the yield times ten
      const prev = number(r[at.previo]), lag = number(r[at.retraso]);
      const sic = number(r[at.sic]), sicT = stamp(r[at.sic_hora], MX);
      if (!(p > 0)) { bad.push(k); if (sic > 0) quotes[k] = { p: null, sic, sicT, zone, src: "Google" }; continue; }
      quotes[k] = { p: p / div, prev: prev > 0 ? prev / div : null, t: stamp(r[at.hora], zone), lag: lag === null ? null : lag >= 1000 ? 15 : lag, sic: sic > 0 ? sic : null, sicT, zone, src: "Google" };
    }
    return { quotes, bad };
  }

  /** Quotes saved by the last analysis session, in the same shape: {KEY: [price, previous close, epoch seconds]}. */
  function readSaved(doc) {
    const out = {};
    for (const [k, v] of Object.entries(doc?.q ?? {})) {
      if (v?.[0] > 0) out[k] = { p: v[0], prev: v[1] > 0 ? v[1] : null, t: v[2] ? v[2] * 1000 : Date.parse(doc.t) || null, lag: 0, sic: null, sicT: null, zone: k.endsWith(".MX") ? MX : NY, src: "sesión" };
    }
    return out;
  }

  /** Live quotes over saved ones: the newest valid price wins (a stuck sheet must not hide a later price), and the SIC
   * price is kept from the sheet. */
  function merge(live, saved) {
    const out = { ...saved };
    for (const [k, q] of Object.entries(live ?? {})) {
      const s = saved?.[k];
      if (q.p === null) { if (s) out[k] = { ...s, sic: q.sic, sicT: q.sicT }; continue; }
      out[k] = s && q.t && s.t && s.t - q.t > 10 * 60e3 ? { ...s, sic: q.sic, sicT: q.sicT } : q;
    }
    return out;
  }

  // ---------- How many sources say the same ----------
  const SOURCES = { google: "Google Finance", yahoo: "Yahoo", nasdaq: "Nasdaq", bmv: "Bolsa Mexicana (BMV)", fed: "Reserva Federal", tesoro: "Tesoro de EE. UU.", banxico: "Banxico", bce: "Banco Central Europeo", fmp: "FMP", sic: "Precio en México (SIC)", sec: "Reporte a la SEC", eodhd: "EODHD", fiscal: "Fiscal.ai" };
  /** Largest gap between two closes that count as the same; closes.mjs uses these figures too. */
  const near = (k) => (k === FX ? 0.004 : k === "^TNX" || /^\^(VIX|VXN)/.test(k) ? 0.012 : k.startsWith("^") ? 0.002 : k.endsWith(".MX") ? 0.01 : 0.003);
  const bell = (d) => instant(d, EARLY.has(d) ? "13:00:00" : "16:00:00", NY);

  /** Who confirms the last close that a session checked (`doc` = mercado/fuentes): its sources, plus Google when its price, or
   * the previous close it measures the day from, is that same close, and FMP when it was read after it.
   * {d, c, list: [{src, p, ok, at}], n}; n = how many agree. A central bank's dollar is compared with the market at its own hour (at). */
  function evidence(k, doc, live, check) {
    const [d, c, s, h] = doc?.q?.[k]?.[0] ?? [];
    if (!(c > 0)) return null;
    const list = [], end = bell(d), put = (src, p, at) => list.push({ src, p, at: at ?? null, ok: Math.abs(p / (at ?? c) - 1) <= near(k) });
    for (const [src, p] of Object.entries(s)) put(src, p, h?.[src]);
    const q = live?.[k], f = check?.[k];
    if (q?.p > 0 && q.t && q.src === "Google") {
      const day = dateIn(q.t, q.zone ?? NY), local = ![NY, MX, "America/Chicago"].includes(q.zone);
      if (k === FX) { if (Math.abs(q.t - end) < 20 * 60e3) put("google", q.p); }
      else if (day === d) { if (local || q.t >= end - 30 * 60e3) put("google", q.p); }
      else if (day > d && q.prev > 0 && shift(d, 1) === day) put("google", q.prev);
    }
    if (f?.p > 0 && f.t >= end - 60e3 && f.t < (k === FX ? end + 20 * 60e3 : instant(shift(d, 1), "09:30:00", NY))) put("fmp", f.p);
    return { d, c, list, n: list.filter((x) => x.ok).length };
  }

  // ---------- Dividends (mercado/dividendos: {d: {KEY: [[ex-date, {source: dollars}, payment date, note], ...]}, sig: {KEY: [ex-date, dollars]}}) ----------
  /** Dollars per share of a dividend and how many sources agree. A foreign company pays in its own currency and each source converts it
   * on a different day, so 5% apart is the same. */
  function payout([ex, s, pay, note]) {
    const usd = s.nasdaq ?? s.sec ?? s.yahoo ?? Object.values(s)[0];
    return { ex, usd, pay: pay ?? null, note: note ?? null, ok: Object.values(s).filter((x) => Math.abs(x / usd - 1) <= 0.05).length, of: Object.keys(s).length };
  }
  /** {KEY: payout} of what left the price on a session: from that day on the share trades without it. */
  const cutsOn = (doc, day) => Object.fromEntries(Object.entries(doc?.d ?? {}).flatMap(([k, rows]) => rows.filter((r) => r[0] === day).map((r) => [k, payout(r)])));
  /** That day some sources lower the previous close by the dividend. This puts back the price it did close at (`doc` = mercado/fuentes),
   * so that the change in pesos is what the account really lost or gained. */
  function asTraded(quotes, doc, cuts) {
    let out = quotes;
    for (const [k, x] of Object.entries(cuts ?? {})) {
      const q = quotes?.[k], [d, c] = (doc?.q?.[k] ?? []).find((r) => r[0] < x.ex) ?? [];
      if (q?.prev > 0 && c > 0 && d === shift(x.ex, -1) && Math.abs(q.prev + x.usd - c) < Math.abs(q.prev - c)) out = { ...out, [k]: { ...q, prev: c } };
    }
    return out;
  }
  /** The portfolio at the close of a day: undoes, newest first, every change made after it (holdings_on in sync.py). */
  function heldOn(cartera, ops, d) {
    let cur = cartera;
    for (const o of ops ?? []) {
      if (o.op?.f ? o.op.f <= d : Date.parse(o.t) <= bell(d)) break;
      cur = o.antes ?? cur;
    }
    return cur;
  }
  /** The day the person last typed their cash (`efe`; before that field, the day the portfolio was first recorded). */
  const cashDay = (c) => c?.efe ?? (c?.act && c.origen !== "app" ? dateIn(Date.parse(c.act), zone) : c?.desde ?? null);
  /** Dividends of the account, before taxes and at today's dollar, latest ex-date first: {k, n, ex, pay, usd, ok, of, note, q, mxn, state, guess}.
   * A dividend belongs to whoever held the share at the close before its ex-date. guess: that day is earlier than the first record, so it
   * supposes the same shares; those count only while their payment is still to come or came after the cash was typed.
   * state: "estimado" (guessed from last year's calendar), "anunciado" (still in the price), "pendiente", "pagado" after the cash was
   * typed, so it is not in the account yet, or "incluido". */
  function dividends(doc, cartera, ops, now, fx) {
    const today = dateIn(now, NY), first = cartera?.desde ?? today, typed = cashDay(cartera) ?? first, out = [], count = (c, k) => (c?.posiciones ?? []).filter((p) => p.k === k).reduce((a, p) => a + (Number(p.q) || 0), 0);
    const names = new Map([cartera, ...(ops ?? []).map((o) => o.antes)].flatMap((c) => c?.posiciones ?? []).map((p) => [p.k, p.n ?? p.k]));
    for (const [k, n] of names) {
      const put = (x, q, state) => { if (q > 0) out.push({ k, n, ...x, q, mxn: x.usd > 0 && fx > 0 ? q * x.usd * (isUsd(k) ? fx : 1) : null, state }); };
      for (const r of doc?.d?.[k] ?? []) {
        const x = payout(r);
        const paid = x.pay ?? iso(Date.parse(x.ex) + 60 * DAY), guess = x.ex <= first;
        if (x.ex > today) put(x, count(cartera, k), "anunciado");
        else if (!guess || (x.pay && x.pay > typed)) put({ ...x, guess }, count(heldOn(cartera, ops, guess ? first : shift(x.ex, -1)), k), paid > today ? "pendiente" : paid > typed ? "pagado" : "incluido");
      }
      const g = doc?.sig?.[k];
      if (g && g[0] > today) put({ ex: g[0], usd: g[1], pay: null, note: null, ok: 0, of: 0 }, count(cartera, k), "estimado");
    }
    return out.sort((a, b) => (a.ex < b.ex ? 1 : -1));
  }
  /** Agenda entries for them: the day a share stops carrying its dividend and the day it is paid. */
  function dividendDates(list, now, days = 60) {
    const today = dateIn(now, NY), end = iso(now + days * DAY), out = [];
    for (const x of list) {
      const each = x.usd > 0 ? `${num(x.usd, 2)} dólares por título` : "monto por anunciar", mine = x.mxn > 0 ? `Unos ${money(x.mxn)} antes de impuestos.` : "";
      if ((x.state === "anunciado" || x.state === "estimado") && x.ex <= end) out.push({ f: x.ex, k: x.k, n: `${x.n} reparte dividendo: ${each}`, nota: `Le toca a quien la tenga desde el día anterior. ${mine}`.trim(), ...(x.state === "estimado" ? { conf: false } : {}) });
      if (x.pay && x.pay >= today && x.pay <= end && x.state !== "estimado") out.push({ f: x.pay, k: x.k, n: `${x.n} paga su dividendo`, nota: `${mine}${x.note ? ` ${x.note}` : ""}`.trim() });
    }
    return out;
  }

  /** Who confirms the price on screen at this moment: FMP, and the same share in Mexico (SIC) converted to dollars. */
  function liveProof(k, q, check, fx) {
    if (!(q?.p > 0) || !q.t) return [];
    const out = [], f = check?.[k];
    if (f?.p > 0 && Math.abs(f.t - q.t) < 20 * 60e3) out.push({ src: "fmp", p: f.p, t: f.t, gap: f.p / q.p - 1, ok: Math.abs(f.p / q.p - 1) <= (k === FX ? 0.005 : 0.015) });
    if (q.sic > 0 && q.sicT && fx > 0 && isUsd(k) && Math.abs(q.sicT - q.t) < 40 * 60e3) out.push({ src: "sic", p: q.sic / fx, t: q.sicT, gap: q.sic / fx / q.p - 1, ok: Math.abs(q.sic / fx / q.p - 1) <= 0.02 });
    return out;
  }

  /** A price seen in Mexico next to New York's in pesos (ref). own, every: what mexico.py measured for that share and for all of them,
   * [trades, median gap, gap that 19 of 20 stay under, share above 1.5%]; a share with few trades is measured with all of them.
   * Mexico's last trade comes late and says nothing of now: the price must be one that the person sees at that moment. */
  function offer(price, ref, own, every) {
    if (!(price > 0) || !(ref > 0)) return null;
    const gap = price / ref - 1, s = own?.[0] >= 60 ? own : every, size = Math.abs(gap);
    return { gap, each: price - ref, p95: s?.[2] ?? null, over: s?.[3] ?? null, mine: s === own, level: size > 0.1 ? "error" : size > 0.015 ? "raro" : s?.[2] && size > s[2] ? "alto" : "normal" };
  }

  /** Price problems worth telling the person. `check` = {KEY: {p, t}} from the second source; `saved` = last session's quotes;
   * `proof` = evidence(k, ...). */
  function doubt(k, q, check, saved, proof) {
    if (!q || !(q.p > 0)) return "sin precio";
    if (proof && proof.n < proof.list.length && proof.list.length > 1) {
      const out = proof.list.filter((x) => !x.ok), day = shortDate(proof.d);
      if (proof.n < 2) return `las fuentes no coinciden en el cierre del ${day} (${proof.list.map((x) => `${SOURCES[x.src] ?? x.src} ${num(x.p, 2)}`).join(", ")})`;
      if (out.some((x) => x.src === "google")) return `Google da ${num(out.find((x) => x.src === "google").p, 2)} como cierre del ${day} y otras ${proof.n} fuentes dan ${num(proof.c, 2)}`;
    }
    const c = check?.[k];
    if (c?.p > 0 && c.t && q.t && Math.abs(c.t - q.t) < 20 * 60e3) {
      const d = q.p / c.p - 1;
      if (Math.abs(d) > (k === FX ? 0.005 : 0.015)) return `la segunda fuente da otro precio (${pct(d)} de diferencia)`;
    }
    if (k === FX && (q.p < 10 || q.p > 40)) return "tipo de cambio fuera de rango";
    if (q.prev > 0 && Math.abs(q.p / q.prev - 1) > 0.3 && !(c?.p > 0)) return "cambio mayor a 30% sin confirmar";
    // A split changes the price and the previous close together: only the last session's price gives it away.
    const s = saved?.[k];
    if (s?.p > 0 && s !== q && q.prev > 0 && q.t && s.t && Math.abs(q.t - s.t) < 8 * DAY && Math.abs(q.p / s.p - 1) > 0.25 && Math.abs(q.p / q.prev - 1) < 0.15) {
      return `pasó de ${num(s.p, 2)} a ${num(q.p, 2)} desde la última sesión y el cambio del día no lo explica: puede ser un split, revisa tus títulos en GBM`;
    }
    return null;
  }

  // ---------- The account ----------
  const isUsd = (k) => !k.endsWith(".MX");

  /** Values the portfolio. fxPrev: USD/MXN at the close before `day`, so that the day's change includes the dollar.
   * trades: purchases and sales made on `day`; what was bought counts from the price paid, not from the previous close.
   * cuts: dividends that left the price on `day` (cutsOn). They are not in the total until they are paid; each row says so in `div`. */
  function value(cartera, quotes, fxPrev, day, trades = [], cuts = {}) {
    const fx = quotes[FX]?.p > 0 ? quotes[FX].p : null;
    const cash = Number(cartera?.efectivo) || 0;
    const t = { cash, inv: 0, cost: 0, dPrice: 0, dFx: 0, div: 0, sic: 0, sicN: 0, fx, fxPrev: fxPrev ?? fx, missing: [], oldest: null, newest: null }, net = {};
    for (const o of trades) {
      const n = (net[o.k] ??= { q: 0, m: 0, n: o.n }), s = o.tipo === "compra" ? 1 : -1;
      n.q += s * o.q; n.m += s * o.mxn;
    }
    t.rows = (cartera?.posiciones ?? []).map((p) => {
      const q = quotes[p.k], usd = isUsd(p.k), f = usd ? fx : 1, f0 = usd ? (fxPrev ?? fx) : 1;
      const cost = Number(p.c) || 0, qty = Number(p.q) || 0;
      t.cost += cost;
      if (!(q?.p > 0) || !f) {
        t.missing.push(p.k);
        t.inv += cost;
        t.sic += cost;
        return { ...p, q: qty, c: cost, v: cost, estimated: true, dp: 0, df: 0, d: 0, dPct: null, gain: 0, gainPct: 0, quote: q ?? null };
      }
      const traded = !q.t || dateIn(q.t, q.zone ?? NY) >= day;
      const prev = traded && q.prev > 0 ? q.prev : q.p;
      const n = net[p.k] ?? { q: 0, m: 0 }, q0 = Math.max(0, qty - n.q); // q0: units held since the previous close
      const v = qty * q.p * f, df = q0 * prev * (f - f0), dp = v - q0 * prev * f0 - n.m - df;
      const cut = traded && q0 > 0 ? cuts[p.k] : null, div = cut ? { ...cut, mxn: q0 * cut.usd * f, pct: (q.p + cut.usd) / prev - 1 } : null;
      t.inv += v; t.dPrice += dp; t.dFx += df; t.div += div?.mxn ?? 0;
      if (q.sic > 0) { t.sic += qty * q.sic; t.sicN++; } else t.sic += v;
      if (q.t) { t.oldest = Math.min(t.oldest ?? q.t, q.t); t.newest = Math.max(t.newest ?? q.t, q.t); }
      return { ...p, q: qty, c: cost, v, dp, df, d: dp + df, dPct: q.p / prev - 1, gain: v - cost, gainPct: cost ? v / cost - 1 : null, quote: q, traded, div };
    });
    // Positions sold out during the day still moved the account.
    t.closed = Object.entries(net).filter(([k, n]) => n.q < 0 && !t.rows.some((r) => r.k === k) && quotes[k]?.p > 0).map(([k, n]) => {
      const q = quotes[k], prev = q.prev > 0 ? q.prev : q.p, f = isUsd(k) ? fx ?? 0 : 1, f0 = isUsd(k) ? fxPrev ?? fx ?? 0 : 1, df = -n.q * prev * (f - f0), d = n.q * prev * f0 - n.m;
      t.dPrice += d - df; t.dFx += df;
      return { k, n: n.n ?? k, q: 0, v: 0, d, dp: d - df, df, dPct: q.p / prev - 1, sold: true };
    });
    t.total = t.inv + cash;
    t.d = t.dPrice + t.dFx;
    t.dPct = t.total - t.d > 0 ? t.d / (t.total - t.d) : 0;
    t.gain = t.inv - t.cost;
    for (const r of t.rows) r.w = t.total ? r.v / t.total : 0;
    return t;
  }

  /** The result of the session itself. The dollar keeps trading after the close, so once a session has saved that close the day is
   * told with the dollar of the close, and what the dollar does later is told apart. null while the close is not saved. */
  function atClose(cartera, quotes, fxPrev, mk, trades, cuts, dias) {
    const fx = mk.open ? null : (dias ?? []).find((d) => d.d === mk.day)?.fx;
    return fx > 0 && quotes[FX]?.p > 0 ? value(cartera, { ...quotes, [FX]: { ...quotes[FX], p: fx } }, fxPrev, mk.day, trades, cuts) : null;
  }

  /** Gap between the previous close saved by the last session and the same moment rebuilt from today's prices. A large one
   * means a split, a trade that was not registered or a wrong price. null when it cannot be told: since that close there
   * was a deposit, a correction or a trade of an earlier day. */
  function mismatch(val, prior, ops = []) {
    if (!prior || !val?.total || val.missing.length) return null;
    const since = instant(prior.d, EARLY.has(prior.d) ? "13:00:00" : "16:00:00", NY);
    if (ops.some((o) => Date.parse(o.t) > since && !(o.op?.f > prior.d))) return null;
    return val.total - val.d - prior.total;
  }

  // ---------- The account beside the market ----------
  /** What 1 peso becomes in 28-day Cetes renewed at each auction. rates: [[settlement date, % a year], ...], oldest first. */
  function cetes(rates, from, to) {
    const end = Date.parse(to), rate = (d) => (rates.filter((r) => r[0] <= d).at(-1) ?? rates[0])[1];
    let t = Date.parse(from), g = 1;
    for (let n; t < end; t += n * DAY) { n = Math.min(28, Math.round((end - t) / DAY)); g *= 1 + (rate(iso(t)) / 100) * (n / 360); }
    return g;
  }
  /** What the account earned until its last saved close and its total does not show: the interest of its cash since the person typed it,
   * at the rate of Cetes, and the dividends that left the price since the first close. `divs` = dividends(...). */
  function unseen(dias, rates, cartera, divs) {
    const a = dias[0].d, b = dias.at(-1), typed = cashDay(cartera) ?? a;
    return {
      interest: rates?.length ? b.ef * (cetes(rates, typed > a ? typed : a, b.d) - 1) : 0,
      dividends: divs.filter((x) => (x.state === "pendiente" || x.state === "pagado") && !x.guess && x.ex <= b.d).reduce((s, x) => s + (x.mxn ?? 0), 0),
    };
  }
  /** Pesos won or lost by the account (me) between its first and last saved closes, and by the same money in the S&P 500 (spy), in Cetes and
   * in both, split as the account was between shares and cash on the first day (mix). Whatever came in or out (`ap` of a close) does so
   * on the same day in the four. A close carries `sp`, the S&P 500 fund's price in dollars; cuts: its dividends [[ex-date, dollars], ...],
   * reinvested. No fees or taxes in any of them. null while there are not two closes with prices. */
  function versus(dias, rates, cuts = [], own = 0) {
    const a = dias?.[0], b = dias?.at(-1);
    if (!(a?.total > 0) || a.d === b.d || !rates?.length) return null;
    const puts = [[a, a.total], ...dias.slice(1).filter((d) => d.ap).map((d) => [d, d.ap])];
    if (![b, ...puts.map((p) => p[0])].every((d) => d.sp > 0 && d.fx > 0)) return null;
    const price = (ex) => dias.find((d) => d.d >= ex && d.sp > 0).sp, w = a.inv / a.total, put = puts.reduce((s, p) => s + p[1], 0);
    const grown = (f) => puts.reduce((s, [d, m]) => s + m * f(d), 0) - put;
    const spy = grown((d) => cuts.filter(([ex]) => ex > d.d && ex <= b.d).reduce((g, [ex, usd]) => g * (1 + usd / price(ex)), (b.sp * b.fx) / (d.sp * d.fx)));
    const safe = grown((d) => cetes(rates, d.d, b.d));
    return { from: a.d, to: b.d, n: sessionsBetween(a.d, b.d), put, w, me: b.total + own - put, spy, cetes: safe, mix: w * spy + (1 - w) * safe };
  }
  /** versus() from the app's documents, with what unseen() found. `divs` = dividends(...). */
  function beside({ cierres, fuentes, dividendos, cartera }, divs) {
    const dias = cierres?.dias ?? [], own = dias.length ? unseen(dias, fuentes?.cetes, cartera, divs) : null;
    const v = own && versus(dias, fuentes?.cetes, (dividendos?.d?.SPY ?? []).map((r) => [r[0], payout(r).usd]), own.interest + own.dividends);
    return v && { ...v, ...own };
  }

  /** Share of the account by sector, cash included, largest first. */
  function groups(val) {
    const g = {};
    for (const r of val.rows) g[r.g || "Otros"] = (g[r.g || "Otros"] ?? 0) + r.v;
    if (val.cash) g.Efectivo = val.cash;
    return Object.entries(g).map(([n, v]) => ({ n, v, w: val.total ? v / val.total : 0 })).sort((a, b) => b.v - a.v);
  }

  /** Applies a purchase or a sale to a portfolio document and returns the new one (average cost, commission included in cash). */
  function trade(cartera, op) {
    const c = JSON.parse(JSON.stringify(cartera)), q = Number(op.q), mxn = Number(op.mxn);
    if (!(q > 0) || !(mxn > 0)) throw new Error("La cantidad y el importe deben ser mayores que cero.");
    let p = c.posiciones.find((x) => x.k === op.k);
    if (op.tipo === "compra") {
      if (mxn > c.efectivo + 0.005) throw new Error("El importe es mayor que tu efectivo registrado. Si depositaste, actualiza primero tu efectivo.");
      if (!p) c.posiciones.push(p = { k: op.k, n: op.n ?? op.k, q: 0, c: 0, g: op.g ?? "Otros" });
      p.q = round(p.q + q, 6); p.c = round(p.c + mxn, 2); c.efectivo = round(c.efectivo - mxn, 2);
    } else {
      if (!p || q > p.q + 1e-9) throw new Error("No tienes tantos títulos de esa emisora.");
      p.c = round(p.c * (1 - q / p.q), 2); p.q = round(p.q - q, 6); c.efectivo = round(c.efectivo + mxn, 2);
      if (p.q <= 1e-9) c.posiciones = c.posiciones.filter((x) => x !== p);
    }
    return c;
  }
  /** A typed amount: "5,800.50", "$5800.5" or, from a keyboard with a decimal comma, "5800,50" and "5.800,50".
   * null when it is not a number or could be read in two ways. */
  function typed(text) {
    let s = String(text ?? "").replace(/[$\s]|mxn|usd/gi, "");
    if (/^(\d+,(\d{1,2}|\d{4,})|0,\d+|\d{1,3}(\.\d{3})+,\d+)$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replace(/,/g, "");
    return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
  }
  const round = (x, d) => Math.round((x + Number.EPSILON) * 10 ** d) / 10 ** d;
  /** The deposit, or the withdrawal (negative), that best explains a change of cash. `own`: the interest and dividends that may be in it, an
   * estimate. People move round figures, so it is the roundest one that leaves between nothing and all of `own`; 0 when `own` is enough. */
  function deposit(change, own, slack) {
    if (change > -slack && change < own + slack) return 0;
    const lo = change - own - 20, hi = change + 20;
    for (const step of [10000, 5000, 1000, 500, 100, 50]) { const x = Math.ceil(lo / step) * step; if (x && x <= hi) return x; }
    return Math.round(change - own);
  }

  // ---------- Simulator: joint filtered history of every asset, in pesos ----------
  function quantile(sorted, p) {
    const k = p * (sorted.length - 1), lo = Math.floor(k);
    return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (k - lo);
  }
  const mean = (xs) => { let s = 0; for (const x of xs) s += x; return s / xs.length; };

  class Sim {
    /** z: the published z20.json or z125.json. risk: the mercado/riesgo document. H: 20 or 125 sessions. */
    constructor(z, risk, H) {
      const bin = atob(z.b64), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const all = new Int16Array(u8.buffer);
      this.n = z.n; this.H = H; this.indep = z.indep; this.scale = z.escala; this.risk = risk;
      this.z = Object.fromEntries(z.simbolos.map((s, i) => [s, all.subarray(i * z.n, (i + 1) * z.n)]));
      this.sig = risk.h[H].sig; this.due = risk.h[H].vence; this.memo = {};
    }
    has(k) { return Boolean(this.z[k] && this.sig[k]); }
    /** Expected return for the horizon: every stock gets Cetes + the same premium. */
    drift(k) {
      const yr = this.H / 252, c = this.risk.cetes / 100, e = this.risk.prima / 100;
      return { acc: c + e, no: c, idx: 0.041 + e, usd: c - 0.041 }[this.risk.tipo[k] ?? "acc"] * yr;
    }
    cash() { const c = this.risk.cetes / 100; return this.H <= 25 ? (c * 31) / 360 : (c * ((this.H * 365) / 252)) / 360; }
    /** Return of one asset in every historical window, at today's volatility. flat = true removes the expected gain. */
    returns(k, flat = false) {
      const key = flat ? `${k}|0` : k;
      if (this.memo[key]) return this.memo[key];
      const src = this.has(k) ? k : "SPY", z = this.z[src], s = this.sig[src] / this.scale, r = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) r[i] = Math.exp(z[i] * s) - 1;
      const g = (1 + (flat ? 0 : this.drift(src))) / (1 + mean(r));
      for (let i = 0; i < this.n; i++) r[i] = (1 + r[i]) * g - 1;
      return (this.memo[key] = r);
    }
    /** Profit or loss in pesos of {KEY: amount} plus cash, in every window. */
    run(amounts, cash = 0, cost = 0, flat = false) {
      const out = new Float64Array(this.n).fill(cash * this.cash() - cost);
      for (const [k, v] of Object.entries(amounts)) {
        if (!v) continue;
        const r = this.returns(k, flat);
        for (let i = 0; i < this.n; i++) out[i] += v * r[i];
      }
      return out;
    }
    stats(x) {
      const s = Float64Array.from(x).sort(), n = s.length, k = Math.max(1, Math.floor(0.05 * n));
      let neg = 0;
      while (neg < n && s[neg] < 0) neg++;
      return { loss: neg / n, median: quantile(s, 0.5), p5: quantile(s, 0.05), p95: quantile(s, 0.95), worst: mean(s.subarray(0, k)), best: mean(s.subarray(n - k)), p25: quantile(s, 0.25), p75: quantile(s, 0.75) };
    }
    /** How often a beats b. */
    beats(a, b) { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] > b[i]) c++; return c / a.length; }
    /** Average contribution of each amount to the worst and best 5% of the account. */
    tails(amounts, cash = 0) {
      const x = this.run(amounts, cash), order = Array.from(x.keys()).sort((a, b) => x[a] - x[b]), k = Math.max(1, Math.floor(0.05 * this.n));
      const bad = order.slice(0, k), good = order.slice(-k), out = {};
      for (const [s, v] of Object.entries(amounts)) { const r = this.returns(s); out[s] = { worst: mean(bad.map((i) => v * r[i])), best: mean(good.map((i) => v * r[i])) }; }
      return out;
    }
    /** What 100 pesos in each asset risk on their own, whatever they weigh in the account; the worst first. */
    alone(keys) {
      return [...new Set(keys)].filter((k) => this.has(k)).map((k) => ({ k, ...this.stats(this.run({ [k]: 100 })) })).sort((a, b) => a.worst - b.worst);
    }
    /** How far apart these positions and the same money in the S&P 500 end after n sessions by chance alone, no one better than the
     * other: [1 in 20 below, 1 in 20 above], in pesos. */
    apart(amounts, n) {
      const all = Object.values(amounts).reduce((a, b) => a + b, 0), x = this.run({ ...amounts, SPY: (amounts.SPY ?? 0) - all }, 0, 0, true).sort(), k = Math.sqrt(n / this.H);
      return [quantile(x, 0.05) * k, quantile(x, 0.95) * k];
    }
    /** Average result of the account when an index ends in each band. bands: [[lo, hi], ...] with null for open ends. */
    scenarios(amounts, cash, k, bands) {
      const x = this.run(amounts, cash), r = this.returns(k);
      return bands.map(([lo, hi]) => {
        let s = 0, c = 0;
        for (let i = 0; i < this.n; i++) if ((lo === null || r[i] > lo) && (hi === null || r[i] <= hi)) { s += x[i]; c++; }
        return { p: c / this.n, mean: c ? s / c : 0 };
      });
    }
  }

  /** Applies moves [{de, a, m}] (KEY or "EF" for cash, pesos) with GBM's fee; returns the new amounts, cost and tax estimate. */
  function applyMoves(val, moves, fee = FEE) {
    const amounts = {}, basis = {};
    for (const r of val.rows) { amounts[r.k] = (amounts[r.k] ?? 0) + r.v; basis[r.k] = (basis[r.k] ?? 0) + r.c; }
    let cash = val.cash, cost = 0, gain = 0;
    const applied = [];
    for (const mv of moves) {
      const have = mv.de === "EF" ? cash : amounts[mv.de] ?? 0, m = Math.min(Math.max(0, Number(mv.m) || 0), have);
      if (!(m > 0) || mv.de === mv.a) continue;
      let net = m;
      if (mv.de === "EF") cash -= m;
      else {
        const part = m / have, b = (basis[mv.de] ?? 0) * part;
        gain += m - b; basis[mv.de] -= b; amounts[mv.de] = have - m;
        if (amounts[mv.de] < 0.005) delete amounts[mv.de];
        cost += m * fee; net -= m * fee;
      }
      if (mv.a === "EF") cash += net;
      else { const f = net * fee; cost += f; amounts[mv.a] = (amounts[mv.a] ?? 0) + net - f; basis[mv.a] = (basis[mv.a] ?? 0) + net - f; }
      applied.push({ ...mv, m });
    }
    return { amounts, cash, cost, gain, tax: Math.max(0, gain) * 0.1, applied };
  }

  /** Before and after of a set of moves. The fee counts once as a loss and also leaves less money working. */
  function compareMoves(sim, val, moves) {
    const now = Object.fromEntries(val.rows.map((r) => [r.k, 0]));
    for (const r of val.rows) now[r.k] += r.v;
    const a = sim.run(now, val.cash), plan = applyMoves(val, moves);
    const b = sim.run(plan.amounts, plan.cash, plan.cost);
    return { before: sim.stats(a), after: sim.stats(b), beats: sim.beats(b, a), plan, unknown: Object.keys(plan.amounts).filter((k) => !sim.has(k)) };
  }

  // ---------- Forecasts ----------
  /** Where a pending forecast stands with today's price. hit: whether the event would count as happened right now. */
  function standing(f, quotes) {
    const q = quotes[f.k];
    if (!(q?.p > 0) || !(f.b > 0)) return null;
    const ret = q.p / f.b - 1;
    const hit = f.op ? { le: ret <= f.th, lt: ret < f.th, ge: ret >= f.th, gt: ret > f.th }[f.op] : ret >= f.lo && ret <= f.hi;
    return { ret, hit };
  }

  /** Whole numbers that add up to `total`, in proportion to ps (largest remainder). */
  function share(ps, total) {
    const t = ps.reduce((a, b) => a + Math.max(0, b), 0);
    if (!t) return ps.map((_, i) => (i ? 0 : total));
    const raw = ps.map((p) => (Math.max(0, p) / t) * total), out = raw.map(Math.floor), order = raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0]);
    for (let k = 0, left = total - out.reduce((a, b) => a + b, 0); k < left; k++) out[order[k % order.length][1]]++;
    return out;
  }
  /** An index's odds as whole percentages in six bands: -10% or worse, -10 to -5, -5 to 0, 0 to 5, 5 to 10, +10% or better.
   * The three falls add up to the rounded chance of ending lower, so every screen shows the same figure. */
  function bands(p) {
    const down = Math.round(p["0"].p * 100);
    return [...share([p["-10"].p, p["-5"].p - p["-10"].p, p["0"].p - p["-5"].p], down), ...share([1 - p["0"].p - p["5"].p, p["5"].p - p["10"].p, p["10"].p], 100 - down)];
  }

  // ---------- What deserves attention ----------
  const LIMITS = { cuenta: 2, posicion: 5, sox: 4, usd: 1.5, vix: 25, niveles: [] };

  /** val: the session's result (atClose, or value while the close is not saved). late: the account now, when it is not the same. */
  function attention({ val, late, quotes, limits, agenda, now, mk, check, live, saved, gap, proof }) {
    const u = { ...LIMITS, ...(limits ?? {}) }, out = [], day = mk.isToday ? "hoy" : `el ${weekday(mk.day)}`;
    const move = (k) => { const q = quotes[k]; return q?.p > 0 && q.prev > 0 && (!q.t || dateIn(q.t, q.zone ?? NY) >= mk.day) ? q.p / q.prev - 1 : null; };
    const add = (lvl, txt, k) => out.push({ lvl, txt, k });
    if (val && Math.abs(val.dPct) * 100 >= u.cuenta) add("urgente", `Tu cuenta se movió ${pct(val.dPct)} ${day}: ${money(val.d, true)}.`);
    for (const r of val?.rows ?? []) {
      const ch = r.div ? r.div.pct : r.dPct; // a dividend that leaves the price is not a fall
      if (ch !== null && Math.abs(ch) * 100 >= u.posicion) add("urgente", `${r.n} se movió ${pct(ch)} ${day}${r.div ? ", contando su dividendo" : ""}: ${money(r.d + (r.div?.mxn ?? 0), true)} en tu cuenta.`, r.k);
    }
    const sox = move("^SOX");
    if (sox !== null && Math.abs(sox) * 100 >= u.sox) add("urgente", `El índice de chips se movió ${pct(sox)} ${day}.`, "^SOX");
    for (const [fx, from, when] of [[val?.fx, val?.fxPrev, day], [late?.fx, val?.fx, "después del cierre"]]) {
      if (fx && from && Math.abs(fx / from - 1) * 100 >= u.usd) add("urgente", `El dólar se movió ${pct(fx / from - 1)} ${when}, a ${num(fx, 2)}.`, FX);
    }
    const vix = quotes["^VIX"]?.p, vix3 = quotes["^VIX3M"]?.p;
    if (vix >= u.vix) add("urgente", `El VIX, que mide el miedo, está en ${num(vix, 1)}; tu límite es ${u.vix}.`, "^VIX");
    if (vix > 0 && vix3 > 0 && vix / vix3 >= 1) add("urgente", `El VIX de hoy supera al de 3 meses (${num(vix / vix3, 2)}): el mercado paga más por protegerse ya.`, "^VIX");
    for (const l of u.niveles ?? []) {
      const p = quotes[l.k]?.p;
      if (p > 0 && (l.dir === "arriba" ? p >= l.v : p <= l.v)) add("urgente", `${l.n ?? l.k} cruzó ${l.dir === "arriba" ? "hacia arriba" : "hacia abajo"} el nivel ${num(l.v, 0, true)}: está en ${num(p, l.v < 100 ? 2 : 0, true)}.`, l.k);
    }
    const kept = [];
    for (const k of new Set([...(val?.rows ?? []).map((r) => r.k), FX])) {
      const q = quotes[k], e = evidence(k, proof, quotes, check), d = doubt(k, q, check, saved, e);
      if (d) add("dato", `${nameOf(val, k)}: ${d}. Se usa ${q?.p > 0 ? `el precio de ${q.src === "sesión" ? "la última sesión" : q.src}` : "tu costo como estimación"}.`, k);
      else if (live && q.src === "sesión" && !(e?.n > 1 && q.t && dateIn(q.t, q.zone ?? NY) === e.d)) kept.push(nameOf(val, k)); // a close that two sources confirm needs no notice
    }
    if (kept.length) add("dato", `${kept.length > 3 ? `${kept.length} precios` : kept.join(", ")}: la hoja en vivo no trae uno más nuevo y uso el que guardó la última sesión.`);
    if (gap && Math.abs(gap) > 0.01 * val.total) add("dato", `Tu cuenta no cuadra con el cierre anterior: ${gap > 0 ? "sobran" : "faltan"} ${money(Math.abs(gap))} (${pct(Math.abs(gap) / val.total, 1, false)}). Puede ser un split, un movimiento sin registrar o un precio equivocado. Compárala con GBM en Cartera.`);
    for (const e of upcoming(agenda, now, 48)) add("fecha", `${when(e, now)}: ${stop(e.n)}${e.nota ? ` ${e.nota}` : ""}`, e.k);
    const rank = { urgente: 0, dato: 1, fecha: 2 };
    return out.sort((a, b) => rank[a.lvl] - rank[b.lvl]);
  }
  /** Ends a sentence once, even after "EE. UU." */
  const stop = (s) => (/[.!?…]$/.test(s) ? s : `${s}.`);
  const nameOf = (val, k) => k === FX ? "Dólar" : val?.rows.find((r) => r.k === k)?.n ?? k;

  /** Agenda items not over yet, within `hours` (null = all), soonest first. An item has t (instant) or f (date only). */
  function upcoming(agenda, now, hours = null) {
    const end = (e) => (e.t ? Date.parse(e.t) + 2 * 36e5 : instant(e.f, "23:59:59", NY)), start = (e) => (e.t ? Date.parse(e.t) : instant(e.f, "00:00:00", NY));
    return (agenda?.items ?? []).filter((e) => (e.t || e.f) && end(e) >= now && (hours === null || start(e) <= now + hours * 36e5)).sort((a, b) => start(a) - start(b));
  }

  // ---------- Words and numbers (Spanish, Mexican format) ----------
  const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"], MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  let zone = PT;
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || PT; } catch { /* keep Pacific */ }
  const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  function num(x, dec = 0, thousands = true) {
    if (x === null || x === undefined || !Number.isFinite(x)) return "–";
    const [i, d] = Math.abs(x).toFixed(dec).split("."), zero = Number(Math.abs(x).toFixed(dec)) === 0;
    return (x < 0 && !zero ? "−" : "") + (thousands ? group(i) : i) + (d ? `.${d}` : "");
  }
  function money(x, sign = false, dec = 0) {
    if (x === null || x === undefined || !Number.isFinite(x)) return "–";
    const zero = Number(Math.abs(x).toFixed(dec)) === 0;
    return `${x < 0 && !zero ? "−\u2060" : sign && !zero ? "+" : ""}$${num(Math.abs(x), dec)}`;
  }
  function pct(x, dec = 1, sign = true) {
    if (x === null || x === undefined || !Number.isFinite(x)) return "–";
    const v = x * 100, zero = Number(Math.abs(v).toFixed(dec)) === 0;
    return `${v < 0 && !zero ? "−\u2060" : sign && !zero ? "+" : ""}${num(Math.abs(v), dec)}%`;
  }
  /** A probability as a whole percentage; never claims 0% or 100%. */
  const prob = (x) => (x === null || x === undefined ? "–" : x > 0 && x < 0.01 ? "menos de 1%" : x < 1 && x > 0.99 ? "más de 99%" : `${Math.round(x * 100)}%`);
  /** "4 de cada 10", for people who read odds better as counts. */
  const outOf = (x) => { const n = Math.round(x * 10); return n < 1 ? `${Math.max(1, Math.round(x * 100))} de cada 100` : n > 9 ? `${Math.min(99, Math.round(x * 100))} de cada 100` : `${n} de cada 10`; };
  const weekday = (d) => DAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
  const shortDate = (d, year = false) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}${year ? ` ${d.slice(0, 4)}` : ""}`;
  function clock(t, seconds = false, tz = zone) {
    if (!t) return "–";
    const p = parts(t, tz), h = p.hour % 12 || 12;
    return `${h}:${pad(p.minute)}${seconds ? `:${pad(p.second)}` : ""}\u00a0${p.hour % 24 < 12 ? "AM" : "PM"}`;
  }
  /** "hoy 5:30 AM", "mañana 5:30 AM", "jueves 24 dic 10:00 AM" */
  function when(e, now, tz = zone) {
    const d = e.t ? dateIn(Date.parse(e.t), tz) : e.f, today = dateIn(now, tz), tomorrow = dateIn(now + DAY, tz);
    const label = d === today ? "hoy" : d === tomorrow ? "mañana" : d === dateIn(now - DAY, tz) ? "ayer" : `${weekday(d)} ${shortDate(d)}`;
    return cap(label + (e.t ? ` ${clock(Date.parse(e.t), false, tz)}` : e.cuando ? ` ${e.cuando}` : ""));
  }
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function ago(t, now) {
    if (!t) return "sin hora";
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 90) return s < 5 ? "ahora" : `hace ${s} s`;
    const m = Math.round(s / 60);
    if (m < 90) return `hace ${m} min`;
    const h = Math.round(m / 60);
    return h < 36 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
  }

  return { DAY, FX, FEE, NY, MX, PT, LIMITS, SOURCES, near, evidence, payout, cutsOn, asTraded, heldOn, cashDay, dividends, dividendDates, liveProof, offer, parts, dateIn, instant, isSession, shift, sessionsBetween, market, csv, readSheet, readSaved, merge, doubt, isUsd, value, atClose, mismatch, cetes, unseen, versus, beside, groups, trade, typed, round, deposit, quantile, mean, Sim, applyMoves, compareMoves,
    standing, share, bands, attention, upcoming, stop, num, money, pct, prob, outOf, weekday, shortDate, clock, when, cap, ago, get zone() { return zone; }, set zone(z) { zone = z; } };
})();
