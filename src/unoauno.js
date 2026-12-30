// =====================================================================
//  Cambio 54: próximo 1:1 (fecha, hora de Bolivia y repetición), en el perfil de la persona.
//  Sirve para el aviso de 15 minutos antes y el resumen de la mañana. Cada líder ve y edita solo los suyos.
//  El día del 1:1, al abrir la app, la preparación se genera sola con los permisos del líder.
// =====================================================================
import { h } from "preact";
import { useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, srv, Modal, fmtDate, firstName, today, getLang } from "./app.js";

const html = htm.bind(h);
const REPITE = { semanal: "Cada semana", quincenal: "Cada 2 semanas", mensual: "Cada mes" };
const ahoraBolivia = () => new Date(Date.now() - 4 * 3600000).toISOString();
export const unoDe = (ctx, pid) => (ctx.data.uno_a_uno ?? []).find((x) => x.person_id === pid);

function UnoAUnoModal({ person, actual, onClose }) {
  const { api, reload, session } = useApp();
  const [f, setF] = useState({ fecha: actual?.fecha ?? today(), hora: actual?.hora ?? "10:00", repite: actual?.repite ?? "" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const hacer = async (fn, msg) => { setBusy(true); try { await fn(); toast(msg); await reload(); onClose(); } catch (x) { toast(srv(x.message), "bad"); setBusy(false); } };
  const guardar = (e) => {
    e.preventDefault();
    if (`${f.fecha}T${f.hora}` <= ahoraBolivia().slice(0, 16)) return toast(t("Elige una fecha y hora que no hayan pasado."), "bad");
    const fila = { fecha: f.fecha, hora: f.hora, repite: f.repite || null };
    hacer(() => (actual ? api.update("uno_a_uno", actual.id, fila) : api.insert("uno_a_uno", [{ ...fila, person_id: person.id, created_by: session.user.id }])), t("1:1 guardado"));
  };
  return html`<${Modal} title=${t("Próximo 1:1 con {n}", { n: firstName(person.full_name) })} onClose=${onClose}>
    <form class="stack" onSubmit=${guardar}>
      <div class="row"><label class="grow">${t("Fecha")}<input type="date" required min=${today()} value=${f.fecha} onInput=${set("fecha")} /></label>
        <label>${t("Hora (Bolivia)")}<input type="time" required value=${f.hora} onInput=${set("hora")} /></label></div>
      <label>${t("Se repite")}<select value=${f.repite} onChange=${set("repite")}><option value="">${t("No se repite")}</option>${Object.entries(REPITE).map(([k, l]) => html`<option value=${k}>${t(l)}</option>`)}</select></label>
      <p class="small muted">${t("Te avisamos 15 minutos antes, con la preparación a un toque. Solo lo ves tú.")}</p>
      <div class="row end">${actual && html`<button type="button" class="link late-t" disabled=${busy} onClick=${() => hacer(() => api.remove("uno_a_uno", actual.id), t("1:1 quitado"))}>${t("Quitar")}</button>`}
        <button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy}>${t("Guardar")}</button></div>
    </form>
  <//>`;
}

export function UnoAUnoBtn({ person }) {
  const ctx = useApp();
  const [open, setOpen] = useState(false);
  if (!ctx.data.uno_a_uno || ctx.isMember || person.id === ctx.me?.person_id || (!ctx.isAdmin && ctx.idx.isLead(person.id))) return null;
  const a = unoDe(ctx, person.id);
  return html`<button onClick=${() => setOpen(true)}>${a ? t("1:1: {d}, {h}", { d: fmtDate(a.fecha), h: a.hora }) : t("Agendar 1:1")}</button>
    ${open && html`<${UnoAUnoModal} person=${person} actual=${a} onClose=${() => setOpen(false)} />`}`;
}

// ---------------------------------------------------------------------
// Preparación del día
// ---------------------------------------------------------------------
const enCurso = new Map();   // persona → promesa: nunca se pide dos veces a la vez
export function generarPrep(api, personId) {
  if (!enCurso.has(personId)) enCurso.set(personId, api.fn("prep", { person_id: personId, lang: getLang() }).finally(() => enCurso.delete(personId)));
  return enCurso.get(personId);
}
const diaBolivia = (ts) => new Date(new Date(ts).getTime() - 4 * 3600000).toISOString().slice(0, 10);
/** ¿Hoy hay 1:1 con esta persona y todavía no hay una preparación de hoy? */
export const faltaPrepHoy = (ctx, pid, previas) => unoDe(ctx, pid)?.fecha === ahoraBolivia().slice(0, 10) && !previas.some((g) => g.kind === "prep" && diaBolivia(g.created_at) === ahoraBolivia().slice(0, 10));

const intentadas = new Set();
export async function prepararHoy(ctx) {
  if (ctx.isMember || !ctx.data.uno_a_uno) return;
  const hoy = ahoraBolivia();
  for (const x of ctx.data.uno_a_uno.filter((u) => u.fecha === hoy.slice(0, 10) && u.hora > hoy.slice(11, 16))) {
    const k = x.person_id + x.fecha;
    if (intentadas.has(k) || !ctx.idx.person(x.person_id)) continue;
    intentadas.add(k);
    try { if (faltaPrepHoy(ctx, x.person_id, await ctx.api.aiHistory(x.person_id))) await generarPrep(ctx.api, x.person_id); } catch (_) { /* se genera al abrirla */ }
  }
}
