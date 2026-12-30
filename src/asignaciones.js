// =====================================================================
//  Cambio 47: asignaciones temporales
//  Gus o quien esté en public.asignadores mueve a alguien unas horas a otro proyecto.
//  La persona pulsa "Entendido" y elige su hora de inicio (el fin sale del tiempo asignado);
//  su líder lo ve en Team (etiqueta en la persona) y en la campanita.
//  Cambio 51: se puede asignar a varias personas a la vez (una asignación por persona, cada una con su
//  "Entendido"), con la misma hora de inicio opcional (supabase/34_asignacion_hora.sql) y aviso si se cruza con otra.
//  Solo visibilidad: no toca Rendimiento ni las horas de Bamboo. Permisos en supabase/31_asignaciones.sql.
// =====================================================================
import { h } from "preact";
import { useRef, useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, Modal, Empty, fmtDate, today, firstName, getLang } from "./app.js";

const html = htm.bind(h);

// Tiempo por día ("dia" = todo el día)
export const DURACIONES = [30, 60, 90, 120, 180, 240, "dia"];
export const durTxt = (m) => (m === "dia" || m == null ? t("Todo el día") : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? " 30" : ""}`);
const durDe = (a) => (a.todo_el_dia ? "dia" : a.minutos);

// Horas en medias horas
const aMin = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return h * 60 + m; };
const aHora = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const HORAS = Array.from({ length: 36 }, (_, i) => aHora(6 * 60 + i * 30));            // 06:00 … 23:30
const HORAS_FIN = [...HORAS.slice(1), "24:00"];
export const horarioTxt = (bloques) => (bloques ?? []).map((b) => `${b.de}–${b.a}`).join(", ");
const sumaBloques = (bloques) => (bloques ?? []).reduce((n, b) => n + aMin(b.a) - aMin(b.de), 0);

const sumarDias = (d, n) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
export const vigente = (a) => a.estado !== "cancelada" && a.hasta >= today();
const cubreHoy = (a) => a.desde <= today() && a.hasta >= today();

/** Cuándo, en corto: "Hoy", "Hoy, hasta 27 dic", "Mañana", "26 dic", "26 dic – 28 dic". */
function cuandoTxt(a) {
  const hoy = today();
  if (a.desde <= hoy && a.hasta >= hoy) return a.hasta > hoy ? t("Hoy, hasta {d}", { d: fmtDate(a.hasta) }) : t("Hoy");
  const base = a.desde === sumarDias(hoy, 1) ? t("Mañana") : fmtDate(a.desde);
  return a.hasta > a.desde ? `${base} – ${fmtDate(a.hasta)}` : base;
}

/** "Hoy: Blogs, 2 h · 15:00–17:00" */
export function etiquetaTxt(a) {
  const hor = a.bloques?.length ? " · " + horarioTxt(a.bloques) : a.hora_inicio ? " · " + t("desde las {h}", { h: a.hora_inicio }) : "";
  return `${cuandoTxt(a)}: ${a.proyecto}, ${durTxt(durDe(a))}${hor}`;
}

/** Cambio 51: horario de una asignación en minutos [[de, a], …]; null = todavía sin hora definida. */
function tramos(a) {
  if (a.bloques?.length) return a.bloques.map((b) => [aMin(b.de), aMin(b.a)]);
  if (a.todo_el_dia) return [[0, 1440]];
  return a.hora_inicio ? [[aMin(a.hora_inicio), aMin(a.hora_inicio) + a.minutos]] : null;
}
/** ¿Se cruzan? "si", "quizas" (mismo día, pero alguna no tiene hora) o null. */
export function cruce(a, b) {
  if (a.estado === "cancelada" || b.estado === "cancelada" || a.desde > b.hasta || b.desde > a.hasta) return null;
  const x = tramos(a), y = tramos(b);
  // Una de todo el día se cruza con cualquier otra, tenga hora o no
  if ((a.todo_el_dia && !a.bloques?.length) || (b.todo_el_dia && !b.bloques?.length)) return "si";
  if (!x || !y) return "quizas";
  return x.some(([d1, f1]) => y.some(([d2, f2]) => d1 < f2 && d2 < f1)) ? "si" : null;
}

/** Datos de la función en el contexto (si el SQL 31 no corrió: no disponible) */
export const asigDe = (ctx) => ctx.data.asig ?? { available: false, lista: [], puede: false, proyectos: [], personas: [] };
export const puedeAsignar = (ctx) => { const s = asigDe(ctx); return s.available && s.puede; };

/** Persona por id: lo que ya veo, o la lista de quien asigna (gente de otros grupos). */
function personaDe(ctx, id) {
  const p = ctx.idx.person(id);
  const q = asigDe(ctx).personas.find((x) => x.id === id);
  if (p) return { ...p, group_name: ctx.idx.group(p.group_id)?.name ?? q?.group_name, lead_names: q?.lead_names, lead_person_ids: q?.lead_person_ids };
  return q ?? null;
}
const nombreP = (ctx, id) => personaDe(ctx, id)?.full_name ?? t("Otra persona");

/** Líderes de la persona (ids): los del grupo, sin ella misma. */
function lideresDe(ctx, pid) {
  const q = asigDe(ctx).personas.find((x) => x.id === pid);
  if (q?.lead_person_ids?.length) return q.lead_person_ids;
  const p = ctx.idx.person(pid);
  return p ? ctx.data.group_leads.filter((l) => l.group_id === p.group_id && l.person_id !== pid).map((l) => l.person_id) : [];
}
const soyLiderDe = (ctx, pid) => !!ctx.me?.person_id && pid !== ctx.me.person_id && lideresDe(ctx, pid).includes(ctx.me.person_id);

// ---------------------------------------------------------------------
// Slack (en inglés, listo para copiar)
// ---------------------------------------------------------------------
const fechaEn = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
function cuandoEn(a) {
  const hoy = today();
  if (a.desde === a.hasta) return a.desde === hoy ? `today (${fechaEn(a.desde)})` : a.desde === sumarDias(hoy, 1) ? `tomorrow (${fechaEn(a.desde)})` : `on ${fechaEn(a.desde)}`;
  return `from ${fechaEn(a.desde)} to ${fechaEn(a.hasta)}`;
}
const durEn = (a) => (a.todo_el_dia ? "the whole day" : `${a.minutos < 60 ? a.minutos + " min" : a.minutos / 60 + (a.minutos / 60 === 1 ? " hour" : " hours")}${a.desde !== a.hasta ? " per day" : ""}`);
const appUrl = () => (typeof location !== "undefined" ? location.origin + location.pathname : "");

const listaEn = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const nombreCorto = (ctx, id) => { const p = personaDe(ctx, id); return firstName(p?.nickname || p?.full_name || ""); };

/** Mensajes de una o varias asignaciones iguales (mismo proyecto, fecha y tiempo): uno por persona y uno por líder(es). */
export function mensajesAsig(ctx, asigs) {
  const out = asigs.map((a) => {
    const extra = [a.detalle && `Task: ${a.detalle}`, a.nota && `Note: ${a.nota}`].filter(Boolean);
    return { key: "p" + a.id, to: personaDe(ctx, a.person_id)?.full_name ?? "—", text: [
      `Hi ${nombreCorto(ctx, a.person_id)}! You're temporarily assigned to *${a.proyecto}* ${cuandoEn(a)}, ${durEn(a)}${a.hora_inicio ? `, starting at ${a.hora_inicio}` : ""}.`, ...extra,
      a.estado === "confirmada" ? `Thanks for confirming: ${horarioTxt(a.bloques)}.`
        : `Please open Team Coach, click *Got it* and ${a.hora_inicio ? "confirm your time" : `choose ${a.todo_el_dia ? "your working hours" : "your start time"}`}: ${appUrl()}`,
    ].join("\n") };
  });
  const yo = ctx.me?.person_id;
  // Al líder (o los co-líderes) de cada persona; si el que asigna es su líder, no hace falta. Mismos líderes = un solo mensaje.
  const porLider = new Map();
  for (const a of asigs) {
    const ids = lideresDe(ctx, a.person_id).filter((id) => id !== yo && personaDe(ctx, id)?.full_name).sort();
    if (ids.length) { const k = ids.join(); porLider.set(k, { ids, as: [...(porLider.get(k)?.as ?? []), a] }); }
  }
  for (const [k, { ids, as }] of porLider) {
    const a = as[0], lids = ids.map((id) => personaDe(ctx, id).full_name), gente = listaEn(as.map((x) => nombreCorto(ctx, x.person_id)));
    out.push({ key: "l" + k, to: lids.join(", "), text: [
      `Hi ${listaEn(lids.map(firstName))}, heads-up: ${gente} ${as.length > 1 ? "are" : "is"} temporarily helping *${a.proyecto}* ${cuandoEn(a)}, ${durEn(a)}${a.hora_inicio ? `, starting at ${a.hora_inicio}` : ""}.`,
      ...(a.detalle ? [`Task: ${a.detalle}`] : []),
      a.estado === "confirmada" ? `Confirmed time: ${horarioTxt(a.bloques)}.` : `${as.length > 1 ? "Each of them" : gente} will confirm the time slot in Team Coach.`,
    ].join("\n") });
  }
  return out;
}

function SlackAsig({ asigs }) {
  const ctx = useApp();
  const copiar = (txt) => { navigator.clipboard?.writeText(txt); toast(t("Copiado")); };
  return html`<div class="slack-msgs">${mensajesAsig(ctx, asigs).map((x) => html`<div class="slack-msg" key=${x.key}>
    <header><strong>${x.to}</strong><button class="small" type="button" onClick=${() => copiar(x.text)}>${t("Copiar")}</button></header>
    <pre>${x.text}</pre></div>`)}</div>`;
}

// ---------------------------------------------------------------------
// Asignar (admin y asignadores)
// ---------------------------------------------------------------------
const OTRO = "__otro";

const sinTilde = (x) => String(x ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

/** Cambio 51: varias personas, con buscador (nombre, apodo o grupo; sin importar tildes). */
function PersonasAsignables({ value, onChange }) {
  const ctx = useApp();
  const [q, setQ] = useState("");
  const palabras = sinTilde(q).split(/\s+/).filter(Boolean);
  const ps = asigDe(ctx).personas.filter((p) => { const x = sinTilde(`${p.full_name} ${p.nickname ?? ""} ${p.group_name ?? ""}`); return palabras.every((w) => x.includes(w)); });
  const grupos = [...new Set(ps.map((p) => p.group_name ?? ""))];
  const cambiar = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  // Enter en el buscador no envía el formulario: marca a la persona si solo queda una
  const tecla = (e) => { if (e.key !== "Enter") return; e.preventDefault(); if (ps.length === 1) { cambiar(ps[0].id); setQ(""); } };
  return html`<div class="asig-sel" role="group" aria-label=${t("Personas")}>
    <span class="asig-lbl">${t("Personas")}${value.length ? ` (${value.length})` : ""}</span>
    ${value.length > 0 && html`<div class="asig-chips">${value.map((id) => html`<button type="button" class="pill" key=${id} onClick=${() => cambiar(id)} aria-label=${`${t("Quitar")}: ${nombreP(ctx, id)}`}>${nombreP(ctx, id)} ✕</button>`)}</div>`}
    <input type="search" value=${q} placeholder=${t("Buscar por nombre o grupo")} aria-label=${t("Buscar por nombre o grupo")} onInput=${(e) => setQ(e.target.value)} onKeyDown=${tecla} />
    <div class="asig-ops">
      ${grupos.map((g) => html`<div key=${g}><p class="small muted">${g || t("Sin grupo")}</p>
        ${ps.filter((p) => (p.group_name ?? "") === g).map((p) => html`<label class="check" key=${p.id}><input type="checkbox" checked=${value.includes(p.id)} onChange=${() => cambiar(p.id)} /> ${p.full_name}</label>`)}</div>`)}
      ${!ps.length && html`<p class="small muted">${t("Nadie coincide con la búsqueda.")}</p>`}
    </div>
  </div>`;
}

export function AsignarModal({ personId, onClose }) {
  const ctx = useApp();
  const { api, reload } = ctx;
  const s = asigDe(ctx);
  const [pids, setPids] = useState(personId ? [personId] : []);
  const [rango, setRango] = useState(false);
  const [desde, setDesde] = useState(today());
  const [hasta, setHasta] = useState(today());
  const [proy, setProy] = useState("");
  const [nuevo, setNuevo] = useState("");
  const [detalle, setDetalle] = useState("");
  const [dur, setDur] = useState(60);
  const [durTocada, setDurTocada] = useState(false);
  const [nota, setNota] = useState("");
  const [pide, setPide] = useState(null);       // null = lo que diga el proyecto
  const [inicio, setInicio] = useState("");     // "" = la elige cada persona
  const [busy, setBusy] = useState(false);
  const guardando = useRef(false);              // un doble clic no debe guardar dos veces (busy llega un render tarde)
  const [cruces, setCruces] = useState(null);   // null = formulario; lista (o vacía) = resumen antes de guardar
  const [hechas, setHechas] = useState(null);   // asignaciones guardadas → mensajes de Slack

  const nombreProy = proy === OTRO ? nuevo.trim() : proy;
  const existente = s.proyectos.find((x) => x.nombre.toLowerCase() === nombreProy.toLowerCase());
  const pideDetalle = pide ?? existente?.pide_detalle ?? false;
  const pideCaso = !!existente?.pide_caso;
  // Aprendizaje simple: lo reciente del mismo proyecto
  const recientes = s.lista.filter((a) => a.proyecto === existente?.nombre).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const detallesRec = [...new Set(recientes.map((a) => a.detalle).filter(Boolean))].slice(0, 6);
  const elegirProy = (v) => {
    setProy(v); setPide(null);
    const ult = s.lista.filter((a) => a.proyecto === v).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (ult && !durTocada) setDur(durDe(ult));
  };

  const nombres = pids.map((id) => nombreP(ctx, id));
  const comun = { desde, hasta: rango ? hasta : desde, proyecto: existente?.nombre ?? nombreProy, detalle: detalle.trim() || null,
    minutos: dur === "dia" ? null : dur, todo_el_dia: dur === "dia", nota: nota.trim() || null, ...(s.conHora ? { hora_inicio: inicio || null } : {}) };

  if (hechas) return html`<${Modal} title=${hechas.length > 1 ? t("{n} asignaciones guardadas", { n: hechas.length }) : t("Asignación guardada")} onClose=${onClose} wide>
    <p>${hechas.length > 1 ? t("Cada persona la verá en su campanita y en su inicio. Cada una queda pendiente hasta que confirme.")
      : t("{n} la verá en su campanita y en su inicio. Queda pendiente hasta que confirme.", { n: firstName(nombreP(ctx, hechas[0].person_id)) })}</p>
    <h3>${t("Mensajes para Slack")}</h3>
    <${SlackAsig} asigs=${hechas} />
    <div class="row end mt"><button class="primary" onClick=${onClose}>${t("Listo")}</button></div>
  <//>`;

  // Paso 1: valida y busca cruces con lo que hay ahora en la base (no con lo cargado al abrir la página)
  const revisar = async (e) => {
    e.preventDefault();
    if (!pids.length) return toast(t("Elige al menos a una persona."), "bad");
    if (!desde || (rango && !hasta)) return toast(t("Elige la fecha."), "bad");
    if (!nombreProy) return toast(t("Elige el proyecto."), "bad");
    if (rango && hasta < desde) return toast(t("La fecha final no puede ser anterior a la inicial."), "bad");
    if (inicio && dur !== "dia" && aMin(inicio) + dur > 1440) return toast(t("Con esa hora de inicio, el tiempo pasa de la medianoche."), "bad");
    if (pideDetalle && !detalle.trim()) return toast(t("Para {p} hay que escribir el caso o la tarea.", { p: nombreProy }), "bad");
    if (pideCaso && !/[0-9]{3,}/.test(detalle)) return toast(t("Para {p} el detalle debe incluir el número de caso.", { p: nombreProy }), "bad");
    setBusy(true);
    try {
      const otras = api.asignacionesEntre ? await api.asignacionesEntre(pids, comun.desde, comun.hasta) : s.lista.filter((a) => pids.includes(a.person_id));
      setCruces(otras.map((a) => ({ a, tipo: cruce(comun, a) })).filter((x) => x.tipo)
        .sort((x, y) => pids.indexOf(x.a.person_id) - pids.indexOf(y.a.person_id) || x.a.desde.localeCompare(y.a.desde)));
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };

  // Paso 2: una fila por persona en un solo insert (se guardan todas o ninguna)
  const save = async () => {
    if (guardando.current) return;
    guardando.current = true;
    setBusy(true);
    try {
      if (!existente) await api.upsert("asignacion_proyectos", [{ nombre: comun.proyecto, pide_detalle: pideDetalle }]);
      else if (pide !== null && pide !== existente.pide_detalle) await api.updateWhere("asignacion_proyectos", { nombre: comun.proyecto }, { pide_detalle: pide });
      const filas = await api.insert("asignaciones", pids.map((person_id) => ({ ...comun, person_id })));
      setHechas(filas);
      await reload();
    } catch (x) { toast(x.message, "bad"); }
    guardando.current = false;
    setBusy(false);
  };

  if (cruces) return html`<${Modal} title=${t("Revisa antes de asignar")} onClose=${onClose}>
    <div class="stack">
      <p><strong>${pids.length > 1 ? t("Asignar a {n} personas:", { n: pids.length }) : t("Asignar a 1 persona:")}</strong> ${nombres.join(", ")}</p>
      <p>${etiquetaTxt(comun)}${comun.detalle && html`<br /><span class="small">${comun.detalle}</span>`}</p>
      ${s.conHora && !inicio && html`<p class="small muted">${t("Sin hora de inicio: la elige cada persona.")}</p>`}
      ${cruces.length > 0 && html`<div class="asig-cruces" role="alert">
        <strong>${t("Ya tienen otra asignación en esas fechas:")}</strong>
        <ul>${cruces.map(({ a, tipo }) => html`<li key=${a.id}><strong>${nombreP(ctx, a.person_id)}</strong> · ${etiquetaTxt(a)} · ${t(a.estado === "confirmada" ? "confirmada" : "por confirmar")}
          <span class=${"small " + (tipo === "si" ? "late-t" : "gold-t")}> ${tipo === "si" ? t("Se cruza con este horario.") : t("Podría cruzarse: falta definir una hora.")}</span></li>`)}</ul>
      </div>`}
      <div class="row end"><button type="button" disabled=${busy} onClick=${() => setCruces(null)}>${t("Volver")}</button>
        <button class="primary" disabled=${busy} onClick=${save}>${cruces.length ? t("Asignar de todos modos") : t("Asignar")}</button></div>
    </div>
  <//>`;

  return html`<${Modal} title=${t("Asignar temporalmente")} onClose=${onClose}>
    <form class="stack" onSubmit=${revisar}>
      <${PersonasAsignables} value=${pids} onChange=${setPids} />
      <div class="row">
        <label class="grow">${rango ? t("Desde") : t("Fecha")}<input type="date" value=${desde} onInput=${(e) => { setDesde(e.target.value); if (hasta < e.target.value) setHasta(e.target.value); }} /></label>
        ${rango && html`<label class="grow">${t("Hasta")}<input type="date" value=${hasta} min=${desde} onInput=${(e) => setHasta(e.target.value)} /></label>`}
      </div>
      <label class="check"><input type="checkbox" checked=${rango} onChange=${(e) => setRango(e.target.checked)} /> ${t("Varios días")}</label>
      <div class="row">
        <label class="grow">${t("Proyecto")}<select value=${proy} onChange=${(e) => elegirProy(e.target.value)}>
          <option value="">—</option>
          ${s.proyectos.map((x) => html`<option value=${x.nombre}>${x.nombre}</option>`)}
          <option value=${OTRO}>${t("Otro")}</option>
        </select></label>
        <label>${rango ? t("Tiempo por día") : t("Tiempo estimado")}<select value=${String(dur)} onChange=${(e) => { setDur(e.target.value === "dia" ? "dia" : Number(e.target.value)); setDurTocada(true); }}>
          ${DURACIONES.map((d) => html`<option value=${String(d)}>${durTxt(d)}</option>`)}
        </select></label>
        ${s.conHora && html`<label>${t("Hora de inicio")}<select value=${inicio} onChange=${(e) => setInicio(e.target.value)}>
          <option value="">${t("La elige cada persona")}</option>
          ${HORAS.map((x) => html`<option value=${x}>${x}</option>`)}
        </select></label>`}
      </div>
      ${proy === OTRO && html`<label>${t("Nombre del proyecto nuevo")}<input value=${nuevo} maxLength="60" onInput=${(e) => setNuevo(e.target.value)} placeholder=${t("Queda en la lista para la próxima vez")} /></label>`}
      ${nombreProy && html`<label>${t("Detalle")}${pideDetalle ? " *" : ""}
        <input value=${detalle} list="asig-det" onInput=${(e) => setDetalle(e.target.value)} placeholder=${pideCaso ? t("Número de caso y qué hay que hacer") : t("El caso o la tarea")} />
        <datalist id="asig-det">${detallesRec.map((d) => html`<option value=${d} />`)}</datalist></label>
        ${pideCaso && html`<p class="small muted">${t("Para {p} incluye el número de caso.", { p: nombreProy })}</p>`}
        ${!pideCaso && html`<label class="check"><input type="checkbox" checked=${pideDetalle} onChange=${(e) => setPide(e.target.checked)} /> ${t("Este proyecto siempre pide detalle")}</label>`}
        ${detallesRec.length > 0 && html`<p class="small muted">${t("Recientes en {p}:", { p: nombreProy })} ${detallesRec.slice(0, 3).map((d, i) => html`${i ? " · " : ""}<button type="button" class="link small" onClick=${() => setDetalle(d)}>${d}</button>`)}</p>`}`}
      <label>${t("Nota (opcional)")}<input value=${nota} onInput=${(e) => setNota(e.target.value)} /></label>
      <p class="small muted">${t("Cada persona confirma por separado y puede ajustar su hora de inicio. Su líder lo ve en Team y en la campanita. No cambia Rendimiento ni las horas de Bamboo.")}</p>
      <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy}>${t("Revisar")}</button></div>
    </form>
  <//>`;
}

export function AsignarBtn({ person }) {
  const ctx = useApp();
  const [open, setOpen] = useState(false);
  if (!puedeAsignar(ctx)) return null;
  return html`<button onClick=${() => setOpen(true)}>${t("Asignar temporalmente")}</button>
    ${open && html`<${AsignarModal} personId=${person?.id} onClose=${() => setOpen(false)} />`}`;
}

// ---------------------------------------------------------------------
// Confirmar (la persona): "Entendido" + hora de inicio; bloques opcionales
// ---------------------------------------------------------------------
function ConfirmarModal({ a, onClose }) {
  const { api, reload } = useApp();
  const dia = a.todo_el_dia;
  const min = a.minutos ?? 0;
  const previo = a.bloques?.length ? a.bloques : null;
  const ini0 = previo?.[0]?.de ?? a.hora_inicio ?? (dia ? "09:00" : "15:00");   // Cambio 51: la que puso quien asigna
  const [inicio, setInicio] = useState(ini0);
  const [fin, setFin] = useState(dia ? (previo?.[0]?.a ?? aHora(Math.min(aMin(ini0) + 540, 1440))) : null);
  const [repartir, setRepartir] = useState(!!previo && previo.length > 1);
  const [bloques, setBloques] = useState(previo ?? [{ de: ini0, a: aHora(Math.min(aMin(ini0) + (min || 60), 1440)) }]);
  const [busy, setBusy] = useState(false);

  const finCalc = dia ? fin : aHora(Math.min(aMin(inicio) + min, 1440));
  const elegidos = repartir ? bloques : [{ de: inicio, a: finCalc }];
  const suma = sumaBloques(elegidos);
  const orden = [...elegidos].sort((x, y) => aMin(x.de) - aMin(y.de));
  const malos = orden.some((b, i) => aMin(b.a) <= aMin(b.de) || (i > 0 && aMin(b.de) < aMin(orden[i - 1].a)));
  const setB = (i, k, v) => setBloques(bloques.map((b, j) => (j === i ? { ...b, [k]: v } : b)));

  const save = async () => {
    if (malos) return toast(t("Revisa el horario: cada bloque debe terminar después de empezar y no superponerse."), "bad");
    setBusy(true);
    try {
      await api.update("asignaciones", a.id, { estado: "confirmada", bloques: orden });
      toast(t("Confirmada"));
      await reload(); onClose();
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };

  return html`<${Modal} title=${t("Entendido")} onClose=${onClose}>
    <div class="stack">
      <p><strong>${a.proyecto}</strong> · ${cuandoTxt(a)} · ${durTxt(durDe(a))}</p>
      ${a.detalle && html`<p class="small">${a.detalle}</p>`}
      ${!repartir && html`<div class="row">
        <label>${t("Empiezo a las")}<select value=${inicio} onChange=${(e) => setInicio(e.target.value)}>${HORAS.map((x) => html`<option value=${x}>${x}</option>`)}</select></label>
        ${dia ? html`<label>${t("Termino a las")}<select value=${fin} onChange=${(e) => setFin(e.target.value)}>${HORAS_FIN.map((x) => html`<option value=${x}>${x}</option>`)}</select></label>`
          : html`<p class="asig-fin">${t("hasta las {h}", { h: finCalc })}</p>`}
      </div>`}
      ${repartir && html`<div class="stack">${bloques.map((b, i) => html`<div class="row" key=${i}>
          <label>${t("De")}<select value=${b.de} onChange=${(e) => setB(i, "de", e.target.value)}>${HORAS.map((x) => html`<option value=${x}>${x}</option>`)}</select></label>
          <label>${t("A")}<select value=${b.a} onChange=${(e) => setB(i, "a", e.target.value)}>${HORAS_FIN.map((x) => html`<option value=${x}>${x}</option>`)}</select></label>
          ${bloques.length > 1 && html`<button type="button" class="link small" onClick=${() => setBloques(bloques.filter((_, j) => j !== i))}>${t("Quitar")}</button>`}
        </div>`)}
        <button type="button" class="link small" onClick=${() => { const u = bloques[bloques.length - 1]; const d = Math.min(aMin(u?.a ?? "15:00") + 30, 1410); setBloques([...bloques, { de: aHora(d), a: aHora(Math.min(d + 30, 1440)) }]); }}>+ ${t("Otro bloque")}</button>
      </div>`}
      <label class="check"><input type="checkbox" checked=${repartir} onChange=${(e) => { setRepartir(e.target.checked); if (e.target.checked) setBloques([{ de: inicio, a: finCalc }]); }} /> ${t("Repartir en varios bloques")}</label>
      ${a.desde !== a.hasta && html`<p class="small muted">${t("El mismo horario para cada día, del {a} al {b}.", { a: fmtDate(a.desde), b: fmtDate(a.hasta) })}</p>`}
      ${malos ? html`<p class="small late-t">${t("Revisa el horario: cada bloque debe terminar después de empezar y no superponerse.")}</p>`
        : !dia && suma !== min ? html`<p class="small gold-t">${t("Tu horario suma {s} y lo asignado es {m}. Puedes confirmarlo igual.", { s: durTxt(suma), m: durTxt(min) })}</p>` : null}
      <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy} onClick=${save}>${t("Confirmar")}</button></div>
    </div>
  <//>`;
}

/** Cambio 54: abre una asignación desde su aviso. */
export function AbrirAsignacion({ id, onClose }) {
  const ctx = useApp();
  const a = asigDe(ctx).lista.find((x) => x.id === id);
  if (a && a.person_id === ctx.me?.person_id && vigente(a)) return html`<${ConfirmarModal} a=${a} onClose=${onClose} />`;
  return html`<${Modal} title=${t("Asignación")} onClose=${onClose}><p>${t("Esta asignación ya no está vigente.")}</p>
    <div class="row end"><button class="primary" onClick=${onClose}>${t("Cerrar")}</button></div><//>`;
}

// ---------------------------------------------------------------------
// Piezas que se muestran
// ---------------------------------------------------------------------
const EstadoPill = ({ a }) => html`<span class=${"pill asig-" + a.estado}>${t(a.estado === "confirmada" ? "Confirmada" : a.estado === "cancelada" ? "Cancelada" : "Por confirmar")}</span>`;

/** Etiqueta en el chip de Team: la de hoy o la próxima. */
export function EtiquetaAsig({ personId }) {
  const ctx = useApp();
  const vig = asigDe(ctx).lista.filter((a) => a.person_id === personId && vigente(a)).sort((a, b) => cubreHoy(b) - cubreHoy(a) || a.desde.localeCompare(b.desde));
  if (!vig.length) return null;
  const a = vig[0];
  return html`<span class=${"asig-tag asig-" + a.estado} title=${(a.detalle ?? "") + (vig.length > 1 ? " · " + t("y {n} más", { n: vig.length - 1 }) : "")}>${etiquetaTxt(a)} · ${t(a.estado === "confirmada" ? "confirmada" : "por confirmar")}</span>`;
}

function FilaAsig({ a, conPersona, conAcciones }) {
  const ctx = useApp();
  const { api, reload } = ctx;
  const [slack, setSlack] = useState(false);
  const [conf, setConf] = useState(false);
  const mia = a.person_id === ctx.me?.person_id;
  const cancelar = async () => {
    if (!confirm(t("¿Cancelar esta asignación?"))) return;
    try { await api.update("asignaciones", a.id, { estado: "cancelada" }); toast(t("Cancelada")); reload(); } catch (x) { toast(x.message, "bad"); }
  };
  return html`<li class=${"asig-row" + (a.estado === "cancelada" ? " dim" : "")}>
    <div class="grow">
      ${conPersona && html`<strong>${nombreP(ctx, a.person_id)}</strong> · `}<span>${etiquetaTxt(a)}</span> <${EstadoPill} a=${a} />
      ${a.detalle && html`<div class="small">${a.detalle}</div>`}
      ${a.nota && html`<div class="small muted">${a.nota}</div>`}
      <div class="small muted">${t("Asignó {p} · {d}", { p: a.created_by_name ?? "—", d: fmtDate(a.created_at.slice(0, 10)) })}</div>
    </div>
    <div class="row">
      ${mia && vigente(a) && html`<button class=${a.estado === "pendiente" ? "primary" : "small"} onClick=${() => setConf(true)}>${a.estado === "pendiente" ? t("Entendido") : t("Cambiar horario")}</button>`}
      ${conAcciones && puedeAsignar(ctx) && a.estado !== "cancelada" && html`<button class="small" onClick=${() => setSlack(true)}>Slack</button>
        ${vigente(a) && html`<button class="link small" onClick=${cancelar}>${t("Cancelar")}</button>`}`}
    </div>
    ${slack && html`<${Modal} title=${t("Mensajes para Slack")} wide onClose=${() => setSlack(false)}><${SlackAsig} asigs=${[a]} /><//>`}
    ${conf && html`<${ConfirmarModal} a=${a} onClose=${() => setConf(false)} />`}
  </li>`;
}

/** Tarjeta de la persona (en su inicio o arriba de Team si es líder): lo que le asignaron. */
export function MisAsignaciones() {
  const ctx = useApp();
  const mias = asigDe(ctx).lista.filter((a) => a.person_id === ctx.me?.person_id && vigente(a)).sort((a, b) => a.desde.localeCompare(b.desde));
  if (!mias.length) return null;
  return html`<section class=${"block asig-mias" + (mias.some((a) => a.estado === "pendiente") ? " pend" : "")}>
    <h2>${t("Te asignaron temporalmente")}</h2>
    <p class="small muted">${t("Pulsa Entendido y elige a qué hora empiezas.")}</p>
    <ul class="asig-list">${mias.map((a) => html`<${FilaAsig} a=${a} key=${a.id} />`)}</ul>
  </section>`;
}

/** En Team: quien asigna ve todo lo vigente y el botón; el líder, lo de su gente. */
export function AsigPanel() {
  const ctx = useApp();
  const s = asigDe(ctx);
  const [open, setOpen] = useState(false);
  if (!s.available) return null;
  const puede = puedeAsignar(ctx);
  const vig = s.lista.filter((a) => vigente(a) && a.person_id !== ctx.me?.person_id && (puede || soyLiderDe(ctx, a.person_id)))
    .sort((a, b) => cubreHoy(b) - cubreHoy(a) || a.desde.localeCompare(b.desde));
  return html`<${MisAsignaciones} />
    ${(puede || vig.length > 0) && html`<section class="block asig-panel">
      <div class="row between"><h2>${t("Asignaciones temporales")}</h2>${puede && html`<button onClick=${() => setOpen(true)}>${t("Asignar temporalmente")}</button>`}</div>
      ${vig.length ? html`<ul class="asig-list">${vig.map((a) => html`<${FilaAsig} a=${a} conPersona conAcciones key=${a.id} />`)}</ul>`
        : html`<p class="small muted">${t("No hay asignaciones vigentes.")}</p>`}
    </section>`}
    ${open && html`<${AsignarModal} onClose=${() => setOpen(false)} />`}`;
}

/** Historial en el perfil de la persona. */
export function AsigPersona({ person }) {
  const ctx = useApp();
  const todas = asigDe(ctx).lista.filter((a) => a.person_id === person.id).sort((a, b) => b.desde.localeCompare(a.desde));
  if (!todas.length) return null;
  return html`<section class="block">
    <h2>${t("Asignaciones temporales")}</h2>
    <ul class="asig-list">${todas.slice(0, 8).map((a) => html`<${FilaAsig} a=${a} conAcciones key=${a.id} />`)}</ul>
  </section>`;
}

// ---------------------------------------------------------------------
// Campanita
// ---------------------------------------------------------------------
export function campanaAsig(ctx) {
  const s = asigDe(ctx);
  if (!s.available) return [];
  const yo = ctx.me?.person_id;
  const uid = ctx.session?.user?.id;
  const out = [];
  const mias = s.lista.filter((a) => a.person_id === yo && a.estado === "pendiente" && vigente(a));
  if (mias.length) out.push({ k: "asig-mia", href: ctx.isMember ? "#/mi" : "#/equipo", titulo: t("Te asignaron temporalmente"),
    items: mias.map((a) => ({ id: "am" + a.id + a.desde + a.proyecto, meta: t("Pulsa Entendido y elige tu horario"), txt: etiquetaTxt(a), when: new Date(a.created_at).getTime() })) });
  // Líder de la persona, quien la asignó, o el admin: altas y confirmaciones
  const otras = s.lista.filter((a) => a.person_id !== yo && vigente(a) && (soyLiderDe(ctx, a.person_id) || a.created_by === uid || ctx.isAdmin));
  const items = [];
  for (const a of otras) {
    if (a.estado === "confirmada" && a.confirmada_at) items.push({ id: "ac" + a.id + a.confirmada_at, meta: t("Confirmó · {h}", { h: horarioTxt(a.bloques) }), txt: nombreP(ctx, a.person_id) + " → " + etiquetaTxt(a), when: new Date(a.confirmada_at).getTime() });
    else if (a.created_by !== uid) items.push({ id: "an" + a.id, meta: t("Pendiente de confirmar · asignó {p}", { p: a.created_by_name ?? "—" }), txt: nombreP(ctx, a.person_id) + " → " + etiquetaTxt(a), when: new Date(a.created_at).getTime() });
  }
  if (items.length) out.push({ k: "asig", href: "#/equipo", titulo: t("Asignaciones temporales"), items: items.sort((a, b) => b.when - a.when) });
  return out;
}
