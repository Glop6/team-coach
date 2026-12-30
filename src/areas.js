// =====================================================================
//  Cambio 58: tabla de áreas (ver, editar, cargar, copiar para el Excel del cliente) y "Tus prioridades"
//  La tabla es solo para el admin y quienes asignan (public.asignadores). Cada persona ve la suya. Lo decide la base (41_areas.sql).
// =====================================================================
import { h } from "preact";
import { useState, useEffect, useMemo, useRef } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, getLang, fmtDate, Modal, Empty, Busy } from "./app.js";
import { leerXlsx } from "./xlsx.js";
import { CLAVES, areaTxt, leerArea, textoDe, celdaTxt, igualCelda, leerTabla, matrizDe, leerCsv, unir, paraExcel } from "./areas_archivo.js";

const html = htm.bind(h);
const RANGOS = () => [t("Primaria"), t("Secundaria"), t("Terciaria"), t("Cuaternaria")];
const VACIA = { txt: "", k: [] };
const dia = (x) => fmtDate(new Date(x).toLocaleDateString("en-CA"));   // el día en la hora de quien mira
const cuando = (x) => new Date(x).toLocaleString(getLang() === "en" ? "en-US" : "es-BO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------------
// Tus prioridades (perfil, "Mi equipo" y enlace del aviso)
// ---------------------------------------------------------------------
export const filaDe = (ctx, personId) => (personId && ctx.cov?.areas?.filas.find((f) => f.person_id === personId)) || null;
const sinVer = (f) => !!f?.cambio_at && (!f.visto_at || f.visto_at < f.cambio_at);
const sigue = (n) => (n < 2 ? null : n === 2 ? t("Si terminas tu prioridad 1, pasa a la 2.") : n === 3 ? t("Si terminas tu prioridad 1, pasa a la 2 y luego a la 3.") : t("Si terminas tu prioridad 1, pasa a la 2, luego a la 3 y a la 4."));

export function Prioridades({ fila, mia, enModal }) {
  const lista = fila.areas.filter((c) => c.txt), nueva = mia && !enModal && sinVer(fila), f = fila.cambio_at;
  return html`<div class=${"ar-prio" + (nueva ? " nueva" : "")}>
    <div class="row between"><h3>${mia ? t("Tus prioridades") : t("Sus prioridades")}</h3>
      ${f && (nueva ? html`<a class="ar-nuevo" href="#/prioridades">${t("Actualizado el {d}", { d: dia(f) })} · ${t("Ver")}</a>` : html`<span class="small muted">${t("Actualizado el {d}", { d: dia(f) })}</span>`)}</div>
    <ol>${lista.map((c, i) => html`<li key=${i}><b>${i + 1}.</b> ${celdaTxt(c)}</li>`)}</ol>
    ${mia && sigue(lista.length) && html`<p class="small muted">${sigue(lista.length)}</p>`}
  </div>`;
}

/** #/prioridades: al abrirla deja de estar resaltada. */
export function PrioridadesModal({ onClose }) {
  const ctx = useApp();
  const fila = filaDe(ctx, ctx.me?.person_id), ver = sinVer(fila);
  useEffect(() => { if (ver) ctx.api.rpc("areas_vistas").then(ctx.reloadCov, () => {}); }, [ver]);
  return html`<${Modal} title=${t("Tus prioridades")} onClose=${onClose}>
    ${!ctx.cov ? html`<${Busy} />` : fila ? html`<${Prioridades} fila=${fila} mia=${true} enModal=${true} />` : html`<${Empty}>${t("Todavía no tienes prioridades cargadas.")}<//>`}<//>`;
}

/** Inicio de líderes y admin (la persona del equipo ya lo ve en "Mi equipo"). */
export function AvisoPrioridades() {
  const ctx = useApp();
  if (ctx.isMember || !sinVer(filaDe(ctx, ctx.me?.person_id))) return null;
  return html`<div class="cv-aviso"><span>${t("Cambiaron tus prioridades de trabajo.")}</span><a class="btn primary" href="#/prioridades">${t("Ver")}</a></div>`;
}

// ---------------------------------------------------------------------
// La tabla
// ---------------------------------------------------------------------
export function AreasView() {
  const ctx = useApp();
  const { cov, api, reloadCov } = ctx;
  const [modal, setModal] = useState(null);   // "carga" | { fila } | { nueva: true }
  if (!cov) return html`<section class="page"><${Busy} /></section>`;
  if (!cov.available || !cov.puede) return html`<section class="page"><${Empty}>${t("No tienes acceso a esta sección.")}<//></section>`;
  if (!cov.areas) return html`<section class="page narrow"><h1>${t("Tabla de áreas")}</h1><p class="warn mt">${t("Falta correr 41_areas.sql en Supabase.")}</p></section>`;
  const { filas, cambios } = cov.areas, gente = new Map(cov.gente.map((p) => [p.id, p]));
  const copiar = async () => {
    const txt = paraExcel(filas);
    try { await navigator.clipboard.writeText(txt); }
    catch (_) {
      const a = document.createElement("textarea");
      a.value = txt; document.body.append(a); a.select();
      const ok = document.execCommand("copy"); a.remove();
      if (!ok) return toast(t("Este navegador no deja copiar."), "bad");
    }
    toast(t("Tabla copiada ({n} filas). Pégala en Google Sheets o Excel.", { n: filas.length }));
  };
  const quitar = async (f) => {
    if (!confirm(t("¿Quitar a {n} de la tabla?", { n: gente.get(f.person_id)?.full_name ?? f.nombre }))) return;
    try { await api.rpc("areas_quitar", { p_id: f.id }); toast(t("Guardado")); await reloadCov(); } catch (x) { toast(x.message, "bad"); }
  };
  return html`<section class="page cv">
    <header class="page-head"><div><h1>${t("Tabla de áreas")}</h1><p class="muted">${t("Las prioridades de cada persona. Solo la primaria cuenta en la capacidad.")} <a href="#/coverage">${t("Volver a Coverage")}</a></p></div>
      <div class="row">${filas.length > 0 && html`<button class="primary" onClick=${copiar}>${t("Copiar para Excel")}</button><button onClick=${() => setModal({ nueva: true })}>${t("Agregar persona")}</button>`}
        <button class=${filas.length ? "" : "primary"} onClick=${() => setModal("carga")}>${filas.length ? t("Recargar desde archivo") : t("Cargar archivo")}</button></div></header>
    ${filas.length ? html`<div class="tbl-scroll"><table class="tbl ar-tabla"><thead><tr><th>${t("Persona")}</th>${RANGOS().map((r) => html`<th>${r}</th>`)}<th></th></tr></thead>
      <tbody>${filas.map((f) => { const p = gente.get(f.person_id); return html`<tr key=${f.id}>
        <td><b>${p?.full_name ?? f.nombre}</b>${p && p.full_name !== f.nombre ? html`<div class="small muted">${f.nombre}</div>` : ""}
          ${!f.person_id ? html`<div class="small muted">${t("no está en Equipo")}</div>` : !p?.activa ? html`<div><span class="pill hb-warn">${t("ya no está activa")}</span></div>` : ""}</td>
        ${f.areas.map((c, i) => html`<td key=${i} title=${c.txt}>${celdaTxt(c) || html`<span class="muted">—</span>`}</td>`)}
        <td class="ar-acc"><button class="small" onClick=${() => setModal({ fila: f })}>${t("Editar")}</button><button class="link small" onClick=${() => quitar(f)}>${t("Quitar")}</button></td></tr>`; })}</tbody></table></div>`
      : html`<${Empty}>${t("La tabla está vacía. Carga el archivo una vez y después edítala aquí.")}<//>`}
    ${cambios.length > 0 && html`<details class="block cv-registro"><summary>${t("Historial")} (${cambios.length})</summary>
      <ul class="cv-lista small">${cambios.map((c) => html`<li key=${c.id}><span><b>${c.persona}</b>: ${cambioTxt(c)}</span><span class="muted">${c.by_name ?? "—"} · ${cuando(c.at)}${c.archivo ? ` · ${c.archivo}` : ""}</span></li>`)}</ul></details>`}
    ${modal === "carga" && html`<${CargaAreas} onClose=${() => setModal(null)} />`}
    ${modal?.fila && html`<${EditarFila} fila=${modal.fila} onClose=${() => setModal(null)} />`}
    ${modal?.nueva && html`<${EditarFila} onClose=${() => setModal(null)} />`}
  </section>`;
}

const listaTxt = (areas) => areas.map((c, i) => (c.txt ? `${i + 1}. ${celdaTxt(c)}` : "")).filter(Boolean).join(", ");
function cambioTxt(c) {
  if (!c.antes) return t("entró a la tabla ({a})", { a: listaTxt(c.despues) });
  if (!c.despues) return t("salió de la tabla ({a})", { a: listaTxt(c.antes) });
  return c.despues.map((x, i) => {
    const a = c.antes[i];
    if (igualCelda(a, x)) return "";
    const [de, a2] = celdaTxt(a) === celdaTxt(x) ? [a.txt, x.txt] : [celdaTxt(a), celdaTxt(x)];   // si solo cambió cómo está escrita, se ve el texto original
    return `${i + 1}. ${de || "—"} → ${a2 || "—"}`;
  }).filter(Boolean).join("; ");
}

function EditarFila({ fila, onClose }) {
  const { api, cov, reloadCov } = useApp();
  const [quien, setQuien] = useState(""), [busy, setBusy] = useState(false);
  const [nombre, setNombre] = useState(fila?.nombre ?? ""), [areas, setAreas] = useState(fila?.areas ?? [VACIA, VACIA, VACIA, VACIA]);
  const p = cov.gente.find((x) => x.id === (fila?.person_id ?? quien));
  const libres = cov.gente.filter((x) => x.activa && !cov.areas.filas.some((f) => f.person_id === x.id));
  const poner = (i, j, v) => setAreas(areas.map((c, n) => {
    if (n !== i) return c;
    const k = [...c.k];
    if (v) k[j] = v; else k.splice(j, 1);
    const u = [...new Set(k)];
    return u.join() === (fila?.areas[i].k ?? []).join() && u.length ? fila.areas[i] : { txt: textoDe(u), k: u };   // si vuelve a lo que era, conserva el texto original
  }));
  const guardar = async () => {
    setBusy(true);
    try {
      const r = await api.rpc("areas_guardar", { p_filas: [{ id: fila?.id ?? null, person_id: fila?.person_id ?? quien, nombre: nombre.trim() || p?.full_name, areas: areas.map(({ txt, k }) => ({ txt, k })) }] });
      toast(r?.avisadas ? t("Guardado. Le avisamos a la persona.") : t("Guardado")); await reloadCov(); onClose();
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${fila ? t("Prioridades de {n}", { n: p?.full_name ?? fila.nombre }) : t("Agregar persona")} onClose=${onClose}><div class="stack">
    ${!fila && html`<label>${t("Persona")}<select value=${quien} onChange=${(e) => { setQuien(e.target.value); setNombre(cov.gente.find((x) => x.id === e.target.value)?.full_name ?? ""); }}><option value="">${t("Elegir…")}</option>${libres.map((x) => html`<option value=${x.id}>${x.full_name}</option>`)}</select></label>`}
    ${areas.map((c, i) => html`<div class="ar-celda" key=${i}><span>${i + 1}. ${RANGOS()[i]}</span><div class="row">
      ${[...c.k, null].slice(0, Math.max(2, c.k.length)).map((k, j) => (j > 0 && !c.k.length ? null : html`<select key=${j} aria-label=${`${RANGOS()[i]} ${j + 1}`} value=${k ?? ""} onChange=${(e) => poner(i, j, e.target.value)}>
        <option value="">${j ? t("+ otra área") : c.txt && !c.k.length ? t("“{x}” (no cuenta)", { x: c.txt }) : "—"}</option>${CLAVES.filter((x) => x === k || !c.k.includes(x)).map((x) => html`<option value=${x}>${areaTxt(x)}</option>`)}</select>`))}
      ${c.txt && !c.k.length && html`<button class="link small" onClick=${() => setAreas(areas.map((x, n) => (n === i ? VACIA : x)))}>${t("Quitar")}</button>`}</div></div>`)}
    <label>${t("Nombre en la tabla del cliente")}<input value=${nombre} maxlength="120" onInput=${(e) => setNombre(e.target.value)} /></label>
    <div class="row end"><button onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy || !areas[0].txt || (!fila && !quien)} onClick=${guardar}>${t("Guardar")}</button></div></div><//>`;
}

// ---------------------------------------------------------------------
// Cargar desde archivo, siempre con vista previa
// ---------------------------------------------------------------------
function CargaAreas({ onClose }) {
  const input = useRef(null);
  const [archivo, setArchivo] = useState(null), [busy, setBusy] = useState(false);
  const elegir = async (ev) => {
    const f = ev.target.files?.[0];
    ev.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      if (f.size > 10 * 1024 * 1024) throw new Error(t("El archivo pesa demasiado (máximo 10 MB)."));
      const buf = await f.arrayBuffer();
      let mat;
      if (/\.csv$/i.test(f.name)) { let s; try { s = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (_) { s = new TextDecoder("windows-1252").decode(buf); } mat = [leerCsv(s)]; }
      else mat = (await leerXlsx(buf)).map(matrizDe);
      const filas = leerTabla(mat);
      if (!filas?.length) throw new Error(t("No encontré la tabla. Necesita las columnas CodeRoad Resource, Primary Area, Secondary Area, Tertiary Area y Quaternary Area."));
      setArchivo({ nombre: f.name, filas });
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  return html`<${Modal} title=${archivo ? t("Vista previa: {f}", { f: archivo.nombre }) : t("Cargar tabla de áreas")} onClose=${onClose} wide=${true}>
    ${archivo ? html`<${VistaPrevia} archivo=${archivo} onVolver=${() => setArchivo(null)} onListo=${onClose} />` : html`
      <p class="muted">${t("Reemplaza toda la tabla por la del archivo (.xlsx o .csv). Verás todo antes de guardar.")}</p>
      <input type="file" accept=".xlsx,.csv" hidden ref=${input} onChange=${elegir} />
      <button class="primary" disabled=${busy} onClick=${() => input.current?.click()}>${busy ? t("Leyendo…") : t("Elegir archivo")}</button>`}<//>`;
}

function VistaPrevia({ archivo, onVolver, onListo }) {
  const { api, cov, reloadCov } = useApp();
  const actuales = cov.areas.filas, gente = cov.gente.filter((p) => p.activa), nombreDe = (id) => cov.gente.find((p) => p.id === id)?.full_name ?? "—";
  const [resp, setResp] = useState({}), [respA, setRespA] = useState({}), [busy, setBusy] = useState(false);   // resp[fila] = person_id | "solo" | "omitir"
  const union = useMemo(() => unir(archivo.filas, gente, actuales), [archivo]);
  const filas = archivo.filas.map((f, i) => {
    const u = union[i], r = resp[f.n], duda = !u.id && !u.solo;
    const person_id = u.id ?? (r && !["solo", "omitir"].includes(r) ? r : null), solo = !!u.solo || r === "solo";
    const areas = f.celdas.map((c) => leerArea(c, respA));
    const antes = person_id ? actuales.find((a) => a.person_id === person_id) : solo ? actuales.find((a) => !a.person_id && a.nombre.toLowerCase() === f.nombre.toLowerCase()) : null;
    return { ...f, duda, sugerida: u.sugerida, person_id, omitida: r === "omitir", falta: duda && !r, areas, antes, cambia: !!antes && areas.some((c, j) => !igualCelda(c, antes.areas[j])) };
  });
  const van = filas.filter((f) => !f.omitida && !f.falta), dudas = filas.filter((f) => f.duda), pend = dudas.filter((f) => f.falta).length;
  const veces = new Map();
  for (const f of van) { const k = f.person_id ?? "solo:" + f.nombre.toLowerCase(); veces.set(k, [...(veces.get(k) ?? []), f]); }
  const repetidas = [...veces.values()].filter((x) => x.length > 1), sinPrim = van.filter((f) => !f.areas[0].txt);
  const partes = [...new Set(archivo.filas.flatMap((f) => f.celdas.flatMap((c) => leerArea(c).raras)))];
  const salen = actuales.filter((a) => !van.some((f) => f.antes?.id === a.id));
  const nuevas = van.filter((f) => !f.antes).length, cambian = van.filter((f) => f.cambia).length;
  const guardar = async () => {
    if (salen.length && !pend && !confirm(t("{n} personas salen de la tabla. ¿Seguir?", { n: salen.length }))) return;
    setBusy(true);
    try {
      const r = await api.rpc("areas_guardar", { p_filas: van.map((f, i) => ({ person_id: f.person_id, nombre: f.nombre, orden: i + 1, areas: f.areas.map(({ txt, k }) => ({ txt, k })) })), p_archivo: archivo.nombre, p_completa: true });
      toast(r?.avisadas ? t("Tabla guardada. Avisamos a {n} personas.", { n: r.avisadas }) : t("Tabla guardada")); await reloadCov(); onListo();
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<div class="cv-previa">
    ${dudas.length > 0 && html`<section class="cv-dudas"><h3>${t("Para confirmar ({n})", { n: pend })}</h3><ul class="cv-lista">${dudas.map((f) => html`<li key=${f.n}><span><b>${f.nombre}</b> <span class="small muted">${t("fila {n}", { n: f.n })}</span></span>
      <span class="row">${f.sugerida && f.falta && html`<button class="small primary" onClick=${() => setResp({ ...resp, [f.n]: f.sugerida })}>${t("Es {x}", { x: nombreDe(f.sugerida) })}</button>`}
        <select class="mini" aria-label=${f.nombre} value=${resp[f.n] ?? ""} onChange=${(e) => setResp({ ...resp, [f.n]: e.target.value || undefined })}><option value="">${t("Elegir…")}</option><option value="solo">${t("No está en Equipo: dejar solo en la tabla")}</option><option value="omitir">${t("No cargar")}</option>${gente.map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select></span></li>`)}</ul></section>`}
    ${partes.length > 0 && html`<section class="cv-dudas"><h3>${t("Áreas que no reconozco")}</h3><ul class="cv-lista">${partes.map((x) => html`<li key=${x}><b>${x}</b><select class="mini" aria-label=${x} value=${respA[x] ?? ""} onChange=${(e) => setRespA({ ...respA, [x]: e.target.value || undefined })}><option value="">${t("Dejar el texto, sin contar")}</option>${CLAVES.map((k) => html`<option value=${k}>${areaTxt(k)}</option>`)}</select></li>`)}</ul></section>`}
    <p><b>${t("{n} personas en el archivo", { n: archivo.filas.length })}</b> · ${t("{a} entran, {b} cambian, {c} salen", { a: nuevas, b: cambian, c: pend ? "…" : salen.length })}</p>
    ${!pend && salen.length > 0 && html`<p class="warn">${t("Salen de la tabla: {n}", { n: salen.map((a) => (a.person_id ? nombreDe(a.person_id) : a.nombre)).join(", ") })}</p>`}
    ${repetidas.map((x) => html`<p class="warn">${t("La misma persona está en las filas {n}.", { n: x.map((f) => f.n).join(", ") })}</p>`)}
    ${sinPrim.length > 0 && html`<p class="warn">${t("Sin área primaria: {n}", { n: sinPrim.map((f) => f.nombre).join(", ") })}</p>`}
    <div class="tbl-scroll"><table class="tbl ar-tabla"><thead><tr><th>${t("Persona")}</th>${RANGOS().map((r) => html`<th>${r}</th>`)}<th></th></tr></thead>
      <tbody>${filas.map((f) => html`<tr key=${f.n} class=${f.omitida ? "ar-omitida" : ""}><td class=${f.falta ? "cv-duda" : ""}><b>${f.person_id ? nombreDe(f.person_id) : f.nombre}</b>${f.person_id && nombreDe(f.person_id) !== f.nombre ? html`<div class="small muted">${f.nombre}</div>` : ""}</td>
        ${f.areas.map((c, j) => html`<td key=${j} title=${c.txt} class=${c.raras.length ? "cv-duda" : ""}>${f.cambia && !igualCelda(c, f.antes.areas[j]) ? html`<s class="small muted">${celdaTxt(f.antes.areas[j]) || "—"}</s> ` : ""}${celdaTxt(c) || html`<span class="muted">—</span>`}</td>`)}
        <td class="small">${f.omitida ? t("no se carga") : f.falta ? t("por confirmar") : !f.antes ? t("nueva") : f.cambia ? html`<b>${t("cambia")}</b>` : html`<span class="muted">${t("igual")}</span>`}</td></tr>`)}</tbody></table></div>
    <p class="small muted">${cov.areas.cambios.length ? t("Avisamos solo a quienes les cambian las prioridades.") : t("Es la primera carga: no se avisa a nadie.")}</p>
    <div class="row end mt"><button onClick=${onVolver}>${t("Volver")}</button><button class="primary" disabled=${busy || pend > 0 || !van.length || repetidas.length > 0 || sinPrim.length > 0} onClick=${guardar}>${busy ? t("Guardando…") : pend ? t("Faltan {n} por confirmar", { n: pend }) : t("Guardar tabla")}</button></div>
  </div>`;
}
