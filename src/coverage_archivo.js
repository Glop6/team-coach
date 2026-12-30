// =====================================================================
//  Excel de coverage → días para la vista previa (Cambio 57). Sin pantalla ni red.
//  Un bloque por mes: "Coverage for <Mes>" con su estado al lado y, debajo, Fecha | Personas asignadas | IC | # people |
//  Suggestion. Mandan las fechas, no el título. Las columnas de la derecha (F en adelante) se ignoran.
//  Lo que no se entiende (un correo, una fecha) sale como duda con una sugerencia; nunca frena el resto.
// =====================================================================
export const DESDE = "2026-12";   // los meses anteriores del archivo no se cargan

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const iso = (d) => d.toISOString().slice(0, 10);
export const sumar = (f, n) => iso(new Date(Date.parse(f + "T00:00:00Z") + n * 86400000));
export const diaSemana = (f) => (new Date(f + "T00:00:00Z").getUTCDay() + 6) % 7;   // 0 = lunes
const existe = (f) => { const d = new Date(f + "T00:00:00Z"); return !isNaN(d) && iso(d) === f; };
const DIAS = { m: 0, mon: 0, tu: 1, tue: 1, w: 2, wed: 2, th: 3, thu: 3, f: 4, fri: 4, sat: 5, sa: 5, sun: 6, su: 6 };

/** Distancia de edición, para encontrar el correo más parecido. */
function distancia(a, b) {
  let fila = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const n = [i];
    for (let j = 1; j <= b.length; j++) n[j] = Math.min(n[j - 1] + 1, fila[j] + 1, fila[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    fila = n;
  }
  return fila[b.length];
}

/** usuarios: Map usuario → person_id (correos de Team Coach y los ya confirmados). */
export function parecido(usuario, usuarios) {
  let mejor = null, d0 = Infinity;
  for (const [u, id] of usuarios) { const d = distancia(usuario, u); if (d < d0) { d0 = d; mejor = id; } }
  return d0 <= Math.max(2, Math.floor(usuario.length / 4)) ? mejor : null;
}

/** Correos de una celda. "pegados" = venían dos juntos sin coma. */
function correos(celda) {
  const out = [];
  for (const trozo of String(celda ?? "").split(/[,;\s]+/).filter(Boolean)) {
    const partes = trozo.match(/[^@]+@[^@]*?\.com(?!\.)|[^@]+@[^@]*$/gi) ?? [trozo];
    for (const p of partes) out.push({ txt: p, usuario: norm(p.split("@")[0]), completo: /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(p), pegado: partes.length > 1 });
  }
  return out;
}

function fecha(v, f1904) {
  if (typeof v === "number") return { f: v > 20000 && v < 80000 ? iso(new Date(Date.UTC(1899, 11, 30) + (Math.floor(v) + (f1904 ? 1462 : 0)) * 86400000)) : null, dia: null };
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s*(?:\(\s*([a-z]+)\s*\))?$/i.exec(String(v ?? "").trim());
  const dia = DIAS[/\(\s*([a-z]+)\s*\)/i.exec(String(v ?? ""))?.[1]?.toLowerCase()] ?? null;
  const f = m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
  return { f: f && existe(f) ? f : null, dia };
}
const entero = (v) => { const n = typeof v === "number" ? v : /^\s*\d+(\.0+)?\s*$/.test(String(v ?? "")) ? Number(v) : NaN; return Number.isFinite(n) ? Math.round(n) : null; };

/** Hojas de leerXlsx → [{ id, titulo, estado, aprobado, mes, dias }]. Cada día: { n, crudo, fecha, sugerida, duda, avisos, motivo, correos, ic, meta, metaDe }. */
export function leerBloques(hojas) {
  const bloques = [];
  for (const hoja of hojas) {
    let b = null;
    for (const { n, celdas } of hoja.filas) {
      const c = Object.fromEntries(celdas.map((x) => [x.c, x.v]));
      const a = c[0] ?? "";
      if (/^coverage for\b/i.test(String(a))) {
        bloques.push(b = { id: `${hoja.nombre}:${n}`, titulo: String(a), estado: String(c[1] ?? ""), aprobado: /^\s*(approved|aprobad[oa])\b/i.test(String(c[1] ?? "")), dias: [] });
        continue;
      }
      if (!b || /^fecha$/i.test(String(a)) || /personas asignadas/i.test(String(c[1] ?? "")) || (a === "" && !c[1] && !c[2])) continue;
      const personas = String(c[1] ?? ""), ics = String(c[2] ?? "");
      const conGente = personas.includes("@") || ics.includes("@");
      const { f, dia } = fecha(a, hoja.f1904);
      const e = entero(c[4]), d = entero(c[3]);
      b.dias.push({ n, crudo: String(a), fecha: f, dia, motivo: conGente ? null : personas || null, correos: conGente ? correos(personas) : [], ic: conGente ? correos(ics) : [],
        meta: conGente ? e ?? d : null, metaDe: e !== null ? "E" : d !== null ? "D" : null, nota: typeof c[4] === "string" && e === null ? c[4] : null, avisos: [], duda: false });
    }
  }
  const util = bloques.filter((b) => b.dias.length);
  for (const b of util) {
    // El mes del bloque es el de la mayoría de sus fechas
    const votos = {};
    for (const x of b.dias) if (x.fecha) votos[x.fecha.slice(0, 7)] = (votos[x.fecha.slice(0, 7)] ?? 0) + 1;
    b.mes = Object.keys(votos).sort((x, y) => votos[y] - votos[x])[0] ?? null;
    if (!b.mes) continue;
    const buena = (x) => x.fecha?.startsWith(b.mes);
    const vistas = new Set();
    b.dias.forEach((x, i) => {
      if (buena(x) && !vistas.has(x.fecha)) {
        vistas.add(x.fecha);
        if (x.dia !== null && x.dia !== diaSemana(x.fecha)) x.avisos.push({ tipo: "dia" });
        return;
      }
      // Fecha ilegible, de otro mes o repetida: se propone la que toca por su lugar en la lista
      x.duda = true;
      const ant = b.dias.slice(0, i).reverse().findIndex(buena), sig = b.dias.slice(i + 1).findIndex(buena);
      const cand = [ant >= 0 && sumar(b.dias[i - 1 - ant].fecha, ant + 1), sig >= 0 && sumar(b.dias[i + 1 + sig].fecha, -(sig + 1))].filter((f) => f && f.startsWith(b.mes));
      x.sugerida = cand.find((f) => x.dia === null || diaSemana(f) === x.dia) ?? cand[0] ?? null;
      x.fecha = null;
    });
  }
  return util.filter((b) => b.mes);
}

/** Une los correos con las personas. resp: { "correo:<usuario>": person_id | "omitir", "fecha:<n>": "AAAA-MM-DD" | "omitir" }.
 *  Devuelve { dias: [{ day, motivo, meta, ic, personas, real, falta, avisos, n }], dudas, usados } de un bloque. */
export function resolver(bloque, usuarios, resp) {
  const dudas = new Map(), usados = new Map(), dias = [];
  const duda = (clave, d) => { const x = dudas.get(clave); if (x) x.filas.push(d.fila); else dudas.set(clave, { clave, ...d, filas: [d.fila] }); };
  for (const x of bloque.dias) {
    const finde = (f) => diaSemana(f) >= 5;
    const conGente = x.correos.length + x.ic.length > 0;
    let day = x.fecha;
    if (x.duda) {
      const k = "fecha:" + bloque.id + ":" + x.n;
      if (conGente || x.motivo || (x.sugerida && !finde(x.sugerida))) duda(k, { tipo: "fecha", texto: x.crudo, fila: x.n, sugerida: x.sugerida });
      day = resp[k] && resp[k] !== "omitir" ? resp[k] : null;
    }
    const avisos = [...x.avisos];
    const quien = (c) => {
      const k = "correo:" + c.usuario, id = usuarios.get(c.usuario);
      if (id && c.completo && !c.pegado) return id;
      // Pegado, incompleto o desconocido: lo confirma la persona
      duda(k, { tipo: "correo", texto: c.txt, fila: x.n, usuario: c.usuario, sugerida: id ?? parecido(c.usuario, usuarios), detalle: c.pegado ? "pegado" : id ? "incompleto" : "desconocido" });
      if (resp[k] && resp[k] !== "omitir") { if (!id) usados.set(c.usuario, resp[k]); return resp[k]; }
      return resp[k] === "omitir" ? null : undefined;   // undefined = falta confirmar
    };
    const ids = x.correos.map(quien), icId = x.ic.length ? quien(x.ic[0]) : null;
    if (x.ic.length > 1) avisos.push({ tipo: "varios_ic" });
    const sinConfirmar = [...ids, icId].filter((i) => i === undefined).length;
    const personas = [...new Set(ids.filter(Boolean))].filter((i) => i !== icId);
    if (ids.filter(Boolean).length > new Set(ids.filter(Boolean)).size) avisos.push({ tipo: "repetido" });
    if (!day) continue;
    if (!conGente && !x.motivo && finde(day)) continue;               // fin de semana vacío
    if (finde(day)) { avisos.push({ tipo: "finde" }); dias.push({ day, n: x.n, omitido: true, avisos, personas: [], ic: null, real: 0, meta: null }); continue; }
    if (conGente && !icId && icId !== undefined) avisos.push({ tipo: "sin_ic" });
    const real = personas.length + (icId ? 1 : 0);
    dias.push({ day, n: x.n, motivo: x.motivo, meta: x.meta, metaDe: x.metaDe, nota: x.nota, ic: icId ?? null, personas, real, sinConfirmar, falta: x.meta === null ? 0 : x.meta - real, avisos });
  }
  const porDia = new Map();
  for (const d of dias) { if (porDia.has(d.day)) porDia.get(d.day).avisos.push({ tipo: "repetida" }); else porDia.set(d.day, d); }
  return { dias: [...porDia.values()].sort((a, b) => a.day.localeCompare(b.day)), dudas: [...dudas.values()], usados };
}

/** Diferencias con lo ya cargado. antes: Map day → { motivo, ic, personas:Set }. Solo de los meses que se cargan. */
export function diferencias(dias, antes) {
  const out = [], nuevos = new Map(dias.map((d) => [d.day, d]));
  const vacio = { motivo: null, ic: null, personas: new Set() };
  for (const day of [...new Set([...nuevos.keys(), ...antes.keys()])].sort()) {
    const a = antes.get(day) ?? vacio, b = nuevos.get(day);
    const A = new Set([...a.personas, a.ic].filter(Boolean)), B = new Set([...(b?.personas ?? []), b?.ic].filter(Boolean));
    const entran = [...B].filter((x) => !A.has(x)), salen = [...A].filter((x) => !B.has(x));
    const icCambia = (a.ic ?? null) !== (b?.ic ?? null), motivo = (a.motivo ?? null) !== (b?.motivo ?? null);
    if (entran.length || salen.length || icCambia || motivo) out.push({ day, entran, salen, ic: icCambia ? [a.ic, b?.ic ?? null] : null, motivo: motivo ? [a.motivo, b?.motivo ?? null] : null });
  }
  return out;
}

// ---------------------------------------------------------------------
// Rotación de las dailies: Week | LP Build + Postings | Site Services (pegada o desde Excel)
// ---------------------------------------------------------------------
const MES = { jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, may: 5, jun: 6, jul: 7, aug: 8, ago: 8, sep: 9, oct: 10, nov: 11, dec: 12, dic: 12 };
/** Lunes de la semana escrita ("2027-01-04", "1/4", "Jan 4 - Jan 8", "4 ene"…). Con barras, mes/día salvo que no sea posible. */
export function lunesDeTexto(v, hoy) {
  if (typeof v === "number") return lunesDe(fecha(v).f);
  const s = norm(v);
  let y = null, m = null, d = null, x;
  if ((x = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(s))) { [m, d] = [+x[1], +x[2]]; if (m > 12) [m, d] = [d, m]; y = x[3] ? +x[3] + (x[3].length === 2 ? 2000 : 0) : null; }
  else if ((x = /\b([a-z]{3})[a-z]*\.? (\d{1,2})\b/.exec(s)) && MES[x[1]]) [m, d] = [MES[x[1]], +x[2]];
  else if ((x = /\b(\d{1,2}) (?:de )?([a-z]{3})/.exec(s)) && MES[x[2]]) [m, d] = [MES[x[2]], +x[1]];
  if (!m || !d) return null;
  y ??= +(/\b(20\d{2})\b/.exec(s)?.[1] ?? 0) || null;
  const f = (yy) => `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (!y) { y = +hoy.slice(0, 4); if (Date.parse(f(y)) < Date.parse(hoy) - 180 * 86400000) y++; }   // "Jan 4" escrito en diciembre es del año que viene
  return existe(f(y)) ? lunesDe(f(y)) : null;
}
export const lunesDe = (f) => (f ? sumar(f, -diaSemana(f)) : null);

/** Persona por nombre: exacto, apodo o todas las palabras. seguro = false si hay que confirmar. */
export function personaPorNombre(txt, gente) {
  const q = norm(txt).replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  if (!q.length) return { id: null, seguro: true };
  const pal = (p) => norm(p.full_name).split(/\s+/);
  const exacta = gente.filter((p) => norm(p.full_name) === q.join(" "));
  const todas = gente.filter((p) => q.every((w) => pal(p).includes(w)) || (p.nickname && norm(p.nickname) === q.join(" ")));
  const hit = exacta.length ? exacta : todas;
  if (hit.length === 1) return { id: hit[0].id, seguro: true };
  const cerca = hit[0]?.id ?? parecido(q.join("."), new Map(gente.map((p) => [pal(p).join("."), p.id]))) ?? gente.find((p) => distancia(pal(p)[0], q[0]) <= 1)?.id ?? null;
  return { id: cerca, seguro: false };
}

export function leerRotacion(filas, gente, hoy) {
  const out = [];
  let col = { semana: 0, lp: 1, ss: 2 };
  for (const f of filas) {
    const n = f.map(norm);
    if (n.some((x) => /^(week|semana)/.test(x)) && n.some((x) => /site/.test(x))) { col = { semana: n.findIndex((x) => /^(week|semana)/.test(x)), lp: n.findIndex((x) => /lp|posting/.test(x)), ss: n.findIndex((x) => /site/.test(x)) }; continue; }
    if (!f.some((x) => String(x ?? "").trim())) continue;
    const semana = lunesDeTexto(f[col.semana], hoy);
    out.push({ crudo: String(f[col.semana] ?? ""), semana, lp: { txt: String(f[col.lp] ?? "").trim(), ...personaPorNombre(f[col.lp], gente) }, ss: { txt: String(f[col.ss] ?? "").trim(), ...personaPorNombre(f[col.ss], gente) } });
  }
  return out;
}
export const filasPegadas = (txt) => txt.split(/\r?\n/).map((l) => l.replace(/^\s*\||\|\s*$/g, "").split(/\t|\||;|,(?=\s*[^\d\s])/).map((x) => x.trim())).filter((f) => f.some(Boolean) && !f.every((x) => /^[-: ]*$/.test(x)));
