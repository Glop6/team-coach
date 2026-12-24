// =====================================================================
//  Cambio 47: asignaciones temporales
//  Gus o quien esté en public.asignadores mueve a alguien unas horas a otro proyecto.
//  La persona pulsa "Entendido" y elige su hora de inicio (el fin sale del tiempo asignado);
//  su líder lo ve en Team (etiqueta en la persona) y en la campanita.
//  Solo visibilidad: no toca Rendimiento ni las horas de Bamboo. Permisos en supabase/31_asignaciones.sql.
// =====================================================================
import { h } from "preact";
import { useState } from "preact/hooks";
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
  const hor = a.bloques?.length ? " · " + horarioTxt(a.bloques) : "";
  return `${cuandoTxt(a)}: ${a.proyecto}, ${durTxt(durDe(a))}${hor}`;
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

export function mensajesAsig(ctx, a) {
  const p = personaDe(ctx, a.person_id);
  const nombre = firstName(p?.nickname || p?.full_name || "");
  const extra = [a.detalle && `Task: ${a.detalle}`, a.nota && `Note: ${a.nota}`].filter(Boolean);
  const out = [{ key: "p", to: p?.full_name ?? "—", text: [
    `Hi ${nombre}! You're temporarily assigned to *${a.proyecto}* ${cuandoEn(a)}, ${durEn(a)}.`, ...extra,
    a.estado === "confirmada" ? `Thanks for confirming: ${horarioTxt(a.bloques)}.` : `Please open Team Coach, click *Got it* and choose ${a.todo_el_dia ? "your working hours" : "your start time"}: ${appUrl()}`,
  ].join("\n") }];
  const yo = ctx.me?.person_id;
  // Al líder (o los co-líderes) de la persona; si el que asigna es su líder, no hace falta
  const listaLid = lideresDe(ctx, a.person_id).filter((id) => id !== yo).map((id) => personaDe(ctx, id)?.full_name).filter(Boolean);
  if (listaLid.length) out.push({ key: "l", to: listaLid.join(", "), text: [
    `Hi ${listaLid.map(firstName).join(" and ")}, heads-up: ${nombre} is temporarily helping *${a.proyecto}* ${cuandoEn(a)}, ${durEn(a)}.`,
    ...(a.detalle ? [`Task: ${a.detalle}`] : []),
    a.estado === "confirmada" ? `Confirmed time: ${horarioTxt(a.bloques)}.` : `${nombre} will confirm the time slot in Team Coach.`,
  ].join("\n") });
  return out;
}

function SlackAsig({ a }) {
  const ctx = useApp();
  const copiar = (txt) => { navigator.clipboard?.writeText(txt); toast(t("Copiado")); };
  return html`<div class="slack-msgs">${mensajesAsig(ctx, a).map((x) => html`<div class="slack-msg" key=${x.key}>
    <header><strong>${x.to}</strong><button class="small" type="button" onClick=${() => copiar(x.text)}>${t("Copiar")}</button></header>
    <pre>${x.text}</pre></div>`)}</div>`;
}

// ---------------------------------------------------------------------
// Asignar (admin y asignadores)
// ---------------------------------------------------------------------
const OTRO = "__otro";

function PersonaAsignable({ value, onChange }) {
  const ctx = useApp();
  const ps = asigDe(ctx).personas;
  const grupos = [...new Set(ps.map((p) => p.group_name ?? ""))];
  return html`<select value=${value ?? ""} onChange=${(e) => onChange(e.target.value || null)}>
    <option value="">—</option>
    ${grupos.map((g) => html`<optgroup label=${g || t("Sin grupo")}>${ps.filter((p) => (p.group_name ?? "") === g).map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</optgroup>`)}
  </select>`;
}

export function AsignarModal({ personId, onClose }) {
  const ctx = useApp();
  const { api, reload } = ctx;
  const s = asigDe(ctx);
  const [pid, setPid] = useState(personId ?? null);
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
  const [busy, setBusy] = useState(false);
  const [hecha, setHecha] = useState(null);     // asignación guardada → mensajes de Slack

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

  if (hecha) return html`<${Modal} title=${t("Asignación guardada")} onClose=${onClose} wide>
    <p>${t("{n} la verá en su campanita y en su inicio. Queda pendiente hasta que confirme.", { n: firstName(nombreP(ctx, hecha.person_id)) })}</p>
    <h3>${t("Mensajes para Slack")}</h3>
    <${SlackAsig} a=${hecha} />
    <div class="row end mt"><button class="primary" onClick=${onClose}>${t("Listo")}</button></div>
  <//>`;

  const save = async (e) => {
    e.preventDefault();
    if (!pid) return toast(t("Elige a la persona."), "bad");
    if (!nombreProy) return toast(t("Elige el proyecto."), "bad");
    if (rango && hasta < desde) return toast(t("La fecha final no puede ser anterior a la inicial."), "bad");
    if (pideDetalle && !detalle.trim()) return toast(t("Para {p} hay que escribir el caso o la tarea.", { p: nombreProy }), "bad");
    if (pideCaso && !/[0-9]{3,}/.test(detalle)) return toast(t("Para {p} el detalle debe incluir el número de caso.", { p: nombreProy }), "bad");
    setBusy(true);
    try {
      const nombre = existente?.nombre ?? nombreProy;
      if (!existente) await api.insert("asignacion_proyectos", [{ nombre, pide_detalle: pideDetalle }]);
      else if (pide !== null && pide !== existente.pide_detalle) await api.updateWhere("asignacion_proyectos", { nombre }, { pide_detalle: pide });
      const [a] = await api.insert("asignaciones", [{ person_id: pid, desde, hasta: rango ? hasta : desde, proyecto: nombre,
        detalle: detalle.trim() || null, minutos: dur === "dia" ? null : dur, todo_el_dia: dur === "dia", nota: nota.trim() || null }]);
      await reload();
      setHecha(a);
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };

  return html`<${Modal} title=${t("Asignar temporalmente")} onClose=${onClose}>
    <form class="stack" onSubmit=${save}>
      ${!personId && html`<label>${t("Persona")}<${PersonaAsignable} value=${pid} onChange=${setPid} /></label>`}
      ${personId && html`<p class="small muted">${nombreP(ctx, personId)}</p>`}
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
      </div>
      ${proy === OTRO && html`<label>${t("Nombre del proyecto nuevo")}<input value=${nuevo} maxLength="60" onInput=${(e) => setNuevo(e.target.value)} placeholder=${t("Queda en la lista para la próxima vez")} /></label>`}
      ${nombreProy && html`<label>${t("Detalle")}${pideDetalle ? " *" : ""}
        <input value=${detalle} list="asig-det" onInput=${(e) => setDetalle(e.target.value)} placeholder=${pideCaso ? t("Número de caso y qué hay que hacer") : t("El caso o la tarea")} />
        <datalist id="asig-det">${detallesRec.map((d) => html`<option value=${d} />`)}</datalist></label>
        ${pideCaso && html`<p class="small muted">${t("Para {p} incluye el número de caso.", { p: nombreProy })}</p>`}
        ${!pideCaso && html`<label class="check"><input type="checkbox" checked=${pideDetalle} onChange=${(e) => setPide(e.target.checked)} /> ${t("Este proyecto siempre pide detalle")}</label>`}
        ${detallesRec.length > 0 && html`<p class="small muted">${t("Recientes en {p}:", { p: nombreProy })} ${detallesRec.slice(0, 3).map((d, i) => html`${i ? " · " : ""}<button type="button" class="link small" onClick=${() => setDetalle(d)}>${d}</button>`)}</p>`}`}
      <label>${t("Nota (opcional)")}<input value=${nota} onInput=${(e) => setNota(e.target.value)} /></label>
      <p class="small muted">${t("La persona confirma y elige su hora de inicio. Su líder lo ve en Team y en la campanita. No cambia Rendimiento ni las horas de Bamboo.")}</p>
      <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy}>${t("Asignar")}</button></div>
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
  const [inicio, setInicio] = useState(previo?.[0]?.de ?? (dia ? "09:00" : "15:00"));
  const [fin, setFin] = useState(dia ? (previo?.[0]?.a ?? "18:00") : null);
  const [repartir, setRepartir] = useState(!!previo && previo.length > 1);
  const [bloques, setBloques] = useState(previo ?? [{ de: "15:00", a: aHora(Math.min(aMin("15:00") + (min || 60), 1440)) }]);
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
    ${slack && html`<${Modal} title=${t("Mensajes para Slack")} wide onClose=${() => setSlack(false)}><${SlackAsig} a=${a} /><//>`}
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
