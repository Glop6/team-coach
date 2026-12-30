// =====================================================================
//  Cambio 59: Tips & Tricks. Cualquiera comparte; el líder de su grupo (o el admin) aprueba; todos leen los aprobados.
//  Qué ve y qué puede cada quien lo decide la base (supabase/42_tips_pedidos.sql).
// =====================================================================
import { h } from "preact";
import { useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, Tx, srv, toast, fmtDate, Modal, Empty, Busy } from "./app.js";
import { norm } from "./pedidos_archivo.js";

const html = htm.bind(h);
const soyAutor = (ctx, x) => x.user_id === ctx.session.user.id;
// La base solo entrega los pendientes propios y los que esta cuenta puede aprobar
const porRevisar = (ctx) => (ctx.tips?.lista ?? []).filter((x) => x.estado === "pendiente" && !soyAutor(ctx, x));
/** Número del menú: tips por aprobar y los míos que me devolvieron. */
export const tipsPendientes = (ctx) => porRevisar(ctx).length + (ctx.tips?.lista ?? []).filter((x) => x.estado === "devuelto" && soyAutor(ctx, x)).length;

export function TipsView() {
  const ctx = useApp();
  const { tips, api, reloadTips } = ctx;
  const [modal, setModal] = useState(null);   // { nuevo } | { editar } | { devolver }
  const [q, setQ] = useState(""), [tag, setTag] = useState(""), [sinLeer, setSinLeer] = useState(false);
  if (!tips) return html`<section class="page narrow"><${Busy} /></section>`;
  if (!tips.available) return html`<section class="page narrow"><h1>Tips & Tricks</h1><p class="warn mt">${t("Falta correr 42_tips_pedidos.sql en Supabase.")}</p></section>`;

  const hacer = async (f, ok) => { try { await f(); if (ok) toast(ok); await reloadTips(); return true; } catch (x) { toast(srv(x.message), "bad"); return false; } };
  const mias = new Map(tips.lecturas.filter((l) => l.user_id === ctx.session.user.id).map((l) => [l.tip_id, l]));
  const aprobados = tips.lista.filter((x) => x.estado === "aprobado").sort((a, b) => b.aprobado_at.localeCompare(a.aprobado_at));
  const mios = tips.lista.filter((x) => x.estado !== "aprobado" && soyAutor(ctx, x)), revisar = porRevisar(ctx);
  const cuenta = new Map();
  for (const x of aprobados) for (const e of x.etiquetas) cuenta.set(e, (cuenta.get(e) ?? 0) + 1);
  const etiquetas = [...cuenta].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([e]) => e);
  const palabras = norm(q).split(" ").filter(Boolean);
  const nuevo = (x) => !soyAutor(ctx, x) && !mias.has(x.id);
  const ver = aprobados.filter((x) => (!tag || x.etiquetas.includes(tag)) && (!sinLeer || nuevo(x))
    && palabras.every((w) => norm([x.titulo, x.como, x.codigo, x.autor, ...x.etiquetas].join(" ")).includes(w)));

  const acciones = {
    marcar: (x, m) => { const l = mias.get(x.id), actual = l ? (l.usado ? "usado" : "leido") : null; return hacer(() => api.rpc("tip_marcar", { p_id: x.id, p_marca: actual === m ? null : m })); },
    aprobar: (x) => hacer(() => api.rpc("tip_revisar", { p_id: x.id, p_aprobar: true }), t("Tip aprobado. Sale en el próximo resumen de la mañana.")),
    borrar: (x) => confirm(t("¿Borrar este tip?")) && hacer(() => api.rpc("tip_borrar", { p_id: x.id }), t("Tip borrado")),
    devolver: (x) => setModal({ devolver: x }), editar: (x) => setModal({ editar: x }),
  };
  const tarjeta = (x) => html`<${Tarjeta} key=${x.id} x=${x} mia=${soyAutor(ctx, x)} lectura=${mias.get(x.id)} nuevo=${nuevo(x)} acciones=${acciones} onTag=${setTag} />`;
  return html`<section class="page narrow tp">
    <header class="page-head"><div><h1>Tips & Tricks</h1><p class="muted">${t("Trucos cortos que le ahorran tiempo al equipo.")}</p></div>
      <button class="primary" onClick=${() => setModal({ nuevo: true })}>${t("Compartir un tip")}</button></header>
    ${revisar.length > 0 && html`<section class="tp-revisar"><h2>${t("Por aprobar ({n})", { n: revisar.length })}</h2>${revisar.map(tarjeta)}</section>`}
    ${mios.length > 0 && html`<section class="tp-mios"><h2>${t("Tus tips en revisión")}</h2>${mios.map(tarjeta)}</section>`}
    <div class="row filters tp-filtros">
      <input type="search" value=${q} placeholder=${t("Buscar un tip")} aria-label=${t("Buscar un tip")} onInput=${(e) => setQ(e.target.value)} />
      <label class="check"><input type="checkbox" checked=${sinLeer} onChange=${(e) => setSinLeer(e.target.checked)} /> ${t("Solo los que no leí")}</label></div>
    ${etiquetas.length > 0 && html`<div class="tp-tags" role="group" aria-label=${t("Etiquetas")}>${etiquetas.slice(0, 20).map((e) => html`<button key=${e} class=${"chip-btn" + (tag === e ? " on" : "")} aria-pressed=${tag === e} onClick=${() => setTag(tag === e ? "" : e)}>#${e}</button>`)}
      ${tag && !etiquetas.slice(0, 20).includes(tag) && html`<button class="chip-btn on" aria-pressed="true" onClick=${() => setTag("")}>#${tag}</button>`}</div>`}
    ${ver.length ? ver.map(tarjeta) : html`<${Empty}>${aprobados.length ? t("Ningún tip coincide con la búsqueda.") : t("Todavía no hay tips. Comparte el primero.")}<//>`}
    ${(modal?.nuevo || modal?.editar) && html`<${TipForm} x=${modal.editar} onClose=${() => setModal(null)} />`}
    ${modal?.devolver && html`<${Devolver} x=${modal.devolver} hacer=${hacer} onClose=${() => setModal(null)} />`}
  </section>`;
}

function Tarjeta({ x, mia, lectura, nuevo, acciones, onTag }) {
  const { isAdmin, isMember, tips, idx, cov } = useApp();
  const aprobado = x.estado === "aprobado", enlace = /^https:\/\//.test(x.enlace ?? "") ? x.enlace : null;
  const nombre = (id) => idx.person(id)?.full_name ?? cov?.gente?.find((p) => p.id === id)?.full_name ?? "—";
  const faltan = aprobado && !isMember ? tips.sinLeer.filter((f) => f.tip_id === x.id).map((f) => nombre(f.person_id)) : [];
  const copiar = async () => { try { await navigator.clipboard.writeText(x.codigo); toast(t("Código copiado")); } catch (_) { toast(t("Este navegador no deja copiar."), "bad"); } };
  return html`<article class=${"tp-tip " + x.estado}>
    <header class="row between"><h3><${Tx} s=${x.titulo} /></h3>${aprobado ? nuevo && html`<span class="pill hb-reg">${t("Nuevo")}</span>` : html`<span class=${"pill " + (x.estado === "devuelto" ? "hb-bad" : "hb-warn")}>${x.estado === "devuelto" ? t("Devuelto") : t("Por aprobar")}</span>`}</header>
    <p class="tp-como"><${Tx} s=${x.como} /></p>
    ${enlace && html`<p><a href=${enlace} target="_blank" rel="noopener noreferrer">${enlace.replace(/^https:\/\//, "").slice(0, 70)}</a></p>`}
    ${x.codigo && html`<div class="tp-codigo"><pre><code>${x.codigo}</code></pre><button class="small" onClick=${copiar}>${t("Copiar")}</button></div>`}
    ${x.estado === "devuelto" && x.nota_revision && html`<p class="warn">${x.revisado_por ?? "—"}: <${Tx} s=${x.nota_revision} /></p>`}
    <p class="small muted">${x.autor} · ${fmtDate((x.aprobado_at ?? x.created_at).slice(0, 10))} ${x.etiquetas.map((e) => html` <button key=${e} class="link small" onClick=${() => onTag(e)}>#${e}</button>`)}</p>
    <div class="row tp-acc">
      ${aprobado && !mia && html`<button class=${"mini" + (lectura ? " on" : "")} aria-pressed=${!!lectura} onClick=${() => acciones.marcar(x, "leido")}>${t("Lo leí")}</button>
        <button class=${"mini" + (lectura?.usado ? " on" : "")} aria-pressed=${!!lectura?.usado} onClick=${() => acciones.marcar(x, "usado")}>${t("Lo usé")}</button>`}
      ${x.estado === "pendiente" && !mia && html`<button class="primary small" onClick=${() => acciones.aprobar(x)}>${t("Aprobar")}</button><button class="small" onClick=${() => acciones.devolver(x)}>${t("Devolver")}</button>`}
      ${mia && html`<button class="link small" onClick=${() => acciones.editar(x)}>${t("Editar")}</button>`}
      ${(mia || isAdmin) && html`<button class="link small" onClick=${() => acciones.borrar(x)}>${t("Borrar")}</button>`}
    </div>
    ${faltan.length > 0 && html`<details class="small tp-faltan"><summary>${faltan.length === 1 ? t("1 persona no lo leyó en 2 días") : t("{n} personas no lo leyeron en 2 días", { n: faltan.length })}</summary><p>${faltan.join(", ")}</p></details>`}
  </article>`;
}

function TipForm({ x, onClose }) {
  const { api, isAdmin, reloadTips } = useApp();
  const [f, setF] = useState({ titulo: x?.titulo ?? "", como: x?.como ?? "", enlace: x?.enlace ?? "", codigo: x?.codigo ?? "", etiquetas: (x?.etiquetas ?? []).join(", ") });
  const [busy, setBusy] = useState(false);
  const poner = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      await api.rpc("tip_guardar", { p_id: x?.id ?? null, p_titulo: f.titulo, p_como: f.como, p_enlace: f.enlace, p_codigo: f.codigo, p_etiquetas: f.etiquetas.split(",").map((s) => s.trim()).filter(Boolean) });
      toast(isAdmin ? t("Tip publicado") : t("Gracias. Tu líder lo revisa antes de publicarlo.")); await reloadTips(); onClose();
    } catch (err) { toast(srv(err.message), "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${x ? t("Editar tip") : t("Compartir un tip")} onClose=${onClose}><form class="stack" onSubmit=${guardar}>
    <label>${t("Título")}<input required maxlength="120" value=${f.titulo} onInput=${poner("titulo")} /></label>
    <label>${t("Cómo se hace (1 o 2 líneas)")}<textarea required rows="3" maxlength="500" value=${f.como} onInput=${poner("como")}></textarea></label>
    <label>${t("Enlace (opcional)")}<input type="url" maxlength="500" placeholder="https://" value=${f.enlace} onInput=${poner("enlace")} /></label>
    <label>${t("Código (opcional)")}<textarea class="tp-mono" rows="4" maxlength="5000" spellcheck="false" value=${f.codigo} onInput=${poner("codigo")}></textarea></label>
    <label>${t("Etiquetas, separadas por comas (hasta 5)")}<input value=${f.etiquetas} placeholder="lp, excel" onInput=${poner("etiquetas")} /></label>
    <p class="small muted">${t("No incluyas contraseñas ni datos del cliente.")}${x?.estado === "aprobado" && !isAdmin ? " " + t("Al guardar, vuelve a revisión.") : ""}</p>
    <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy}>${busy ? t("Guardando…") : isAdmin ? t("Publicar") : t("Enviar a revisión")}</button></div></form><//>`;
}

function Devolver({ x, hacer, onClose }) {
  const { api } = useApp();
  const [nota, setNota] = useState("");
  const enviar = async (e) => { e.preventDefault(); if (await hacer(() => api.rpc("tip_revisar", { p_id: x.id, p_aprobar: false, p_nota: nota }), t("Tip devuelto"))) onClose(); };
  return html`<${Modal} title=${t("Devolver tip")} onClose=${onClose}><form class="stack" onSubmit=${enviar}>
    <label>${t("¿Qué le falta?")}<textarea required rows="3" maxlength="300" value=${nota} onInput=${(e) => setNota(e.target.value)}></textarea></label>
    <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${!nota.trim()}>${t("Devolver")}</button></div></form><//>`;
}
