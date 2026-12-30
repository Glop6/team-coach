// =====================================================================
//  Cambio 59: Request Log (pedidos del cliente). Todos ven el resumen; registran el admin, los registradores y el lead
//  de LP de la semana. Quién puede qué lo decide la base (supabase/42_tips_pedidos.sql).
// =====================================================================
import { h } from "preact";
import { useState, useMemo, useRef } from "preact/hooks";
import htm from "htm";
import { useApp, t, Tx, srv, toast, getLang, fmtDate, fmtCuando, Modal, Empty, Busy } from "./app.js";
import { leerXlsx } from "./xlsx.js";
import { matrizDe, leerCsv } from "./areas_archivo.js";
import { leerPedidos, unirGrupo, unirPersona, marcarRepetidas } from "./pedidos_archivo.js";

const html = htm.bind(h);
const hoyBo = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/La_Paz" });
const mesTxt = (m, largo = true) => new Date(m + "-15T12:00:00").toLocaleDateString(getLang() === "en" ? "en-US" : "es-BO", largo ? { month: "long", year: "numeric" } : { month: "short" });

export function PedidosView() {
  const ctx = useApp();
  const { pedidos: d, isAdmin, isMember, api, reloadPedidos } = ctx;
  const mes = hoyBo().slice(0, 7);
  const [per, setPer] = useState(mes);   // "AAAA-MM" o "AAAA"
  const [modal, setModal] = useState(null);   // { form } | "importar" | "ajustes"
  if (!d) return html`<section class="page"><${Busy} /></section>`;
  if (!d.available) return html`<section class="page narrow"><h1>Request Log</h1><p class="warn mt">${t("Falta correr 42_tips_pedidos.sql en Supabase.")}</p></section>`;
  const resaltar = !isMember || !!d.puede;   // el 0 se resalta solo para líderes, admin y quienes registran
  const meses = [...new Set([mes, ...d.resumen.map((x) => x.mes)])].sort().reverse(), anios = [...new Set(meses.map((m) => m.slice(0, 4)))];
  const esAnio = per.length === 4, cols = esAnio ? [...new Set([...d.resumen.map((x) => x.mes), mes])].filter((m) => m.startsWith(per)).sort() : [];
  const del = d.resumen.filter((x) => x.mes.startsWith(per)), suma = (xs) => xs.reduce((n, x) => n + x.n, 0);
  const filas = d.personas.map((p) => { const suyos = del.filter((x) => x.person_id === p.person_id); return { ...p, suyos, total: suma(suyos) }; })
    .filter((p) => p.cuenta || p.total).sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre));
  const ceros = filas.filter((p) => !p.total).length;
  const lista = d.lista.filter((x) => x.fecha.startsWith(per)), nombre = new Map(d.personas.map((p) => [p.person_id, p.nombre]));
  const grupo = (id) => d.grupos.find((g) => g.id === id)?.nombre ?? "—";
  const editable = (x) => d.puede === "todo" || (d.puede === "semana" && x.created_by === ctx.session.user.id && !x.importacion_id);
  const borrar = async (x) => { if (!confirm(t("¿Borrar este pedido?"))) return; try { await api.rpc("pedido_borrar", { p_id: x.id }); toast(t("Pedido borrado")); await reloadPedidos(); } catch (e) { toast(srv(e.message), "bad"); } };
  return html`<section class="page rl">
    <header class="page-head"><div><h1>Request Log</h1><p class="muted">${t("Pedidos del cliente y quién los atendió.")}</p></div>
      <div class="row">${d.puede && html`<button class="primary" onClick=${() => setModal({ form: {} })}>${t("Registrar pedido")}</button>`}
        ${d.puede === "todo" && html`<button onClick=${() => setModal("importar")}>${t("Importar del Sheet")}</button>`}
        ${isAdmin && html`<button onClick=${() => setModal("ajustes")}>${t("Ajustes")}</button>`}</div></header>
    <div class="row filters"><select value=${per} aria-label=${t("Período")} onChange=${(e) => setPer(e.target.value)}>
      ${anios.map((a) => html`<optgroup label=${a} key=${a}><option value=${a}>${t("Todo {a}", { a })}</option>${meses.filter((m) => m.startsWith(a)).map((m) => html`<option value=${m} key=${m}>${mesTxt(m)}</option>`)}</optgroup>`)}</select>
      <span class="small muted">${t("Pedidos: {n}", { n: suma(del) })}${resaltar && ceros ? " · " + (ceros === 1 ? t("1 persona en 0") : t("{n} personas en 0", { n: ceros })) : ""}</span></div>
    ${filas.length ? html`<div class="tbl-scroll"><table class="tbl rl-tabla"><thead><tr><th>${t("Persona")}</th>${cols.map((m) => html`<th class="n" key=${m}>${mesTxt(m, false)}</th>`)}${d.grupos.map((g) => html`<th class="n" key=${g.id}>${g.nombre}</th>`)}<th class="n">${t("Total")}</th></tr></thead>
      <tbody>${filas.map((p) => html`<tr key=${p.person_id} class=${resaltar && !p.total ? "rl-cero" : ""}><td><b>${p.nombre}</b></td>
        ${cols.map((m) => html`<td class="n" key=${m}>${suma(p.suyos.filter((x) => x.mes === m))}</td>`)}
        ${d.grupos.map((g) => html`<td class="n" key=${g.id}>${suma(p.suyos.filter((x) => x.grupo === g.id))}</td>`)}<td class="n"><b>${p.total}</b></td></tr>`)}</tbody>
      <tfoot><tr><th>${t("Total")}</th>${cols.map((m) => html`<th class="n" key=${m}>${suma(del.filter((x) => x.mes === m))}</th>`)}${d.grupos.map((g) => html`<th class="n" key=${g.id}>${suma(del.filter((x) => x.grupo === g.id))}</th>`)}<th class="n">${suma(del)}</th></tr></tfoot></table></div>`
      : html`<${Empty}>${t("No hay pedidos en este período.")}<//>`}
    ${lista.length > 0 && html`<section class="block"><h2>${d.puede ? t("Pedidos") : isMember ? t("Los que atendiste") : t("Pedidos de tu grupo")} <span class="small muted">${lista.length}</span></h2>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th>${t("Fecha")}</th><th>${t("Grupo")}</th><th>${t("Pedido")}</th><th>${t("Lo tomó")}</th><th>${t("Lo registró")}</th>${d.puede && html`<th></th>`}</tr></thead>
        <tbody>${lista.map((x) => html`<tr key=${x.id}><td class="nowrap">${fmtDate(x.fecha)}</td><td>${grupo(x.grupo)}</td><td><${Tx} s=${x.pedido} /></td><td>${nombre.get(x.person_id) ?? "—"}</td><td class="muted">${x.registrado_por ?? "—"}</td>
          ${d.puede && html`<td class="nowrap">${editable(x) && html`<button class="link small" onClick=${() => setModal({ form: x })}>${t("Editar")}</button> <button class="link small" onClick=${() => borrar(x)}>${t("Borrar")}</button>`}</td>`}</tr>`)}</tbody></table></div></section>`}
    ${d.puede === "todo" && d.importaciones.length > 0 && html`<${Importaciones} />`}
    ${modal?.form && html`<${PedidoForm} x=${modal.form} onClose=${() => setModal(null)} />`}
    ${modal === "importar" && html`<${Importar} onClose=${() => setModal(null)} />`}
    ${modal === "ajustes" && html`<${Ajustes} onClose=${() => setModal(null)} />`}
  </section>`;
}

function PedidoForm({ x, onClose }) {
  const { api, pedidos: d, reloadPedidos } = useApp();
  const [f, setF] = useState({ fecha: x.fecha ?? hoyBo(), grupo: x.grupo ?? "", pedido: x.pedido ?? "", person_id: x.person_id ?? "" });
  const [busy, setBusy] = useState(false);
  const poner = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api.rpc("pedido_guardar", { p_id: x.id ?? null, p_fecha: f.fecha, p_grupo: Number(f.grupo), p_pedido: f.pedido, p_person: f.person_id }); toast(t("Guardado")); await reloadPedidos(); onClose(); }
    catch (err) { toast(srv(err.message), "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${x.id ? t("Editar pedido") : t("Registrar pedido")} onClose=${onClose}><form class="stack" onSubmit=${guardar}>
    <label>${t("Fecha")}<input type="date" required max=${hoyBo()} value=${f.fecha} onInput=${poner("fecha")} /></label>
    <label>${t("Grupo")}<select required value=${f.grupo} onChange=${poner("grupo")}><option value="">${t("Elegir…")}</option>${d.grupos.map((g) => html`<option value=${g.id}>${g.nombre}</option>`)}</select></label>
    <label>${t("Pedido corto")}<input required maxlength="300" value=${f.pedido} onInput=${poner("pedido")} /></label>
    <label>${t("Quién lo tomó")}<select required value=${f.person_id} onChange=${poner("person_id")}><option value="">${t("Elegir…")}</option>${d.gente.filter((p) => p.activa || p.id === x.person_id).map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select></label>
    <p class="small muted">${x.id ? t("Lo registró: {n}", { n: x.registrado_por ?? "—" }) : t("Queda registrado a tu nombre.")}</p>
    <div class="row end"><button type="button" onClick=${onClose}>${t("Cancelar")}</button><button class="primary" disabled=${busy}>${busy ? t("Guardando…") : t("Guardar")}</button></div></form><//>`;
}

/** Solo admin: nombres reales de los grupos (viven en la base, no en el código) y quién registra. */
function Ajustes({ onClose }) {
  const { api, data, idx, pedidos: d, reloadPedidos } = useApp();
  const [nombres, setNombres] = useState(Object.fromEntries(d.grupos.map((g) => [g.id, g.nombre])));
  const hacer = async (f) => { try { await f(); toast(t("Guardado")); await reloadPedidos(); } catch (x) { toast(srv(x.message), "bad"); } };
  const nombre = (u) => { const p = data.profiles.find((x) => x.id === u); return p ? idx.person(p.person_id)?.full_name ?? p.email : "—"; };
  const cuentas = data.profiles.filter((p) => p.role !== "admin" && !p.disabled && !d.registradores.includes(p.id)).sort((a, b) => nombre(a.id).localeCompare(nombre(b.id)));
  const guardar = (e) => { e.preventDefault(); hacer(async () => { for (const g of d.grupos) if (nombres[g.id].trim() && nombres[g.id].trim() !== g.nombre) await api.update("pedidos_grupos", g.id, { nombre: nombres[g.id].trim() }); }); };
  return html`<${Modal} title=${t("Ajustes del Request Log")} onClose=${onClose}><div class="stack">
    <form class="stack" onSubmit=${guardar}><h3>${t("Grupos del cliente")}</h3>
      ${d.grupos.map((g) => html`<label key=${g.id}>${t("Grupo {n}", { n: g.id })}<input required maxlength="60" value=${nombres[g.id]} onInput=${(e) => setNombres({ ...nombres, [g.id]: e.target.value })} /></label>`)}
      <div class="row end"><button class="primary">${t("Guardar nombres")}</button></div></form>
    <section><h3>${t("Quién registra pedidos")}</h3><p class="small muted">${t("Además de ti y del lead de LP Build + Postings de la semana, que entra solo.")}</p>
      ${d.registradores.length > 0 && html`<div class="asig-chips">${d.registradores.map((u) => html`<button key=${u} class="pill" aria-label=${t("Quitar a {n}", { n: nombre(u) })} onClick=${() => hacer(() => api.removeWhere("pedidos_registradores", { user_id: u }))}>${nombre(u)} ✕</button>`)}</div>`}
      <label>${t("Agregar")}<select value="" onChange=${(e) => e.target.value && hacer(() => api.insert("pedidos_registradores", [{ user_id: e.target.value }]))}><option value="">${t("Elegir…")}</option>${cuentas.map((p) => html`<option value=${p.id}>${nombre(p.id)}</option>`)}</select></label></section>
  </div><//>`;
}

function Importaciones() {
  const { api, pedidos: d, reloadPedidos } = useApp();
  const deshacer = async (c) => {
    if (!confirm(t("¿Deshacer esta importación? Se borran sus {n} pedidos, también los que corregiste después.", { n: d.lista.filter((x) => x.importacion_id === c.id).length }))) return;
    try { const n = await api.rpc("pedidos_deshacer", { p_id: c.id }); toast(t("Importación deshecha: {n} pedidos borrados", { n })); await reloadPedidos(); } catch (x) { toast(srv(x.message), "bad"); }
  };
  return html`<details class="block cv-registro"><summary>${t("Importaciones")} (${d.importaciones.length})</summary><ul class="cv-lista small">${d.importaciones.map((c) => html`<li key=${c.id}>
    <span><b>${c.archivo}</b> · ${t("Pedidos: {n}", { n: c.filas })} · ${c.by_name ?? "—"} · ${fmtCuando(c.at)}</span>
    ${c.undone_at ? html`<span class="muted">${t("Deshecha por {n}", { n: c.undone_by_name ?? "—" })}</span>` : html`<button class="link small" onClick=${() => deshacer(c)}>${t("Deshacer")}</button>`}</li>`)}</ul></details>`;
}

// ---------------------------------------------------------------------
// Importar del Sheet, siempre con vista previa
// ---------------------------------------------------------------------
function Importar({ onClose }) {
  const input = useRef(null);
  const [archivo, setArchivo] = useState(null), [busy, setBusy] = useState(false), [pegado, setPegado] = useState("");
  const abrir = (nombre, hojas) => {
    const filas = leerPedidos(hojas, hoyBo());
    if (!filas?.length) throw new Error(t("No encontré los pedidos. Necesita las columnas Date, Group, Request, Taken by y Logged by."));
    if (filas.length > 5000) throw new Error(t("Son demasiadas filas (máximo 5000)."));
    setArchivo({ nombre, filas });
  };
  const elegir = async (ev) => {
    const f = ev.target.files?.[0];
    ev.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      if (f.size > 10 * 1024 * 1024) throw new Error(t("El archivo pesa demasiado (máximo 10 MB)."));
      const buf = await f.arrayBuffer();
      abrir(f.name, /\.csv$/i.test(f.name) ? [{ m: leerCsv(new TextDecoder().decode(buf)) }] : (await leerXlsx(buf)).map((x) => ({ nombre: x.nombre, f1904: x.f1904, m: matrizDe(x) })));
    } catch (x) { toast(srv(x.message), "bad"); }
    setBusy(false);
  };
  const usarPegado = () => { try { abrir(t("Pegado del Sheet"), [{ m: leerCsv(pegado.trim()) }]); } catch (x) { toast(x.message, "bad"); } };
  return html`<${Modal} title=${archivo ? t("Vista previa: {f}", { f: archivo.nombre }) : t("Importar del Sheet")} onClose=${onClose} wide=${true}>
    ${archivo ? html`<${Previa} archivo=${archivo} onVolver=${() => setArchivo(null)} onListo=${onClose} />` : html`<div class="stack">
      <p class="muted">${t("Verás todo antes de guardar. Lo que ya está registrado no se repite.")}</p>
      <input type="file" accept=".xlsx,.csv" hidden ref=${input} onChange=${elegir} />
      <div><button class="primary" disabled=${busy} onClick=${() => input.current?.click()}>${busy ? t("Leyendo…") : t("Elegir archivo (.xlsx o .csv)")}</button></div>
      <label>${t("O pega aquí las filas del Sheet, con sus encabezados")}<textarea rows="5" value=${pegado} onInput=${(e) => setPegado(e.target.value)}></textarea></label>
      <div class="row end"><button disabled=${!pegado.trim()} onClick=${usarPegado}>${t("Ver lo pegado")}</button></div></div>`}<//>`;
}

function Previa({ archivo, onVolver, onListo }) {
  const { api, pedidos: d, reloadPedidos } = useApp();
  const hoy = hoyBo();
  const [rG, setRG] = useState({}), [rP, setRP] = useState({}), [rR, setRR] = useState({}), [fechas, setFechas] = useState({}), [quitadas, setQuitadas] = useState({}), [conRep, setConRep] = useState(false), [busy, setBusy] = useState(false);
  const nombre = (id) => d.gente.find((p) => p.id === id)?.full_name ?? "—";
  const u = useMemo(() => {
    const unicos = (k) => [...new Set(archivo.filas.map((f) => f[k]).filter(Boolean))];
    return { grupos: new Map(unicos("grupo").map((x) => [x, unirGrupo(x, d.grupos)])), tomo: new Map(unicos("tomo").map((x) => [x, unirPersona(x, d.gente)])), registro: new Map(unicos("registro").map((x) => [x, unirPersona(x, d.gente)])) };
  }, [archivo]);
  const de = (mapa, resp, x) => { const m = mapa.get(x); return m?.seguro && m.id ? m.id : resp[x] ?? null; };
  const base = archivo.filas.map((f) => {
    const fecha = fechas[f.n] ?? f.fecha, grupo = Number(de(u.grupos, rG, f.grupo)) || null, person_id = de(u.tomo, rP, f.tomo), quien = de(u.registro, rR, f.registro);
    const problema = !fecha ? t("fecha no válida") : fecha > hoy ? t("fecha futura") : !f.pedido ? t("sin pedido") : f.pedido.length > 300 ? t("pedido muy largo") : !f.tomo ? t("sin quién lo tomó") : !f.grupo ? t("sin grupo") : null;
    return { ...f, fecha, grupoTxt: f.grupo, grupo, person_id, registrado_por: quien && quien !== "texto" ? nombre(quien) : f.registro || null, problema,
      quitada: !!quitadas[f.n] || person_id === "omitir", duda: !grupo || !person_id || (!!f.registro && !quien) };
  });
  const validas = base.filter((f) => !f.problema && !f.quitada && !f.duda), rep = marcarRepetidas(validas, d.lista), repetidas = new Set(validas.filter((_, i) => rep[i]).map((f) => f.n));
  const van = validas.filter((f) => conRep || !repetidas.has(f.n));
  const dudas = [
    ...[...u.grupos].filter(([, m]) => !m.seguro).map(([x, m]) => ({ x, m, tipo: t("Grupo"), resp: rG, set: setRG, sug: (id) => d.grupos.find((g) => g.id === id)?.nombre, ops: d.grupos.map((g) => [g.id, g.nombre]) })),
    ...[...u.tomo].filter(([, m]) => !(m.seguro && m.id)).map(([x, m]) => ({ x, m, tipo: t("Lo tomó"), resp: rP, set: setRP, sug: nombre, ops: [["omitir", t("No importar sus filas")], ...d.gente.map((p) => [p.id, p.full_name])] })),
    ...[...u.registro].filter(([, m]) => !(m.seguro && m.id)).map(([x, m]) => ({ x, m, tipo: t("Lo registró"), resp: rR, set: setRR, sug: nombre, ops: [["texto", t("Dejar el nombre como está")], ...d.gente.map((p) => [p.id, p.full_name])] })),
  ];
  const pend = dudas.filter((q) => !q.resp[q.x]).length, malas = base.filter((f) => f.problema && !f.quitada);
  const estado = (f) => (f.quitada ? t("no se importa") : f.problema ?? (f.duda ? t("por confirmar") : repetidas.has(f.n) ? t("ya registrado") : t("nuevo")));
  const guardar = async () => {
    setBusy(true);
    try {
      const r = await api.rpc("pedidos_importar", { p_archivo: archivo.nombre, p_filas: van.map(({ fecha, grupo, pedido, person_id, registrado_por }) => ({ fecha, grupo, pedido, person_id, registrado_por })) });
      toast(t("Pedidos importados: {n}", { n: r.filas })); await reloadPedidos(); onListo();
    } catch (x) { toast(srv(x.message), "bad"); setBusy(false); }
  };
  return html`<div class="cv-previa">
    ${dudas.length > 0 && html`<section class="cv-dudas"><h3>${t("Para confirmar ({n})", { n: pend })}</h3><ul class="cv-lista">${dudas.map((q) => html`<li key=${q.tipo + q.x}><span><b>${q.x}</b> <span class="small muted">${q.tipo}</span></span>
      <span class="row">${q.m.id && !q.resp[q.x] && html`<button class="small primary" onClick=${() => q.set({ ...q.resp, [q.x]: q.m.id })}>${t("Es {x}", { x: q.sug(q.m.id) })}</button>`}
        <select class="mini" aria-label=${`${q.tipo}: ${q.x}`} value=${q.resp[q.x] ?? ""} onChange=${(e) => q.set({ ...q.resp, [q.x]: e.target.value || undefined })}><option value="">${t("Elegir…")}</option>${q.ops.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select></span></li>`)}</ul></section>`}
    <p><b>${t("Filas en el Sheet: {n}", { n: base.length })}</b> · ${t("{a} se importan, {b} ya registradas, {c} con problemas", { a: van.length, b: repetidas.size, c: malas.length })}</p>
    ${malas.length > 0 && html`<p class="warn">${t("Las filas con problemas no se importan. Corrige la fecha aquí o arregla el Sheet y vuelve a cargarlo.")}</p>`}
    ${repetidas.size > 0 && html`<label class="check"><input type="checkbox" checked=${conRep} onChange=${(e) => setConRep(e.target.checked)} /> ${t("Importar también las que ya están registradas")}</label>`}
    <div class="tbl-scroll rl-previa"><table class="tbl"><thead><tr><th>${t("Fecha")}</th><th>${t("Grupo")}</th><th>${t("Pedido")}</th><th>${t("Lo tomó")}</th><th>${t("Lo registró")}</th><th></th><th></th></tr></thead>
      <tbody>${base.map((f) => html`<tr key=${f.n} class=${f.quitada || (repetidas.has(f.n) && !conRep) ? "ar-omitida" : ""}>
        <td class=${!f.fecha || f.fecha > hoy ? "cv-duda" : "nowrap"}>${!f.fecha || f.fecha > hoy || fechas[f.n] ? html`<input type="date" max=${hoy} value=${f.fecha ?? ""} aria-label=${t("Fecha de la fila {n}", { n: f.n })} onChange=${(e) => setFechas({ ...fechas, [f.n]: e.target.value || undefined })} /><div class="small muted">${f.fechaTxt || "—"}</div>` : fmtDate(f.fecha)}</td>
        <td class=${f.grupo ? "" : "cv-duda"}>${d.grupos.find((g) => g.id === f.grupo)?.nombre ?? (f.grupoTxt || "—")}</td><td>${f.pedido || "—"}</td>
        <td class=${f.person_id ? "" : "cv-duda"}>${f.person_id && f.person_id !== "omitir" ? nombre(f.person_id) : f.tomo || "—"}</td><td class="muted">${f.registrado_por ?? "—"}</td>
        <td class="small">${estado(f)}</td><td><button class="link small" onClick=${() => setQuitadas({ ...quitadas, [f.n]: !quitadas[f.n] })}>${quitadas[f.n] ? t("Incluir") : t("Quitar")}</button></td></tr>`)}</tbody></table></div>
    <div class="row end mt"><button onClick=${onVolver}>${t("Volver")}</button><button class="primary" disabled=${busy || pend > 0 || !van.length} onClick=${guardar}>${busy ? t("Guardando…") : pend ? t("Faltan {n} por confirmar", { n: pend }) : t("Importar ({n})", { n: van.length })}</button></div>
  </div>`;
}
