// Cambio 43: monitoreo diario de Team Coach (lo corre .github/workflows/monitor.yml; también se puede correr a mano).
// Usa SOLO la clave pública de src/config.js: no necesita ni guarda claves de servicio.
//   node scripts/monitor.mjs
// Variables opcionales (para probar contra la copia local): SUPABASE_URL, SUPABASE_KEY, PAGES_URL,
// MAX_HORAS_BAMBOO (80), MAX_DB_MB (400), REGISTRO_CERRADO (1 = falla si cualquiera puede registrarse).
// Sale con código 1 si algo está mal: GitHub marca la corrida como fallida y avisa por correo.
import { readFileSync, appendFileSync } from "node:fs";

const config = readFileSync(new URL("../src/config.js", import.meta.url), "utf8");
const deConfig = (k) => (config.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`)) || [])[1];
const URL_SB = process.env.SUPABASE_URL || deConfig("SUPABASE_URL");
const KEY = process.env.SUPABASE_KEY || deConfig("SUPABASE_KEY");
const PAGES = process.env.PAGES_URL ?? "https://glop6.github.io/team-coach/";
const MAX_HORAS_BAMBOO = Number(process.env.MAX_HORAS_BAMBOO || 80); // cubre el fin de semana (el cron corre lun–vie)
const MAX_DB_MB = Number(process.env.MAX_DB_MB || 400);              // el plan gratis permite 500 MB
const REGISTRO_CERRADO = (process.env.REGISTRO_CERRADO ?? "1") === "1";

// Tablas que nadie sin sesión debe poder leer (si se agrega una tabla, sumarla aquí).
const TABLAS = {
  public: ["action_comments", "actions", "ai_generations", "bamboo_ai_cache", "bamboo_days", "bamboo_employees",
    "bamboo_goals", "bamboo_private", "bamboo_pto", "bamboo_sync_log", "bamboo_training", "group_leads", "groups",
    "holiday_choices", "holiday_moves", "ideas", "incidents", "insight_edits", "insights", "meetings", "people",
    "profiles", "reviews", "rule_changes", "rule_config", "rule_excluded", "rule_holidays", "rule_schedules",
    "suggestion_updates", "suggestions", "translations", "user_seen",
    "app_config", "aviso_prefs", "push_subs", "senales", "uno_a_uno"],
  perf: ["ai_usage", "app_settings", "data_epoch", "import_undo", "people", "qa_categories", "qa_records", "records",
    "upload_batches", "uploaders", "res_casos", "res_qa", "res_horario", "res_entregables", "resumen_pendiente", "errores_carga"],
};
const FUNCIONES = ["coach", "ai-proxy", "bamboo-sync", "avisos"];

const fallas = [], avisos = [], bien = [];
const H = { apikey: KEY };
async function pedir(url, opts = {}) {
  for (let intento = 1; ; intento++) {
    try { return await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) }); }
    catch (e) { if (intento >= 3) throw e; await new Promise((r) => setTimeout(r, 5000 * intento)); }
  }
}
async function revisar(nombre, fn) {
  try { const r = await fn(); if (r) bien.push(`${nombre}: ${r}`); }
  catch (e) { fallas.push(`${nombre}: ${e.message}`); }
}
const horasDesde = (t) => (Date.now() - new Date(t).getTime()) / 3600000;

// 1) La página publicada responde
if (PAGES) for (const [nombre, ruta] of [["App", ""], ["Dashboard", "dashboard/"]]) {
  await revisar(`Página ${nombre}`, async () => {
    const r = await pedir(PAGES + ruta);
    const html = await r.text();
    if (r.status !== 200) throw new Error(`respondió ${r.status}`);
    if (!/<html/i.test(html) || !/<script/i.test(html)) throw new Error("respondió, pero no parece la app");
    return "responde";
  });
}

// 2) Estado de la base (esta llamada además mantiene activo el proyecto del plan gratis)
await revisar("Base de datos", async () => {
  const r = await pedir(`${URL_SB}/rest/v1/rpc/estado_monitor`, { method: "POST", headers: { ...H, "content-type": "application/json" }, body: "{}" });
  const txt = await r.text();
  if (r.status === 540 || /paused|inactive/i.test(txt)) throw new Error("el proyecto parece PAUSADO: restáuralo en el panel de Supabase");
  if (r.status !== 200) throw new Error(`estado_monitor respondió ${r.status}: ${txt.slice(0, 150)}`);
  const e = JSON.parse(txt);
  const b = e.bamboo || {};
  if (!b.ultima_exitosa) fallas.push("Bamboo: nunca terminó bien una actualización");
  else {
    const h = horasDesde(b.ultima_exitosa);
    if (h > MAX_HORAS_BAMBOO) fallas.push(`Bamboo: la última actualización buena fue hace ${Math.round(h)} h (máx. ${MAX_HORAS_BAMBOO} h)`);
    else bien.push(`Bamboo: última actualización buena hace ${Math.round(h)} h`);
  }
  if (b.ultima_ok === false) fallas.push("Bamboo: la última actualización falló (revisa Bamboo → registro; ¿clave vencida?)");
  if (b.ultima_terminada === false && b.ultima && horasDesde(b.ultima) > 1) fallas.push("Bamboo: la última actualización quedó sin terminar");
  if (b.ia_ok === false) fallas.push("Bamboo: la parte de IA falló (¿sin créditos de Anthropic o modelo retirado?)");
  const c = e.cron || {};
  if (c.activo === null || c.activo === undefined) avisos.push("pg_cron: no se pudo leer (normal en la copia local)");
  else if (!c.activo) fallas.push("pg_cron: el trabajo bamboo-sync está desactivado");
  else if (c.ultimo_estado === "failed") fallas.push("pg_cron: la última corrida de bamboo-sync falló");
  else bien.push(`pg_cron: activo, última corrida ${c.ultimo_estado ?? "—"}`);
  if (e.db_mb > MAX_DB_MB) fallas.push(`Espacio: la base usa ${e.db_mb} MB (aviso desde ${MAX_DB_MB}; el plan gratis permite 500)`);
  else bien.push(`Espacio: ${e.db_mb} MB de 500`);
  return null;
});

// 3) Sin sesión no se recibe ningún dato
await revisar("Sin sesión: tablas", async () => {
  const abiertas = [];
  for (const [esquema, lista] of Object.entries(TABLAS)) for (const t of lista) {
    const r = await pedir(`${URL_SB}/rest/v1/${t}?select=*&limit=1`, { headers: { ...H, "Accept-Profile": esquema } });
    const txt = await r.text();
    if (r.status === 200 && txt.trim() !== "[]") abiertas.push(`${esquema}.${t}`);
    else if (r.status >= 500) throw new Error(`${esquema}.${t} respondió ${r.status}`);
  }
  if (abiertas.length) throw new Error(`¡se pueden leer sin sesión!: ${abiertas.join(", ")}`);
  return `ninguna de las ${TABLAS.public.length + TABLAS.perf.length} tablas entrega datos`;
});
await revisar("Sin sesión: API pública", async () => {
  const r = await pedir(`${URL_SB}/rest/v1/`, { headers: H });
  const d = await r.json().catch(() => ({}));
  const rutas = Object.keys(d.paths || {}).filter((p) => p !== "/" && p !== "/rpc/estado_monitor");
  if (rutas.length) throw new Error(`la API pública muestra: ${rutas.join(", ")}`);
  return "no muestra tablas ni funciones";
});
await revisar("Sin sesión: Edge Functions", async () => {
  const abiertas = [];
  for (const f of FUNCIONES) {
    const r = await pedir(`${URL_SB}/functions/v1/${f}`, { method: "POST", headers: { ...H, "content-type": "application/json" }, body: "{}" });
    await r.text();
    if (r.status !== 401 && r.status !== 403) abiertas.push(`${f} (${r.status})`);
  }
  if (abiertas.length) throw new Error(`responden sin sesión: ${abiertas.join(", ")}`);
  return `las ${FUNCIONES.length} piden sesión`;
});
await revisar("Registro", async () => {
  const r = await pedir(`${URL_SB}/auth/v1/settings`, { headers: H });
  const s = await r.json();
  if (s.external?.anonymous_users) throw new Error("los usuarios anónimos están activados");
  if (REGISTRO_CERRADO && s.disable_signup === false) throw new Error("cualquiera puede crear una cuenta (Authentication → Sign In / Providers → desactiva \"Allow new users to sign up\")");
  return s.disable_signup ? "cerrado (solo el admin crea cuentas)" : "abierto";
});

const informe = [
  `## Monitoreo Team Coach · ${new Date().toISOString()}`,
  ...fallas.map((x) => `- ❌ ${x}`), ...avisos.map((x) => `- ⚠️ ${x}`), ...bien.map((x) => `- ✅ ${x}`),
].join("\n");
console.log(informe);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, informe + "\n");
process.exit(fallas.length ? 1 : 0);
