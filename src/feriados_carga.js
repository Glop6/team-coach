// =====================================================================
//  Reglas → Feriados por país: cargar el archivo oficial del año (Cambio 53, solo admin)
//  Lee el .xlsx en el navegador (xlsx.js), lo interpreta (feriados_archivo.js), muestra la vista previa y guarda con
//  cargar_feriados. Cada carga se puede deshacer.
// =====================================================================
import { h } from "preact";
import { useState, useMemo, useRef } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, Modal } from "./app.js";
import { larga, titulo } from "./bamboo.js";
import { leerXlsx } from "./xlsx.js";
import { interpretar, bloquesDe, canonPais } from "./feriados_archivo.js";

const html = htm.bind(h);

export function CargaFeriados() {
  const { bamboo, api, reloadBamboo } = useApp();
  const [archivo, setArchivo] = useState(null);      // { nombre, hojas }
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const cargas = bamboo.rules?.cargas, feriados = bamboo.rules?.holidays ?? [];
  const elegir = async (ev) => {
    const f = ev.target.files?.[0];
    ev.target.value = "";
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return toast(t("El archivo pesa demasiado (máximo 10 MB)."), "bad");
    setBusy(true);
    try {
      const hojas = (await leerXlsx(await f.arrayBuffer())).filter((x) => bloquesDe(x, new Set()).bloques.length);
      if (!hojas.length) toast(t("No encontré feriados en el archivo. Cada país necesita su nombre y debajo las columnas Date, Week Day, Holiday y Days."), "bad");
      else setArchivo({ nombre: f.name, hojas });
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  const deshacer = async (c) => {
    const suyos = feriados.filter((x) => x.batch_id === c.id);
    const pais = new Map([...(bamboo.employees ?? []), ...(bamboo.salieron ?? [])].map((e) => [e.bamboo_id, e.country]));
    const mov = (bamboo.rules?.moves ?? []).filter((m) => suyos.some((x) => x.day === m.original_day && x.country === pais.get(m.bamboo_id))).length;
    if (!confirm(t("¿Deshacer la carga de {f}? Se quitan {n} feriados, también los que hayas editado después.", { f: c.file_name, n: suyos.length })
      + (mov ? "\n" + t("También se quitan {n} cambios de fecha que se hicieron sobre ellos.", { n: mov }) : ""))) return;
    setBusy(true);
    try { const n = await api.rpc("deshacer_carga", { p_id: c.id }); toast(t("Se quitaron {n} feriados. Se verá en Horas en la próxima actualización.", { n })); await reloadBamboo(); }
    catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  return html`<div class="fc-barra">
    <div class="row"><button class="primary" disabled=${busy || !cargas} onClick=${() => input.current?.click()}>${t("Cargar feriados")}</button>
      <span class="small muted grow">${cargas ? t("Desde el archivo oficial de la empresa (.xlsx). Verás todo antes de guardar.") : t("Falta correr 36_carga_feriados.sql en Supabase.")}</span>
      <input ref=${input} type="file" hidden accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange=${elegir} /></div>
    ${cargas?.length > 0 && html`<details class="small"><summary>${t("Cargas anteriores ({n})", { n: cargas.length })}</summary>
      <ul class="hb-list">${cargas.map((c) => html`<li class="row between" key=${c.id}><span><b>${c.file_name}</b> · ${t("{n} feriados, por {p}, {d}", { n: c.total, p: c.by_name ?? "—", d: new Date(c.at).toLocaleString() })}</span>
        ${c.undone_at ? html`<span class="pill">${t("Deshecha")}</span>` : html`<button class="link small late-t" disabled=${busy} onClick=${() => deshacer(c)}>${t("Deshacer")}</button>`}</li>`)}</ul></details>`}
    ${archivo && html`<${VistaPrevia} archivo=${archivo} onClose=${() => setArchivo(null)} />`}
  </div>`;
}

const ERROR = {
  sin_fecha: () => t("falta la fecha"), fecha: (f) => t("la fecha “{x}” no es MM/DD/YYYY", { x: f.crudo }), sin_nombre: () => t("falta el nombre del feriado"),
  dias: () => t("Days tiene que ser 1 o medio día (0.5)"), repetida: (f) => t("misma fecha que la fila {n}; solo cabe un feriado por día en cada país", { n: f.ref }),
};
const DUDA = {
  regional: () => t("Parece de una sola ciudad o región."), cursiva: () => t("Está en cursiva: puede ser una nota."), otro_anio: (f) => t("No es de {y}.", { y: f.ref }),
  otra_fecha: (f) => t("Ya está cargado el {d}. Si cambió de fecha, quita el anterior.", { d: larga(f.ref) }),
};

function VistaPrevia({ archivo, onClose }) {
  const { bamboo, api, reloadBamboo } = useApp();
  const existentes = bamboo.rules?.holidays ?? [];
  const paisesBamboo = useMemo(() => [...new Set((bamboo.employees ?? []).map((e) => e.country).filter(Boolean))], [bamboo]);
  const leida = (hoja, paises) => interpretar(hoja, { existentes, paisesBamboo, paises });
  // Si el archivo trae varios años, se abre en el más reciente
  const [nHoja, setNHoja] = useState(() => archivo.hojas.map((x, i) => [leida(x, {}).anio ?? "", i]).sort((a, b) => b[0].localeCompare(a[0]) || a[1] - b[1])[0][1]);
  const [paises, setPaises] = useState({});
  const [eleccion, setEleccion] = useState({});      // clave de fila → "pais" | "region:X" | "otra" | "no"
  const [ciudad, setCiudad] = useState({});          // clave de fila → ciudad escrita en "Otra ciudad…"
  const [busy, setBusy] = useState(false);
  const r = useMemo(() => leida(archivo.hojas[nHoja], paises), [archivo, nHoja, paises, bamboo]);

  const aplicaDe = (f) => { const a = eleccion[f.k] ?? f.aplica; return a === "otra" ? ((ciudad[f.k] ?? "").trim() ? "region:" + ciudad[f.k].trim() : "") : a; };
  const editables = (g) => g.filas.filter((f) => g.pais && (f.tipo === "nuevo" || f.tipo === "decidir"));
  const resumen = (g) => {
    const ed = editables(g).map(aplicaDe);
    return { nuevos: ed.filter((a) => a && a !== "no").length, regionales: ed.filter((a) => a.startsWith("region:")).length,
      decidir: g.omitido ? 0 : g.pais ? ed.filter((a) => !a).length : g.filas.filter((f) => f.tipo !== "error").length,
      existen: g.filas.filter((f) => f.tipo === "existe").length, errores: g.filas.filter((f) => f.tipo === "error").length };
  };
  const res = new Map(r.grupos.map((g) => [g.k, resumen(g)]));
  const suma = (k) => [...res.values()].reduce((n, x) => n + x[k], 0);
  const cargar = async () => {
    const filas = r.grupos.flatMap((g) => editables(g).map((f) => [f, aplicaDe(f)]).filter(([, a]) => a && a !== "no")
      .map(([f, a]) => ({ country: g.pais, day: f.day, name: f.name, fraction: f.fraction, region: a.startsWith("region:") ? a.slice(7) : null })));
    setBusy(true);
    try {
      const x = await api.rpc("cargar_feriados", { p_archivo: archivo.nombre, p_filas: filas });
      toast(t("Se cargaron {n} feriados. Se verá en Horas en la próxima actualización.", { n: x.cargados })); await reloadBamboo(); onClose();
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  const pastillas = (x) => html`${x.nuevos > 0 && html`<span class="pill hb-ok">${t("{n} nuevos", { n: x.nuevos })}</span>`} ${x.existen > 0 && html`<span class="pill">${t("{n} ya existentes", { n: x.existen })}</span>`}
    ${" "}${x.regionales > 0 && html`<span class="pill hb-reg">${t("{n} regionales", { n: x.regionales })}</span>`} ${x.decidir > 0 && html`<span class="pill hb-warn">${t("{n} por decidir", { n: x.decidir })}</span>`}
    ${" "}${x.errores > 0 && html`<span class="pill hb-bad">${t("{n} con error", { n: x.errores })}</span>`}`;
  const dudas = suma("decidir"), nuevos = suma("nuevos");

  return html`<${Modal} title=${t("Vista previa: feriados {y}", { y: r.anio ?? "" })} onClose=${onClose} wide=${true}>
    <div class="stack fc">
      <div class="row between"><span class="small muted">${archivo.nombre}</span>
        ${archivo.hojas.length > 1 && html`<label class="small">${t("Pestaña del archivo")}<select class="mini" value=${nHoja} onChange=${(e) => { setNHoja(Number(e.target.value)); setEleccion({}); setCiudad({}); setPaises({}); }}>
          ${archivo.hojas.map((x, i) => html`<option value=${i}>${x.nombre}</option>`)}</select></label>`}</div>
      <p class="fc-total">${pastillas(Object.fromEntries(["nuevos", "existen", "regionales", "decidir", "errores"].map((k) => [k, suma(k)])))}</p>
      ${r.grupos.map((g) => {
        const x = res.get(g.k);
        return html`<details class="hb-group" key=${nHoja + g.k} open=${x.decidir > 0 || x.errores > 0 || x.regionales > 0}>
          <summary><strong>${g.pais ? titulo(g.pais) : g.titulo || t("Sin nombre de país")}</strong> ${pastillas(x)}</summary>
          ${!g.reconocido && html`<label class="fc-pais">${t("País no reconocido. ¿Cuál es?")}<select value=${paises[g.titulo] ?? (g.pais || "")} onChange=${(e) => setPaises({ ...paises, [g.titulo]: e.target.value || undefined })}>
            <option value="">${t("Elige un país")}</option>${r.paises.map((p) => html`<option value=${p}>${titulo(p)}</option>`)}
            ${g.titulo && !r.paises.includes(r.paisDeTitulo(g.titulo)) && html`<option value=${canonPais(r.paisDeTitulo(g.titulo))}>${t("Agregar como país nuevo")}: ${g.titulo}</option>`}
            <option value="no">${t("No cargar este bloque")}</option></select></label>`}
          <table class="tbl small"><tbody>${g.filas.map((f) => html`<${Fila} key=${f.k} f=${f} g=${g} valor=${eleccion[f.k] ?? f.aplica} falta=${!aplicaDe(f)} ciudad=${ciudad[f.k] ?? ""}
            onAplica=${(v) => setEleccion({ ...eleccion, [f.k]: v })} onCiudad=${(v) => setCiudad({ ...ciudad, [f.k]: v })} />`)}</tbody></table>
          ${g.pais && g.pais !== "bolivia" && x.regionales > 0 && html`<p class="small muted">${t("Este país puede no tener ciudad por defecto: en ese caso, quien no tenga ciudad elegida toma el regional de la primera ciudad cargada. Se cambia en Feriados por persona.")}</p>`}
        </details>`;
      })}
      ${r.ignoradas.length > 0 && html`<details class="small"><summary>${t("Filas ignoradas ({n})", { n: r.ignoradas.length })}</summary><ul class="hb-list">${r.ignoradas.map((i) => html`<li>${t("Fila {n}", { n: i.n })}: ${i.txt}</li>`)}</ul></details>`}
      <div class="row end"><span class="small muted grow">${[dudas ? t("Faltan {n} por decidir", { n: dudas }) : null, suma("errores") ? t("Las filas con error no se cargan.") : null].filter(Boolean).join(" · ")}</span>
        <button type="button" onClick=${onClose}>${t("Cancelar")}</button>
        <button class="primary" disabled=${busy || dudas > 0 || !nuevos} onClick=${cargar}>${nuevos || dudas ? t("Cargar {n} feriados", { n: nuevos }) : t("Nada nuevo para cargar")}</button></div>
    </div>
  <//>`;
}

function Fila({ f, g, valor, falta, ciudad, onAplica, onCiudad }) {
  const nota = f.tipo === "decidir" ? DUDA[f.motivo]?.(f) : null;
  const editable = g.pais && (f.tipo === "nuevo" || f.tipo === "decidir");
  return html`<tr class=${f.tipo === "existe" || g.omitido ? "off" : editable && falta ? "hb-alert" : ""}>
    <td class="nowrap">${f.day ? `${larga(f.day)}, ${f.day.slice(0, 4)}` : t("Fila {n}", { n: f.n })}</td>
    <td>${f.name}${f.fraction > 0 && f.fraction < 1 ? html` <span class="pill">${t("medio día")}</span>` : ""}
      ${(nota || f.extra || f.diaDistinto) && html`<div class="muted">${[nota, f.extra, f.diaDistinto && t("El archivo dice {x}.", { x: f.diaDistinto })].filter(Boolean).join(" · ")}</div>`}</td>
    <td>${f.tipo === "error" ? html`<span class="late-t">${f.day ? t("Fila {n}", { n: f.n }) + ": " : ""}${ERROR[f.motivo]?.(f)}</span>`
      : f.tipo === "existe" ? (f.motivo ? t("Ya existe con otros datos ({x}). No se cambia.", { x: [f.ya.region ?? t("todo el país"), Number(f.ya.fraction) < 1 ? t("medio día") : t("día completo")].join(", ") }) : t("Ya existe"))
      : editable ? html`<select class="mini" aria-label=${t("Aplica a")} value=${valor} onChange=${(e) => onAplica(e.target.value)}>
          ${f.tipo === "decidir" && html`<option value="">${t("Decide…")}</option>`}
          <option value="pais">${t("Todo el país")}</option>${g.regiones.map((x) => html`<option value=${"region:" + x}>${t("Solo {r}", { r: x })}</option>`)}
          <option value="otra">${t("Otra ciudad…")}</option><option value="no">${t("No cargar")}</option></select>
          ${valor === "otra" && html`<input class="mini" aria-label=${t("Ciudad")} placeholder=${t("Ciudad")} value=${ciudad} onInput=${(e) => onCiudad(e.target.value)} />`}` : ""}</td></tr>`;
}
