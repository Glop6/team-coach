// =====================================================================
//  TEAM COACH · Edge Function "coach"
//  Acciones:
//    analyze        (admin o el lead que subió la reunión) → analiza la transcripción
//                   Cambio 44: modos 1:1 / grupal, máximo 5 tareas, aprende del líder (ai_feedback)
//                   y respeta los topes de gasto de perf.app_settings.ai_limits (registra en perf.ai_usage)
//                   Cambio 44b: prep, recommend y translate usan los mismos topes (claudeConTope)
//                   Cambio 50: ideas e idea_solutions también
//                   Cambio 45: regla de nombres (otros grupos e invitados) y aviso de transcript equivocado
//                   Cambio 46: owner de otro grupo = esa persona; aviso también si la mayoría que habla no es del equipo
//    prep           (admin / lead) → prepara la próxima reunión con alguien
//                   Cambio 48: 1:1 como team coach (ventana desde el último 1:1, foto del mes sin IA,
//                   fuentes citadas y validadas, salida corta)
//                   Cambio 59: suma los tips compartidos y los pedidos del cliente atendidos a "lo que hizo bien"
//    prep_grupal    (admin / lead de ese grupo) → Cambio 56: prepara la reunión de un grupo; Leads sync y Team meeting, solo admin
//    ideas          (admin)  → nuevas ideas / métodos para una persona
//    idea_solutions (todos)  → soluciones para un problema/idea del banco
//    recommend      (admin o quien subió la reunión) → recomendaciones de liderazgo
//    notify         (lead)   → avisa a Gus por correo que hay puntos por revisar
//    create_user    (admin)  → crea el login de un colaborador
//    reset_password (admin)  → cambia la contraseña de un colaborador
//    create_users   (admin)  → crea en lote los logins del equipo (rol "member", deben cambiar la contraseña al entrar)
//    reset_passwords (admin) → Cambio 31: contraseñas nuevas en lote para personas del equipo (rol "member"),
//                              con cambio obligatorio al entrar
//    set_access     (admin)  → desactiva o reactiva el login de alguien (por ejemplo, cuando sale de la empresa).
//                              Cambio 54: también cierra sus sesiones y borra sus avisos (SQL 37)
//    translate      (todos)  → traduce al inglés textos que el usuario ya ve (con caché; no cambia el original)
//  Cambio 42: cualquier acción exige un perfil; una "Persona" sin ficha del equipo no puede usar ninguna.
//  Las personas del equipo (rol "member") no pueden usar ninguna acción de esta función.
//  Secretos (Edge Functions → Secrets):
//    ANTHROPIC_API_KEY   (obligatorio)
//    ANTHROPIC_MODEL     (opcional, por defecto claude-sonnet-5-5)
//    RESEND_API_KEY      (para el aviso por correo)
//    NOTIFY_EMAIL        (opcional, por defecto clopezgustavo@gmail.com)
//    APP_URL             (opcional, por defecto https://glop6.github.io/team-coach/)
// =====================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODEL = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";
const NOTIFY_EMAIL = Deno.env.get("NOTIFY_EMAIL") ?? "clopezgustavo@gmail.com";
const APP_URL = Deno.env.get("APP_URL") ?? "https://glop6.github.io/team-coach/";

const KINDS = ["fortaleza", "a mejorar", "observación", "avance", "retroceso"];
const CATEGORIES =
  "comunicación, asertividad, cómo preguntar, proactividad, autonomía, actitud, soft skills, técnico, calidad, procesos, organización, inglés, liderazgo, comunicación con cliente, crecimiento, general";

const COACH_STYLE = `Eres el copiloto de coaching de Gus, Team Lead de un equipo de operaciones (CodeRoad Internal) que trabaja con WOMS, Salesforce (SFX) y PowerApps en Site Services, Landing Pages, Postings, QA, Audits y Grooming.
Gus tiene 1:1 y reuniones mensuales con sus colaboradores (leads de grupo), que a su vez gestionan a su gente.
Reglas:
- Escribe claro, objetivo y al punto, en el idioma que se te indique. Nada de relleno.
- Basa todo en lo que se dijo; no inventes hechos. Si algo es una inferencia, dilo.
- Las sugerencias deben ser prácticas y ejecutables por un lead en el día a día: métodos concretos (p. ej. checklist de autonomía, regla "trae 2 opciones antes de preguntar", técnica SBI para feedback, DESC para asertividad, role-play, pair review, shadowing, timeboxing de 15 min antes de escalar, plantillas de pregunta, etc.), con pasos y cómo medir si funciona.
- Ten en cuenta lo que ya se probó y su resultado: no repitas lo que "no funcionó" sin cambiarlo; refuerza lo que "funcionó".
- Fechas en formato AAAA-MM-DD.`;

// Cambio 22: toda la salida de la IA en inglés, aunque las notas o la transcripción estén en español
const langRule = (_lang?: string) =>
  "OUTPUT LANGUAGE: English, always — even when the notes, comments or transcript are in Spanish. Translate names of topics and actions into natural English. Keep enum values (kind, owner, priority, outcome, status, category) exactly as defined in the schema; never translate them.";

// ---------------------------------------------------------------------
// meta (opcional, Cambio 44): recibe el uso de tokens de la llamada, para registrar el gasto.
async function callClaude(system: string, user: string, tool: Record<string, unknown>, maxTokens = 8000, model = MODEL, meta?: { usage?: any; sinPensar?: boolean }) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("Falta el secreto ANTHROPIC_API_KEY en Supabase (Edge Functions → Secrets).");
  const r = await fetch(Deno.env.get("ANTHROPIC_URL") || "https://api.anthropic.com/v1/messages", {   // ANTHROPIC_URL: solo para pruebas locales
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: system + `\n\nResponde ÚNICAMENTE llamando a la herramienta "${tool.name}", sin texto adicional.`,
      tools: [tool],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: user }],
      // Cambio 48: sin razonamiento previo cuando la tarea es solo ordenar datos ya preparados (ahorra tokens).
      // Sonnet 5.5 lo apaga con "between_tools"; otros modelos, con esfuerzo bajo.
      ...(meta?.sinPensar ? (/^claude-sonnet-5-5/.test(model) ? { thinking: { type: "between_tools" } } : { output_config: { effort: "low" } }) : {}),
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`Claude API ${r.status}: ${data?.error?.message ?? JSON.stringify(data)}`);
  if (meta) meta.usage = data.usage;
  const block = (data.content ?? []).find((c: { type: string }) => c.type === "tool_use");
  if (block) return block.input;
  // Respaldo: si respondió en texto, intentar leer el JSON
  const text = (data.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (_) { /* sigue */ } }
  throw new Error("La IA no devolvió el formato esperado. Vuelve a intentarlo.");
}

const str = { type: "string" };
const strArr = { type: "array", items: str };
const suggestionSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "Nombre corto del método o idea" },
    why: { type: "string", description: "Qué problema ataca, basado en lo observado" },
    how: { type: "string", description: "Pasos concretos para el lead (2-5 pasos, separados por saltos de línea)" },
    category: { type: "string", description: `Una de: ${CATEGORIES}` },
    resources: { type: "string", description: "Herramientas, plantillas, frases de ejemplo o cómo medir el avance" },
  },
  required: ["title", "why", "how", "category"],
};

// Recomendaciones de liderazgo para quien dirige la reunión (Cambio 12)
const coachingSchema = {
  type: "array",
  maxItems: 2,
  description: "1 o 2 recomendaciones de liderazgo (como máximo 2) para QUIEN DIRIGE la reunión (Gus o el lead que la subió): cómo acompañar, dar feedback, hacer seguimiento o destrabar a las personas mencionadas. Cortas y accionables; solo lo más importante.",
  items: {
    type: "object",
    properties: {
      title: { type: "string", description: "La recomendación en una frase (máximo 12 palabras)" },
      for_person: { type: "string", description: "Nombre de la persona a la que apunta, o 'Equipo'" },
      why: { type: "string", description: "Qué se observó que la justifica (una frase, máximo 20 palabras)" },
      first_step: { type: "string", description: "Lo primero que puede hacer esta semana (máximo 15 palabras)" },
      say_it: { type: "string", description: "Una frase de ejemplo para decirlo (máximo 20 palabras)" },
    },
    required: ["title", "for_person", "why", "first_step", "say_it"],
  },
};

// ---------------------------------------------------------------------
type DB = ReturnType<typeof createClient>;

async function roster(db: DB) {
  const { data: groups } = await db.from("groups").select("id,name,team");
  const { data: people } = await db.from("people").select("id,full_name,nickname,title,focus,group_id,is_lead,status,notes");
  const { data: gl } = await db.from("group_leads").select("person_id");
  const leads = new Set([...(gl ?? []).map((x: any) => x.person_id), ...(people ?? []).filter((p: any) => p.is_lead).map((p: any) => p.id)]);
  (people ?? []).forEach((p: any) => (p.is_lead = leads.has(p.id)));
  const gname = new Map((groups ?? []).map((g: any) => [g.id, g.name]));
  const lines = (people ?? []).map((p: any) =>
    `${p.id} | ${p.full_name}${p.nickname ? ` ("${p.nickname}")` : ""} | grupo: ${gname.get(p.group_id) ?? "—"}${p.is_lead ? " | LEAD" : ""}${p.status !== "activo" ? ` | ${p.status}` : ""}${p.focus ? ` | foco: ${p.focus}` : ""}`
  );
  return { people: people ?? [], groups: groups ?? [], text: lines.join("\n") };
}

// Cambio 62: las notas y tareas privadas nunca entran a la IA, tampoco con la sesión del admin: lo que se genera
// lo leen el líder y el co-líder de la persona.
async function personContext(db: DB, personIds: string[], opts: { insights?: number } = {}) {
  if (!personIds.length) return "";
  const [{ data: people }, { data: ins }, { data: sug }, { data: act }] = await Promise.all([
    db.from("people").select("id,full_name").in("id", personIds),
    db.from("insights").select("person_id,kind,category,body,created_at").in("person_id", personIds).eq("private", false)
      .order("created_at", { ascending: false }).limit((opts.insights ?? 6) * personIds.length),
    db.from("suggestions").select("id,person_id,title,status,outcome,how,updated_at").in("person_id", personIds)
      .neq("status", "descartada"),
    db.from("actions").select("person_id,body,status,due_date").in("person_id", personIds).eq("private", false)
      .in("status", ["pendiente", "en curso", "pausado"]),
  ]);
  const sugIds = (sug ?? []).map((s: any) => s.id);
  const { data: upd } = sugIds.length
    ? await db.from("suggestion_updates").select("suggestion_id,outcome,comment,created_at")
        .in("suggestion_id", sugIds).order("created_at", { ascending: false })
    : { data: [] as any[] };
  const out: string[] = [];
  for (const p of people ?? []) {
    const lim = opts.insights ?? 6;
    const i = (ins ?? []).filter((x: any) => x.person_id === p.id).slice(0, lim);
    const s = (sug ?? []).filter((x: any) => x.person_id === p.id);
    const a = (act ?? []).filter((x: any) => x.person_id === p.id);
    if (!i.length && !s.length && !a.length) continue;
    out.push(`## ${p.full_name} (${p.id})`);
    i.forEach((x: any) => out.push(`- [${diaBo(x.created_at)}] ${x.kind}${x.category ? `/${x.category}` : ""}: ${x.body}`));
    s.forEach((x: any) => {
      const u = (upd ?? []).filter((y: any) => y.suggestion_id === x.id).slice(0, 2)
        .map((y: any) => `${y.outcome ?? ""} ${y.comment ?? ""}`.trim()).filter(Boolean).join(" · ");
      out.push(`- Sugerencia ${x.id} "${x.title}" → estado: ${x.status}${x.outcome ? `, resultado: ${x.outcome}` : ""}${u ? `, reportes: ${u}` : ""}`);
    });
    a.forEach((x: any) => out.push(`- Pendiente abierto: ${x.body} (${x.status}${x.due_date ? `, vence ${x.due_date}` : ""})`));
  }
  return out.join("\n");
}

// Reuniones anteriores que quien pide puede conocer (solo resumen y temas)
type Who = { userId: string; myPid: string | null; isAdmin: boolean };
async function prevMeetings(admin: DB, personId: string, who: Who, excludeId?: string, limit = 4) {
  const { data } = await admin.from("meetings").select("id,meeting_date,kind,summary,analysis,created_by,shared_with_lead,status")
    .eq("person_id", personId).not("summary", "is", null).order("meeting_date", { ascending: false }).limit(20);
  return (data ?? []).filter((m: any) => m.id !== excludeId && (
    who.isAdmin || m.created_by === who.userId ||
    (m.shared_with_lead && m.status === "aplicado" && personId === who.myPid)
  )).slice(0, limit);
}

// ---------------------------------------------------------------------
// Cambio 44: análisis de reuniones con criterio.
//  · Dos modos: 1:1 (kind "1-1") y grupal (el resto).
//  · Marco de coaching: KPIs del rol (casos, horas, QA de perf) y goals de Bamboo.
//  · Reglas de extracción estrictas; como mucho 5 tareas, 3 alertas y 1 kudos por persona
//    (el servidor también lo corta).
//  · Aprende del líder: ejemplos recientes de lo que aceptó y rechazó (tabla ai_feedback).
//  · Respeta los topes de gasto de IA de perf.app_settings.ai_limits, como ai-proxy.
// ---------------------------------------------------------------------
const KUDOS_CATS = ["Cliente feliz", "Trabajo en equipo", "Calidad", "Iniciativa", "Ayudó a otros", "Logro", "Otro"];
const OMIT_REASONS = ["resuelto en la llamada", "mención sin pedido", "duda sin dueño", "agradecimiento", "fuera de foco", "ya estaba pendiente"];
// Dólares por millón de tokens (entrada, salida). Modelo desconocido → precio alto, para no pasarse del tope.
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};
const costo = (model: string, entrada: number, salida: number) => {
  const p = PRICES[model] ?? { input: 5, output: 25 };
  return (entrada * p.input + salida * p.output) / 1e6;
};
const LIMITES_POR_DEFECTO = { dia_total_usd: 1, mes_total_usd: 10, dia_persona_usd: 0.25, mes_persona_usd: 2, llamadas_dia_persona: 150 };

// Revisa los topes antes de llamar (gastado + peor caso). Devuelve la ficha de perf de quien pide, para registrar el gasto.
async function topeIA(admin: DB, who: Who, peor: number): Promise<string | null> {
  const perf = (admin as any).schema("perf");
  const filtro = who.myPid ? `tc_user_id.eq.${who.userId},tc_person_id.eq.${who.myPid}` : `tc_user_id.eq.${who.userId}`;
  const { data: personas } = await perf.from("people").select("id").or(filtro).limit(1);
  const personId: string | null = personas?.[0]?.id ?? null;
  const { data: aj } = await perf.from("app_settings").select("value").eq("key", "ai_limits").maybeSingle();
  const lim = { ...LIMITES_POR_DEFECTO, ...(aj?.value ?? {}) };
  const { data: g, error } = await perf.rpc("ai_gasto", { p_person: personId }).single();
  if (error || !g) throw new Error("No se pudo revisar el gasto de IA: " + (error?.message ?? "sin datos"));
  const pasa = (gastado: unknown, tope: unknown) => Number(gastado) + peor <= Number(tope);
  if (!pasa(g.hoy_total, lim.dia_total_usd)) throw new Error("Se llegó al tope diario de gasto de IA del equipo. Intenta mañana.");
  if (!pasa(g.mes_total, lim.mes_total_usd)) throw new Error("Se llegó al tope mensual de gasto de IA del equipo.");
  if (!who.isAdmin) {
    if (Number(g.llamadas_hoy_persona) >= Number(lim.llamadas_dia_persona)) throw new Error("Llegaste al tope diario de usos de IA. Intenta mañana.");
    if (!pasa(g.hoy_persona, lim.dia_persona_usd)) throw new Error("Llegaste a tu tope diario de gasto de IA. Intenta mañana.");
    if (!pasa(g.mes_persona, lim.mes_persona_usd)) throw new Error("Llegaste a tu tope mensual de gasto de IA.");
  }
  return personId;
}

// Cambio 44b: llamada a la IA con los topes de gasto (antes) y el registro en perf.ai_usage (después, aunque falle el formato).
// La usan todas las acciones con IA (Cambio 50: también ideas e idea_solutions). callClaude no se llama desde ningún otro lado.
async function claudeConTope(admin: DB, who: Who, feature: string, system: string, user: string, tool: Record<string, unknown>, maxTokens: number, model = MODEL, meta: { usage?: any; sinPensar?: boolean } = {}) {
  const peor = costo(model, Math.ceil((system.length + user.length + JSON.stringify(tool).length) / 3), maxTokens);
  const perfPid = await topeIA(admin, who, peor);
  try {
    return await callClaude(system, user, tool, maxTokens, model, meta);
  } finally {
    if (meta.usage) {
      const entrada = meta.usage.input_tokens ?? 0, salida = meta.usage.output_tokens ?? 0;
      await (admin as any).schema("perf").from("ai_usage").insert({
        person_id: perfPid, feature, model, input_tokens: entrada, output_tokens: salida, cost_usd: costo(model, entrada, salida),
      }).then(() => {}, () => {});
    }
  }
}

// KPIs del rol (perf): casos, horas y QA del mes pasado y del actual. Se lee con los permisos de quien pide.
async function kpiContext(db: DB, people: any[]): Promise<string> {
  if (!people.length) return "";
  try {
    const pf = (db as any).schema("perf");
    const d = new Date(Date.now() - 4 * 3600000);
    const desde = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
    const mesActual = d.toISOString().slice(0, 7);
    const { data: pp } = await pf.from("people").select("id,tc_person_id").in("tc_person_id", people.map((p) => p.id));
    const perfIds = (pp ?? []).map((x: any) => x.id);
    if (!perfIds.length) return "";
    const [{ data: cs }, { data: qa }] = await Promise.all([
      pf.rpc("resumen_casos", { p_desde: desde }).in("person_id", perfIds),
      pf.rpc("resumen_qa", { p_desde: desde }).in("person_id", perfIds),
    ]);
    const out: string[] = [];
    for (const p of people) {
      const pid = (pp ?? []).find((x: any) => x.tc_person_id === p.id)?.id;
      if (!pid) continue;
      const meses = [...new Set([...(cs ?? []), ...(qa ?? [])].filter((x: any) => x.person_id === pid).map((x: any) => x.mes))].sort();
      const partes = meses.map((mes) => {
        const c = (cs ?? []).filter((x: any) => x.person_id === pid && x.mes === mes);
        const q = (qa ?? []).find((x: any) => x.person_id === pid && x.mes === mes);
        const casos = c.reduce((a: number, x: any) => a + Number(x.casos), 0);
        const horas = c.reduce((a: number, x: any) => a + Number(x.loe_min), 0) / 60;
        const qaTxt = q && q.total ? `, QA ${q.total} revisiones / ${q.errores} errores (${((100 * q.errores) / q.total).toFixed(1)}%)` : "";
        return `${mes}${mes === mesActual ? " (en curso)" : ""}: ${casos} casos, ${horas.toFixed(1)} h${qaTxt}`;
      });
      if (partes.length) out.push(`- ${p.full_name}: ${partes.join("; ")}`);
    }
    return out.join("\n");
  } catch (_) { return ""; }
}

// Goals de Bamboo en curso. La IA decide si cada uno es de performance o de desarrollo personal.
async function goalsContext(db: DB, people: any[]): Promise<string> {
  const conB = people.filter((p) => p.bamboo_id);
  if (!conB.length) return "";
  try {
    const { data } = await db.from("bamboo_goals").select("bamboo_id,title,pct,due,overdue")
      .in("bamboo_id", conB.map((p) => p.bamboo_id)).eq("state", "en_progreso");
    return (data ?? []).map((g: any) => {
      const p = conB.find((x) => x.bamboo_id === g.bamboo_id);
      return `- ${p?.full_name}: "${g.title}" (${Math.round(Number(g.pct))}%${g.overdue ? ", VENCIDO" : g.due ? `, vence ${g.due}` : ""})`;
    }).join("\n");
  } catch (_) { return ""; }
}

// Criterio de este líder: lo último que aceptó, editó, rechazó o agregó a mano.
async function criterioLider(admin: DB, leaderId: string | null): Promise<string> {
  if (!leaderId) return "";
  const { data, error } = await admin.from("ai_feedback").select("item_type,origin,accepted,edited,body,original,scope")
    .eq("leader_id", leaderId).order("created_at", { ascending: false }).limit(120);
  if (error || !data?.length) return "";
  const fmt = (x: any) => `- [${x.item_type}${x.scope ? `, ${x.scope}` : ""}] ${x.edited && x.original ? `"${x.original}" → lo dejó como "${x.body}"` : `"${x.body}"`}`;
  const acc = data.filter((x: any) => x.origin === "ia" && x.accepted).slice(0, 8);
  const rej = data.filter((x: any) => x.origin === "ia" && !x.accepted && x.item_type !== "kudos").slice(0, 8);
  const add = data.filter((x: any) => x.origin === "lider").slice(0, 5);
  const out: string[] = [];
  if (acc.length) out.push("ACEPTÓ (este tipo de punto sí le sirve):", ...acc.map(fmt));
  if (rej.length) out.push("RECHAZÓ (no propongas puntos parecidos):", ...rej.map(fmt));
  if (add.length) out.push("AGREGÓ A MANO (la IA no los detectó; busca pedidos parecidos):", ...add.map(fmt));
  return out.join("\n");
}

// Calendario de las próximas 2 semanas (hora de Bolivia), para que "el viernes" o "antes del miércoles" den la fecha correcta
function calendario(): string {
  const dias = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const base = new Date(Date.now() - 4 * 3600000);
  const out: string[] = [];
  for (let i = 0; i < 15; i++) {
    const d = new Date(base.getTime() + i * 86400000);
    out.push(`${dias[d.getUTCDay()]} ${d.toISOString().slice(0, 10)}${i === 0 ? " (hoy)" : ""}`);
  }
  return out.join(", ");
}

const REGLAS_TAREAS = `CÓMO DECIDIR QUÉ ES UNA TAREA (next_steps). Criterio estricto y objetivo. Ante la duda, NO la incluyas: menos es mejor.
Es tarea SOLO si hay un pedido o un compromiso de acción concreto, con alguien que la hace:
- Alguien se compromete a hacer algo ("I'll send it tomorrow", "lo reviso el viernes").
- El líder le pide una acción concreta a una persona o al equipo. Esto INCLUYE pedir que se cumpla una regla que ya existe (p. ej. "please log your PowerApps / Studio time in Smartsheet every day"): va como tarea de equipo, o individual si se lo pide a una sola persona.
NO es tarea (no la pongas en next_steps; si quieres, anótala en omitted):
- Lo que se resolvió durante la llamada (se respondió la duda o se decidió y no queda nada por hacer): va SOLO en el resumen.
- Una mención pasajera de una regla o proceso, sin pedido de acción.
- Una duda o pregunta sin respuesta que nadie se llevó. Solo entra si alguien quedó claramente a cargo de averiguarla.
- Agradecimientos, elogios, saludos y comentarios de contexto.
- Un pendiente que ya está abierto en el CONTEXTO, salvo que cambie la fecha o el alcance.
Máximo 5 tareas: si hay más candidatas, quédate con las de mayor impacto. Cada tarea: empieza con un verbo, es una sola acción, tiene responsable, fecha (la que se mencionó o se deduce sin duda; si no, null), prioridad y alcance (equipo o individual).`;

// Cambio 45: regla de nombres. Antes el modelo descartaba las tareas de quien no era del grupo de la reunión.
// En una reunión real se suma gente de otros grupos, invitados o alguien del cliente, y lo acordado no se debe perder:
//  · tareas de equipo: siempre;
//  · persona del roster de otro grupo: la tarea se crea y se le asigna a ella;
//  · persona que no está en el roster: tarea para el líder con el nombre en guest_name (el servidor la deja sin marcar).
// El aviso de transcript equivocado lo calcula el servidor (avisoTranscript), no el modelo.
const REGLA_NOMBRES = `QUIÉN HACE CADA TAREA (regla de nombres). Nunca descartes una tarea solo porque la persona no es del grupo de la reunión o no está en el roster:
- Tareas de equipo (p. ej. "registren el tiempo en Smartsheet"): créalas siempre, aunque no reconozcas los nombres de quienes hablan.
- Persona del ROSTER, aunque sea de otro grupo: crea la tarea con su person_id, person_name y owner "persona".
- Persona que NO está en el roster (invitado, alguien del cliente, otra empresa): crea la tarea con person_id null, owner "lead" y su nombre en guest_name (p. ej. "Mark, client"). El líder decide si la guarda.
- Las demás reglas no cambian: máximo 5 tareas, sin agradecimientos ni lo que se resolvió en la llamada.`;

const MARCO_COACHING = `MARCO DE COACHING
- KPIs del rol: casos, horas y QA (ver RENDIMIENTO).
- Goals individuales (ver GOALS DE BAMBOO), de dos tipos: performance (brechas de conocimiento, inglés, herramientas) y desarrollo personal (comunicación, organización, etc.).
- Si una tarea apoya un KPI o un goal de la lista, indícalo en link. No inventes goals; si no hay relación clara, link = null.`;

// Cambio 45/46: aviso de posible transcript equivocado. No bloquea nada: solo deja las tareas sin marcar.
//  · "nadie":   no aparece nadie del 1:1 o del grupo (nombre, apellido o apodo de 3+ letras, sin tildes).
//  · "mayoria": de quienes hablan (líneas "Nombre: …", con o sin hora), más de la mitad no son del equipo.
//               Solo se mira si hay 2 o más hablantes distintos. Un nombre que no se reconoce cuenta como de fuera.
const normTx = (x: string) => ` ${String(x ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
const clavesDe = (p: any) => [...String(p.full_name ?? "").split(/\s+/), p.nickname ?? ""].map((w) => normTx(w).trim()).filter((w) => w.length >= 3);
function hablantes(texto: string): string[] {
  const out = new Set<string>();
  for (const linea of String(texto ?? "").split("\n")) {
    const mm = linea.match(/^\s*(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*[-–]?\s*)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ.'()\- ]{1,40}?)\s*:\s/);
    if (mm && mm[1].trim().split(/\s+/).length <= 5) out.add(mm[1].trim());
  }
  return [...out];
}
function avisoTranscript(texto: string, foco: any[], equipo: any[]): false | "nadie" | "mayoria" {
  const t = normTx(texto);
  const aparece = (p: any) => clavesDe(p).some((w) => t.includes(` ${w} `));
  if (foco.length && !foco.some(aparece)) return "nadie";
  const hs = hablantes(texto);
  if (hs.length >= 2) {
    const deEquipo = hs.filter((h) => { const n = normTx(h); return equipo.some((p) => clavesDe(p).some((w) => n.includes(` ${w} `))); }).length;
    if (hs.length - deEquipo > hs.length / 2) return "mayoria";
  }
  return false;
}

async function analyze(db: DB, admin: DB, meetingId: string, who: Who) {
  const { userId, isAdmin } = who;
  const { data: m, error } = await db.from("meetings").select("*").eq("id", meetingId).single();
  if (error || !m) throw new Error("Reunión no encontrada.");
  if (!isAdmin && m.created_by !== userId) throw new Error("Solo puedes analizar reuniones que subiste tú.");
  if (!m.transcript || m.transcript.trim().length < 20) throw new Error("La reunión no tiene transcripción o notas.");
  const modo = m.kind === "1-1" ? "1:1" : "grupal";

  // El roster completo (solo nombres y grupos) se lee con permisos de servicio
  // para que la IA reconozca a cualquier persona mencionada, aunque el lead no la vea.
  const r = await roster(admin);
  const { data: creator } = m.created_by
    ? await admin.from("profiles").select("role,person_id").eq("id", m.created_by).single()
    : { data: null as any };
  const uploader: any = creator?.role === "lead" ? r.people.find((p: any) => p.id === creator.person_id) : null;
  const withP: any = r.people.find((p: any) => p.id === m.person_id);
  // 1:1 → la persona. Grupal → el grupo de la persona (si es lead) o el de quien la subió.
  let ids: string[] = withP ? [withP.id] : [];
  if (modo === "grupal") {
    const gid = withP?.is_lead && withP.group_id ? withP.group_id : uploader?.group_id;
    if (gid) ids = [...new Set([...ids, ...r.people.filter((p: any) => p.group_id === gid && p.status === "activo").map((p: any) => p.id)])];
  }
  // Datos de las personas con los permisos de quien pide (lo que no ve, no entra)
  const { data: foco } = ids.length ? await db.from("people").select("id,full_name,bamboo_id").in("id", ids) : { data: [] as any[] };
  const [ctx, kpis, goals, criterio] = await Promise.all([
    personContext(db, ids, { insights: 2 }),
    kpiContext(db, foco ?? []),
    goalsContext(db, foco ?? []),
    criterioLider(admin, m.created_by),
  ]);
  const prev = m.person_id ? await prevMeetings(admin, m.person_id, who, m.id, 2) : [];

  const tool = {
    name: "registrar_reunion",
    description: "Registra el resultado de la reunión.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "3 a 4 frases (máximo 70 palabras): de qué se habló, qué se decidió y qué quedó resuelto en la llamada. Sin comentarios sobre otros leads." },
        next_steps: {
          type: "array",
          maxItems: 5,
          description: "Máximo 5. Solo pedidos o compromisos de acción concretos (ver reglas). Puede ir vacío.",
          items: {
            type: "object",
            properties: {
              body: { type: "string", description: "Acción concreta, empieza con verbo, máximo 15 palabras" },
              scope: { type: "string", enum: ["equipo", "individual"], description: "equipo: se le pide a todo el equipo; individual: a una persona" },
              person_id: { type: ["string", "null"], description: "Individual: id EXACTO del roster de quien la hace o sobre quien es (aunque sea de otro grupo). Equipo o persona fuera del roster: null" },
              person_name: { type: ["string", "null"], description: "Nombre del roster de person_id; null si person_id es null" },
              guest_name: { type: ["string", "null"], description: "Solo si quien hace la tarea NO está en el roster (invitado, cliente): su nombre y de dónde es, p. ej. 'Mark, client'. Si no, null" },
              owner: { type: "string", enum: ["equipo", "lead", "persona", "gus"], description: "Responsable. 'equipo': todo el equipo (solo con scope equipo). 'persona': la propia persona de person_id. 'lead': el líder que dirige la reunión. 'gus': solo si Gus se comprometió." },
              due_date: { type: ["string", "null"], description: "AAAA-MM-DD solo si se mencionó o se deduce sin duda (p. ej. 'el viernes'); si no, null" },
              priority: { type: "string", enum: ["alta", "media", "baja"], description: "alta: urgente o con impacto en cliente/calidad/personas; media: importante sin urgencia; baja: mejora o seguimiento suave" },
              link: { type: ["string", "null"], description: "KPI o goal al que apunta: 'KPI: Cases', 'KPI: Hours', 'KPI: QA', 'Goal (performance): <título>' o 'Goal (development): <título>'. null si no aplica." },
              evidence: { type: "string", description: "Paráfrasis breve (máx. 15 palabras) del momento en que se pidió o se comprometió" },
            },
            required: ["body", "scope", "person_id", "person_name", "guest_name", "owner", "due_date", "priority", "link", "evidence"],
          },
        },
        alerts: { type: "array", maxItems: 3, items: str, description: "Solo riesgos reales (cliente, calidad, plazos, salud o permanencia de una persona). Máximo 3. Vacío si no hay." },
        kudos_suggestions: {
          type: "array",
          description: "Opcional. Como máximo uno por persona, solo por un logro concreto que se mencionó (no por agradecimientos de cortesía).",
          items: {
            type: "object",
            properties: {
              person_id: { type: ["string", "null"], description: "id EXACTO del roster" },
              name: str,
              category: { type: "string", enum: KUDOS_CATS },
              note: { type: "string", description: "Una frase: qué logró, concreto" },
            },
            required: ["person_id", "name", "category", "note"],
          },
        },
        suggestion_updates: {
          type: "array",
          description: "Solo si en la reunión se reportó cómo fue alguna sugerencia EXISTENTE del contexto.",
          items: {
            type: "object",
            properties: { suggestion_id: str, outcome: { type: "string", enum: ["funcionó", "parcial", "no funcionó"] }, comment: str },
            required: ["suggestion_id", "outcome", "comment"],
          },
        },
        omitted: {
          type: "array",
          maxItems: 6,
          description: "Candidatas que descartaste como tarea, para que el líder las vea si quiere (máximo 6, las más dudosas).",
          items: {
            type: "object",
            properties: { text: { type: "string", description: "Máximo 15 palabras" }, reason: { type: "string", enum: OMIT_REASONS } },
            required: ["text", "reason"],
          },
        },
        coaching: coachingSchema,
      },
      required: ["summary", "next_steps", "alerts", "kudos_suggestions", "suggestion_updates", "omitted", "coaching"],
    },
  };

  const foco1 = modo === "1:1"
    ? `MODO 1:1 con ${withP?.full_name ?? "—"}. Enfócate en esa persona: sus tareas, las del líder sobre ella y su desarrollo (KPIs y goals). Las tareas de otras personas (de otro grupo o invitados) también entran si son un pedido o compromiso concreto (ver regla de nombres).`
    : `MODO GRUPAL${withP ? ` (equipo de ${withP.full_name})` : ""}. Separa tareas de equipo (scope equipo, person_id null, owner equipo o lead) de tareas individuales (scope individual, con person_id). Usa KPIs y goals solo cuando una tarea apunta claramente a uno.`;

  const user = `REUNIÓN del ${m.meeting_date}. ${foco1}${uploader ? `\nLa dirigió el lead ${uploader.full_name}.` : "\nLa dirigió Gus."}
${langRule("auto")}
CALENDARIO: ${calendario()}. Usa estas fechas para "el viernes", "antes del miércoles", "desde el lunes", etc. ("antes del X" = a más tardar ese día X: "antes del viernes" es ese viernes).

ROSTER (id | nombre | grupo):
${r.text}

REUNIONES ANTERIORES CON ESTA PERSONA (resumen):
${(prev ?? []).map((p: any) => `- ${p.meeting_date}: ${p.summary}`).join("\n") || "—"}

CONTEXTO (sugerencias y su resultado, pendientes abiertos):
${ctx || "—"}

RENDIMIENTO (KPIs del rol):
${kpis || "—"}

GOALS DE BAMBOO EN CURSO:
${goals || "—"}

${REGLAS_TAREAS}

${REGLA_NOMBRES}

${MARCO_COACHING}

ALERTAS: solo riesgos reales; máximo 3; si no hay, vacío.
KUDOS: opcionales; como máximo uno por persona y solo por un logro concreto.
${criterio ? `\nCRITERIO DE ESTE LÍDER (sus decisiones recientes sobre sugerencias de la IA; ajústate a ellas):\n${criterio}\n` : ""}
TRANSCRIPCIÓN / NOTAS (puede estar en español o inglés, con apodos y errores de transcripción):
"""
${m.transcript.slice(0, 120000)}
"""

Analiza y registra. Identifica a cada persona con el roster (los apodos cuentan), sea del grupo que sea. Si una persona no está en el roster, deja person_id en null y usa guest_name.`;

  const MAX_OUT = 4000;
  const sistema = COACH_STYLE;
  const meta: { usage?: any } = {};
  const raw: any = await claudeConTope(admin, who, "meeting_analyze", sistema, user, tool, MAX_OUT, MODEL, meta);
  const entrada = meta.usage?.input_tokens ?? 0, salida = meta.usage?.output_tokens ?? 0;

  // Cambio 45/46: aviso de transcript equivocado (ver avisoTranscript). Con el aviso, todas las tareas van sin marcar.
  // Foco: la persona del 1:1 o la gente del grupo (sin quien dirige). Equipo: el grupo de la reunión, la persona y quien dirige.
  const quienDirige = uploader?.id ?? null;
  const focoIds = modo === "1:1" ? (withP ? [withP.id] : []) : ids.filter((id) => id !== quienDirige);
  const grupoReunion = withP?.group_id ?? uploader?.group_id ?? null;
  const equipoIds = new Set([...r.people.filter((p: any) => grupoReunion && p.group_id === grupoReunion).map((p: any) => p.id), ...ids, ...(quienDirige ? [quienDirige] : [])]);
  const transcript_warning = avisoTranscript(m.transcript, r.people.filter((p: any) => focoIds.includes(p.id)), equipoIds.size ? r.people.filter((p: any) => equipoIds.has(p.id)) : r.people);   // Cambio 56: Leads sync y Team meeting no son de un grupo

  // El servidor también aplica los máximos, aunque el modelo no los respete
  const enRoster = (id: unknown) => (typeof id === "string" && r.people.some((p: any) => p.id === id) ? id : null);
  const vistos = new Set<string>();
  const analysis = {
    version: 2,
    mode: modo,
    transcript_warning,
    summary: String(raw.summary ?? "").trim(),
    next_steps: (Array.isArray(raw.next_steps) ? raw.next_steps : []).filter((a: any) => a?.body?.trim()).slice(0, 5).map((a: any) => {
      const scope = a.scope === "equipo" ? "equipo" : "individual";
      const person_id = scope === "equipo" ? null : enRoster(a.person_id);
      let owner = ["equipo", "lead", "persona", "gus"].includes(a.owner) ? a.owner : "lead";
      if (owner === "equipo" && scope !== "equipo") owner = person_id ? "persona" : "lead";
      if (owner === "persona" && !person_id) owner = "lead";
      // Cambio 46: persona de otro grupo → es su tarea (aunque sea líder de su grupo), salvo que Gus se la haya llevado
      if (person_id && !equipoIds.has(person_id) && owner !== "gus") owner = "persona";
      // Persona fuera de Team Coach: tarea del líder con el nombre entre paréntesis, sin marcar
      const guest = !person_id && scope === "individual" && a.guest_name ? String(a.guest_name).trim() : "";
      let body = String(a.body).trim();
      if (guest) { owner = "lead"; if (!body.toLowerCase().includes(guest.toLowerCase())) body = `${body} (${guest})`; }
      return {
        body, scope, person_id, owner,
        person_name: person_id ? r.people.find((p: any) => p.id === person_id)?.full_name ?? null : null,
        guest_name: guest || null,
        unchecked: !!guest || !!transcript_warning,
        due_date: /^\d{4}-\d{2}-\d{2}$/.test(a.due_date ?? "") ? a.due_date : null,
        priority: ["alta", "media", "baja"].includes(a.priority) ? a.priority : "media",
        link: a.link ? String(a.link).trim() : null,
        evidence: a.evidence ? String(a.evidence) : null,
      };
    }),
    alerts: (Array.isArray(raw.alerts) ? raw.alerts : []).map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 3),
    kudos_suggestions: (Array.isArray(raw.kudos_suggestions) ? raw.kudos_suggestions : []).map((k: any) => ({
      person_id: enRoster(k.person_id), name: String(k.name ?? ""), category: KUDOS_CATS.includes(k.category) ? k.category : "Logro", note: String(k.note ?? "").trim(),
    })).filter((k: any) => {
      const clave = k.person_id ?? k.name.toLowerCase();
      if (!k.note || !clave || vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    }),
    suggestion_updates: Array.isArray(raw.suggestion_updates) ? raw.suggestion_updates : [],
    omitted: (Array.isArray(raw.omitted) ? raw.omitted : []).slice(0, 6),
    coaching: Array.isArray(raw.coaching) ? raw.coaching.slice(0, 2) : [],   // Cambio 48: máximo 2
    usage: { input_tokens: entrada, output_tokens: salida, cost_usd: Number(costo(MODEL, entrada, salida).toFixed(4)) },
  };
  const { error: upErr } = await db.from("meetings").update({ analysis, summary: analysis.summary, status: "analizado" }).eq("id", m.id);
  if (upErr) throw new Error(upErr.message);
  return { analysis };
}

// Datos de Bamboo e incidencias de la persona para la IA (Cambio 18). Si algo falta, se omite.
async function bambooContext(db: any, p: any): Promise<string> {
  const out: string[] = [];
  const hoy = new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
  const mes = hoy.slice(0, 7);
  const hace90 = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  try {
    if (p.bamboo_id) {
      const [g, d, tr, pto] = await Promise.all([
        db.from("bamboo_goals").select("title,pct,due,state,overdue,soon").eq("bamboo_id", p.bamboo_id),
        db.from("bamboo_days").select("day,hours,expected,state").eq("bamboo_id", p.bamboo_id).gte("day", mes + "-01").lte("day", hoy),
        db.from("bamboo_training").select("day,hours,name").eq("bamboo_id", p.bamboo_id).gte("day", hoy.slice(0, 4) + "-01-01"),
        db.from("bamboo_pto").select("available,total,unplanned,level").eq("bamboo_id", p.bamboo_id).maybeSingle(),
      ]);
      const dias = (d.data ?? []).filter((x: any) => x.state !== "en_plazo");
      if (dias.length) {
        const esp = dias.reduce((a: number, x: any) => a + Number(x.expected), 0);
        const cub = dias.reduce((a: number, x: any) => a + (x.state === "falta" ? 0 : x.state === "parcial" ? Math.min(Number(x.hours), Number(x.expected)) : Number(x.expected)), 0);
        const pend = dias.filter((x: any) => ["falta", "parcial"].includes(x.state)).map((x: any) => x.day.slice(8));
        const mas = dias.filter((x: any) => ["exceso", "extra"].includes(x.state)).length;
        out.push(`Horas del mes (Bamboo): ${esp ? Math.floor((100 * cub) / esp) : 100}% registrado${pend.length ? `; días pendientes: ${pend.join(", ")}` : "; sin días pendientes"}${mas ? `; ${mas} día(s) con horas de más` : ""}.`);
      }
      for (const x of (g.data ?? []).filter((x: any) => x.state === "en_progreso")) {
        out.push(`Goal "${x.title}": ${Math.round(Number(x.pct))}%${x.overdue ? ", VENCIDO" : x.soon ? `, vence pronto (${x.due})` : x.due ? `, vence ${x.due}` : ""}.`);
      }
      const h = (tr.data ?? []).reduce((a: number, x: any) => a + Number(x.hours), 0);
      if ((tr.data ?? []).length) out.push(`Training en el año: ${h}h en ${(tr.data ?? []).length} curso(s).`);
      if (pto.data) out.push(`Vacaciones: ${pto.data.unplanned} días sin planificar de ${pto.data.total}${pto.data.level === "low" ? " (muy atrasado)" : pto.data.level === "mid" ? " (algo atrasado)" : ""}.`);
    }
    const { data: inc } = await db.from("incidents").select("*")
      .eq("person_id", p.id).gte("occurred_on", hace90).order("occurred_on", { ascending: false });
    // Cambio 22: los kudos (cosas positivas) van aparte, para reconocerlos en la reunión
    const kud = (inc ?? []).filter((x: any) => !x.voided && x.kind === "kudos");
    if (kud.length) {
      out.push(`Kudos / reconocimientos (últimos 90 días): ${kud.length}.`);
      for (const x of kud.slice(0, 8)) out.push(`- ${x.occurred_on} ${x.category}${x.note ? `: ${x.note}` : ""} (de ${x.created_by_name ?? "—"})`);
    }
    const act = (inc ?? []).filter((x: any) => !x.voided && x.kind !== "kudos");
    if (act.length) {
      out.push(`Incidencias (últimos 90 días): ${act.length}.`);
      for (const x of act.slice(0, 8)) out.push(`- ${x.occurred_on} ${x.category} (${x.severity}): ${x.note || x.detail || ""}`);
    }
  } catch (_) { /* sin datos extra */ }
  return out.join("\n");
}

const SOBRIO = `ESTILO DE SALIDA (obligatorio): sobrio y al punto, para que un líder lo lea en 1 minuto.
- Frases cortas, sin relleno, sin adjetivos innecesarios, sin repetir lo mismo en varias secciones.
- Cada punto debe decir qué pasa y cómo abordarlo. Usa números concretos cuando existan (horas, %, incidencias).
- Si una sección no tiene nada útil, déjala vacía.`;

// ---------------------------------------------------------------------
// =====================================================================
// Cambio 48: preparación de 1:1 como team coach.
//  · Ventana: desde el último 1:1 de quien prepara con la persona; si no hubo, los últimos 30 días.
//    Lo anterior (hasta 6 meses) entra solo como señal de repetición (misma categoría otra vez).
//  · Foto del mes: la calcula el código (sin IA). Estado contra su propio promedio de los 3 meses
//    anteriores; la mediana del rol (o la meta de perf.app_settings "metas_rol") es solo referencia.
//    Cambio 48b: capacidad = (producción + soporte) / horas disponibles; reworks aparte (% de sus horas);
//    Cambio 61: las horas disponibles salen de perf.disponibilidad (44_capacidad_unificada.sql), la misma del dashboard;
//    Bamboo solo como cumplimiento del registro (sin estado). Si el rol no registra horas, capacidad y rework sin estado.
//  · La IA solo elige y redacta lo bueno, lo que debe mejorar, los temas recurrentes y las preguntas.
//    Cada punto cita sus fuentes; el servidor descarta los que no tienen fuente válida y las fuentes
//    ya usadas en otra sección (no inventa, no repite).
//  · Pendientes del último 1:1: del código (tareas con meeting_id de esa reunión).
// =====================================================================
const DIA_MS = 86400000;
// Cambio 60: el día en Bolivia de un momento de la base (que está en UTC)
const diaBo = (ts: string) => new Date(Date.parse(ts) - 4 * 3600000).toISOString().slice(0, 10);
const hoyBo = () => new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
const sumarDias = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * DIA_MS).toISOString().slice(0, 10);
const mesMenos = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
const finDeMes = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
/** Días hábiles (lunes a viernes) del mes, hasta "hasta" inclusive. */
function diasHabiles(ym: string, hasta: string): number {
  let n = 0;
  for (let d = ym + "-01"; d <= hasta && d.startsWith(ym); d = sumarDias(d, 1)) { const w = new Date(d + "T12:00:00Z").getUTCDay(); if (w > 0 && w < 6) n++; }
  return n;
}
// Igual que claveNombre de src/perf/equipos.js (regla de equipos: mantener las dos iguales)
const claveNombre = (s: string) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
function equipoDe(cfg: any, nombre: string): "primary" | "seo" | "cw" {
  const k = claveNombre(nombre), g = cfg?.teamGroups ?? {};
  const de = (x: any) => new Set(x ? [x.leader, ...(x.members ?? [])].filter(Boolean) : []);
  if ((cfg?.msPrimaryAlways ?? []).includes(k)) return "primary";
  if (de(g.seo).has(k)) return "seo";
  if (de(g.copywriters).has(k)) return "cw";
  return "primary";
}
const mediana = (xs: number[]) => { const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const promedio = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

async function todas(q: () => any): Promise<any[]> {   // pagina de a 1000 filas
  const out: any[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await q().range(i, i + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

type Estado = "bien" | "atencion" | "riesgo" | "sin_datos";
type Metrica = { clave: string; valor: number | null; propio: number | null; ref: number | null; ref_tipo: "mediana" | "meta" | null; estado: Estado; nota?: string };

/** Estado contra su propio promedio (Cambio 48b): una sola regla para todos los indicadores.
 *  "Peor" = cuánto empeoró respecto a su promedio: hasta 10 % bien, 10–25 % atención, más de 25 % en riesgo.
 *  Porcentajes donde menos es mejor (bugs, rework): además tiene que subir al menos 2 puntos (atención) o 4 (riesgo). */
function estadoVs(v: number, prop: number | null, menosEsMejor: boolean): { estado: Estado; nota?: string } {
  if (prop == null) return { estado: "sin_datos", nota: "sin historial de 3 meses" };
  if (!menosEsMejor) {
    if (prop <= 0) return { estado: "sin_datos", nota: "sin historial de 3 meses" };
    const peor = (prop - v) / prop;
    return { estado: peor <= 0.10 ? "bien" : peor <= 0.25 ? "atencion" : "riesgo" };
  }
  const d = v - prop, peor = prop > 0 ? d / prop : (d > 0 ? Infinity : 0);
  return { estado: d >= 4 && peor > 0.25 ? "riesgo" : d >= 2 && peor > 0.10 ? "atencion" : "bien" };
}

const MIN_HORAS_RW = 8, MIN_DIAS = 3;   // menos de esto no alcanza para calcular % de rework / casos por día y capacidad

/** Lo que la foto necesita de todo el equipo. Se carga una vez: el 1:1 la usa para una persona y la grupal (Cambio 56), para todas. */
async function baseFoto(admin: DB, hoy: string) {
  const pf = (admin as any).schema("perf");
  // El período termina el último día con datos cargados en Rendimiento (si la última subida es vieja, no castiga)
  const ultimo: string | null = await pf.from("records").select("event_date").not("event_date", "is", null).order("event_date", { ascending: false }).limit(1).maybeSingle()
    .then((r: any) => (r.data?.event_date ? new Date(Date.parse(r.data.event_date) - 4 * 3600000).toISOString().slice(0, 10) : null), () => null);
  const corte = ultimo && ultimo < hoy ? ultimo : hoy;
  const mesHoy = corte.slice(0, 7);
  const parcial = diasHabiles(mesHoy, corte) >= 5;          // con menos de 5 días hábiles se usa el mes anterior completo
  const mes = parcial ? mesHoy : mesMenos(mesHoy, 1);
  const hastaMes = parcial ? corte : finDeMes(mes);
  const previos = [1, 2, 3].map((n) => mesMenos(mes, n));
  const desde = previos[2] + "-01";
  const finDe = (m: string) => (m === mes ? hastaMes : finDeMes(m));
  const finBamboo = finDeMes(mes) < hoy ? finDeMes(mes) : hoy;

  // Personas de perf y de Team Coach (para bamboo_id y para saber quién está activo)
  const [pp, tc, cfg, metas] = await Promise.all([
    todas(() => pf.from("people").select("id,tc_person_id,full_name,active").order("id")).catch(() => [] as any[]),
    todas(() => (admin as any).from("people").select("id,bamboo_id,status").order("id")),
    pf.from("app_settings").select("value").eq("key", "team_config").maybeSingle().then((r: any) => r.data?.value ?? null, () => null),
    pf.from("app_settings").select("value").eq("key", "metas_rol").maybeSingle().then((r: any) => r.data?.value ?? null, () => null),
  ]);
  const activo = new Map(tc.map((x: any) => [x.id, x.status === "activo"]));
  const perfDe = new Map<string, string>(pp.filter((x: any) => x.tc_person_id).map((x: any) => [x.tc_person_id, x.id]));

  // Registro de Bamboo: solo para el cumplimiento (qué días faltan)
  const dias = await todas(() => (admin as any).from("bamboo_days").select("bamboo_id,day,hours,expected,state,holiday,pto,rest").gte("day", desde).lte("day", hoy).order("bamboo_id").order("day")).catch(() => [] as any[]);
  const bambooIds = new Set(dias.map((d: any) => d.bamboo_id));
  // Cambio 61: días disponibles de cada persona (sin feriados ni PTO). La regla vive en la base; aquí solo se suman.
  const { data: dd, error: eDisp } = await pf.rpc("disponibilidad", { p_desde: desde, p_hasta: finDeMes(mesHoy) });
  if (eDisp) throw new Error(/disponibilidad/.test(eDisp.message) ? "Falta correr 44_capacidad_unificada.sql en Supabase." : eDisp.message);
  const netaDe = new Map<string, number[]>((dd ?? []).filter((x: any) => x.tc_person_id).map((x: any) => [x.tc_person_id, x.neta.map(Number)]));
  const horasDia = Number(dd?.[0]?.horas_dia ?? 6.5);
  const diasDisp = (tcPid: string, ini: string, fin: string) => {
    const i = (d: string) => Math.round((Date.parse(d) - Date.parse(desde)) / DIA_MS);
    return (netaDe.get(tcPid) ?? []).slice(Math.max(0, i(ini)), i(fin) + 1).reduce((a, b) => a + b, 0);
  };
  let resumen: Promise<[any[], any[]]> | null = null;   // se pide solo si hace falta, y una sola vez
  const resumenes = () => (resumen ??= Promise.all([
    todas(() => pf.rpc("resumen_casos", { p_desde: desde }).order("person_id").order("mes").order("proyecto")),
    todas(() => pf.rpc("resumen_qa", { p_desde: desde }).order("person_id").order("mes")),
  ]));
  return { ultimo, corte, mes, parcial, hastaMes, previos, finDe, finBamboo, pp, cfg, metas, activo, perfDe, dias, bambooIds, diasDisp, horasDia, resumenes };
}

/** Foto del mes (sin IA). Se lee con la clave de servicio, pero solo devuelve números de la persona y una referencia agregada. */
async function fotoMes(admin: DB, p: any, hoy: string, base?: Awaited<ReturnType<typeof baseFoto>>) {
  const { ultimo, mes, parcial, hastaMes, previos, finDe, finBamboo, pp, cfg, metas, activo, dias, diasDisp, horasDia, resumenes } = base ?? await baseFoto(admin, hoy);
  const metricas: Metrica[] = [];
  const sinDatos = (clave: string, nota: string): Metrica => ({ clave, valor: null, propio: null, ref: null, ref_tipo: null, estado: "sin_datos", nota });
  let equipo: string | null = null, desglose: any = null;
  const yo = pp.find((x: any) => x.tc_person_id === p.id);

  if (yo) {
    equipo = equipoDe(cfg, yo.full_name);
    const [cs, qa] = await resumenes();
    // Rendimiento: producción incluye otros proyectos; soporte = SS Support; rework = Reworks, SS RW y Re-check (regla de 27_perf_horas.sql)
    const porPM = new Map<string, { casos: number; prod: number; sop: number; rw: number }>();
    for (const r of cs) {
      const k = r.person_id + "|" + r.mes, x = porPM.get(k) ?? { casos: 0, prod: 0, sop: 0, rw: 0 };
      x.casos += Number(r.casos); x.prod += Number(r.loe_produccion ?? 0) / 60; x.sop += Number(r.loe_soporte ?? 0) / 60; x.rw += Number(r.loe_rework ?? 0) / 60;
      porPM.set(k, x);
    }
    const qaPM = new Map(qa.map((r: any) => [r.person_id + "|" + r.mes, r]));
    const val = (perfId: string, tcPid: string, m: string) => {
      const c = porPM.get(perfId + "|" + m), d = diasDisp(tcPid, m + "-01", finDe(m)), disp = d * horasDia, q: any = qaPM.get(perfId + "|" + m);
      const cerradas = q ? Number(q.total) - Number(q.en_progreso) : 0;
      const total = c ? c.prod + c.sop + c.rw : 0;
      return {
        casos_dia: c && d >= MIN_DIAS ? c.casos / d : null,
        capacidad: c && total > 0 && d >= MIN_DIAS ? (100 * (c.prod + c.sop)) / disp : null,
        rework_pct: c && total >= MIN_HORAS_RW ? (100 * c.rw) / total : null,
        qa_bugs: q && cerradas >= 5 ? (100 * Number(q.errores)) / cerradas : null,
        qa_cerradas: cerradas, horas: total, c, disp,
      };
    };
    const ahora = val(yo.id, p.id, mes);
    const hist = previos.map((m) => val(yo.id, p.id, m));
    const pareja = pp.filter((x: any) => x.tc_person_id && activo.get(x.tc_person_id) && equipoDe(cfg, x.full_name) === equipo);
    const pares = pareja.map((x: any) => val(x.id, x.tc_person_id, mes));
    // ¿Su rol registra horas en Rendimiento? (alguien del mismo equipo con horas en los 4 meses)
    const rolConHoras = [mes, ...previos].some((m) => pareja.some((x: any) => { const c = porPM.get(x.id + "|" + m); return c && c.prod + c.sop + c.rw > 0; }));
    // Referencia del rol: meta cargada o mediana del mismo mes entre las personas activas del mismo equipo
    const meta = metas?.[equipo] ?? null;
    type K = "casos_dia" | "capacidad" | "rework_pct" | "qa_bugs";
    const ref = (k: K) => meta?.[k] != null ? { ref: Number(meta[k]), ref_tipo: "meta" as const }
      : (() => { const vs = pares.map((x: any) => x[k]).filter((v: any) => v != null && (k === "qa_bugs" || k === "rework_pct" || v > 0));
          return vs.length >= 3 ? { ref: r1(mediana(vs)), ref_tipo: "mediana" as const } : { ref: null, ref_tipo: null }; })();   // con menos de 3 personas no hay referencia
    const poner = (k: K, menosEsMejor: boolean, vacio: string, notaOk?: string) => {
      const v = ahora[k];
      if (v == null) { metricas.push({ ...sinDatos(k, vacio), ...ref(k) }); return; }
      const { estado, nota } = estadoVs(v, promedio(hist.map((h) => h[k])), menosEsMejor);
      metricas.push({ clave: k, valor: r1(v), propio: r1(promedio(hist.map((h) => h[k]))), ...ref(k), estado, nota: nota ?? notaOk });
    };

    poner("casos_dia", false, "sin casos en el mes");
    if (!rolConHoras) {
      // Su rol no registra horas: capacidad y rework sin estado (y nunca van a "Lo que debe mejorar")
      metricas.push(sinDatos("capacidad", "su rol no registra horas en Rendimiento"), sinDatos("rework_pct", "su rol no registra horas en Rendimiento"));
    } else {
      poner("capacidad", false, ahora.horas > 0 ? "pocos días disponibles" : "sin horas registradas en el mes");
      poner("rework_pct", true, ahora.horas > 0 ? "menos de 8 h registradas" : "sin horas registradas en el mes");
      const c = ahora.c;
      desglose = { produccion: r1(c?.prod ?? 0), soporte: r1(c?.sop ?? 0), rework: r1(c?.rw ?? 0), disponibles: r1(ahora.disp), horas_dia: horasDia };
    }
    poner("qa_bugs", true, ahora.qa_cerradas ? `solo ${ahora.qa_cerradas} revisiones cerradas` : "sin revisiones de QA", `${ahora.qa_cerradas} revisiones`);
  } else {
    for (const k of ["casos_dia", "capacidad", "rework_pct", "qa_bugs"]) metricas.push(sinDatos(k, "sin datos en Rendimiento"));
  }

  // Bamboo: solo cumplimiento del registro (la gente pone 8 h siempre; no mide trabajo). Sin estado.
  let bamboo: { faltan: string[] } | null = null;
  if (p.bamboo_id) {
    const xs = dias.filter((d: any) => d.bamboo_id === p.bamboo_id && d.day >= mes + "-01" && d.day <= finBamboo);
    if (xs.length) bamboo = { faltan: xs.filter((d: any) => d.state === "falta" || d.state === "parcial").map((d: any) => d.day) };
  }
  return { mes, parcial, hasta: hastaMes, datos_hasta: ultimo, equipo, metricas, desglose, bamboo };
}

/** Errores de QA (bugs) con su categoría, de una o varias personas. Misma regla que perf.clase_qa: Failed/Critical sin NA. */
async function bugsQaDe(admin: DB, quienes: { id: string; perf: string }[], desde: string) {
  if (!quienes.length) return [];
  const pf = (admin as any).schema("perf"), tcDe = new Map(quienes.map((x) => [x.perf, x.id]));
  const rows = await todas(() => pf.from("qa_records").select("person_id,dedup_key,qa_status,is_na,date_completed").in("person_id", quienes.map((x) => x.perf))
    .gte("date_completed", desde).in("qa_status", ["Failed", "Critical"]).order("date_completed").order("id"));
  const bugs = rows.filter((r: any) => !r.is_na);
  const keys = [...new Set(bugs.map((r: any) => r.dedup_key).filter(Boolean))];
  const cat = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 200) {
    const { data } = await pf.from("qa_categories").select("dedup_key,category").in("dedup_key", keys.slice(i, i + 200));
    (data ?? []).forEach((x: any) => cat.set(x.dedup_key, x.category));
  }
  return bugs.map((r: any) => ({ person_id: tcDe.get(r.person_id)!, dia: new Date(Date.parse(r.date_completed) - 4 * 3600000).toISOString().slice(0, 10), categoria: cat.get(r.dedup_key) ?? null, critico: r.qa_status === "Critical" }));
}
async function bugsQa(admin: DB, tcPid: string, desde: string) {
  const { data: yo } = await (admin as any).schema("perf").from("people").select("id").eq("tc_person_id", tcPid).maybeSingle();
  return yo ? await bugsQaDe(admin, [{ id: tcPid, perf: yo.id }], desde) : [];
}

const fCorta = (d: string) => d?.slice(0, 10);

// Cambio 59: tips aprobados y pedidos del cliente atendidos desde una fecha (día de Bolivia). Sin el SQL 42, nada.
async function reconocimientos(db: DB, ids: string[], desde: string) {
  const vacio = { tips: [] as { person_id: string; fecha: string; titulo: string }[], pedidos: [] as { person_id: string; fecha: string; n: number; detalle: string }[] };
  if (!ids.length) return vacio;
  try {
    const [tips, pedidos, { data: grupos }] = await Promise.all([
      todas(() => db.from("tips").select("id,person_id,titulo,aprobado_at").eq("estado", "aprobado").in("person_id", ids).gte("aprobado_at", desde + "T04:00:00Z").order("aprobado_at").order("id")),
      todas(() => db.from("pedidos").select("id,person_id,fecha,grupo").in("person_id", ids).gte("fecha", desde).order("fecha").order("id")),
      db.from("pedidos_grupos").select("id,nombre").order("id"),
    ]);
    return {
      tips: tips.map((x) => ({ person_id: x.person_id, fecha: new Date(Date.parse(x.aprobado_at) - 4 * 3600000).toISOString().slice(0, 10), titulo: x.titulo })),
      pedidos: ids.map((id) => ({ id, xs: pedidos.filter((x) => x.person_id === id) })).filter((x) => x.xs.length).map(({ id, xs }) => ({ person_id: id, fecha: xs[xs.length - 1].fecha, n: xs.length,
        detalle: (grupos ?? []).map((g: any) => [g.nombre, xs.filter((x) => x.grupo === g.id).length]).filter(([, n]: any) => n).map(([g, n]: any) => `${n} ${g}`).join(", ") })),
    };
  } catch (_) { return vacio; }
}
/** Los tips (P) y los pedidos (C) salen siempre en "bien": si la IA no los puso, los agrega el servidor. "otros" = tope de los demás puntos. */
function conLogros(bien: any[], fuentes: Record<string, { txt: string }>, otros: number): any[] {
  const es = (x: any, l: string) => x.fuentes.some((f: string) => f.startsWith(l));
  const out = [...bien.filter((x) => !es(x, "P") && !es(x, "C")).slice(0, otros), ...bien.filter((x) => es(x, "P") || es(x, "C"))];
  for (const l of ["P", "C"]) {
    const ids = Object.keys(fuentes).filter((f) => f.startsWith(l));
    if (!ids.length || out.some((x) => es(x, l))) continue;
    const txts = ids.map((f) => fuentes[f].txt.replace(/^[^:]*: /, ""));
    out.push({ texto: l === "P" ? `Shared ${ids.length === 1 ? "a tip" : ids.length + " tips"} with the team: ${txts.join("; ")}` : `Handled client requests: ${txts.join("; ")}`, fuentes: ids });
  }
  return out;
}

async function prep(db: DB, admin: DB, personId: string, who: Who, lang?: string) {
  const { data: p } = await db.from("people").select("*").eq("id", personId).single();
  if (!p) throw new Error("Persona no encontrada o sin acceso.");
  const hoy = hoyBo();

  // 1) Ventana: desde el último 1:1 que quien prepara puede ver
  const { data: reus } = await admin.from("meetings").select("id,meeting_date,kind,created_by,status")
    .eq("person_id", p.id).eq("kind", "1-1").lt("meeting_date", hoy).order("meeting_date", { ascending: false }).limit(10);
  const ultimo = (reus ?? []).find((m: any) => who.isAdmin || m.created_by === who.userId) ?? null;
  const desde: string = ultimo?.meeting_date ?? sumarDias(hoy, -30);
  const antes = sumarDias(desde, -180);
  const enVentana = (d: string | null | undefined) => !!d && d.slice(0, 10) >= desde;

  // 2) Datos (con los permisos de quien pide y sin lo privado, Cambio 62; la foto y QA con la clave de servicio, solo de esta persona)
  const [foto, incR, insR, actR, marcas, bugs, logros] = await Promise.all([
    fotoMes(admin, p, hoy).catch((e) => ({ error: String(e?.message ?? e) })),
    db.from("incidents").select("id,kind,category,severity,occurred_on,note,detail,voided").or(`person_id.eq.${p.id}${p.bamboo_id ? `,bamboo_id.eq.${p.bamboo_id}` : ""}`).gte("occurred_on", antes),
    db.from("insights").select("id,kind,category,body,created_at").eq("person_id", p.id).eq("private", false).gte("created_at", antes),
    db.from("actions").select("id,body,status,due_date,done_at,meeting_id,created_at").eq("person_id", p.id).eq("private", false),
    db.from("temas_recurrentes").select("tema,categoria,estado,created_at").eq("person_id", p.id).order("created_at", { ascending: false }).limit(20).then((r: any) => r, () => ({ data: [] })),
    bugsQa(admin, p.id, antes).catch(() => [] as any[]),
    reconocimientos(db, [p.id], desde),
  ]);
  const inc = (incR.data ?? []).filter((x: any) => !x.voided);
  const ins = insR.data ?? [];
  const acts = actR.data ?? [];
  const OPEN = ["pendiente", "en curso", "pausado"];

  // 3) Pendientes del último 1:1 (sección propia: no van a la IA)
  const delUltimo = ultimo ? acts.filter((a: any) => a.meeting_id === ultimo.id) : [];
  const pendientes = {
    reunion: ultimo?.meeting_date ?? null,
    cerradas: delUltimo.filter((a: any) => a.status === "hecho").map((a: any) => ({ id: a.id, body: a.body, done_at: a.done_at ? diaBo(a.done_at) : null })),
    abiertas: delUltimo.filter((a: any) => OPEN.includes(a.status)).map((a: any) => ({ id: a.id, body: a.body, due_date: a.due_date, vencida: !!a.due_date && a.due_date < hoy })),
  };
  const yaEnPendientes = new Set(delUltimo.map((a: any) => a.id));

  // 4) Señales de repetición: la misma categoría en la ventana y antes (hasta 6 meses)
  type Fuente = { tipo: string; fecha: string; txt: string };
  const fuentes: Record<string, Fuente> = {};
  const usadoEnR = new Set<string>();
  const rep: { id: string; txt: string }[] = [];
  const grupoRep = (tipo: string, items: { id: string; cat: string | null; fecha: string }[], etiqueta: string) => {
    const cats = new Set(items.filter((x) => x.cat && enVentana(x.fecha)).map((x) => x.cat as string));
    for (const c of cats) {
      const ahora = items.filter((x) => x.cat === c && enVentana(x.fecha)), prev = items.filter((x) => x.cat === c && !enVentana(x.fecha));
      if (!prev.length) continue;
      const id = "R" + (rep.length + 1);
      ahora.forEach((x) => usadoEnR.add(x.id));
      const txt = `${etiqueta} "${c}": ${ahora.length} en el período (${ahora.map((x) => fCorta(x.fecha)).join(", ")}) y ${prev.length} antes (${prev.slice(-3).map((x) => fCorta(x.fecha)).join(", ")})`;
      rep.push({ id, txt });
      fuentes[id] = { tipo: tipo, fecha: ahora[ahora.length - 1].fecha, txt: c };
    }
  };
  grupoRep("incidencia", inc.filter((x: any) => x.kind !== "kudos").map((x: any) => ({ id: "inc:" + x.id, cat: x.category, fecha: x.occurred_on })), "Incidencia");
  grupoRep("nota", ins.filter((x: any) => ["a mejorar", "retroceso"].includes(x.kind)).map((x: any) => ({ id: "ins:" + x.id, cat: x.category, fecha: diaBo(x.created_at) })), "Nota a mejorar");
  grupoRep("qa", (bugs as any[]).map((x, i) => ({ id: "qa:" + i, cat: x.categoria, fecha: x.dia })), "Error de QA");

  // 5) Candidatos de la ventana (sin lo que ya es repetición ni lo del último 1:1)
  const lineas: string[] = [];
  const add = (pref: string, n: number, tipo: string, fecha: string, txt: string) => { const id = pref + n; fuentes[id] = { tipo, fecha, txt }; lineas.push(`${id} [${fecha}] ${txt}`); };
  const kud = inc.filter((x: any) => x.kind === "kudos" && enVentana(x.occurred_on));
  kud.forEach((x: any, i: number) => add("K", i + 1, "kudo", x.occurred_on, `Kudo · ${x.category}${x.note ? ": " + x.note : ""}`));
  const incV = inc.filter((x: any) => x.kind !== "kudos" && enVentana(x.occurred_on) && !usadoEnR.has("inc:" + x.id));
  incV.forEach((x: any, i: number) => add("I", i + 1, "incidencia", x.occurred_on, `Incidencia · ${x.category} (${x.severity})${x.note || x.detail ? ": " + (x.note || x.detail) : ""}`));
  const insV = ins.filter((x: any) => enVentana(x.created_at) && !usadoEnR.has("ins:" + x.id));
  insV.forEach((x: any, i: number) => add("N", i + 1, "nota", diaBo(x.created_at), `Nota (${x.kind}${x.category ? "/" + x.category : ""}): ${x.body}`));
  const hechas = acts.filter((a: any) => a.status === "hecho" && enVentana(a.done_at) && !yaEnPendientes.has(a.id));
  hechas.forEach((a: any, i: number) => add("T", i + 1, "tarea", diaBo(a.done_at), `Tarea cerrada: ${a.body}`));
  const vencidas = acts.filter((a: any) => OPEN.includes(a.status) && a.due_date && a.due_date < hoy && !yaEnPendientes.has(a.id));
  vencidas.forEach((a: any, i: number) => add("V", i + 1, "tarea", a.due_date, `Tarea vencida: ${a.body} (venció ${a.due_date})`));
  const qaV = (bugs as any[]).filter((x, i) => enVentana(x.dia) && !usadoEnR.has("qa:" + i));
  const porCat = new Map<string, any[]>();
  qaV.forEach((x) => { const c = x.categoria ?? "sin categoría"; porCat.set(c, [...(porCat.get(c) ?? []), x]); });
  let nq = 0;
  for (const [c, xs] of porCat) if (xs.length >= 2) add("Q", ++nq, "qa", xs[xs.length - 1].dia, `Patrón de QA: ${xs.length} errores "${c}" (${xs.map((x) => fCorta(x.dia)).join(", ")})${xs.some((x) => x.critico) ? `; de ellos ${xs.filter((x) => x.critico).length} Critical` : ""}`);

  // Cambio 59: tips aprobados (P) y pedidos del cliente atendidos (C, en una sola línea). Solo suman: no tener no se menciona.
  logros.tips.slice(-5).forEach((x, i) => add("P", i + 1, "tip", x.fecha, `Tip compartido con el equipo: ${x.titulo}`));
  const atendidos = logros.pedidos[0];
  if (atendidos) add("C", 1, "pedido_cliente", atendidos.fecha, `Pedidos del cliente atendidos: ${atendidos.n} (${atendidos.detalle})`);

  // Reworks en alza (atención o en riesgo contra su promedio): fuente H para "Lo que debe mejorar"
  const fotoOk = !("error" in foto);
  const rwM = fotoOk ? (foto as any).metricas.find((m: Metrica) => m.clave === "rework_pct") : null;
  if (rwM && (rwM.estado === "atencion" || rwM.estado === "riesgo"))
    add("H", 1, "rework", (foto as any).hasta, `Reworks en alza: ${(foto as any).desglose?.rework ?? "—"} h en el mes (${rwM.valor} % de sus horas; su promedio ${rwM.propio} %)`);
  const base = {
    v: 2, persona: p.full_name, generado: hoy,
    ventana: { desde, hasta: hoy, ultimo_1a1: ultimo?.meeting_date ?? null },
    foto: fotoOk ? foto : { error: (foto as any).error, metricas: [] },
    pendientes,
  };
  const vacio = !lineas.length && !rep.length;
  if (vacio) {
    // Sin datos en la ventana: no se llama a la IA (no hay nada que redactar y no se inventa)
    return { prep: { ...base, bien: [], mejorar: [], recurrentes: [], preguntas: [], fuentes: {}, sin_datos: { bien: true, mejorar: true, recurrentes: true }, sin_ia: true } };
  }

  const item = (extra: Record<string, unknown>, req: string[]) => ({ type: "object", properties: { ...extra, fuentes: { type: "array", items: str, description: "Ids de las fuentes que lo respaldan (p. ej. K1, I2, Q1, R1)" } }, required: [...req, "fuentes"] });
  const tool = {
    name: "preparar_1a1",
    description: "Preparación corta de un 1:1, solo con los datos dados.",
    input_schema: {
      type: "object",
      properties: {
        bien: { type: "array", maxItems: 5, description: "2 o 3 cosas concretas que hizo bien en el período, para reconocerlas. Solo de kudos (K), notas positivas (N) o tareas cerradas (T). Además, si hay tips compartidos (P), un punto con todos; y si hay pedidos del cliente atendidos (C), otro.",
          items: item({ texto: { type: "string", description: "Máximo 20 palabras, concreto (qué y cuándo)" } }, ["texto"]) },
        mejorar: { type: "array", maxItems: 3, description: "2 o 3 cosas a mejorar del período. De incidencias (I), notas (N), patrones de QA (Q), tareas vencidas (V) o reworks (H). Si hay una fuente H, va siempre aquí.",
          items: item({ texto: { type: "string", description: "Máximo 20 palabras: qué pasó" }, accion: { type: "string", description: "Máximo 15 palabras: qué acordar" } }, ["texto", "accion"]) },
        recurrentes: { type: "array", maxItems: 3, description: "Temas que se repiten respecto al histórico. SOLO de señales R.",
          items: item({ tema: { type: "string", description: "Máximo 8 palabras" }, evidencia: { type: "string", description: "Máximo 15 palabras, con las fechas" } }, ["tema", "evidencia"]) },
        preguntas: { type: "array", maxItems: 3, items: str, description: "2 o 3 preguntas cortas (máximo 12 palabras) sobre el presente, para abrir la conversación." },
      },
      required: ["bien", "mejorar", "recurrentes", "preguntas"],
    },
  };
  const fotoTxt = fotoOk ? (foto as any).metricas.map((m: Metrica) => `${m.clave}: ${m.valor ?? "—"} (su promedio ${m.propio ?? "—"}) → ${m.estado === "sin_datos" ? "sin estado" : m.estado}`).join("; ") : "—";
  const user = `${langRule(lang)}
Preparo un 1:1 con ${p.full_name}${p.is_lead ? " (lead de grupo)" : ""}. Rol: ${p.title ?? "—"}. Hoy es ${hoy}.
Período: desde ${desde}${ultimo ? " (último 1:1)" : " (últimos 30 días; no hubo 1:1)"}.

DATOS DEL PERÍODO (usa SOLO estos; cita sus ids en "fuentes"):
${lineas.join("\n") || "—"}

SEÑALES DE REPETICIÓN (solo para "recurrentes"; cita el id R):
${rep.map((r) => `${r.id} ${r.txt}`).join("\n") || "—"}

MARCAS PREVIAS DEL LÍDER SOBRE TEMAS RECURRENTES:
${(marcas.data ?? []).map((m: any) => `- "${m.tema}" → ${m.estado} (${diaBo(m.created_at)})`).join("\n") || "—"}
(Si un tema marcado "resuelto" tiene un hecho con fecha POSTERIOR a esa marca, dilo en la evidencia. Si todos sus hechos son anteriores a la marca, no digas que volvió.)

FOTO DEL MES (ya se muestra con números; NO repitas estas cifras, úsala solo como contexto de las preguntas):
${fotoTxt}

REGLAS:
- Salida corta y accionable. Nada de relleno ni adjetivos.
- No inventes: cada punto debe salir de una fuente con id. Si no hay fuentes para una sección, devuélvela vacía.
- No repitas: cada fuente se usa en una sola sección y un solo punto.
- "bien" va primero y es reconocimiento concreto. "mejorar" se plantea como oportunidad con una acción clara, nunca como castigo.
- Enfocado en el presente: nada de metas lejanas.`;
  const out = await claudeConTope(admin, who, "coach_prep", COACH_STYLE, user, tool, 2000, MODEL, { sinPensar: true });

  // 6) Validación: fuentes válidas, sin repetir entre secciones, y topes
  const usadas = new Set<string>();
  const permitido = { bien: /^[KNTPC]\d+$/, mejorar: /^[INQVH]\d+$/, recurrentes: /^R\d+$/ } as const;
  const limpiar = (xs: any, sec: keyof typeof permitido, max = 3) => (Array.isArray(xs) ? xs : []).map((x: any) => {
    const fs = (Array.isArray(x?.fuentes) ? x.fuentes : []).map(String).filter((f: string) => permitido[sec].test(f) && fuentes[f] && !usadas.has(f));
    if (!fs.length) return null;
    fs.forEach((f: string) => usadas.add(f));
    return { ...x, fuentes: fs };
  }).filter(Boolean).slice(0, max);
  const bien = conLogros(limpiar(out.bien, "bien", 5), fuentes, 3), mejorar = limpiar(out.mejorar, "mejorar");
  bien.forEach((x: any) => x.fuentes.forEach((f: string) => usadas.add(f)));
  // Los reworks en alza salen siempre en "mejorar" (si la IA no los puso, los agrega el servidor)
  if (fuentes.H1 && !usadas.has("H1")) {
    mejorar.unshift({ texto: `Rework went up: ${rwM.valor}% of their hours this month (own average ${rwM.propio}%).`, accion: "Review the rework cases together to find the common cause.", fuentes: ["H1"] });
    usadas.add("H1");
    if (mejorar.length > 3) mejorar.pop().fuentes.forEach((f: string) => usadas.delete(f));
  }
  const recurrentes = limpiar(out.recurrentes, "recurrentes")
    .map((x: any) => ({ ...x, categoria: fuentes[x.fuentes[0]]?.txt ?? null, tipo: fuentes[x.fuentes[0]]?.tipo ?? null }));
  const preguntas = (Array.isArray(out.preguntas) ? out.preguntas : []).map(String).filter((q: string) => q.trim()).slice(0, 3);
  const citadas = Object.fromEntries([...usadas].map((f) => [f, fuentes[f]]));
  return { prep: { ...base, bien, mejorar, recurrentes, preguntas, fuentes: citadas,
    sin_datos: { bien: !bien.length, mejorar: !mejorar.length, recurrentes: !recurrentes.length } } };
}

// =====================================================================
// Cambio 56: preparación de reuniones grupales ("grupo", "leads" = Leads sync, "equipo" = Team meeting).
//  · Foto, tareas, ausencias y "Solo para el líder": del código, sin IA. La IA solo redacta lo que salió bien,
//    lo que mejorar como grupo y la agenda, con fuentes validadas (como el 1:1).
//  · Foto: 2 semanas hasta el último día con datos cargados, contra las 2 anteriores. Mismos límites que el 1:1 (estadoVs).
//  · Todo lo que va en "result" se puede mostrar frente al grupo. Nada individual sensible:
//      - un número sale solo si lo forman MIN_GRUPO personas o más; si no, va a "Solo para el líder";
//      - un patrón es del grupo con 3 casos o más de 2 personas o más; si no, va a "Solo para el líder";
//      - la IA no recibe nombres (salvo en los kudos) ni el texto de las incidencias.
//  · "Solo para el líder" se guarda en otra tabla (prep_grupal_lider) y no viaja en la respuesta.
// =====================================================================
const MIN_GRUPO = 3, MIN_CASOS_PATRON = 3, MIN_PERSONAS_PATRON = 2;
type TipoGrupal = "grupo" | "leads" | "equipo";
type Fila = { person_id: string | null; clase: "riesgo" | "patron" | "kudo" | "tarea" | "bamboo" | "numeros"; datos: Record<string, unknown>; solo_admin?: boolean };
type MetricaG = { clave: string; valor: number | null; antes: number | null; estado: Estado; nota?: string };

/** Números de un grupo de personas en dos ventanas. "numeros" trae solo lo que no se puede mostrar en pantalla. */
function fotoGrupo(personas: any[], ahora: Map<string, any>, antes: Map<string, any>, base: any, v: Record<"desde" | "hasta" | "antes_desde" | "antes_hasta", string>) {
  const con = personas.map((p) => {
    const pid = base.perfDe.get(p.id);
    const lado = (m: Map<string, any>, d: string, h: string) => {
      const x = pid ? m.get(pid) : null;
      const prod = Number(x?.loe_produccion ?? 0) / 60, sop = Number(x?.loe_soporte ?? 0) / 60, rw = Number(x?.loe_rework ?? 0) / 60;
      return { casos: Number(x?.casos ?? 0), prod, sop, rw, horas: prod + sop + rw, cerradas: Number(x?.qa_cerradas ?? 0), bugs: Number(x?.qa_errores ?? 0), dias: base.diasDisp(p.id, d, h) };
    };
    return { a: lado(ahora, v.desde, v.hasta), b: lado(antes, v.antes_desde, v.antes_hasta) };
  });
  type L = (typeof con)[number]["a"];
  const suma = (xs: L[], k: keyof L) => xs.reduce((n, x) => n + x[k], 0);
  // Cada indicador: quién aporta (en cualquiera de las dos ventanas), cómo se calcula y si menos es mejor
  const defs: [string, (x: L) => boolean, (xs: L[]) => number | null, boolean, string][] = [
    ["casos_dia", (x) => x.casos > 0, (xs) => (suma(xs, "dias") >= MIN_DIAS && suma(xs, "casos") > 0 ? suma(xs, "casos") / suma(xs, "dias") : null), false, "sin casos en el período"],
    ["capacidad", (x) => x.horas > 0, (xs) => (suma(xs, "dias") >= MIN_DIAS && suma(xs, "horas") > 0 ? (100 * (suma(xs, "prod") + suma(xs, "sop"))) / (suma(xs, "dias") * base.horasDia) : null), false, "sin horas registradas en el período"],
    ["qa_bugs", (x) => x.cerradas > 0, (xs) => (suma(xs, "cerradas") >= 5 ? (100 * suma(xs, "bugs")) / suma(xs, "cerradas") : null), true, "menos de 5 revisiones de QA"],
    ["rework_pct", (x) => x.horas > 0, (xs) => (suma(xs, "horas") >= MIN_HORAS_RW ? (100 * suma(xs, "rw")) / suma(xs, "horas") : null), true, "menos de 8 h registradas"],
  ];
  const metricas: MetricaG[] = [], numeros: MetricaG[] = [];
  for (const [clave, aporta, calc, menos, vacio] of defs) {
    const quienes = con.filter((x) => aporta(x.a) || aporta(x.b));
    const valor = calc(quienes.map((x) => x.a)), ant = calc(quienes.map((x) => x.b));
    if (valor == null) { metricas.push({ clave, valor: null, antes: null, estado: "sin_datos", nota: vacio }); continue; }
    const e = ant == null ? { estado: "sin_datos" as Estado } : estadoVs(valor, ant, menos);
    const m: MetricaG = { clave, valor: r1(valor), antes: r1(ant), estado: e.estado, ...(e.estado === "sin_datos" ? { nota: "sin datos de las 2 semanas anteriores" } : {}) };
    // Las dos ventanas necesitan MIN_GRUPO personas: con menos, el número delata a cada una
    const n = Math.min(quienes.filter((x) => aporta(x.a)).length, ant == null ? Infinity : quienes.filter((x) => aporta(x.b)).length);
    if (n >= MIN_GRUPO) metricas.push(m);
    else { numeros.push(m); metricas.push({ clave, valor: null, antes: null, estado: "sin_datos", nota: "muy pocas personas para mostrarlo" }); }
  }
  return { metricas, numeros };
}

async function prepGrupal(db: DB, admin: DB, tipo: TipoGrupal, groupId: string | null, who: Who, lang?: string) {
  if (!["grupo", "leads", "equipo"].includes(tipo) || (tipo === "grupo") !== !!groupId) throw new Error("Tipo de reunión grupal desconocido.");
  const { data: puede, error: ePuede } = await db.rpc("puede_prep_grupal", { p_tipo: tipo, p_group: groupId });
  if (ePuede) throw new Error("Falta correr 39_prep_grupal.sql en Supabase.");
  if (!puede) throw new Error("No tienes acceso a esta preparación.");
  const hoy = hoyBo();
  const leer = async (q: any): Promise<any[]> => { const { data, error } = await q; if (error) throw new Error(error.message); return data ?? []; };

  // 1) Personas. Se leen con la clave de servicio: el permiso ya se revisó y lo individual no sale de "Solo para el líder"
  const [grupos, gente, lids] = await Promise.all([
    leer(admin.from("groups").select("id,name").order("name")),
    leer(admin.from("people").select("id,full_name,nickname,group_id,is_lead,status,bamboo_id").eq("status", "activo")),
    leer(admin.from("group_leads").select("group_id,person_id")),
  ]);
  const personas = gente.filter((p) => (tipo === "grupo" ? p.group_id === groupId || lids.some((l) => l.group_id === groupId && l.person_id === p.id) : !!p.group_id));
  const ids = personas.map((p) => p.id), porId = new Map(gente.map((p) => [p.id, p]));
  const esLider = (id: string | null) => !!id && (lids.some((l) => l.person_id === id) || !!porId.get(id)?.is_lead);
  const grupo = grupos.find((g) => g.id === groupId) ?? null;
  const lider: Fila[] = [];

  // 2) Última reunión de este tipo: la vinculada a una preparación o, para un grupo, la grupal con uno de sus líderes
  const previas = await leer((groupId ? admin.from("preps_grupales").select("meeting_id").eq("tipo", tipo).eq("group_id", groupId) : admin.from("preps_grupales").select("meeting_id").eq("tipo", tipo)).not("meeting_id", "is", null));
  const vinculadas = previas.map((x) => x.meeting_id);
  const lideresG = lids.filter((l) => l.group_id === groupId).map((l) => l.person_id);
  const candidatas = [
    ...(vinculadas.length ? await leer(admin.from("meetings").select("id,meeting_date").in("id", vinculadas.slice(-100)).lt("meeting_date", hoy)) : []),
    ...(lideresG.length ? await leer(admin.from("meetings").select("id,meeting_date,person_id").eq("kind", "grupal").in("person_id", lideresG).lt("meeting_date", hoy).order("meeting_date", { ascending: false }).limit(10)) : [])
      // Alguien que lidera más de un grupo: la reunión puede ser del otro; solo cuenta si está vinculada a este
      .filter((m) => lids.filter((l) => l.person_id === m.person_id).length === 1),
  ].sort((a, b) => b.meeting_date.localeCompare(a.meeting_date));
  const ultima = candidatas[0] ?? null;
  const tope = sumarDias(hoy, -60), porDefecto = sumarDias(hoy, tipo === "equipo" ? -30 : -14);
  const desde: string = ultima ? (ultima.meeting_date > tope ? ultima.meeting_date : tope) : porDefecto;
  const antesDe = sumarDias(desde, -180);

  // 3) Datos
  const base = await baseFoto(admin, hoy);
  const v = { hasta: base.corte, desde: sumarDias(base.corte, -13), antes_hasta: sumarDias(base.corte, -14), antes_desde: sumarDias(base.corte, -27) };
  const desdeQa = desde < v.desde ? desde : v.desde;   // si la última carga es vieja, el período de QA la sigue
  const pf = (admin as any).schema("perf");
  const [rA, rB, inc, acts, prefs, prox, asig, sync, marcas, temas, bugs, logros] = await Promise.all([
    leer(pf.rpc("resumen_rango", { p_desde: v.desde, p_hasta: v.hasta })),
    leer(pf.rpc("resumen_rango", { p_desde: v.antes_desde, p_hasta: v.antes_hasta })),
    todas(() => admin.from("incidents").select("id,person_id,kind,category,severity,occurred_on,note").eq("voided", false).in("person_id", ids).gte("occurred_on", antesDe).order("occurred_on").order("id")),
    ultima ? leer(admin.from("actions").select("id,person_id,owner_id,body,status,due_date,done_at,scope,private").eq("meeting_id", ultima.id).neq("status", "cancelado").order("created_at")) : Promise.resolve([]),
    leer(admin.from("perfil_liderazgo").select("person_id,estilos").in("person_id", ids)),
    todas(() => admin.from("bamboo_proximos").select("*").gte("day", hoy).lte("day", sumarDias(hoy, 14)).order("day").order("bamboo_id")),
    leer(admin.from("asignaciones").select("person_id,desde,hasta").eq("proyecto", "Coverage").neq("estado", "cancelada").in("person_id", ids).lte("desde", sumarDias(hoy, 14)).gte("hasta", hoy).order("desde")),
    leer(admin.from("bamboo_sync_log").select("stats").eq("ok", true).order("finished_at", { ascending: false }).limit(1)),
    leer(admin.from("prep_grupal_marcas").select("seccion,texto,util").eq("created_by", who.userId).order("created_at", { ascending: false }).limit(60)),
    leer((groupId ? admin.from("temas_grupo").select("categoria,estado,created_at").eq("tipo", tipo).eq("group_id", groupId) : admin.from("temas_grupo").select("categoria,estado,created_at").eq("tipo", tipo)).order("created_at", { ascending: false }).limit(100)),
    bugsQaDe(admin, ids.map((id) => ({ id, perf: base.perfDe.get(id) })).filter((x) => x.perf) as { id: string; perf: string }[], antesDe < desdeQa ? antesDe : desdeQa),
    reconocimientos(admin, ids, desde),
  ]);
  const mapa = (xs: any[]) => new Map(xs.map((x) => [x.person_id, x]));
  const ahora = mapa(rA), antes = mapa(rB);
  const nombre = (id: string | null) => (id ? porId.get(id)?.full_name ?? null : null);

  // 4) Foto. Leads sync: una fila por grupo contra sí mismo (sin total: restando se sabría lo de un grupo chico)
  const foto: any = { ...v, datos_hasta: base.ultimo, metricas: [], grupos: [], bamboo: null };
  if (tipo === "leads") {
    for (const g of grupos) {
      const suyos = personas.filter((p) => p.group_id === g.id);
      if (!suyos.length) continue;
      const f = fotoGrupo(suyos, ahora, antes, base, v);
      foto.grupos.push({ id: g.id, name: g.name, n: suyos.length, metricas: f.metricas });
      if (f.numeros.length) lider.push({ person_id: null, clase: "numeros", solo_admin: true, datos: { grupo: g.name, metricas: f.numeros } });
    }
  } else {
    const f = fotoGrupo(personas, ahora, antes, base, v);
    foto.metricas = f.metricas;
    // Con otro líder o co-líder entre los pocos, el número hablaría de él: solo para el admin
    const unico = lideresG.length === 1 ? lideresG[0] : null;
    if (f.numeros.length) lider.push({ person_id: null, clase: "numeros", solo_admin: personas.some((p) => esLider(p.id) && p.id !== unico), datos: { grupo: grupo?.name ?? null, metricas: f.numeros } });
  }
  // Bamboo: solo cumplimiento del registro, sin estado
  const conBamboo = personas.filter((p) => p.bamboo_id && base.bambooIds.has(p.bamboo_id));
  let faltanTotal = 0;
  for (const p of conBamboo) {
    const faltan = base.dias.filter((d: any) => d.bamboo_id === p.bamboo_id && d.day >= sumarDias(hoy, -13) && d.day <= hoy && ["falta", "parcial"].includes(d.state)).map((d: any) => d.day);
    faltanTotal += faltan.length;
    if (faltan.length) lider.push({ person_id: p.id, clase: "bamboo", datos: { nombre: p.full_name, faltan } });
  }
  if (conBamboo.length >= MIN_GRUPO) foto.bamboo = { faltan: faltanTotal };

  // 5) Tareas de la última reunión. En pantalla: las del equipo y los compromisos propios. Lo que el líder se llevó
  //    SOBRE alguien, y lo privado, no.
  const tareas = { reunion: ultima?.meeting_date ?? null, cerradas: [] as any[], abiertas: [] as any[], vencidas: [] as any[] };
  for (const a of acts) {
    //    (Excepción: la tarea de alguien de otro grupo se guarda "sobre" el líder y "a cargo de" esa persona, Cambio 45.)
    const deOtroGrupo = esLider(a.person_id) && a.owner_id && !esLider(a.owner_id);
    const sobreOtro = a.person_id && a.person_id !== a.owner_id && a.scope !== "equipo" && !deOtroGrupo;
    if (a.private || sobreOtro) {
      if (a.status !== "hecho") lider.push({ person_id: a.person_id, clase: "tarea", solo_admin: a.private || !a.person_id, datos: { nombre: nombre(a.person_id), body: a.body, due_date: a.due_date } });
      continue;
    }
    const x = { id: a.id, body: a.body, quien: a.scope === "equipo" ? null : nombre(a.owner_id) ?? "Gus", due_date: a.due_date, done_at: a.done_at ? diaBo(a.done_at) : null };
    (a.status === "hecho" ? tareas.cerradas : a.due_date && a.due_date < hoy ? tareas.vencidas : tareas.abiertas).push({ ...x, equipo: a.scope === "equipo" });
  }

  // 6) Próximas 2 semanas: ausencias (sin el motivo), feriados y coverage. "Lead de la semana" se suma aquí cuando exista.
  const finProx = sumarDias(hoy, 14), deBamboo = new Map(personas.filter((p) => p.bamboo_id).map((p) => [p.bamboo_id, p]));
  const enGrupo = prox.filter((x) => deBamboo.has(x.bamboo_id));
  const sabido: string | null = sync[0]?.stats?.proximos_hasta ?? null;
  const proximas: any = { desde: hoy, hasta: finProx, sabido: !!sabido && sabido >= sumarDias(hoy, 7), ausencias: [], feriados: [], coverage: asig.map((x) => ({ nombre: nombre(x.person_id), desde: x.desde < hoy ? hoy : x.desde, hasta: x.hasta > finProx ? finProx : x.hasta })) };
  const tramos = new Map<string, any>();
  for (const x of enGrupo.filter((x) => Number(x.ausente) > 0)) {
    const medio = Number(x.ausente) < 1, prev = tramos.get(x.bamboo_id + "|" + medio);
    // Días seguidos (sin contar el fin de semana) se muestran como un solo tramo
    const hueco = prev ? Math.round((Date.parse(x.day) - Date.parse(prev.hasta)) / DIA_MS) : 99;
    if (prev && (hueco === 1 || (hueco <= 3 && new Date(x.day + "T12:00:00Z").getUTCDay() === 1))) { prev.hasta = x.day; continue; }
    const n = { nombre: deBamboo.get(x.bamboo_id)!.full_name, desde: x.day, hasta: x.day, medio };
    tramos.set(x.bamboo_id + "|" + medio, n); proximas.ausencias.push(n);
  }
  const fer = new Map<string, any>();
  for (const x of enGrupo.filter((x) => x.feriado)) { const k = x.day + "|" + x.feriado, f = fer.get(k) ?? { day: x.day, name: x.feriado, quienes: [] }; f.quienes.push(deBamboo.get(x.bamboo_id)!.full_name); fer.set(k, f); }
  proximas.feriados = [...fer.values()].map((f) => ({ day: f.day, name: f.name, todos: f.quienes.length === deBamboo.size, quienes: f.quienes.length === deBamboo.size ? [] : f.quienes }));

  // 7) Fuentes para la IA
  type Fuente = { tipo: string; fecha: string; txt: string; categoria?: string; repite?: boolean };
  const fuentes: Record<string, Fuente> = {}, lineas: string[] = [];
  const add = (id: string, f: Fuente, linea = f.txt) => { fuentes[id] = f; lineas.push(`${id} [${f.fecha}] ${linea}`); };

  // 7a) Reconocimiento: kudos (K) y, desde el Cambio 59, tips compartidos (P) y pedidos del cliente atendidos (C, una sola línea)
  const enPrivado = new Set(prefs.filter((x) => (x.estilos ?? []).includes("Reconocimiento en privado") && !(x.estilos ?? []).includes("Reconocimiento en público")).map((x) => x.person_id));
  const reconocer: { tipo: "kudo" | "tip" | "pedido_cliente"; person_id: string; fecha: string; txt: string }[] =
    inc.filter((x) => x.kind === "kudos" && x.occurred_on >= desde).map((x) => ({ tipo: "kudo", person_id: x.person_id, fecha: x.occurred_on, txt: `${x.category}${x.note ? ": " + x.note : ""}` }));
  reconocer.push(...logros.tips.map((x) => ({ tipo: "tip" as const, person_id: x.person_id, fecha: x.fecha, txt: `Shared a tip: ${x.titulo}` })),
    ...logros.pedidos.map((x) => ({ tipo: "pedido_cliente" as const, person_id: x.person_id, fecha: x.fecha, txt: `Handled ${x.n} client request${x.n === 1 ? "" : "s"} (${x.detalle})` })));
  for (const x of reconocer.filter((x) => enPrivado.has(x.person_id))) lider.push({ person_id: x.person_id, clase: "kudo", datos: { nombre: nombre(x.person_id), fecha: x.fecha, texto: x.txt } });
  const enPublico = reconocer.filter((x) => !enPrivado.has(x.person_id));
  enPublico.filter((x) => x.tipo === "kudo").slice(-20).forEach((x, i) => add("K" + (i + 1), { tipo: x.tipo, fecha: x.fecha, txt: `${nombre(x.person_id)} · ${x.txt}` }));
  enPublico.filter((x) => x.tipo === "tip").slice(-5).forEach((x, i) => add("P" + (i + 1), { tipo: "tip", fecha: x.fecha, txt: `Tip: ${nombre(x.person_id)}, "${x.txt.replace("Shared a tip: ", "")}"` }));
  const atendieron = logros.pedidos.filter((x) => !enPrivado.has(x.person_id)).sort((a, b) => b.n - a.n);
  if (atendieron.length) add("C1", { tipo: "pedido_cliente", fecha: atendieron.map((x) => x.fecha).sort().at(-1)!, txt: `Client requests: ${atendieron.slice(0, 5).map((x) => `${nombre(x.person_id)} (${x.n})`).join(", ")}${atendieron.length > 5 ? ` and ${atendieron.length - 5} more` : ""}` });
  tareas.cerradas.filter((a) => a.equipo).slice(0, 5).forEach((a, i) => add("T" + (i + 1), { tipo: "tarea", fecha: a.done_at ?? hoy, txt: `Team task closed: ${a.body}` }));
  const NOMBRE_M: Record<string, string> = { casos_dia: "Cases per person per day", capacidad: "Capacity (%)", qa_bugs: "QA bugs (%)", rework_pct: "Rework (% of hours)" };
  let nM = 0, nH = 0;
  for (const m of foto.metricas as MetricaG[]) {
    if (m.valor == null || m.antes == null) continue;
    const menos = m.clave === "qa_bugs" || m.clave === "rework_pct";
    const mejora = menos ? m.antes - m.valor >= 2 : m.antes > 0 && (m.valor - m.antes) / m.antes >= 0.1;
    const txt = `${NOMBRE_M[m.clave]}: ${m.antes} → ${m.valor}`;
    if (mejora) add("M" + ++nM, { tipo: "foto", fecha: v.hasta, txt }, `The group improved. ${txt}`);
    else if (menos && (m.estado === "atencion" || m.estado === "riesgo")) add("H" + ++nH, { tipo: m.clave === "qa_bugs" ? "qa" : "rework", fecha: v.hasta, txt }, `The group got worse. ${txt}`);
  }

  // 7b) Patrones: misma categoría en el período. Con historial de los 6 meses anteriores, "se repite".
  const patrones = (pref: string, tipoF: string, etiqueta: string, xs: { person_id: string; cat: string; fecha: string }[], ini: string, minimo: number) => {
    let n = 0;
    for (const cat of [...new Set(xs.filter((x) => x.fecha >= ini).map((x) => x.cat))]) {
      const deCat = xs.filter((x) => x.cat === cat), en = deCat.filter((x) => x.fecha >= ini), prev = deCat.filter((x) => x.fecha < ini);
      const quienes = [...new Set(en.map((x) => x.person_id))], ult = en.map((x) => x.fecha).sort().at(-1)!;
      if (en.length >= MIN_CASOS_PATRON && quienes.length >= MIN_PERSONAS_PATRON && personas.length >= MIN_GRUPO) {
        const marca = temas.find((m) => m.categoria.toLowerCase() === cat.toLowerCase());
        const marcaDia = marca ? new Date(Date.parse(marca.created_at) - 4 * 3600000).toISOString().slice(0, 10) : "";
        if (marca?.estado === "resuelto" && ult <= marcaDia) continue;   // ya resuelto y sin casos nuevos
        add(pref + ++n, { tipo: tipoF, fecha: ult, txt: `${etiqueta} "${cat}": ${en.length} cases${prev.length ? `; ${prev.length} before, in the previous 6 months` : ""}`, categoria: cat, repite: prev.length > 0 },
          `${etiqueta} "${cat}": ${en.length} cases in the period${prev.length ? ` and ${prev.length} before (it repeats)` : ""}${marca ? ` · the leader marked it "${marca.estado === "resuelto" ? "resolved" : "still repeating"}" on ${marcaDia}${marca.estado === "resuelto" ? " and it came back" : ""}` : ""}`);
      } else for (const q of quienes) {
        const suyos = en.filter((x) => x.person_id === q);
        if (suyos.length >= minimo) lider.push({ person_id: q, clase: "patron", datos: { nombre: nombre(q), tipo: tipoF, categoria: cat, n: suyos.length } });
      }
    }
  };
  patrones("Q", "qa", "QA error", bugs.filter((x) => x.categoria).map((x) => ({ person_id: x.person_id, cat: x.categoria!, fecha: x.dia })), desdeQa, 2);
  // Retrasos y otras incidencias: solo la categoría y la cantidad. Las automáticas de Bamboo no cuentan (solo cumplimiento).
  const incR = inc.filter((x) => x.kind !== "kudos" && !/^Bamboo/.test(x.category) && x.category !== "Otro");
  const RETRASO = ["SLA", "Puntualidad"];
  const CAT_EN: Record<string, string> = { SLA: "SLA", Puntualidad: "Punctuality", Cliente: "Client", Calidad: "Quality", Comunicación: "Communication", Proceso: "Process" };
  patrones("D", "retraso", "Delays", incR.filter((x) => RETRASO.includes(x.category)).map((x) => ({ person_id: x.person_id, cat: CAT_EN[x.category] ?? x.category, fecha: x.occurred_on })), desde, 2);
  patrones("I", "incidencia", "Incidents", incR.filter((x) => !RETRASO.includes(x.category)).map((x) => ({ person_id: x.person_id, cat: CAT_EN[x.category] ?? x.category, fecha: x.occurred_on })), desde, 2);
  if (tareas.vencidas.length) add("V1", { tipo: "tarea", fecha: tareas.vencidas.map((a) => a.due_date).sort()[0], txt: `${tareas.vencidas.length} overdue task(s) from the last meeting` });
  const conDatos = lineas.length > 0 || tareas.abiertas.length > 0;
  tareas.abiertas.slice(0, 6).forEach((a, i) => add("O" + (i + 1), { tipo: "tarea", fecha: a.due_date ?? tareas.reunion!, txt: `Open task: ${a.body}` }));
  if (proximas.ausencias.length) add("A1", { tipo: "ausencia", fecha: proximas.ausencias[0].desde, txt: `${new Set(proximas.ausencias.map((x: any) => x.nombre)).size} person(s) out in the next 2 weeks` });
  proximas.feriados.slice(0, 3).forEach((f: any, i: number) => add("F" + (i + 1), { tipo: "feriado", fecha: f.day, txt: `Holiday: ${f.name}` }));

  // 8) Solo para el líder: quién está en riesgo contra su propio promedio (misma foto y límites que el 1:1)
  const hace30 = sumarDias(hoy, -30);
  for (const p of personas) {
    const f = await fotoMes(admin, p, hoy, base).catch(() => null);
    const malas = (f?.metricas ?? []).filter((m) => m.estado === "riesgo"), at = (f?.metricas ?? []).filter((m) => m.estado === "atencion");
    const suyas = incR.filter((x) => x.person_id === p.id && x.occurred_on >= hace30), criticas = suyas.filter((x) => x.severity === "critica").length;
    if (!malas.length && at.length < 2 && !criticas && suyas.length < 3) continue;
    lider.push({ person_id: p.id, clase: "riesgo", datos: { nombre: p.full_name, grupo: grupos.find((g) => g.id === p.group_id)?.name ?? null, mes: f?.mes ?? null,
      metricas: [...malas, ...at].map((m) => ({ clave: m.clave, valor: m.valor, propio: m.propio, estado: m.estado })),
      incidencias: criticas || suyas.length >= 3 ? { n: suyas.length, criticas } : null } });
  }

  const result: any = { v: 1, tipo, grupo: grupo?.name ?? null, personas: personas.length, generado: hoy, ventana: { desde, hasta: hoy, ultima: ultima?.meeting_date ?? null },
    foto, tareas, proximas, bien: [], mejorar: [], agenda: [], fuentes: {} };
  if (!conDatos) return { result: { ...result, sin_ia: true }, lider };   // sin datos no se llama a la IA

  // 9) IA
  const item = (extra: Record<string, unknown>, req: string[]) => ({ type: "object", properties: { ...extra, fuentes: { type: "array", items: str, description: "Ids de las fuentes que lo respaldan (p. ej. K1, Q1)" } }, required: [...req, "fuentes"] });
  const tool = {
    name: "preparar_grupal", description: "Preparación corta de una reunión de grupo, solo con los datos dados.",
    input_schema: { type: "object", properties: {
      bien: { type: "array", maxItems: 6, description: "Logros para reconocer en público. SOLO de K, T, M, P (tips compartidos: un punto con todos) o C (pedidos del cliente atendidos: un punto).", items: item({ texto: { type: "string", description: "Máximo 20 palabras, concreto. En los kudos, tips y pedidos, con el nombre de la persona." } }, ["texto"]) },
      mejorar: { type: "array", maxItems: 3, description: "Patrones del grupo a mejorar. SOLO de Q, D, I, H o V. Sin nombres.", items: item({ texto: { type: "string", description: "Máximo 20 palabras: qué se repite" }, accion: { type: "string", description: "Máximo 15 palabras: qué acordar como grupo" } }, ["texto", "accion"]) },
      agenda: { type: "array", maxItems: 3, description: "2 o 3 temas para conversar o decidir en la reunión. Sin nombres.", items: item({ tema: { type: "string", description: "Máximo 14 palabras, empieza con un verbo" } }, ["tema"]) },
    }, required: ["bien", "mejorar", "agenda"] },
  };
  const ejemplos = (util: boolean) => marcas.filter((m) => m.util === util).slice(0, 8).map((m) => `- [${m.seccion}] "${m.texto}"`).join("\n") || "—";
  const QUE: Record<TipoGrupal, string> = { grupo: "la reunión de un grupo (30 minutos, cada 2 semanas), que lidera su líder", leads: "el Leads sync (cada 2 semanas), con los líderes de todos los grupos", equipo: "el Team meeting mensual, con todo el equipo" };
  const user = `${langRule(lang)}
Preparo ${QUE[tipo]}. Hoy es ${hoy}. Período: desde ${desde}. Lo que escribas se muestra en pantalla frente a todos.

DATOS (usa SOLO estos; cita sus ids en "fuentes"):
${lineas.join("\n")}

PUNTOS QUE ESTE LÍDER MARCÓ COMO ÚTILES EN PREPARACIONES ANTERIORES (propón de este tipo):
${ejemplos(true)}
PUNTOS QUE DESCARTÓ (no propongas parecidos):
${ejemplos(false)}

REGLAS:
- No inventes: cada punto sale de una fuente con id. Si no hay fuentes para una sección, devuélvela vacía.
- En "bien" y "mejorar", cada fuente se usa una sola vez. Primero los kudos.
- "mejorar" y "agenda" hablan del grupo ("we"), nunca de una persona: sin nombres ni pistas de quién fue. Es una oportunidad, no un castigo.
- La categoría de un error es un dato: no supongas su causa.
- Corto y accionable: se lee en 2 minutos.`;
  const out = await claudeConTope(admin, who, "coach_group_prep", COACH_STYLE, user, tool, 1500, MODEL, { sinPensar: true });

  // 10) Validación: fuentes válidas, sin repetir, sin nombres donde no van
  const usadas = new Set<string>(), citadas = new Set<string>();
  const permitido = { bien: /^[KTMPC]\d+$/, mejorar: /^[QDIHV]\d+$/, agenda: /^[A-Z]\d+$/ } as const;
  const nombres = personas.flatMap(clavesDe);
  const nombra = (x: string) => { const n = normTx(x); return nombres.some((w) => n.includes(` ${w} `)); };
  const txt = (x: unknown, n: number) => String(x ?? "").trim().slice(0, n);
  const limpiar = (xs: any, sec: keyof typeof permitido, max: number) => (Array.isArray(xs) ? xs : []).map((x: any) => {
    const fs = [...new Set((Array.isArray(x?.fuentes) ? x.fuentes : []).map(String))].filter((f: any) => permitido[sec].test(f) && fuentes[f] && (sec === "agenda" || !usadas.has(f))) as string[];
    const texto = txt(sec === "agenda" ? x?.tema : x?.texto, 300), accion = sec === "mejorar" ? txt(x?.accion, 200) : "";
    if (!fs.length || !texto || (sec !== "bien" && nombra(texto + " " + accion))) return null;
    if (sec !== "agenda") fs.forEach((f) => usadas.add(f));
    return { clave: (sec + ":" + fs.join("+")).slice(0, 40), texto, ...(accion ? { accion } : {}), fuentes: fs };
  }).filter(Boolean).slice(0, max) as any[];
  result.bien = conLogros(limpiar(out.bien, "bien", 6), fuentes, 4).map((x: any) => ({ ...x, clave: x.clave ?? ("bien:" + x.fuentes.join("+")).slice(0, 40) }));
  result.mejorar = limpiar(out.mejorar, "mejorar", 3);
  // Lo que se repite sale siempre (si la IA no lo puso, lo agrega el código), como los reworks en alza del 1:1
  for (const [f, x] of Object.entries(fuentes)) if (x.repite && !usadas.has(f) && result.mejorar.length < 3) {
    result.mejorar.push({ clave: "mejorar:" + f, texto: `"${x.categoria}" keeps coming up in the group.`, accion: "Agree on one step to prevent it.", fuentes: [f] }); usadas.add(f);
  }
  result.mejorar = result.mejorar.map((x: any) => { const f = x.fuentes.map((id: string) => fuentes[id]).find((y: Fuente) => y.repite); return f ? { ...x, repite: f.categoria } : x; });
  result.agenda = limpiar(out.agenda, "agenda", 3).map((x: any, i: number) => ({ ...x, clave: "agenda:" + (i + 1) }));
  for (const x of [...result.bien, ...result.mejorar, ...result.agenda]) x.fuentes.forEach((f: string) => citadas.add(f));
  result.fuentes = Object.fromEntries([...citadas].map((f) => [f, { tipo: fuentes[f].tipo, fecha: fuentes[f].fecha, txt: fuentes[f].txt }]));
  return { result, lider };
}

/** Guarda la preparación y, aparte, lo que es solo para el líder. La respuesta lleva solo lo compartible. */
async function guardarGrupal(admin: DB, who: Who, tipo: TipoGrupal, groupId: string | null, r: { result: any; lider: Fila[] }) {
  const { data: yo } = who.myPid ? await admin.from("people").select("full_name").eq("id", who.myPid).maybeSingle() : { data: null as any };
  const { data: prep, error } = await admin.from("preps_grupales")
    .insert({ tipo, group_id: groupId, result: r.result, created_by: who.userId, created_by_name: who.isAdmin ? "Gus" : yo?.full_name ?? "—" }).select("*").single();
  if (error) throw new Error(error.message);
  if (r.lider.length) {
    const { error: e2 } = await admin.from("prep_grupal_lider").insert(r.lider.map((x) => ({ solo_admin: false, ...x, prep_id: (prep as any).id })));
    if (e2) { await admin.from("preps_grupales").delete().eq("id", (prep as any).id); throw new Error(e2.message); }
  }
  return { prep };
}

// ---------------------------------------------------------------------
async function ideas(db: DB, admin: DB, personId: string, who: Who, focus?: string, lang?: string) {
  const { data: p } = await db.from("people").select("*").eq("id", personId).single();
  if (!p) throw new Error("Persona no encontrada.");
  const ctx = await personContext(db, [p.id], { insights: 15 });
  const tool = {
    name: "proponer_ideas",
    description: "Propone métodos nuevos para el desarrollo de la persona.",
    input_schema: {
      type: "object",
      properties: { suggestions: { type: "array", items: suggestionSchema, description: "3 ideas distintas y concretas" } },
      required: ["suggestions"],
    },
  };
  const user = `${langRule(lang)}
Propón 3 métodos nuevos para ayudar a ${p.full_name} (${p.title ?? "—"}; foco: ${p.focus ?? "—"}).
${focus ? `Gus quiere enfocarse en: ${focus}` : "Enfócate en lo que más impacto tenga según el historial."}
No repitas sugerencias existentes; ajusta según lo que funcionó y lo que no.

HISTORIAL:
${ctx || "Sin historial todavía."}

DESEMPEÑO (Bamboo e incidencias):
${(await bambooContext(db, p)) || "—"}

${SOBRIO}`;
  const out = await claudeConTope(admin, who, "coach_ideas", COACH_STYLE, user, tool, 3000);
  const rows = (out.suggestions ?? []).map((s: any) => ({
    person_id: p.id, title: s.title, why: s.why, how: s.how, category: s.category, resources: s.resources ?? null,
    source: "ia", status: "propuesta",
  }));
  if (rows.length) {
    const { error } = await db.from("suggestions").insert(rows);
    if (error) throw new Error(error.message);
  }
  return { created: rows.length, titles: rows.map((r: any) => r.title) };
}

// Recomendaciones para una reunión ya analizada que no las tenga (Cambio 12)
async function recommend(db: DB, admin: DB, meetingId: string, who: Who) {
  const { data: m } = await db.from("meetings").select("*").eq("id", meetingId).single();
  if (!m) throw new Error("Reunión no encontrada.");
  if (!who.isAdmin && m.created_by !== who.userId) throw new Error("Solo puedes pedir recomendaciones de reuniones que subiste tú.");
  if (!m.transcript && !m.summary) throw new Error("La reunión no tiene texto.");
  const { data: p } = m.person_id ? await admin.from("people").select("full_name").eq("id", m.person_id).single() : { data: null as any };
  // Cambio 44: el análisis nuevo no tiene "people"; las personas salen de las tareas y los kudos
  const ids = [...new Set([...(m.analysis?.people ?? []), ...(m.analysis?.next_steps ?? []), ...(m.analysis?.kudos_suggestions ?? [])]
    .map((x: any) => x.person_id).filter(Boolean))];
  const ctx = await personContext(db, ids, { insights: 4 });
  const tool = {
    name: "recomendar",
    description: "Recomendaciones de liderazgo para quien dirige la reunión.",
    input_schema: { type: "object", properties: { coaching: coachingSchema }, required: ["coaching"] },
  };
  const { data: creator } = m.created_by ? await admin.from("profiles").select("role,person_id").eq("id", m.created_by).single() : { data: null as any };
  const { data: up } = creator?.role === "lead" && creator.person_id ? await admin.from("people").select("full_name").eq("id", creator.person_id).single() : { data: null as any };
  const user = `${langRule("auto")}
REUNIÓN: ${m.kind} del ${m.meeting_date} con ${p?.full_name ?? "—"}.
${up ? `La dirigió y subió el lead ${up.full_name}: las recomendaciones son para él/ella, sobre cómo acompañar a su gente.` : "La dirigió Gus (Team Lead): las recomendaciones son para Gus."}
RESUMEN: ${m.summary ?? "—"}
CONTEXTO PREVIO:
${ctx || "—"}

TRANSCRIPCIÓN / NOTAS:
"""
${String(m.transcript ?? "").slice(0, 80000)}
"""`;
  const out = await claudeConTope(admin, who, "coach_recommend", COACH_STYLE, user, tool, 3000);
  const analysis = { ...(m.analysis ?? {}), coaching: (Array.isArray(out.coaching) ? out.coaching : []).slice(0, 2) };   // Cambio 48: máximo 2
  const { error } = await db.from("meetings").update({ analysis }).eq("id", m.id);
  if (error) throw new Error(error.message);
  return { coaching: analysis.coaching };
}

// ---------------------------------------------------------------------
async function ideaSolutions(db: DB, admin: DB, ideaId: string, who: Who, lang?: string) {
  const { data: idea } = await db.from("ideas").select("*").eq("id", ideaId).single();
  if (!idea) throw new Error("Idea no encontrada.");
  const { data: others } = await db.from("ideas").select("title,status,kind").neq("id", ideaId).limit(40);
  const tool = {
    name: "proponer_soluciones",
    description: "Analiza un problema o idea de mejora del equipo y propone alternativas.",
    input_schema: {
      type: "object",
      properties: {
        diagnosis: { type: "string", description: "Qué está pasando realmente / qué se busca lograr (2-3 frases)" },
        questions: { ...strArr, description: "Datos que faltan para decidir (máx. 3)" },
        options: {
          type: "array",
          description: "2-4 alternativas distintas, de la más rápida a la más estructural",
          items: {
            type: "object",
            properties: {
              title: str,
              description: str,
              steps: { ...strArr, description: "Pasos concretos" },
              effort: { type: "string", enum: ["bajo", "medio", "alto"] },
              impact: { type: "string", enum: ["bajo", "medio", "alto"] },
              horizon: { type: "string", enum: ["corto", "mediano", "largo"] },
            },
            required: ["title", "description", "steps", "effort", "impact", "horizon"],
          },
        },
        quick_win: { type: "string", description: "Lo que se puede hacer esta misma semana" },
        related: { ...strArr, description: "Títulos de otras ideas del banco relacionadas, si hay" },
      },
      required: ["diagnosis", "questions", "options", "quick_win", "related"],
    },
  };
  const user = `${langRule(lang)}
Contexto: equipo de operaciones que trabaja con WOMS, Salesforce, PowerApps, Bynder/WebDAM, Landing Pages, Site Services, Postings, QA.
${idea.kind === "problema" ? "PROBLEMA" : "IDEA DE MEJORA"} (${idea.horizon} plazo): ${idea.title}
Detalle: ${idea.description ?? "—"}
${idea.raised_by ? `Lo planteó: ${idea.raised_by}` : ""}

Otras ideas del banco: ${(others ?? []).map((o: any) => `${o.title} [${o.status}]`).join("; ") || "—"}

Propón soluciones prácticas y realistas (herramientas, automatizaciones, cambios de proceso, atajos). Si mencionas una herramienta, di para qué sirve.`;
  const out = await claudeConTope(admin, who, "coach_idea_solutions", COACH_STYLE, user, tool, 3000);
  const { error } = await admin.from("ideas").update({ ai_solutions: out, status: idea.status === "nueva" ? "en análisis" : idea.status }).eq("id", idea.id);
  if (error) throw new Error(error.message);
  return { solutions: out };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function notify(admin: DB, reviewId: string, userId: string) {
  const { data: rv } = await admin.from("reviews").select("*").eq("id", reviewId).single();
  if (!rv || rv.created_by !== userId) throw new Error("Revisión no encontrada.");
  if (rv.emailed) return { emailed: true, already: true };
  const { data: m } = await admin.from("meetings").select("title,meeting_date,kind,person_id,summary").eq("id", rv.meeting_id).single();
  const { data: withP } = m?.person_id ? await admin.from("people").select("full_name").eq("id", m.person_id).single() : { data: null as any };
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { emailed: false, reason: "RESEND_API_KEY is missing" };
  const items = (rv.items ?? []) as any[];
  const KIND_EN: Record<string, string> = { "1-1": "1:1", mensual: "Monthly", grupal: "Group", otro: "Meeting" };
  const title = m?.title || `${KIND_EN[String(m?.kind ?? "")] ?? "Meeting"} with ${withP?.full_name ?? "—"}`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px">
  <h2 style="margin:0 0 8px">${esc(rv.author_name ?? "A lead")} uploaded a meeting</h2>
  <p style="color:#555;margin:0 0 12px">${esc(title)} · ${esc(m?.meeting_date ?? "")}</p>
  ${m?.summary ? `<p>${esc(m.summary)}</p>` : ""}
  <h3 style="margin:16px 0 6px">${items.length ? `Items for you to review (${items.length})` : "Nothing for you to review; this is just a heads-up."}</h3>
  <ul>${items.map((i) => `<li><b>${esc(i.person_name ?? "—")}</b>: ${esc(i.body ?? i.title ?? "")}</li>`).join("")}</ul>
  <p><a href="${esc(APP_URL)}#/validar" style="background:#2459d6;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none">Review in Team Coach</a></p>
</div>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Team Coach <onboarding@resend.dev>",
      to: [NOTIFY_EMAIL],
      subject: `${rv.author_name ?? "A lead"} uploaded "${title}"${items.length ? ` · ${items.length} to review` : ""}`,
      html,
    }),
  });
  if (!r.ok) return { emailed: false, reason: `Resend ${r.status}: ${await r.text()}` };
  await admin.from("reviews").update({ emailed: true }).eq("id", rv.id);
  return { emailed: true };
}

// Cambio 24: traducción al inglés con caché (tabla translations, solo con la clave de servicio)
async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function traducir(admin: any, who: Who, textos: string[]) {
  const lista = [...new Set(textos.filter((x) => typeof x === "string").map((x) => x.slice(0, 3000)).filter((x) => x.trim()))].slice(0, 60);
  if (!lista.length) return {};
  const hashes = await Promise.all(lista.map((x) => sha256("en|" + x)));
  const { data: hechas } = await admin.from("translations").select("hash,result").in("hash", hashes);
  const porHash = new Map((hechas ?? []).map((r: any) => [r.hash, r.result]));
  const faltan = lista.map((x, i) => ({ x, h: hashes[i] })).filter((o) => !porHash.has(o.h));
  if (faltan.length) {
    const tool = {
      name: "traducciones",
      description: "Traducciones al inglés, en el mismo orden.",
      input_schema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } }, required: ["items"] },
    };
    const user = `Translate each item into natural, professional English for a workplace coaching tool. Rules:
- Keep the same order and the same number of items (${faltan.length}).
- Keep people's names, product names (WOMS, Salesforce, SFX, PowerApps, Bamboo), numbers and dates; write dates like "Oct 5".
- If an item is already in English, return it unchanged. Do not add explanations, quotes or notes.
- Short labels (a topic of one to three words) stay short labels, lowercase like the original.

ITEMS (JSON):
${JSON.stringify(faltan.map((o) => o.x))}`;
    // Cambio 44b: solo lo que no está en caché llama a la IA, con los mismos topes de gasto
    const r: any = await claudeConTope(admin, who, "coach_translate", "You are a precise translator from Spanish to English.", user, tool, 4000, Deno.env.get("TRANSLATE_MODEL") ?? "claude-haiku-5-5");
    const out: string[] = Array.isArray(r?.items) ? r.items : [];
    const filas = faltan.map((o, i) => ({ hash: o.h, lang: "en", source: o.x, result: typeof out[i] === "string" && out[i].trim() ? out[i] : o.x }));
    for (const f of filas) porHash.set(f.hash, f.result);
    if (out.length === faltan.length) await admin.from("translations").upsert(filas).then(() => {}, () => {});
  }
  const res: Record<string, string> = {};
  lista.forEach((x, i) => { res[x] = porHash.get(hashes[i]) as string; });
  return res;
}

// Historial de IA (Cambio 17): guarda lo generado con quién y cuándo. Si la tabla no existe, no falla.
async function guardarIA(admin: any, who: Who, personId: string, kind: string, result: unknown, lang?: string) {
  try {
    let nombre = who.isAdmin ? "Gus" : null;
    if (who.myPid) {
      const { data: me } = await admin.from("people").select("full_name").eq("id", who.myPid).maybeSingle();
      nombre = (me as any)?.full_name ?? nombre;
    }
    const { data } = await admin.from("ai_generations")
      .insert({ person_id: personId, kind, result, lang: lang ?? null, created_by: who.userId, created_by_name: nombre ?? "—" })
      .select("id,created_at,created_by_name").single();
    return data ?? null;
  } catch (_) { return null; }
}

// Comprueba que el correo y la contraseña realmente permiten entrar (devuelve el error o null)
async function probarLogin(email: string, password: string): Promise<string | null> {
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!anon) return null;
  const c = createClient(SUPABASE_URL, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) return error.message;
  if (data.session) await c.auth.signOut().catch(() => {});
  return null;
}

// Crea un login. Rol: "lead" si la persona es líder; si no, "member" (ve solo lo suyo).
async function crearAcceso(admin: any, emailIn: string, passwordIn: string, personId: string | null, forzarCambio: boolean) {
  const email = emailIn.trim().toLowerCase();
  const password = passwordIn.trim();
  if (!email.includes("@")) return { ok: false, error: "Correo inválido." };
  if (password.length < 8) return { ok: false, error: "La contraseña debe tener al menos 8 caracteres." };
  let role = "lead";
  if (personId) {
    const { data: p } = await admin.from("people").select("is_lead").eq("id", personId).maybeSingle();
    const { count } = await admin.from("group_leads").select("person_id", { count: "exact", head: true }).eq("person_id", personId);
    role = p?.is_lead || (count ?? 0) > 0 ? "lead" : "member";
  }
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) return { ok: false, error: /already been registered|already exists/i.test(error.message) ? "Ya existe un usuario con este correo." : error.message };
  const { error: pe } = await admin.from("profiles").upsert({ id: data.user.id, email, role, person_id: personId, must_change_password: forzarCambio && role === "member" });
  if (pe) {
    // Sin perfil correcto no se deja la cuenta creada (quedaría con un rol equivocado)
    await admin.auth.admin.deleteUser(data.user.id).catch(() => {});
    return { ok: false, error: `No se pudo guardar el perfil (${pe.message}). No se creó el acceso; vuelve a intentarlo.` };
  }
  if (personId) await admin.from("people").update({ email }).eq("id", personId);
  const check = await probarLogin(email, password);
  if (check) return { ok: false, created: true, user_id: data.user.id, role, error: `Se creó el usuario, pero la contraseña no funciona al entrar: ${check}. Usa "Nueva contraseña".` };
  return { ok: true, user_id: data.user.id, role };
}

// Cambio 31: contraseña nueva para una persona del equipo (solo rol "member"), con cambio obligatorio al entrar
async function nuevaClaveMember(admin: any, userId: string, passwordIn: string) {
  const password = passwordIn.trim();
  if (password.length < 8) return { ok: false, error: "La contraseña debe tener al menos 8 caracteres." };
  const { data: pr } = await admin.from("profiles").select("role, disabled").eq("id", userId).maybeSingle();
  if (!pr || pr.role !== "member") return { ok: false, error: "Solo para personas del equipo (rol Persona)." };
  if (pr.disabled) return { ok: false, error: "El acceso está desactivado." };
  const { data: upd, error } = await admin.auth.admin.updateUserById(userId, { password, email_confirm: true });
  if (error) return { ok: false, error: error.message };
  const { error: pe } = await admin.from("profiles").update({ must_change_password: true }).eq("id", userId);
  if (pe) return { ok: false, error: `La contraseña cambió, pero no se pudo pedir el cambio al entrar (${pe.message}).` };
  const check = upd?.user?.email ? await probarLogin(upd.user.email, password) : null;
  if (check) return { ok: false, error: `La contraseña no funciona al entrar: ${check}` };
  return { ok: true, email: upd?.user?.email ?? null };
}

// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const apikey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    // Cliente con la sesión del usuario → respeta RLS
    const db = createClient(SUPABASE_URL, apikey, { global: { headers: { Authorization: auth } } });
    const { data: { user } } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!user) return json({ error: "Sesión inválida. Vuelve a iniciar sesión." }, 401);
    const { data: me } = await db.from("profiles").select("*").eq("id", user.id).single();
    const isAdmin = me?.role === "admin";
    if (me?.disabled) return json({ error: "Tu acceso está desactivado." }, 403);
    // Cambio 42: solo cuentas creadas por el admin. Una cuenta sin perfil, o una "Persona" sin ficha del equipo
    // (por ejemplo, alguien que se registró solo), no puede usar ninguna acción, tampoco la traducción con IA.
    if (!me || (me.role === "member" && !me.person_id)) return json({ error: "Tu cuenta no está vinculada a una persona del equipo." }, 403);
    const body = await req.json().catch(() => ({}));
    const action = body.action as string;
    const admin0 = createClient(SUPABASE_URL, SERVICE_KEY);
    const who: Who = { userId: user.id, myPid: me?.person_id ?? null, isAdmin };
    // Traducir lo que ya se ve en pantalla: disponible para todos (también las personas del equipo)
    if (action === "translate") return json({ results: await traducir(admin0, who, Array.isArray(body.texts) ? body.texts : []) });
    if (me?.role === "member") return json({ error: "Esta función es solo para líderes." }, 403);

    const admin = createClient(SUPABASE_URL, SERVICE_KEY);

    if (action === "prep") {
      const r = await prep(db, admin, body.person_id, who, body.lang);
      return json({ ...r, generation: await guardarIA(admin, who, body.person_id, "prep", r.prep, body.lang) });
    }
    if (action === "prep_grupal") {   // Cambio 56
      const tipo = body.tipo as TipoGrupal, gid = body.group_id ? String(body.group_id) : null;
      return json(await guardarGrupal(admin, who, tipo, gid, await prepGrupal(db, admin, tipo, gid, who, body.lang)));
    }
    if (action === "analyze") return json(await analyze(db, admin, body.meeting_id, who));
    if (action === "idea_solutions") return json(await ideaSolutions(db, admin, body.idea_id, who, body.lang));
    if (action === "recommend") return json(await recommend(db, admin, body.meeting_id, who));
    if (action === "notify") return json(await notify(admin, body.review_id, user.id));

    if (!isAdmin) return json({ error: "Solo Gus (admin) puede usar esta acción." }, 403);

    if (action === "ideas") {
      const r = await ideas(db, admin, body.person_id, who, body.focus, body.lang);
      await guardarIA(admin, who, body.person_id, "ideas", { focus: body.focus ?? null, titles: r.titles }, body.lang);
      return json(r);
    }

    if (action === "set_access") {
      const id = String(body.user_id ?? "");
      const activo = body.active === true;
      if (!id || id === user.id) return json({ error: "No puedes desactivar tu propio acceso." }, 400);
      const { data: pr } = await admin.from("profiles").select("role").eq("id", id).maybeSingle();
      if (!pr) return json({ error: "Usuario no encontrado." }, 404);
      if (pr.role === "admin") return json({ error: "No se puede desactivar a un admin." }, 400);
      // Cambio 54: primero el perfil. La base (SQL 37) cierra sesiones y avisos en la misma operación, y no deja
      // reactivar a alguien que sigue inactivo en Equipo. El bloqueo del login se confirma después.
      const { error: e2 } = await admin.from("profiles").update({ disabled: !activo }).eq("id", id);
      if (e2) return json({ error: e2.message }, 400);
      const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: activo ? "none" : "876000h" });
      if (error) return json({ error: `El perfil quedó ${activo ? "activo" : "bloqueado"}, pero no se pudo ${activo ? "reactivar" : "bloquear"} el login: ${error.message}` }, 500);
      return json({ ok: true, active: activo });
    }

    if (action === "create_users") {
      const lista = Array.isArray(body.users) ? body.users.slice(0, 25) : [];
      const out: any[] = [];
      for (const u of lista) {
        const r = await crearAcceso(admin, String(u.email ?? ""), String(u.password ?? ""), u.person_id ?? null, true);
        out.push({ person_id: u.person_id ?? null, email: String(u.email ?? "").trim().toLowerCase(), ...r });
      }
      return json({ ok: true, results: out });
    }

    if (action === "reset_passwords") {
      const lista = Array.isArray(body.users) ? body.users.slice(0, 25) : [];
      const out: any[] = [];
      for (const u of lista) out.push({ user_id: String(u.user_id ?? ""), ...(await nuevaClaveMember(admin, String(u.user_id ?? ""), String(u.password ?? ""))) });
      return json({ ok: true, results: out });
    }

    if (action === "create_user" || action === "reset_password") {
      const password = String(body.password ?? "").trim();
      if (password.length < 8) return json({ error: "La contraseña debe tener al menos 8 caracteres." }, 400);
      if (action === "create_user") {
        const r = await crearAcceso(admin, String(body.email ?? ""), password, body.person_id ?? null, false);
        if (r.error) return json({ error: r.error }, r.created ? 500 : 400);
        return json({ ok: true, user_id: r.user_id, role: r.role, verified: true });
      } else {
        const { data: upd, error } = await admin.auth.admin.updateUserById(body.user_id, { password, email_confirm: true });
        if (error) return json({ error: error.message }, 400);
        const check = upd?.user?.email ? await probarLogin(upd.user.email, password) : null;
        if (check) return json({ error: `La contraseña no funciona al entrar: ${check}` }, 500);
        return json({ ok: true, verified: true });
      }
    }
    return json({ error: `Acción desconocida: ${action}` }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
