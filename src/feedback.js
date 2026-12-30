// =====================================================================
//  Cambio 55: "Enviar feedback" y encuesta de la primera semana
//  · Botón en todas las pantallas (y atajo del ícono): tipo, nota corta y enviar. Se adjuntan la pantalla (solo su
//    nombre, sin el id de la persona o reunión), la versión, el dispositivo y el navegador.
//  · Cada quien ve sus envíos con su estado y la respuesta. El admin ve todos en "Feedback".
//  · Encuesta: 7 días después de abrir la app instalada por primera vez, una sola vez por persona.
//  Los permisos los pone la base (supabase/38_feedback.sql). Sin ese SQL, nada de esto aparece.
//  Los textos se muestran tal como se escribieron: no pasan por la traducción con IA porque son privados.
// =====================================================================
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, fmtDate, Modal, Empty } from "./app.js";
import { esteDispositivo, instalada } from "./instalar.js";
import { vistoDesde } from "./incidencias.js";

const html = htm.bind(h);

/* global VERSION_APP */   // la pone scripts/build.mjs
export const VERSION = typeof VERSION_APP === "undefined" ? "local" : VERSION_APP;
const MAX = 1000, SEMANA = 7 * 86400000;

const TIPOS = { falla: "Algo no funciona", idea: "Idea", aviso: "Aviso molesto", otro: "Otro", encuesta: "Encuesta" };
const ESTADOS = { nuevo: "Nuevo", en_revision: "En revisión", resuelto: "Resuelto", descartado: "Descartado" };
const PANTALLAS = { atajo: "Atajo del ícono", equipo: "Equipo", persona: "Persona", mi: "Mi espacio", horas: "Horas", incidencias: "Incidencias y kudos", reuniones: "Reuniones",
  reunion: "Reunión", nueva: "Nueva reunión", revisar: "Revisar y aplicar", preparar: "Preparar 1:1", "preparar-grupo": "Preparar reunión grupal", pendientes: "Pendientes", ideas: "Banco de ideas", validar: "Por revisar",
  accesos: "Accesos", reglas: "Reglas", desarrollo: "Mi desarrollo", notas: "Notas de mi líder", rendimiento: "Rendimiento", "rendimiento-grupo": "Rendimiento", "rendimiento-persona": "Rendimiento", feedback: "Feedback", tips: "Tips & Tricks", pedidos: "Request Log" };
const pantallaTxt = (p) => (Object.hasOwn(PANTALLAS, p) ? t(PANTALLAS[p]) : p);
const AVISOS = { asignacion: "Asignación nueva", uno_a_uno: "1:1 en 15 minutos", tarea_hoy: "Tareas que vencen hoy", incidencia: "Incidencia nueva", kudos: "Kudos",
  asig_confirmada: "Asignación confirmada", tarea_semana: "Tareas que vencen esta semana", resumen: "Resumen de la mañana (8:30)", ninguno: "Ninguno" };
const SOLO_LIDER = ["uno_a_uno", "asig_confirmada"];

const dia = (ts) => new Date(ts).toLocaleDateString("sv");   // aaaa-mm-dd en hora local

export const hayFeedback = (ctx) => Array.isArray(ctx.data.feedback);
const mios = (ctx) => ctx.data.feedback.filter((f) => f.user_id === ctx.session.user.id);
export const feedbackNuevos = (ctx) => (ctx.isAdmin && hayFeedback(ctx) ? ctx.data.feedback.filter((f) => f.estado === "nuevo").length : 0);
const autor = (ctx, f) => { const p = ctx.data.profiles.find((x) => x.id === f.user_id); return p ? ctx.idx.person(p.person_id)?.full_name ?? p.email : t("Cuenta eliminada"); };

/** Rutas que se abren encima de otra pantalla: no cuentan como "la pantalla donde estaba". */
const ENCIMA = ["nuevo-feedback", "mis-envios", "asignar", "asignacion", "nueva-idea", "nuevo-kudo"];
export function usarPantalla(route, isMember) {
  const ultima = useRef(null);
  if (!ENCIMA.includes(route.page)) ultima.current = isMember && route.page === "equipo" ? "mi" : route.page;
  const p = ultima.current ?? (route.page === "nuevo-feedback" ? "atajo" : route.page);
  return /^[a-z0-9-]{1,40}$/.test(p) ? p : "atajo";
}

const Estado = ({ e }) => html`<span class=${"pill fb-" + e}>${t(ESTADOS[e] ?? e)}</span>`;

/** Respuestas de la encuesta. Solo se muestran las opciones conocidas. */
function Respuestas({ r }) {
  const lista = (x) => (Array.isArray(x) ? x.filter((k) => typeof k === "string" && Object.hasOwn(AVISOS, k)).map((k) => t(AVISOS[k])).join(", ") : "") || "—";
  return html`<dl class="fb-resp"><dt>${t("¿Qué aviso te sirvió?")}</dt><dd>${lista(r?.sirvio)}</dd>
    <dt>${t("¿Cuál te molestó?")}</dt><dd>${lista(r?.molesto)}</dd>
    <dt>${t("¿Qué te falta?")}</dt><dd class="fb-nota">${typeof r?.falta === "string" && r.falta ? r.falta : "—"}</dd></dl>`;
}
const Contenido = ({ f }) => (f.tipo === "encuesta" ? html`<${Respuestas} r=${f.respuestas} />` : html`<p class="fb-nota">${f.nota}</p>`);

// ---------------------------------------------------------------------
// Botón y ventana
// ---------------------------------------------------------------------
export function FeedbackBtn({ onClick }) {
  return html`<button class="fb-btn" onClick=${onClick} aria-label=${t("Enviar feedback")} title=${t("Enviar feedback")}>
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H11l-4 4v-4H4z" /></svg><span>Feedback</span></button>`;
}

export function FeedbackModal({ pantalla, verMios = false, onClose }) {
  const ctx = useApp();
  const { api, reload, markSeen } = ctx;
  const [ver, setVer] = useState(verMios);
  const [tipo, setTipo] = useState(null);
  const [nota, setNota] = useState("");
  const [busy, setBusy] = useState(false);
  const campo = useRef(null);
  useEffect(() => { if (ver) markSeen("feedback"); }, [ver]);
  const elegir = (k) => { setTipo(k); campo.current?.focus(); };
  const enviar = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await api.insert("feedback", [{ tipo, nota: nota.trim(), pantalla, version: VERSION, dispositivo: esteDispositivo() }]);
      toast(t("¡Gracias! Tu feedback fue enviado."));
      onClose(); reload();
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  const lista = mios(ctx);
  return html`<${Modal} title=${t("Enviar feedback")} onClose=${onClose}>
    <div class="seg" role="group" aria-label="Feedback">
      <button type="button" class=${ver ? "" : "on"} aria-pressed=${!ver} onClick=${() => setVer(false)}>${t("Nuevo")}</button>
      <button type="button" class=${ver ? "on" : ""} aria-pressed=${ver} onClick=${() => setVer(true)}>${t("Mis envíos")}${lista.length > 0 && ` (${lista.length})`}</button></div>
    ${ver ? (lista.length === 0 ? html`<${Empty}>${t("Todavía no enviaste nada.")}<//>`
      : html`<ul class="fb-lista">${lista.map((f) => html`<li key=${f.id} class="fb-item">
        <div class="fb-cab"><strong>${t(TIPOS[f.tipo])}</strong><${Estado} e=${f.estado} /><span class="small muted">${fmtDate(dia(f.created_at))}</span></div>
        <${Contenido} f=${f} />
        ${f.respuesta && html`<div class="fb-rta"><span class="small muted">${t("Respuesta de Gus")}</span><p class="fb-nota">${f.respuesta}</p></div>`}</li>`)}</ul>`)
    : html`<form class="fb-form" onSubmit=${enviar}>
      <div class="fb-tipos" role="group" aria-label=${t("Tipo")}>${["falla", "idea", "aviso", "otro"].map((k) => html`<button type="button" key=${k} class=${tipo === k ? "on" : ""} aria-pressed=${tipo === k} onClick=${() => elegir(k)}>${t(TIPOS[k])}</button>`)}</div>
      <label>${t("Cuéntanos en pocas palabras")}<textarea ref=${campo} rows="4" maxlength=${MAX} value=${nota} onInput=${(e) => setNota(e.target.value)}></textarea></label>
      <p class="small muted">${t("Se adjunta: pantalla {p}, versión {v}, {d}.", { p: pantallaTxt(pantalla), v: VERSION, d: esteDispositivo() || "—" })} ${t("Solo lo ve Gus. No escribas datos del equipo.")}</p>
      <div class="row end"><button class="primary" disabled=${busy || !tipo || !nota.trim()}>${t("Enviar")}</button></div></form>`}
  <//>`;
}

// ---------------------------------------------------------------------
// Admin: todos los envíos
// ---------------------------------------------------------------------
function Envio({ f }) {
  const ctx = useApp();
  const [txt, setTxt] = useState(null);   // null = sin editar
  const [busy, setBusy] = useState(false);
  const guardar = async (cambio) => {
    setBusy(true);
    try { await ctx.api.update("feedback", f.id, cambio); await ctx.reload(); if ("respuesta" in cambio) setTxt(null); toast(t("Guardado")); }
    catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  return html`<li class="fb-item">
    <div class="fb-cab"><strong>${t(TIPOS[f.tipo])}</strong><span>${autor(ctx, f)}</span><span class="small muted">${fmtDate(dia(f.created_at))}</span>
      <select class="mini" aria-label=${t("Estado")} disabled=${busy} value=${f.estado} onChange=${(e) => guardar({ estado: e.target.value })}>${Object.entries(ESTADOS).map(([k, l]) => html`<option value=${k}>${t(l)}</option>`)}</select></div>
    <${Contenido} f=${f} />
    <p class="small muted">${[f.pantalla && pantallaTxt(f.pantalla), f.version && t("versión {v}", { v: f.version }), f.dispositivo].filter(Boolean).join(" · ")}</p>
    ${txt === null ? html`${f.respuesta && html`<div class="fb-rta"><span class="small muted">${t("Tu respuesta")}</span><p class="fb-nota">${f.respuesta}</p></div>`}
        ${f.user_id && html`<button class="link small" onClick=${() => setTxt(f.respuesta ?? "")}>${f.respuesta ? t("Editar respuesta") : t("Responder")}</button>`}`
      : html`<form onSubmit=${(e) => { e.preventDefault(); guardar({ respuesta: txt.trim() || null }); }}>
        <label>${t("Tu respuesta")}<textarea rows="2" maxlength=${MAX} value=${txt} onInput=${(e) => setTxt(e.target.value)}></textarea></label>
        <div class="row end mt-s"><button type="button" class="link small" onClick=${() => setTxt(null)}>${t("Cancelar")}</button><button class="primary small" disabled=${busy}>${t("Guardar")}</button></div></form>`}
  </li>`;
}

export function FeedbackView() {
  const { data } = useApp();
  const [tipo, setTipo] = useState("");
  const [estado, setEstado] = useState("");
  if (!data.feedback) return html`<section class="page narrow"><h1>Feedback</h1><p class="warn mt">${t("Falta correr 38_feedback.sql en Supabase.")}</p></section>`;
  const lista = data.feedback.filter((f) => (!tipo || f.tipo === tipo) && (!estado || f.estado === estado));
  const cuantos = (campo, k) => data.feedback.filter((f) => f[campo] === k).length;
  const filtro = (campo, opciones, valor, set, nombre) => html`<label>${nombre}<select value=${valor} onChange=${(e) => set(e.target.value)}>
    <option value="">${t("Todos")} (${data.feedback.length})</option>${Object.entries(opciones).map(([k, l]) => html`<option value=${k}>${t(l)} (${cuantos(campo, k)})</option>`)}</select></label>`;
  return html`<section class="page narrow">
    <header class="page-head"><div><h1>Feedback</h1><p class="muted">${t("Lo que envía el equipo y la encuesta de la primera semana. Cada persona ve solo lo suyo, con el estado y tu respuesta.")}</p></div></header>
    <div class="row filters">${filtro("tipo", TIPOS, tipo, setTipo, t("Tipo"))}${filtro("estado", ESTADOS, estado, setEstado, t("Estado"))}</div>
    ${lista.length === 0 ? html`<${Empty}>${data.feedback.length ? t("Nada con estos filtros.") : t("Todavía no hay envíos.")}<//>`
      : html`<ul class="fb-lista">${lista.map((f) => html`<${Envio} f=${f} key=${f.id} />`)}</ul>`}
  </section>`;
}

// ---------------------------------------------------------------------
// Campanita: al admin, lo nuevo; a la persona, las respuestas que no ha visto
// ---------------------------------------------------------------------
const corto = (s) => (s.length > 90 ? s.slice(0, 90) + "…" : s);
export function campanaFeedback(ctx) {
  if (!hayFeedback(ctx)) return [];
  if (ctx.isAdmin) {
    const n = ctx.data.feedback.filter((f) => f.estado === "nuevo");
    return n.length ? [{ k: "fb", href: "#/feedback", titulo: t("Feedback nuevo"), items: n.map((f) => ({ id: "fb" + f.id, meta: t(TIPOS[f.tipo]) + " · " + autor(ctx, f),
      txt: f.tipo === "encuesta" ? t("Encuesta de la primera semana") : corto(f.nota), when: new Date(f.created_at).getTime() })) }] : [];
  }
  const abierto = (ctx.seen ?? []).some((x) => x.kind === "feedback") ? vistoDesde(ctx, "feedback") : 0;
  const r = mios(ctx).filter((f) => f.respuesta && new Date(f.respondida_at).getTime() > abierto);
  return r.length ? [{ k: "fb", href: "#/mis-envios", titulo: t("Respuesta a tu feedback"), items: r.map((f) => ({ id: "fr" + f.id + f.respondida_at, meta: t(TIPOS[f.tipo]) + " · " + t(ESTADOS[f.estado]),
    txt: corto(f.respuesta), when: new Date(f.respondida_at).getTime() })) }] : [];
}

// ---------------------------------------------------------------------
// Encuesta de la primera semana
// ---------------------------------------------------------------------
/** Anota la primera apertura de la app instalada y dice si ya toca la encuesta. Al admin no le sale. */
export function usarEncuesta({ api, data, me, reload }) {
  const [cerrada, setCerrada] = useState(false);
  const pedida = useRef(false);
  const aplica = !!me && me.role !== "admin" && !me.disabled && Array.isArray(data?.feedback_encuesta);
  const fila = aplica ? data.feedback_encuesta.find((x) => x.user_id === me.id) : null;
  useEffect(() => {
    if (!aplica || fila || pedida.current || !instalada()) return;
    pedida.current = true;
    api.rpc("app_instalada").then(reload, () => { pedida.current = false; });
  }, [aplica, fila]);
  return { toca: !!fila && !fila.estado && !cerrada && Date.now() - new Date(fila.instalada_at).getTime() >= SEMANA, cerrar: () => setCerrada(true) };
}

export function EncuestaModal({ onClose }) {
  const { api, isMember, reload } = useApp();
  const [sirvio, setSirvio] = useState([]);
  const [molesto, setMolesto] = useState([]);
  const [falta, setFalta] = useState("");
  const [busy, setBusy] = useState(false);
  const saltar = () => { onClose(); api.rpc("cerrar_encuesta").then(reload, () => {}); };   // sin red, vuelve a salir otro día
  const enviar = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await api.rpc("cerrar_encuesta", { p_respuestas: { sirvio, molesto, falta: falta.trim() }, p_version: VERSION, p_dispositivo: esteDispositivo() });
      toast(t("¡Gracias por responder!")); onClose(); reload();
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  // "Ninguno" quita las demás opciones, y al revés
  const tocar = (lista, k) => (lista.includes(k) ? lista.filter((x) => x !== k) : k === "ninguno" ? [k] : [...lista.filter((x) => x !== "ninguno"), k]);
  const opciones = (titulo, lista, set) => html`<fieldset class="fb-preg"><legend>${titulo}</legend><div class="fb-tipos">${Object.keys(AVISOS).filter((k) => !isMember || !SOLO_LIDER.includes(k)).map((k) => html`<button type="button" key=${k}
    class=${lista.includes(k) ? "on" : ""} aria-pressed=${lista.includes(k)} onClick=${() => set(tocar(lista, k))}>${t(AVISOS[k])}</button>`)}</div></fieldset>`;
  return html`<${Modal} title=${t("Tu primera semana con la app")} onClose=${saltar}>
    <form class="fb-form" onSubmit=${enviar}>
      <p class="muted">${t("Tres preguntas rápidas. Solo las ve Gus.")}</p>
      ${opciones(t("¿Qué aviso te sirvió?"), sirvio, setSirvio)}
      ${opciones(t("¿Cuál te molestó?"), molesto, setMolesto)}
      <label>${t("¿Qué te falta?")}<textarea rows="2" maxlength=${MAX} value=${falta} onInput=${(e) => setFalta(e.target.value)}></textarea></label>
      <div class="row end"><button type="button" class="link" onClick=${saltar}>${t("Saltar")}</button><button class="primary" disabled=${busy || (!sirvio.length && !molesto.length && !falta.trim())}>${t("Enviar")}</button></div></form>
  <//>`;
}
