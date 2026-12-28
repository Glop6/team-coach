// =====================================================================
//  Personas desde Bamboo (Cambio 52, solo admin)
//  bamboo-sync deja en bamboo_novedades a quien es nuevo en Bamboo y a quien salió. Acá el admin acepta
//  (grupo, rol y líder), vincula, ignora o confirma. No crea cuentas: eso sigue en Accesos.
//  Sin el SQL 35, data.novedades llega vacío y nada de esto aparece.
// =====================================================================
import { h } from "preact";
import { useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, Modal, PersonSelect, PersonLink } from "./app.js";

const html = htm.bind(h);
const MUESTRA = 5;
const titulo = (s) => String(s ?? "").replace(/(^|\s)\S/g, (c) => c.toUpperCase());

/** Lo que falta resolver. Si ya la vincularon desde otra pantalla, no se muestra aunque Bamboo no se haya actualizado. */
function novedadesDe(ctx) {
  const todas = ctx.isAdmin ? ctx.data.novedades ?? [] : [];
  const vinculadas = new Set(ctx.data.people.map((p) => p.bamboo_id).filter(Boolean));
  const entra = (n) => (n.tipo === "nueva" && !vinculadas.has(n.bamboo_id)) || (n.tipo === "volvio" && ctx.idx.person(n.person_id)?.status === "inactivo");
  const porNombre = (a, b) => a.full_name.localeCompare(b.full_name);
  return {
    nuevas: todas.filter((n) => n.estado === "pendiente" && entra(n)).sort(porNombre),
    ignoradas: todas.filter((n) => n.estado === "ignorada" && entra(n)).sort(porNombre),
    salidas: todas.filter((n) => n.estado === "pendiente" && (n.tipo === "baja" || n.tipo === "fuera")).sort(porNombre),
  };
}

const lideresDe = (ctx, gid) => ctx.data.group_leads.filter((l) => l.group_id === gid).sort((a, b) => b.is_primary - a.is_primary).map((l) => l.person_id);

/** Grupo y líder según su supervisor en Bamboo: el grupo que lidera o, si no lidera, el suyo. Si no está en Team Coach, se sube un nivel. */
function sugerir(ctx, emp) {
  const emps = new Map((ctx.bamboo?.employees ?? []).map((e) => [e.bamboo_id, e]));
  const fichas = new Map(ctx.data.people.filter((p) => p.bamboo_id).map((p) => [p.bamboo_id, p]));
  const vistos = new Set();
  for (let sup = emp?.supervisor_id; sup && !vistos.has(sup); sup = emps.get(sup)?.supervisor_id) {
    vistos.add(sup);
    const p = fichas.get(sup);
    if (!p) continue;
    const g = ctx.idx.groupsLedBy(p.id)[0]?.id ?? p.group_id;
    if (g) return { gid: g, lid: lideresDe(ctx, g).includes(p.id) ? p.id : lideresDe(ctx, g)[0] ?? "" };
  }
  return { gid: "", lid: "" };
}

function useAccion() {
  const { api, reload } = useApp();
  const [busy, setBusy] = useState(false);
  const hacer = async (fn, ok) => {
    setBusy(true);
    try { await fn(api); if (ok) toast(ok); await reload(); return true; }
    catch (x) { toast(x.message, "bad"); return false; }
    finally { setBusy(false); }
  };
  return [busy, hacer];
}

function FilaNueva({ n }) {
  const ctx = useApp();
  const { data, idx, bamboo } = ctx;
  const emp = (bamboo?.employees ?? []).find((e) => e.bamboo_id === n.bamboo_id);
  const ficha = n.tipo === "volvio" ? idx.person(n.person_id) : null;
  // Mientras no se toca nada, la sugerencia se recalcula (Bamboo puede terminar de cargar después)
  const [elegido, setElegido] = useState(null);
  const [rol, setRol] = useState("miembro");
  const [cargo, setCargo] = useState(null);
  const [vincular, setVincular] = useState(false);
  const [busy, hacer] = useAccion();
  const base = ficha?.group_id ? { gid: ficha.group_id, lid: lideresDe(ctx, ficha.group_id)[0] ?? "" } : sugerir(ctx, emp);
  const { gid, lid } = elegido ?? base;
  const cargoV = cargo ?? ficha?.title ?? emp?.job_title ?? "";
  const grupos = [...data.groups].sort((a, b) => a.sort - b.sort);
  const lideres = [...new Set(data.group_leads.map((l) => l.person_id))].map((id) => idx.person(id)).filter(Boolean).sort((a, b) => a.full_name.localeCompare(b.full_name));
  // Líder y grupo van juntos: elegir uno acomoda el otro
  const ponGrupo = (g) => { const ls = lideresDe(ctx, g); setElegido({ gid: g, lid: ls.includes(lid) ? lid : ls[0] ?? "" }); };
  const ponLider = (l) => setElegido(l ? { gid: lideresDe(ctx, gid).includes(l) ? gid : idx.groupsLedBy(l)[0]?.id ?? "", lid: l }
    : { gid: gid && !lideresDe(ctx, gid).length ? gid : grupos.find((g) => !lideresDe(ctx, g.id).length)?.id ?? "", lid: "" });
  const conSinLider = !lid || grupos.some((g) => !lideresDe(ctx, g.id).length);
  const aceptar = () => {
    if (!gid) return toast(t("Elige el grupo."), "bad");
    hacer((api) => api.rpc("aceptar_bamboo", { p_bamboo: n.bamboo_id, p_group: gid, p_lider: rol === "lider", p_cargo: cargoV.trim() || null, p_person: null }), t("{n} ya está en Team Coach", { n: n.full_name }));
  };
  const sup = (bamboo?.employees ?? []).find((e) => e.bamboo_id === emp?.supervisor_id);
  return html`<li class="asig-row nov-row">
    <div class="grow"><strong>${n.full_name}</strong>${ficha && html` <span class="pill hb-warn">${t("Volvió")}</span>`}
      <div class="small muted">${[emp?.email, titulo(emp?.country), sup ? t("Supervisor: {n}", { n: sup.full_name }) : t("sin supervisor en tu equipo")].filter(Boolean).join(" · ")}</div></div>
    <div class="row nov-campos">
      <label>${t("Grupo")}<select class="mini" value=${gid} onChange=${(e) => ponGrupo(e.target.value)}>
        <option value="">${t("Elige un grupo")}</option>${grupos.map((g) => html`<option value=${g.id}>${g.name}</option>`)}</select></label>
      <label>${t("Rol")}<select class="mini" value=${rol} onChange=${(e) => setRol(e.target.value)}>
        <option value="miembro">${t("Miembro")}</option><option value="lider">${t("Lead")}</option></select></label>
      ${rol === "lider" ? html`<span class="small muted nov-lider">${t("Será líder del grupo")}</span>`
        : html`<label>${t("Líder")}<select class="mini" value=${lid} onChange=${(e) => ponLider(e.target.value)}>
          ${conSinLider && html`<option value="">${gid ? t("Sin líder (directo a Gus)") : "—"}</option>`}
          ${lideres.map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select></label>`}
      <label>${t("Cargo")}<input class="mini" value=${cargoV} onInput=${(e) => setCargo(e.target.value)} /></label>
    </div>
    <div class="row nov-acc">
      <button class="primary small" disabled=${busy || !gid} onClick=${aceptar}>${ficha ? t("Reactivar") : t("Aceptar")}</button>
      ${!ficha && html`<button class="link small" disabled=${busy} onClick=${() => setVincular(true)}>${t("Vincular a alguien que ya existe")}</button>`}
      <button class="link small" disabled=${busy} onClick=${() => hacer((api) => api.rpc("resolver_novedad", { p_bamboo: n.bamboo_id, p_accion: "ignorar" }))}>${t("Ignorar")}</button>
    </div>
    ${vincular && html`<${VincularModal} n=${n} onClose=${() => setVincular(false)} />`}
  </li>`;
}

function VincularModal({ n, onClose }) {
  const { data } = useApp();
  const llano = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const [pid, setPid] = useState(() => data.people.find((p) => !p.bamboo_id && llano(p.full_name) === llano(n.full_name))?.id ?? null);
  const [busy, hacer] = useAccion();
  const guardar = async (e) => {
    e.preventDefault();
    if (!pid) return toast(t("Elige a una persona."), "bad");
    if (await hacer((api) => api.rpc("aceptar_bamboo", { p_bamboo: n.bamboo_id, p_person: pid }), t("{n} quedó vinculada con Bamboo", { n: n.full_name }))) onClose();
  };
  return html`<${Modal} title=${n.full_name} onClose=${onClose}>
    <form class="stack" onSubmit=${guardar}>
      <label>${t("Persona en Team Coach")}<${PersonSelect} value=${pid} onChange=${setPid} only=${(p) => !p.bamboo_id} allowEmpty=${t("Elige una persona")} includeInactive /></label>
      <p class="small muted">${t("Se vincula a su ficha y queda activa. Conserva su grupo y su historial.")}</p>
      <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy || !pid}>${t("Vincular")}</button></div>
    </form>
  <//>`;
}

const porQue = (n) => (n.tipo === "baja" ? t("Bamboo confirmó su salida. Quedó inactiva; su historial se conserva.") : {
  supervisor: t("Sigue en Bamboo, pero ya no está en tu equipo. No se inactivó."),
  excluida: t("Está en Excluidos (Reglas). No se inactivó."),
  muchas: t("Salieron muchas personas a la vez, así que no se inactivó a nadie. Confírmalo tú."),
}[n.motivo] ?? t("Ya no aparece y Bamboo no dejó confirmar si salió. No se inactivó."));
const conAcceso = (ctx, n) => !!n.person_id && ctx.data.profiles.some((p) => p.person_id === n.person_id && !p.disabled && p.role !== "admin");

function FilaSalida({ n }) {
  const ctx = useApp();
  const [busy, hacer] = useAccion();
  const resolver = (accion, ok) => hacer((api) => api.rpc("resolver_novedad", { p_bamboo: n.bamboo_id, p_accion: accion }), ok);
  const lidera = n.person_id ? ctx.idx.groupsLedBy(n.person_id).map((g) => g.name).join(", ") : "";
  return html`<li class="asig-row">
    <div class="grow">${ctx.idx.person(n.person_id) ? html`<${PersonLink} id=${n.person_id} />` : html`<strong>${n.full_name}</strong>`}
      <div class="small muted">${porQue(n)}${lidera ? " " + t("Era líder de {g}.", { g: lidera }) : ""}</div>
      ${n.tipo === "baja" && conAcceso(ctx, n) && html`<a class="small late-t" href="#/accesos">${t("Todavía puede entrar a Team Coach: desactiva su acceso en Accesos.")}</a>`}</div>
    <div class="row nov-acc">${n.tipo === "baja" ? html`<button class="small" disabled=${busy} onClick=${() => resolver("visto")}>${t("Entendido")}</button>`
      : html`<button class="small" disabled=${busy} onClick=${() => resolver("inactivar", t("{n} quedó inactiva", { n: n.full_name }))}>${t("Marcar inactiva")}</button>
        <button class="link small" disabled=${busy} onClick=${() => resolver("ignorar")}>${t("Dejar activa")}</button>`}</div>
  </li>`;
}

/** En Equipo: lo que llegó de Bamboo y espera una decisión del admin. */
export function NovedadesPanel() {
  const ctx = useApp();
  const { nuevas, ignoradas, salidas } = novedadesDe(ctx);
  const [todas, setTodas] = useState(false);
  const [busy, hacer] = useAccion();
  if (!nuevas.length && !salidas.length && !ignoradas.length) return null;
  const ver = todas ? nuevas : nuevas.slice(0, MUESTRA);
  return html`<section class="block asig-panel nov-panel">
    ${salidas.length > 0 && html`<h2>${t("Salidas de Bamboo")} <span class="pill">${salidas.length}</span></h2>
      <ul class="asig-list nov-salidas">${salidas.map((n) => html`<${FilaSalida} n=${n} key=${n.bamboo_id} />`)}</ul>`}
    ${nuevas.length > 0 && html`<h2>${t("Nuevas de Bamboo")} <span class="pill">${nuevas.length}</span></h2>
      <p class="small muted">${t("Están en Bamboo y no en Team Coach. Acéptalas en un grupo, vincúlalas a alguien que ya existe o ignóralas.")}</p>
      <ul class="asig-list">${ver.map((n) => html`<${FilaNueva} n=${n} key=${n.bamboo_id} />`)}</ul>
      ${ver.length < nuevas.length && html`<button class="link small" onClick=${() => setTodas(true)}>${t("Ver las {n} personas", { n: nuevas.length })}</button>`}`}
    ${ignoradas.length > 0 && html`<details class="small"><summary>${t("Ignoradas ({n})", { n: ignoradas.length })}</summary>
      <ul class="plain">${ignoradas.map((n) => html`<li key=${n.bamboo_id}>${n.full_name} <button class="link small" disabled=${busy} onClick=${() => hacer((api) => api.rpc("resolver_novedad", { p_bamboo: n.bamboo_id, p_accion: "recuperar" }))}>${t("Recuperar")}</button></li>`)}</ul></details>`}
  </section>`;
}

/** Selector de la persona en Bamboo para "Agregar persona" y "Editar persona". onPick recibe el empleado, o null. */
export function FichaBamboo({ person, value, onPick }) {
  const { data, bamboo } = useApp();
  if (!bamboo?.available) return null;
  const usados = new Set(data.people.filter((p) => p.bamboo_id && p.id !== person.id).map((p) => p.bamboo_id));
  const libres = bamboo.employees.filter((e) => !usados.has(e.bamboo_id)).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const salio = value && !libres.some((e) => e.bamboo_id === value) ? (bamboo.salieron ?? []).find((e) => e.bamboo_id === value)?.full_name ?? value : null;
  return html`<label>${t("Persona en Bamboo")}<select value=${value ?? ""} onChange=${(e) => onPick(libres.find((x) => x.bamboo_id === e.target.value) ?? null)}>
      <option value="">${t("Sin vincular (sus horas no se sincronizan)")}</option>
      ${salio && html`<option value=${value}>${salio}</option>`}
      ${libres.map((e) => html`<option value=${e.bamboo_id}>${e.full_name}</option>`)}</select>
    ${value && value !== person.bamboo_id && html`<span class="small muted">${t("Quedará vinculada a su ID de Bamboo y verás sus horas.")}</span>`}</label>`;
}

export function campanaNovedades(ctx) {
  const { nuevas, salidas } = novedadesDe(ctx);
  const item = (n, meta) => ({ id: "nv" + n.bamboo_id + n.tipo, txt: n.full_name, meta, when: new Date(n.detected_at).getTime() });
  const reciente = (a, b) => b.when - a.when;
  const out = [];
  if (nuevas.length) out.push({ k: "nov", href: "#/equipo", titulo: t("Nuevas de Bamboo"), items: nuevas.map((n) => item(n, n.tipo === "volvio" ? t("Volvió") : null)).sort(reciente) });
  if (salidas.length) out.push({ k: "nov-sal", href: "#/equipo", titulo: t("Salidas de Bamboo"), items: salidas.map((n) => item(n, porQue(n))).sort(reciente) });
  return out;
}
