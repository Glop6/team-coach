// =====================================================================
//  Cambio 66: códigos cortos de los fallos de carga de Performance (la app y el dashboard) y su registro
//  PERF-TIMEOUT  la base cortó la consulta por tiempo
//  PERF-POOL     la base no tenía conexiones libres o no respondía
//  PERF-RED      no hubo respuesta: conexión de la persona, o más de 20 s de espera
//  PERF-SQL      cualquier otro error de la base
//  Se guardan en el dispositivo y se mandan juntos cuando algo vuelve a cargar bien (perf.errores_carga, SQL 49).
// =====================================================================
const CLAVE = "tc-perf-errores", MAX = 10;

export function codigoPerf(e, estado = 0) {
  const c = String(e?.code ?? ""), m = String(e?.message ?? e ?? "");
  if (c === "57014" || /statement timeout/i.test(m)) return "PERF-TIMEOUT";
  if (/^PGRST00\d$|^53\d{3}$|^57P0\d$|^08/.test(c) || estado >= 502 || /connection pool/i.test(m)) return "PERF-POOL";
  if ((!c || c === "20") && !(estado >= 400) && /fetch|network|load failed|abort|timed? ?out/i.test(m)) return "PERF-RED";
  return "PERF-SQL";
}

const leer = () => { try { const l = JSON.parse(localStorage.getItem(CLAVE)); return Array.isArray(l) ? l : []; } catch (_) { return []; } };

export function anotarError({ codigo, seccion = null, detalle = "", version = "" }) {
  try { localStorage.setItem(CLAVE, JSON.stringify([...leer(), { t: new Date().toISOString(), codigo, seccion, detalle: String(detalle).slice(0, 300), version }].slice(-MAX))); } catch (_) {}
}

/** enviar(lista) → promesa. Si falla, se conservan para la próxima. */
export async function mandarErrores(enviar) {
  const lista = leer();
  if (!lista.length) return;
  try { await enviar(lista); localStorage.removeItem(CLAVE); } catch (_) {}
}
