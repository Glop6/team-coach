// =====================================================================
//  Cambio 57: vista de coverage para el cliente (solo admin y quienes asignan)
//  Siempre en inglés y en claro. PDF: diálogo de impresión del navegador. Imagen: se dibuja en un canvas y se copia.
//  Quien está fuera sale solo como "PTO", sin tipo ni motivo.
// =====================================================================
import { h } from "preact";
import { useState } from "preact/hooks";
import htm from "htm";
import { useApp, t, toast, today, Busy, Empty } from "./app.js";
import { diaSemana, lunesDe } from "./coverage_archivo.js";
import { indice, capacidad, umbralDe, habilesDe, sumarMes, num, CAPACIDAD, hayCoverage } from "./coverage.js";

const html = htm.bind(h);
const NOMBRE = { lp: "LPs", ss: "Site Services", post: "Posting", sne: "SNE", sonic: "SONIC", seo: "SEO", design: "Design Grooming", ops: "MS Ops Support", audit: "Audit Agent" };
const LEYENDA = ["Capacity = people available per project, after PTO and holidays.", "Capacity counts primary people only; backup = team members trained to support that area."];
/** Cambio 60: disponibles que tienen el área de 2.ª, 3.ª o 4.ª. No suman al porcentaje. */
const respaldo = (x) => x.otras.reduce((a, n) => a + n, 0);
const capDia = (k, x) => `${NOMBRE[k]} ${num(x.disp)}/${x.total} (+${num(respaldo(x))})`;
const en = (d, o) => new Date(d + "T12:00:00").toLocaleDateString("en-US", o);
const DIAS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

/** Cajas del resumen: una fila hasta 7; con más, dos filas parejas. */
const cajasPorFila = (n) => (n <= 7 ? n : Math.ceil(n / 2));

/** Todo lo que muestra la vista, ya calculado (lo usan la página y la imagen). */
function resumenMes(ctx, mes) {
  const ix = indice(ctx.cov), umbral = umbralDe(ctx);
  const dias = habilesDe(mes).map((day) => {
    const x = ix.dias.get(day), cap = capacidad(ix, day, umbral), hay = !!x?.todos.length;
    return { day, hay, motivo: x?.motivo ?? null, ic: x?.ic ? ix.completo(x.ic) : null, personas: (x?.personas ?? []).map(ix.completo),
      fuera: [...(ix.fuera.get(day)?.values() ?? [])].map((f) => ix.completo(f.person_id) + (Number(f.ausente) < 1 ? " (half day)" : "")).sort(),
      feriado: (ctx.bamboo?.rules?.holidays ?? []).some((f) => f.country === "bolivia" && !f.region && f.day === day),
      cap, baja: hay ? CAPACIDAD.filter((k) => cap[k]?.baja) : [] };
  });
  // El promedio y los días bajos cuentan solo días con coverage: los demás no se trabajan
  const con = dias.filter((d) => d.hay);
  const pr = CAPACIDAD.filter((k) => dias[0]?.cap[k]?.total);
  const media = (f) => (con.length ? con.reduce((a, d) => a + f(d), 0) / con.length : 0);
  const prom = pr.map((k) => ({ k, total: dias[0].cap[k].total, disp: media((d) => d.cap[k].disp), resp: media((d) => respaldo(d.cap[k])) })).map((x) => ({ ...x, pct: Math.round((100 * x.disp) / x.total) }));
  return { mes, titulo: en(mes + "-01", { month: "long", year: "numeric" }), dias, con, pr, prom, umbral, bajos: con.filter((d) => d.baja.length),
    gente: con.length ? con.reduce((a, d) => a + d.personas.length + (d.ic ? 1 : 0), 0) / con.length : 0 };
}

export function ClienteView({ id }) {
  const ctx = useApp();
  const [mes, setMes] = useState(/^\d{4}-\d{2}$/.test(id ?? "") ? id : sumarMes(today().slice(0, 7), 1));
  const [busy, setBusy] = useState(false);
  if (!ctx.cov) return html`<section class="page"><${Busy} /></section>`;
  if (!hayCoverage(ctx) || !ctx.cov.puede) return html`<section class="page"><${Empty}>${t("No tienes acceso a esta sección.")}<//></section>`;
  const r = resumenMes(ctx, mes);
  const pdf = () => {
    const antes = document.title;
    document.title = `Coverage ${r.titulo}`;   // nombre sugerido del PDF
    document.body.classList.add("cv-imprime");
    const fin = () => { document.title = antes; document.body.classList.remove("cv-imprime"); removeEventListener("afterprint", fin); };
    addEventListener("afterprint", fin);
    print();
  };
  const imagen = async () => {
    setBusy(true);
    const png = dibujar(r);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);   // la promesa va directa: Safari no acepta esperar antes
      toast(t("Imagen copiada. Pégala en el correo o en Slack."));
    } catch (_) {
      const u = URL.createObjectURL(await png), a = document.createElement("a");
      a.href = u; a.download = `coverage-${mes}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
      toast(t("Este navegador no deja copiar imágenes: se descargó."));
    }
    setBusy(false);
  };
  const semanas = [];
  for (const d of r.dias) { const l = lunesDe(d.day); if (semanas.at(-1)?.l !== l) semanas.push({ l, dias: [] }); semanas.at(-1).dias.push(d); }
  return html`<section class="page cv-cliente">
    <header class="page-head no-print"><div><h1>${t("Vista para el cliente")}</h1><p class="muted">${t("Siempre en inglés. Revisa el mes y expórtalo.")} <a href="#/coverage">${t("Volver a Coverage")}</a></p></div>
      <div class="row"><button aria-label=${t("Mes anterior")} disabled=${mes <= ctx.cov.desde.slice(0, 7)} onClick=${() => setMes(sumarMes(mes, -1))}>‹</button><button aria-label=${t("Mes siguiente")} disabled=${mes >= ctx.cov.hasta.slice(0, 7)} onClick=${() => setMes(sumarMes(mes, 1))}>›</button>
        <button disabled=${busy || !r.con.length} onClick=${imagen}>${t("Copiar como imagen")}</button><button class="primary" disabled=${!r.con.length} onClick=${pdf}>${t("Exportar PDF")}</button></div></header>
    ${!r.con.length && html`<p class="warn no-print">${t("Este mes todavía no tiene coverage cargado.")}</p>`}
    ${!r.pr.length && html`<p class="warn no-print">${t("Carga la tabla de áreas para incluir la capacidad.")}</p>`}
    <article class="cvc" lang="en">
      <header><div><h2>Team Coverage</h2><p>${r.titulo}</p></div><p class="cvc-nota">Times and holidays based on Bolivia</p></header>
      <div class="cvc-res" style=${`grid-template-columns: repeat(${cajasPorFila(2 + r.prom.length)}, minmax(0, 1fr))`}>
        <div><span>Coverage days</span><b>${r.con.length}</b></div><div><span>Avg. people on coverage</span><b>${num(r.gente)}</b></div>
        ${r.prom.map((x) => html`<div key=${x.k}><span>${NOMBRE[x.k]} avg. capacity</span><b>${x.pct}%</b><small>${num(x.disp)} of ${x.total} · +${num(x.resp)} backup</small></div>`)}
      </div>
      ${r.pr.length > 0 && html`<p class="cvc-bajos">${r.bajos.length ? html`<b>Low-capacity days</b> (below ${r.umbral}%): ${r.bajos.map((d) => `${en(d.day, { month: "short", day: "numeric" })} (${d.baja.map((k) => NOMBRE[k]).join(", ")})`).join(" · ")}` : `No low-capacity days (below ${r.umbral}%) this month.`}</p>`}
      <div class="cvc-cal"><div class="cvc-sem cab">${DIAS.map((d) => html`<span>${d}</span>`)}</div>
        ${semanas.map((s, i) => html`<div class="cvc-sem" key=${s.l}>${i === 0 && Array.from({ length: diaSemana(s.dias[0].day) }, () => html`<span class="hueco"></span>`)}
          ${s.dias.map((d) => html`<div class=${"cvc-dia" + (d.hay ? "" : " sin") + (d.baja.length ? " baja" : "")} key=${d.day}>
            <div class="n"><b>${en(d.day, { month: "short", day: "numeric" })}</b>${d.feriado && html`<span>Bolivia holiday</span>`}</div>
            ${d.hay ? html`${d.ic && html`<p class="ic">In charge: ${d.ic}</p>`}<p>${d.personas.join(", ")}</p>` : html`<p class="g">${d.motivo ? `No coverage · ${d.motivo}` : "No coverage"}</p>`}
            ${d.fuera.length > 0 && html`<p class="pto"><b>PTO:</b> ${d.fuera.join(", ")}</p>`}
            ${d.hay && r.pr.length > 0 && html`<p class="cap">${r.pr.map((k) => html`<span class=${d.cap[k].baja ? "b" : ""}>${capDia(k, d.cap[k])}</span>`)}</p>`}</div>`)}</div>`)}
      </div>
      <footer>${LEYENDA.map((l) => html`<div>${l}</div>`)}</footer>
    </article>
  </section>`;
}

// ---------------------------------------------------------------------
// La misma vista como PNG
// ---------------------------------------------------------------------
function dibujar(r) {
  const W = 1500, M = 40, G = 10, ancho = (W - 2 * M - 4 * G) / 5, E = 2, F = '"Public Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
  const lienzo = document.createElement("canvas"), c = lienzo.getContext("2d");
  const pon = (px, peso = 400) => (c.font = `${peso} ${px}px ${F}`);
  const partir = (s, w) => { const out = []; let l = ""; for (const p of s.split(" ")) { const x = l ? l + " " + p : p; if (c.measureText(x).width > w && l) { out.push(l); l = p; } else l = x; } if (l) out.push(l); return out; };
  // Cada día: líneas de texto ya partidas, para saber cuánto mide su semana
  const lineas = (d) => {
    const w = ancho - 24, out = [];
    const mas = (s, px, peso, color) => { pon(px, peso); for (const l of partir(s, w)) out.push({ l, px, peso, color }); };
    if (d.hay) { if (d.ic) mas(`In charge: ${d.ic}`, 14, 700, "#1d4ed8"); mas(d.personas.join(", "), 13, 400, "#1f2937"); } else mas(d.motivo ? `No coverage · ${d.motivo}` : "No coverage", 13, 400, "#6b7280");
    if (d.fuera.length) mas(`PTO: ${d.fuera.join(", ")}`, 13, 400, "#92400e");
    if (d.hay) for (const k of r.pr) mas(capDia(k, d.cap[k]), 12, d.cap[k].baja ? 700 : 400, d.cap[k].baja ? "#b91c1c" : "#4b5563");
    return out;
  };
  const alto = (ls) => 44 + ls.reduce((a, x) => a + x.px + 5, 0) + 8;
  const semanas = [];
  for (const d of r.dias) { const l = lunesDe(d.day); if (semanas.at(-1)?.l !== l) semanas.push({ l, dias: [] }); semanas.at(-1).dias.push({ d, ls: lineas(d) }); }
  for (const s of semanas) s.h = Math.max(...s.dias.map((x) => alto(x.ls)));
  const bajos = r.pr.length ? (r.bajos.length ? `Low-capacity days (below ${r.umbral}%): ${r.bajos.map((d) => `${en(d.day, { month: "short", day: "numeric" })} (${d.baja.map((k) => NOMBRE[k]).join(", ")})`).join(" · ")}` : `No low-capacity days (below ${r.umbral}%) this month.`) : "";
  pon(14, 600);
  const lb = bajos ? partir(bajos, W - 2 * M) : [];
  const nRes = 2 + r.prom.length, porFila = cajasPorFila(nRes), altoRes = 84, filasRes = Math.ceil(nRes / porFila);
  const H = M + 60 + 24 + altoRes + (filasRes - 1) * (altoRes + G) + lb.length * 20 + 20 + 30 + semanas.reduce((a, s) => a + s.h + G, 0) + 32 + LEYENDA.length * 18;
  lienzo.width = W * E; lienzo.height = H * E; c.scale(E, E);
  const caja = (x, y, w, h2, fondo, borde) => { c.beginPath(); c.roundRect(x, y, w, h2, 8); c.fillStyle = fondo; c.fill(); if (borde) { c.strokeStyle = borde; c.lineWidth = 1; c.stroke(); } };
  const txt = (s, x, y, px, peso, color) => { pon(px, peso); c.fillStyle = color; c.fillText(s, x, y); };
  c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H);
  txt("Team Coverage", M, M + 22, 28, 700, "#0f1b33"); txt(r.titulo, M, M + 46, 18, 500, "#4b5563");
  let y = M + 64;
  const res = [["Coverage days", String(r.con.length)], ["Avg. people on coverage", num(r.gente)], ...r.prom.map((x) => [`${NOMBRE[x.k]} avg. capacity`, `${x.pct}%`, `${num(x.disp)} of ${x.total} · +${num(x.resp)} backup`])];
  const wr = (W - 2 * M - (porFila - 1) * G) / porFila, y0 = y;
  res.forEach(([k, v, nota], i) => { const x = M + (i % porFila) * (wr + G), y = y0 + Math.floor(i / porFila) * (altoRes + G); caja(x, y, wr, altoRes, "#f1f5fb"); txt(k, x + 14, y + 24, 12, 500, "#4b5563"); txt(v, x + 14, y + 50, 19, 700, "#0f1b33"); if (nota) txt(nota, x + 14, y + 71, 12, 400, "#4b5563"); });
  y = y0 + altoRes + 24 + (filasRes - 1) * (altoRes + G);
  for (const l of lb) { txt(l, M, y, 14, 600, r.bajos.length ? "#b91c1c" : "#166534"); y += 20; }
  y += 12;
  DIAS.forEach((d, i) => txt(d, M + i * (ancho + G) + 4, y, 13, 600, "#4b5563"));
  y += 12;
  for (const s of semanas) {
    for (const { d, ls } of s.dias) {
      const x = M + diaSemana(d.day) * (ancho + G);
      caja(x, y, ancho, s.h, d.baja.length ? "#fef2f2" : d.hay ? "#ffffff" : "#f3f4f6", d.baja.length ? "#fca5a5" : "#d5dce7");
      txt(en(d.day, { month: "short", day: "numeric" }), x + 12, y + 24, 15, 700, "#0f1b33");
      if (d.feriado) { pon(11, 600); const w = c.measureText("Bolivia holiday").width; txt("Bolivia holiday", x + ancho - 12 - w, y + 23, 11, 600, "#6d28d9"); }
      let yy = y + 32;
      for (const l of ls) { yy += l.px + 5; txt(l.l, x + 12, yy, l.px, l.peso, l.color); }
    }
    y += s.h + G;
  }
  LEYENDA.forEach((l, i) => txt(l, M, y + 18 + i * 18, 12, 400, "#6b7280"));
  return new Promise((ok, no) => lienzo.toBlob((b) => (b ? ok(b) : no(new Error("png"))), "image/png"));
}
