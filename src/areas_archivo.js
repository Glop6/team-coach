// =====================================================================
//  Tabla de áreas (Cambio 58): leer el archivo, unificar los nombres y armar la copia para el cliente. Sin pantalla ni red.
//  Columnas: CodeRoad Resource | Primary Area | Secondary Area | Tertiary Area | Quaternary Area (en cualquier lugar de la hoja).
//  Cada celda queda como { txt, k }: el texto original y las claves de sus áreas ("LP Build | Postings" → ["lp", "post"]).
//  Si se agrega una clave, también va en privado.areas_limpias (41_areas.sql).
// =====================================================================
import { parecido, personaPorNombre } from "./coverage_archivo.js";

export const COLUMNAS = ["CodeRoad Resource", "Primary Area", "Secondary Area", "Tertiary Area", "Quaternary Area"];
//  clave: [nombre en Team Coach, nombre en la tabla del cliente, cómo puede venir escrita (sin "MS Support - ")]
const AREAS = {
  ss: ["Site Services", "MS Support - Site Services", /^site services?$/],
  lp: ["LPs", "MS Support - LP Build", /^lps?( builds?)?$/],
  post: ["Posting", "MS Support - Posting", /^postings?$/],
  sne: ["SNE", "MS Support - SNE", /^sne$/],
  sonic: ["SONIC", "MS Support - SONIC", /^sonic$/],
  seo: ["Core SEO", "MS Support - Core SEO", /^core seo$/],
  design: ["Design Grooming", "MS Support - Design Grooming", /^design grooming$/],
  ops: ["MS Ops Support", "MS Ops Support", /^(ms )?ops support$/],
  audit: ["Audit Agent", "Audit Agent", /^audit agents?$/],
  rep: ["Reputation Support", "Reputation Support", /^reputation support$/],
  lead: ["Team Lead", "Team Lead", /^team lead$/],
};
export const CLAVES = Object.keys(AREAS);
export const SIN_CAPACIDAD = ["lead", "rep"];   // no cuentan en la capacidad de ningún área
export const areaTxt = (k) => AREAS[k]?.[0] ?? k;

const PREFIJO = "MS Support - ";
const limpio = (v) => String(v ?? "").replace(/\s+/g, " ").trim();   // \s incluye el espacio duro de Google Sheets
const norm = (s) => limpio(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** Nombre sin "(Old*)" ni "(New*)". */
export const sinMarca = (n) => limpio(String(n ?? "").replace(/\(\s*(old|new)\s*\*?\s*\)/gi, " "));

/** Celda → { txt, k, raras }. raras = partes que no se reconocen. resp: { parte: clave } elegidas a mano. */
export function leerArea(v, resp = {}) {
  const txt = limpio(v), k = [], raras = [];
  for (const parte of txt.split("|").map(limpio).filter(Boolean)) {
    const q = norm(parte).replace(/^ms support ?[-–—] ?/, "");
    const clave = CLAVES.find((c) => AREAS[c][2].test(q)) ?? resp[parte];
    if (!clave) raras.push(parte); else if (!k.includes(clave)) k.push(clave);
  }
  return { txt, k, raras };
}
/** Texto para la tabla del cliente de una celda editada en Team Coach. */
export const textoDe = (k) => k.map((c, i) => (i ? AREAS[c][1].replace(PREFIJO, "") : AREAS[c][1])).join(" | ");
/** Cómo se ve una celda en Team Coach. */
export const celdaTxt = (c) => (c?.k?.length ? c.k.map(areaTxt).join(" + ") : c?.txt ?? "");
export const igualCelda = (a, b) => (a?.txt ?? "") === (b?.txt ?? "") && (a?.k ?? []).join() === (b?.k ?? []).join();

/** matrices: [[celda, …], …] por hoja → filas [{ n, nombre, celdas: [4 textos] }], o null si no está la tabla. */
export function leerTabla(matrices) {
  for (const m of matrices) {
    const i = m.findIndex((f) => f.some((x) => norm(x) === "coderoad resource") && f.some((x) => norm(x) === "primary area"));
    if (i < 0) continue;
    const col = COLUMNAS.map((c) => m[i].findIndex((x) => norm(x) === norm(c)));
    return m.slice(i + 1).map((f, j) => ({ n: i + j + 2, nombre: limpio(f[col[0]]), celdas: col.slice(1).map((c) => (c < 0 ? "" : limpio(f[c]))) })).filter((f) => f.nombre);
  }
  return null;
}
/** Hojas de leerXlsx → matrices (conserva el número de fila). */
export const matrizDe = (hoja) => { const m = []; for (const f of hoja.filas) { while (m.length < f.n) m.push([]); for (const c of f.celdas) m[f.n - 1][c.c] = c.v; } return m.map((f) => Array.from(f, (x) => x ?? "")); };

export function leerCsv(txt) {
  const s = txt.replace(/^\uFEFF/, ""), linea = s.split(/\r?\n/, 1)[0];
  const sep = ["\t", ";", ","].map((c) => [c, linea.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const out = [[]];
  let v = "", com = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (com) { if (c !== '"') v += c; else if (s[i + 1] === '"') { v += '"'; i++; } else com = false; }
    else if (c === '"' && !v) com = true;
    else if (c === sep) { out.at(-1).push(v); v = ""; }
    else if (c === "\n") { out.at(-1).push(v.replace(/\r$/, "")); v = ""; out.push([]); }
    else v += c;
  }
  out.at(-1).push(v);
  return out;
}

/** Une cada fila con una persona. gente: [{ id, full_name, nickname }]; actuales: filas que ya están en la tabla.
 *  Devuelve por fila { id } (segura), { solo: true } (ya estaba sin vincular) o { sugerida } (hay que confirmar). */
export function unir(filas, gente, actuales) {
  const ya = new Map(actuales.map((a) => [norm(sinMarca(a.nombre)), a]));
  const vivos = new Set(gente.map((p) => p.id));
  const out = filas.map((f) => {
    const nombre = sinMarca(f.nombre), a = ya.get(norm(nombre));   // lo confirmado en una carga anterior no se vuelve a preguntar
    if (a && !a.person_id) return { solo: true };
    if (a && vivos.has(a.person_id)) return { id: a.person_id };
    const p = personaPorNombre(nombre, gente);
    return p.id && p.seguro ? { id: p.id } : {};
  });
  // Solo se sugiere a quien no está ya en otra fila y cuyo nombre completo se parece
  const usados = new Set(out.map((x) => x.id).filter(Boolean));
  const libres = new Map(gente.filter((p) => !usados.has(p.id)).map((p) => [norm(p.full_name).replace(/ /g, "."), p.id]));
  return out.map((x, i) => (x.id || x.solo ? x : { sugerida: libres.size ? parecido(norm(sinMarca(filas[i].nombre)).replace(/ /g, "."), libres) : null }));
}

/** La tabla separada por tabulaciones, con las columnas y los nombres originales. */
export const paraExcel = (filas) => [COLUMNAS, ...filas.map((f) => [f.nombre, ...f.areas.map((c) => c.txt)])].map((f) => f.map(limpio).join("\t")).join("\n");
