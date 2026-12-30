// =====================================================================
//  Cambio 57: cargar el Excel de coverage (vista previa, dudas, diferencias, deshacer) y la rotación de las dailies
// =====================================================================
import { h } from "preact";
import { useState, useMemo, useRef, useEffect } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, fmtDate, today, Modal, Busy } from "./app.js";
import { leerXlsx } from "./xlsx.js";
import { DESDE, leerBloques, resolver, diferencias, leerRotacion, filasPegadas, lunesDe } from "./coverage_archivo.js";
import { indice, mesTxt, diaTxt, difTxt, habilesDe, DAILIES } from "./coverage.js";

const html = htm.bind(h);
const MESES = [["jan", "ene"], ["feb"], ["mar"], ["apr", "abr"], ["may"], ["jun"], ["jul"], ["aug", "ago"], ["sep"], ["oct"], ["nov"], ["dec", "dic"]];
const tituloDistinto = (b) => { const w = /for\s+(\p{L}{3})/iu.exec(b.titulo)?.[1]?.toLowerCase(); return !!w && !MESES[Number(b.mes.slice(5)) - 1].includes(w); };
const AVISO = { dia: () => t("el día de la semana no coincide con la fecha"), varios_ic: () => t("hay más de un IC; se toma el primero"), repetido: () => t("una persona está repetida"), finde: () => t("cae en fin de semana; no se carga"), sin_ic: () => t("no tiene IC"), repetida: () => t("la fecha está repetida; se usa la primera") };

async function leerArchivo(ev) {
  const f = ev.target.files?.[0];
  ev.target.value = "";
  if (!f) return null;
  if (f.size > 10 * 1024 * 1024) throw new Error(t("El archivo pesa demasiado (máximo 10 MB)."));
  return { nombre: f.name, hojas: await leerXlsx(await f.arrayBuffer()) };
}

export function CargaCoverage({ onClose, onMes }) {
  const { api, cov, reloadCov } = useApp();
  const input = useRef(null);
  const [usuarios, setUsuarios] = useState(null), [archivo, setArchivo] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { Promise.all([api.rpc("coverage_usuarios"), api.select("coverage_correos", {}, { limit: 1000 })])
    .then(([u, c]) => setUsuarios(new Map([...(u ?? []).map((x) => [x.usuario, x.person_id]), ...c.map((x) => [x.usuario, x.person_id])])), (x) => toast(x.message, "bad")); }, []);
  const elegir = async (ev) => {
    setBusy(true);
    try {
      const a = await leerArchivo(ev);
      if (a) { const bloques = leerBloques(a.hojas), utiles = bloques.filter((b) => b.mes >= DESDE);
        if (!utiles.length) toast(t("No encontré meses de coverage desde diciembre de 2026. Cada mes empieza con una fila “Coverage for <Mes>”."), "bad");
        else setArchivo({ nombre: a.nombre, bloques: utiles, ignorados: bloques.length - utiles.length }); }
    } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  const deshacer = async (c) => {
    const despues = cov.cambios.filter((x) => ["intercambio", "reemplazo", "ic"].includes(x.tipo) && x.at > c.at && [x.datos.dia, x.datos.dia_a, x.datos.dia_b].some((d) => d && c.meses.includes(d.slice(0, 7)))).length;
    if (!confirm(t("¿Deshacer la carga de {m}? Vuelve lo que había antes.", { m: c.meses.map(mesTxt).join(", ") }) + (despues ? " " + t("También se pierden {n} cambios manuales hechos después.", { n: despues }) : ""))) return;
    setBusy(true);
    try { await api.rpc("coverage_deshacer", { p_id: c.id }); toast(t("Carga deshecha")); await reloadCov(); } catch (x) { toast(x.message, "bad"); }
    setBusy(false);
  };
  return html`<${Modal} title=${archivo ? t("Vista previa: {f}", { f: archivo.nombre }) : t("Cargar coverage")} onClose=${onClose} wide=${true}>
    ${!usuarios ? html`<${Busy} />` : archivo ? html`<${VistaPrevia} archivo=${archivo} usuarios=${usuarios} onVolver=${() => setArchivo(null)} onListo=${(m) => { onMes(m); onClose(); }} />` : html`
      <p class="muted">${t("Sube el Excel del mes tal como está. Verás todo antes de guardar.")}</p>
      <input type="file" accept=".xlsx" hidden ref=${input} onChange=${elegir} />
      <button class="primary" disabled=${busy} onClick=${() => input.current?.click()}>${busy ? t("Leyendo…") : t("Elegir archivo")}</button>
      ${cov.cargas.length > 0 && html`<h3 class="mt">${t("Cargas anteriores")}</h3><ul class="cv-lista">${cov.cargas.map((c) => html`<li key=${c.id}><span><b>${c.meses.map(mesTxt).join(", ")}</b> <span class="small muted">${c.file_name} · ${c.by_name ?? "—"} · ${fmtDate(c.at)}</span></span>
        ${c.undone_at ? html`<span class="pill">${t("Deshecha")}</span>` : html`<button class="small" disabled=${busy} onClick=${() => deshacer(c)}>${t("Deshacer")}</button>`}</li>`)}</ul>`}`}
  <//>`;
}

function VistaPrevia({ archivo, usuarios, onVolver, onListo }) {
  const { api, cov, reloadCov } = useApp();
  const ix = indice(cov);
  const [aprob, setAprob] = useState(() => Object.fromEntries(archivo.bloques.map((b) => [b.id, b.aprobado])));
  const [resp, setResp] = useState({}), [busy, setBusy] = useState(false);
  const [cruces, setCruces] = useState(null);
  const elegidos = archivo.bloques.filter((b) => aprob[b.id]);
  const bloques = useMemo(() => archivo.bloques.map((b) => ({ b, r: resolver(b, usuarios, resp) })), [archivo, usuarios, resp]);
  const activos = bloques.filter(({ b }) => aprob[b.id]);
  const mesRepetido = elegidos.length !== new Set(elegidos.map((b) => b.mes)).size;
  // PTO y feriados de esos meses (pueden estar fuera de lo que ya tiene la app)
  const [ini, fin] = useMemo(() => { const m = archivo.bloques.map((b) => b.mes).sort(); return [m[0] + "-01", habilesDe(m.at(-1)).at(-1)]; }, [archivo]);
  useEffect(() => { Promise.all([api.rpcTodo("coverage_fuera", { p_desde: ini, p_hasta: fin }), api.rpcTodo("coverage_feriados", { p_desde: ini, p_hasta: fin })])
    .then(([f, h2]) => setCruces({ pto: new Set(f.map((x) => x.person_id + x.day)), fer: new Map(h2.map((x) => [x.person_id + x.day, x.nombre])) }), () => setCruces({ pto: new Set(), fer: new Map(), error: true })); }, []);
  const dudas = [...new Map(activos.flatMap(({ r }) => r.dudas).map((d) => [d.clave, d])).values()];
  const pend = dudas.filter((d) => !resp[d.clave]);
  const aceptarTodas = () => setResp({ ...resp, ...Object.fromEntries(pend.filter((d) => d.sugerida).map((d) => [d.clave, d.sugerida])) });
  const fuera = cov.gente.filter((p) => p.activa);
  const cargar = async () => {
    const dias = activos.flatMap(({ r }) => r.dias.filter((d) => !d.omitido));
    if (pend.length && !confirm(t("Quedan {n} datos sin confirmar: no se cargan. ¿Seguir?", { n: pend.length }))) return;
    setBusy(true);
    try {
      const correos = [...new Map(activos.flatMap(({ r }) => [...r.usados])).entries()].map(([usuario, person_id]) => ({ usuario, person_id }));
      await api.rpc("coverage_cargar", { p_archivo: archivo.nombre, p_dias: dias.map((d) => ({ day: d.day, motivo: d.real ? null : d.motivo, meta: d.meta, ic: d.ic, personas: d.personas })), p_correos: correos });
      toast(t("Coverage cargado: {m}", { m: elegidos.map((b) => mesTxt(b.mes)).join(", ") })); await reloadCov(); onListo(elegidos.map((b) => b.mes).sort().at(-1));
    } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<div class="cv-previa">
    ${archivo.ignorados > 0 && html`<p class="small muted">${t("Se ignoran {n} meses anteriores a diciembre de 2026.", { n: archivo.ignorados })}</p>`}
    ${dudas.length > 0 && html`<section class="cv-dudas"><div class="row between"><h3>${t("Para confirmar ({n})", { n: pend.length })}</h3>${pend.some((d) => d.sugerida) && html`<button class="small" onClick=${aceptarTodas}>${t("Aceptar las sugerencias")}</button>`}</div>
      <ul class="cv-lista">${dudas.map((d) => html`<li key=${d.clave}><span><b>${d.texto}</b> <span class="small muted">${t("fila {n}", { n: [...new Set(d.filas)].join(", ") })} · ${d.tipo === "fecha" ? t("fecha mal escrita, repetida o de otro mes") : d.detalle === "pegado" ? t("dos correos pegados sin coma") : d.detalle === "incompleto" ? t("correo incompleto") : t("correo desconocido")}</span></span>
        <span class="row">${d.sugerida && !resp[d.clave] && html`<button class="small primary" onClick=${() => setResp({ ...resp, [d.clave]: d.sugerida })}>${t("Es {x}", { x: d.tipo === "fecha" ? diaTxt(d.sugerida) : ix.completo(d.sugerida) })}</button>`}
          ${d.tipo === "fecha" ? html`<input class="mini" type="date" aria-label=${t("Fecha")} value=${resp[d.clave] === "omitir" ? "" : resp[d.clave] ?? ""} onChange=${(e) => setResp({ ...resp, [d.clave]: e.target.value || undefined })} />`
            : html`<select class="mini" aria-label=${t("Persona")} value=${resp[d.clave] ?? ""} onChange=${(e) => setResp({ ...resp, [d.clave]: e.target.value || undefined })}><option value="">${t("Elegir…")}</option><option value="omitir">${t("No cargar")}</option>${fuera.map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select>`}</span></li>`)}</ul></section>`}
    ${bloques.map(({ b, r }) => html`<${Bloque} key=${b.id} b=${b} r=${r} on=${aprob[b.id]} onAprobar=${(v) => setAprob({ ...aprob, [b.id]: v })} cruces=${cruces} />`)}
    ${mesRepetido && html`<p class="warn">${t("Hay dos bloques del mismo mes. Deja marcado solo uno.")}</p>`}
    ${cruces?.error && html`<p class="warn">${t("No pude revisar los choques con PTO y feriados.")}</p>`}
    <div class="row end mt"><button onClick=${onVolver}>${t("Volver")}</button><button class="primary" disabled=${busy || !elegidos.length || mesRepetido || !activos.some(({ r }) => r.dias.length)} onClick=${cargar}>${busy ? t("Guardando…") : elegidos.length ? t("Cargar {m}", { m: elegidos.map((b) => mesTxt(b.mes)).join(", ") }) : t("Marca un mes como aprobado")}</button></div>
  </div>`;
}

function Bloque({ b, r, on, onAprobar, cruces }) {
  const { cov } = useApp();
  const ix = indice(cov), hoy = today();
  const con = r.dias.filter((d) => !d.omitido && (d.real || d.meta));
  const sin = r.dias.filter((d) => !d.omitido && !d.real && !d.meta);
  const mal = con.filter((d) => d.falta !== 0), gente = new Set(con.flatMap((d) => [...d.personas, d.ic].filter(Boolean)));
  const ics = new Set(con.map((d) => d.ic).filter(Boolean));
  const cruce = (f) => con.flatMap((d) => [...d.personas, d.ic].filter((id) => id && f(id + d.day)).map((id) => ({ id, day: d.day })));
  const pto = cruces ? cruce((k) => cruces.pto.has(k)) : [], fer = cruces ? cruce((k) => cruces.fer.has(k)) : [];
  const conAviso = r.dias.filter((d) => d.avisos.length || d.nota);
  const faltan = habilesDe(b.mes).filter((d) => !r.dias.some((x) => x.day === d));
  const antes = new Map([...ix.dias.values()].filter((d) => d.day.startsWith(b.mes)).map((d) => [d.day, { motivo: d.motivo, ic: d.ic, personas: new Set(d.personas) }]));
  const dif = antes.size ? diferencias(r.dias.filter((d) => !d.omitido).map((d) => ({ ...d, motivo: d.real ? null : d.motivo })), antes) : null;
  const metas = antes.size ? r.dias.filter((d) => !d.omitido && (d.meta ?? undefined) !== ix.metas.get(d.day)) : [];
  const nombres = (xs) => xs.map(ix.corto).join(", ");
  return html`<section class=${"cv-bloque" + (on ? "" : " off")}>
    <header><h3>${mesTxt(b.mes)}</h3>${con.length > 0 && (mal.length || r.dudas.length ? html`<span class="pill hb-warn">${mal.length ? t("{n} días no cuadran", { n: mal.length }) : t("Hay datos por confirmar")}</span>` : html`<span class="pill hb-ok">${t("Listo: todos los días cuadran")}</span>`)}
      <label class="check"><input type="checkbox" checked=${on} onChange=${(e) => onAprobar(e.target.checked)} /> ${t("Aprobado")}</label></header>
    ${!b.aprobado && html`<p class="small">${t("En el Excel dice “{e}”. Marca Aprobado si quieres cargarlo.", { e: b.estado || "—" })}</p>`}
    ${tituloDistinto(b) && html`<p class="small">${t("El título dice “{x}”, pero las fechas son de {m}. Se usan las fechas.", { x: b.titulo, m: mesTxt(b.mes) })}</p>`}
    <p class="small muted">${t("{d} días con coverage · {p} personas · {i} IC distintos · {s} días sin coverage", { d: con.length, p: gente.size, i: ics.size, s: sin.length })}${sin.some((d) => d.motivo) ? ` (${sin.filter((d) => d.motivo).map((d) => `${fmtDate(d.day)}: ${d.motivo}`).join("; ")})` : ""}</p>
    ${mal.length > 0 && html`<ul class="cv-difs">${mal.map((d) => html`<li key=${d.day}><b>${diaTxt(d.day)}</b>: ${d.metaDe === "E" ? t("Sugerido {m}, asignados {n}", { m: d.meta, n: d.real }) : t("El Excel dice {m}, asignados {n}", { m: d.meta, n: d.real })}: ${difTxt(d.falta)}${d.sinConfirmar ? ` (${t("{n} por confirmar", { n: d.sinConfirmar })})` : ""}</li>`)}</ul>`}
    ${pto.length > 0 && html`<div class="cv-choque"><b>${t("Choques con PTO ({n})", { n: pto.length })}</b><ul>${pto.map((x) => html`<li>${ix.completo(x.id)}, ${diaTxt(x.day)}</li>`)}</ul></div>`}
    ${fer.length > 0 && html`<div class="small"><b>${t("En coverage en su feriado ({n})", { n: fer.length })}</b>: ${[...new Set(fer.map((x) => x.day))].map((d) => `${fmtDate(d)}: ${nombres(fer.filter((x) => x.day === d).map((x) => x.id))}`).join("; ")}. ${b.mes >= hoy.slice(0, 7) ? t("Les pediremos elegir otro día.") : ""}</div>`}
    ${conAviso.length > 0 && html`<ul class="small cv-difs">${conAviso.map((d) => html`<li><b>${fmtDate(d.day)}</b> (${t("fila {n}", { n: d.n })}): ${[...d.avisos.map((a) => AVISO[a.tipo]()), d.nota && `“${d.nota}”`].filter(Boolean).join("; ")}</li>`)}</ul>`}
    ${faltan.length > 0 && html`<p class="small">${t("Días hábiles que no están en el archivo: {d}", { d: faltan.map((d) => fmtDate(d)).join(", ") })}</p>`}
    ${dif && html`<div class="cv-cambia"><b>${dif.length || metas.length ? t("Este mes ya estaba cargado y se reemplaza. Cambian {n} días:", { n: new Set([...dif, ...metas].map((d) => d.day)).size }) : t("Este mes ya estaba cargado y no cambia nada.")}</b>
      <ul class="small">${dif.map((d) => html`<li><b>${fmtDate(d.day)}</b>: ${[d.entran.length && t("entran {n}", { n: nombres(d.entran) }), d.salen.length && t("salen {n}", { n: nombres(d.salen) }), d.ic && `IC ${d.ic[0] ? ix.corto(d.ic[0]) : "—"} → ${d.ic[1] ? ix.corto(d.ic[1]) : "—"}`, d.motivo && `${d.motivo[0] ?? "—"} → ${d.motivo[1] ?? "—"}`].filter(Boolean).join(" · ")}</li>`)}
        ${metas.filter((m) => !dif.some((d) => d.day === m.day)).map((m) => html`<li><b>${fmtDate(m.day)}</b>: ${t("Meta")} ${ix.metas.get(m.day) ?? "—"} → ${m.meta ?? "—"}</li>`)}</ul></div>`}
    <details><summary class="small">${t("Ver los días")}</summary><div class="tbl-scroll"><table class="tbl cv-tabla"><thead><tr><th>${t("Día")}</th><th>IC</th><th>${t("Personas")}</th><th class="right">${t("Meta")}</th><th class="right">${t("Asignados")}</th></tr></thead>
      <tbody>${r.dias.filter((d) => !d.omitido).map((d) => html`<tr key=${d.day} class=${d.falta ? "mal" : ""}><td>${fmtDate(d.day)}</td><td>${d.ic ? ix.corto(d.ic) : "—"}</td><td class="small">${d.real ? nombres(d.personas) : html`<span class="muted">${d.motivo ?? t("Sin coverage")}</span>`}</td><td class="right">${d.meta ?? "—"}</td><td class="right">${d.real || "—"}</td></tr>`)}</tbody></table></div></details>
  </section>`;
}

// ---------------------------------------------------------------------
// Rotación de las dailies
// ---------------------------------------------------------------------
export function CargaDailies({ onClose }) {
  const { api, cov, reloadCov } = useApp();
  const gente = cov.gente.filter((p) => p.activa);
  const input = useRef(null);
  const [txt, setTxt] = useState(""), [filas, setFilas] = useState(null), [busy, setBusy] = useState(false);
  const usar = (matriz) => { const f = leerRotacion(matriz, gente, today()); if (!f.length) toast(t("No encontré semanas. La tabla necesita Week, LP Build + Postings y Site Services."), "bad"); else setFilas(f); };
  const subir = async (ev) => {
    try { const a = await leerArchivo(ev); if (a) usar(a.hojas.flatMap((x) => x.filas.map((f) => { const r = []; f.celdas.forEach((c) => (r[c.c] = c.v)); return Array.from(r, (v) => v ?? ""); }))); } catch (x) { toast(x.message, "bad"); }
  };
  const poner = (i, c) => setFilas(filas.map((f, j) => (j === i ? { ...f, ...c } : f)));
  const listas = (filas ?? []).flatMap((f) => (f.semana ? ["lp", "ss"].filter((k) => f[k].id && f[k].seguro).map((k) => ({ semana: f.semana, daily: k, person_id: f[k].id })) : []));
  const dudas = (filas ?? []).reduce((n, f) => n + (f.semana ? 0 : 1) + ["lp", "ss"].filter((k) => !f[k].seguro).length, 0);
  const guardar = async () => {
    setBusy(true);
    try { await api.rpc("dailies_cargar", { p_filas: listas }); toast(t("Rotación guardada")); await reloadCov(); onClose(); } catch (x) { toast(x.message, "bad"); setBusy(false); }
  };
  return html`<${Modal} title=${t("Cargar rotación de las dailies")} onClose=${onClose} wide=${true}>
    ${!filas ? html`<div class="stack"><p class="muted">${t("Pega la tabla o sube un Excel con estas columnas: Week | LP Build + Postings | Site Services.")}</p>
      <textarea rows="8" aria-label=${t("Tabla")} value=${txt} onInput=${(e) => setTxt(e.target.value)} placeholder=${"Week\tLP Build + Postings\tSite Services"}></textarea>
      <input type="file" accept=".xlsx" hidden ref=${input} onChange=${subir} />
      <div class="row end"><button onClick=${() => input.current?.click()}>${t("Subir Excel")}</button><button class="primary" disabled=${!txt.trim()} onClick=${() => usar(filasPegadas(txt))}>${t("Revisar")}</button></div></div>`
    : html`<p class="small muted">${dudas ? t("Confirma lo marcado ({n}). Lo que quede sin confirmar no se guarda.", { n: dudas }) : t("Todo coincide. Revisa y guarda.")}</p>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th>${t("Semana (lunes)")}</th><th>${DAILIES.lp}</th><th>${DAILIES.ss}</th></tr></thead><tbody>${filas.map((f, i) => html`<tr key=${i}>
        <td class=${f.semana ? "" : "cv-duda"}><input class="mini" type="date" aria-label=${t("Semana (lunes)")} value=${f.semana ?? ""} onChange=${(e) => poner(i, { semana: e.target.value ? lunesDe(e.target.value) : null })} /><div class="small muted">${f.crudo}</div></td>
        ${["lp", "ss"].map((k) => html`<td class=${f[k].seguro ? "" : "cv-duda"}><select class="mini" aria-label=${DAILIES[k]} value=${f[k].id ?? ""} onChange=${(e) => poner(i, { [k]: { ...f[k], id: e.target.value || null, seguro: true } })}><option value="">—</option>${gente.map((p) => html`<option value=${p.id}>${p.full_name}</option>`)}</select>
          ${!f[k].seguro && html`<div class="small">“${f[k].txt}” ${f[k].id && html`<button class="link small" onClick=${() => poner(i, { [k]: { ...f[k], seguro: true } })}>${t("Confirmar")}</button>`}</div>`}</td>`)}</tr>`)}</tbody></table></div>
      <div class="row end mt"><button onClick=${() => setFilas(null)}>${t("Volver")}</button><button class="primary" disabled=${busy || !listas.length} onClick=${guardar}>${t("Guardar rotación")}</button></div>`}
  <//>`;
}
