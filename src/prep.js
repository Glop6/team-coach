// =====================================================================
//  Cambio 48: preparación de 1:1 como team coach (formato v2 de la acción "prep")
//  Foto del mes (calculada en el servidor, sin IA) → lo que hizo bien → lo que debe mejorar →
//  pendientes del último 1:1 → temas recurrentes (marcas "resuelto" / "se repite") → checklist → preguntas.
//  Checklist, acuerdos y marcas son SOLO DEL LÍDER (supabase/32_prep_coach.sql).
//  También: "Cómo prefiere que lo lideren" en el perfil (lo usará prep más adelante).
// =====================================================================
import { h } from "preact";
import { useState, useEffect, useRef } from "preact/hooks";
import htm from "htm";
import { useApp, t, Tx, fmtDate, toast, getLang } from "./app.js";

const html = htm.bind(h);
export const nf = (x, d = 1) => (x == null ? "—" : Number(x).toLocaleString(getLang() === "en" ? "en-US" : "es-BO", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const MESES_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const MESES_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const nombreMes = (ym) => { const n = (getLang() === "en" ? MESES_EN : MESES_ES)[Number(ym.slice(5, 7)) - 1] ?? ym; return n.charAt(0).toUpperCase() + n.slice(1) + " " + ym.slice(0, 4); };

export const METRICA = {
  casos_dia: { label: "Casos por día", fmt: (v) => nf(v) },
  capacidad: { label: "Capacidad", fmt: (v) => (v == null ? "—" : nf(v, 0) + " %") },
  rework_pct: { label: "% de rework", fmt: (v) => (v == null ? "—" : nf(v) + " %") },
  horas_dia: { label: "Horas por día", fmt: (v) => (v == null ? "—" : nf(v) + " h") },   // preparaciones anteriores al Cambio 48b
  qa_bugs: { label: "% de bugs en QA", fmt: (v) => (v == null ? "—" : nf(v) + " %") },
  bamboo: { label: "Horas completas en Bamboo", fmt: (v) => (v == null ? "—" : nf(v, 0) + " %") },
};
export const ESTADO = { bien: "Bien", atencion: "Atención", riesgo: "En riesgo", sin_datos: "Sin datos" };
const NOTA_SRV = { "sin casos en el mes": "sin casos en el mes", "sin historial de 3 meses": "sin historial de 3 meses", "sin revisiones de QA": "sin revisiones de QA",
  "sin datos en Rendimiento": "sin datos en Rendimiento", "sin Bamboo": "sin Bamboo", "sin días para revisar": "sin días para revisar",
  "su rol no registra horas en Rendimiento": "su rol no registra horas en Rendimiento", "sin horas registradas en el mes": "sin horas registradas en el mes",
  "pocos días disponibles": "pocos días disponibles", "menos de 8 h registradas": "menos de 8 h registradas" };
const notaTxt = (n) => {
  if (!n) return "";
  if (NOTA_SRV[n]) return t(NOTA_SRV[n]);
  let m = n.match(/^(\d+) revisiones$/); if (m) return t("{n} revisiones", { n: m[1] });
  m = n.match(/^solo (\d+) revisiones cerradas$/); if (m) return t("solo {n} revisiones cerradas", { n: m[1] });
  m = n.match(/^faltan: (.*)$/); if (m) return t("faltan los días {d}", { d: m[1] });
  return n;
};

export const CHECKLIST = [
  ["animo", "Cómo se siente y su energía"],
  ["cumplio", "Si cumplió lo esperado este mes"],
  ["aprendiendo", "Qué está aprendiendo ahora"],
  ["bien", "Qué hizo bien"],
  ["mejorar", "Qué debe mejorar"],
  ["pendientes", "Los pendientes"],
];
// Cambio 56: también las de la reunión grupal. "tip" y "pedido_cliente" quedan listos para cuando existan.
export const TIPO_FUENTE = { kudo: "Kudo", incidencia: "Incidencia", nota: "Nota", tarea: "Tarea", qa: "QA", rework: "Rework", foto: "Foto del grupo", retraso: "Retraso", ausencia: "Ausencia", feriado: "Feriado", tip: "Tip compartido", pedido_cliente: "Pedido del cliente" };

function Fuentes({ ids, fuentes }) {
  if (!ids?.length) return null;
  return html`<span class="pv-src">${ids.map((f) => { const x = fuentes?.[f]; return x ? html`<span class="pill" title=${x.txt}>${t(TIPO_FUENTE[x.tipo] ?? x.tipo)} · ${fmtDate(x.fecha)}</span>` : null; })}</span>`;
}
const SinDatos = ({ children }) => html`<p class="small muted pv-empty">${children}</p>`;

/** Fila de "preparaciones" de este líder para esta preparación (se crea al primer cambio). */
function usePreparacion(personId, genId, onPrep) {
  const { api, session } = useApp();
  const [row, setRow] = useState(null);
  const [ok, setOk] = useState(true);
  const timer = useRef(null);
  const pend = useRef(null);
  const valido = genId && genId !== "nuevo" && api.select;
  useEffect(() => {
    if (!valido) { setOk(false); return; }
    // Cada líder ve y llena su propio checklist (el admin puede leer los de todos, pero no los mezcla)
    api.select("preparaciones", { generation_id: genId, created_by: session.user.id }).then((rs) => { setRow(rs[0] ?? { checklist: {}, acuerdo_foto: {} }); if (rs[0]) onPrep?.(rs[0].id); })
      .catch(() => setOk(false));
  }, [genId]);
  const guardar = async (patch) => {
    try {
      if (row?.id) await api.update("preparaciones", row.id, patch);
      else { const [r] = await api.insert("preparaciones", [{ person_id: personId, generation_id: genId, ...patch }]); setRow((x) => ({ ...x, id: r.id })); onPrep?.(r.id); }
    } catch (x) { toast(x.message, "bad"); }
  };
  const cambiar = (patch, demora = 700) => {
    setRow((x) => ({ ...x, ...patch }));
    pend.current = { ...(pend.current ?? {}), ...patch };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { const p = pend.current; pend.current = null; guardar(p); }, demora);
  };
  return { row, ok: ok && valido, cambiar };
}

/** Historial de temas recurrentes de una persona (solo líder). */
function useTemas(personId) {
  const { api } = useApp();
  const [temas, setTemas] = useState(null);
  const cargar = () => (api.select ? api.select("temas_recurrentes", { person_id: personId }, { order: "created_at", desc: true }) : Promise.resolve(null))
    .then(setTemas).catch(() => setTemas(null));
  useEffect(() => { cargar(); }, [personId]);
  return { temas, cargar };
}
const mismaClave = (m, x) => (m.categoria && x.categoria && m.categoria.toLowerCase() === x.categoria.toLowerCase()) || m.tema.toLowerCase() === (x.tema ?? "").toLowerCase();

export function PrepV2({ person, gen, onPrep }) {
  const { api } = useApp();
  const p = gen.result;
  const prep = usePreparacion(person.id, gen.id, onPrep);
  const { temas, cargar } = useTemas(person.id);
  const row = prep.row ?? { checklist: {}, acuerdo_foto: {} };
  const metricas = p.foto?.metricas ?? [];

  const marcar = async (x, estado) => {
    try {
      await api.insert("temas_recurrentes", [{ person_id: person.id, tema: x.tema, categoria: x.categoria ?? null, estado, preparacion_id: prep.row?.id ?? null }]);
      toast(estado === "resuelto" ? t("Marcado como resuelto") : t("Marcado: se repite")); cargar();
    } catch (e) { toast(e.message, "bad"); }
  };
  const setCheck = (k, patch) => prep.cambiar({ checklist: { ...row.checklist, [k]: { ...(row.checklist?.[k] ?? {}), ...patch } } }, patch.nota != null ? 800 : 0);
  const setAcuerdo = (k, v) => prep.cambiar({ acuerdo_foto: { ...row.acuerdo_foto, [k]: row.acuerdo_foto?.[k] === v ? null : v } }, 0);

  // Apoyo de cada punto del checklist (datos de esta misma preparación)
  const cuenta = (e) => metricas.filter((m) => m.estado === e).length;
  const apoyo = {
    cumplio: metricas.length ? [cuenta("bien") && t("{n} bien", { n: cuenta("bien") }), cuenta("atencion") && t("{n} en atención", { n: cuenta("atencion") }), cuenta("riesgo") && t("{n} en riesgo", { n: cuenta("riesgo") })].filter(Boolean).join(" · ") : "",
    bien: p.bien?.length ? t("{n} puntos arriba", { n: p.bien.length }) : "",
    mejorar: p.mejorar?.length ? t("{n} puntos arriba", { n: p.mejorar.length }) : "",
    pendientes: p.pendientes?.reunion ? t("{c} cerrados, {a} abiertos", { c: p.pendientes.cerradas.length, a: p.pendientes.abiertas.length }) : "",
  };

  return html`<div class="prep pv2">
    <p class="small muted">${p.ventana?.ultimo_1a1 ? t("Período: desde el último 1:1 ({d}) hasta hoy.", { d: fmtDate(p.ventana.ultimo_1a1) }) : t("Período: últimos 30 días (no hubo un 1:1 antes).")}
      ${" "}${t("Lo anterior aparece solo si se repite.")}</p>

    <section>
      <h3>${t("Foto del mes")} <span class="small muted">${p.foto?.mes ? nombreMes(p.foto.mes) + (p.foto.parcial ? " · " + t("hasta {d}", { d: fmtDate(p.foto.hasta) }) : "") : ""}</span></h3>
      ${p.foto?.error ? html`<${SinDatos}>${t("No se pudo calcular la foto del mes.")}<//>` : html`<div class="pv-foto">${metricas.map((m) => html`<div class=${"pv-m " + m.estado} key=${m.clave}>
        <div class="pv-m-top"><span class="small">${t(METRICA[m.clave]?.label ?? m.clave)}</span><span class=${"pill pv-e " + m.estado}>${t(ESTADO[m.estado])}</span></div>
        <strong class="pv-v">${METRICA[m.clave]?.fmt(m.valor) ?? m.valor ?? "—"}</strong>
        <span class="small muted">${[m.propio != null && t("Su promedio: {v}", { v: METRICA[m.clave].fmt(m.propio) }),
          m.ref != null && (m.ref_tipo === "meta" ? t("Esperado: {v}", { v: METRICA[m.clave].fmt(m.ref) }) : t("Rol: {v} (referencia)", { v: METRICA[m.clave].fmt(m.ref) })),
          notaTxt(m.nota)].filter(Boolean).join(" · ")}</span>
        ${prep.ok && m.estado !== "sin_datos" && html`<span class="pv-ok" role="group" aria-label=${t("¿Estás de acuerdo?")}>
          <button class=${"mini" + (row.acuerdo_foto?.[m.clave] === true ? " on" : "")} onClick=${() => setAcuerdo(m.clave, true)} aria-pressed=${row.acuerdo_foto?.[m.clave] === true}>${t("De acuerdo")}</button>
          <button class=${"mini" + (row.acuerdo_foto?.[m.clave] === false ? " on" : "")} onClick=${() => setAcuerdo(m.clave, false)} aria-pressed=${row.acuerdo_foto?.[m.clave] === false}>${t("No")}</button></span>`}
      </div>`)}</div>
      ${p.foto?.desglose && html`<p class="small pv-desglose">${t("Horas del mes: producción {p} h · soporte {s} h · reworks {r} h · disponibles {d} h", { p: nf(p.foto.desglose.produccion), s: nf(p.foto.desglose.soporte), r: nf(p.foto.desglose.rework), d: nf(p.foto.desglose.disponibles) })}</p>`}
      ${p.foto?.bamboo && html`<p class=${"small pv-bamboo " + (p.foto.bamboo.faltan.length ? "falta" : "ok")}>${p.foto.bamboo.faltan.length
        ? t(p.foto.bamboo.faltan.length === 1 ? "Bamboo: falta 1 día por registrar ({d})" : "Bamboo: faltan {n} días por registrar ({d})", { n: p.foto.bamboo.faltan.length, d: p.foto.bamboo.faltan.map((d) => fmtDate(d)).join(", ") })
        : t("Bamboo: registro completo")}</p>`}
      <p class="small muted">${p.foto?.desglose?.horas_dia
        ? t("El estado se compara con su propio promedio de los 3 meses anteriores (hasta 10 % peor: bien; 10–25 %: atención; más: en riesgo); el rol es solo referencia. Capacidad: producción y soporte sobre sus horas disponibles (días hábiles sin feriados ni PTO × {h} h); los reworks van aparte.", { h: nf(p.foto.desglose.horas_dia) })
        : metricas.some((m) => m.clave === "capacidad")
        ? t("El estado se compara con su propio promedio de los 3 meses anteriores (hasta 10 % peor: bien; 10–25 %: atención; más: en riesgo); el rol es solo referencia. Capacidad: producción y soporte sobre sus horas disponibles (días hábiles × 8, sin feriados ni vacaciones); los reworks van aparte.")
        : t("El estado se compara con su propio promedio de los 3 meses anteriores; el rol es solo referencia. Horas de Bamboo: contra el 100 %.")}
        ${p.foto?.datos_hasta && p.foto.datos_hasta < p.generado ? " " + t("Datos de Rendimiento hasta {d}.", { d: fmtDate(p.foto.datos_hasta) }) : ""}</p>`}
    </section>

    <div class="pv-two">
      <section class="pv-bien"><h3>${t("Lo que hizo bien")}</h3>
        ${p.bien?.length ? html`<ul>${p.bien.map((x) => html`<li><${Tx} s=${x.texto} /> <${Fuentes} ids=${x.fuentes} fuentes=${p.fuentes} /></li>`)}</ul>` : html`<${SinDatos}>${t("Sin kudos, avances ni tareas cerradas en este período.")}<//>`}
      </section>
      <section class="pv-mejorar"><h3>${t("Lo que debe mejorar")}</h3>
        ${p.mejorar?.length ? html`<ul>${p.mejorar.map((x) => html`<li><${Tx} s=${x.texto} />${x.accion && html`<div class="small">→ <${Tx} s=${x.accion} /></div>`} <${Fuentes} ids=${x.fuentes} fuentes=${p.fuentes} /></li>`)}</ul>` : html`<${SinDatos}>${t("Sin incidencias, patrones de QA ni tareas vencidas en este período.")}<//>`}
      </section>
    </div>

    <section><h3>${p.pendientes?.reunion ? t("Pendientes del último 1:1 ({d})", { d: fmtDate(p.pendientes.reunion) }) : t("Pendientes del último 1:1")}</h3>
      ${!p.pendientes?.reunion ? html`<${SinDatos}>${t("No hubo un 1:1 antes.")}<//>`
        : !p.pendientes.cerradas.length && !p.pendientes.abiertas.length ? html`<${SinDatos}>${t("Ese 1:1 no dejó tareas.")}<//>`
        : html`<ul class="pv-pend">
          ${p.pendientes.cerradas.map((a) => html`<li class="done">✓ <${Tx} s=${a.body} /> <span class="small muted">${a.done_at ? t("cerró el {d}", { d: fmtDate(a.done_at) }) : ""}</span></li>`)}
          ${p.pendientes.abiertas.map((a) => html`<li class=${a.vencida ? "late" : ""}>○ <${Tx} s=${a.body} /> <span class=${"small " + (a.vencida ? "late-t" : "muted")}>${a.due_date ? (a.vencida ? t("Venció {d}", { d: fmtDate(a.due_date) }) : t("Para el {d}", { d: fmtDate(a.due_date) })) : t("Sin fecha")}</span></li>`)}
        </ul>`}
    </section>

    <section><h3>${t("Temas recurrentes")}</h3>
      ${p.recurrentes?.length ? html`<ul class="pv-rec">${p.recurrentes.map((x, i) => {
        const hist = (temas ?? []).filter((m) => mismaClave(m, x));
        const ult = hist[0];
        return html`<li key=${i}>
          <div class="grow"><strong><${Tx} s=${x.tema} /></strong> <span class="small muted"><${Tx} s=${x.evidencia} /></span>
            ${ult && html`<div class="small muted">${t("Última marca: {e} · {d} · {p}", { e: t(ult.estado), d: fmtDate(ult.created_at), p: ult.created_by_name ?? "—" })}${hist.length > 1 ? " · " + t("{n} marcas", { n: hist.length }) : ""}</div>`}</div>
          ${temas !== null && html`<span class="row"><button class="mini" onClick=${() => marcar(x, "resuelto")}>${t("Resuelto")}</button><button class="mini" onClick=${() => marcar(x, "se repite")}>${t("Se repite")}</button></span>`}
        </li>`; })}</ul>` : html`<${SinDatos}>${t("Nada se repite respecto a los meses anteriores.")}<//>`}
    </section>

    <section class="pv-check"><h3>${t("Checklist para la conversación")}</h3>
      ${!prep.ok && html`<p class="small muted">${t("Esta preparación no se pudo guardar: el checklist no queda registrado.")}</p>`}
      <ul>${CHECKLIST.map(([k, label]) => { const c = row.checklist?.[k] ?? {}; return html`<li key=${k}>
        <label class="check"><input type="checkbox" checked=${!!c.ok} disabled=${!prep.ok} onChange=${(e) => setCheck(k, { ok: e.target.checked })} /><span>${t(label)}${apoyo[k] ? html` <span class="small muted">(${apoyo[k]})</span>` : ""}</span></label>
        <input class="pv-nota" maxLength="200" value=${c.nota ?? ""} disabled=${!prep.ok} placeholder=${t("Nota corta")} onInput=${(e) => setCheck(k, { nota: e.target.value })} aria-label=${t(label)} />
      </li>`; })}</ul>
      <p class="small muted">${t("Solo lo ves tú. Se guarda solo y queda vinculado a la reunión cuando la guardas.")}</p>
    </section>

    <section><h3>${t("Preguntas sugeridas")}</h3>
      ${p.preguntas?.length ? html`<ul>${p.preguntas.map((q) => html`<li><${Tx} s=${q} /></li>`)}</ul>` : html`<${SinDatos}>${t("Sin preguntas: no hay datos en este período.")}<//>`}
    </section>
    ${p.sin_ia && html`<p class="small muted">${t("No había datos del período para la IA: no se usó.")}</p>`}
  </div>`;
}

// ---------------------------------------------------------------------
// Perfil de la persona (solo líder): estilo de liderazgo preferido e historial de temas recurrentes
// ---------------------------------------------------------------------
export const ESTILOS = ["Al grano", "Con contexto", "Por escrito primero", "Reconocimiento en privado", "Reconocimiento en público", "Más autonomía", "Seguimiento cercano"];

export function LiderazgoPersona({ person }) {
  const { api } = useApp();
  const [perfil, setPerfil] = useState(undefined);   // undefined = cargando; null = sin tabla (SQL 32 pendiente)
  const [edit, setEdit] = useState(false);
  const [sel, setSel] = useState([]);
  const [nota, setNota] = useState("");
  const { temas } = useTemas(person.id);
  useEffect(() => {
    if (!api.select) { setPerfil(null); return; }
    api.select("perfil_liderazgo", { person_id: person.id }).then((r) => setPerfil(r[0] ?? {})).catch(() => setPerfil(null));
  }, [person.id]);
  if (perfil === undefined || perfil === null) return null;
  const abrir = () => { setSel(perfil.estilos ?? []); setNota(perfil.nota ?? ""); setEdit(true); };
  const guardar = async () => {
    try {
      const [r] = await api.upsert("perfil_liderazgo", [{ person_id: person.id, estilos: sel, nota: nota.trim() || null }]);
      setPerfil(r); setEdit(false); toast(t("Guardado"));
    } catch (x) { toast(x.message, "bad"); }
  };
  const ultimas = new Map();
  for (const m of temas ?? []) { const k = (m.categoria ?? m.tema).toLowerCase(); if (!ultimas.has(k)) ultimas.set(k, { ...m, n: 0 }); ultimas.get(k).n++; }
  return html`<section class="block pv-lid">
    <div class="row between"><h2>${t("Cómo prefiere que lo lideren")}</h2>${!edit && html`<button class="small-btn" onClick=${abrir}>${perfil.estilos?.length || perfil.nota ? t("Editar") : t("Agregar")}</button>`}</div>
    ${!edit ? (perfil.estilos?.length || perfil.nota ? html`<p>${(perfil.estilos ?? []).map((e) => html`<span class="pill">${t(e)}</span> `)}${perfil.nota && html`<span class="small"> ${perfil.nota}</span>`}</p>
        <p class="small muted">${t("Actualizado por {p} · {d}", { p: perfil.updated_by_name ?? "—", d: fmtDate(perfil.updated_at) })}</p>`
        : html`<p class="small muted">${t("Todavía no está cargado. Más adelante la preparación de 1:1 lo tendrá en cuenta.")}</p>`)
      : html`<div class="stack">
        <div class="pv-estilos">${ESTILOS.map((e) => html`<label class="check"><input type="checkbox" checked=${sel.includes(e)} onChange=${(ev) => setSel(ev.target.checked ? [...sel, e] : sel.filter((x) => x !== e))} /> ${t(e)}</label>`)}</div>
        <label>${t("Nota (opcional)")}<input maxLength="500" value=${nota} onInput=${(e) => setNota(e.target.value)} placeholder=${t("Ej.: prefiere el feedback el mismo día, por mensaje")} /></label>
        <div class="row end"><button onClick=${() => setEdit(false)}>${t("Cancelar")}</button><button class="primary" onClick=${guardar}>${t("Guardar")}</button></div>
      </div>`}
    <p class="small muted">${t("Solo lo ven sus líderes.")}</p>
    ${ultimas.size > 0 && html`<h3 class="mt">${t("Temas recurrentes")}</h3>
      <ul class="plain">${[...ultimas.values()].map((m) => html`<li><strong>${m.categoria ?? m.tema}</strong> · <span class=${m.estado === "se repite" ? "late-t" : ""}>${t(m.estado)}</span> <span class="small muted">${fmtDate(m.created_at)} · ${m.created_by_name ?? "—"}${m.n > 1 ? " · " + t("{n} marcas", { n: m.n }) : ""}</span></li>`)}</ul>`}
  </section>`;
}
