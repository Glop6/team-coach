// =====================================================================
//  Lector mínimo de .xlsx (Cambio 53), sin librerías: un .xlsx es un ZIP con XML y el navegador ya sabe abrir ambos.
//  Devuelve [{ nombre, f1904, filas: [{ n, celdas: [{ c, v, it }] }] }] con las hojas visibles.
//  n = fila (desde 1), c = columna (desde 0), v = texto o número, it = en cursiva. Las celdas vacías no aparecen.
// =====================================================================
const MAX = 40 * 1024 * 1024;   // tope por archivo interno ya descomprimido
const malo = () => new Error("No pude leer el archivo. Tiene que ser un .xlsx (en Google Sheets: Archivo → Descargar → Microsoft Excel).");

async function abrirZip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), td = new TextDecoder();
  let fin = -1;
  for (let i = buf.byteLength - 22; i >= 0 && i >= buf.byteLength - 65557; i--) if (dv.getUint32(i, true) === 0x06054b50) { fin = i; break; }
  if (fin < 0) throw malo();
  const dir = new Map();
  for (let i = 0, p = dv.getUint32(fin + 16, true); i < dv.getUint16(fin + 10, true); i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw malo();
    const nom = dv.getUint16(p + 28, true);
    dir.set(td.decode(u8.subarray(p + 46, p + 46 + nom)), { metodo: dv.getUint16(p + 10, true), largo: dv.getUint32(p + 20, true), pos: dv.getUint32(p + 42, true) });
    p += 46 + nom + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return async (ruta) => {
    const e = dir.get(ruta);
    if (!e) return null;
    const ini = e.pos + 30 + dv.getUint16(e.pos + 26, true) + dv.getUint16(e.pos + 28, true);
    const datos = u8.subarray(ini, ini + e.largo);
    if (e.metodo === 0) return td.decode(datos);
    if (e.metodo !== 8) throw malo();
    const lector = new Blob([datos]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const partes = [];
    for (let total = 0; ;) {
      const { done, value } = await lector.read();
      if (done) break;
      if ((total += value.length) > MAX) throw malo();
      partes.push(value);
    }
    return new Blob(partes).text();
  };
}

const hijos = (nodo, nombre) => [...nodo.getElementsByTagNameNS("*", nombre)];
const prendido = (nodo, nombre) => hijos(nodo, nombre).some((x) => !["0", "false"].includes(x.getAttribute("val")));
const columna = (ref) => [...ref.replace(/\d/g, "")].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;

/** Texto de una celda; con formato por partes, es cursiva si lo son todas las partes con texto. */
function rico(nodo) {
  const partes = hijos(nodo, "r");
  const txt = (x) => hijos(x, "t").map((y) => y.textContent).join("");
  if (!partes.length) return { v: txt(nodo), it: false };
  const conTexto = partes.filter((p) => txt(p).trim());
  return { v: partes.map(txt).join(""), it: conTexto.length > 0 && conTexto.every((p) => prendido(p, "i")) };
}

export async function leerXlsx(buf) {
  try {
    const leer = await abrirZip(buf);
    const xml = async (ruta) => {
      const s = await leer(ruta);
      if (s == null) return null;
      const d = new DOMParser().parseFromString(s, "application/xml");
      if (d.getElementsByTagName("parsererror").length) throw malo();
      return d;
    };
    const [libro, rels, estilos, textos] = await Promise.all(["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/sharedStrings.xml"].map(xml));
    if (!libro || !rels) throw malo();
    const f1904 = hijos(libro, "workbookPr").some((x) => ["1", "true"].includes(x.getAttribute("date1904")));
    const destino = new Map(hijos(rels, "Relationship").map((r) => [r.getAttribute("Id"), r.getAttribute("Target")]));
    const fuentes = estilos ? hijos(hijos(estilos, "fonts")[0] ?? estilos, "font").map((f) => prendido(f, "i")) : [];
    const cursiva = estilos && hijos(estilos, "cellXfs")[0] ? hijos(hijos(estilos, "cellXfs")[0], "xf").map((x) => !!fuentes[Number(x.getAttribute("fontId"))]) : [];
    const comunes = textos ? hijos(textos, "si").map(rico) : [];

    const out = [];
    for (const s of hijos(libro, "sheet")) {
      if ((s.getAttribute("state") ?? "visible") !== "visible") continue;
      const id = [...s.attributes].find((a) => a.localName === "id" && a.name !== "id")?.value;
      const ruta = destino.get(id) ?? "";
      const hoja = await xml(ruta.startsWith("/") ? ruta.slice(1) : "xl/" + ruta);
      if (!hoja) continue;
      const filas = [];
      let n = 0;
      for (const r of hijos(hoja, "row")) {
        n = Number(r.getAttribute("r")) || n + 1;
        const celdas = [];
        let c = -1;
        for (const x of hijos(r, "c")) {
          c = x.getAttribute("r") ? columna(x.getAttribute("r")) : c + 1;
          const tipo = x.getAttribute("t"), crudo = hijos(x, "v")[0]?.textContent ?? "";
          let v = crudo, it = !!cursiva[Number(x.getAttribute("s") ?? 0)];
          if (tipo === "s" || tipo === "inlineStr") { const q = tipo === "s" ? comunes[Number(crudo)] : rico(x); v = q?.v ?? ""; it = it || !!q?.it; }
          else if ((!tipo || tipo === "n") && crudo !== "") v = Number(crudo);
          if (typeof v === "string") v = v.replace(/\s+/g, " ").trim();
          if (v !== "") celdas.push({ c, v, it });
        }
        if (celdas.length) filas.push({ n, celdas });
      }
      out.push({ nombre: s.getAttribute("name") ?? "", f1904, filas });
    }
    return out;
  } catch (e) { throw /xlsx/.test(e.message) ? e : malo(); }
}
