// =====================================================================
//  Cambio 56: preparación de reuniones grupales (acción "prep_grupal" de coach; supabase/39_prep_grupal.sql)
//  Rutas: #/preparar-grupo/<id del grupo> · #/preparar-grupo/leads · #/preparar-grupo/equipo (las dos últimas, solo admin)
//  · <Compartible> es lo único que se ve en "Modo presentación": nada individual sensible.
//  · <SoloLider> empieza cerrado. Sus datos no viajan con la preparación: se piden al pulsar "Mostrar" y se borran de la
//    pantalla al ocultar, al cambiar de pestaña o de ventana y al presentar.
// =====================================================================
import { h } from "preact";
import { useState, useEffect, useRef } from "preact/hooks";
import htm from "htm";
import { useApp, t, Tx, srv, fmtDate, fmtCuando, toast, getLang, Busy, Empty, MeetingForm } from "./app.js";
import { METRICA, ESTADO, TIPO_FUENTE, nf } from "./prep.js";

const html = htm.bind(h);
const TITULO = { leads: "Leads sync", equipo: "Team meeting" };
const NOTAS = ["sin casos en el período", "sin horas registradas en el período", "menos de 5 revisiones de QA", "menos de 8 h registradas", "muy pocas personas para mostrarlo", "sin datos de las 2 semanas anteriores"];
const CHECK = [["logro", "Abrir con un logro"], ["tareas", "Revisar las tareas de la última reunión"], ["patron", "Conversar un patrón y acordar un paso"], ["ausencias", "Confirmar ausencias y coverage"], ["cierre", "Cerrar con responsables y fechas"]];
const etiqueta = (k) => (k === "casos_dia" ? "Casos por persona por día" : METRICA[k].label);
const rango = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);
const Vacio = ({ children }) => html`<p class="small muted pv-empty">${children}</p>`;
const Estado = ({ e }) => html`<span class=${"pill pv-e " + e}>${t(ESTADO[e])}</span>`;

/** Enlace para preparar la reunión de un grupo (lo ven su líder y el admin). */
export const PrepGrupoBtn = ({ id }) => {
  const { data, isMember } = useApp();
  return data.prep_grupal && !isMember ? html`<a class="small pg-link" href=${"#/preparar-grupo/" + id}>${t("Preparar reunión grupal")}</a>` : null;
};
/** Leads sync y Team meeting (solo admin), en Reuniones. */
export const PrepGrupalLinks = () => {
  const { data, isAdmin } = useApp();
  return data.prep_grupal && isAdmin ? html`<a class="btn" href="#/preparar-grupo/leads">${t("Preparar Leads sync")}</a><a class="btn" href="#/preparar-grupo/equipo">${t("Preparar Team meeting")}</a>` : null;
};

function Fuentes({ ids, fuentes }) {
  return html`<span class="pv-src">${(ids ?? []).map((f) => { const x = fuentes?.[f]; return x ? html`<span class="pill" title=${x.txt} key=${f}>${t(TIPO_FUENTE[x.tipo] ?? x.tipo)} · ${fmtDate(x.fecha)}</span>` : null; })}</span>`;
}
const Valor = ({ m, k = "valor" }) => METRICA[m.clave]?.fmt(m[k]) ?? "—";

function Foto({ p }) {
  const f = p.foto;
  return html`<section><h3>${p.tipo === "leads" ? t("Foto por grupo") : t("Foto del grupo")} <span class="small muted">${rango(f.desde, f.hasta)}</span></h3>
    ${p.tipo === "leads" ? html`<div class="pg-scroll"><table class="tbl pg-foto"><thead><tr><th>${t("Grupo")}</th>${["casos_dia", "capacidad", "qa_bugs", "rework_pct"].map((k) => html`<th key=${k}>${t(etiqueta(k))}</th>`)}</tr></thead>
      <tbody>${f.grupos.map((g) => html`<tr key=${g.id}><td><strong>${g.name}</strong></td>${g.metricas.map((m) => html`<td key=${m.clave}>${m.valor == null ? html`<span class="small muted" title=${t(m.nota)}>—</span>`
        : html`<strong><${Valor} m=${m} /></strong> <${Estado} e=${m.estado} /><div class="small muted">${m.antes == null ? t(m.nota) : t("Antes: {v}", { v: METRICA[m.clave].fmt(m.antes) })}</div>`}</td>`)}</tr>`)}</tbody></table></div>`
    : html`<div class="pv-foto">${f.metricas.map((m) => html`<div class=${"pv-m " + m.estado} key=${m.clave}>
        <div class="pv-m-top"><span class="small">${t(etiqueta(m.clave))}</span><${Estado} e=${m.estado} /></div>
        <strong class="pv-v"><${Valor} m=${m} /></strong>
        <span class="small muted">${[m.antes != null && t("Antes: {v}", { v: METRICA[m.clave].fmt(m.antes) }), m.nota && (NOTAS.includes(m.nota) ? t(m.nota) : m.nota)].filter(Boolean).join(" · ")}</span></div>`)}</div>`}
    ${f.bamboo && html`<p class=${"small pv-bamboo " + (f.bamboo.faltan ? "falta" : "ok")}>${f.bamboo.faltan ? t(f.bamboo.faltan === 1 ? "Bamboo: falta 1 día por registrar en total" : "Bamboo: faltan {n} días por registrar en total", { n: f.bamboo.faltan }) : t("Bamboo: registro completo")}</p>`}
    <p class="small muted">${t("Comparado con {a}. Hasta 10 % peor: bien; 10–25 %: atención; más: en riesgo.", { a: rango(f.antes_desde, f.antes_hasta) })}${p.tipo === "leads" ? " " + t("Cada grupo se compara solo consigo mismo.") : ""}
      ${f.datos_hasta && f.datos_hasta < p.generado ? " " + t("Datos de Rendimiento hasta {d}.", { d: fmtDate(f.datos_hasta) }) : ""}</p>
  </section>`;
}

function Tareas({ x }) {
  const n = x.cerradas.length + x.abiertas.length + x.vencidas.length;
  const fila = (a, clase, icono) => html`<li class=${clase} key=${a.id}>${icono} <${Tx} s=${a.body} /> <span class="small muted">· ${a.equipo ? t("Equipo") : a.quien}</span>
    <span class=${"small " + (clase === "late" ? "late-t" : "muted")}>${clase === "done" ? "" : a.due_date ? " · " + (clase === "late" ? t("Venció {d}", { d: fmtDate(a.due_date) }) : t("Para el {d}", { d: fmtDate(a.due_date) })) : " · " + t("Sin fecha")}</span></li>`;
  return html`<section><h3>${x.reunion ? t("Tareas de la última reunión ({d})", { d: fmtDate(x.reunion) }) : t("Tareas de la última reunión")}</h3>
    ${!x.reunion ? html`<${Vacio}>${t("Todavía no hay una reunión anterior de este tipo.")}<//>` : !n ? html`<${Vacio}>${t("Esa reunión no dejó tareas.")}<//>`
      : html`<p class="small muted">${t("{c} cerradas, {a} abiertas, {v} vencidas", { c: x.cerradas.length, a: x.abiertas.length, v: x.vencidas.length })}</p>
        <ul class="pv-pend">${x.vencidas.map((a) => fila(a, "late", "⚠"))}${x.abiertas.map((a) => fila(a, "", "○"))}${x.cerradas.map((a) => fila(a, "done", "✓"))}</ul>`}
  </section>`;
}

function Proximas({ x }) {
  const filas = [
    ...x.feriados.map((f) => [f.day, f.day, html`${t("Feriado")}: ${f.name} <span class="small muted">(${f.todos ? t("todos") : f.quienes.length > 6 ? t("{n} personas", { n: f.quienes.length }) : f.quienes.join(", ")})</span>`]),
    ...x.ausencias.map((a) => [a.desde, a.hasta, a.medio ? t("{n}: fuera medio día", { n: a.nombre }) : t("{n}: fuera", { n: a.nombre })]),
    ...x.coverage.map((a) => [a.desde, a.hasta, `Coverage: ${a.nombre}`]),
  ].sort((a, b) => a[0].localeCompare(b[0]));
  return html`<section><h3>${t("Próximas 2 semanas")} <span class="small muted">${rango(x.desde, x.hasta)}</span></h3>
    ${!filas.length ? html`<${Vacio}>${t("Sin ausencias ni feriados.")}<//>` : html`<ul>${filas.map(([d, h2, que], i) => html`<li key=${i}><strong>${rango(d, h2)}</strong> · ${que}</li>`)}</ul>`}
    ${!x.sabido && html`<p class="small muted">${t("Bamboo todavía no trajo las próximas semanas: puede faltar alguna ausencia.")}</p>`}
  </section>`;
}

/** Lo que se puede mostrar frente al grupo. Con "ops" (vista del líder) agrega los botones; al presentar, no hay ninguno. */
function Compartible({ p, marcas, ops }) {
  const visibles = (sec) => (p[sec] ?? []).filter((x) => ops || marcas[x.clave] !== false);
  const punto = (sec) => (x) => html`<li key=${x.clave} class=${marcas[x.clave] === false ? "pg-off" : ""}><${Tx} s=${x.texto} />${x.accion && html`<div class="small">→ <${Tx} s=${x.accion} /></div>`} <${Fuentes} ids=${x.fuentes} fuentes=${p.fuentes} />
    ${ops && html`<div class="pg-ops"><button class=${"mini" + (marcas[x.clave] === true ? " on" : "")} aria-pressed=${marcas[x.clave] === true} onClick=${() => ops.marcar(sec, x, true)}>${t("Útil")}</button>
      <button class=${"mini" + (marcas[x.clave] === false ? " on" : "")} aria-pressed=${marcas[x.clave] === false} onClick=${() => ops.marcar(sec, x, false)}>${t("Descartar")}</button>
      ${x.repite && html`<span class="pg-rep"><span class="small muted">${t("Se repite")}:</span> <button class="mini" onClick=${() => ops.tema(x.repite, "resuelto")}>${t("Resuelto")}</button><button class="mini" onClick=${() => ops.tema(x.repite, "se repite")}>${t("Sigue igual")}</button>${ops.ultima(x.repite)}</span>`}</div>`}</li>`;
  const bien = visibles("bien"), mejorar = visibles("mejorar"), agenda = visibles("agenda");
  return html`<div class="prep pv2">
    <${Foto} p=${p} />
    <${Tareas} x=${p.tareas} />
    <div class="pv-two">
      <section class="pv-bien"><h3>${t("Lo que salió bien")}</h3>${bien.length ? html`<ul>${bien.map(punto("bien"))}</ul>` : html`<${Vacio}>${t("Sin kudos ni logros del grupo en este período.")}<//>`}</section>
      <section class="pv-mejorar"><h3>${t("A mejorar como grupo")}</h3>${mejorar.length ? html`<ul>${mejorar.map(punto("mejorar"))}</ul>` : html`<${Vacio}>${t("Ningún patrón se repite en el grupo.")}<//>`}</section>
    </div>
    <${Proximas} x=${p.proximas} />
    <section><h3>${t("Temas sugeridos")}</h3>${agenda.length ? html`<ol>${agenda.map(punto("agenda"))}</ol>` : html`<${Vacio}>${t("Sin temas sugeridos.")}<//>`}</section>
    ${ops && p.sin_ia && html`<p class="small muted">${t("No había datos del período para la IA: no se usó.")}</p>`}
  </div>`;
}

function SoloLider({ prepId }) {
  const { api } = useApp();
  const [filas, setFilas] = useState(null);   // null = oculto: no hay nada en la página
  const pedido = useRef(0);
  const ocultar = () => { pedido.current++; setFilas(null); };
  useEffect(() => {
    const alSalir = () => { if (document.visibilityState === "hidden") ocultar(); };
    document.addEventListener("visibilitychange", alSalir); addEventListener("blur", ocultar);
    return () => { document.removeEventListener("visibilitychange", alSalir); removeEventListener("blur", ocultar); };
  }, []);
  const mostrar = async () => {
    const n = ++pedido.current;
    try { const r = await api.select("prep_grupal_lider", { prep_id: prepId }, { limit: 1000 }); if (n === pedido.current) setFilas(r); } catch (x) { toast(srv(x.message), "bad"); }
  };
  if (!filas) return html`<section class="pg-lider cerrado"><div class="row between"><div><h3>🔒 ${t("Solo para el líder")}</h3><p class="small muted">${t("Quién está en riesgo y por qué. No lo abras mientras compartes pantalla.")}</p></div><button onClick=${mostrar}>${t("Mostrar")}</button></div></section>`;
  const de = (c) => filas.filter((f) => f.clase === c).map((f) => ({ ...f.datos, person_id: f.person_id }));
  const peso = (x) => (x.metricas ?? []).filter((m) => m.estado === "riesgo").length * 2 + (x.incidencias?.criticas ? 3 : 0);
  const riesgo = de("riesgo").sort((a, b) => peso(b) - peso(a) || a.nombre.localeCompare(b.nombre));
  const lista = (titulo, xs, fila) => (xs.length ? html`<h4>${titulo}</h4><ul>${xs.map((x, i) => html`<li key=${i}>${fila(x)}</li>`)}</ul>` : null);
  return html`<section class="pg-lider">
    <div class="row between"><h3>🔒 ${t("Solo para el líder")}</h3><button class="primary" onClick=${ocultar}>${t("Ocultar ahora")}</button></div>
    <p class="small muted">${t("Para tratarlo en su 1:1. Se oculta solo si cambias de ventana o de pestaña.")}</p>
    <h4>${t("En riesgo")}</h4>
    ${riesgo.length ? html`<ul>${riesgo.map((x) => html`<li key=${x.person_id}><strong>${x.nombre}</strong>${x.grupo ? html` <span class="small muted">${x.grupo}</span>` : ""}: ${[
      ...x.metricas.map((m) => t("{m} {v} (su promedio: {p})", { m: t(etiqueta(m.clave)), v: METRICA[m.clave].fmt(m.valor), p: METRICA[m.clave].fmt(m.propio) })),
      x.incidencias && t("{n} incidencia(s) en 30 días, {c} crítica(s)", { n: x.incidencias.n, c: x.incidencias.criticas })].filter(Boolean).join(" · ")} <a class="small" href=${"#/preparar/" + x.person_id}>${t("Preparar 1:1")}</a></li>`)}</ul>` : html`<${Vacio}>${t("Nadie en riesgo contra su propio promedio.")}<//>`}
    ${lista(t("Patrones de una persona"), de("patron"), (x) => html`<strong>${x.nombre}</strong>: ${x.categoria} (${x.n}) <span class="small muted">${t(TIPO_FUENTE[x.tipo] ?? x.tipo)}</span>`)}
    ${lista(t("Reconocer en privado"), de("kudo"), (x) => html`<strong>${x.nombre}</strong>: <${Tx} s=${x.texto} /> <span class="small muted">${fmtDate(x.fecha)}</span>`)}
    ${lista(t("Tareas que no se muestran al grupo"), de("tarea"), (x) => html`${x.nombre ? html`<strong>${x.nombre}</strong>: ` : ""}<${Tx} s=${x.body} />${x.due_date ? html` <span class="small muted">${fmtDate(x.due_date)}</span>` : ""}`)}
    ${lista(t("Bamboo: días por registrar"), de("bamboo"), (x) => html`<strong>${x.nombre}</strong>: ${x.faltan.map((d) => fmtDate(d)).join(", ")}`)}
    ${lista(t("Números de grupos chicos"), de("numeros"), (x) => html`${x.grupo ? html`<strong>${x.grupo}</strong>: ` : ""}${x.metricas.map((m) => `${t(etiqueta(m.clave))} ${METRICA[m.clave].fmt(m.valor)}${m.antes != null ? ` (${t("Antes: {v}", { v: METRICA[m.clave].fmt(m.antes) })})` : ""}`).join(" · ")}`)}
  </section>`;
}

export function PrepGrupalPage({ id }) {
  const { api, data, idx, isAdmin, me, session } = useApp();
  const tipo = id === "leads" || id === "equipo" ? id : "grupo";
  const g = tipo === "grupo" ? idx.group(id) : null;
  const puede = data.prep_grupal && (tipo === "grupo" ? !!g : isAdmin);
  const filtro = tipo === "grupo" ? { tipo, group_id: id } : { tipo };
  const titulo = g?.name ?? TITULO[tipo];
  const [lista, setLista] = useState(null);
  const [sel, setSel] = useState(null);
  const [marcas, setMarcas] = useState({});
  const [temas, setTemas] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [presentar, setPresentar] = useState(false);
  const [notas, setNotas] = useState(false);
  const enCurso = useRef(false);

  const generar = async () => {
    if (enCurso.current) return;
    enCurso.current = true; setBusy(true); setErr("");
    try { const { prep } = await api.fn("prep_grupal", { tipo, group_id: tipo === "grupo" ? id : null, lang: getLang() }); setLista((l) => [prep, ...(l ?? [])]); setSel(prep); }
    catch (x) { setErr(srv(x.message)); }
    enCurso.current = false; setBusy(false);
  };
  const cargarTemas = () => api.select("temas_grupo", filtro, { order: "created_at", desc: true }).then(setTemas).catch(() => {});
  useEffect(() => {
    if (!puede) return;
    api.select("preps_grupales", filtro, { order: "created_at", desc: true, limit: 20 }).then((r) => { setLista(r); setSel(r[0] ?? null); if (!r.length) generar(); }).catch((x) => { setLista([]); setErr(srv(x.message)); });
    cargarTemas();
  }, [id]);
  useEffect(() => {
    setMarcas({});
    if (sel) api.select("prep_grupal_marcas", { prep_id: sel.id, created_by: session.user.id }).then((r) => setMarcas(Object.fromEntries(r.map((m) => [m.clave, m.util])))).catch(() => {});
  }, [sel?.id]);
  useEffect(() => {
    if (!presentar) return;
    const f = (e) => e.key === "Escape" && setPresentar(false);
    addEventListener("keydown", f); document.body.classList.add("pg-presentando");
    return () => { removeEventListener("keydown", f); document.body.classList.remove("pg-presentando"); };
  }, [presentar]);
  if (!puede) return html`<section class="page"><${Empty}>${data.prep_grupal ? t("No tienes acceso a esta sección.") : t("Falta correr 39_prep_grupal.sql en Supabase.")}<//></section>`;

  const p = sel?.result;
  const ops = {
    marcar: async (seccion, x, util) => {
      const quitar = marcas[x.clave] === util, antes = marcas;
      setMarcas({ ...marcas, [x.clave]: quitar ? undefined : util });
      try {
        if (quitar) await api.removeWhere("prep_grupal_marcas", { prep_id: sel.id, clave: x.clave, created_by: session.user.id });
        else await api.upsert("prep_grupal_marcas", [{ prep_id: sel.id, clave: x.clave, created_by: session.user.id, util, seccion, texto: x.texto.slice(0, 400) }]);
      } catch (e) { setMarcas(antes); toast(srv(e.message), "bad"); }
    },
    tema: async (categoria, estado) => {
      try { await api.insert("temas_grupo", [{ ...filtro, categoria, estado, prep_id: sel.id }]); toast(estado === "resuelto" ? t("Marcado como resuelto") : t("Marcado: se repite")); cargarTemas(); } catch (e) { toast(srv(e.message), "bad"); }
    },
    ultima: (cat) => { const m = temas.find((x) => x.categoria.toLowerCase() === cat.toLowerCase()); return m ? html` <span class="small muted">${t("Última marca: {e} · {d} · {p}", { e: t(m.estado), d: fmtDate(m.created_at.slice(0, 10)), p: m.created_by_name ?? "—" })}</span>` : null; },
  };
  const check = async (k, ok) => {
    const checklist = { ...sel.checklist, [k]: ok }, nuevo = { ...sel, checklist };
    setSel(nuevo); setLista((l) => l.map((x) => (x.id === sel.id ? nuevo : x)));
    try { await api.update("preps_grupales", sel.id, { checklist }); } catch (e) { toast(srv(e.message), "bad"); }
  };
  const otra = () => { if (!sel || confirm(t("Ya hay una preparación del {d}. ¿Generar otra con IA?", { d: fmtCuando(sel.created_at) }))) generar(); };

  if (presentar && p) return html`<div class="pg-present"><header class="row between"><h1>${titulo}</h1><button onClick=${() => setPresentar(false)}>${t("Salir de la presentación")}</button></header><${Compartible} p=${p} marcas=${marcas} /></div>`;

  // La reunión se guarda como siempre (kind "grupal"): "Analizar con IA" sigue igual y sus tareas alimentan la siguiente preparación
  const lideres = g ? data.group_leads.filter((l) => l.group_id === g.id).sort((a, b) => b.is_primary - a.is_primary).map((l) => l.person_id) : [];
  const conQuien = isAdmin ? lideres[0] ?? "" : me?.person_id ?? "";
  return html`<section class="page prep-page">
    <a class="back" href=${tipo === "grupo" ? "#/equipo" : "#/reuniones"}>${tipo === "grupo" ? t("Equipo") : t("Reuniones")}</a>
    <header class="page-head"><div><h1>${t("Próxima reunión: {n}", { n: titulo })}</h1><p class="muted">${t("Lo de arriba se puede mostrar al grupo. Para compartir pantalla, usa el modo presentación.")}</p></div>
      <div class="head-actions">${p && !busy && html`<button class="primary" onClick=${() => { setNotas(false); setPresentar(true); }}>${t("Modo presentación")}</button>`}
        <button onClick=${() => setNotas(!notas)}>${notas ? t("Ocultar notas") : t("Tomar notas al lado")}</button></div></header>
    <div class=${"prep-split" + (notas ? "" : " solo")}>
      <div class="prep-col">
        ${sel && !busy && html`<div class="ai-bar"><span class="small">${t("Generado por {p} · {d}", { p: sel.created_by_name ?? "—", d: fmtCuando(sel.created_at) })}${sel.meeting_id ? " · " + t("vinculada a su reunión") : ""}</span>
          <span class="row">${lista.length > 1 && html`<select class="mini" value=${sel.id} aria-label=${t("Versiones anteriores")} onChange=${(e) => setSel(lista.find((x) => x.id === e.target.value))}>${lista.map((x) => html`<option value=${x.id} key=${x.id}>${fmtCuando(x.created_at)} · ${x.created_by_name ?? "—"}</option>`)}</select>`}
            <button onClick=${otra}>${t("Generar de nuevo")}</button></span></div>`}
        ${err && html`<p class="error">${err}</p>${!sel && html`<button onClick=${generar}>${t("Reintentar")}</button>`}`}
        ${busy || (!lista && !err) ? html`<${Busy} label=${t("Preparando la reunión…")} />` : p && html`
          <${Compartible} p=${p} marcas=${marcas} ops=${ops} key=${sel.id} />
          <section class="pv-check pg-check"><h3>${t("Checklist del líder")}</h3>${CHECK.map(([k, l]) => html`<label class="check" key=${k}><input type="checkbox" checked=${!!sel.checklist?.[k]} onChange=${(e) => check(k, e.target.checked)} /> <span>${t(l)}</span></label>`)}</section>
          <${SoloLider} prepId=${sel.id} key=${"l" + sel.id} />`}
      </div>
      ${notas && html`<div class="prep-col notes-col"><h2>${t("Notas de la reunión")}</h2><${MeetingForm} personId=${conQuien} grupal=${{ clave: id, titulo: tipo === "grupo" ? "" : TITULO[tipo], sinPersona: !conQuien }} compact
        onSaved=${async (m) => { if (sel) await api.update("preps_grupales", sel.id, { meeting_id: m.id }).catch(() => {}); }} /></div>`}
    </div>
  </section>`;
}
