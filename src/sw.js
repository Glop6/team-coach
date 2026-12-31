// =====================================================================
//  Cambio 54: service worker (se compila a sw.js en la raíz con "npm run build")
//  · Guarda SOLO los archivos de la app (lista ARCHIVOS, con su huella). Nunca datos: lo que va a Supabase
//    y la carpeta dashboard/ pasan directo a la red.
//  · Una versión nueva se instala aparte y espera: entra sola al abrir la app o al volver después de un rato, o con el botón "Actualizar" (src/instalar.js).
//  · Recibe los avisos (push), los muestra y abre la app en el lugar correcto.
// =====================================================================
import { SUPABASE_URL } from "./config.js";

/* global VERSION, ARCHIVOS */   // los pone scripts/build.mjs
const CACHE = "team-coach-" + VERSION;
const BASE = new URL("./", self.location).href;
const INICIO = BASE + "index.html";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

self.addEventListener("install", (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(Object.entries(ARCHIVOS).map(async ([ruta, huella]) => {
      const r = await fetch(BASE + ruta, { cache: "reload" });
      if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
      // Si la publicación va a medias (archivos de dos versiones), no se instala: se reintenta después
      if (hex(await crypto.subtle.digest("SHA-256", await r.clone().arrayBuffer())) !== huella) throw new Error(`${ruta}: otra versión`);
      await cache.put(BASE + ruta, r);
    }));
  } catch (x) { await caches.delete(CACHE); throw x; }
})()));

self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("team-coach-") && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener("message", (e) => { if (e.data === "actualizar") self.skipWaiting(); });

const SIN_CONEXION = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Team Coach</title>
<body style="font:16px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;text-align:center"><div><h1>Sin conexión · No connection</h1><p><a href="${BASE}">Team Coach</a></p></div>`;

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || !request.url.startsWith(BASE)) return;
  const ruta = request.url.slice(BASE.length).split(/[?#]/)[0];
  if (request.mode === "navigate") {
    if (ruta === "" || ruta === "index.html") e.respondWith(caches.open(CACHE).then((c) => c.match(INICIO)).then((r) => r ?? fetch(request)));
    else e.respondWith(fetch(request).catch(() => new Response(SIN_CONEXION, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
    return;
  }
  if (ARCHIVOS[ruta]) e.respondWith(caches.open(CACHE).then((c) => c.match(BASE + ruta)).then((r) => r ?? fetch(request)));
});

// ---------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------
const TXT = {
  es: { asignacion: "Toca para ver los detalles", uno_a_uno: "Tu preparación te espera", ok: "Entendido", ver: "Ver" },
  en: { asignacion: "Tap to see the details", uno_a_uno: "Your prep is waiting", ok: "Got it", ver: "Open" },
};
const numero = (n) => { try { return n > 0 ? self.navigator.setAppBadge?.(n) : self.navigator.clearAppBadge?.(); } catch (_) { return null; } };

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch (_) {}
  const tx = TXT[d.lang] ?? TXT.en;
  const alta = ["asignacion", "uno_a_uno", "coverage", "prueba"].includes(d.tipo);
  const opciones = {
    body: tx[d.tipo] ?? "", icon: BASE + "icons/icon-192.png", badge: BASE + "icons/badge-96.png",
    tag: d.id ?? "team-coach", silent: !alta, requireInteraction: d.tipo === "asignacion", data: d,
    actions: d.tipo === "asignacion" ? [{ action: "entendido", title: tx.ok }, { action: "ver", title: tx.ver }] : [],
  };
  // Siempre se muestra algo: Safari quita el permiso si llega un aviso y no aparece
  e.waitUntil(Promise.all([self.registration.showNotification(d.titulo || "Team Coach", opciones), Number.isInteger(d.n) ? numero(d.n) : null]));
});

async function abrir(url) {
  const destino = BASE + (String(url ?? "").startsWith("#/") ? url : "#/");
  const abiertas = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((c) => c.url.startsWith(BASE) && !c.url.startsWith(BASE + "dashboard/"));
  if (abiertas.length) {
    const c = abiertas.find((x) => x.focused) ?? abiertas[0];
    c.postMessage({ tipo: "ir", hash: destino.slice(BASE.length) });
    return c.focus();
  }
  return self.clients.openWindow(destino);
}

self.addEventListener("notificationclick", (e) => {
  const d = e.notification.data ?? {};
  e.notification.close();
  e.waitUntil((async () => {
    if (e.action === "entendido" && d.token) {
      try {
        const r = await fetch(SUPABASE_URL + "/functions/v1/avisos", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "entendido", id: d.id, token: d.token }) });
        if (r.ok) return Number.isInteger(d.n) ? numero(d.n - 1) : null;
      } catch (_) { /* sin red: se abre la app */ }
    }
    return abrir(d.url);
  })());
});
