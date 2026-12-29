// =====================================================================
//  Archivo oficial de feriados → filas para la vista previa (Cambio 53). Sin pantalla ni red.
//  Un bloque por país: el nombre del país y debajo Date | Week Day | Holiday | Days. La fecha se usa tal como viene
//  (las que la empresa movió a viernes o lunes ya están movidas). Lo que no está claro no se adivina: queda "decidir".
// =====================================================================
export const llano = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// Los mismos nombres que usa bamboo-sync (ALIAS_PAISES): mantener iguales
const ALIAS = {
  "usa": "united states", "us": "united states", "u.s.": "united states", "united states of america": "united states", "estados unidos": "united states", "eeuu": "united states",
  "republica dominicana": "dominican republic", "do": "dominican republic", "brasil": "brazil", "br": "brazil", "bo": "bolivia", "ec": "ecuador", "pe": "peru",
  "gt": "guatemala", "ni": "nicaragua", "hn": "honduras", "mx": "mexico", "co": "colombia", "sv": "el salvador", "ar": "argentina", "cr": "costa rica", "pr": "puerto rico",
  "cl": "chile", "uy": "uruguay",
};
export const canonPais = (s) => { const n = llano(s); return ALIAS[n] ?? n; };
/** Nombre de país de un título: "BOLIVIA 2027", "REPÚBLICA DOMINICANA (DO)". */
const paisDeTitulo = (s) => canonPais(llano(s).replace(/\(.*?\)/g, " ").replace(/[^a-z. ]/g, " "));

const REGIONES = { bolivia: ["La Paz", "Cochabamba", "Santa Cruz"] };
// Señales de que un feriado es solo de una ciudad o provincia. Solo sirven para preguntar, nunca para decidir.
const CLAVES = ["regional", "departamental", "provincial", "municipal", "local", "solo", "solamente", "only", "aniversario de", "fundacion", "efemerides"];
const LUGARES = {
  bolivia: "oruro|potosi|tarija|beni|pando|chuquisaca|sucre|trinidad|cobija|el alto",
  ecuador: "quito|guayaquil|cuenca|ambato|manta|loja|esmeraldas|machala|riobamba|guayas|pichincha",
  peru: "lima|arequipa|cusco|cuzco|tacna|trujillo|piura|callao",
  colombia: "bogota|medellin|cali|barranquilla|cartagena|bucaramanga",
  argentina: "buenos aires|cordoba|rosario|mendoza|tucuman|salta|santa fe",
  chile: "santiago|valparaiso|arica|concepcion|chillan|nuble",
  brazil: "sao paulo|rio de janeiro|brasilia|belo horizonte|salvador|curitiba|porto alegre|recife|fortaleza",
  mexico: "ciudad de mexico|cdmx|guadalajara|monterrey|puebla|jalisco|nuevo leon|yucatan",
  nicaragua: "managua|leon|granada|masaya|esteli|santo domingo", honduras: "tegucigalpa|san pedro sula|la ceiba", "el salvador": "san salvador|santa ana|san miguel",
  "costa rica": "san jose|cartago|alajuela|heredia|limon|guanacaste", guatemala: "ciudad de guatemala|antigua|quetzaltenango",
  "dominican republic": "santiago|la vega|punta cana", uruguay: "montevideo|salto|paysandu", paraguay: "asuncion|ciudad del este|encarnacion",
  "united states": "texas|california|florida|new york|massachusetts|utah|hawaii|illinois|louisiana", "puerto rico": "ponce|mayaguez|bayamon",
};
const tiene = (texto, patron) => new RegExp(`(^|[^a-z])(${patron})([^a-z]|$)`).test(texto);

const COLS = { fecha: ["date", "fecha"], dia: ["week day", "weekday", "day", "dia", "dia de la semana"], nombre: ["holiday", "holidays", "feriado"], dias: ["days", "dias"] };
const SEMANA = ["monday|lunes", "tuesday|martes", "wednesday|miercoles", "thursday|jueves", "friday|viernes", "saturday|sabado", "sunday|domingo"].map((x) => x.split("|"));
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** MM/DD/YYYY (o la fecha propia de la hoja) → "YYYY-MM-DD"; null si no es una fecha válida. */
export function leerFecha(v, f1904 = false) {
  if (typeof v === "number") return v >= 36526 && v < 73051 ? iso(Date.UTC(1899, 11, 30 + (f1904 ? 1462 : 0)) + Math.floor(v) * 86400000) : null;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v ?? "")), a, me, d;
  if (m) [, me, d, a] = m; else if ((m = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(String(v ?? "")))) [, a, me, d] = m; else return null;
  const f = new Date(Date.UTC(+a, +me - 1, +d));
  return +a >= 2000 && +a < 2100 && f.getUTCMonth() === +me - 1 && f.getUTCDate() === +d ? iso(f.getTime()) : null;
}

/** Hoja → [{ titulo, pais, filas: [{ n, day, name, fraction, error?, cursiva, extra, diaDistinto }] }] + textos ignorados. */
export function bloquesDe(hoja, conocidos) {
  // Encabezados: una celda "Date" con "Holiday" a su derecha. Puede haber bloques uno al lado del otro.
  const heads = [];
  for (const f of hoja.filas) for (const x of f.celdas) {
    if (!COLS.fecha.includes(llano(x.v))) continue;
    const sig = f.celdas.find((y) => y.c > x.c && COLS.fecha.includes(llano(y.v)))?.c ?? Infinity;
    const col = (k) => f.celdas.find((y) => y.c > x.c && y.c < sig && COLS[k].includes(llano(y.v)))?.c ?? null;
    if (col("nombre") != null) heads.push({ n: f.n, fecha: x.c, dia: col("dia"), nombre: col("nombre"), dias: col("dias") });
  }
  const inicios = [...new Set(heads.map((x) => x.fecha))].sort((a, b) => a - b);
  const bloques = [], ignoradas = [];
  inicios.forEach((ini, i) => {
    const desde = i ? ini : 0, hasta = inicios[i + 1] ?? Infinity;
    const propios = new Map(heads.filter((x) => x.fecha === ini).map((x) => [x.n, x]));
    let head = null, bloque = null, suelto = null;     // suelto: último texto solo en su fila (nombre de país o nota)
    const soltar = () => { if (suelto) ignoradas.push(suelto); suelto = null; };
    const esPais = (s) => conocidos.has(paisDeTitulo(s));
    const abrir = (titulo) => { bloque = { titulo, pais: esPais(titulo) ? paisDeTitulo(titulo) : null, filas: [] }; bloques.push(bloque); };
    for (const f of hoja.filas) {
      const xs = f.celdas.filter((x) => x.c >= desde && x.c < hasta);
      if (!xs.length) continue;
      if (propios.has(f.n)) {
        head = propios.get(f.n);
        if (suelto || !bloque || bloque.filas.length) abrir(suelto?.txt ?? "");
        suelto = null;
        continue;
      }
      const txt = xs.map((x) => x.v).join(" · ");
      const en = (k) => (head && head[k] != null ? xs.find((x) => x.c === head[k]) : undefined);
      const cel = { fecha: en("fecha"), dia: en("dia"), nombre: en("nombre"), dias: en("dias") };
      const day = head ? leerFecha(cel.fecha?.v, hoja.f1904) : null;
      const textos = xs.filter((x) => typeof x.v === "string");
      if (xs.length === 1 && textos.length && !day) {
        if (suelto && esPais(suelto.txt) && !esPais(txt)) { ignoradas.push({ n: f.n, txt }); continue; }   // nota entre el país y su encabezado
        soltar();
        if (head && !textos[0].it && textos[0].c === head.nombre && !/^total/.test(llano(txt))) { bloque.filas.push({ n: f.n, name: txt, error: "sin_fecha" }); continue; }
        suelto = { n: f.n, txt, it: textos[0].it };
        continue;
      }
      // Un país sin repetir el encabezado: lo que sigue no es del país anterior
      if (head && suelto && cel.nombre && (esPais(suelto.txt) || !suelto.it)) { abrir(suelto.txt); suelto = null; }
      soltar();
      if (!head || textos.some((x) => /^(sub)?total/.test(llano(x.v))) || (!day && textos.every((x) => x.it)) || (!day && !cel.nombre)) { ignoradas.push({ n: f.n, txt }); continue; }
      const name = String(cel.nombre?.v ?? "").trim();
      const fr = cel.dias == null ? null : typeof cel.dias.v === "number" ? cel.dias.v : Number(String(cel.dias.v).replace(",", "."));
      const sem = llano(cel.dia?.v), wd = SEMANA.findIndex((s) => s.some((d) => d === sem || (sem.length >= 3 && d.startsWith(sem.replace(".", "")))));
      bloque.filas.push({
        n: f.n, day, name: name || txt, fraction: fr, crudo: String(cel.fecha?.v ?? ""),
        error: !cel.fecha ? "sin_fecha" : !day ? "fecha" : !name ? "sin_nombre" : !(fr >= 0 && fr <= 1) || cel.dias == null ? "dias" : null,
        cursiva: !!cel.nombre?.it, extra: xs.filter((x) => head.dias != null && x.c > head.dias).map((x) => x.v).join(" "),
        diaDistinto: !!day && wd >= 0 && wd !== (new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7 ? String(cel.dia.v) : null,
      });
    }
    soltar();
  });
  return { bloques: bloques.filter((b) => b.filas.length), ignoradas };
}

/** Compara con lo ya cargado. paises: { titulo: país elegido a mano ("no" = no cargar ese bloque) }.
 *  tipo de cada fila: nuevo | existe | decidir | error. aplica: "pais" | "region:Ciudad" | "" (falta decidir). */
export function interpretar(hoja, { existentes, paisesBamboo = [], paises = {} }) {
  const conocidos = new Set([...existentes.map((h) => h.country), ...paisesBamboo, ...Object.values(ALIAS), "panama", "paraguay", "venezuela", "spain", "canada"]);
  const { bloques, ignoradas } = bloquesDe(hoja, conocidos);
  const cuenta = {};
  for (const b of bloques) for (const f of b.filas) if (f.day) { const a = f.day.slice(0, 4); cuenta[a] = (cuenta[a] ?? 0) + 1; }
  const anio = Object.keys(cuenta).sort((a, b) => cuenta[b] - cuenta[a])[0] ?? null;

  const grupos = new Map();        // un país puede venir en más de un bloque
  bloques.forEach((b) => {
    const pais = b.pais ?? paises[b.titulo] ?? null, k = pais && pais !== "no" ? pais : "?" + b.titulo;
    if (!grupos.has(k)) grupos.set(k, { k, titulo: b.titulo, pais: pais === "no" ? null : pais, reconocido: !!b.pais, omitido: pais === "no", filas: [] });
    grupos.get(k).filas.push(...b.filas);
  });
  for (const g of grupos.values()) {
    const dePais = existentes.filter((h) => h.country === g.pais);
    const porDia = new Map(dePais.map((h) => [h.day, h]));
    const regiones = [...new Set([...(REGIONES[g.pais] ?? []), ...dePais.map((h) => h.region).filter(Boolean)])];
    const vistos = new Map();
    g.regiones = regiones;
    g.filas = g.filas.map((f) => {
      const r = { ...f, k: g.k + "|" + f.n, tipo: "nuevo", aplica: "pais", motivo: null, region: null };
      if (f.error) return { ...r, tipo: "error", motivo: f.error, aplica: "no" };
      if (vistos.has(f.day)) return { ...r, tipo: "error", motivo: "repetida", ref: vistos.get(f.day), aplica: "no" };
      vistos.set(f.day, f.n);      // la base admite un feriado por país y día
      if (!g.pais) return { ...r, tipo: f.fraction ? "nuevo" : "error", motivo: f.fraction ? null : "dias", aplica: g.omitido ? "no" : "" };
      const ya = porDia.get(f.day), nom = llano(f.name);
      const cambio = (region) => (ya && (Number(ya.fraction) !== f.fraction || (region ?? null) !== (ya.region ?? null)) ? "distinto" : null);
      const antes = dePais.filter((h) => llano(h.name) === nom);
      const region = regiones.find((x) => tiene(nom, llano(x))) ?? antes.find((h) => h.region)?.region ?? null;
      if (region) {
        r.region = region; r.aplica = "region:" + region;
        if (!f.fraction) r.fraction = f.fraction = 1;     // el archivo pone 0 días en las ciudades que no suma al total: para su gente es un día completo
      } else if (!f.fraction) return { ...r, tipo: "error", motivo: "dias", aplica: "no" };
      if (ya) return { ...r, tipo: "existe", aplica: "no", ya, motivo: cambio(region ?? ya.region) };
      const decidir = (motivo, ref) => ({ ...r, tipo: "decidir", aplica: "", motivo, ref });
      if (f.cursiva) return decidir("cursiva");
      if (f.day.slice(0, 4) !== anio) return decidir("otro_anio", anio);
      const enArchivo = new Set(g.filas.filter((x) => llano(x.name) === nom).map((x) => x.day));
      const corrida = antes.find((h) => h.day.startsWith(anio) && !enArchivo.has(h.day));
      if (corrida) return decidir("otra_fecha", corrida.day);
      if (region) return r;
      if (antes.length) return r;                      // ya se cargó otro año como nacional: se sigue igual
      const pista = nom + " " + llano(f.extra);
      if (tiene(pista, CLAVES.join("|")) || (LUGARES[g.pais] && tiene(pista, LUGARES[g.pais]))) return decidir("regional");
      return r;
    });
  }
  return { anio, ignoradas, grupos: [...grupos.values()], paises: [...conocidos].filter((p) => existentes.some((h) => h.country === p) || paisesBamboo.includes(p)).sort(), paisDeTitulo };
}
