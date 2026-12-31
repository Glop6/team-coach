// =====================================================================
//  Cambio 57: Coverage (calendario del equipo), tarjetas de Inicio, "Mi equipo" y lead de la semana
//  Todos leen; solo el admin y quienes asignan (public.asignadores) cargan y editan. Lo decide la base (40_coverage.sql).
//  La carga del Excel está en coverage_carga.js y la vista para el cliente, en coverage_cliente.js.
// =====================================================================
import { h } from "preact";
import { useState, useEffect, useMemo } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, getLang, fmtDate, today, Modal, Avatar, Empty, Busy } from "./app.js";
import { sumar, diaSemana, lunesDe } from "./coverage_archivo.js";
import { CargaCoverage, CargaDailies } from "./coverage_carga.js";
import { areaTxt, SIN_CAPACIDAD } from "./areas_archivo.js";
import { Prioridades, AvisoPrioridades, filaDe } from "./areas.js";

const html = htm.bind(h);
export const DAILIES = { lp: "LP Build + Postings", ss: "Site Services" };
// Cambio 58: orden de las áreas en la capacidad
export const CAPACIDAD = ["lp", "ss", "post", "sne", "sonic", "seo", "design", "ops", "audit"];
export const proyectoTxt = (k) => (k === "seo" ? "SEO" : areaTxt(k));

const loc = () => (getLang() === "en" ? "en-US" : "es-BO");
const fecha = (d, o) => new Date(d + "T12:00:00").toLocaleDateString(loc(), o);
const mayus = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const mesTxt = (m) => mayus(fecha(m + "-01", { month: "long", year: "numeric" }));
export const diaTxt = (d) => mayus(fecha(d, { weekday: "long", day: "numeric", month: "long" }));
const diaCorto = (d) => mayus(fecha(d, { weekday: "short", day: "numeric", month: "short" }));
export const sumarMes = (m, n) => { const [y, x] = m.split("-").map(Number); return new Date(Date.UTC(y, x - 1 + n, 1)).toISOString().slice(0, 7); };
export function habilesDe(mes) {
  const out = [];
  for (let d = mes + "-01"; d.startsWith(mes); d = sumar(d, 1)) if (diaSemana(d) < 5) out.push(d);
  return out;
}

/** Cambio 63: días a los que una persona puede mover un feriado: hábiles del mismo mes, antes o después, desde hoy, sin otro feriado,
 *  PTO ni coverage. Misma regla que privado.dias_para_feriado (SQL 46), que es la que manda. */
export function diasParaFeriado(cov, id, original) {
  const ix = cov?.available ? indice(cov) : null, hoy = today();
  const otro = (d) => { const f = ix?.feriadoDe(id, d); return f && (f.original ?? f.day) !== original; };
  return habilesDe(original.slice(0, 7)).filter((d) => d >= hoy && d !== original && !otro(d) && !ix?.enCoverage(id, d) && !ix?.conPto(id, d));
}

/** El día de hoy, que avanza solo aunque la app quede abierta. */
function useHoy() {
  const [d, setD] = useState(today());
  useEffect(() => { const i = setInterval(() => setD(today()), 30000); return () => clearInterval(i); }, []);
  return d;
}

// ---------------------------------------------------------------------
// Índices (una vez por carga de datos)
// ---------------------------------------------------------------------
const cache = new WeakMap();
export function indice(cov) {
  if (cache.has(cov)) return cache.get(cov);
  const gente = new Map(cov.gente.map((p) => [p.id, p]));
  const dias = new Map(cov.dias.map((d) => [d.day, { day: d.day, motivo: d.motivo, ic: null, personas: [], todos: [] }]));
  for (const x of cov.turnos) { const d = dias.get(x.day); if (!d) continue; d.todos.push(x.person_id); if (x.es_ic) d.ic = x.person_id; else d.personas.push(x.person_id); }
  const completo = (id) => gente.get(id)?.full_name ?? "—";
  for (const d of dias.values()) d.personas.sort((a, b) => completo(a).localeCompare(completo(b)));
  const porDia = (filas) => { const m = new Map(); for (const x of filas) { if (!m.has(x.day)) m.set(x.day, new Map()); m.get(x.day).set(x.person_id, x); } return m; };
  const fuera = porDia(cov.fuera), feriados = porDia(cov.feriados);
  const metas = new Map((cov.metas ?? []).map((m) => [m.day, m.meta]));
  // Cambio 60: en la capacidad cuentan solo las personas de la tabla de áreas
  const enTabla = new Map((cov.areas?.primarias ?? []).map((a) => [a.person_id, a.claves]));
  const areas = new Map((cov.puede ? cov.areas?.filas ?? [] : []).filter((f) => f.person_id).map((f) => [f.person_id, f.areas.map((c) => c.k)]));
  // Primer nombre; si dos personas lo comparten, con la inicial del apellido. Sin apodos: no todos los conocen
  const base = (p) => p.full_name.split(" ")[0];
  const veces = {};
  for (const p of cov.gente) veces[base(p)] = (veces[base(p)] ?? 0) + 1;
  const corto = (id) => { const p = gente.get(id); if (!p) return "—"; const ape = p.full_name.split(" ")[1]; return veces[base(p)] > 1 && ape ? `${base(p)} ${ape[0]}.` : base(p); };
  const ix = { gente, dias, fuera, feriados, metas, enTabla, areas, corto, completo, conPto: (id, d) => fuera.get(d)?.get(id) ?? null, feriadoDe: (id, d) => feriados.get(d)?.get(id) ?? null, enCoverage: (id, d) => !!dias.get(d)?.todos.includes(id) };
  cache.set(cov, ix);
  return ix;
}

export const hayCoverage = (ctx) => !!ctx.cov?.available;

/** Capacidad de un día: por área, cuántas personas hay disponibles. Quien está en coverage ese día trabaja aunque sea su feriado.
 *  total, disp, pct y baja cuentan solo el área primaria. otras = disponibles que la tienen de 2.ª, 3.ª y 4.ª, y respaldo, quiénes
 *  son (solo para quien gestiona: los demás no reciben la tabla completa). */
export function capacidad(ix, day, umbral, { solo = null, sin = SIN_CAPACIDAD } = {}) {   // solo y sin: los usa la vista del cliente (Cambio 61)
  const out = {}, cuenta = (id) => ix.gente.get(id)?.activa && (!solo || solo.has(id));
  const de = (k) => (out[k] ??= { total: 0, disp: 0, otras: [0, 0, 0], respaldo: [] });
  const libre = (id) => 1 - Math.min(1, Number(ix.conPto(id, day)?.ausente ?? 0) + (ix.enCoverage(id, day) ? 0 : Number(ix.feriadoDe(id, day)?.fraccion ?? 0)));
  for (const [id, ks] of ix.enTabla) {
    if (!cuenta(id)) continue;
    for (const k of ks) if (!sin.includes(k)) { const x = de(k); x.total++; x.disp += libre(id); }
  }
  for (const [id, celdas] of ix.areas) {
    if (!cuenta(id)) continue;
    const n = libre(id), vistas = new Set(celdas[0]);   // un área repetida cuenta una vez, en su mejor lugar
    celdas.slice(1).forEach((ks, i) => { for (const k of ks) if (!vistas.has(k) && !sin.includes(k)) { vistas.add(k); const x = de(k); x.otras[i] += n; if (n > 0) x.respaldo.push({ id, i, n }); } });
  }
  for (const x of Object.values(out)) {
    x.pct = x.total ? Math.round((100 * x.disp) / x.total) : null; x.baja = x.total > 0 && x.pct < umbral;
    x.respaldo.sort((a, b) => a.i - b.i || ix.completo(a.id).localeCompare(ix.completo(b.id)));
  }
  return out;
}
export const umbralDe = (ctx) => Number(ctx.cov?.umbral ?? 80);
export const num = (n) => String(Math.round(n * 10) / 10);
/** "Site Services: 9 primarios disponibles (de 12), 3 secundarios, 2 terciarios, 1 cuaternario" */
function capTxt(k, x) {
  const uno = [t("1 secundario"), t("1 terciario"), t("1 cuaternario")], varios = ["{n} secundarios", "{n} terciarios", "{n} cuaternarios"];
  return [`${proyectoTxt(k)}: ${!x.total ? t("nadie de primaria") : x.disp === 1 ? t("1 primario disponible (de {t})", { t: x.total }) : t("{n} primarios disponibles (de {t})", { n: num(x.disp), t: x.total })}`,
    ...x.otras.map((n, i) => (n ? (n === 1 ? uno[i] : t(varios[i], { n: num(n) })) : null)).filter(Boolean)].join(", ");
}
const respaldoTxt = (ix, x) => (x.respaldo.length ? t("Respaldo disponible: {n}", { n: x.respaldo.map((r) => ix.completo(r.id) + (r.n < 1 ? " (½)" : "")).join(", ") }) : t("Sin respaldo disponible"));
/** Detalle por área (solo quien gestiona): frase completa y, si está baja, quién puede apoyar. */
const CapDetalle = ({ ix, cap, solo }) => html`<ul class="cv-capdet">${CAPACIDAD.filter((k) => cap[k] && (!solo || solo(cap[k]))).map((k) => html`<li key=${k} class=${cap[k].baja ? "baja" : ""}>${capTxt(k, cap[k])}${cap[k].baja ? html`<div class="small">${respaldoTxt(ix, cap[k])}</div>` : ""}</li>`)}</ul>`;

// ---------------------------------------------------------------------
// Cambio 64: choques sin resolver (en coverage con PTO aprobado ese día)
// ---------------------------------------------------------------------
/** Los que le toca ver a quien usa la app: admin y quienes asignan, todos; un líder, los de su grupo. Salen de los datos: al resolverse, no están. */
export function choquesDe(ctx) {
  const { cov, data, me, isAdmin, isMember } = ctx;
  if (!hayCoverage(ctx)) return [];
  const todos = isAdmin || cov.puede;
  if (!todos && isMember) return [];
  const ix = indice(cov), hoy = today(), yo = me?.person_id;
  const misGrupos = data.group_leads.filter((l) => l.person_id === yo).map((l) => l.group_id);
  const mia = (id) => id !== yo && misGrupos.includes(data.people.find((p) => p.id === id)?.group_id);
  return cov.turnos.filter((x) => x.day >= hoy && ix.conPto(x.person_id, x.day) && (todos || mia(x.person_id)))
    .map(({ day, person_id }) => ({ day, person_id })).sort((a, b) => a.day.localeCompare(b.day) || ix.completo(a.person_id).localeCompare(ix.completo(b.person_id)));
}
export const choquesTxt = (n) => (n === 1 ? t("1 choque sin resolver") : t("{n} choques sin resolver", { n }));
export const Exclama = () => html`<span class="cv-exc" aria-hidden="true">!</span>`;

/** PTO del calendario: por defecto, solo los grupos de la vista del cliente. Se recuerda por usuario en este dispositivo. */
function useEquiposPto(ctx) {
  const clave = "tc-cov-pto-" + ctx.session.user.id;
  const [todos, setTodos] = useState(() => { try { return localStorage.getItem(clave) === "todos"; } catch (_) { return false; } });
  const elegir = (v) => { setTodos(v); try { localStorage.setItem(clave, v ? "todos" : "cliente"); } catch (_) {} };
  const grupos = ctx.cov?.ptoGrupos;
  const ids = useMemo(() => (grupos && !todos ? new Set(grupos) : null), [grupos, todos]);
  return { hay: !!grupos, todos, elegir, ve: (id) => !ids || ids.has(id) };
}

const Foto = ({ p, size = "sm" }) => html`<${Avatar} person=${p} group=${{ color: p?.color ?? "#64748b" }} size=${size} />`;
const Persona = ({ p, extra }) => html`<span class="cv-persona"><${Foto} p=${p} /><span>${p?.full_name ?? "—"}${extra}</span></span>`;

// ---------------------------------------------------------------------
// Tarjetas: hoy, próximo y este mes
// ---------------------------------------------------------------------
function misDatos(ctx, ix, hoy) {
  const yo = ctx.me?.person_id;
  const mios = [...ix.dias.values()].filter((d) => yo && d.todos.includes(yo)).sort((a, b) => a.day.localeCompare(b.day));
  return { yo, mios, hoy: ix.dias.get(hoy), proximo: mios.find((d) => d.day > hoy) ?? null, choque: mios.some((d) => d.day >= hoy && ix.conPto(yo, d.day)), delMes: mios.filter((d) => d.day.startsWith(hoy.slice(0, 7))) };
}
const cuandoTxt = (d, hoy) => (d === sumar(hoy, 1) ? t("Mañana") : diaCorto(d));

function TarjetaProximo({ m, hoy }) {
  return html`<div class="cv-card"><span class="cv-k">${t("Tu próximo coverage")}</span>
    ${m.proximo ? html`<strong>${cuandoTxt(m.proximo.day, hoy)}</strong><span class="small muted">${m.proximo.ic === m.yo ? t("Eres el IC") : t("En coverage")}</span>`
      : html`<strong class="muted">—</strong><span class="small muted">${t("No tienes coverage programado")}</span>`}
    ${m.choque && html`<span class="small cv-mi-choque"><${Exclama} />${t("Tienes PTO un día de coverage; tu lead lo va a reasignar")}</span>`}</div>`;
}

function Tarjetas({ ix, hoy }) {
  const ctx = useApp();
  const m = misDatos(ctx, ix, hoy);
  const estoy = m.hoy?.todos.includes(m.yo), soyIc = m.hoy?.ic && m.hoy.ic === m.yo;
  const comoIc = m.delMes.filter((d) => d.ic === m.yo).length;
  return html`<div class="cv-cards">
    <div class=${"cv-card" + (estoy ? " mia" : "")}><span class="cv-k">${t("Hoy")}</span>
      <strong>${!m.hoy?.todos.length ? t("Sin coverage") : soyIc ? t("Eres el IC") : estoy ? t("Estás en coverage") : t("No estás en coverage")}</strong>
      <span class="small muted">${m.hoy?.ic && !soyIc ? t("IC: {n}", { n: ix.completo(m.hoy.ic) }) : m.hoy?.motivo ?? (soyIc ? t("{n} personas en coverage", { n: m.hoy.personas.length }) : "")}</span></div>
    <${TarjetaProximo} m=${m} hoy=${hoy} />
    <div class="cv-card"><span class="cv-k">${t("Este mes")}</span>
      <strong>${m.delMes.length === 1 ? t("1 día en coverage") : t("{n} días en coverage", { n: m.delMes.length })}</strong>
      <span class="small muted">${t("{n} como IC", { n: comoIc })}</span></div>
  </div>`;
}

/** Inicio (todos): quién está hoy en coverage, tu próximo día y el lead de la semana. */
export function InicioCoverage() {
  const ctx = useApp();
  const hoy = useHoy();
  if (!hayCoverage(ctx)) return null;
  const ix = indice(ctx.cov), m = misDatos(ctx, ix, hoy);
  const lunes = diaSemana(hoy) >= 5 ? sumar(lunesDe(hoy), 7) : lunesDe(hoy);
  const leads = ctx.cov.dailies.filter((d) => d.semana === lunes);
  if (!ctx.cov.dias.length && !leads.length) return html`<${AvisoPrioridades} />`;
  return html`<div class="cv-inicio">
    <div class="cv-cards">
      <a class=${"cv-card" + (m.hoy?.todos.includes(m.yo) ? " mia" : "")} href=${"#/coverage/" + hoy}><span class="cv-k">${t("Hoy en coverage")}</span>
        ${m.hoy?.todos.length ? html`${m.hoy.ic && html`<span class="cv-ic">IC ${m.hoy.ic === m.yo ? t("Tú") : ix.completo(m.hoy.ic)}</span>`}
          <span class="cv-nombres">${m.hoy.personas.map((id) => html`<span class="cv-mini" key=${id}><${Foto} p=${ix.gente.get(id)} />${id === m.yo ? t("Tú") : ix.corto(id)}</span>`)}</span>`
          : html`<strong class="muted">${t("Sin coverage")}</strong><span class="small muted">${m.hoy?.motivo ?? ""}</span>`}</a>
      <${TarjetaProximo} m=${m} hoy=${hoy} />
      ${leads.length > 0 && html`<div class="cv-card"><span class="cv-k">${diaSemana(hoy) >= 5 ? t("Lead de la próxima semana") : t("Lead de la semana")}</span>
        ${["lp", "ss"].map((k) => leads.find((d) => d.daily === k)).filter(Boolean).map((d) => html`<span class="cv-lead" key=${d.daily}><${Foto} p=${ix.gente.get(d.person_id)} /><span><b>${d.person_id === m.yo ? t("Tú") : ix.completo(d.person_id)}</b><span class="small muted">${DAILIES[d.daily]}</span></span></span>`)}</div>`}
    </div>
    <${AvisoPrioridades} />
    <${MisFeriados} />
    <${MiDailyConPto} />
  </div>`;
}

// ---------------------------------------------------------------------
// Mover mi feriado
// ---------------------------------------------------------------------
function MisFeriados() {
  const ctx = useApp();
  const [mover, setMover] = useState(null);
  const hoy = today(), yo = ctx.me?.person_id, ix = indice(ctx.cov);
  // El mes en curso entero: aunque el feriado ya pasó, todavía puede elegir otro día de ese mes
  const pend = ctx.cov.feriados.filter((f) => f.person_id === yo && f.day >= hoy.slice(0, 7) + "-01" && ix.enCoverage(yo, f.day));
  return html`${pend.map((f) => html`<div class="cv-aviso" key=${f.day}><span>${t("Estás en coverage el {d}, tu feriado ({n}). Elige otro día de {m} para tomarlo.", { d: diaCorto(f.day), n: f.nombre, m: fecha(f.day, { month: "long" }) })}</span>
      <button class="primary" onClick=${() => setMover(f)}>${t("Mover mi feriado")}</button></div>`)}
    ${mover && html`<${MoverMiFeriado} f=${mover} onClose=${() => setMover(null)} />`}`;
}

function MoverMiFeriado({ f, onClose }) {
  const { api, cov, reloadCov, reloadBamboo, me } = useApp();
  const [dia, setDia] = useState(""), [busy, setBusy] = useState(false);
  const yo = me.person_id;
  const libres = diasParaFeriado(cov, yo, f.original ?? f.day), mes = fecha(f.day, { month: "long" });
  const [avisado, setAvisado] = useState(false);
  // Cambio 63: sin días, decide el líder. El aviso le llega una sola vez por feriado (sin el SQL 46, solo se ve el texto)
  useEffect(() => { if (!libres.length) api.rpc("coverage_feriado_sin_dias", { p_dia: f.day }).then((r) => setAvisado(r === true), () => {}); }, []);
  const guardar = async () => {
    setBusy(true);
    try { await api.rpc("coverage_mover_feriado", { p_dia: f.day, p_nuevo: dia }); toast(t("Feriado movido al {d}. Se verá en Horas en la próxima actualización.", { d: diaCorto(dia) })); await reloadCov(); reloadBamboo(); onClose(); }
    catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${t("Mover mi feriado")} onClose=${onClose}>
    <p>${t("{n} ({d}): ese día trabajas en coverage. ¿Qué día lo tomas?", { n: f.nombre, d: diaCorto(f.day) })}</p>
    ${libres.length ? html`<div class="cv-elegir" role="group" aria-label=${t("Día")}>${libres.map((d) => html`<button key=${d} class=${dia === d ? "primary" : ""} aria-pressed=${dia === d} onClick=${() => setDia(d)}>${diaCorto(d)}</button>`)}</div>
      <p class="small muted">${t("Se guarda directo. Tu líder recibe un aviso y puede revertirlo.")}</p>`
      : html`<p class="warn">${avisado ? t("No quedan días hábiles libres en {m}. Ya le avisamos a tu líder para que decida.", { m: mes }) : t("No quedan días hábiles libres en {m}. Habla con tu líder para que decida.", { m: mes })}</p>`}
    <div class="row end mt"><button onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${!dia || busy} onClick=${guardar}>${t("Mover feriado")}</button></div>
  <//>`;
}

/** Líderes (su grupo) y admin: feriados movidos por coverage, y los que faltan elegir. */
function FeriadosDelGrupo({ mes }) {
  const { cov, api, reloadCov, reloadBamboo, isMember, isAdmin, me, data } = useApp();
  if (isMember) return null;
  const ix = indice(cov);
  const misGrupos = data.group_leads.filter((l) => l.person_id === me?.person_id).map((l) => l.group_id);
  const mia = (id) => id !== me?.person_id && (isAdmin || misGrupos.includes(data.people.find((p) => p.id === id)?.group_id));
  const movidos = cov.feriados.filter((f) => f.origen === "coverage" && f.original.startsWith(mes) && mia(f.person_id));
  const faltan = cov.feriados.filter((f) => f.day.startsWith(mes) && ix.enCoverage(f.person_id, f.day) && mia(f.person_id));
  if (!movidos.length && !faltan.length) return null;
  const revertir = async (f) => {
    if (!confirm(t("¿Revertir? El feriado de {n} vuelve al {d}.", { n: ix.completo(f.person_id), d: diaCorto(f.original) }))) return;
    try { await api.rpc("coverage_revertir_feriado", { p_move: f.move_id }); toast(t("Cambio revertido")); await reloadCov(); reloadBamboo(); } catch (x) { toast(x.message, "bad"); }
  };
  return html`<section class="block"><h2>${t("Feriados y coverage de tu gente")}</h2><ul class="cv-lista">
    ${faltan.map((f) => html`<li key=${"f" + f.person_id + f.day}><${Persona} p=${ix.gente.get(f.person_id)} /><span class="small">${diasParaFeriado(cov, f.person_id, f.original ?? f.day).length ? t("En coverage en su feriado ({n}, {d}). Falta elegir otro día.", { n: f.nombre, d: diaCorto(f.day) })
      : html`<b>${t("En coverage en su feriado ({n}, {d}) y sin días libres ese mes. Decide tú.", { n: f.nombre, d: diaCorto(f.day) })}</b> <a href="#/reglas">${t("Mover el feriado")}</a>`}</span></li>`)}
    ${movidos.map((f) => html`<li key=${f.move_id}><${Persona} p=${ix.gente.get(f.person_id)} />
      <span class="small">${t("{n}: del {a} al {b}", { n: f.nombre, a: diaCorto(f.original), b: diaCorto(f.day) })}${!ix.enCoverage(f.person_id, f.original) ? html` <span class="pill hb-warn">${t("ya no está en coverage ese día")}</span>` : ""}</span>
      <button class="small" onClick=${() => revertir(f)}>${t("Revertir")}</button></li>`)}
  </ul></section>`;
}

// ---------------------------------------------------------------------
// Pestaña Coverage
// ---------------------------------------------------------------------
export function CoverageView({ id }) {
  const ctx = useApp();
  const { cov } = ctx;
  const hoy = useHoy();
  const valido = /^\d{4}-\d{2}-\d{2}$/.test(id ?? "");
  const [mes, setMes] = useState((valido ? id : hoy).slice(0, 7));
  const [dia, setDia] = useState(valido ? id : null);
  const [ver, setVer] = useState({ coverage: true, pto: false, feriados: true });
  const [mios, setMios] = useState(false);
  const [modal, setModal] = useState(null);
  useEffect(() => { if (valido) { setMes(id.slice(0, 7)); setDia(id); } }, [id]);
  // Cambio 64: al cerrar un día la dirección cambia sin avisar a la ruta; así, el mismo enlace vuelve a abrirlo
  useEffect(() => {
    const f = () => { const d = location.hash.match(/^#\/coverage\/(\d{4}-\d{2}-\d{2})$/)?.[1]; if (d) { setMes(d.slice(0, 7)); setDia(d); } };
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  const pto = useEquiposPto(ctx);
  if (!cov) return html`<section class="page"><${Busy} /></section>`;
  if (!cov.available) return html`<section class="page narrow"><h1>Coverage</h1><p class="warn mt">${ctx.isAdmin ? t("Falta correr 40_coverage.sql en Supabase.") : t("Coverage todavía no está disponible.")}</p></section>`;
  const ix = indice(cov), yo = ctx.me?.person_id, choques = choquesDe(ctx);
  const cerrar = () => { setDia(null); if (valido) history.replaceState(null, "", "#/coverage"); };
  return html`<section class="page cv">
    <header class="page-head"><div><h1>Coverage</h1><p class="muted">${t("Quién cubre cada día, quién está fuera y con cuánta gente contamos.")}</p></div>
      ${cov.puede && html`<div class="row"><button class="primary" onClick=${() => setModal("carga")}>${t("Cargar Excel")}</button><a class="btn" href="#/coverage-areas">${t("Tabla de áreas")}</a><a class="btn" href="#/coverage-cliente">${t("Vista para el cliente")}</a></div>`}</header>
    ${choques.length > 0 && html`<p class="small cv-choques"><${Exclama} /><span>${choquesTxt(choques.length)}:</span>${[...new Set(choques.map((c) => c.day))].map((d) => html`<a key=${d} href=${"#/coverage/" + d}>${diaCorto(d)}</a>`)}</p>`}
    <${Tarjetas} ix=${ix} hoy=${hoy} />
    <${MisFeriados} />
    <${MiDailyConPto} />
    <div class="cv-barra">
      <div class="cv-nav"><button aria-label=${t("Mes anterior")} disabled=${mes <= cov.desde.slice(0, 7)} onClick=${() => setMes(sumarMes(mes, -1))}>‹</button>
        <h2>${mesTxt(mes)}</h2><button aria-label=${t("Mes siguiente")} disabled=${mes >= cov.hasta.slice(0, 7)} onClick=${() => setMes(sumarMes(mes, 1))}>›</button>
        <button onClick=${() => setMes(hoy.slice(0, 7))}>${t("Hoy")}</button></div>
      <div class="cv-filtros" role="group" aria-label=${t("Mostrar")}>${[["coverage", "Coverage"], ["pto", "PTO"], ["feriados", t("Feriados")]].map(([k, l]) => html`<button key=${k} class=${"cv-f" + (ver[k] ? " on" : "")} aria-pressed=${ver[k]} onClick=${() => setVer({ ...ver, [k]: !ver[k] })}>${l}</button>${k === "pto" && pto.hay && html`<select class="cv-equipos" aria-label=${t("Equipos que se ven en PTO")} title=${t("Equipos que se ven en PTO")} value=${pto.todos ? "todos" : "cliente"} onChange=${(e) => pto.elegir(e.target.value === "todos")}><option value="cliente">${t("PTO: equipos del cliente")}</option><option value="todos">${t("Ver todos los equipos")}</option></select>`}`)}
        ${yo && html`<button class=${"cv-f" + (mios ? " on" : "")} aria-pressed=${mios} onClick=${() => setMios(!mios)}>${t("Solo mis días")}</button>`}</div>
    </div>
    <${Calendario} ix=${ix} mes=${mes} hoy=${hoy} ver=${ver} mios=${mios} vePto=${pto.ve} choques=${choques} onDia=${setDia} />
    <div class="cv-leyenda small muted"><span><i class="ic"></i>${t("IC: persona a cargo ese día")}</span><span><i class="mia"></i>${t("Tus días")}</span><span><i class="hoy"></i>${t("Hoy")}</span><span><i class="fer"></i>${t("Feriado en Bolivia (hay coverage)")}</span><span><i class="sin"></i>${t("Sin coverage")}</span>${ver.pto && html`<span><i class="pto"></i>PTO</span>`}</div>
    <${FeriadosDelGrupo} mes=${mes} />
    <${CapacidadMes} ix=${ix} mes=${mes} hoy=${hoy} onDia=${setDia} />
    <${Rotacion} onCargar=${() => setModal("dailies")} />
    ${cov.puede && html`<${Registro} />`}
    ${dia && html`<${DetalleDia} day=${dia} vePto=${pto.ve} onClose=${cerrar} />`}
    ${modal === "carga" && html`<${CargaCoverage} onClose=${() => setModal(null)} onMes=${setMes} />`}
    ${modal === "dailies" && html`<${CargaDailies} onClose=${() => setModal(null)} />`}
  </section>`;
}

const MAX_FOTOS = 5;
function Calendario({ ix, mes, hoy, ver, mios, vePto, choques, onDia }) {
  const yo = useApp().me?.person_id;
  const dias = habilesDe(mes);
  const hueco = diaSemana(dias[0]);
  const semanas = [];
  for (const d of dias) { const l = lunesDe(d); if (semanas.at(-1)?.l !== l) semanas.push({ l, dias: [] }); semanas.at(-1).dias.push(d); }
  const visibles = (s) => s.dias.filter((d) => !mios || ix.enCoverage(yo, d));
  if (mios && !dias.some((d) => ix.enCoverage(yo, d))) return html`<${Empty}>${t("No tienes coverage este mes.")}<//>`;
  return html`<div class="cv-cal">
    <div class="cv-sem cv-cab" aria-hidden="true">${dias.length && [0, 1, 2, 3, 4].map((i) => html`<span>${mayus(fecha(sumar("2027-01-04", i), { weekday: "long" }))}</span>`)}</div>
    ${semanas.map((s, i) => html`<div class=${"cv-sem" + (visibles(s).length ? "" : " vacia")} key=${s.l}>
      <h3 class="cv-sem-t">${t("Semana del {d}", { d: fmtDate(s.dias[0]) })}</h3>
      ${i === 0 && Array.from({ length: hueco }, () => html`<span class="cv-hueco"></span>`)}
      ${s.dias.map((d) => html`<${Celda} key=${d} ix=${ix} d=${d} hoy=${hoy} ver=${ver} yo=${yo} atenuado=${mios && !ix.enCoverage(yo, d)} vePto=${vePto} choque=${choques.some((c) => c.day === d)} onDia=${onDia} />`)}
    </div>`)}
  </div>`;
}

function feriadoDelDia(ctx, d) {
  return (ctx.bamboo?.rules?.holidays ?? []).filter((x) => x.country === "bolivia" && x.day === d);
}

function Celda({ ix, d, hoy, ver, yo, atenuado, vePto, choque, onDia }) {
  const ctx = useApp();
  const x = ix.dias.get(d);
  const n = x?.todos.length ?? 0, mia = !!yo && !!x?.todos.includes(yo), sin = !!x && !n;
  const otras = (x?.personas ?? []).filter((id) => id !== yo);
  const fuera = [...(ix.fuera.get(d)?.keys() ?? [])].filter(vePto);
  const fer = feriadoDelDia(ctx, d);
  const movidos = [...(ix.feriados.get(d)?.values() ?? [])].filter((f) => f.move_id && !ix.enCoverage(f.person_id, d));
  const etiqueta = [diaTxt(d), n ? t("{n} personas", { n }) : t("Sin coverage"), x?.ic && t("IC: {n}", { n: ix.completo(x.ic) }), mia && t("Estás en coverage"), choque && t("Choque con PTO sin resolver")].filter(Boolean).join(". ");
  return html`<button class=${"cv-dia" + (d === hoy ? " hoy" : "") + (d < hoy ? " pasado" : "") + (mia && ver.coverage ? " mia" : "") + (sin && ver.coverage ? " sin" : "") + (atenuado ? " atenuado" : "") + (choque ? " choque" : "")} aria-label=${etiqueta} onClick=${() => onDia(d)}>
    ${choque && html`<span class="cv-exc-dia" title=${t("Choque con PTO sin resolver")}><${Exclama} /></span>`}
    <span class="cv-num"><b>${Number(d.slice(8))}</b><span class="cv-dow">${fecha(d, { weekday: "short" })}</span>${d === hoy && html`<span class="cv-hoy">${t("Hoy")}</span>`}
      ${ver.feriados && fer.length > 0 && html`<span class="cv-fer" title=${fer.map((f) => f.name + (f.region ? ` (${f.region})` : "")).join(", ")}>${t("Feriado BO")}</span>`}</span>
    ${ver.coverage && (n ? html`${x.ic && html`<span class=${"cv-ic" + (x.ic === yo ? " yo" : "")}>IC ${x.ic === yo ? t("Tú") : ix.corto(x.ic)}</span>`}
      <span class="cv-gente"><span class="cv-fotos">${otras.slice(0, MAX_FOTOS).map((id) => html`<${Foto} key=${id} p=${ix.gente.get(id)} />`)}${otras.length > MAX_FOTOS && html`<span class="cv-mas">+${otras.length - MAX_FOTOS}</span>`}</span>
        <span class="small">${mia ? (n > 1 ? t("Tú + {n}", { n: n - 1 }) : t("Tú")) : t("{n} personas", { n })}</span></span>`
      : sin ? html`<span class="small muted">${x.motivo ?? t("Sin coverage")}</span>` : "")}
    ${ver.pto && fuera.length > 0 && html`<span class="cv-pto">PTO: ${fuera.slice(0, 3).map(ix.corto).join(", ")}${fuera.length > 3 ? ` +${fuera.length - 3}` : ""}</span>`}
    ${ver.feriados && movidos.length > 0 && html`<span class="cv-pto fer">${t("Feriado movido")}: ${movidos.map((f) => ix.corto(f.person_id)).join(", ")}</span>`}
  </button>`;
}

// ---------------------------------------------------------------------
// Detalle del día y cambios
// ---------------------------------------------------------------------
function DetalleDia({ day, vePto, onClose }) {
  const ctx = useApp();
  const { cov } = ctx;
  const ix = indice(cov), x = ix.dias.get(day), yo = ctx.me?.person_id;
  const [cambio, setCambio] = useState(null);   // { tipo: "intercambiar" | "reemplazar" | "ic", persona }
  const meta = ix.metas.get(day), n = x?.todos.length ?? 0;
  const fuera = [...(ix.fuera.get(day)?.values() ?? [])].filter((f) => vePto(f.person_id));
  const choques = choquesDe(ctx).filter((c) => c.day === day).map((c) => c.person_id);   // Cambio 64
  const cap = capacidad(ix, day, umbralDe(ctx));
  const fer = feriadoDelDia(ctx, day);
  const orden = x ? [x.ic, ...x.personas].filter(Boolean) : [];
  return html`<${Modal} title=${diaTxt(day)} onClose=${onClose}>
    ${fer.map((f) => html`<p class="small"><span class="cv-fer">${t("Feriado BO")}</span> ${f.name}${f.region ? ` · ${f.region}` : ""}</p>`)}
    ${cov.puede && meta !== undefined && html`<p class=${"cv-meta" + (meta === n ? " ok" : " mal")}><b>${t("Meta {m} / Asignados {n}", { m: meta, n })}</b>${meta !== n ? " · " + difTxt(meta - n) : " ✓"}</p>`}
    ${!cambio && choques.map((id) => html`<div class="cv-choque-dia" key=${id}><span><${Exclama} />${t("{n} está en coverage, pero tiene PTO aprobado", { n: ix.completo(id) })}</span>
      <span class="cv-acc"><button class="small" onClick=${() => setCambio({ tipo: "reemplazar", persona: id })}>${t("Reemplazar")}</button><button class="small" onClick=${() => setCambio({ tipo: "intercambiar", persona: id })}>${t("Intercambiar")}</button></span></div>`)}
    ${cambio ? html`<${Cambio} key=${cambio.tipo + cambio.persona} day=${day} ...${cambio} onClose=${() => setCambio(null)} />`
      : n ? html`<ul class="cv-lista">${orden.map((id) => {
          const pto = ix.conPto(id, day), f = ix.feriadoDe(id, day);
          return html`<li key=${id} class=${id === yo ? "yo" : ""}><${Persona} p=${ix.gente.get(id)} extra=${html`${id === yo ? ` (${t("Tú")})` : ""} ${id === x.ic && html`<span class="cv-ic">IC</span>`}
              ${pto && html` <span class="pill hb-bad">PTO${Number(pto.ausente) < 1 ? " ½" : ""}</span>`}${f && html` <span class="pill hb-warn">${t("en su feriado")}</span>`}`} />
            ${cov.puede && !choques.includes(id) && html`<span class="cv-acc"><button class="small" onClick=${() => setCambio({ tipo: "intercambiar", persona: id })}>${t("Intercambiar")}</button><button class="small" onClick=${() => setCambio({ tipo: "reemplazar", persona: id })}>${id === x.ic ? t("Cambiar IC") : t("Reemplazar")}</button></span>`}</li>`; })}</ul>`
      : html`<${Empty}>${x?.motivo ? t("Sin coverage: {m}", { m: x.motivo }) : t("Sin coverage cargado para este día.")}<//>`}
    ${!cambio && html`${fuera.length > 0 && html`<h3 class="mt">${t("Fuera ese día")}</h3><ul class="cv-lista">${fuera.map((f) => html`<li key=${f.person_id}><${Persona} p=${ix.gente.get(f.person_id)} /><span class="small muted">PTO${Number(f.ausente) < 1 ? ` · ${t("medio día")}` : ""}${f.tardio ? html` <span class="pill hb-warn">${t("tardío")}</span>` : ""}</span></li>`)}</ul>`}
      ${Object.keys(cap).length > 0 && html`<h3 class="mt">${t("Personas disponibles")}</h3>${ix.areas.size ? html`<${CapDetalle} ix=${ix} cap=${cap} />` : html`<div class="pulse">${CAPACIDAD.filter((k) => cap[k]).map((k) => html`<span key=${k} class=${"pulse-item" + (cap[k].baja ? " alert" : "")}>${proyectoTxt(k)} <strong>${num(cap[k].disp)}</strong>/${cap[k].total}</span>`)}</div>`}`}`}
  <//>`;
}
export const difTxt = (d) => (d > 0 ? (d === 1 ? t("falta 1") : t("faltan {n}", { n: d })) : d === -1 ? t("sobra 1") : t("sobran {n}", { n: -d }));

function Cambio({ day, tipo, persona, onClose }) {
  const { api, cov, reloadCov } = useApp();
  const ix = indice(cov), hoy = today(), x = ix.dias.get(day);
  const esIc = x.ic === persona;
  const [diaB, setDiaB] = useState(""), [otra, setOtra] = useState(""), [igual, setIgual] = useState(false), [busy, setBusy] = useState(false);
  const inter = tipo === "intercambiar";
  // Intercambiar: días próximos en que esta persona no está; personas de ese día que no estén en este
  const dias = [...ix.dias.values()].filter((d) => d.day !== day && d.day >= hoy && d.todos.length && !d.todos.includes(persona)).sort((a, b) => a.day.localeCompare(b.day));
  const opciones = inter ? (diaB ? ix.dias.get(diaB).todos.filter((id) => !x.todos.includes(id)) : [])
    : cov.gente.filter((p) => p.id !== persona && ((p.cubre && !x.todos.includes(p.id)) || (esIc && x.personas.includes(p.id)))).map((p) => p.id);
  const revisar = !otra ? [] : inter ? [[persona, diaB], [otra, day]] : [[otra, day]];
  const choques = revisar.filter(([id, d]) => ix.conPto(id, d));
  const feriados = revisar.filter(([id, d]) => ix.feriadoDe(id, d));
  const guardar = async () => {
    setBusy(true);
    try {
      if (inter) await api.rpc("coverage_intercambiar", { p_dia_a: day, p_persona_a: persona, p_dia_b: diaB, p_persona_b: otra, p_con_pto: igual });
      else await api.rpc("coverage_reemplazar", { p_dia: day, p_sale: persona, p_entra: otra, p_con_pto: igual });
      toast(t("Cambio guardado. Avisamos a las personas y a sus líderes.")); await reloadCov(); onClose();
    } catch (e) { toast(e.message, "bad"); await reloadCov(); setBusy(false); }
  };
  return html`<div class="stack cv-cambio">
    <h3>${inter ? t("Intercambiar a {n}", { n: ix.completo(persona) }) : esIc ? t("Cambiar el IC ({n})", { n: ix.completo(persona) }) : t("Reemplazar a {n}", { n: ix.completo(persona) })}</h3>
    ${inter && html`<label>${t("Pasa al día")}<select value=${diaB} onChange=${(e) => { setDiaB(e.target.value); setOtra(""); setIgual(false); }}><option value="">—</option>${dias.map((d) => html`<option value=${d.day}>${diaTxt(d.day)}</option>`)}</select></label>`}
    ${(!inter || diaB) && html`<label>${inter ? t("Y en su lugar viene") : esIc ? t("Nuevo IC") : t("Entra")}<select value=${otra} onChange=${(e) => { setOtra(e.target.value); setIgual(false); }}><option value="">—</option>
      ${opciones.map((id) => html`<option value=${id}>${ix.completo(id)}${inter && ix.dias.get(diaB).ic === id ? " (IC)" : ""}${!inter && x.personas.includes(id) ? ` (${t("ya está ese día")})` : ""}${ix.conPto(id, day) ? " · PTO" : ""}</option>`)}</select></label>`}
    ${otra && inter && html`<p>${t("{a} pasa al {d2} y {b} al {d1}.", { a: ix.corto(persona), b: ix.corto(otra), d1: diaCorto(day), d2: diaCorto(diaB) })}</p>`}
    ${choques.map(([id, d]) => html`<p class="warn">${t("{n} tiene PTO aprobado el {d}.", { n: ix.completo(id), d: diaCorto(d) })}</p>`)}
    ${!inter && otra && x.personas.includes(otra) && ix.conPto(persona, day) && html`<p class="warn">${t("{n} deja de ser el IC, pero sigue en coverage ese día con PTO. Para resolver el choque, elige a alguien que no esté ese día.", { n: ix.completo(persona) })}</p>`}
    ${choques.length > 0 && cov.puede && html`<label class="check"><input type="checkbox" checked=${igual} onChange=${(e) => setIgual(e.target.checked)} /> ${t("Guardar de todos modos")}</label>`}
    ${feriados.map(([id, d]) => html`<p class="small muted">${t("El {d} es feriado de {n}: le pediremos elegir otro día del mes.", { n: ix.completo(id), d: diaCorto(d) })}</p>`)}
    <div class="row end"><button onClick=${onClose}>${t("Volver")}</button><button class="primary" disabled=${!otra || busy || (choques.length > 0 && !igual)} onClick=${guardar}>${t("Guardar cambio")}</button></div>
  </div>`;
}

// ---------------------------------------------------------------------
// Capacidad por proyecto
// ---------------------------------------------------------------------
function CapacidadMes({ ix, mes, hoy, onDia }) {
  const ctx = useApp();
  const { cov } = ctx, umbral = umbralDe(ctx);
  const dias = habilesDe(mes);
  const caps = useMemo(() => dias.map((d) => capacidad(ix, d, umbral)), [ix, mes, umbral]);
  const pr = CAPACIDAD.filter((k) => caps[0]?.[k]?.total);
  const otras = ix.areas.size > 0;   // Cambio 58: secundarios, terciarios y cuaternarios
  const bajos = otras ? dias.map((d, i) => ({ d, cap: caps[i] })).filter(({ d, cap }) => d >= hoy && (!ix.dias.get(d) || ix.dias.get(d).todos.length) && Object.values(cap).some((x) => x.baja)) : [];
  const tardios = cov.puede ? cov.fuera.filter((f) => f.tardio && f.day.startsWith(mes)) : [];
  const porPersona = new Map();
  for (const f of tardios) porPersona.set(f.person_id, [...(porPersona.get(f.person_id) ?? []), f.day]);
  if (!pr.length && !cov.puede) return null;
  return html`<section class="block"><div class="row between"><h2>${t("Capacidad por proyecto")}</h2>${ctx.isAdmin && html`<${Umbral} key=${umbral} />`}</div>
    ${pr.length ? html`<p class="small muted">${t("Personas disponibles cada día, sin contar PTO ni feriados. En rojo, menos del {p} %.", { p: umbral })}${otras ? " " + t("El número grande cuenta solo a quienes la tienen como área primaria; debajo, secundarios · terciarios · cuaternarios.") : ""}</p>
      <div class="tbl-scroll"><table class="cv-cap"><thead><tr><th></th>${dias.map((d) => html`<th key=${d} class=${d === hoy ? "hoy" : ""}><span>${fecha(d, { weekday: "short" }).slice(0, 2)}</span>${Number(d.slice(8))}</th>`)}</tr></thead>
        <tbody>${pr.map((k) => html`<tr key=${k}><th>${proyectoTxt(k)} <span class="muted small">${caps[0][k].total}</span></th>${dias.map((d, i) => html`<td key=${d} class=${ix.dias.get(d) && !ix.dias.get(d).todos.length ? "nada" : caps[i][k].baja ? "baja" : ""}><button onClick=${() => onDia(d)} title=${otras ? capTxt(k, caps[i][k]) + (caps[i][k].baja ? ". " + respaldoTxt(ix, caps[i][k]) : "") : undefined} aria-label=${otras ? `${diaCorto(d)}. ${capTxt(k, caps[i][k])}` : `${proyectoTxt(k)}, ${diaCorto(d)}: ${num(caps[i][k].disp)}/${caps[i][k].total}`}>${num(caps[i][k].disp)}${otras ? html`<small>${caps[i][k].otras.map(num).join("·")}</small>` : ""}</button></td>`)}</tr>`)}</tbody></table></div>`
      : html`<p class="muted small">${t("Carga la tabla de áreas para ver la capacidad.")}</p>`}
    ${bajos.length > 0 && html`<h3 class="mt">${t("Días con un área baja")}</h3><ul class="cv-lista cv-bajos">${bajos.map(({ d, cap }) => html`<li key=${d}><button class="link" onClick=${() => onDia(d)}>${diaCorto(d)}</button><${CapDetalle} ix=${ix} cap=${cap} solo=${(x) => x.baja} /></li>`)}</ul>`}
    ${porPersona.size > 0 && html`<div class="cv-tarde small"><b>${t("PTO aprobado tarde (con el mes ya empezado)")}</b>${[...porPersona].map(([id, ds]) => html`<span key=${id}>${ix.completo(id)}: ${ds.map((d) => fmtDate(d)).join(", ")}</span>`)}</div>`}
    <${FueraDeTabla} ix=${ix} />
  </section>`;
}

/** Cambio 60: quien no está en la tabla de áreas es de otros proyectos: nunca cuenta, ni como respaldo. Solo la ve quien gestiona. */
function FueraDeTabla({ ix }) {
  const { cov } = useApp();
  if (!cov.puede || !cov.areas) return null;
  const gente = cov.gente.filter((p) => p.activa && !ix.enTabla.has(p.id)).sort((a, b) => a.full_name.localeCompare(b.full_name));
  if (!gente.length) return null;
  return html`<details class="cv-registro mt"><summary>${t("Fuera de la tabla (no cuentan en la capacidad)")} (${gente.length})</summary>
    <ul class="cv-lista">${gente.map((p) => html`<li key=${p.id}><${Persona} p=${p} /></li>`)}</ul>
    <p class="small muted">${t("Para que alguien cuente, agrégalo en la tabla de áreas.")} <a href="#/coverage-areas">${t("Abrir la tabla de áreas")}</a></p></details>`;
}

/** Desde qué porcentaje se marca un área como baja (solo admin). */
function Umbral() {
  const { api, cov, reloadCov } = useApp();
  const [v, setV] = useState(cov.umbral), [busy, setBusy] = useState(false);
  const guardar = async () => {
    setBusy(true);
    try { await api.updateWhere("app_config", { key: "coverage" }, { value: { umbral: Math.min(100, Math.max(1, Number(v) || 80)) } }); toast(t("Guardado")); await reloadCov(); }
    catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  return html`<div class="row"><label class="cv-umbral">${t("Capacidad baja: menos de (%)")}<input class="mini" type="number" min="1" max="100" value=${v} onInput=${(e) => setV(e.target.value)} /></label>
    ${Number(v) !== Number(cov.umbral) && html`<button class="small primary" disabled=${busy} onClick=${guardar}>${t("Guardar")}</button>`}</div>`;
}

// ---------------------------------------------------------------------
// Lead de la semana (dailies)
// ---------------------------------------------------------------------
/** Sugerencia: quien sigue en la rotación de esa daily y no tiene PTO esa semana. */
function siguiente(ctx, d) {
  const ix = indice(ctx.cov);
  const libre = (id) => ![0, 1, 2, 3, 4].some((i) => ix.conPto(id, sumar(d.semana, i)));
  return ctx.cov.dailies.filter((x) => x.daily === d.daily && x.semana > d.semana && x.person_id !== d.person_id).sort((a, b) => a.semana.localeCompare(b.semana)).map((x) => x.person_id).find(libre) ?? "";
}
function ReemplazoDaily({ d, onClose }) {
  const ctx = useApp();
  const [quien, setQuien] = useState(() => siguiente(ctx, d)), [busy, setBusy] = useState(false);
  const guardar = async () => {
    setBusy(true);
    try { await ctx.api.rpc("dailies_reemplazar", { p_semana: d.semana, p_daily: d.daily, p_persona: quien }); toast(t("Reemplazo guardado")); await ctx.reloadCov(); onClose(); }
    catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${t("Elegir reemplazo")} onClose=${onClose}><div class="stack">
    <p>${DAILIES[d.daily]} · ${t("Semana del {d}", { d: fmtDate(d.semana) })}</p>
    <label>${t("Quién lidera")}<select value=${quien} onChange=${(e) => setQuien(e.target.value)}><option value="">—</option>${ctx.cov.gente.filter((p) => p.activa && p.id !== d.person_id).map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select></label>
    ${quien && html`<p class="small muted">${t("Sugerimos a quien sigue en la rotación y no tiene PTO.")}</p>`}
    <div class="row end"><button onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${!quien || busy} onClick=${guardar}>${t("Guardar")}</button></div></div><//>`;
}
function MiDailyConPto() {
  const ctx = useApp();
  const [d, setD] = useState(null);
  const mias = ctx.cov.dailies.filter((x) => x.person_id === ctx.me?.person_id && x.semana + "" >= lunesDe(today()) && ctx.cov.dailiesPto.some((y) => y.semana === x.semana && y.daily === x.daily));
  return html`${mias.map((x) => html`<div class="cv-aviso" key=${x.semana + x.daily}><span>${t("Lideras {d} la semana del {s} y tienes PTO. Elige un reemplazo.", { d: DAILIES[x.daily], s: fmtDate(x.semana) })}</span><button class="primary" onClick=${() => setD(x)}>${t("Elegir reemplazo")}</button></div>`)}
    ${d && html`<${ReemplazoDaily} d=${d} onClose=${() => setD(null)} />`}`;
}
function Rotacion({ onCargar }) {
  const ctx = useApp();
  const { cov } = ctx, ix = indice(cov), yo = ctx.me?.person_id, actual = lunesDe(today());
  const [d, setD] = useState(null);
  const semanas = [...new Set(cov.dailies.map((x) => x.semana))].filter((s) => s >= actual).sort().slice(0, 8);
  if (!semanas.length && !cov.puede) return null;
  const celda = (s, k) => {
    const x = cov.dailies.find((y) => y.semana === s && y.daily === k);
    if (!x) return "—";
    const pto = cov.dailiesPto.some((y) => y.semana === s && y.daily === k);
    return html`<${Persona} p=${ix.gente.get(x.person_id)} extra=${html`${x.person_id === yo ? ` (${t("Tú")})` : ""}${x.en_lugar_de ? html`<span class="small muted"> ${t("por {n}", { n: ix.corto(x.en_lugar_de) })}</span>` : ""}${pto ? html` <span class="pill hb-bad">PTO</span>` : ""}`} />
      ${(cov.puede || x.person_id === yo) && html` <button class="link small" onClick=${() => setD(x)}>${t("Cambiar")}</button>`}`;
  };
  return html`<section class="block"><div class="row between"><h2>${t("Lead de la semana")}</h2>${cov.puede && html`<button class="small" onClick=${onCargar}>${t("Cargar rotación")}</button>`}</div>
    ${semanas.length ? html`<div class="tbl-scroll"><table class="tbl"><thead><tr><th>${t("Semana")}</th><th>${DAILIES.lp}</th><th>${DAILIES.ss}</th></tr></thead>
      <tbody>${semanas.map((s) => html`<tr key=${s}><td><b>${fmtDate(s)}</b>${s === actual ? html` <span class="pill">${t("esta semana")}</span>` : ""}</td><td>${celda(s, "lp")}</td><td>${celda(s, "ss")}</td></tr>`)}</tbody></table></div>`
      : html`<p class="small muted">${t("Todavía no hay rotación cargada.")}</p>`}
    ${d && html`<${ReemplazoDaily} d=${d} onClose=${() => setD(null)} />`}</section>`;
}

// ---------------------------------------------------------------------
// Registro de cambios (admin y quienes asignan)
// ---------------------------------------------------------------------
function cambioTxt(c) {
  const x = c.datos, d = (f) => diaCorto(f);
  switch (c.tipo) {
    case "carga": return t("Cargó {a} ({m}, {n} días)", { a: x.archivo, m: x.meses.map(mesTxt).join(", "), n: x.dias });
    case "deshacer": return t("Deshizo la carga {a} ({m})", { a: x.archivo, m: x.meses.map(mesTxt).join(", ") });
    case "intercambio": return t("{a} pasó del {d1} al {d2} y {b} del {d2} al {d1}", { a: x.a, b: x.b, d1: d(x.dia_a), d2: d(x.dia_b) });
    case "reemplazo": return t("{d}: {e} por {s}", { d: d(x.dia), e: x.entra, s: x.sale });
    case "ic": return t("{d}: IC {e} por {s}", { d: d(x.dia), e: x.entra, s: x.sale });
    case "daily": return x.semana ? t("{k}, semana del {d}: {e} por {s}", { k: DAILIES[x.daily], d: fmtDate(x.semana), e: x.entra, s: x.sale }) : t("Cargó la rotación ({n} cambios)", { n: x.semanas });
    case "feriado": return t("{p} movió su feriado {f} del {a} al {b}", { p: x.persona, f: x.feriado, a: d(x.dia), b: d(x.nuevo) });
    default: return t("Revirtió el feriado de {p}: vuelve al {a}", { p: x.persona, a: d(x.dia) });
  }
}
function Registro() {
  const { cov } = useApp();
  if (!cov.cambios.length) return null;
  return html`<details class="block cv-registro"><summary>${t("Registro de cambios")} (${cov.cambios.length})</summary>
    <ul class="cv-lista small">${cov.cambios.map((c) => html`<li key=${c.id}><span>${cambioTxt(c)}</span><span class="muted">${c.by_name ?? "—"} · ${new Date(c.at).toLocaleString(loc(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></li>`)}</ul></details>`;
}

// ---------------------------------------------------------------------
// Mi equipo (perfil): líder y compañeros, solo foto y nombre
// ---------------------------------------------------------------------
export function MiEquipo({ person }) {
  const ctx = useApp();
  const [eq, setEq] = useState(null);
  const listo = hayCoverage(ctx);
  useEffect(() => { if (listo) ctx.api.rpc("mi_equipo", { p_person: person.id }).then((r) => setEq(r ?? []), () => setEq([])); }, [person.id, listo]);
  const fila = filaDe(ctx, person.id), mia = ctx.me?.person_id === person.id;   // Cambio 58: sus prioridades
  if (!eq?.length && !fila) return null;
  const color = ctx.cov.gente.find((p) => p.id === person.id)?.color;
  const Gente = ({ xs }) => html`<div class="cv-equipo">${xs.map((p) => html`<span key=${p.id}><${Foto} p=${{ ...p, color }} size="lg" />${p.full_name}</span>`)}</div>`;
  const lid = (eq ?? []).filter((p) => p.es_lider), comp = (eq ?? []).filter((p) => !p.es_lider);
  return html`<section class="block"><h2>${mia ? t("Mi equipo") : t("Su equipo")}</h2><div class="mi-card">
    ${fila && html`<${Prioridades} fila=${fila} mia=${mia} />`}
    ${lid.length > 0 && html`<h3>${lid.length === 1 ? t("Líder") : t("Líderes")}</h3><${Gente} xs=${lid} />`}
    ${comp.length > 0 && html`<h3 class=${lid.length ? "mt" : ""}>${t("Compañeros")}</h3><${Gente} xs=${comp} />`}</div></section>`;
}
