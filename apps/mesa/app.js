/* Mesa: the page. Reads the owner's private documents and the live price sheet, and draws the five tabs.
 * Calculations live in engine.js. Every value from data, connectors or Claude goes through h`` and is escaped. */
{
"use strict";
const M = globalThis.Mesa, $ = (id) => document.getElementById(id);
const DRIVE = "Google Drive", FMP = "FMP", SESSION = "Claude Code Remote";
const END = "Esto es información, no una recomendación; la decisión es tuya.";

// ---------- Safe HTML ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
class Html { constructor(s) { this.s = s; } }
const put = (v) => (v === null || v === undefined || v === false ? "" : Array.isArray(v) ? v.map(put).join("") : v instanceof Html ? v.s : esc(v));
const h = (t, ...v) => new Html(t.reduce((a, s, i) => a + s + (i < v.length ? put(v[i]) : ""), ""));
const drawn = new WeakMap();
function draw(id, node) {
  const el = typeof id === "string" ? $(id) : id, s = put(node);
  if (el && drawn.get(el) !== s) { el.innerHTML = s; drawn.set(el, s); }
}
const say = (id, text) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };
/** The small part of Markdown that answers use. Works on escaped text, so nothing in it can become markup. */
function md(src) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const out = [], lines = String(src ?? "").replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length;) {
    const l = lines[i].trim();
    if (!l || /^-{3,}$/.test(l)) { i++; continue; }
    if (/^#{1,6}\s/.test(l)) { out.push(`<h4>${inline(l.replace(/^#+\s*/, ""))}</h4>`); i++; continue; }
    if (l.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
      const body = rows.filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));
      out.push(`<div class="scroll"><table${body[0].length > 4 ? ' class="wide"' : ""}><thead><tr>${body[0].map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^([-*•]|\d+[.)])\s/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s/.test(lines[i])) items.push(inline(lines[i++].trim().replace(/^([-*•]|\d+[.)])\s+/, "")));
      out.push(`<ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>`);
      continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|\||([-*•]|\d+[.)])\s)/.test(lines[i])) p.push(inline(lines[i++].trim()));
    if (!p.length) p.push(inline(lines[i++].trim()));
    out.push(`<p>${p.join("<br>")}</p>`);
  }
  return new Html(out.join(""));
}

// ---------- State ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`mesa.${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`mesa.${k}`, JSON.stringify(v)); } catch { /* a convenience only */ } },
};
const TABS = ["hoy", "pronostico", "mesa", "simular", "cartera"];
const S = { tab: "hoy", H: "20", simH: "20", hide: store.get("ocultar", false), docs: {}, sure: {}, asks: [], uni: {}, live: null, saved: {}, check: {}, z: {}, sim: {}, err: {}, moves: [], divs: [], agenda: { items: [] }, quick: null, show: { movio: false, aviso: false, n: 12, lista: "pend", filtro: "todos" } };
const cash$ = (x, sign, dec) => (S.hide ? "$•••" : M.money(x, sign, dec));
const tone = (x) => (x > 0 ? "gain" : x < 0 ? "loss" : "");
const nameOf = (k) => S.docs.cartera?.posiciones.find((p) => p.k === k)?.n ?? S.uni[k]?.n ?? k;
/** "de hoy 1:00 PM", "del jueves 31 dic 1:00 PM". */
const from = (t) => (/^(hoy|ayer|mañana)/.test(low(t)) ? "de " : "del ") + low(t);
const low = (t) => { const s = M.when({ t: typeof t === "number" ? new Date(t).toISOString() : t }, S.now); return s.charAt(0).toLowerCase() + s.slice(1); };
/** Symbols an agenda item is about (one, several or none). */
const about = (e) => [].concat(e.k ?? []);
const short = (k) => k.replace(/\.MX$/, "").replace("NAFTRACISHRS", "NAFTRAC").replace(/^\^/, "");
/** An expandable that stays open when its section is redrawn. */
const fold = (key, title, body, opts = {}) => h`<details data-det="${key}" ${S.show[key] ?? opts.open ? "open" : ""} style="${opts.line ? "border-top:1px solid var(--line)" : ""}"><summary>${title}</summary>${body}</details>`;
const icon = {
  urgente: h`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.800 20h18.400z"/><path d="M12 10v4.500M12 17.200v.1"/></svg>`,
  dato: h`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.600v.1"/></svg>`,
  fecha: h`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v14H4zM4 10.500h16M8 3.500V7M16 3.500V7"/></svg>`,
};

// ---------- What each failure means and what fixes it ----------
function why(server, code) {
  const s = server === SESSION ? "La conexión con la sesión de Claude" : server;
  switch (code) {
    case "needs_reauth": return `${s} pide iniciar sesión otra vez: claude.ai, Ajustes, Conectores.`;
    case "server_not_connected": case "server_not_found": return server === SESSION ? "Tu cuenta no ofrece la conexión con la sesión a esta aplicación. Tus pedidos se contestan en la próxima revisión." : `No encuentro ${s} en tus conectores: claude.ai, Ajustes, Conectores.`;
    case "selection_required": return `Tienes más de un conector ${s}. Elige uno cuando claude.ai lo pregunte.`;
    case "not_in_manifest": case "approval_required": case "consent_required": return `Falta tu permiso para usar ${s} en esta aplicación.`;
    case "blocked_by_policy": case "self_only": return `${s} no está disponible para esta aplicación.`;
    case "server_unavailable": case "upstream_error": case "rate_limited": case "cancelled": return `${s} no respondió. Se intenta otra vez en un momento.`;
    case "response_too_large": return `${s} mandó una respuesta demasiado grande.`;
    case "formato": return "La hoja de precios llegó en un formato que no reconozco.";
    case "vacia": return "La hoja de precios llegó sin precios. Google los está recalculando.";
    case "sin_mcp": case "not_granted": case "capability_disabled": case "capability_removed": case "held_export": return "Esta vista no puede leer precios en vivo. Abre la aplicación en claude.ai con tu sesión iniciada.";
    default: return `${s} dio un error.`;
  }
}
const RETRY = new Set(["server_unavailable", "upstream_error", "rate_limited", "cancelled", "formato", "vacia", "response_too_large"]);
function whySample(e) {
  if (e?.code === "rate_limited") return e.reason === "usage_limit" ? "Llegaste al límite de uso de tu plan de Claude. Vuelve a intentar más tarde." : "Hay demasiadas preguntas a la vez. Espera un minuto.";
  if (e?.code === "session_expired") return "Tu sesión de Claude terminó. Vuelve a iniciar sesión.";
  if (["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed", "sin_sample"].includes(e?.code)) return "Esta vista no tiene permiso para preguntarle a Claude. Usa Análisis completo o escribe en el chat.";
  if (e?.code === "refused" || e?.code === "empty_completion") return "Claude no dio respuesta a esa pregunta. Cámbiala un poco.";
  return "Se cortó la conexión con Claude. Toca otra vez para reintentar.";
}

// ---------- Live prices ----------
const feed = { busy: false, timer: 0, fails: 0, last: 0, checked: 0 };
const QUOTA = 20 * 60e3; // one round of second-source calls every twenty minutes, across visits

/** Reads a tool with a limit, so that a lost answer does not leave the refresh button turning. */
function readTool(server, tool, input) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 60e3);
  return S.mcp.callTool(server, tool, input, { cache: false, signal: c.signal }).finally(() => clearTimeout(t));
}

const link = (u, t) => (/^https:\/\//.test(u ?? "") ? h`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>` : t);

/** Finds the exported sheet in whatever shape the connector returns it: text, base64, an attached resource or a table. */
function sheetText(result) {
  const found = [];
  const table = (x) => x.split("\n").filter((l) => l.trim().startsWith("|") && !/^[\s|:-]+$/.test(l))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim().replace(/\\/g, "")).join(",")).join("\n");
  const look = (x, depth = 0) => {
    if (depth > 6 || found.length) return;
    if (typeof x === "string") {
      if (/(^|\n)\ufeff?"?clave"?,/.test(x)) found.push(x);
      else if (/\|\s*clave\s*\|/.test(x)) found.push(table(x));
      else if (/^[A-Za-z0-9+/=\s]{200,}$/.test(x)) { try { look(new TextDecoder().decode(Uint8Array.from(atob(x.replace(/\s+/g, "")), (c) => c.charCodeAt(0))), depth + 1); } catch { /* not base64 */ } }
      else if (/^\s*[{[]/.test(x)) { try { look(JSON.parse(x), depth + 1); } catch { /* not JSON */ } }
    } else if (Array.isArray(x)) x.forEach((y) => look(y, depth + 1));
    else if (x && typeof x === "object") for (const k of ["resource", "blob", "content", "fileContent", "text", "payload", "structuredContent", "data"]) if (x[k] !== undefined) look(x[k], depth + 1);
  };
  look(result);
  return found[0] ?? null;
}

async function pull() {
  const id = S.docs.config?.hoja;
  if (feed.busy || !id) return;
  if (!S.mcp) { S.err.hoja = S.mcp === null ? "sin_mcp" : S.err.hoja; return update(); }
  feed.busy = true;
  $("act").classList.add("busy");
  try {
    let text = sheetText(await readTool(DRIVE, "download_file_content", { fileId: id, exportMimeType: "text/csv" }));
    if (!text) text = sheetText(await readTool(DRIVE, "read_file_content", { fileId: id }));
    if (!text) throw { code: "formato" };
    const got = M.readSheet(text);
    if (!Object.values(got.quotes).some((q) => q.p > 0)) throw { code: "vacia" };
    S.live = { ...got, at: Date.now() };
    S.err.hoja = null;
    feed.fails = 0;
  } catch (e) {
    S.err.hoja = e?.code ?? "formato";
    feed.fails++;
  }
  feed.busy = false;
  feed.last = Date.now();
  $("act").classList.remove("busy");
  update();
  plan();
  if (!S.err.hoja) verify();
}

/** Next automatic refresh: every minute while the market is open, slower otherwise, never while the page is hidden. */
function plan() {
  clearTimeout(feed.timer);
  if (document.hidden || (S.err.hoja && !RETRY.has(S.err.hoja))) return;
  const mk = M.market(Date.now()), base = mk.open ? 60e3 : Date.now() - mk.closes < 90 * 60e3 && Date.now() > mk.closes ? 300e3 : 1200e3;
  const untilOpen = mk.open ? Infinity : mk.nextOpen - Date.now() + 5e3;
  feed.timer = setTimeout(pull, Math.min(base * 2 ** Math.min(feed.fails, 3), Math.max(untilOpen, 5e3), 1800e3));
}

/** The first object with a price inside an answer, however it is wrapped. */
const priced = (x, depth = 0) => (!x || typeof x !== "object" || depth > 5 ? null : x.price > 0 ? x : Object.values(x).reduce((f, y) => f ?? priced(y, depth + 1), null));

/** Second live source: FMP's free plan covers a few large companies, the S&P 500, the VIX and the dollar. Its daily quota (250)
 * allows a round every 20 minutes. */
async function verify(force) {
  const wanted = new Set([...(S.docs.cartera?.posiciones.map((p) => p.k) ?? []), ...BOARD]), list = (S.docs.config?.fmp ?? []).filter((k) => wanted.has(k));
  if (!feed.checked) { const past = store.get("fmp", null); if (past && Date.now() - past.t < QUOTA) { feed.checked = past.t; Object.assign(S.check, past.check); update(); } }
  if (!S.mcp || S.err.fmpOff || (!force && feed.checked && (!S.mk?.open || Date.now() - feed.checked < QUOTA))) return;
  feed.checked = Date.now();
  const one = async (k) => {
    try {
      const r = await readTool(FMP, k === M.FX ? "forex" : "quote", k === M.FX ? { endpoint: "forex-quote", symbol: "USDMXN" } : { endpoint: "quote", symbol: k });
      const x = priced(r?.payload ?? r);
      if (x) S.check[k] = { p: Number(x.price), t: x.timestamp ? x.timestamp * 1000 : Date.now() };
      S.err.fmp = null;
    } catch (e) {
      S.err.fmp = e?.code ?? "upstream_error";
      if (!RETRY.has(S.err.fmp) && S.err.fmp !== "tool_error") S.err.fmpOff = true;
    }
  };
  await one(M.FX);
  if (!S.err.fmpOff) await Promise.all(list.map(one));
  store.set("fmp", { t: feed.checked, check: S.check });
  update();
}

// ---------- Derived numbers ----------
function compute() {
  const now = Date.now(), mk = M.market(now);
  S.now = now; S.mk = mk;
  const cuts = M.cutsOn(S.docs.dividendos, mk.day);
  if (S.live) S.live.quotes = M.asTraded(S.live.quotes, S.docs.fuentes, cuts);
  S.quotes = M.merge(S.live?.quotes, S.saved);
  const prior = (S.docs.cierres?.dias ?? []).filter((d) => d.d < mk.day).at(-1);
  S.fxPrev = prior && M.sessionsBetween(prior.d, mk.day) <= 1 ? prior.fx : S.quotes[M.FX]?.prev ?? null;
  const trades = (S.docs.operaciones?.items ?? []).map((o) => o.op).filter((o) => o?.f === mk.day);
  S.val = S.docs.cartera ? M.value(S.docs.cartera, S.quotes, S.fxPrev, mk.day, trades, cuts) : null;
  S.day = (S.val && M.atClose(S.docs.cartera, S.quotes, S.fxPrev, mk, trades, cuts, S.docs.cierres?.dias)) ?? S.val; // the session's result; S.val is the account now
  S.divs = S.val ? M.dividends(S.docs.dividendos, S.docs.cartera, S.docs.operaciones?.items, now, S.val.fx) : [];
  S.vs = S.val ? M.beside(S.docs, S.divs) : null;
  S.agenda = { items: [...(S.docs.agenda?.items ?? []), ...M.dividendDates(S.divs, now)] };
  S.gap = prior && M.sessionsBetween(prior.d, mk.day) === 1 ? M.mismatch(S.val, prior, S.docs.operaciones?.items) : null;
  S.amounts = {};
  for (const r of S.val?.rows ?? []) S.amounts[r.k] = (S.amounts[r.k] ?? 0) + r.v;
}
/** Who confirms the last close of a symbol: the session's check plus what this page reads. */
const proof = (k) => M.evidence(k, S.docs.fuentes, S.live?.quotes ?? {}, S.check);
/** How many positions have two or more sources that agree, and which do not. */
function confirmed() {
  const ev = (S.val?.rows ?? []).map((r) => [r, proof(r.k)]), days = ev.map((x) => x[1]?.d).filter(Boolean).sort();
  return { n: ev.filter(([, e]) => e?.n > 1).length, of: ev.length, d: days.at(-1), alone: ev.filter(([, e]) => !(e?.n > 1)).map(([r]) => r.n) };
}
const dayWord = () => (S.mk.isToday ? "hoy" : `el ${M.weekday(S.mk.day)} ${M.shortDate(S.mk.day)}`);
function simFor(H) {
  if (!S.sim[H] && S.z[H] && S.docs.riesgo?.h?.[H]) S.sim[H] = new M.Sim(S.z[H], S.docs.riesgo, H);
  if (!S.z[H] && !S.err.z) loadZ(H); // after a failure only the person retries: a redraw must not
  return S.sim[H] ?? null;
}
/** A file published with the page, tried three times. */
async function getJson(name) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(name);
      if (!r.ok) throw new Error(`${name} ${r.status}`);
      return await r.json();
    } catch (e) { if (k === 2) throw e; await new Promise((ok) => setTimeout(ok, 1500 * (k + 1))); }
  }
}
async function loadZ(H) {
  if (S.z[H] || S.z[`${H}…`]) return;
  S.z[`${H}…`] = true;
  try {
    S.z[H] = await getJson(`z${H}.json`);
    S.err.z = null;
  } catch { S.err.z = true; }
  S.z[`${H}…`] = false;
  update();
}
let queued = false;
function update() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    compute();
    guard(header);
    for (const f of VIEW[S.tab]) guard(f);
  });
}
/** One broken section must not blank the others. */
function guard(f) { try { f(); } catch (e) { console.error(f.name, e); } }

// ---------- Header ----------
const at = (t) => `${M.parts(t, M.zone).hour % 12 === 1 ? "a la" : "a las"} ${M.clock(t)}`;
function header() {
  const { mk, now, val, live } = S;
  const next = M.dateIn(mk.nextOpen, M.zone), tomorrow = M.dateIn(now + M.DAY, M.zone);
  const day = next === M.dateIn(now, M.zone) ? "hoy" : next === tomorrow ? "mañana" : `el ${M.weekday(next)} ${M.shortDate(next)}`;
  const market = mk.open ? (mk.mxOff ? `México no opera hoy; Nueva York cierra ${at(mk.closes)}` : `Bolsa abierta, cierra ${at(mk.closes)}`)
    : `Bolsa cerrada, abre ${day} ${at(mk.nextOpen)}${mk.mxOffNext ? ", solo Nueva York" : ""}`;
  let price = "Sin precios todavía";
  const t = val?.newest ?? S.quotes["^NDX"]?.t, stuck = live && val?.rows.length && val.rows.filter((r) => r.quote?.src === "sesión").length > val.rows.length / 2;
  if (stuck && !S.err.hoja) price = h`Hoja en vivo <b>atorada</b>: precios ${from(t)}`;
  else if (live && !S.err.hoja) price = mk.open && now - (t ?? 0) > 5 * 60e3 ? h`Precios <b>atrasados</b>, de ${M.ago(t, now)}` : h`${mk.open ? "Precios en vivo" : "Últimos precios"}, <b>${low(t)}</b>`;
  else if (live) price = h`Sin conexión: precios <b>${from(t)}</b>`;
  else if (t) price = h`Precios <b>guardados</b> ${from(t)}`;
  draw("estado", h`<span class="dot ${mk.open ? "on" : ""}"></span>${market}<br>${price}`);
}

// ---------- Hoy ----------
function hero() {
  const v = S.val, t = S.day, el = $("hero");
  if (!v || (!v.rows.length && !v.cash)) {
    el.dataset.d = "none";
    say("cambio", S.err.db ? "No puedo leer tus datos guardados" : S.sure.cartera || v ? "Agrega tus posiciones en Cartera" : S.slow ? "Tus datos tardan en llegar; sigo intentando" : "Buscando tus datos guardados");
    return;
  }
  const waiting = v.rows.length > 0 && !v.rows.some((r) => r.traded); // no price of that session yet: a change would only be the dollar's
  const late = v.total - t.total;
  el.dataset.d = waiting || Math.abs(t.d) < 0.5 ? "none" : t.d > 0 ? "up" : "down";
  say("total", cash$(v.total));
  draw("cambio", h`${waiting ? (S.mk.isToday ? "Esperando los primeros precios de hoy" : `Sin precios ${dayWord().replace(/^el /, "del ")}`) : h`${cash$(t.d, true)} <span>(${M.pct(t.dPct, 2)}) ${dayWord()}</span>`}${Math.abs(late) >= 0.5 ? h`<br><span class="small">Después del cierre: ${cash$(late, true)} por el dólar</span>` : ""}${v.missing.length ? h`<br><span class="small">${v.missing.length} sin precio: uso tu costo</span>` : ""}`);
  say("inv", cash$(v.inv)); say("efe", cash$(v.cash)); say("usd", M.num(v.fx, 2));
  const days = (S.docs.cierres?.dias ?? []).filter((d) => d.d < S.mk.day || (t !== v && d.d === S.mk.day)).slice(-60).map((d) => ({ y: d.total, l: M.shortDate(d.d) }));
  const pts = [...days, { y: v.total, l: t !== v ? "ahora" : S.mk.isToday ? "hoy" : M.shortDate(S.mk.day) }], a = pts[0], d = v.total - a.y;
  line($("linea"), pts, $("lineaTxt"), pts.length > 1 ? `Desde el ${a.l}: ${cash$(d, true)} (${M.pct(d / a.y)})` : "", (p) => `${M.cap(p.l)}: ${cash$(p.y)}`);
}

/** Line chart with touch reading. The caption under it is the reading, so nothing covers the line. */
function line(el, pts, cap, rest, fmt, hgt = 92) {
  const W = el.clientWidth, key = `${W}|${rest}|${pts.map((p) => p.y).join()}`;
  if (!W || drawn.get(el) === key) return;
  drawn.set(el, key);
  if (cap) cap.textContent = rest;
  if (pts.length < 2) { el.innerHTML = ""; return; }
  const ys = pts.map((p) => p.y), lo = Math.min(...ys), hi = Math.max(...ys), n = pts.length;
  const x = (i) => 5 + (i * (W - 10)) / (n - 1), y = (v) => (hi === lo ? hgt / 2 : 9 + ((hi - v) * (hgt - 18)) / (hi - lo));
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`).join("");
  el.innerHTML = `<svg viewBox="0 0 ${W} ${hgt}" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/><path class="c" d="" stroke="currentColor" stroke-width="1.5" opacity=".6"/><circle class="p" cx="${x(n - 1)}" cy="${y(ys[n - 1])}" r="5.5" fill="currentColor"/></svg>`;
  const svg = el.firstChild, dot = svg.querySelector(".p"), cur = svg.querySelector(".c");
  const move = (e) => {
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - 5) / (W - 10)) * (n - 1))));
    dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(ys[i])); cur.setAttribute("d", `M${x(i)} 0V${hgt}`);
    if (cap) cap.textContent = fmt(pts[i]);
  };
  const leave = () => { dot.setAttribute("cx", x(n - 1)); dot.setAttribute("cy", y(ys[n - 1])); cur.setAttribute("d", ""); if (cap) cap.textContent = rest; };
  svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", leave); svg.addEventListener("pointercancel", leave);
}

function connection() {
  const el = $("conecta"), code = S.err.db ? "sin_mcp" : S.err.hoja;
  el.hidden = !code || (RETRY.has(code) && S.live && S.now - S.live.at < 10 * 60e3);
  if (el.hidden) return;
  const saved = S.docs.cotiz ? ` Mientras tanto uso los precios que guardó la última sesión, ${low(S.docs.cotiz.t)}.` : "";
  draw(el, h`<div class="wrap stack-s"><h3>Precios en vivo sin conexión</h3><p class="small">${S.err.db ? "Abre la aplicación en claude.ai con tu sesión iniciada para leer tu cartera." : why(DRIVE, code)}${saved}</p>${S.err.db ? "" : h`<div class="btns"><button class="btn" type="button" data-do="permitir">Conectar precios</button></div>`}</div>`);
}

function watch() {
  if (!S.val) return;
  const list = M.attention({ val: S.day, late: S.day === S.val ? null : S.val, quotes: S.quotes, limits: S.docs.config?.umbrales, agenda: S.agenda, now: S.now, mk: S.mk, check: S.check, live: Boolean(S.live && !S.err.hoja), saved: S.saved, gap: S.gap, proof: S.docs.fuentes });
  const label = { urgente: "Límite cruzado", dato: "Dato por confirmar", fecha: "En las próximas 48 horas" };
  const text = (t) => (S.hide ? t.replace(/[+−]?\u2060?\$[\d,]+/g, "$•••") : t);
  draw("atencion", list.length ? h`<ul class="list">${list.map((a) => h`<li class="att ${a.lvl}">${icon[a.lvl]}<div><b>${label[a.lvl]}</b><span>${text(a.txt)}</span></div></li>`)}</ul>`
    : h`<p>Ningún precio cruza tus límites y no hay fechas en 48 horas.</p>`);
  const c = confirmed();
  draw("confirma", c.d && c.of ? h`<p class="small soft">${c.n === c.of ? `Dos o más fuentes coinciden en tus ${c.of} precios` : `Dos o más fuentes coinciden en ${c.n} de tus ${c.of} precios`}, al cierre del ${M.shortDate(c.d)}.${c.alone.length ? ` Sin confirmar: ${c.alone.slice(0, 4).join(", ")}.` : ""}</p><button class="txt small" type="button" data-do="verFuentes">Ver las fuentes</button>` : "");
}

/** What two or more outlets, or an official source, say. A session writes it; the headlines of each symbol are in its sheet. */
function news() {
  const d = S.docs.noticias, list = d?.items ?? [];
  $("noticiasB").hidden = !list.length;
  if (!list.length) return;
  const n = S.show.noticias ? list.length : 4;
  draw("noticias", h`<p class="small soft">Solo lo que publican dos o más medios, o una fuente oficial. Revisadas ${low(d.t)}.</p>
    <ul class="list" style="margin-top:12px">${list.slice(0, n).map((x) => h`<li><p>${x.x}${[].concat(x.k ?? []).some((k) => S.amounts[k]) ? h` <span class="tag">te toca</span>` : ""}</p><p class="small soft" style="margin-top:4px">${(x.m ?? []).map((m, i) => h`${i ? ", " : ""}${link(m.u, m.n)}`)}${x.t ? h`. ${M.when({ t: x.t }, S.now)}` : ""}</p></li>`)}</ul>
    ${list.length > 4 ? h`<button class="btn alt wide" type="button" data-do="noticias" style="margin-top:12px">${S.show.noticias ? "Ver menos noticias" : `Ver las ${list.length} noticias`}</button>` : ""}`);
}

function movers() {
  const v = S.day;
  if (!v?.rows.length) return;
  say("movioT", S.mk.isToday ? "Qué movió tu cuenta hoy" : `Qué la movió ${dayWord()}`);
  const rows = [...v.rows, ...v.closed].sort((a, b) => Math.abs(b.d) - Math.abs(a.d)), max = Math.max(1, ...rows.map((r) => Math.abs(r.d))), top = S.show.movio ? rows : rows.slice(0, 6);
  const cut = v.rows.filter((r) => r.div);
  draw("movio", h`<p class="soft">Por precios ${cash$(v.dPrice, true)}; por el dólar ${cash$(v.dFx, true)}.${cut.length ? ` ${cut.map((r) => r.n).join(" y ")} ${cut.length > 1 ? "cotizan" : "cotiza"} ${S.mk.isToday ? "desde hoy" : `desde ${dayWord()}`} sin su dividendo: son ${cash$(v.div)} por cobrar que no están en estas cifras.` : ""}</p>
    <div style="margin-top:12px">${top.map((r) => h`<button class="mv" type="button" data-do="pos" data-k="${r.k}" aria-label="${r.n}: ${cash$(r.d, true)}"><span class="t">${short(r.k)}<small>${r.sold ? "vendida" : M.pct(r.dPct)}</small></span><span class="track"><i class="${r.d < 0 ? "neg" : ""}" style="width:${((Math.abs(r.d) / max) * 49).toFixed(1)}%"></i></span><span class="n ${tone(r.d)}">${cash$(r.d, true)}</span></button>`)}</div>
    ${rows.length > 6 ? h`<button class="btn alt wide" type="button" data-do="todos" style="margin-top:12px">${S.show.movio ? "Ver solo las que más pesan" : `Ver las ${rows.length} posiciones`}</button>` : ""}`);
}

/** Horizontal range of results in pesos: P5 to P95, zero and the middle result. */
function range(s, lo, hi, labels = true) {
  const x = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100)), zero = x(0), a = x(s.p5), b = x(s.p95), m = x(s.median);
  const clampL = (p, w) => Math.max(w, Math.min(100 - w, p)), tight = Math.min(m - a, b - m) < 17, same = Math.abs(s.p95 - s.p5) < 1;
  const names = !labels ? "" : tight ? h`<em style="left:${clampL(m, 22)}%">${same ? cash$(s.median, true) : `${cash$(s.p5, true)} a ${cash$(s.p95, true)}`}</em>`
    : h`<em style="left:${clampL(a, 9)}%">${cash$(s.p5, true)}</em><em style="left:${clampL(m, 9)}%">${cash$(s.median, true)}</em><em style="left:${clampL(b, 9)}%">${cash$(s.p95, true)}</em>`;
  return h`<div class="range" role="img" aria-label="De ${cash$(s.p5, true)} a ${cash$(s.p95, true)}, en medio ${cash$(s.median, true)}"><span class="axis"></span>
    ${a < zero ? h`<i class="l" style="left:${a.toFixed(1)}%;width:${(Math.min(zero, b) - a).toFixed(1)}%"></i>` : ""}${b > zero ? h`<i class="g" style="left:${Math.max(zero, a).toFixed(1)}%;width:${(b - Math.max(zero, a)).toFixed(1)}%"></i>` : ""}
    <u style="left:${m.toFixed(1)}%"></u>${names}</div>`;
}
const outcome = (s, flat) => h`<table><tbody>
  <tr><td>En 1 de cada 20 casos el resultado es este o peor</td><td class="loss">${cash$(s.p5, true)}</td></tr>
  <tr><td>Resultado de en medio</td><td>${cash$(s.median, true)}</td></tr>
  <tr><td>En 1 de cada 20 casos el resultado es este o mejor</td><td class="gain">${cash$(s.p95, true)}</td></tr>
  <tr><td>Promedio del 5% peor</td><td class="loss">${cash$(s.worst, true)}</td></tr>
  <tr><td>Promedio del 5% mejor</td><td class="gain">${cash$(s.best, true)}</td></tr>
  ${flat ? h`<tr><td>Probabilidad de perder si las acciones no dan ganancia extra <small>Referencia adversa</small></td><td>${M.prob(flat.loss)}</td></tr>` : ""}</tbody></table>`;

function month() {
  const v = S.val, sim = simFor("20");
  if (v && !v.rows.length) return draw("mes", h`<h2>El próximo mes</h2><p class="soft">Registra tus posiciones para calcular su riesgo.</p>`);
  if (!v || !sim) { if (S.err.z) draw("mes", h`<h2>El próximo mes</h2><p class="soft">No pude cargar la historia para calcular.</p><button class="btn alt" type="button" data-do="z">Reintentar</button>`); return; }
  const s = sim.stats(sim.run(S.amounts, v.cash)), flat = sim.stats(sim.run(S.amounts, v.cash, 0, true)), w = Math.max(Math.abs(s.p5), Math.abs(s.p95)) * 1.04, past = S.docs.riesgo.prueba?.["20"];
  draw("mes", h`<h2>Al ${M.shortDate(sim.due)}, si no mueves nada</h2>
    <div class="row" style="align-items:center;justify-content:flex-start;gap:14px;margin-top:14px"><span class="bigp">${M.prob(s.loss)}</span><span>de probabilidad de terminar con menos dinero que hoy: ${M.outOf(s.loss)} veces</span></div>
    ${range(s, -w, w)}${outcome(s, flat)}
    <p class="small soft" style="margin-top:12px">Estimación con ${sim.indep} periodos independientes desde 2008, a la volatilidad de hoy y con la de las opciones. Calculada ${low(S.docs.riesgo.t)}.${past ? ` Probada hacia atrás en ${past.n} meses: ${M.prob(past.abajo)} terminó peor que ese rango y ${M.prob(past.arriba)} mejor; lo esperado es 5% y 5%.` : ""}</p>
    <div class="btns" style="margin-top:16px"><button class="btn" type="button" data-do="tab" data-tab="simular">Probar un cambio</button></div>`);
}

const points = (x) => (Math.abs(x) < 0.005 ? "0.00" : `${x > 0 ? "+" : "−"}${M.num(Math.abs(x), 2)}`);
const BOARD = ["^NDX", "^SOX", "^GSPC", "NAFTRACISHRS.MX", "MXN=X", "^TNX", "^VIX", "GLD", "000660.KS", "005930.KS"];
function board() {
  const row = (k) => {
    const q = S.quotes[k];
    if (!(q?.p > 0)) return "";
    const prev = k === M.FX ? S.fxPrev ?? q.prev : q.prev, ch = prev > 0 ? q.p / prev - 1 : null, old = q.t && M.dateIn(q.t, q.zone ?? M.NY) < S.mk.day;
    const dec = k === M.FX || k === "^TNX" ? 2 : q.p >= 1000 ? 0 : 2, lag = q.lag >= 10 ? `, ${q.lag} min de retraso` : "";
    return h`<tr class="tap" data-do="pos" data-k="${k}"><td><button class="link" type="button" data-do="pos" data-k="${k}">${S.uni[k]?.n ?? k}</button><small>${old ? `${M.cap(M.weekday(M.dateIn(q.t, q.zone)))}, ` : ""}${M.dateIn(q.t, M.zone) === M.dateIn(S.now, M.zone) ? M.clock(q.t) : M.cap(low(q.t))}${lag}</small></td><td>${M.num(q.p, dec)}${k === "^TNX" ? "%" : ""}</td><td class="${k === "^VIX" || k === "^TNX" ? "" : tone(ch)}">${k === "^TNX" ? `${points(q.p - prev)} pts` : M.pct(ch)}</td></tr>`;
  };
  const rows = BOARD.map(row).filter(Boolean);
  draw("mercado", rows.length ? h`<table><thead><tr><th>Índice o precio</th><th>Nivel</th><th>Cambio</th></tr></thead><tbody>${rows}</tbody></table>` : h`<p class="soft">Sin precios todavía.</p>`);
}

function notice() {
  const a = S.docs.alertas?.items ?? [], x = a[0];
  if (!x) return draw("aviso", h`<p class="soft">La sesión revisa tu cartera a las 9:40 AM y a las 10:40 PM y te manda un aviso al teléfono. Aquí queda el texto completo.</p>`);
  const body = S.hide ? "Importes ocultos. Toca el ojo de arriba para leer el aviso." : x.txt;
  draw("aviso", h`<p><b>${x.titulo}</b></p><p class="small soft">${M.when({ t: x.t }, S.now)}</p>${fold("aviso", "Leer completo", h`<div class="md small">${md(body)}</div>`)}
    ${a.length > 1 ? fold("avisos", `Avisos anteriores (${a.length - 1})`, a.slice(1).map((y) => fold(`av${y.t}`, h`${M.when({ t: y.t }, S.now)}`, h`<div class="md small" style="padding-bottom:12px">${S.hide ? "Importes ocultos." : md(y.txt)}</div>`, { line: true }))) : ""}`);
}

function calendar() {
  const list = M.upcoming(S.agenda, S.now), n = S.show.agenda ? 40 : 6;
  if (!list.length) return draw("agenda", h`<p class="soft">Sin fechas guardadas.</p>`);
  draw("agenda", h`<ul class="list">${list.slice(0, n).map((e) => h`<li><p class="small soft">${M.when(e, S.now)}${e.conf === false ? ", fecha estimada" : ""}</p><p>${about(e).some((k) => S.amounts[k]) ? h`<b>${e.n}</b> <span class="tag">es tuya</span>` : e.n}</p></li>`)}</ul>${list.length > 6 ? h`<button class="btn alt wide" type="button" data-do="fechas" style="margin-top:12px">${S.show.agenda ? "Ver menos fechas" : `Ver las ${list.length} fechas`}</button>` : ""}`);
}

// ---------- Pronóstico ----------
/** Market gauges against their own history. The ones at an extreme go first: a reading in the middle says little. */
function gauges() {
  const d = S.docs.termometro, far = (x) => x.q !== null && (x.q >= 0.9 || x.q <= 0.1);
  $("termoB").hidden = !d?.items?.length;
  if (!d?.items?.length) return;
  const list = [...d.items.filter(far), ...d.items.filter((x) => !far(x))], n = S.show.termo ? list.length : 5;
  const place = (x) => { const p = Math.round(x.q * 100); return p >= 50 ? `Más alto que en ${Math.min(99, p)} de cada 100 ${x.base}` : `Más bajo que en ${Math.min(99, 100 - p)} de cada 100 ${x.base}`; };
  draw("termo", h`<h2>Termómetro del mercado</h2><p class="soft">Cada lectura contra su propia historia. En los extremos dice algo; en medio, poco.</p>
    <ul class="list">${list.slice(0, n).map((x) => h`<li><div class="row"><h3>${x.n}</h3><b style="flex:none">${x.v}</b></div>
      ${x.q === null ? "" : h`<div class="gauge" role="img" aria-label="${place(x)}"><i style="left:${(x.q * 100).toFixed(1)}%"></i></div>`}
      <p class="small">${x.x}</p><p class="small soft">${x.q === null ? "" : h`${far(x) ? h`<b>Extremo.</b> ` : ""}${place(x)}. `}${x.s}, ${M.shortDate(x.d)}.</p></li>`)}</ul>
    ${list.length > 5 ? h`<button class="btn alt wide" type="button" data-do="termo" style="margin-top:12px">${S.show.termo ? "Ver menos indicadores" : `Ver los ${list.length} indicadores`}</button>` : ""}`);
}

const dueOf = (H) => S.docs.riesgo?.h?.[H]?.vence ?? S.docs.pronosticos?.indices.find((x) => String(x.h) === H)?.vence;
const segment = (id, action, cur) => draw(id, [["20", "1 mes"], ["125", "6 meses"]].map(([H, l]) => h`<button type="button" data-do="${action}" data-h="${H}" aria-pressed="${H === cur}">${l}${dueOf(H) ? ` (${M.shortDate(dueOf(H))})` : ""}</button>`));
const BINS = ["−10% o peor", "−10 a −5%", "−5 a 0%", "0 a +5%", "+5 a +10%", "+10% o mejor"], CLS = ["l3", "l2", "l1", "g1", "g2", "g3"];
/** A band's share. It never says 0%: the odds behind it are small, not nil. */
const small = (p) => (p ? `${p}%` : "<1%");
const binAt = (r) => (r <= -0.1 ? 0 : r <= -0.05 ? 1 : r < 0 ? 2 : r < 0.05 ? 3 : r < 0.1 ? 4 : 5);

function odds() {
  segment("segH", "plazo", S.H);
  const d = S.docs.pronosticos;
  if (!d) return;
  draw("indices", d.indices.filter((x) => String(x.h) === S.H).map((x) => {
    const w = M.bands(x.p), q = S.quotes[x.k], r = q?.p > 0 ? q.p / x.base - 1 : null, here = r === null ? -1 : binAt(r), down = w[0] + w[1] + w[2];
    return h`<div class="idx"><div class="row"><h3>${x.n}</h3><span class="small soft">${r === null ? "" : `va ${M.pct(r)} desde ${M.num(x.base)}`}</span></div>
      <p><b>${down}%</b> de terminar abajo, <b>${100 - down}%</b> arriba.</p>
      <div class="strip" role="img" aria-label="${w.map((p, i) => `${BINS[i]}: ${small(p)}`).join("; ")}">${w.map((p, i) => (p ? h`<i class="c${CLS[i]}" style="flex:${p} 1 0">${p >= 9 ? `${p}%` : ""}</i>` : ""))}</div>
      <div class="keys">${w.map((p, i) => h`<div class="k${CLS[i]}"><b>${small(p)}</b>${BINS[i]}${i === here ? h`<br><b style="font-size:13px">va aquí</b>` : ""}</div>`)}</div>
      <p class="small soft" style="margin-top:10px">8 de cada 10 veces termina entre ${M.num(x.base * (1 + x.p10))} y ${M.num(x.base * (1 + x.p90))}. Lo normal en su historia es ${M.prob(x.p["0"].base)} abajo${x.p["0"].opc !== null ? `; las opciones pagan ${M.prob(x.p["0"].opc)}` : ""}.</p></div>`;
  }).concat(h`<p class="small soft">Estimación: historia desde 1998 ajustada a la volatilidad de hoy (75%) y precio de las opciones (25%). Calculada ${low(d.t)}.</p>`, tried(d.prueba?.[S.H])));
}

/** The same odds computed at past dates, against what happened. */
const tried = (t) => (!t ? "" : fold("probado", "¿Se han cumplido? Prueba hacia atrás", h`<div style="padding-bottom:14px"><p class="small">${M.num(t.n)} pruebas con los tres índices desde ${t.desde.slice(0, 4)}, cada una solo con lo que se sabía ese día.</p>
  <table style="margin-top:8px"><thead><tr><th>Cuando dijo</th><th>En promedio</th><th>Pasó</th></tr></thead><tbody>${t.cal.map((c) => h`<tr><td>${M.cap(c.b)}<small>${M.num(c.n)} casos</small></td><td>${M.pct(c.dicho, 0, false)}</td><td>${M.pct(c.real, 0, false)}</td></tr>`)}</tbody></table>
  <p class="small soft" style="margin-top:8px">Su error es ${M.pct(Math.abs(t.mejora), 1, false)} ${t.mejora >= 0 ? "menor" : "mayor"} que el de repetir siempre el promedio histórico. ${t.mejora < 0.1 ? "La ventaja es chica: sirve para medir el riesgo, no para adivinar si sube o baja." : ""} La prueba no incluye el precio de las opciones.</p></div>`));

const BANDS = [[null, -0.1], [-0.1, 0], [0, 0.1], [0.1, null]], BANDTXT = ["Caen 10% o más", "Caen hasta 10%", "Suben hasta 10%", "Suben 10% o más"];
function scenarios() {
  const sim = simFor(S.H), x = S.docs.pronosticos?.indices.find((i) => i.k === "^SOX" && String(i.h) === S.H);
  if (!sim || !x || !S.val) return;
  const w = M.bands(x.p), p = [w[0], w[1] + w[2], w[3] + w[4], w[5]], s = sim.scenarios(S.amounts, S.val.cash, "^SOX", BANDS);
  draw("escenarios", h`<h2>Tu cuenta según los chips, al ${M.shortDate(sim.due)}</h2><p class="soft">El índice de chips (SOX) es lo que más mueve la parte de tecnología.</p>
    <table><thead><tr><th>Los chips</th><th>Probabilidad</th><th>Tu cuenta, en promedio</th></tr></thead><tbody>${s.map((b, i) => h`<tr><td>${BANDTXT[i]}</td><td>${small(p[i])}</td><td class="${tone(b.mean)}">${cash$(b.mean, true)}</td></tr>`)}</tbody></table>`);
}

const KIND = { sube: "Sube fuerte", cae: "Cae fuerte", arriba: "Termina arriba", abajo: "Termina abajo" };
/** Whether rises and falls came as often as foretold, and how far luck alone takes that. */
function kinds(r) {
  if (!r.tipos?.length) return "";
  const { v, p } = r.sesgo, n = r.tipos.reduce((s, x) => s + x.n, 0), cases = Math.round(Math.abs(v)), side = v >= 0 ? "optimista" : "pesimista";
  return h`<h3 style="margin-top:20px">Por tipo de pronóstico</h3>
    <table><thead><tr><th></th><th>Dijimos</th><th>Pasó</th><th>Por azar</th></tr></thead><tbody>${r.tipos.map((x) => h`<tr><td>${KIND[x.k]}<small>${x.n} ${x.n === 1 ? "caso" : "casos"}</small></td><td>${M.prob(x.dicho)}</td><td>${M.prob(x.real)}</td><td>${Math.round(x.azar[0] * 100)} a ${M.prob(x.azar[1])}</td></tr>`)}</tbody></table>
    <p class="small">${cases ? `Entre las alzas que ${v >= 0 ? "faltaron y las caídas que sobraron" : "sobraron y las caídas que faltaron"} suman ${cases} de ${n} casos: un sesgo ${side}. Solo por azar, uno así o mayor sale ${M.prob(p)} de las veces${p < 0.05 ? ", así que hay que corregirlo" : ", así que aún no se distingue de la suerte"}.` : `Alzas y caídas se dieron tanto como lo dicho en ${n} casos.`}</p>
    <p class="small soft">“Por azar” es el rango en que caería 9 de cada 10 veces si cada probabilidad fuera exacta. Es ancho porque lo que vence en un mismo mes se mueve junto.</p>`;
}

function record() {
  const r = S.docs.historial;
  if (!r) return;
  const inside = r.brier >= r.banda[0] && r.brier <= r.banda[1];
  draw("record", h`<h2>Qué tan buenos han sido</h2>
    <div class="row" style="justify-content:flex-start;gap:14px;align-items:center"><span class="bigp">${M.num(r.brier, 3)}</span><span>error promedio (Brier) de ${r.n} probabilidades ya calificadas. Cero es perfecto; 0.25 es adivinar con una moneda.</span></div>
    <p class="small">${inside ? `Si cada probabilidad fuera exacta, el azar daría entre ${M.num(r.banda[0], 3)} y ${M.num(r.banda[1], 3)}: el resultado cabe ahí.` : `Si cada probabilidad fuera exacta, el azar daría entre ${M.num(r.banda[0], 3)} y ${M.num(r.banda[1], 3)}: el resultado queda fuera, así que hay un sesgo por corregir.`} ${r.habilidad !== null ? `Contra repetir siempre el promedio histórico, el error es ${M.pct(Math.abs(r.habilidad), 0, false)} ${r.habilidad >= 0 ? "menor" : "mayor"}.` : ""}</p>
    <h3 style="margin-top:20px">Lo que dijimos contra lo que pasó</h3>
    <p style="margin-top:6px"><span class="key"><u></u>dijimos</span><span class="key"><i></i>pasó</span></p>
    <div class="cal">${r.cal.map((c) => h`<div class="r"><span><b>${c.b}</b><br><span class="soft">${c.n} casos</span></span><div><div class="ax" role="img" aria-label="Dijimos ${M.prob(c.dicho)}, pasó ${M.prob(c.real)}"><u style="left:${(c.dicho * 100).toFixed(1)}%"></u><i style="left:${(c.real * 100).toFixed(1)}%"></i></div><span class="soft">dijimos ${M.prob(c.dicho)}, pasó ${c.real === 0 ? "0%" : c.real === 1 ? "100%" : M.prob(c.real)}</span></div></div>`)}</div>
    ${kinds(r)}
    ${r.dobles ? h`<p class="small soft" style="margin-top:12px">${r.dobles === r.n + r.nr ? `Los ${r.dobles} se calificaron` : `${r.dobles} de ${r.n + r.nr} se calificaron`} con un cierre en el que coinciden dos o más fuentes.</p>` : ""}
    <p class="small soft" style="margin-top:8px">Dirección (sube o baja): ${M.num(r.direccion[0], 3)} en ${r.direccion[1]}. Tamaño (cae 5%, sube 10%…): ${M.num(r.magnitud[0], 3)} en ${r.magnitud[1]}.${r.nr ? ` Rangos: ${Math.round(r.aciertos_rango * r.nr)} de ${r.nr} acertados.` : ""}</p>`);
}

/** The simulator against the past, with today's holdings. sync.py repeats the test in every session. */
function backtest() {
  const a = S.docs.riesgo?.prueba?.["20"], b = S.docs.riesgo?.prueba?.["125"];
  if (!a) return draw("prueba", "");
  const p = (x) => (x === 0 ? "0%" : M.prob(x)), row = (t, f, note) => h`<tr><td>${t}${note ? h`<small>${note}</small>` : ""}</td><td>${f(a)}</td>${b ? h`<td>${f(b)}</td>` : ""}</tr>`;
  const luck = 2 * Math.sqrt((0.05 * 0.95) / a.n), fits = [a.abajo2, a.arriba2].every((x) => Math.abs(x - 0.05) <= luck);
  draw("prueba", h`<h2>El simulador, probado hacia atrás</h2>
    <p>En ${a.n} fechas desde ${M.shortDate(a.desde, true).slice(-8)} calculé el rango de tus posiciones de hoy, solo con lo que se sabía ese día, y lo comparé con lo que pasó.</p>
    <table><thead><tr><th></th><th>1 mes</th>${b ? h`<th>6 meses</th>` : ""}</tr></thead><tbody>${row("Pruebas", (x) => x.n)}
      ${row("Quedó peor que su “1 de cada 20”", (x) => p(x.abajo), "Lo esperado: 5%")}${row("Quedó mejor que su “1 de cada 20”", (x) => p(x.arriba), "Lo esperado: 5%")}
      ${row("Perdió dinero", (x) => p(x.perdio))}${row("El cálculo decía", (x) => p(x.dicho))}</tbody></table>
    <p class="small soft">Tus posiciones rindieron ${M.pct(Math.abs(a.extra), 1, false)} al mes ${a.extra >= 0 ? "más de lo que supone el cálculo, que no da por hecho que se repita: las tienes porque subieron" : "menos de lo que supone el cálculo"}. Sin esa diferencia, el rango de 1 mes falló ${p(a.abajo2)} hacia abajo y ${p(a.arriba2)} hacia arriba: ${fits ? "su ancho es correcto" : "su ancho no es correcto y hay que ajustarlo"}.${b && b.n < 50 ? ` Con ${b.n} pruebas, la de 6 meses dice poco.` : ""} La prueba no incluye el precio de las opciones.</p>`);
}

function forecasts() {
  const r = S.docs.historial;
  if (!r) return;
  const today = M.dateIn(S.now, M.NY), held = new Set(Object.keys(S.amounts)), done = S.show.lista === "hechos";
  const pass = { todos: () => true, mias: (x) => held.has(x.k), indices: (x) => x.k.startsWith("^") || x.k === M.FX }[S.show.filtro];
  const all = r.items.filter((x) => (x.o !== undefined) === done && pass(x)).sort((a, b) => (done ? (b.d ?? b.v).localeCompare(a.d ?? a.v) || b.i - a.i : a.v.localeCompare(b.v) || a.i - b.i));
  const item = (x) => {
    const live = done ? null : M.standing(x, S.quotes), said = x.p !== undefined ? `${M.prob(x.p)} de probabilidad` : x.cob ? `rango con ${M.prob(x.cob)} de confianza` : "rango sin confianza declarada";
    const state = done ? (x.p !== undefined ? (x.o ? "Pasó" : "No pasó") : x.o ? "Dentro del rango" : "Fuera del rango") : live ? (x.p !== undefined ? (live.hit ? "Hoy se cumpliría" : "Hoy no se cumpliría") : live.hit ? "Hoy va dentro" : "Hoy va fuera") : "Sin precio en vivo";
    return h`<li><p>${x.c}</p><p class="small soft">${M.cap(said)}. ${done ? `${state}: ${M.pct(x.r)}.` : `${state}${live ? `, va ${M.pct(live.ret)}` : ""}. ${x.v <= today ? "Se califica al cierre" : `Vence el ${M.shortDate(x.v)}`}.`}</p></li>`;
  };
  draw("lista", h`<h2>Pronósticos registrados</h2>
    <div class="seg" role="group" aria-label="Estado"><button type="button" data-do="lista" data-v="pend" aria-pressed="${!done}">Pendientes</button><button type="button" data-do="lista" data-v="hechos" aria-pressed="${done}">Calificados</button></div>
    <div class="field"><label for="filtro">Mostrar</label><select id="filtro">${[["todos", "Todos"], ["mias", "Tus posiciones"], ["indices", "Índices y dólar"]].map(([v, l]) => h`<option value="${v}" ${S.show.filtro === v ? "selected" : ""}>${l}</option>`)}</select></div>
    <p class="small soft" style="margin-top:10px">${all.length} ${done ? "calificados" : "pendientes"}</p>
    <ul class="list">${all.slice(0, S.show.n).map(item)}</ul>${all.length > S.show.n ? h`<button class="btn alt wide" type="button" data-do="mas">Ver ${Math.min(20, all.length - S.show.n)} más</button>` : ""}`);
}

// ---------- Mesa ----------
const EXAMPLES = ["¿Qué le pasa a mi cuenta si los chips caen 10%?", "¿Qué posición me arriesga más por cada peso invertido?", "¿Qué fechas vienen y cuánto podrían mover mi cuenta?", "¿Qué está mal en la última conclusión de la mesa?"];
function asks() {
  draw("ejemplos", EXAMPLES.map((q) => h`<button class="chip" type="button" data-do="ejemplo" data-q="${q}">${q}</button>`));
  const state = (x) => (x.r ? `Contestada ${low(x.tr ?? x.t)}` : x.estado === "en análisis" ? "La sesión la está analizando" : x.estado === "guardado" ? "Guardada: se contesta en la próxima revisión, 9:40 AM o 10:40 PM" : "Enviada a la sesión");
  const live = S.quick ? h`<div class="ans"><p><b>${S.quick.q}</b></p><div class="md" style="margin-top:8px">${S.quick.err ? h`<p class="err">${S.quick.err}</p>` : S.quick.text ? md(S.quick.text) : h`<p class="soft">${S.quick.step ?? "Pensando…"}</p>`}</div>${S.quick.ctl ? h`<button class="btn alt" type="button" data-do="parar" style="margin-top:12px">Detener</button>` : ""}</div>` : "";
  draw("respuestas", [live, S.asks.map((x) => h`<div class="ans"><p><b>${x.q}</b></p><p class="small soft">${x.tipo === "completo" ? "Análisis completo" : "Respuesta rápida"}. ${state(x)}</p>${x.r ? fold(`r${x.id}`, "Respuesta", h`<div class="md">${S.hide ? "Importes ocultos." : md(x.r)}</div>`, { open: x === S.asks[0] }) : ""}<button class="txt small soft" type="button" data-do="borrarP" data-id="${x.id}" >Borrar</button></div>`)]);
}

function meeting() {
  const d = S.docs.mesa;
  if (!d) return;
  draw("junta", h`<div><h2>${d.titulo}</h2><p class="small soft" style="margin-top:4px">${M.when({ t: d.t }, S.now)}</p></div>
    ${d.correccion ? h`<div style="border:2px solid var(--blockline);padding:12px;border-radius:6px"><h4>Corrección</h4><p class="small">${d.correccion}</p></div>` : ""}
    <div class="md">${S.hide ? "Importes ocultos." : md(d.resumen)}</div>
    <div>${(d.roles ?? []).map((r) => fold(`rol${r.r}`, r.r, h`<div class="stack-s" style="padding-bottom:14px"><p>${S.hide ? "Importes ocultos." : r.dice}</p>${S.hide ? "" : h`<ul class="small" style="padding-inline-start:18px;display:grid;gap:8px">${(r.puntos ?? []).map((p) => h`<li>${p.x} <span class="tag">${p.e}</span></li>`)}</ul>`}</div>`))}</div>`);
  const col = (t, xs) => h`<div class="stack-s"><h3>${t}</h3><ul class="list small">${(xs ?? []).map((p) => h`<li>${p.x} <span class="tag">${p.e}</span></li>`)}</ul></div>`;
  draw("evidencia", h`<h2>La evidencia, en los dos sentidos</h2><div class="grid2 stack">${col("A favor de una caída", d.baja)}${col("A favor de una subida", d.sube)}</div>${col("Qué cambiaría la conclusión", d.invalida)}`);
}

function ideas() {
  const d = S.docs.ideas;
  if (!d) return;
  draw("ideas", h`<h2>${d.titulo}</h2><div class="md small">${md(d.nota)}</div>
    <div>${d.filas.map((f) => { const q = S.quotes[f.k], r = q?.p > 0 && f.b ? q.p / f.b - 1 : null; return fold(`idea${f.k}`, h`<span style="flex:1">${f.n}</span><span class="small soft">${f.pe} veces su utilidad</span>`, h`<table style="margin-bottom:14px"><tbody><tr><td>Más barata que en este porcentaje de sus 5 años</td><td>${100 - f.pct}%</td></tr><tr><td>Crecimiento esperado de su utilidad</td><td>${f.crec}</td></tr><tr><td>Analistas que subieron y bajaron su cálculo en 4 semanas</td><td>${f.rev}</td></tr><tr><td>Cambio de su precio en 12 meses</td><td>${f.tend}</td></tr><tr><td>Probabilidad de perder al ${M.shortDate(d.vence)}</td><td>${f.p}%</td></tr><tr><td>Por cada $10,000: 1 de cada 20, este resultado o peor</td><td class="loss">${M.money(f.p5, true)}</td></tr><tr><td>Por cada $10,000: 1 de cada 20, este resultado o mejor</td><td class="gain">${M.money(f.p95, true)}</td></tr><tr><td>Ojo con</td><td>${f.ojo}</td></tr>${r === null ? "" : h`<tr><td>Desde que se calculó</td><td class="${tone(r)}">${M.pct(r)}</td></tr>`}</tbody></table>`, { line: true }); })}</div>`);
}

// ---------- Simular ----------
/** Trades with chips and artificial intelligence, whatever its sector says. */
const isTech = (k) => Boolean(S.uni[k]?.ia);
const chips = () => S.val.rows.filter((r) => r.g === "Chips"), tech = () => S.val.rows.filter((r) => isTech(r.k));
const PRESETS = [
  ["Vender los chips", () => chips().map((r) => ({ de: r.k, a: "EF", m: r.v }))],
  ["Vender tecnología e IA", () => tech().map((r) => ({ de: r.k, a: "EF", m: r.v }))],
  ["Tecnología e IA a consumo y salud", () => tech().flatMap((r) => [{ de: r.k, a: "XLP", m: r.v / 2 }, { de: r.k, a: "XLV", m: r.v / 2 }])],
  ["Mitad del efectivo al S&P 500", () => [{ de: "EF", a: "SPY", m: S.val.cash / 2 }]],
  ["Mitad del efectivo a chips", () => [{ de: "EF", a: "SMH", m: S.val.cash / 2 }]],
  ["Todo a efectivo o Cetes", () => S.val.rows.map((r) => ({ de: r.k, a: "EF", m: r.v }))],
];
const label = (k) => (k === "EF" ? "Efectivo" : nameOf(k));
function options(sel, withCash, only) {
  const mine = S.val?.rows ?? [], bySector = {}, full = (n, k) => (n.includes(short(k)) ? n : `${n} (${short(k)})`);
  if (!only) for (const [k, u] of Object.entries(S.uni)) if (!["idx", "vol", "tasa", "ref", "fx"].includes(u.t) && !S.amounts[k]) (bySector[u.gr] ??= []).push([k, u.n]);
  const opt = (k, n) => h`<option value="${k}" ${k === sel ? "selected" : ""}>${n}</option>`;
  return [withCash ? opt("EF", label("EF")) : "", h`<optgroup label="Tus posiciones">${mine.map((r) => opt(r.k, full(r.n, r.k)))}</optgroup>`,
    Object.keys(bySector).sort().map((g) => h`<optgroup label="${g}">${bySector[g].sort((a, b) => a[1].localeCompare(b[1])).map(([k, n]) => opt(k, full(n, k)))}</optgroup>`)];
}
const available = (k) => { const p = M.applyMoves(S.val, S.moves); return k === "EF" ? p.cash : p.amounts[k] ?? 0; };
function amountFromRange() {
  const have = available($("mvDe").value);
  $("mvM").value = Math.round((have * Number($("mvR").value)) / 100);
  moveHint();
}
function moveHint() {
  const have = available($("mvDe").value), m = parse($("mvM").value) ?? 0;
  say("mvDisp", `${have > 0 ? M.num(Math.min(100, (m / have) * 100), 0) : 0}% de ${cash$(have)} disponibles${m > have + 1 ? ". El importe rebasa lo disponible: se usa todo" : ""}`);
}
const parse = M.typed, BADNUM = "No entiendo ese número. Escríbelo así: 5,800.50";
/** Something was typed in one of these fields and it is not a number. */
const unclear = (...ids) => ids.some((id) => $(id).value.trim() && parse($(id).value) === null);

function simulator() {
  segment("segS", "plazoS", S.simH);
  if (!S.val) return;
  draw("presets", PRESETS.map(([t], i) => h`<button class="chip" type="button" data-do="preset" data-i="${i}">${t}</button>`));
  const keys = S.val.rows.map((r) => r.k).join() + Object.keys(S.uni).length;
  if (simulator.keys !== keys) {
    simulator.keys = keys;
    draw("mvDe", options("EF", true, true)); draw("mvA", options("XLP", true));
    amountFromRange();
  } else moveHint();
  draw("movs", S.moves.length ? h`<ul class="list">${S.moves.map((m, i) => h`<li class="row"><span>${label(m.de)} <span class="soft">pasa a</span> ${label(m.a)}<br><b>${cash$(m.m)}</b></span><button class="ico" type="button" data-do="quitar" data-i="${i}" aria-label="Quitar movimiento"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></li>`)}</ul><button class="btn alt" type="button" data-do="limpiar" style="margin-top:12px">Quitar todos</button>` : "");
  const sim = simFor(S.simH);
  if (!sim) return draw("resultado", h`<h2>Resultado</h2><p class="soft">${S.err.z ? "No pude cargar la historia para calcular." : "Cargando la historia…"}</p>`);
  if (!S.moves.length) {
    const s = sim.stats(sim.run(S.amounts, S.val.cash)), w = Math.max(Math.abs(s.p5), Math.abs(s.p95)) * 1.04;
    draw("resultado", h`<h2>Como está hoy, al ${M.shortDate(sim.due)}</h2><p><b>${M.prob(s.loss)}</b> de probabilidad de perder.</p>${range(s, -w, w)}${outcome(s)}<p class="small soft">Elige una prueba lista o agrega un movimiento para comparar.</p>`);
    return draw("antes", "");
  }
  const c = M.compareMoves(sim, S.val, S.moves), a = c.before, b = c.after, w = Math.max(...[a, b].flatMap((s) => [Math.abs(s.p5), Math.abs(s.p95)])) * 1.04;
  const row = (t, x, y, f, cls = "") => h`<tr><td>${t}</td><td class="${cls}">${f(x)}</td><td class="${cls}">${f(y)}</td></tr>`, m = (x) => cash$(x, true);
  const dw = b.worst - a.worst, db = b.best - a.best;
  draw("resultado", h`<h2>Qué cambia, al ${M.shortDate(sim.due)}</h2>
    <div class="ba"><div><b>Como está hoy</b>${range(a, -w, w, false)}</div><div><b>Con el cambio</b>${range(b, -w, w)}</div></div>
    <table><thead><tr><th></th><th>Hoy</th><th>Con el cambio</th></tr></thead><tbody>
      ${row("Probabilidad de perder", a.loss, b.loss, M.prob)}${row("Resultado de en medio", a.median, b.median, m)}
      ${row("1 de cada 20: este o peor", a.p5, b.p5, m, "loss")}${row("1 de cada 20: este o mejor", a.p95, b.p95, m, "gain")}
      ${row("Promedio del 5% peor", a.worst, b.worst, m, "loss")}${row("Promedio del 5% mejor", a.best, b.best, m, "gain")}</tbody></table>
    <p>El caso malo ${dw >= 0 ? "mejora" : "empeora"} ${cash$(Math.abs(dw))} y el caso bueno ${db >= 0 ? "mejora" : "empeora"} ${cash$(Math.abs(db))}. El cambio le gana a no mover nada en ${M.outOf(c.beats)} casos (${M.prob(c.beats)}).</p>
    ${c.unknown.length ? h`<p class="small">Sin historia propia de ${c.unknown.map(short).join(", ")}: usé la del S&P 500 como aproximación.</p>` : ""}`);
  checklist(c, sim);
}

function checklist(c, sim) {
  const p = c.plan, total = Object.values(p.amounts).reduce((x, y) => x + y, 0) + p.cash;
  const share = (am, t) => Object.entries(am).filter(([k]) => isTech(k)).reduce((s, [, v]) => s + v, 0) / t;
  const big = Object.entries(p.amounts).sort((a, b) => b[1] - a[1])[0], ev = M.upcoming(S.docs.agenda, S.now).filter((e) => (e.t ? M.dateIn(Date.parse(e.t), M.NY) : e.f) <= sim.due && (!e.k || about(e).some((k) => p.amounts[k] || S.amounts[k])));
  const old = S.mk.open && S.val.newest && S.now - S.val.newest > 5 * 60e3, here = [...new Set(S.moves.flatMap((m) => [m.de, m.a]))].filter((k) => reference(k)), few = here.filter((k) => tradesHere(k)?.few);
  draw("antes", h`<h2>Antes de mover dinero de verdad</h2><ul class="list">
    <li><b>Comisión: ${cash$(p.cost)}</b><br><span class="small soft">0.29% por operación (0.25% más IVA). Ya está restada arriba.</span></li>
    <li><b>Impuesto: ${p.tax > 0 ? `hasta ${cash$(p.tax)}` : "sin ganancia que pagar"}</b><br><span class="small soft">${p.tax > 0 ? `Estimación: 10% de la ganancia de lo vendido (${cash$(p.gain, true)}), menos tus pérdidas del año. No está restado arriba.` : p.gain < -0.5 ? `Lo vendido lleva ${cash$(p.gain, true)}: esa pérdida compensa ganancias del mismo año.` : "No vendes nada con ganancia."}</span></li>
    ${here.length ? h`<li><b>Precio en México: compáralo con Nueva York en pesos</b><br><span class="small soft">${here.length > 4 ? `Son ${here.length} emisoras: toca cada una en Cartera para comparar el precio que te muestra GBM.` : `${here.map((k) => `${short(k)}, ${M.money(reference(k).p, false, 2)}`).join("; ")} por título.`}${few.length ? ` Se operan poco aquí: ${few.map((k) => `${short(k)}, ${tradesHere(k).days} de los últimos ${tradesHere(k).of} días`).join("; ")}.` : ""}</span>${(here.length > 4 ? few : here).map((k) => h`<br><button class="txt small" type="button" data-do="pos" data-k="${k}">Comparar ${short(k)}</button>`)}</li>` : ""}
    <li><b>Concentración: tecnología e IA pasan de ${M.pct(share(S.amounts, S.val.total), 0, false)} a ${M.pct(share(p.amounts, total), 0, false)} de tu cuenta</b><br><span class="small soft">${big ? `Tu posición más grande sería ${nameOf(big[0])}, con ${M.pct(big[1] / total, 0, false)}.` : "Quedarías todo en efectivo."}</span></li>
    <li><b>${ev.length ? `${ev.length} fechas antes del ${M.shortDate(sim.due)}` : "Sin fechas registradas en el plazo"}</b><br><span class="small soft">${ev.slice(0, 5).map((e) => `${M.when(e, S.now)}: ${M.stop(e.n)}`).join(" ")}</span></li>
    <li><b>${old ? "Los precios están atrasados: actualiza antes de decidir" : S.mk.open && S.mk.mxOff ? "La bolsa mexicana no opera hoy" : S.mk.open ? "La bolsa está abierta" : "La bolsa está cerrada"}</b><br><span class="small soft">El SIC opera con el horario de Nueva York y cierra en los feriados de México. Con la bolsa cerrada, tu orden espera a la apertura y el precio puede ser otro.</span></li>
    <li><b>Lo que este cálculo no sabe</b><br><span class="small soft">Usa ${sim.indep} periodos independientes desde 2008. Un evento sin precedente en esos años no está medido.</span></li></ul><p class="small soft">${END}</p>`);
}

// ---------- Cartera ----------
function portfolio() {
  const c = S.docs.cartera, v = S.val;
  if (!c || !v) return draw("posiciones", h`<p class="soft">${S.sure.cartera ? "Todavía no hay posiciones. Registra tu primera compra o manda tu captura de GBM al chat." : "Buscando tus datos guardados…"}</p>`);
  const day = c.act ? M.dateIn(Date.parse(c.act), M.zone) : null, old = day && S.now - Date.parse(c.act) > 7 * M.DAY;
  draw("vigencia", day ? (old ? h`<div class="note"><p><b>Tu registro es del ${M.shortDate(day)}.</b> Si compraste o vendiste después, anótalo: todos los números salen de aquí.</p><button class="btn alt" type="button" data-do="igual" style="margin-top:10px">Sigue igual</button></div>` : h`<p class="small soft">Registro del ${M.shortDate(day)}.</p>`) : "");
  draw("posiciones", h`<table><thead><tr><th>Emisora</th><th>Valor y peso</th><th>Ganancia</th></tr></thead><tbody>${[...v.rows].sort((a, b) => b.v - a.v).map((r) => h`<tr class="tap" data-do="pos" data-k="${r.k}"><td><button class="link" type="button" data-do="pos" data-k="${r.k}">${r.n}</button><small>${S.hide ? "" : `${M.num(r.q, Number.isInteger(r.q) ? 0 : 4)} `}${short(r.k)}</small></td><td>${cash$(r.v)}<small>${M.pct(r.w, 1, false)}${r.estimated ? ", costo" : ""}</small></td><td class="${tone(r.gain)}">${cash$(r.gain, true)}<small>${M.pct(r.gainPct)}</small></td></tr>`)}
    <tr><td><b>Efectivo</b><small>Reporto y saldo</small></td><td>${cash$(v.cash)}<small>${M.pct(v.cash / v.total, 1, false)}</small></td><td></td></tr>
    <tr><td><b>Total</b></td><td><b>${cash$(v.total)}</b></td><td class="${tone(v.gain)}"><b>${cash$(v.gain, true)}</b><small>${M.pct(v.gain / v.cost)} sobre lo invertido</small></td></tr></tbody></table>`);
  const gs = M.groups(v);
  draw("grupos", gs.map((g) => h`<div><span>${g.n}</span><i style="width:${((g.w / gs[0].w) * 100).toFixed(1)}%"></i><span>${M.pct(g.w, 0, false)}</span></div>`));
}

/** The account beside the same money in the market, since its first saved close. */
function rival() {
  const c = S.vs, sim = c && S.val.rows.length ? simFor("20") : null;
  $("rivalB").hidden = !c;
  if (!c) return;
  const gap = c.me - c.mix, share = Math.round(c.w * 100), day = (d) => M.shortDate(d, d.slice(0, 4) !== c.to.slice(0, 4)), far = sim?.apart(S.amounts, c.n), out = far && (gap < far[0] || gap > far[1]);
  const rows = [["Tu cuenta", "acciones y efectivo", c.me], ["Tu misma mezcla", `${share}% en el S&P 500 y ${100 - share}% en Cetes`, c.mix], ["Todo en el S&P 500", "en pesos y con dividendos", c.spy], ["Todo en Cetes", "a 28 días, renovados", c.cetes]];
  const lo = Math.min(0, ...rows.map((r) => r[2])), hi = Math.max(0, ...rows.map((r) => r[2])), wide = hi - lo || 1, zero = (-lo / wide) * 100;
  const bar = (x) => h`<span class="track" style="--cero:${zero.toFixed(1)}%"><i class="${x < 0 ? "neg" : ""}" style="${x < 0 ? "right" : "left"}:calc(${(x < 0 ? 100 - zero : zero).toFixed(1)}% + 1px);width:calc(${((Math.abs(x) / wide) * 100).toFixed(1)}% - 1px)"></i></span>`;
  // years until an advantage of 5 points a year stands out of chance: its sum grows with time, chance with the square root of time
  const years = far ? ((far[1] - far[0]) / 2 / S.val.inv / 0.05) ** 2 * (252 / c.n) : 0;
  draw("rival", h`<p><b>${Math.abs(gap) < 0.0005 * c.put ? "Vas igual" : gap > 0 ? "Sí" : "No"}, del ${day(c.from)} al ${day(c.to)}.</b> Tu cuenta quedó ${cash$(Math.abs(gap))} ${gap < 0 ? "abajo" : "arriba"} de tu misma mezcla puesta en el mercado.</p>
    <div class="vs">${rows.map(([n, t, x]) => h`<div><div class="row"><span><b>${n}</b><small>${t}</small></span><span class="n ${tone(Math.round(x))}">${cash$(x, true)}<small>${M.pct(x / c.put, 2)}</small></span></div>${bar(x)}</div>`)}</div>
    <p style="margin-top:16px">Contra todo en el S&P 500 vas ${cash$(c.me - c.spy, true)}: ${cash$(c.mix - c.spy, true)} por tener una parte en efectivo y ${cash$(gap, true)} por tus posiciones.</p>
    ${far ? h`<p>Por puro azar, en ${c.n} ${c.n > 1 ? "días" : "día"} de bolsa esa última parte queda entre ${cash$(far[0], true)} y ${cash$(far[1], true)} en 9 de cada 10 casos (estimación). La tuya ${out ? "está fuera: el azar solo da algo así 1 de cada 10 veces o menos" : "cabe ahí: todavía no dice si eliges mejor o peor que el índice"}.</p>` : ""}
    ${fold("rivalComo", "Cómo se calcula", h`<ul class="small" style="padding:0 0 12px 20px;display:grid;gap:8px">
      <li>Compara el primer cierre guardado de tu cuenta con el último. Lo que depositas o retiras entra en las cuatro el mismo día.</li>
      <li>A tu cuenta le sumo ${cash$(c.interest)} de intereses de tu efectivo, a la tasa de Cetes, y ${cash$(c.dividends)} de dividendos que todavía no están en tu saldo (estimación).</li>
      <li>El S&P 500 es su fondo SPY. Cetes usa la tasa de cada subasta de Banxico; la última, ${M.num(S.docs.fuentes.cetes.at(-1)[1], 2)}%. Las tres alternativas van sin comisiones ni impuestos.</li>
      ${far ? h`<li>Una ventaja real de 5 puntos al año tarda unos ${M.num(Math.max(1, years))} años en distinguirse del azar con posiciones como las tuyas.</li>` : ""}</ul>`)}`);
}

/** What each position risks for the same money. Its size hides it: a small one can be the riskiest. */
function risks() {
  const v = S.val, sim = v?.rows.length ? simFor("20") : null, list = sim ? sim.alone(Object.keys(S.amounts)) : [];
  $("riesgosB").hidden = !list.length;
  if (!list.length) return;
  const all = S.show.riesgos, past = S.docs.riesgo.solas, left = Object.keys(S.amounts).filter((k) => !sim.has(k)).map(nameOf);
  draw("riesgos", h`<p class="soft">Qué pasa con $100 en cada una, de hoy al ${M.shortDate(sim.due)}. Primero la que más pierde en sus casos malos.</p>
    <table style="margin-top:10px"><thead><tr><th>Posición</th><th>Prob. de perder</th><th>5% peor</th><th>5% mejor</th></tr></thead><tbody>${(all ? list : list.slice(0, 5)).map((x) => h`<tr class="tap" data-do="pos" data-k="${x.k}"><td><button class="link" type="button" data-do="pos" data-k="${x.k}">${nameOf(x.k)}</button><small>${M.pct(S.amounts[x.k] / v.total, 1, false)} de tu cuenta</small></td><td>${M.prob(x.loss)}</td><td class="loss">${M.money(x.worst, true)}</td><td class="gain">${M.money(x.best, true)}</td></tr>`)}</tbody></table>
    ${list.length > 5 ? h`<button class="btn alt wide" type="button" data-do="riesgos" style="margin-top:12px">${all ? "Ver solo las de más riesgo" : `Ver las ${list.length} posiciones`}</button>` : ""}
    <p class="small soft" style="margin-top:12px">Estimación de cada una sola, con su historia desde 2008 y la volatilidad de hoy. Los dos 5% son promedios de los casos peores y de los mejores.${past ? ` Probada en ${M.num(past.n)} casos desde ${past.desde.slice(0, 4)}: ${M.pct(past.abajo, 1, false)} terminó peor que su caso malo de 1 de cada 20 y ${M.pct(past.arriba, 1, false)} mejor que el bueno; lo esperado es 5% y 5%.` : ""} ${left.length ? `Sin historia para calcular: ${left.join(", ")}.` : "Toca una para ver cuánto pesa en tu cuenta completa."}</p>`);
}

/** Dividends of the account: owed, paid since the first day on record, and the next ones. */
function income() {
  const box = $("dividendosB"), today = M.dateIn(S.now, M.NY), soon = M.dateIn(S.now + 100 * M.DAY, M.NY);
  const past = S.divs.filter((x) => ["pendiente", "pagado", "incluido"].includes(x.state)), next = S.divs.filter((x) => (x.state === "anunciado" || x.state === "estimado") && x.ex <= soon).reverse();
  box.hidden = !past.length && !next.length;
  if (box.hidden) return;
  const sum = (state) => past.filter((x) => x.state === state).reduce((a, x) => a + (x.mxn ?? 0), 0), owed = sum("pendiente"), paid = sum("pagado"), all = S.show.dividendos, old = past.slice(0, all ? 40 : 5);
  const typed = M.cashDay(S.docs.cartera), guess = past.some((x) => x.guess), word = { incluido: (x) => `${x.pay ? `pagado el ${M.shortDate(x.pay)}` : "pagado"}, ya en tu efectivo`, pendiente: (x) => (x.pay ? `paga el ${M.shortDate(x.pay)}` : "pago por anunciar"), pagado: (x) => (x.pay ? `pagado el ${M.shortDate(x.pay)}` : "pagado"), anunciado: (x) => (x.pay ? `anunciado; paga el ${M.shortDate(x.pay)}` : "anunciado"), estimado: () => "fecha estimada" };
  const row = (x) => h`<tr class="tap" data-do="pos" data-k="${x.k}"><td><button class="link" type="button" data-do="pos" data-k="${x.k}">${x.n}</button><small>corte ${M.shortDate(x.ex)}; ${word[x.state](x)}${x.guess ? "; si ya la tenías" : ""}</small></td><td>${x.mxn > 0 ? cash$(x.mxn) : "–"}<small>${x.usd > 0 ? `${M.num(x.usd, x.usd < 0.1 ? 3 : 2)} USD por título` : "monto variable"}</small></td></tr>`;
  draw("dividendos", h`${past.length ? h`<p><b>${cash$(owed)} por cobrar</b>${paid ? h` y <b>${cash$(paid)} pagados</b> después de que anotaste tu efectivo${typed ? ` el ${M.shortDate(typed)}` : ""}` : ""}, antes de impuestos.</p>
    <p class="small soft">No están en tu total: cuando GBM los abone, actualiza tu efectivo aquí. Desde el día del corte, quien compra ya no recibe ese pago.${guess ? ` Los de corte anterior al ${M.shortDate(S.docs.cartera.desde)} suponen que ya tenías esos títulos.` : ""}</p>
    <table style="margin-top:10px"><tbody>${old.map(row)}</tbody></table>
    ${past.length > 5 ? h`<button class="btn alt wide" type="button" data-do="dividendos" style="margin-top:12px">${all ? "Ver menos" : `Ver los ${past.length}`}</button>` : ""}` : ""}
    ${next.length ? fold("divSiguen", `Los que siguen (${next.length})`, h`<table style="margin-bottom:10px"><tbody>${next.map(row)}</tbody></table>`) : ""}`);
}

function reconcile() {
  const v = S.val, el = $("concilia");
  if (!v) return draw(el, h`<h2>Compara con GBM</h2>`);
  if (!el.querySelector("form")) {
    draw(el, h`<h2>Compara con GBM</h2><p>GBM valúa con el último precio operado en México (SIC). Con esos precios, tus acciones valen <b id="sicTot"></b>.</p>
      <form id="cuadra"><label for="gbm">Valor de tus acciones que muestra GBM (MXN)</label><input id="gbm" inputmode="decimal" autocomplete="off" placeholder="Por ejemplo 25,000"><p id="cuadraTxt" class="small" style="margin-top:10px"></p></form><p class="small soft">¿Vas a operar una emisora? Tócala en Tus posiciones y compara ahí el precio que te muestra GBM.</p>`);
  }
  say("sicTot", cash$(v.sic));
  const g = parse($("gbm").value);
  if (!g) return say("cuadraTxt", `${v.sicN} de ${v.rows.length} posiciones tienen precio del SIC; las demás usan el precio de Nueva York por el dólar.`);
  const d = g - v.sic, p = d / v.sic;
  say("cuadraTxt", Math.abs(p) <= 0.01 ? `Cuadra: la diferencia es ${cash$(d, true)} (${M.pct(p, 2)}). Tu registro coincide con GBM.` : `Hay ${cash$(d, true)} de diferencia (${M.pct(p, 1)}). ${d > 0 ? "Falta registrar una compra" : "Falta registrar una venta"}, un movimiento quedó con otra cantidad, o GBM usa un precio más viejo.`);
}

function limits() {
  const u = { ...M.LIMITS, ...(S.docs.config?.umbrales ?? {}) };
  draw("limites", h`<p class="small">La aplicación los marca en Hoy y la sesión los usa para mandarte un aviso urgente.</p><table style="margin-top:10px"><tbody>
    <tr><td>Tu cuenta se mueve en un día</td><td>${M.num(u.cuenta, 1)}%</td></tr><tr><td>Una posición se mueve</td><td>${M.num(u.posicion, 1)}%</td></tr><tr><td>Los chips (SOX) se mueven</td><td>${M.num(u.sox, 1)}%</td></tr><tr><td>El dólar se mueve</td><td>${M.num(u.usd, 1)}%</td></tr><tr><td>VIX (miedo) llega a</td><td>${M.num(u.vix)}</td></tr>
    ${(u.niveles ?? []).map((l) => h`<tr><td>${l.n ?? l.k} ${l.dir === "arriba" ? "sube de" : "baja de"}</td><td>${M.num(l.v, l.v < 100 ? 2 : 0)}</td></tr>`)}</tbody></table><button class="btn alt" type="button" data-do="limites" style="margin-top:12px">Cambiar límites</button>`);
}

function sources() {
  const t = (x) => (x ? M.when({ t: typeof x === "number" ? new Date(x).toISOString() : x }, S.now) : "sin dato"), n = Object.values(S.live?.quotes ?? {}).filter((q) => q.p > 0).length;
  const doc = S.docs.fuentes, all = Object.keys(doc?.q ?? {}).map((k) => [k, proof(k)]).filter((x) => x[1]), two = all.filter(([, e]) => e.n > 1).length, against = all.filter(([, e]) => e.n < e.list.length), days = all.map((x) => x[1].d).sort(), hist = doc?.historia;
  const now = (S.val?.rows ?? []).map((r) => [r.k, M.liveProof(r.k, r.quote, S.check, S.val.fx)]).concat([[M.FX, M.liveProof(M.FX, S.quotes[M.FX], S.check, null)]]), gaps = (src) => now.flatMap(([, l]) => l.filter((x) => x.src === src).map((x) => Math.abs(x.gap)));
  const [fmp, sic] = [gaps("fmp"), gaps("sic")], said = [[fmp, "con FMP"], [sic, "con su precio en México"]].filter((x) => x[0].length).map(([g, l]) => `${g.length} ${l}, diferencia máxima ${M.pct(Math.max(...g), 2, false)}`);
  const row = (a, b, bad) => h`<tr><td>${a}</td><td class="${bad ? "loss" : ""}" style="max-width:190px">${b}</td></tr>`;
  const per = {};
  for (const [, e] of all) for (const x of e.list) { const p = (per[x.src] ??= { n: 0, ok: 0, gap: 0 }); p.n++; p.ok += x.ok; if (x.ok) p.gap = Math.max(p.gap, Math.abs(x.p / (x.at ?? e.c) - 1)); }
  draw("fuentes", h`<table><tbody>
    ${row(h`Precios en vivo <small>Google Finance, por tu hoja en Drive</small>`, S.err.hoja ? why(DRIVE, S.err.hoja) : S.live ? `${n} precios, ${M.ago(S.live.at, S.now)}` : "Conectando…", S.err.hoja)}
    ${row(h`Confirmación en vivo <small>FMP y el precio en México (SIC)</small>`, said.length ? h`${said.map((x) => h`${x}<br>`)}` : S.err.fmp ? why(FMP, S.err.fmp) : "Sin precios de la misma hora para comparar")}
    ${doc ? row(h`Cierre del ${M.shortDate(days.at(-1) ?? doc.t.slice(0, 10))} <small>Bolsas, bancos centrales y proveedores</small>`, `${two} de ${all.length} precios con dos o más fuentes que coinciden${against.length ? `; en ${against.length} alguna no coincide` : ""}`, against.some(([, e]) => e.n < 2)) : ""}
    ${hist ? row(h`Historia de 10 años <small>Yahoo contra Nasdaq y la Reserva Federal</small>`, `${M.num(hist.n)} cierres comparados, ${hist.malos} distintos`) : ""}
    ${S.docs.sic?.todas?.[0] ? row(h`Precio en México <small>Operaciones de ${S.docs.sic.dias} días contra Nueva York en los mismos cinco minutos</small>`, `${M.num(S.docs.sic.todas[0])}, hasta el ${M.shortDate(S.docs.sic.hasta)}`) : ""}
    ${row(h`Precios guardados <small>Los de la última revisión, ya confirmados</small>`, t(S.docs.cotiz?.t))}
    ${row(h`Riesgo y simulador <small>Historia desde 2008 y opciones</small>`, t(S.docs.riesgo?.t))}
    ${row(h`Pronósticos de índices`, t(S.docs.pronosticos?.t))}
    ${doc?.cetes?.length ? row(h`Tasa de Cetes a 28 días <small>Subasta semanal de Banxico</small>`, `${M.num(doc.cetes.at(-1)[1], 2)}%, colocados el ${M.shortDate(doc.cetes.at(-1)[0])}`) : ""}
    ${row(h`Tu cartera <small>${S.docs.cartera?.origen === "app" ? "Registrada aquí" : `Tomada de ${S.docs.cartera?.origen ?? "–"}`}</small>`, t(S.docs.cartera?.act))}
    ${row(h`Pedidos a la sesión <small>Despiertan a Claude para un análisis completo</small>`, S.err.sesion ? why(SESSION, S.err.sesion) : S.rang ? `Enviado, ${M.ago(S.rang, S.now)}` : S.docs.config?.despertador ? "Listo para usarse" : "Sin configurar", S.err.sesion)}
    ${row(h`Avisos al teléfono <small>Los manda la sesión de Claude</small>`, S.docs.alertas?.items?.[0] ? `Último: ${low(S.docs.alertas.items[0].t)}` : "9:40 AM y 10:40 PM")}</tbody></table>
    ${all.length ? fold("porFuente", "Qué dice cada fuente del último cierre", h`<table style="margin-bottom:10px"><thead><tr><th>Fuente</th><th>Precios</th><th>Coinciden</th><th>Mayor diferencia</th></tr></thead><tbody>${Object.entries(per).sort((a, b) => b[1].n - a[1].n).map(([src, p]) => h`<tr><td>${M.SOURCES[src] ?? src}</td><td>${p.n}</td><td class="${p.ok < p.n ? "loss" : ""}">${p.ok}</td><td>${M.pct(p.gap, 2, false)}</td></tr>`)}</tbody></table>
      <p class="small soft" style="padding-bottom:12px">Coinciden si se separan menos de 0.3%. Manda la mayoría; en volatilidad manda el dato oficial. Los bancos centrales fijan el dólar a otra hora y se comparan con el mercado a esa misma hora.${against.length ? ` No coinciden todas en: ${against.slice(0, 6).map(([k]) => nameOf(k)).join(", ")}.` : ""}</p>`) : ""}
    <p class="small soft" style="margin-top:10px">EE. UU. llega sin retraso, México con 20 minutos y el VIX con unos 15. La aplicación se actualiza cada minuto mientras está abierta.</p>
    <div class="btns" style="margin-top:12px"><button class="btn alt" type="button" data-do="permitir">Probar conexiones</button></div>`);
  const ops = S.docs.operaciones?.items ?? [];
  draw("cambios", ops.length ? h`<ul class="list small">${ops.slice(0, 8).map((o, i) => h`<li class="row"><span>${S.hide ? o.tipo : o.txt}<br><span class="soft">${M.when({ t: o.t }, S.now)}</span></span>${i === 0 ? h`<button class="btn alt" type="button" data-do="deshacer" style="min-height:44px;padding:6px 12px">Deshacer</button>` : ""}</li>`)}</ul>` : h`<p class="small soft">Todavía no registras cambios aquí.</p>`);
}

const VIEW = {
  hoy: [hero, connection, watch, movers, month, news, board, notice, calendar],
  pronostico: [odds, gauges, scenarios, record, backtest, forecasts],
  mesa: [asks, meeting, ideas],
  simular: [simulator],
  cartera: [portfolio, rival, risks, income, reconcile, limits, sources],
};

/** One answer per symbol: an index uses the odds that are logged and scored (Pronóstico tab), the rest the simulator's. */
function outlook(k, H) {
  const x = S.docs.pronosticos?.indices.find((i) => i.k === k && String(i.h) === H), l = S.docs.riesgo?.h?.[H]?.local?.[k];
  return x?.p5 !== undefined ? { bajo: x.p["0"].p, p5: x.p5, p50: x.p50, p95: x.p95, vence: x.vence, base: x.base } : l ? { ...l, vence: S.docs.riesgo.h[H].vence } : null;
}

/** The sources behind a price: now, and at the last close that a session checked. */
function proofs(k) {
  const q = S.quotes[k], e = proof(k), live = M.liveProof(k, q, S.check, S.val?.fx), dec = (p) => (p >= 10000 ? 0 : k === M.FX || k === "^TNX" ? 3 : 2);
  if (!e && !live.length) return "";
  const row = (src, p, gap, ok, note) => h`<tr><td>${M.SOURCES[src] ?? src}${note ? h`<small>${note}</small>` : ""}</td><td>${M.num(p, dec(p))}</td><td class="${ok ? "" : "loss"}">${Math.abs(gap) < 0.00005 ? "igual" : M.pct(gap, 2)}</td></tr>`;
  const verdict = !e ? "" : e.n > 1 && e.n === e.list.length ? `${e.n} fuentes coinciden en el cierre del ${M.shortDate(e.d)}.` : e.n > 1 ? `${e.n} de ${e.list.length} fuentes coinciden en el cierre del ${M.shortDate(e.d)}.` : e.list.length > 1 ? `Las fuentes no coinciden en el cierre del ${M.shortDate(e.d)}.` : `El cierre del ${M.shortDate(e.d)} tiene una sola fuente por ahora.`;
  const before = e && e.n < 2 ? S.docs.fuentes.q[k][1] : null; // the Fed's copies arrive a day later
  return h`<div><h3>Quién confirma el precio</h3>${verdict ? h`<p class="${e.n > 1 ? "" : "err"}" style="margin-top:4px">${verdict}</p>` : ""}
    <table style="margin-top:8px"><thead><tr><th>Fuente</th><th>Precio</th><th>Diferencia</th></tr></thead><tbody>
    ${live.map((x) => row(x.src, x.p, x.gap, x.ok, `${M.clock(x.t)}, contra el precio de Google${x.src === "sic" ? " y ya en dólares" : ""}`))}
    ${(e?.list ?? []).map((x) => row(x.src, x.p, x.p / (x.at ?? e.c) - 1, x.ok, x.at ? `a otra hora, cuando el mercado daba ${M.num(x.at, dec(x.at))}` : null))}</tbody></table>
    ${before && Object.keys(before[2]).length > 1 ? h`<p class="small soft" style="margin-top:8px">El del ${M.shortDate(before[0])} (${M.num(before[1], 2)}) sí lo confirman ${Object.keys(before[2]).map((x) => M.SOURCES[x] ?? x).join(" y ")}.</p>` : ""}</div>`;
}
/** New York's price in pesos, what an order in Mexico is measured against. With the market closed, the share and the dollar of the close. */
function reference(k) {
  const q = S.quotes[k], fx = (S.mk.open ? S.val : S.day)?.fx;
  return S.uni[k]?.sic && q?.p > 0 && fx > 0 ? { p: q.p * fx, t: q.t, fx } : null;
}
/** How a share trades in Mexico, as mexico.py measured it: {days, of, usual}. */
function tradesHere(k) {
  const s = S.docs.sic, x = s?.k?.[k];
  return s ? { days: x?.[1] ? x[0] : null, of: s.dias, own: x?.slice(1), few: x?.[1] > 0 && x[0] < 0.8 * s.dias } : null;
}
const ASK = "Escribe el precio antes de operar y lo comparo con Nueva York en este momento.";
/** The same share in Mexico, with a box for the price that GBM shows at that moment. */
function mexico(k) {
  const ref = reference(k), q = S.quotes[k], x = tradesHere(k), s = S.docs.sic, at0 = (t) => M.when({ t: new Date(t ?? S.now).toISOString() }, S.now);
  if (!ref) return "";
  const mine = x?.own?.[0] >= 60, p = (v) => `${(Math.ceil(v * 1000 - 1e-9) / 10).toFixed(1)}%`; // "a menos de": rounded up
  return h`<div><h3>Precio en México</h3><table style="margin-top:8px"><tbody>
    <tr><td>Nueva York en pesos <small>${at0(ref.t)}, dólar en ${M.num(ref.fx, 2)}</small></td><td>${M.money(ref.p, false, 2)}</td></tr>
    ${q.sic > 0 && q.sicT ? h`<tr><td>Última operación en México <small>${at0(q.sicT)}; con ella te valúa GBM</small></td><td>${M.money(q.sic, false, 2)}</td></tr>` : ""}</tbody></table>
    <form id="precio" data-k="${k}" style="margin-top:14px"><div class="two" style="align-items:end"><div><label for="pxM">Precio que ves en GBM</label><input id="pxM" inputmode="decimal" autocomplete="off" placeholder="En pesos"></div><div><label for="pxN">Títulos, si quieres</label><input id="pxN" inputmode="decimal" autocomplete="off"></div></div><p class="small" id="pxTxt" role="status" style="margin-top:10px">${ASK}</p></form>
    ${x ? h`<p class="small soft" style="margin-top:8px">${x.days === x.of ? "Se opera en México todos los días. " : x.days ? `Hubo operaciones en México en ${x.days} de los últimos ${x.of} días de bolsa. ` : ""}${mine ? "" : "En todo el SIC, "}19 de cada 20 operaciones quedaron a menos de ${p((mine ? x.own : s.todas)[2])} de Nueva York${s.apertura?.[2] ? `; en la primera media hora del día${mine ? ", contando todo el SIC" : ""}, a menos de ${p(s.apertura[2])}` : ""}.</p>` : ""}</div>`;
}
function priceHint() {
  const k = $("precio").dataset.k, ref = reference(k), x = M.offer(parse($("pxM").value), ref?.p, tradesHere(k)?.own, S.docs.sic?.todas), n = parse($("pxN").value);
  if (!x) return draw("pxTxt", unclear("pxM") ? h`<span class="err">${BADNUM}</span>` : ASK);
  const up = x.gap > 0, size = Math.abs(x.gap), each = M.money(Math.abs(x.each), false, 2), whose = x.mine ? "de esta emisora en México" : "en México";
  const old = S.mk.open && ref.t && S.now - ref.t > 5 * 60e3 ? ` Mi precio de Nueva York es de ${M.ago(ref.t, S.now)}: actualiza antes de comparar.` : S.mk.open ? "" : " La bolsa está cerrada: comparo con su último precio.";
  if (size < 0.0005) return draw("pxTxt", h`<b>Es casi igual al de Nueva York.</b>${old}`);
  const often = x.over === null ? "" : x.over >= 0.01 ? ` Pasa de 1.5% en ${Math.round(x.over * 100)} de cada 100 operaciones ${whose}.` : x.over > 0 ? ` Pasa de 1.5% en ${Math.max(1, Math.round(x.over * 1000))} de cada 1,000 operaciones ${whose}.` : ` En ${S.docs.sic.dias} días de bolsa no vi ninguna operación ${whose} a más de 1.5%.`;
  const usual = { normal: x.p95 === null ? "." : ", dentro de lo usual.", alto: `, más que 19 de cada 20 operaciones ${whose}.`, raro: `.${often}`, error: ". Revisa que sea la misma emisora y que el precio esté en pesos." }[x.level];
  const money = x.level === "error" ? "" : ` Son ${each} por título: ${up ? "los paga de más quien compra y los recibe quien vende" : "los ahorra quien compra y los deja de recibir quien vende"}.${n > 0 ? ` Por ${M.num(n, Number.isInteger(n) ? 0 : 4)} ${n === 1 ? "título" : "títulos"}, ${M.money(Math.abs(x.each) * n, false, 2)}.` : ""}`;
  draw("pxTxt", h`<b class="${x.level === "raro" || x.level === "error" ? "loss" : ""}">Está ${M.pct(size, size < 0.01 ? 2 : 1, false)} ${up ? "arriba" : "abajo"} de Nueva York</b>${usual}${money}${old}`);
}
/** Last dividends of a symbol and the next one. */
function payouts(k) {
  const all = (S.docs.dividendos?.d?.[k] ?? []).map(M.payout), rows = all.slice(0, 4), g = S.docs.dividendos?.sig?.[k], today = M.dateIn(S.now, M.NY);
  if (!rows.length) return "";
  const year = all.filter((x) => x.ex <= today && Date.parse(x.ex) > S.now - 366 * M.DAY).reduce((a, x) => a + x.usd, 0), q = S.quotes[k];
  return h`<div><h3>Dividendos</h3>${year && q?.p > 0 ? h`<p class="small soft">En un año, ${M.num(year, 2)} dólares por título: ${M.pct(year / q.p, 1, false)} de su precio, antes de impuestos.</p>` : ""}
    <table style="margin-top:8px"><thead><tr><th>Corte</th><th>Pago</th><th>Por título</th></tr></thead><tbody>${rows.map((x) => h`<tr><td>${M.shortDate(x.ex, true)}<small>${x.ex > today ? "anunciado" : x.ok > 1 ? `${x.ok} fuentes` : "una fuente"}</small></td><td>${x.pay ? M.shortDate(x.pay) : "–"}</td><td>${M.num(x.usd, x.usd < 0.1 ? 3 : 2)} USD</td></tr>`)}</tbody></table>
    ${g ? h`<p class="small soft" style="margin-top:8px">Siguiente corte: cerca del ${M.shortDate(g[0], true)}, según sus fechas del año pasado.</p>` : ""}</div>`;
}
/** Headlines and official filings of a symbol, gathered by the last session. */
function stories(k) {
  const d = S.titulares, news = d?.k?.[k] ?? [], sec = d?.sec?.[k] ?? [], outlets = new Set(news.map((x) => x[1])).size;
  if (!d || (!news.length && !sec.length)) return "";
  return h`<div><h3>Noticias y reportes oficiales</h3><p class="small soft">${news.length ? `${outlets === 1 ? "Un solo medio: tómalo como no confirmado" : `${outlets} medios distintos`}. ` : ""}Reunidas ${low(d.t)}.</p><ul class="list small" style="margin-top:8px">
    ${sec.slice(0, 3).map((x) => h`<li>${link(x[3], M.cap(x[2]))} <span class="tag">oficial</span><br><span class="soft">${x[0]} ante la SEC, ${M.shortDate(x[1])}</span></li>`)}
    ${news.slice(0, 5).map((x) => h`<li>${link(x[2], x[0])}<br><span class="soft">${x[1]}${x[3] ? `, ${low(x[3])}` : ""}${x[4] === "en" ? ", en inglés" : ""}</span></li>`)}</ul></div>`;
}

// ---------- Sheets (dialogs) ----------
function sheet(title, body) {
  drawn.delete($("hojaIn"));
  draw("hojaIn", h`<div class="hd"><h2 id="hojaT">${title}</h2><button class="ico" type="button" data-do="cerrar" aria-label="Cerrar"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>${body}`);
  const d = $("hoja");
  if (!d.open) d.showModal();
  $("hojaIn").scrollTop = 0;
}
const closeSheet = () => { if ($("hoja").open) $("hoja").close(); };
$("hoja").addEventListener("close", () => { S.search?.abort(); S.detail = null; });

async function detail(k) {
  const mine = (S.detail = {}); // another sheet may open while the history loads
  const q = S.quotes[k], u = S.uni[k] ?? {}, r = S.val?.rows.find((x) => x.k === k), day = S.day?.rows.find((x) => x.k === k), usd = M.isUsd(k) && !k.startsWith("^") && !k.endsWith(".KS") && k !== M.FX;
  const cur = k.startsWith("^") || k === M.FX ? "" : k.endsWith(".MX") ? " MXN" : k.endsWith(".KS") ? " wones" : " USD", dec = 2;
  const prev = k === M.FX ? S.fxPrev ?? q?.prev : q?.prev, ch = q?.p > 0 && prev > 0 ? q.p / prev - 1 : null, bad = M.doubt(k, q, S.check, S.saved, proof(k));
  const risk = (H) => { const x = outlook(k, H), b = x?.base ?? q?.p; return x && q?.p > 0 ? h`<tr><td>${H === "20" ? "En 1 mes" : "En 6 meses"} <small>al ${M.shortDate(x.vence)}</small></td><td>${M.prob(x.bajo)}</td><td>${M.num(b * (1 + x.p5), b >= 1000 ? 0 : 2)}<small>${M.pct(x.p5, 0)}</small></td><td>${M.num(b * (1 + x.p95), b >= 1000 ? 0 : 2)}<small>${M.pct(x.p95, 0)}</small></td></tr>` : ""; };
  const sim = simFor("20"), tail = r && sim ? sim.tails(S.amounts, S.val.cash)[k] : null, ev = S.agenda.items.filter((e) => about(e).includes(k) && M.upcoming({ items: [e] }, S.now).length)[0];
  const logged = (S.docs.historial?.items ?? []).filter((x) => x.k === k && x.o === undefined).slice(0, 4), news = S.sample !== null && k !== "^VIX";
  sheet(nameOf(k), h`<div class="stack">
    <div><p class="soft small">${short(k)}${u.g ? `, ${u.g.split(":")[0]}` : ""}</p><p style="font-size:40px;font-weight:800;letter-spacing:-.035em;line-height:1.1">${q?.p > 0 ? M.num(q.p, dec) : "Sin precio"}<span style="font-size:16px;font-weight:500;letter-spacing:0">${cur}</span></p>
      <p class="${tone(ch)}"><b>${M.pct(ch, 2)}</b> ${q?.t && M.dateIn(q.t, q.zone ?? M.NY) === S.mk.day ? dayWord() : q?.t ? `el ${M.weekday(M.dateIn(q.t, q.zone ?? M.NY))}` : ""}</p>
      <p class="small soft">${q?.src === "sesión" ? "Guardado por la última sesión" : "Google Finance"}, ${q?.t ? low(q.t) : "sin hora"}${q?.lag >= 10 ? `, con ${q.lag} min de retraso` : ""}.${proof(k)?.n > 1 ? ` ${proof(k).n} fuentes confirman el cierre del ${M.shortDate(proof(k).d)}.` : ""}</p>
      ${bad ? h`<p class="err small">Ojo: ${bad}.</p>` : ""}</div>
    <div><div class="spark" id="serie"></div><p class="small soft" id="serieTxt">Cargando el último año…</p></div>
    ${r ? h`<div><h3>Tu posición</h3><table style="margin-top:8px"><tbody>
      <tr><td>${S.hide ? "•••" : M.num(r.q, Number.isInteger(r.q) ? 0 : 4)} ${r.q === 1 && !S.hide ? "título" : "títulos"}</td><td>${cash$(r.v)}<small>${M.pct(r.w, 1, false)} de tu cuenta</small></td></tr>
      <tr><td>Efecto ${dayWord()}</td><td class="${tone(day.d)}">${cash$(day.d, true)}<small>precio ${cash$(day.dp, true)}, dólar ${cash$(day.df, true)}</small></td></tr>
      ${r.div ? h`<tr><td>Dividendo por cobrar <small>${M.num(r.div.usd, 2)} dólares por título que el precio ya no incluye</small></td><td class="gain">${cash$(r.div.mxn, true)}<small>con él, ${M.pct(r.div.pct, 2)} ${dayWord()}</small></td></tr>` : ""}
      <tr><td>Costo promedio</td><td>${cash$(r.q ? r.c / r.q : 0, false, 2)}<small>por título, en pesos</small></td></tr>
      <tr><td>Ganancia <small>sin dividendos</small></td><td class="${tone(r.gain)}">${cash$(r.gain, true)}<small>${M.pct(r.gainPct)}</small></td></tr>
      ${tail ? h`<tr><td>En el 5% peor de tu mes</td><td class="${tone(tail.worst)}">${cash$(tail.worst, true)}</td></tr><tr><td>En el 5% mejor de tu mes</td><td class="${tone(tail.best)}">${cash$(tail.best, true)}</td></tr>` : ""}</tbody></table></div>` : ""}
    ${mexico(k)}
    ${outlook(k, "20") ? h`<div><h3>Qué tan probable es</h3><table style="margin-top:8px"><thead><tr><th>Plazo</th><th>Termina abajo</th><th>1 de cada 20: este o peor</th><th>1 de cada 20: este o mejor</th></tr></thead><tbody>${risk("20")}${risk("125")}</tbody></table><p class="small soft">${outlook(k, "20").base ? `Estimación desde ${M.num(outlook(k, "20").base, 0)}, la misma de la pestaña Pronóstico.` : `Estimación con la misma ganancia esperada para todas las acciones.${usd ? " Es el precio en dólares: en pesos también cuenta el tipo de cambio." : ""}`}</p></div>` : ""}
    ${proofs(k)}
    ${payouts(k)}
    ${ev ? h`<div><h3>Próxima fecha</h3><p>${M.when(ev, S.now)}: ${M.stop(ev.n)}${ev.conf === false ? " Fecha estimada." : ""}</p></div>` : ""}
    ${logged.length ? h`<div><h3>Pronósticos registrados</h3><ul class="list small">${logged.map((x) => { const l = M.standing(x, S.quotes); return h`<li>${x.c}<br><span class="soft">${x.p !== undefined ? M.prob(x.p) : "rango"}; ${l ? `va ${M.pct(l.ret)}` : "sin precio"}; vence ${M.shortDate(x.v)}</span></li>`; })}</ul></div>` : ""}
    <div id="historias" hidden></div>
    ${news ? h`<div><button class="btn wide" type="button" data-do="porque" data-k="${k}">¿Por qué se mueve hoy?</button><div id="porque" class="md" style="margin-top:12px"></div></div>` : ""}
    ${r ? h`<div class="btns"><button class="btn alt" type="button" data-do="compra" data-k="${k}">Registrar compra</button><button class="btn alt" type="button" data-do="venta" data-k="${k}">Registrar venta</button><button class="btn alt" type="button" data-do="simVenta" data-k="${k}">Simular venta</button><button class="btn alt" type="button" data-do="corregir" data-k="${k}">Corregir</button></div>` : ""}</div>`);
  const load = (name) => (S[name] || !S.db ? null : (S[`${name}…`] ??= S.db.doc(`mercado/${name}`).get().then((d) => { S[name] = d.exists ? d.data() : null; }).catch(() => {}).finally(() => { S[`${name}…`] = null; })));
  Promise.resolve(load("titulares")).then(() => { const el = $("historias"), x = stories(k); if (el && S.detail === mine && x) { el.hidden = false; draw(el, x); } });
  await load("series");
  const el = $("serie"), cap = $("serieTxt"), s = S.series?.s?.[k];
  if (!el || S.detail !== mine) return;
  const pts = s ? s.map((y, i) => ({ y, l: M.shortDate(S.series.fechas[i], true) })).filter((p) => p.y !== null) : [];
  if (q?.p > 0 && pts.length) pts.push({ y: q.p, l: "ahora" });
  if (pts.length < 2) { el.remove(); cap.textContent = "Sin historia guardada para la gráfica."; return; }
  const ys = pts.map((p) => p.y);
  line(el, pts, cap, `Último año: de ${M.num(Math.min(...ys), 2)} a ${M.num(Math.max(...ys), 2)}${cur}`, (p) => `${M.cap(p.l)}: ${M.num(p.y, 2)}${cur}`, 120);
}

async function whyMoves(k) {
  const out = $("porque"), q = S.quotes[k], ch = q?.prev > 0 ? q.p / q.prev - 1 : null;
  if (!S.sample) return draw(out, h`<p class="err">${whySample({ code: "sin_sample" })}</p>`);
  S.search?.abort();
  const ctl = (S.search = new AbortController());
  draw(out, h`<p class="soft">Buscando noticias…</p>`);
  const prompt = `Hoy es ${S.mk.day} (mercado de Nueva York). ${nameOf(k)} (${short(k)}) se mueve ${M.pct(ch, 1)} en la sesión. Busca en la web la causa en noticias de las últimas 48 horas.
Responde en español sencillo, en 130 palabras como máximo, con este orden:
1. La causa que citan las fuentes, con el nombre del medio y su hora. Etiquétala "explicación citada por la prensa".
2. Si es noticia propia de la empresa o un movimiento de todo su sector, con el dato que lo muestra.
3. Qué podría desmentir esa explicación.
Reglas: si no encuentras una causa publicada, escribe "No encontré una causa publicada" y no inventes. No des recomendaciones de compra o venta. No uses adjetivos que suavicen o dramaticen.`;
  try {
    const lim = await S.sample.limits().catch(() => null), web = Boolean(lim?.webSearch);
    const r = await S.sample(prompt, { ...(web ? { webSearch: true } : {}), signal: ctl.signal, cache: false, onText: ({ text }) => draw(out, md(text)) });
    const src = (r.sources ?? []).filter((s) => /^https?:\/\//.test(s.url)).slice(0, 6);
    draw(out, h`${md(r.text)}${src.length ? h`<p class="small soft">Fuentes: ${src.map((s, i) => h`${i ? ", " : ""}<a href="${s.url}" target="_blank" rel="noopener noreferrer">${s.title || s.url}</a>`)}</p>` : h`<p class="small err">Sin fuentes: esta vista no pudo buscar en la web. Tómalo como no confirmado.</p>`}`);
  } catch (e) { if (e?.code !== "cancelled") draw(out, h`<p class="err">${whySample(e)}</p>`); }
}

// ---------- Changing the portfolio ----------
const ref = (name) => S.db.doc(`data/users/${S.uid}/${name}`);
/** ap: pesos that came in from outside with the change (or out, when negative). They are not a gain, so the comparison with the market
 * puts them in the alternatives too. */
async function savePortfolio(next, tipo, txt, op, ap) {
  const prev = S.docs.cartera, ops = S.docs.operaciones ?? { items: [] };
  if (!S.db || !S.uid) throw new Error("Esta vista no puede guardar. Abre la aplicación en claude.ai.");
  if (!S.sure.cartera || !S.sure.operaciones) throw new Error("Todavía confirmo tus datos guardados. Intenta en unos segundos.");
  const today = M.dateIn(Date.now(), M.zone), efe = M.cashDay(prev) ?? today, antes = { posiciones: prev?.posiciones ?? [], efectivo: prev?.efectivo ?? 0, efe };
  await ref("operaciones").set({ items: [{ t: new Date().toISOString(), tipo, txt, antes, ...(op ? { op } : {}), ...(ap ? { ap: M.round(ap, 2) } : {}) }, ...ops.items].slice(0, 40) });
  try { await ref("cartera").set({ efe, ...next, act: new Date().toISOString(), origen: "app" }); }
  catch (e) { await ref("operaciones").set({ items: ops.items }).catch(() => {}); throw e; }
}
async function undo() {
  const [o, ...rest] = S.docs.operaciones?.items ?? [];
  if (!o || S.saving) return;
  S.saving = true;
  try {
    await ref("cartera").set({ ...S.docs.cartera, ...o.antes, act: new Date().toISOString(), origen: "app" });
    await ref("operaciones").set({ items: rest });
    toast("Listo: volviste al registro anterior.");
  } catch (e) { toast(storeError(e)); }
  S.saving = false;
}
/** Runs one save at a time and keeps the button off meanwhile: a second tap must not register the trade twice. */
async function once(form, save) {
  const b = form.querySelector("[type=submit]");
  if (S.saving) return;
  S.saving = b.disabled = true;
  try { await save(); } finally { S.saving = b.disabled = false; }
}
const storeError = (e) => (e instanceof Error && !e.code ? e.message : e?.code === "quota_exceeded" ? "No hay espacio para guardar más datos." : "No se guardó: la conexión falló. Tus datos siguen como estaban.");
let toastTimer = 0;
function toast(text, action) {
  const el = $("toast");
  drawn.delete(el);
  draw(el, h`<span>${text}</span>${action ? h`<button type="button" data-do="${action[0]}">${action[1]}</button>` : ""}`);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 9000 : 5000);
}
const empty = { posiciones: [], efectivo: 0 };
/** What cash earns a year, in percent: Cetes at 28 days, from the last session's calculation. */
const rate = () => S.docs.riesgo?.cetes ?? S.docs.cartera?.tasa ?? null;

function tradeForm(tipo, k) {
  const buy = tipo === "compra", first = k ?? S.val?.rows[0]?.k ?? "SPY";
  sheet(buy ? "Registrar una compra" : "Registrar una venta", h`<form id="opera" data-tipo="${tipo}"><p class="small soft">Anota lo que ya hiciste en GBM. Esto no manda ninguna orden.</p>
    <div class="field"><label for="opK">Emisora</label><select id="opK">${options(first, false, !buy)}${buy ? h`<option value="otra">Otra emisora…</option>` : ""}</select></div>
    <div class="field" id="opOtra" hidden><label for="opT">Clave en Nueva York</label><input id="opT" autocapitalize="characters" autocomplete="off" maxlength="12" placeholder="Por ejemplo META"></div>
    <div class="two"><div><label for="opQ">Títulos</label><input id="opQ" inputmode="decimal" autocomplete="off"></div><div><label for="opM">${buy ? "Total pagado" : "Total recibido"} (MXN)</label><input id="opM" inputmode="decimal" autocomplete="off"></div></div>
    <p class="small soft" id="opSug" style="margin-top:8px"></p><div class="field"><label for="opF">Día de la operación</label><input id="opF" type="date" value="${S.mk.day}" max="${M.dateIn(S.now, M.zone)}"></div><div class="note" id="opVer" style="margin-top:14px">Escribe los títulos y el total con comisión, como aparece en GBM.</div>
    <p class="err small" id="opErr" role="alert" style="margin-top:10px"></p><button class="btn wide" type="submit" style="margin-top:12px">Guardar ${tipo}</button></form>`);
  tradeHint();
}
function tradeOp() {
  const tipo = $("opera").dataset.tipo, sel = $("opK").value, k = sel === "otra" ? $("opT").value.trim().toUpperCase().replace(/[^A-Z0-9.^=-]/g, "") : sel;
  return { tipo, k, n: S.uni[k]?.n ?? k, g: S.uni[k]?.gr ?? "Otros", q: parse($("opQ").value), mxn: parse($("opM").value), f: $("opF").value || S.mk.day };
}
function tradeHint() {
  const op = tradeOp(), q = S.quotes[op.k], f = M.isUsd(op.k) ? S.val?.fx : 1, ref = reference(op.k), px = ref?.p ?? (q?.p > 0 && f ? q.p * f : q?.sic > 0 ? q.sic : null); // Mexico's last trade can be days old
  $("opOtra").hidden = $("opK").value !== "otra";
  say("opSug", px ? `${ref ? "Nueva York equivale a" : "Precio de referencia:"} ${M.money(px, false, 2)} por título${op.q ? `, ${M.money(op.q * px * (op.tipo === "compra" ? 1 + M.FEE : 1 - M.FEE), false, 2)} por ${op.q} con comisión` : ""}.` : op.k ? "Sin precio en vivo: la sesión la agrega a la hoja en su próxima revisión." : "");
  say("opErr", "");
  if (!op.q || !op.mxn || !op.k) return;
  try {
    const c = M.trade(S.docs.cartera ?? empty, op), p = c.posiciones.find((x) => x.k === op.k);
    draw("opVer", h`Quedarías con <b>${M.num(p?.q ?? 0, Number.isInteger(p?.q ?? 0) ? 0 : 4)} ${short(op.k)}</b>${p ? ` a ${M.money(p.c / p.q, false, 2)} de costo promedio` : ""} y <b>${M.money(c.efectivo)}</b> en efectivo.${px && Math.abs(op.mxn / op.q / px - 1) > 0.1 ? h`<br><span class="err">Ojo: son ${M.money(op.mxn / op.q, false, 2)} por título, lejos del precio de referencia. Revisa las cantidades.</span>` : ""}`);
  } catch (e) { say("opErr", e.message); }
}
async function submitTrade() {
  const op = tradeOp();
  if (!op.k) return say("opErr", "Escribe la clave de la emisora.");
  if (!op.q || !op.mxn) return say("opErr", unclear("opQ", "opM") ? BADNUM : "Escribe los títulos y el total en pesos.");
  if (op.f > M.dateIn(Date.now(), M.zone)) return say("opErr", "El día de la operación está en el futuro.");
  try {
    const next = M.trade(S.docs.cartera ?? empty, op);
    await savePortfolio(next, op.tipo, `${op.tipo === "compra" ? "Compra" : "Venta"} de ${op.q} ${short(op.k)} por ${M.money(op.mxn, false, 2)}`, { tipo: op.tipo, k: op.k, n: op.n, q: op.q, mxn: op.mxn, f: op.f });
    closeSheet();
    if (!S.uni[op.k]) sendRequest(`Agregar ${op.k} a la hoja de precios y al cálculo de riesgo.`, false).catch(() => {});
    toast(`${op.tipo === "compra" ? "Compra" : "Venta"} guardada.`, ["deshacer", "Deshacer"]);
  } catch (e) { say("opErr", storeError(e)); }
}
function cashForm() {
  sheet("Tu efectivo", h`<form id="efectivoF"><p class="small soft">Suma tu saldo disponible y lo que tengas en reporto o Cetes dentro de GBM.${S.val?.cash && rate() ? ` A la tasa de Cetes, ${rate()}% anual, rinde cerca de ${M.money((S.val.cash * rate()) / 36000)} al día: actualízalo de vez en cuando.` : ""} Si compraste o vendiste acciones, usa Registrar compra o venta.</p><div class="field"><label for="efM">Efectivo total (MXN)</label><input id="efM" inputmode="decimal" autocomplete="off" value="${S.docs.cartera?.efectivo ?? ""}"></div><div class="field" id="efCambio" hidden><label for="efD" id="efDl"></label><input id="efD" inputmode="decimal" autocomplete="off"><p class="small soft" id="efDt" style="margin-top:8px"></p></div><p class="err small" id="efErr" role="alert"></p><button class="btn wide" type="submit" style="margin-top:12px">Guardar efectivo</button></form>`);
}
/** What changed in the cash and how much of it came from outside, once the interest and the dividends since it was last typed are out. */
function moved(m) {
  const c = S.docs.cartera, d = m - (c?.efectivo ?? 0), from = M.cashDay(c), r = rate();
  const own = (c?.efectivo && from && r ? (c.efectivo * r * Math.max(0, (S.now - Date.parse(`${from}T12:00:00Z`)) / M.DAY)) / 36000 : 0) + S.divs.filter((x) => x.state === "pagado").reduce((a, x) => a + (x.mxn ?? 0), 0);
  return { d, guess: M.deposit(d, own, Math.max(100, 0.001 * (S.val?.total ?? 0))) };
}
function cashHint() {
  const m = parse($("efM").value), x = m === null ? null : moved(m), box = $("efCambio"), el = $("efD");
  box.hidden = !S.docs.cartera || !x || Math.abs(x.d) < 0.5;
  say("efErr", "");
  if (box.hidden) return null;
  if (!el.dataset.typed) el.value = Math.abs(x.guess);
  const out = x.d < 0, t = parse(el.value), ap = t === null ? null : out ? -t : t;
  say("efDl", `De ese cambio, ${out ? "retiraste" : "depositaste"} (MXN)`);
  const rest = ap === null ? 0 : x.d - ap, what = `cuentan como ${rest > 0 ? "intereses y dividendos" : "comisiones o cargos"}`;
  say("efDt", ap === null ? "Escribe 0 si no metiste ni sacaste dinero." : [ap && `Tu ${out ? "retiro" : "depósito"} no cuenta como ${out ? "pérdida" : "ganancia"}.`, Math.abs(rest) >= 0.5 && `${ap ? "Los otros" : "Los"} ${M.money(rest, true)} ${what}.`].filter(Boolean).join(" "));
  return ap;
}
function fixForm(k) {
  const p = S.docs.cartera.posiciones.find((x) => x.k === k);
  sheet(`Corregir ${p.n}`, h`<form id="corrige" data-k="${k}"><p class="small soft">Usa esto para arreglar un error de captura. Tu efectivo no cambia. Con 0 títulos se quita la posición.</p><div class="two field"><div><label for="coQ">Títulos</label><input id="coQ" inputmode="decimal" value="${p.q}"></div><div><label for="coC">Costo total (MXN)</label><input id="coC" inputmode="decimal" value="${p.c}"></div></div><p class="err small" id="coErr" role="alert"></p><button class="btn wide" type="submit" style="margin-top:12px">Guardar corrección</button></form>`);
}
function limitsForm() {
  const u = { ...M.LIMITS, ...(S.docs.config?.umbrales ?? {}) }, f = (id, t, v) => h`<div><label for="${id}">${t}</label><input id="${id}" inputmode="decimal" value="${v}"></div>`;
  sheet("Tus límites de aviso", h`<form id="limitesF"><div class="two field">${f("uCuenta", "Tu cuenta (%)", u.cuenta)}${f("uPosicion", "Una posición (%)", u.posicion)}${f("uSox", "Chips, SOX (%)", u.sox)}${f("uUsd", "Dólar (%)", u.usd)}${f("uVix", "VIX", u.vix)}</div>
    <h3 style="margin-top:22px">Niveles de precio</h3>${u.niveles.length ? h`<p class="small soft">Deja uno vacío para quitarlo.</p>` : ""}<div id="niveles">${u.niveles.map((l, i) => h`<div class="two field mid"><label for="nv${i}">${l.n ?? l.k} ${l.dir === "arriba" ? "sube de" : "baja de"}</label><input id="nv${i}" inputmode="decimal" value="${l.v}"></div>`)}</div>
    <h3 style="margin-top:22px">Agregar un nivel</h3><div class="field" style="margin-top:8px"><label for="nK">Índice o emisora</label><select id="nK">${["^NDX", "^SOX", "^GSPC", M.FX, "GLD"].map((k) => h`<option value="${k}">${nameOf(k)}</option>`)}<optgroup label="Tus posiciones">${(S.val?.rows ?? []).map((r) => h`<option value="${r.k}">${r.n}</option>`)}</optgroup></select></div>
    <div class="two field"><div><label for="nD">Avisar si</label><select id="nD"><option value="abajo">baja de</option><option value="arriba">sube de</option></select></div><div><label for="nV">Precio</label><input id="nV" inputmode="decimal" autocomplete="off"></div></div><p class="small soft" id="nT" style="margin-top:8px"></p>
    <p class="err small" id="uErr" role="alert"></p><button class="btn wide" type="submit" style="margin-top:12px">Guardar límites</button></form>`);
  levelHint();
}
/** Today's price beside the new level, in the unit the level is compared with. */
function levelHint() {
  const k = $("nK").value, q = S.quotes[k], unit = k.startsWith("^") ? " puntos" : k === M.FX || k.endsWith(".MX") ? " pesos" : " dólares";
  say("nT", q?.p > 0 ? `Hoy está en ${M.num(q.p, 2)}${unit}.` : "Sin precio en vivo.");
}

// ---------- Asking the desk ----------
const RULES = `Eres una mesa de análisis que atiende a una sola persona que invierte desde México por GBM (SIC), en pesos. No eres su asesor: das información, no recomendaciones.
Reglas que no se rompen:
- La primera línea contesta la pregunta con un número (probabilidad, importe o porcentaje) y su plazo.
- Toda cifra de la cartera, de precios o de simulación sale de los DATOS o de las herramientas. Si un dato falta, dilo. No inventes noticias, fechas ni precios.
- Si das el peor caso, da el mejor caso del mismo tipo, en pesos.
- Etiqueta cada afirmación como (dato), (estimación) o (interpretación).
- Busca el error en tu propia conclusión y escribe en una línea qué la haría falsa.
- No digas que compre o que venda. Para cada opción da: probabilidad de perder, resultado de en medio, 1 de cada 20 peor y 1 de cada 20 mejor.
- No suavices, no animes, no dramatices. Nada de "tranquilo", "por suerte", "lo bueno es". No uses "probable" o "podría" sin un número al lado.
- Español sencillo, sin tecnicismos sin explicar. Máximo 190 palabras. Sin emojis.
- La última línea es: "${END}"`;
function context() {
  const v = S.val, r = (x) => Math.round(x), sim = simFor("20"), s = sim ? sim.stats(sim.run(S.amounts, v.cash)) : null;
  return JSON.stringify({
    ahora: `${M.dateIn(S.now, M.zone)} ${M.clock(S.now)}`, bolsa: S.mk.open ? (S.mk.mxOff ? "Nueva York abierta; la mexicana no opera hoy, así que no se puede operar en el SIC" : "abierta") : `cerrada; los cambios son de la sesión del ${S.mk.day}`, precios: S.live ? `en vivo, ${M.clock(v.newest)}` : "guardados por la última sesión",
    cuenta: { total: r(v.total), invertido: r(v.inv), efectivo: r(v.cash), tasa_efectivo_anual_pct: rate(), cambio_sesion: r(S.day.d), cambio_sesion_pct: +(S.day.dPct * 100).toFixed(2), despues_del_cierre_por_el_dolar: r(v.total - S.day.total), dolar: v.fx },
    posiciones: v.rows.map((x, i) => ({ clave: x.k, nombre: x.n, sector: x.g, valor: r(x.v), peso_pct: +(x.w * 100).toFixed(1), cambio_pct: x.dPct === null ? null : +(x.dPct * 100).toFixed(1), efecto_mxn: r(S.day.rows[i].d), ganancia_mxn: r(x.gain), nueva_york_en_pesos_por_titulo: reference(x.k) ? +reference(x.k).p.toFixed(2) : undefined, dias_con_operaciones_en_mexico: tradesHere(x.k)?.days ? `${tradesHere(x.k).days} de ${tradesHere(x.k).of}` : undefined })),
    riesgo_un_mes: s ? { vence: sim.due, prob_perder: +s.loss.toFixed(2), en_medio: r(s.median), uno_de_20_peor: r(s.p5), uno_de_20_mejor: r(s.p95), promedio_5pct_peor: r(s.worst), promedio_5pct_mejor: r(s.best) } : null,
    aporte_de_cada_posicion_al_5pct_peor_y_mejor_de_la_cuenta: sim ? Object.fromEntries(Object.entries(sim.tails(S.amounts, v.cash)).map(([k, t]) => [k, [r(t.worst), r(t.best)]])) : null,
    cada_posicion_sola_en_un_mes_por_cada_100_pesos: sim ? Object.fromEntries(sim.alone(Object.keys(S.amounts)).map((x) => [x.k, { prob_perder: +x.loss.toFixed(2), en_medio: +x.median.toFixed(1), uno_de_20_peor: r(x.p5), uno_de_20_mejor: r(x.p95), promedio_5pct_peor: r(x.worst), promedio_5pct_mejor: r(x.best) }])) : null,
    contra_el_mercado_en_pesos: S.vs ? { desde: S.vs.from, hasta: S.vs.to, dias_de_bolsa: S.vs.n, dinero_puesto: r(S.vs.put), tu_cuenta: r(S.vs.me), misma_mezcla_en_sp500_y_cetes: r(S.vs.mix), parte_en_sp500_de_esa_mezcla_pct: Math.round(S.vs.w * 100), todo_en_sp500: r(S.vs.spy), todo_en_cetes: r(S.vs.cetes), diferencia_por_puro_azar_en_9_de_10_casos: sim && v.rows.length ? sim.apart(S.amounts, S.vs.n).map(r) : null } : null,
    indices: (S.docs.pronosticos?.indices ?? []).map((x) => ({ indice: x.n, vence: x.vence, base: x.base, prob_abajo: x.p["0"].p, prob_cae_5: x.p["-5"].p, prob_cae_10: x.p["-10"].p, prob_sube_5: x.p["5"].p, prob_sube_10: x.p["10"].p })),
    fechas: M.upcoming(S.agenda, S.now, 24 * 35).slice(0, 14).map((e) => `${M.when(e, S.now)}: ${e.n}${e.conf === false ? " (estimada)" : ""}`),
    junta: S.docs.mesa ? { fecha: S.docs.mesa.t, resumen: S.docs.mesa.resumen, a_favor_de_caida: S.docs.mesa.baja?.map((p) => p.x), a_favor_de_subida: S.docs.mesa.sube?.map((p) => p.x), que_la_cambiaria: S.docs.mesa.invalida?.map((p) => p.x) } : null,
    historial: S.docs.historial ? { brier: S.docs.historial.brier, calificados: S.docs.historial.n } : null,
    fuentes: (() => { const c = confirmed(); return { precios_con_dos_o_mas_fuentes: `${c.n} de ${c.of}`, cierre: c.d ?? null, sin_confirmar: c.alone }; })(),
    dividendos_antes_de_impuestos: S.divs.slice(0, 16).map((x) => ({ emisora: x.n, corte: x.ex, pago: x.pay, usd_por_titulo: x.usd, mxn: x.mxn === null ? null : r(x.mxn), estado: x.state })),
    termometro: (S.docs.termometro?.items ?? []).map((x) => ({ indicador: x.n, valor: x.v, mas_alto_que_pct_de_su_historia: x.q === null ? null : Math.round(x.q * 100), fuente: x.s, fecha: x.d })),
    noticias: (S.docs.noticias?.items ?? []).slice(0, 8).map((x) => ({ que: x.x, medios: (x.m ?? []).map((m) => m.n) })),
  });
}
const TOOLS = [
  { name: "simular", description: "Simula mover dinero en la cuenta y devuelve antes y después (probabilidad de perder, en medio, 1 de cada 20 peor y mejor, promedios del 5% peor y mejor), comisión e impuesto estimado, en pesos. 'EF' es efectivo. Usa claves como NVDA, SPY, XLP.",
    inputSchema: { type: "object", properties: { movimientos: { type: "array", items: { type: "object", properties: { de: { type: "string" }, a: { type: "string" }, mxn: { type: "number" } }, required: ["de", "a", "mxn"] } }, plazo: { type: "string", enum: ["1 mes", "6 meses"] } }, required: ["movimientos"] },
    async execute(i) {
      const H = String(i.plazo ?? "").startsWith("6") ? "125" : "20";
      if (!S.z[H]) await loadZ(H);
      const sim = simFor(H);
      if (!sim) throw new Error("La historia todavía no carga.");
      const mv = (Array.isArray(i.movimientos) ? i.movimientos : []).slice(0, 20).map((m) => ({ de: String(m.de).toUpperCase(), a: String(m.a).toUpperCase(), m: Number(m.mxn) })), c = M.compareMoves(sim, S.val, mv);
      const f = (s) => ({ prob_perder: +s.loss.toFixed(3), en_medio: Math.round(s.median), uno_de_20_peor: Math.round(s.p5), uno_de_20_mejor: Math.round(s.p95), promedio_5pct_peor: Math.round(s.worst), promedio_5pct_mejor: Math.round(s.best) });
      return { vence: sim.due, hoy: f(c.before), con_el_cambio: f(c.after), le_gana_a_no_mover: +c.beats.toFixed(2), comision: Math.round(c.plan.cost), impuesto_estimado: Math.round(c.plan.tax), aplicados: c.plan.applied.map((m) => ({ ...m, m: Math.round(m.m) })), sin_historia_propia: c.unknown };
    } },
  { name: "cotizacion", description: "Precio, cambio del día, hora y probabilidades a 1 y 6 meses de una clave (por ejemplo NVDA, SPY, ^SOX, MXN=X).",
    inputSchema: { type: "object", properties: { clave: { type: "string" } }, required: ["clave"] },
    execute(i) {
      const k = String(i.clave).toUpperCase(), q = S.quotes[k];
      if (!(q?.p > 0)) throw new Error(`Sin precio de ${k}.`);
      return { clave: k, nombre: nameOf(k), precio: q.p, moneda: k.endsWith(".MX") ? "MXN" : "USD o puntos", cambio_pct: q.prev ? +((q.p / q.prev - 1) * 100).toFixed(2) : null, hora: M.clock(q.t), un_mes: outlook(k, "20"), seis_meses: outlook(k, "125") };
    } },
];

async function quickAnswer(q) {
  if (!S.val) return;
  if (!S.sample) { S.quick = { q, err: whySample({ code: "sin_sample" }) }; return update(); }
  const ctl = new AbortController();
  S.quick = { q, ctl, text: "", step: "Pensando…" };
  update();
  try {
    const lim = await S.sample.limits().catch(() => null), tools = lim?.tools ? TOOLS.map((t) => ({ ...t, execute: (...a) => { if (S.quick) S.quick.step = t.name === "simular" ? "Simulando el cambio…" : "Revisando el precio…"; update(); return t.execute(...a); } })) : null;
    const r = await S.sample([{ role: "user", content: `${RULES}\n\nDATOS (JSON):\n${context()}` }, { role: "user", content: `Pregunta: ${q}` }], { signal: ctl.signal, ...(tools ? { tools } : { cache: false }), onText: ({ text }) => { if (S.quick) { S.quick.text = text; update(); } } });
    const doc = { t: new Date().toISOString(), tr: new Date().toISOString(), tipo: "rápida", estado: "listo", q, r: r.text + (r.truncated ? "\n\n(La respuesta se cortó; pide menos a la vez.)" : "") };
    try { await S.db.collection(`data/users/${S.uid}/buzon/pedidos`).add(doc); S.quick = null; } catch { S.quick = { q, text: doc.r }; }
  } catch (e) {
    S.quick = e?.code === "cancelled" ? (e.text ? { q, text: e.text } : null) : { q, err: whySample(e) };
  }
  update();
}

/** Leaves a request for the analysis session and wakes it. The request is saved first, so nothing is lost if waking fails. */
async function sendRequest(q, announce = true) {
  if (!S.db || !S.uid) throw new Error("Esta vista no puede guardar tu pregunta. Escríbela en el chat.");
  const doc = await S.db.collection(`data/users/${S.uid}/buzon/pedidos`).add({ t: new Date().toISOString(), tipo: "completo", estado: "enviado", q });
  const id = S.docs.config?.despertador;
  let ok = false;
  if (id && S.mcp) {
    try { await S.mcp.callTool(SESSION, "fire_trigger", { trigger_id: id, text: `Pedido ${doc.id} en el buzón de la aplicación.` }, { cache: false }); ok = true; S.err.sesion = null; S.rang = Date.now(); }
    catch (e) { S.err.sesion = e?.code ?? "upstream_error"; }
  }
  if (!ok) await doc.update({ estado: "guardado" }).catch(() => {});
  if (announce) toast(ok ? "Enviado. La respuesta aparecerá aquí." : "Quedó guardada. La sesión la contesta en su próxima revisión.");
}

// ---------- Actions ----------
function go(tab, push = true) {
  if (!TABS.includes(tab)) tab = "hoy";
  S.tab = tab;
  for (const t of TABS) $(`t-${t}`).hidden = t !== tab;
  for (const b of document.querySelectorAll("nav button")) { if (b.dataset.tab === tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
  if (push) { window.scrollTo(0, 0); store.set("tab", tab); try { history.replaceState(null, "", `#${tab}`); } catch { /* the address is a convenience */ } }
  update();
}
async function allow() {
  delete S.err.fmpOff;
  S.err.hoja = null;
  feed.fails = 0;
  try {
    const p = await use("permissions"), names = [`mcp:${DRIVE}`, `mcp:${FMP}`];
    if (p) { const st = await p.request(names); if (st[names[0]] === "denied") await p.manage().catch(() => {}); }
  } catch { /* the first call asks on its own */ }
  await pull();
  verify(true);
}
const ACTIONS = {
  tab: (d) => { closeSheet(); go(d.tab); },
  act: () => (S.err.hoja && !RETRY.has(S.err.hoja) ? allow() : pull()),
  permitir: allow,
  ojo: () => { S.hide = !S.hide; store.set("ocultar", S.hide); eye(); update(); },
  fechas: () => { S.show.agenda = !S.show.agenda; update(); },
  todos: () => { S.show.movio = !S.show.movio; update(); },
  termo: () => { S.show.termo = !S.show.termo; update(); },
  noticias: () => { S.show.noticias = !S.show.noticias; update(); },
  dividendos: () => { S.show.dividendos = !S.show.dividendos; update(); },
  riesgos: () => { S.show.riesgos = !S.show.riesgos; update(); },
  verFuentes: () => { closeSheet(); S.show.porFuente = true; go("cartera"); requestAnimationFrame(() => requestAnimationFrame(() => $("fuentes").closest("div.stack-s").scrollIntoView({ block: "start" }))); },
  z: () => { S.err.z = null; loadZ(S.tab === "simular" ? S.simH : "20"); },
  pos: (d) => detail(d.k),
  cerrar: closeSheet,
  plazo: (d) => { S.H = d.h; update(); },
  plazoS: (d) => { S.simH = d.h; update(); },
  lista: (d) => { S.show.lista = d.v; S.show.n = 12; update(); },
  mas: () => { S.show.n += 20; update(); },
  ejemplo: (d) => { $("q").value = d.q; $("q").focus(); },
  parar: () => S.quick?.ctl?.abort(),
  borrarP: async (d) => { try { await S.db.doc(`data/users/${S.uid}/buzon/pedidos/${d.id}`).delete(); } catch (e) { toast(storeError(e)); } },
  preset: (d) => { S.moves = S.val ? PRESETS[d.i][1]().filter((m) => m.m > 0) : []; update(); amountFromRange(); if (!S.moves.length) toast("No tienes posiciones de ese tipo."); else $("resultado").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth", block: "start" }); },
  quitar: (d) => { S.moves.splice(Number(d.i), 1); update(); amountFromRange(); },
  limpiar: () => { S.moves = []; update(); amountFromRange(); },
  compra: (d) => tradeForm("compra", d.k),
  venta: (d) => (S.val?.rows.length ? tradeForm("venta", d.k) : toast("No tienes posiciones registradas.")),
  efectivo: cashForm,
  corregir: (d) => fixForm(d.k),
  limites: limitsForm,
  deshacer: undo,
  igual: async () => { try { await ref("cartera").update({ act: new Date().toISOString(), efe: M.cashDay(S.docs.cartera) ?? M.dateIn(Date.now(), M.zone) }); toast("Listo: tu registro queda al día."); } catch (e) { toast(storeError(e)); } },
  porque: (d) => whyMoves(d.k),
  simVenta: (d) => { closeSheet(); const r = S.val.rows.find((x) => x.k === d.k); S.moves = [{ de: d.k, a: "EF", m: r.v }]; go("simular"); },
};
function eye() {
  const b = $("ojo");
  b.setAttribute("aria-pressed", String(S.hide));
  b.setAttribute("aria-label", S.hide ? "Mostrar importes" : "Ocultar importes");
  b.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.600-6.500 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12Z"/><circle cx="12" cy="12" r="2.800"/>${S.hide ? '<path d="M4 20 20 4"/>' : ""}</svg>`;
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-do]");
  if (e.target === $("hoja")) return closeSheet();
  if (el) { const r = ACTIONS[el.dataset.do]?.(el.dataset); if (r?.catch) r.catch((x) => { console.error(x); toast("Algo falló. Intenta otra vez."); }); }
});
document.addEventListener("toggle", (e) => { const k = e.target.dataset?.det; if (k) S.show[k] = e.target.open; }, true);
document.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id === "mvR") amountFromRange();
  else if (id === "mvM") { const have = available($("mvDe").value), m = parse(e.target.value); $("mvR").value = have > 0 && m !== null ? Math.min(100, (m / have) * 100) : 0; moveHint(); }
  else if (id === "gbm") reconcile();
  else if (id === "efM") cashHint();
  else if (id === "efD") { e.target.dataset.typed = "1"; cashHint(); }
  else if (e.target.closest("#opera")) tradeHint();
  else if (e.target.closest("#precio")) priceHint();
  else if (id === "q") store.set("borrador", e.target.value);
});
document.addEventListener("change", (e) => {
  if (e.target.id === "mvDe") amountFromRange();
  else if (e.target.id === "nK") levelHint();
  else if (e.target.id === "filtro") { S.show.filtro = e.target.value; S.show.n = 12; update(); }
  else if (e.target.closest("#opera")) tradeHint();
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === "pregunta") {
    const q = $("q").value.trim(), kind = e.submitter?.value ?? "rapida";
    if (q.length < 4) return toast("Escribe tu pregunta primero.");
    if (kind === "rapida" && S.quick?.ctl) return toast("Espera a que termine la respuesta en curso.");
    const done = () => { $("q").value = ""; store.set("borrador", ""); };
    if (kind === "rapida") { done(); return quickAnswer(q); }
    const b = $("qCompleta");
    b.disabled = true;
    try { await sendRequest(q); done(); } catch (x) { toast(storeError(x)); }
    b.disabled = false;
  } else if (f.id === "mover") {
    const de = $("mvDe").value, a = $("mvA").value, m = parse($("mvM").value);
    if (de === a) return toast("Elige un destino distinto.");
    if (!m) return toast(unclear("mvM") ? BADNUM : "Escribe cuánto dinero mover.");
    const have = available(de);
    if (have < 1) return toast("Ya no queda dinero ahí.");
    S.moves.push({ de, a, m: Math.min(m, have) });
    update();
    amountFromRange();
  } else if (f.id === "opera") once(f, submitTrade);
  else if (f.id === "efectivoF") {
    const m = parse($("efM").value);
    if (m === null) return say("efErr", unclear("efM") ? BADNUM : "Escribe un importe en pesos.");
    const ap = cashHint();
    if (!$("efCambio").hidden && ap === null) return say("efErr", unclear("efD") ? BADNUM : "Escribe cuánto depositaste o retiraste; 0 si nada.");
    once(f, async () => { try { await savePortfolio({ ...(S.docs.cartera ?? empty), efectivo: m, efe: M.dateIn(Date.now(), M.zone) }, "efectivo", `Efectivo: ${M.money(m, false, 2)}${ap ? `, con ${ap > 0 ? "depósito" : "retiro"} de ${M.money(Math.abs(ap), false, 2)}` : ""}`, null, ap); closeSheet(); toast("Efectivo guardado.", ["deshacer", "Deshacer"]); } catch (x) { say("efErr", storeError(x)); } });
  } else if (f.id === "corrige") {
    const q = parse($("coQ").value), c = parse($("coC").value), k = f.dataset.k;
    if (q === null || c === null) return say("coErr", unclear("coQ", "coC") ? BADNUM : "Escribe los títulos y el costo.");
    const next = { ...S.docs.cartera, posiciones: S.docs.cartera.posiciones.map((p) => (p.k === k ? { ...p, q, c } : p)).filter((p) => p.q > 0) };
    const now = S.val?.rows.find((r) => r.k === k), ap = now?.q > 0 ? (q - now.q) * (now.v / now.q) : 0; // units that were always there, or never, are not a gain or a loss
    once(f, async () => { try { await savePortfolio(next, "corrección", `Corrección de ${short(k)}: ${q} títulos, costo ${M.money(c, false, 2)}`, null, ap); closeSheet(); toast("Corrección guardada.", ["deshacer", "Deshacer"]); } catch (x) { say("coErr", storeError(x)); } });
  } else if (f.id === "limitesF") {
    const u = { ...M.LIMITS, ...(S.docs.config?.umbrales ?? {}) }, v = (id) => parse($(id).value);
    const next = { cuenta: v("uCuenta"), posicion: v("uPosicion"), sox: v("uSox"), usd: v("uUsd"), vix: v("uVix"), niveles: u.niveles.map((l, i) => ({ ...l, v: v(`nv${i}`) })).filter((l) => l.v > 0) };
    if (unclear("uCuenta", "uPosicion", "uSox", "uUsd", "uVix", "nV", ...u.niveles.map((l, i) => `nv${i}`))) return say("uErr", BADNUM); // an unreadable level must not be taken for an empty one
    if (Object.values(next).some((x) => x === null || x === 0)) return say("uErr", "Los cinco límites deben ser mayores que cero.");
    if ($("nV").value.trim()) {
      const k = $("nK").value, dir = $("nD").value, at0 = parse($("nV").value), p = S.quotes[k]?.p;
      if (!at0) return say("uErr", "Escribe el precio del nivel nuevo.");
      if (p > 0 && (dir === "arriba" ? p >= at0 : p <= at0)) return say("uErr", `${nameOf(k)} ya está ${dir === "arriba" ? "arriba" : "abajo"} de ${M.num(at0, 2)}: hoy vale ${M.num(p, 2)}.`);
      next.niveles.push({ k, n: nameOf(k), v: at0, dir });
    }
    once(f, async () => { try { await ref("config").update({ umbrales: next }); closeSheet(); toast("Límites guardados."); } catch (x) { say("uErr", storeError(x)); } });
  }
});
document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(feed.timer); else { update(); if (Date.now() - feed.last > 45e3 && !(S.err.hoja && !RETRY.has(S.err.hoja))) pull(); else plan(); } });
addEventListener("hashchange", () => { const t = location.hash.slice(1); if (TABS.includes(t) && t !== S.tab) go(t, false); });
new ResizeObserver(() => { if (S.now) for (const f of S.tab === "hoy" ? [hero] : []) guard(f); }).observe($("linea"));

// ---------- Start ----------
const use = async (name) => { try { return (await window.claude?.use?.(name)) ?? null; } catch { return null; } };

function listen(name, ref0, then) {
  ref0.onSnapshot((s) => {
    S.docs[name] = s.exists ? s.data() : S.docs[name] && s.metadata?.fromCache ? S.docs[name] : null;
    if (!s.metadata?.fromCache) S.sure[name] = true;
    then?.();
    update();
  }, (e) => { S.err[`doc.${name}`] = e?.code ?? "unavailable"; if (name === "cartera") S.err.db = true; update(); });
}
async function boot() {
  eye();
  let tab = "hoy";
  try { tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : store.get("tab", "hoy"); } catch { /* start on Hoy */ }
  $("q").value = store.get("borrador", "") || "";
  go(tab, false);
  getJson("universo.json").then((u) => { S.uni = u.simbolos; update(); }).catch(() => { S.err.uni = true; });
  setInterval(() => { if (!document.hidden) { S.now = Date.now(); guard(header); } }, 10e3);
  setInterval(() => { if (!document.hidden) update(); }, 60e3);
  use("mcp").then(async (m) => {
    S.mcp = m;
    if (m) {
      try {
        const p = await use("permissions"), names = [`mcp:${DRIVE}`, `mcp:${FMP}`];
        if (p && (await p.state(names[0])) === "prompt") await p.request(names);
      } catch { /* the first call asks on its own */ }
    }
    pull();
  });
  use("sample").then((s) => { S.sample = s; });
  const [db, user] = await Promise.all([use("db"), use("user")]);
  S.uid = user ? await user.id().catch(() => null) : null;
  if (!db || !S.uid) { S.err.db = true; return update(); }
  S.db = db;
  setTimeout(() => { if (!S.docs.cartera) { S.slow = true; update(); } }, 10e3);
  const mine = `data/users/${S.uid}/`;
  listen("cartera", db.doc(`${mine}cartera`));
  listen("cotiz", db.doc(`${mine}cotiz`), () => { S.saved = M.readSaved(S.docs.cotiz); });
  listen("cierres", db.doc(`${mine}cierres`));
  listen("config", db.doc(`${mine}config`), () => { if (!feed.last) pull(); });
  listen("riesgo", db.doc("mercado/riesgo"), () => { S.sim = {}; loadZ("20"); });
  listen("pronosticos", db.doc("mercado/pronosticos"));
  listen("agenda", db.doc("mercado/agenda"));
  listen("fuentes", db.doc("mercado/fuentes"));
  listen("termometro", db.doc("mercado/termometro"));
  listen("noticias", db.doc("mercado/noticias"));
  listen("dividendos", db.doc("mercado/dividendos"));
  listen("alertas", db.doc(`${mine}alertas`));
  listen("operaciones", db.doc(`${mine}operaciones`));
  listen("mesa", db.doc(`${mine}mesa`));
  listen("historial", db.doc("mercado/historial"));
  listen("ideas", db.doc("mercado/ideas"));
  listen("sic", db.doc("mercado/sic"));
  db.collection(`${mine}buzon/pedidos`).orderBy("t", "desc").limit(20).onSnapshot((s) => { S.asks = s.docs.map((d) => ({ ...d.data(), id: d.id })); update(); }, () => {});
}
boot();
}
