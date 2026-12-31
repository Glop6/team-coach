// =====================================================================
//  Cambio 54: app instalable
//  · Service worker (src/sw.js), aviso de versión nueva y "Sin conexión".
//  · Atajos del ícono según el rol, número de pendientes en el ícono.
//  · Guía "Instalar Team Coach": máximo 3 pasos por dispositivo.
// =====================================================================
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import { t, Modal } from "./app.js";

const html = htm.bind(h);

// ---------------------------------------------------------------------
// Dispositivo
// ---------------------------------------------------------------------
const UA = navigator.userAgent;
/** iPad con iPadOS se presenta como Mac: se distingue porque tiene pantalla táctil. */
export const SISTEMA = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1) ? "iphone"
  : /Android/.test(UA) ? "android" : /Windows/.test(UA) ? "windows" : /Mac/.test(UA) ? "mac" : "otro";
export const instalada = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const NOMBRE = { mac: "Mac", windows: "Windows", android: "Android", iphone: "iPhone", otro: "" };
const NAVEGADOR = /Edg\//.test(UA) ? "Edge" : /CriOS|Chrome\//.test(UA) ? "Chrome" : /Firefox|FxiOS/.test(UA) ? "Firefox" : /Safari/.test(UA) ? "Safari" : "";
export const esteDispositivo = () => [NOMBRE[SISTEMA], NAVEGADOR].filter(Boolean).join(" · ");

// ---------------------------------------------------------------------
// Service worker y versiones nuevas
// ---------------------------------------------------------------------
let reg = null, hayNueva = false, promptInstalar = null, recargando = false;
const subs = new Set();
const avisar = () => subs.forEach((f) => f());
const usarEstado = () => { const [, set] = useState(0); useEffect(() => { const f = () => set((x) => x + 1); subs.add(f); return () => subs.delete(f); }, []); };
export const registro = () => reg ?? (navigator.serviceWorker ? navigator.serviceWorker.ready : Promise.reject(new Error("sin service worker")));

// Cambio 63: la versión nueva entra sola al abrir la app o al volver después de 10 minutos, nunca encima de algo sin guardar.
// Cambio 66: y no en el momento, sino en un turno al azar dentro de los 2 minutos siguientes a encontrarla. Así, después de
// publicar, no recargan todos a la vez. El botón "Actualizar" no espera.
// Fuera de esos momentos, o si hay algo escrito, queda el botón "Actualizar".
const RETRASO = 2 * 60000, AUSENTE = 10 * 60000, MARGEN = 30000;   // MARGEN: cuánto se espera a que termine de bajar después de abrir o volver
let hastaCuando = 0, turno = 0, enEspera = null, seFue = 0, usada = false, reintento = null;
const inicial = new Map();   // campo → lo que tenía antes de que la persona lo tocara
const valorDe = (el) => (el.isContentEditable ? el.textContent : el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
const esTexto = (el) => el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "range"].includes(el.type));
function recordar(e) {
  const el = e.target;
  if (el?.matches?.("input,textarea,select,[contenteditable]") && !inicial.has(el)) inicial.set(el, valorDe(el));
}
/** ¿Hay una ventana abierta, algo escrito o elegido en un formulario, o algo guardándose? */
export function haySinGuardar() {
  if (document.querySelector(".modal-bg")) return true;
  for (const [el, v] of inicial) {
    if (!el.isConnected) inicial.delete(el);
    else if (valorDe(el) !== v && (esTexto(el) || el.closest("form"))) return true;
  }
  return usada && !!document.querySelector(".busy");
}
function intentarSola() {
  clearTimeout(reintento);
  if (!hayNueva || recargando || Date.now() > hastaCuando || !navigator.onLine) return;
  const falta = turno - Date.now();
  if (falta > 0) { hastaCuando = turno + MARGEN; reintento = setTimeout(intentarSola, falta); return; }
  if (haySinGuardar()) { reintento = setTimeout(intentarSola, 1000); return; }
  // Por si una versión no llegara a entrar: nunca dos recargas solas seguidas
  try { if (Date.now() - Number(sessionStorage.getItem("tc-actualizada") || 0) < 60000) return; sessionStorage.setItem("tc-actualizada", Date.now()); } catch (_) { return; }
  actualizar();
}
const abrirMargen = () => { hastaCuando = Date.now() + MARGEN; intentarSola(); };

export function iniciarApp() {
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); promptInstalar = e; avisar(); });
  addEventListener("appinstalled", () => { promptInstalar = null; avisar(); });
  if (!("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  const teniaVersion = !!sw.controller;
  for (const ev of ["focusin", "pointerdown", "beforeinput"]) document.addEventListener(ev, recordar, true);
  for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => { usada = true; }, true);
  abrirMargen();
  // Otra ventana se actualizó: esta avisa y se pone al día cuando la persona vuelva a ella
  sw.addEventListener("controllerchange", () => { if (recargando) location.reload(); else if (teniaVersion) { hayNueva = true; avisar(); if (document.visibilityState === "hidden") hastaCuando = 0; } });
  sw.addEventListener("message", (e) => { if (e.data?.tipo === "ir" && /^#\//.test(e.data.hash)) location.hash = e.data.hash; });
  sw.register("sw.js", { updateViaCache: "none" }).then((r) => {
    reg = r;
    const revisar = () => { if (r.waiting && sw.controller) { if (r.waiting !== enEspera) { enEspera = r.waiting; turno = Date.now() + Math.random() * RETRASO; } hayNueva = true; avisar(); intentarSola(); } };
    revisar();
    r.addEventListener("updatefound", () => r.installing?.addEventListener("statechange", revisar));
    const buscar = () => { if (navigator.onLine) r.update().catch(() => {}); };
    setInterval(buscar, 30 * 60000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") { seFue = Date.now(); if (turno < Date.now()) hastaCuando = 0; return; }   // con turno pendiente, recarga aunque no la esté mirando
      buscar();
      if (seFue && Date.now() - seFue > AUSENTE) abrirMargen();
    });
  }).catch(() => {});   // sin service worker la app sigue funcionando como página normal
}

function actualizar() {
  recargando = true;
  if (reg?.waiting) reg.waiting.postMessage("actualizar"); else location.reload();
}

/** Franja superior: sin conexión o versión nueva. */
export function Franjas() {
  usarEstado();
  const [linea, setLinea] = useState(navigator.onLine);
  useEffect(() => {
    const f = () => setLinea(navigator.onLine);
    addEventListener("online", f); addEventListener("offline", f);
    return () => { removeEventListener("online", f); removeEventListener("offline", f); };
  }, []);
  return html`<div class="franjas" role="status" aria-live="polite">
    ${!linea && html`<div class="franja sin-red"><strong>${t("Sin conexión")}</strong> ${t("Lo que cambies no se guardará hasta que vuelvas a tener internet.")}</div>`}
    ${linea && hayNueva && html`<div class="franja">${t("Hay una actualización")} <button class="small" onClick=${actualizar}>${t("Actualizar")}</button></div>`}
  </div>`;
}

export function SinConexion({ onReintentar }) {
  useEffect(() => { addEventListener("online", onReintentar); return () => removeEventListener("online", onReintentar); }, []);
  return html`<main class="center"><div class="aviso-card"><h2>${t("Sin conexión")}</h2>
    <p class="muted">${t("Team Coach necesita internet para mostrar tus datos. Se abrirá sola cuando vuelvas a conectarte.")}</p>
    <button class="primary" onClick=${onReintentar}>${t("Reintentar")}</button></div></main>`;
}

// ---------------------------------------------------------------------
// Ícono: atajos por rol y número
// ---------------------------------------------------------------------
export function ponerAtajos(isMember, puedeAsignar) {
  const k = (isMember ? "persona" : "lider") + (puedeAsignar ? "-asigna" : "");
  try { localStorage.setItem("tc-atajos", k); } catch (_) {}
  const el = document.getElementById("manifest"), href = `manifest-${k}.webmanifest`;
  if (el && el.getAttribute("href") !== href) el.setAttribute("href", href);
}
export const ponerNumero = (n) => { try { (n > 0 ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch?.(() => {}); } catch (_) {} };

// ---------------------------------------------------------------------
// Guía
// ---------------------------------------------------------------------
const I = {
  instalar: html`<path d="M4 5h16v11H4zM9 20h6M12 8v5M9.5 11 12 13.5 14.5 11" />`,
  compartir: html`<path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2" />`,
  mas: html`<path d="M4 4h16v16H4zM12 8v8M8 12h8" />`,
  menu: html`<path d="M12 5.5v.01M12 12v.01M12 18.5v.01" />`,
  abrir: html`<path d="M5 5h14v14H5zM9 12h6M12 9l3 3-3 3" />`,
  inicio: html`<path d="M12 3v9M6.5 7a8 8 0 1 0 11 0" />`,
  campana: html`<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a2 2 0 0 0 3.4 0" />`,
};
const Icono = ({ k }) => html`<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" fill="none" stroke="currentColor" stroke-width=${k === "menu" ? 3 : 1.7} stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg>`;

const pasos = () => {
  const escritorio = (anclar) => [
    ["instalar", t("Instala"), t("En Chrome, pulsa el ícono de instalar al final de la barra de direcciones y luego Instalar.")],
    ["abrir", t("Déjala a mano"), anclar],
    ["inicio", t("Que se abra sola"), t("Escribe chrome://apps en Chrome, haz clic derecho en Team Coach y marca Abrir al iniciar sesión.")],
  ];
  return {
    mac: escritorio(t("Con la app abierta, clic derecho en su ícono del Dock → Opciones → Mantener en el Dock.")),
    windows: escritorio(t("Con la app abierta, clic derecho en su ícono de la barra de tareas → Anclar a la barra de tareas.")),
    android: [
      ["menu", t("Abre el menú"), t("En Chrome, toca los tres puntos de arriba a la derecha.")],
      ["mas", t("Instala"), t("Toca Agregar a la pantalla principal y luego Instalar.")],
      ["campana", t("Activa los avisos"), t("Abre Team Coach desde su ícono nuevo y activa los avisos.")],
    ],
    iphone: [
      ["compartir", t("Toca Compartir"), t("Abre esta página en Safari y toca el botón Compartir.")],
      ["mas", t("Agregar a inicio"), t("Baja en la lista, toca Agregar a inicio y luego Agregar.")],
      ["campana", t("Ábrela desde el ícono"), t("Entra con tu correo desde el ícono nuevo y activa los avisos.")],
    ],
  };
};

export function InstalarModal({ onClose }) {
  usarEstado();
  const [sel, setSel] = useState(SISTEMA === "otro" ? "mac" : SISTEMA);
  const instalar = async () => { const p = promptInstalar; promptInstalar = null; await p.prompt(); avisar(); };
  return html`<${Modal} title=${t("Instalar Team Coach")} onClose=${onClose}>
    <div class="seg" role="group" aria-label=${t("Dispositivo")}>${["mac", "windows", "android", "iphone"].map((k) => html`<button type="button" class=${sel === k ? "on" : ""} aria-pressed=${sel === k} onClick=${() => setSel(k)}>${NOMBRE[k]}</button>`)}</div>
    ${instalada() && sel === SISTEMA && html`<p class="guia-ok">✓ ${t("Ya la estás usando instalada en este dispositivo.")}</p>`}
    ${sel === "iphone" && html`<p class="guia-clave"><strong>${t("En iPhone hay que agregarla a la pantalla de inicio.")}</strong> ${t("Si la usas solo desde Safari, no llegan los avisos.")}</p>`}
    <ol class="guia">${pasos()[sel].map(([k, titulo, txt], i) => html`<li key=${sel + i}><span class="guia-ic"><${Icono} k=${k} /></span><div><strong>${i + 1}. ${titulo}</strong><p>${txt}</p>
      ${i === 0 && promptInstalar && sel === SISTEMA && html`<button class="primary" onClick=${instalar}>${t("Instalar ahora")}</button>`}</div></li>`)}</ol>
  <//>`;
}
