// =====================================================================
//  Request Log (Cambio 59): leer las filas del Sheet para la vista previa. Sin pantalla ni red.
//  Columnas: Date | Group | Request (short) | Taken by | Logged by (en cualquier lugar de la hoja). Lo que está a la
//  derecha (el resumen por persona) se ignora: se calcula en Team Coach.
//  Lo que no se entiende sale como duda con una sugerencia; nunca frena el resto.
// =====================================================================
import { personaPorNombre } from "./coverage_archivo.js";

const limpio = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
export const norm = (s) => limpio(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const iso = (d) => d.toISOString().slice(0, 10);
const MESES = ["jan|ene", "feb", "mar", "apr|abr", "may", "jun", "jul", "aug|ago", "sep|set", "oct", "nov", "dec|dic"].map((x) => new RegExp(`^(${x})`));
const COLUMNAS = [/^(date|fecha)$/, /^(group|grupo)$/, /^(request|pedido)\b/, /^taken by$/, /^logged by$/];

/** Fecha de una celda → "AAAA-MM-DD" o null. Sin año: el actual; si el mes es posterior al de hoy, el anterior. */
export function leerFecha(v, hoy, f1904 = false) {
  if (typeof v === "number") return v > 20000 && v < 80000 ? iso(new Date(Math.round((Math.floor(v) - 25569 + (f1904 ? 1462 : 0)) * 86400000))) : null;
  const s = norm(v).replace(/[,.]/g, " ").replace(/\bde\b/g, " ").replace(/\s+/g, " ").trim();
  let a, m, d, x;
  if ((x = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [a, m, d] = [+x[1], +x[2], +x[3]];
  else {
    if ((x = s.match(/^([a-z]+)[ -](\d{1,2})(?:st|nd|rd|th)?(?:[ -](\d{4}))?$/))) [m, d, a] = [x[1], +x[2], x[3]];
    else if ((x = s.match(/^(\d{1,2})[ -]([a-z]+)(?:[ -](\d{4}))?$/))) [d, m, a] = [+x[1], x[2], x[3]];
    else return null;
    m = m.length < 3 ? 0 : MESES.findIndex((r) => r.test(m)) + 1;
    if (!m) return null;
    a = a ? +a : +hoy.slice(0, 4) - (m > +hoy.slice(5, 7) ? 1 : 0);
  }
  const f = `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, t = new Date(f + "T00:00:00Z");
  return !isNaN(t) && iso(t) === f ? f : null;
}

/** hojas: [{ nombre, f1904, m: matriz }] → [{ n, fecha, fechaTxt, grupo, pedido, tomo, registro }], o null si no está la tabla. */
export function leerPedidos(hojas, hoy) {
  const orden = [...hojas].sort((a, b) => /request/i.test(b.nombre ?? "") - /request/i.test(a.nombre ?? ""));
  for (const { m, f1904 } of orden) {
    let i = m.findIndex((f) => [0, 2, 3].every((k) => f.some((x) => COLUMNAS[k].test(norm(x)))));
    let col = i >= 0 ? COLUMNAS.map((r) => m[i].findIndex((x) => r.test(norm(x)))) : null;
    // Pegado sin encabezado: vale si la primera celda es una fecha
    if (!col && hojas.length === 1 && m[0]?.length >= 4 && leerFecha(m[0][0], hoy, f1904)) { i = -1; col = [0, 1, 2, 3, 4]; }
    if (!col) continue;
    const celda = (f, k) => (col[k] < 0 ? "" : f[col[k]] ?? "");
    return m.slice(i + 1).map((f, j) => ({ n: i + j + 2, fecha: leerFecha(celda(f, 0), hoy, f1904), fechaTxt: limpio(celda(f, 0)), grupo: limpio(celda(f, 1)),
      pedido: limpio(celda(f, 2)), tomo: limpio(celda(f, 3)), registro: limpio(celda(f, 4)) })).filter((f) => f.fechaTxt || f.pedido || f.tomo);
  }
  return null;
}

const partes = (s) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
/** Une el valor del Sheet ("mi_grupo_uno") con un grupo de Team Coach, sin importar el formato. → { id, seguro } */
export function unirGrupo(txt, grupos) {
  const q = partes(txt);
  if (!q.length) return { id: null, seguro: false };
  const exacto = grupos.find((g) => partes(g.nombre).join("") === q.join(""));
  if (exacto) return { id: exacto.id, seguro: true };
  // Parecido: cuántas palabras comparten (la abreviatura de varias palabras seguidas también cuenta)
  const comparte = (g) => { const p = partes(g.nombre), siglas = p.flatMap((_, i) => [2, 3].map((n) => p.slice(i, i + n)).filter((x) => x.length > 1).map((x) => x.map((w) => w[0]).join(""))); return q.filter((w) => p.includes(w) || siglas.includes(w)).length; };
  const [a, b] = grupos.map((g) => [g.id, comparte(g)]).sort((x, y) => y[1] - x[1]);
  return { id: a && a[1] > (b?.[1] ?? 0) ? a[0] : null, seguro: false };
}

/** "Ana P." → la única Ana con un apellido que empieza con P. Si no, como en Coverage. → { id, seguro } */
export function unirPersona(txt, gente) {
  const q = norm(txt).replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  if (q.length > 1 && q.some((w) => w.length === 1)) {
    const hits = gente.filter((p) => {
      const pal = norm(p.full_name).split(/\s+/), nom = p.nickname ? norm(p.nickname).split(/\s+/) : [];
      return (pal[0] === q[0] || nom.includes(q[0])) && q.slice(1).every((w) => pal.slice(1).some((x) => (w.length === 1 ? x.startsWith(w) : x === w)));
    });
    const activos = hits.filter((p) => p.activa !== false);
    if (hits.length === 1) return { id: hits[0].id, seguro: true };
    if (hits.length) return { id: (activos[0] ?? hits[0]).id, seguro: false };
    return { id: personaPorNombre(q.filter((w) => w.length > 1).join(" "), gente).id, seguro: false };   // el apellido no coincide: solo es una sugerencia
  }
  return q.length ? personaPorNombre(txt, gente) : { id: null, seguro: false };
}

export const clavePedido = (x) => [x.fecha, x.grupo, x.person_id, norm(x.pedido)].join("|");
/** Marca las filas que ya están guardadas. Si el Sheet tiene 2 iguales y hay 1 guardada, solo una es repetida. */
export function marcarRepetidas(filas, guardados) {
  const hay = new Map();
  for (const g of guardados) { const k = clavePedido(g); hay.set(k, (hay.get(k) ?? 0) + 1); }
  return filas.map((f) => { const k = clavePedido(f), n = hay.get(k) ?? 0; if (n) hay.set(k, n - 1); return n > 0; });
}
