// =====================================================================
//  Cambio 54: avisos (Web Push) en este dispositivo y preferencias de cada persona
//  Quién recibe qué y cuándo lo decide la base (supabase/37_app_instalable.sql). Aquí: activar el dispositivo,
//  detectar si están bloqueados y explicar cómo activarlos, probar, elegir tipos y quitar dispositivos.
// =====================================================================
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, srv, Modal } from "./app.js";
import { SISTEMA, instalada, registro, esteDispositivo } from "./instalar.js";

const html = htm.bind(h);
const APAGADO = "tc-avisos-off", OCULTO = "tc-avisos-despues", REGISTRADO = "tc-avisos-reg";
const leer = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const poner = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_) {} };

/** ¿Esta cuenta ya tiene avisos? Antes del lanzamiento, solo el admin y las cuentas de prueba. */
export const avisosAbiertos = (ctx) => { const c = ctx.data.avisos_config; return !!c && (ctx.isAdmin || c.todos === true || (c.piloto ?? []).includes(ctx.session.user.id)); };

/** instalar (iPhone sin instalar) · no (navegador sin avisos) · bloqueado · apagado · activo */
async function estadoAqui() {
  if (SISTEMA === "iphone" && !instalada()) return "instalar";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "no";
  if (Notification.permission === "denied") return "bloqueado";
  if (Notification.permission !== "granted" || leer(APAGADO)) return "apagado";
  return (await (await registro()).pushManager.getSubscription()) ? "activo" : "apagado";
}

const aBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const igual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

async function suscribir(api) {
  const r = await registro();
  const clave = aBytes(await api.avisosClave());
  let s = await r.pushManager.getSubscription();
  // Si cambió la clave VAPID, la suscripción anterior ya no sirve
  if (s?.options?.applicationServerKey && !igual(new Uint8Array(s.options.applicationServerKey), clave)) { await s.unsubscribe(); s = null; }
  // Ya estaba registrado y el servidor lo borró porque no servía: se crea uno nuevo
  if (s && leer(REGISTRADO) === s.endpoint && !(await api.misDispositivos()).some((d) => d.endpoint === s.endpoint)) { await s.unsubscribe(); s = null; }
  // Recién instalado, Chrome a veces tarda en registrarse con su servicio de avisos: no se deja el botón esperando sin fin
  s ??= await Promise.race([r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: clave }),
    new Promise((_, no) => setTimeout(() => no(new Error("El navegador está tardando en activar los avisos. Espera un minuto y vuelve a intentarlo.")), 20000))]);
  const j = s.toJSON();
  await api.rpc("registrar_push", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_dispositivo: esteDispositivo() });
  poner(REGISTRADO, j.endpoint);
}
/** Al abrir la app: si este dispositivo ya tenía permiso, renueva su registro (cambia con cada sesión). */
export async function renovarAvisos(api) {
  try { if ("Notification" in window && Notification.permission === "granted" && !leer(APAGADO) && (SISTEMA !== "iphone" || instalada())) await suscribir(api); } catch (_) {}
}
/** Al salir, apagar los avisos o perder el acceso (api = null): este dispositivo deja de recibirlos.
 *  Basta con borrarlo en el servidor. Cancelar la suscripción en el navegador y crearla otra vez enseguida (salir y
 *  volver a entrar) deja en Chrome una dirección que ya no recibe nada; solo se cancela si no se pudo borrar. */
export async function quitarDispositivo(api) {
  try {
    const s = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
    poner(REGISTRADO, null);
    if (!s) return;
    if (api && await api.quitarPush(s.endpoint).then(() => true, () => false)) return;
    await s.unsubscribe();
  } catch (_) {}
}

// ---------------------------------------------------------------------
// Cómo desbloquear, paso a paso
// ---------------------------------------------------------------------
const pasosNavegador = () => (SISTEMA === "iphone" ? [t("Abre Ajustes → Notificaciones → Team Coach."), t("Activa Permitir notificaciones y Sonidos."), t("Vuelve a abrir Team Coach desde su ícono.")]
  : SISTEMA === "android" ? [t("Mantén presionado el ícono de Team Coach y toca la i (Información)."), t("Entra a Notificaciones y actívalas."), t("Vuelve a abrir Team Coach.")]
  : [t("Haz clic en el ícono a la izquierda de la dirección (en la app instalada: ⋮ → Información de la app)."), t("En Notificaciones, elige Permitir."), t("Recarga la página.")]);
const pasosSistema = () => ({
  mac: [t("Abre Ajustes del Sistema → Notificaciones."), t("Entra a Team Coach y a Google Chrome, y activa Permitir notificaciones en las dos."), t("Revisa que no esté activo un modo de Concentración (No molestar).")],
  windows: [t("Abre Configuración → Sistema → Notificaciones."), t("Activa Notificaciones y también Team Coach y Google Chrome en la lista."), t("Revisa que No molestar esté apagado.")],
  android: pasosNavegador(), iphone: pasosNavegador(),
}[SISTEMA] ?? pasosNavegador());
const Pasos = ({ lista }) => html`<ol class="av-pasos">${lista.map((x) => html`<li>${x}</li>`)}</ol>`;

const TIPOS = () => [
  ["asignacion", t("Asignación nueva"), t("Al instante, con sonido")],
  ["uno_a_uno", t("1:1 en 15 minutos"), t("Al instante, con sonido"), "lider"],
  ["tarea_hoy", t("Tareas que vencen hoy"), t("En el resumen; si aparece después, al instante y sin sonido")],
  ["incidencia", t("Incidencia nueva"), t("Al instante, sin sonido")],
  ["kudos", t("Kudos"), t("En el resumen de la mañana")],
  ["asig_confirmada", t("Asignación confirmada"), t("En el resumen de la mañana"), "lider"],
  ["tarea_semana", t("Tareas que vencen esta semana"), t("En el resumen de la mañana")],
  ["tip", t("Tips nuevos"), t("En el resumen de la mañana")],
  ["coverage", t("Mañana estás en coverage"), t("El día anterior a las 17:00, con sonido, y en el resumen del día")],
  ["coverage_cambio", t("Cambios en tu coverage"), t("Al instante, sin sonido")],
  ["coverage_feriado", t("Feriados y coverage"), t("Al instante, sin sonido")],
  ["prioridades", t("Cambios en tus prioridades"), t("Al instante, sin sonido")],
  ["daily", t("Lead de la semana"), t("El jueves anterior")],
  ["coverage_gestion", t("Gestión del coverage: choques y cierre de mes"), t("Al instante, sin sonido"), "asigna"],
  ["feedback", t("Feedback nuevo"), t("Al instante, sin sonido"), "admin"],
  ["resumen", t("Resumen de la mañana (8:30)"), t("Si no hay nada, no se envía")],
];

export function AvisosModal({ onClose, onInstalar }) {
  const { api, data, isAdmin, isMember, session } = useApp();
  const [estado, setEstado] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [subs, setSubs] = useState([]);
  const [prueba, setPrueba] = useState(null);   // null | "enviado" | "no"
  const [busy, setBusy] = useState(false);
  const cargar = async () => {
    setEstado(await estadoAqui().catch(() => "no"));
    const [p, s] = await Promise.all([api.select("aviso_prefs", { user_id: session.user.id }).catch(() => null), api.misDispositivos().catch(() => [])]);
    setPrefs(p ? p[0]?.prefs ?? {} : null); setSubs(s);
  };
  useEffect(() => { cargar(); const f = () => document.visibilityState === "visible" && estadoAqui().then(setEstado, () => {}); document.addEventListener("visibilitychange", f); return () => document.removeEventListener("visibilitychange", f); }, []);
  const con = (f) => async () => { setBusy(true); try { await f(); } catch (x) { toast(srv(x.message), "bad"); } setBusy(false); };
  // El permiso se pide directo en el clic: Safari no lo acepta después de una espera
  const activar = con(async () => {
    const permiso = await Notification.requestPermission();
    if (permiso === "granted") { poner(APAGADO, null); await suscribir(api); toast(t("Avisos activados en este dispositivo")); }
    await cargar();
  });
  const apagar = con(async () => { poner(APAGADO, "1"); await quitarDispositivo(api); setPrueba(null); await cargar(); });
  const probar = con(async () => { const r = await api.avisosProbar(); if (!r.enviados) throw new Error("No se pudo enviar el aviso de prueba. Apaga y vuelve a activar los avisos."); setPrueba("enviado"); });
  const cambiar = async (k) => {
    const antes = prefs, nuevo = { ...prefs, [k]: prefs[k] === false };
    setPrefs(nuevo);
    try { await api.upsert("aviso_prefs", [{ user_id: session.user.id, prefs: nuevo }]); } catch (x) { setPrefs(antes); toast(srv(x.message), "bad"); }
  };
  return html`<${Modal} title=${t("Mis avisos")} onClose=${onClose}>
    <section class="av-aqui">
      <h3>${t("En este dispositivo")}</h3>
      ${estado === "instalar" && html`<p>${t("En iPhone los avisos solo llegan si agregas Team Coach a la pantalla de inicio.")}</p><button class="primary" onClick=${onInstalar}>${t("Ver cómo instalarla")}</button>`}
      ${estado === "no" && html`<p>${t("Este navegador no es compatible con los avisos. Usa Chrome o instala la app.")}</p>`}
      ${estado === "bloqueado" && html`<p class="late-t"><strong>${t("Los avisos están bloqueados.")}</strong> ${t("Para activarlos:")}</p><${Pasos} lista=${pasosNavegador()} />`}
      ${estado === "apagado" && html`<p>${t("Los avisos están apagados aquí.")}</p><button class="primary" disabled=${busy} onClick=${activar}>${busy ? t("Activando…") : t("Activar avisos")}</button>`}
      ${estado === "activo" && html`<p>✓ ${t("Los avisos están activados.")}</p>
        <div class="row"><button disabled=${busy} onClick=${probar}>${t("Enviar aviso de prueba")}</button><button class="link small" disabled=${busy} onClick=${apagar}>${t("Apagar aquí")}</button></div>
        ${prueba === "enviado" && html`<div class="row mt-s"><span>${t("¿Te llegó?")}</span><button class="small" onClick=${() => { setPrueba(null); toast(t("Listo")); }}>${t("Sí")}</button><button class="small" onClick=${() => setPrueba("no")}>${t("No")}</button></div>`}
        ${prueba === "no" && html`<p class="mt-s"><strong>${t("Tu sistema los está bloqueando.")}</strong> ${t("Para activarlos:")}</p><${Pasos} lista=${pasosSistema()} />`}`}
    </section>
    ${prefs && html`<section><h3>${t("Qué avisos quiero")}</h3>
      <ul class="av-tipos">${TIPOS().filter((x) => (x[3] !== "lider" || !isMember) && (x[3] !== "admin" || (isAdmin && data.feedback)) && (x[3] !== "asigna" || isAdmin || data.asig?.puede)).map(([k, l, d]) => html`<li key=${k}><label class="check"><input type="checkbox" checked=${prefs[k] !== false} onChange=${() => cambiar(k)} /><span>${l}<span class="small muted">${d}</span></span></label></li>`)}</ul>
      <p class="small muted">${t("Máximo 3 por hora. Sin avisos de 19:00 a 8:00 ni fines de semana (hora de Bolivia).")}</p></section>`}
    ${subs.length > 0 && html`<section><h3>${t("Mis dispositivos")}</h3>
      <ul class="av-disp">${subs.map((s) => html`<li key=${s.id}><span>${s.dispositivo || t("Dispositivo")}</span><button class="link small" onClick=${con(async () => { await api.remove("push_subs", s.id); await cargar(); })}>${t("Quitar")}</button></li>`)}</ul>
      <p class="small muted">${t("Si vuelves a abrir la app en un dispositivo quitado, se activa otra vez. Para apagarlo, usa Apagar aquí en ese dispositivo.")}</p></section>`}
  <//>`;
}

/** Invitación corta arriba de la app (una vez) y alerta si quedaron bloqueados. */
export function InvitarAvisos({ onAvisos, onInstalar }) {
  const ctx = useApp();
  const [estado, setEstado] = useState(null);
  const [oculto, setOculto] = useState(() => leer(OCULTO));
  useEffect(() => { estadoAqui().then(setEstado, () => {}); }, []);
  if (!avisosAbiertos(ctx) || !["instalar", "bloqueado", "apagado"].includes(estado) || oculto === estado || leer(APAGADO)) return null;
  const cerrar = () => { poner(OCULTO, estado); setOculto(estado); };
  return html`<div class="franja av-inv"><span>${estado === "bloqueado" ? t("Los avisos están bloqueados en este dispositivo.") : estado === "instalar" ? t("Instala Team Coach en tu iPhone para recibir avisos.") : t("Activa los avisos para enterarte de asignaciones y 1:1.")}</span>
    <button class="small" onClick=${estado === "instalar" ? onInstalar : onAvisos}>${estado === "bloqueado" ? t("Cómo activarlos") : estado === "instalar" ? t("Ver cómo") : t("Activar")}</button>
    <button class="icon" aria-label=${t("Cerrar")} onClick=${cerrar}>✕</button></div>`;
}

/** Accesos (admin): lanzar a todos y cuentas de prueba. */
export function LanzarAvisos() {
  const { api, data, idx, reload } = useApp();
  const c = data.avisos_config;
  if (!c) return html`<p class="warn mt">${t("Falta correr 37_app_instalable.sql en Supabase.")}</p>`;
  const guardar = async (value) => { try { await api.updateWhere("app_config", { key: "avisos" }, { value }); await reload(); } catch (x) { toast(srv(x.message), "bad"); } };
  const piloto = c.piloto ?? [];
  const cuentas = data.profiles.filter((p) => p.role !== "admin" && !p.disabled);
  const nombre = (p) => idx.person(p.person_id)?.full_name ?? p.email;
  const lanzar = () => { if (confirm(c.todos ? t("¿Volver a dejarla solo para ti y las cuentas de prueba?") : t("¿Lanzar a todos? Cada persona verá cómo instalar la app y activar sus avisos."))) guardar({ ...c, todos: !c.todos }); };
  return html`<section class="block av-lanzar"><h2>${t("App y avisos")}</h2>
    <p class="muted">${c.todos ? t("Lanzada: todo el equipo puede instalarla y recibir avisos.") : t("En prueba: solo tú y las cuentas que elijas ven la instalación y reciben avisos.")}</p>
    ${!c.todos && html`<div class="row"><label>${t("Agregar cuenta de prueba")}<select value="" onChange=${(e) => e.target.value && guardar({ ...c, piloto: [...piloto, e.target.value] })}>
      <option value="">—</option>${cuentas.filter((p) => !piloto.includes(p.id)).sort((a, b) => nombre(a).localeCompare(nombre(b))).map((p) => html`<option value=${p.id}>${nombre(p)}</option>`)}</select></label></div>
      ${piloto.length > 0 && html`<div class="asig-chips">${piloto.map((id) => { const p = data.profiles.find((x) => x.id === id); return html`<button class="pill" onClick=${() => guardar({ ...c, piloto: piloto.filter((x) => x !== id) })}>${p ? nombre(p) : id.slice(0, 8)} ✕</button>`; })}</div>`}`}
    <button class=${"mt-s" + (c.todos ? "" : " primary")} onClick=${lanzar}>${c.todos ? t("Volver a modo de prueba") : t("Lanzar a todos")}</button>
  </section>`;
}
