// Capa de datos: Supabase real. (La versión demo vive en demo.js)
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";
import { quitarDispositivo } from "./avisos.js";
import { codigoPerf } from "./perf/errores.js";

// Cambio 62: la API entrega como máximo 1000 filas por consulta. Se piden todas, por páginas y con orden fijo.
const ORDEN = { group_leads: ["group_id", "person_id"] };
const TABLES = ["groups", "people", "group_leads", "meetings", "insights", "actions", "suggestions", "suggestion_updates", "profiles", "reviews", "ideas"];

// Cambio 54: en el dispositivo no quedan datos del equipo. Al salir se borran los borradores y la copia local del
// dashboard (en una baja, también sus ajustes).
const abrirCopias = () => new Promise((ok, no) => {
  const r = indexedDB.open("coderoad_dash_db", 1);   // la misma base local del dashboard
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
// Lee la copia de Rendimiento de este usuario o, si recibe datos, la guarda
async function copiaPerf(uid, datos) {
  const db = await abrirCopias();
  try {
    const tx = db.transaction("kv", datos ? "readwrite" : "readonly"), kv = tx.objectStore("kv"), k = `u:${uid}:app:rendimiento`;
    const p = datos ? kv.put(datos, k) : kv.get(k);
    await new Promise((ok, no) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => no(tx.error); });
    return p.result ?? null;
  } finally { db.close(); }
}
async function limpiarDispositivo(todo) {
  try { for (const k of Object.keys(sessionStorage)) if (k.startsWith("tc-")) sessionStorage.removeItem(k); } catch (_) {}
  try {
    const abrir = indexedDB.open("coderoad_dash_db", 1);
    abrir.onupgradeneeded = () => abrir.result.createObjectStore("kv");
    await new Promise((ok) => { abrir.onsuccess = abrir.onerror = ok; });
    const db = abrir.result, tx = db.transaction("kv", "readwrite"), kv = tx.objectStore("kv");
    if (todo) kv.clear();
    else kv.getAllKeys().onsuccess = (e) => { for (const k of e.target.result) if (!String(k).endsWith("meta:settings")) kv.delete(k); };
    await new Promise((ok) => { tx.oncomplete = tx.onerror = ok; });
    db.close();
  } catch (_) {}
}

// Chrome puede tardar en responder al quitar los avisos: nunca se espera más de 3 segundos
const conLimite = (p) => Promise.race([p, new Promise((ok) => setTimeout(ok, 3000))]);

export function createApi() {
  let alCerrarAcceso = () => {}, cerrando = false, saliendo = false;
  // Cambio 54: si el admin cerró el acceso, la base rechaza todo con ACCESO_CERRADO y la app sale en el momento
  const conAcceso = async (url, opts) => {
    const r = await fetch(url, opts);
    if (r.status === 403 && String(url).includes("/rest/v1/") && (await r.clone().text().catch(() => "")).includes("ACCESO_CERRADO")) cerrarAcceso();
    return r;
  };
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true }, global: { fetch: conAcceso } });
  // supabase-js no borra la sesión local si el servidor ya la había cerrado (baja o 30 días): se borra aquí
  let alCambiarSesion = () => {};
  const salirAqui = async () => {
    const { error } = await sb.auth.signOut({ scope: "local" }).catch((e) => ({ error: e }));
    if (!error) return;
    try { for (const k of Object.keys(localStorage)) if (/^sb-.+-auth-token/.test(k)) localStorage.removeItem(k); } catch (_) {}
    alCambiarSesion(null);
  };
  async function cerrarAcceso() {
    if (cerrando) return;
    cerrando = true;
    alCerrarAcceso();
    await salirAqui();   // primero la sesión: lo demás no puede retrasarla
    await conLimite(Promise.all([quitarDispositivo(null), limpiarDispositivo(true)]));
    cerrando = false;
  }
  // Funciones de avisos (Edge Function "avisos")
  const fnAvisos = async (action) => {
    const { data, error } = await sb.functions.invoke("avisos", { body: { action } });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) {}
      throw new Error(msg);
    }
    return data;
  };

  const check = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };

  const todas = async (q) => {
    const out = [];
    for (let i = 0; ; i += 1000) { const x = check(await q().range(i, i + 999)) ?? []; out.push(...x); if (x.length < 1000) return out; }
  };
  // Igual, para lo opcional: si falta la tabla devuelve { data: null, error } y la app sigue
  const todasOpc = (q) => todas(q).then((data) => ({ data, error: null }), (error) => ({ data: null, error }));

  return {
    demo: false,
    async session() {
      const { data } = await sb.auth.getSession();
      return data.session;
    },
    onAuth(cb) {
      alCambiarSesion = cb;
      sb.auth.onAuthStateChange((e, s) => { if (e === "SIGNED_OUT" && !cerrando) limpiarDispositivo(false); cb(s); });
    },
    onAccesoCerrado(cb) { alCerrarAcceso = cb; },
    // Cambio 54: la base avisa por Realtime que hay algo nuevo (sin datos) o que el acceso se cerró
    escuchar(userId, cb) {
      let canal = null, vivo = true;
      sb.auth.getSession().then(({ data }) => {
        if (!vivo || !data.session) return;
        sb.realtime.setAuth(data.session.access_token);
        let conectado = false;
        canal = sb.channel("senales-" + userId).on("postgres_changes", { event: "*", schema: "public", table: "senales", filter: `user_id=eq.${userId}` },
          (p) => (p.new?.cerrar ? cerrarAcceso() : cb())).subscribe((s) => { if (s === "SUBSCRIBED") { if (conectado) cb(); conectado = true; } });   // al reconectar, se pone al día
      });
      return () => { vivo = false; if (canal) sb.removeChannel(canal); };
    },
    avisosClave: async () => (await fnAvisos("clave")).clave,
    avisosProbar: () => fnAvisos("probar"),
    misDispositivos: async () => check(await sb.from("push_subs").select("id,endpoint,dispositivo,created_at").order("created_at")) ?? [],
    quitarPush: async (endpoint) => check(await sb.from("push_subs").delete().eq("endpoint", endpoint)),
    async signIn(email, password) {
      saliendo = false;
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === "Invalid login credentials" ? "Correo o contraseña incorrectos." : /banned/i.test(error.message) ? "Tu acceso está desactivado." : error.message);
    },
    async signOut() {
      saliendo = true;
      await conLimite(Promise.all([quitarDispositivo(this), limpiarDispositivo(false)]));
      await salirAqui();   // Cambio 54: solo este dispositivo; los demás siguen abiertos
    },
    async changePassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw new Error(error.message);
      await sb.rpc("password_changed");
    },
    // Cambio 49: fotos de Bamboo (bucket privado "fotos"). Devuelve { bamboo_id: URL firmada por 12 h }.
    // Sin el SQL 33 o sin fotos, devuelve {} y se siguen viendo las iniciales.
    async photoUrls(ids) {
      if (!ids.length) return {};
      const { data, error } = await sb.storage.from("fotos").createSignedUrls(ids.map((id) => `${id}.jpg`), 12 * 3600);
      if (error) return {};
      const out = {};
      for (const r of data ?? []) if (r.signedUrl && !r.error && r.path) out[r.path.replace(/\.jpg$/, "")] = r.signedUrl;
      return out;
    },
    async markSeen(kind) {
      const { data: u } = await sb.auth.getUser();
      if (!u?.user) return;
      const { error } = await sb.from("user_seen").upsert({ user_id: u.user.id, kind, seen_at: new Date().toISOString() }, { onConflict: "user_id,kind" });
      if (error) throw new Error(error.message);
    },
    // Cambio 63: todo se pide a la vez (antes, una consulta detrás de otra). Lo opcional sigue sin romper la app si falta su SQL.
    async loadAll() {
      const hace = (dias) => new Date(Date.now() - dias * 86400000).toISOString();
      const nada = () => ({ data: null, error: { message: "sin respuesta" } });
      const opc = (q) => Promise.resolve(q).catch(nada);
      // Cambio 47: asignaciones temporales. Sin el SQL 31, la función no aparece y todo sigue igual.
      const asignaciones = async () => {
        const [{ data: as, error: ase }, { data: puede }] = await Promise.all([
          todasOpc(() => sb.from("asignaciones").select("*").gte("hasta", hace(120).slice(0, 10)).order("desde", { ascending: false }).order("id")), opc(sb.rpc("can_assign"))]);
        const asig = { available: !ase, lista: as ?? [], puede: !ase && !!puede, proyectos: [], personas: [] };
        if (asig.puede) {
          // Cambio 51: ¿ya existe la hora de inicio? Sin el SQL 34, el formulario no la pide.
          const [{ data: pr }, { data: ps }, hora] = await Promise.all([
            sb.from("asignacion_proyectos").select("*").order("orden").order("nombre"), sb.rpc("personas_para_asignar"), sb.from("asignaciones").select("hora_inicio").limit(1)]);
          asig.proyectos = pr ?? []; asig.personas = ps ?? []; asig.conHora = !hora.error;
        }
        return asig;
      };
      const [res, inc, us, ac, mm, fb, nv, asig, cf, uu, fe, en, pg, lids, shared] = await Promise.all([
        Promise.all(TABLES.map((t) => todas(() => (ORDEN[t] ?? ["created_at", "id"]).reduce((q, c) => q.order(c), sb.from(t).select("*"))))),
        todasOpc(() => sb.from("incidents").select("*").order("occurred_on", { ascending: false }).order("created_at", { ascending: false }).order("id")),
        opc(sb.from("user_seen").select("*")),
        todasOpc(() => sb.from("action_comments").select("*").order("created_at").order("id")),
        opc(sb.rpc("my_meetings")),
        todasOpc(() => sb.from("ai_feedback").select("*").gte("created_at", hace(90)).order("created_at", { ascending: false }).order("id")),
        todasOpc(() => sb.from("bamboo_novedades").select("*").order("detected_at", { ascending: false }).order("bamboo_id")),
        asignaciones(),
        opc(sb.from("app_config").select("value").eq("key", "avisos").maybeSingle()),
        opc(sb.from("uno_a_uno").select("*").order("fecha")),
        todasOpc(() => sb.from("feedback").select("*").order("created_at", { ascending: false }).order("id")),
        opc(sb.from("feedback_encuesta").select("*")),
        opc(sb.from("preps_grupales").select("id").limit(1)),
        opc(sb.rpc("lead_ids")),
        opc(sb.rpc("shared_meetings")),
      ]);
      const out = {};
      TABLES.forEach((t, i) => (out[t] = res[i]));
      // Incidencias (Cambio 18): si la tabla aún no existe, la app sigue igual
      out.incidents = inc.data ?? []; out.incidents_error = inc.error?.message ?? null;
      // Campanita (Cambio 19): hasta cuándo revisé cada sección. Sin la tabla, todo sigue igual.
      out.user_seen = us.data ?? []; out.user_seen_error = us.error?.message ?? null;
      // Cambio 20: comentarios en pendientes y "mis reuniones" (solo personas del equipo). Sin el SQL, todo sigue igual.
      out.action_comments = ac.data ?? []; out.action_comments_error = ac.error?.message ?? null;
      out.my_meetings = mm.data ?? [];
      // Cambio 44: qué sugerencias de la IA aceptó o rechazó cada líder (últimos 90 días). Sin el SQL 30, queda vacío.
      out.ai_feedback = fb.data ?? [];
      // Cambio 52: personas nuevas o que salieron de Bamboo (solo el admin recibe filas). Sin el SQL 35, queda vacío.
      out.novedades = nv.data ?? [];
      out.asig = asig;
      // Cambio 54: quién ya tiene los avisos y los próximos 1:1 de este líder. Sin el SQL 37, quedan en null y no aparecen.
      out.avisos_config = cf.data?.value ?? null; out.uno_a_uno = uu.error ? null : uu.data ?? [];
      // Cambio 55: feedback (cada quien el suyo; el admin, todo) y encuesta de la primera semana. Sin el SQL 38, quedan en null y no aparecen.
      out.feedback = fe.error ? null : fe.data ?? []; out.feedback_encuesta = en.error ? null : en.data ?? [];
      // Cambio 56: preparación de reuniones grupales. Sin el SQL 39 no aparece.
      out.prep_grupal = !pg.error;
      // Quiénes son líderes (aunque no sean de mis grupos)
      out.lead_ids = (lids.data ?? []).map((x) => (typeof x === "string" ? x : x.lead_ids ?? Object.values(x)[0]));
      // Reuniones que Gus compartió con un lead: solo resumen y temas
      for (const m of shared.data ?? []) {
        if (!out.meetings.some((x) => x.id === m.id))
          out.meetings.push({ ...m, shared: true, analysis: m.next_topics ? { next_meeting_topics: m.next_topics } : null });
      }
      return out;
    },
    // Cambio 13: datos de Bamboo. Se cargan aparte y sin romper la app si todavía no se corrió 06_bamboo.sql.
    async loadBamboo({ admin, member } = {}) {
      const todo = async (q) => {           // pagina de a 1000 filas (límite de la API)
        const out = [];
        for (let i = 0; ; i += 1000) {
          const { data, error } = await q().range(i, i + 999);
          if (error) throw new Error(error.message);
          out.push(...(data ?? []));
          if (!data || data.length < 1000) return out;
        }
      };
      const d = new Date();
      const desde = new Date(d.getFullYear(), d.getMonth() - 2, 1).toISOString().slice(0, 10);
      try {
        const [employees, days, goals, training, pto, log, aprobacion] = await Promise.all([
          todo(() => sb.from("bamboo_employees").select("*").order("bamboo_id")),
          // La persona del equipo carga todo su historial (solo sus días); líderes y Gus, los últimos meses
          todo(() => (member ? sb.from("bamboo_days").select("*") : sb.from("bamboo_days").select("*").gte("day", desde)).order("bamboo_id").order("day")),
          todo(() => sb.from("bamboo_goals").select("*").order("bamboo_id")),
          todo(() => sb.from("bamboo_training").select("*").order("bamboo_id")),
          todo(() => sb.from("bamboo_pto").select("*").order("bamboo_id")),
          // Cambio 21: el registro completo solo lo ve Gus; los demás, la última actualización (si falta el SQL 15, una lista vacía)
          admin ? sb.from("bamboo_sync_log").select("*").order("started_at", { ascending: false }).limit(15).then(check)
            : sb.rpc("last_sync").then(({ data, error }) => (error ? sb.from("bamboo_sync_log").select("finished_at,ok").eq("ok", true).order("finished_at", { ascending: false }).limit(1).then(({ data: d }) => d ?? []) : data ?? [])),
          // Cambio 65: horas aprobadas en Bamboo. Sin el SQL 48, queda vacío y la columna no aparece.
          member ? [] : todo(() => sb.from("bamboo_aprobacion").select("bamboo_id,mes,registros,aprobados").gte("mes", desde).order("bamboo_id").order("mes")).catch(() => []),
        ]);
        // Cambio 52: quien ya salió conserva su historial, pero no aparece en Horas ni en Reglas
        const out = { available: true, employees: employees.filter((e) => !e.left_at), salieron: employees.filter((e) => e.left_at), days, goals, training, pto, log, aprobacion };
        // Feriados y cambios por persona: los ven todos los líderes (si las tablas aún no existen, quedan vacíos)
        const suave = (t, orden) => todo(() => (orden ? sb.from(t).select("*").order(orden, { ascending: false }) : sb.from(t).select("*"))).catch(() => []);
        const [holidays, config, choices, moves] = await Promise.all([suave("rule_holidays"), suave("rule_config"), suave("holiday_choices"), suave("holiday_moves")]);
        out.rules = { holidays, config, choices, moves };
        if (admin) {
          const [schedules, excluded, changes] = await Promise.all([suave("rule_schedules"), suave("rule_excluded"), suave("rule_changes", "at")]);
          // Cambio 53: cargas de feriados desde archivo. null = falta correr el SQL 36
          const cargas = await sb.from("rule_holiday_batches").select("*").order("at", { ascending: false }).limit(10).then(({ data, error }) => (error ? null : data ?? []));
          Object.assign(out.rules, { schedules, excluded, cargas, changes: changes.slice(0, 200) });
        }
        return out;
      } catch (e) {
        return { available: false, error: e.message };
      }
    },
    // Cambio 28: rendimiento (datos del Performance Dashboard en el schema perf). Cada uno recibe solo lo que puede ver.
    // Cambio 66: una sola respuesta con los resúmenes ya calculados (49_performance_estable.sql). Con la versión de la copia,
    // la base contesta { igual: true } si nada cambió. Cada parte que falla viene en "errores" y las demás llegan.
    async loadPerf({ desde, desdeHorario, version = null, signal }) {
      const pf = sb.schema("perf");
      const r = await pf.rpc("rendimiento", { p_desde: desde, p_desde_horario: desdeHorario, p_version: version }).abortSignal(signal);
      if (!r.error) return { available: true, ...r.data };
      if (r.error.code !== "PGRST202" && r.error.code !== "42883") {
        const codigo = codigoPerf(r.error, r.status);
        return { available: false, error: codigo === "PERF-RED" ? "La base no respondió. Revisa tu conexión." : r.error.message, codigo };
      }
      // Sin el SQL 49: como antes, una consulta por parte
      const todo = async (q) => {           // pagina de a 1000 filas (límite de la API)
        const out = [];
        for (let i = 0; ; i += 1000) {
          const { data, error, status } = await q().range(i, i + 999).abortSignal(signal);
          if (error) throw Object.assign(new Error(error.message), { codigo: codigoPerf(error, status) });
          out.push(...(data ?? []));
          if (!data || data.length < 1000) return out;
        }
      };
      const partes = {
        people: () => todo(() => pf.from("people").select("id, full_name, active, tc_person_id").order("id")),
        casos: () => todo(() => pf.rpc("resumen_casos", { p_desde: desde }).order("person_id").order("mes").order("proyecto")),
        qa: () => todo(() => pf.rpc("resumen_qa", { p_desde: desde }).order("person_id").order("mes")),
        horario: () => todo(() => pf.rpc("resumen_horario", { p_desde: desdeHorario }).order("person_id").order("hora").order("dia")),
        // Cambio 35: Deliverables Used de Copywriters por persona y mes
        entregables: () => todo(() => pf.rpc("resumen_entregables", { p_desde: desde }).order("person_id").order("mes")),
        // Cambio 33: grupos del dashboard para repartir en Primary / SEO / Copywriters (a un líder sin permiso de subida la base no le entrega la fila)
        equipos: () => pf.from("app_settings").select("value").eq("key", "team_config").maybeSingle().then(({ data }) => data?.value ?? null),
      };
      const out = { available: true, version: null, errores: [] };
      await Promise.all(Object.entries(partes).map(([seccion, pedir]) => pedir().then((x) => { out[seccion] = x; },
        (e) => out.errores.push({ seccion, codigo: e.codigo ?? "PERF-SQL", detalle: e.message }))));
      return out;
    },
    // Cambio 66: copia de Rendimiento en este dispositivo, por usuario. Se borra al salir (limpiarDispositivo).
    async perfLeer() {
      const { data } = await sb.auth.getSession();
      return data.session ? conLimite(copiaPerf(data.session.user.id)) : null;
    },
    async perfGuardar(datos) {
      const { data } = await sb.auth.getSession();
      if (data.session && !saliendo && !cerrando) await copiaPerf(data.session.user.id, datos).catch(() => {});
    },
    registrarErrores: async (lista) => check(await sb.schema("perf").rpc("registrar_errores", { p_lista: lista })),
    // Cambio 57: coverage, capacidad y rotación. Sin el SQL 40 no aparece y el resto sigue igual.
    async loadCoverage() {
      const d = new Date(), mes = (n) => new Date(Date.UTC(d.getFullYear(), d.getMonth() + n, 1));
      const desde = mes(-3).toISOString().slice(0, 10), hasta = new Date(mes(4) - 86400000).toISOString().slice(0, 10);
      const todo = async (q) => { const out = []; for (let i = 0; ; i += 1000) { const x = check(await q().range(i, i + 999)) ?? []; out.push(...x); if (x.length < 1000) return out; } };
      try {
        const [gente, dias, turnos, dailies, fuera, feriados, dailiesPto, cfg, puede, ptoGrupos] = await Promise.all([
          this.rpc("coverage_gente"),
          todo(() => sb.from("coverage_dias").select("day,motivo").gte("day", desde).order("day")),
          todo(() => sb.from("coverage_turnos").select("*").gte("day", desde).order("day").order("person_id")),
          todo(() => sb.from("dailies_lead").select("*").gte("semana", desde).order("semana").order("daily")),
          this.rpcTodo("coverage_fuera", { p_desde: desde, p_hasta: hasta }),
          this.rpcTodo("coverage_feriados", { p_desde: desde, p_hasta: hasta }),
          this.rpc("dailies_con_pto"),
          sb.from("app_config").select("value").eq("key", "coverage").maybeSingle().then(check),
          this.rpc("can_assign"),
          this.rpcTodo("coverage_grupos_pto").catch(() => null),   // Cambio 64: sin el SQL 47 no hay filtro y se ve todo el PTO
        ]);
        const out = { available: true, ptoGrupos: ptoGrupos?.length ? ptoGrupos.map((x) => x.person_id ?? x) : null, desde, hasta, gente: gente ?? [], dias, turnos, dailies, fuera, feriados, dailiesPto: dailiesPto ?? [], umbral: cfg?.umbral ?? 80, puede: !!puede, metas: [], cargas: [], cambios: [] };
        if (puede) [out.metas, out.cargas, out.cambios] = await Promise.all([
          todo(() => sb.from("coverage_metas").select("*").gte("day", desde).order("day")),
          sb.from("coverage_cargas").select("id,at,by_name,file_name,meses,dias,undone_at").order("at", { ascending: false }).limit(12).then(check),
          sb.from("coverage_cambios").select("*").order("at", { ascending: false }).limit(200).then(check),
        ]);
        // Cambio 58: tabla de áreas. La base entrega a cada quien solo lo suyo; el área primaria, a todos. Sin el SQL 41 queda en null.
        try {
          const [primarias, filas, cambios] = await Promise.all([this.rpc("areas_primarias"), todo(() => sb.from("persona_areas").select("*").order("orden").order("id")),
            puede ? sb.from("areas_cambios").select("*").order("id", { ascending: false }).limit(200).then(check) : []]);
          out.areas = { primarias: primarias ?? [], filas, cambios };
        } catch (_) { out.areas = null; }
        // Cambio 61: quién aparece en la vista del cliente. null = falta el SQL 44 (la vista no se puede exportar).
        out.cliente = null;
        if (puede) try {
          const gente = await this.rpcTodo("coverage_cliente_gente");
          const [grupos, personas] = await Promise.all([sb.from("coverage_cliente_grupos").select("group_id").then(check), sb.from("coverage_cliente_personas").select("*").then(check)]);
          out.cliente = { gente: (gente ?? []).map((x) => x.person_id ?? x), grupos: (grupos ?? []).map((x) => x.group_id), personas: personas ?? [] };   // grupos y personas: solo el admin recibe filas
        } catch (_) { /* sin el SQL 44 */ }
        return out;
      } catch (e) { return { available: false, error: e.message }; }
    },
    // Cambio 59: Tips & Tricks y Request Log. Sin el SQL 42 no aparecen y el resto sigue igual.
    async loadTips() {
      try {
        const [lista, lecturas, sinLeer] = await Promise.all([
          todas(() => sb.from("tips").select("*").order("created_at", { ascending: false }).order("id")),
          this.todasLasFilas(() => sb.from("tip_lecturas").select("*").order("tip_id").order("user_id")),
          this.rpcTodo("tips_sin_leer"),
        ]);
        return { available: true, lista: lista ?? [], lecturas, sinLeer };
      } catch (e) { return { available: false, error: e.message, lista: [], lecturas: [], sinLeer: [] }; }
    },
    async loadPedidos() {
      try {
        const [puede, grupos, resumen, personas, lista] = await Promise.all([
          this.rpc("pedidos_puede"),
          sb.from("pedidos_grupos").select("*").order("id").then(check),
          this.rpcTodo("pedidos_resumen"),
          this.rpc("pedidos_personas"),
          this.todasLasFilas(() => sb.from("pedidos").select("*").order("fecha", { ascending: false }).order("created_at", { ascending: false }).order("id")),
        ]);
        const [gente, importaciones, registradores] = await Promise.all([
          puede ? this.rpc("pedidos_gente") : [],
          puede === "todo" ? sb.from("pedidos_importaciones").select("*").order("at", { ascending: false }).limit(20).then(check) : [],
          puede === "todo" ? sb.from("pedidos_registradores").select("user_id").then(check) : [],
        ]);
        return { available: true, puede, grupos, resumen, personas: personas ?? [], lista, gente: gente ?? [], importaciones: importaciones ?? [], registradores: (registradores ?? []).map((x) => x.user_id) };
      } catch (e) { return { available: false, error: e.message }; }
    },
    async todasLasFilas(q) {   // consulta con más de 1000 filas
      const out = [];
      for (let i = 0; ; i += 1000) { const x = check(await q().range(i, i + 999)) ?? []; out.push(...x); if (x.length < 1000) return out; }
    },
    async rpcTodo(name, args) {   // rpc con más de 1000 filas
      const out = [];
      for (let i = 0; ; i += 1000) { const x = check(await sb.rpc(name, args).range(i, i + 999)) ?? []; out.push(...x); if (x.length < 1000) return out; }
    },
    async syncBamboo() {
      const { data, error } = await sb.functions.invoke("bamboo-sync", { body: { source: "boton" } });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) {}
        throw new Error(msg);
      }
      if (data?.error) throw new Error(data.error);
      return data;
    },
    // Cambio 61: carga única del PTO de meses anteriores (solo admin)
    async cargarPto(desde) {
      const { data, error } = await sb.functions.invoke("bamboo-sync", { body: { source: "historial", desde } });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) {}
        throw new Error(msg);
      }
      // Una versión anterior de la función ignora "historial" y hace la actualización normal
      if (!data?.hasta) throw new Error("Falta publicar la función bamboo-sync nueva.");
      return data;
    },
    // Tras un cambio de feriado: pide actualizar (el servidor lo limita a una vez cada 3 min)
    // Historial de IA de una persona (si la tabla aún no existe, vacío)
    async aiHistory(personId) {
      const { data, error } = await sb.from("ai_generations").select("*").eq("person_id", personId).order("created_at", { ascending: false }).limit(30);
      return error ? [] : data ?? [];
    },
    async requestSync() {
      try { const { data } = await sb.functions.invoke("bamboo-sync", { body: { source: "regla" } }); return data; } catch (_) { return null; }
    },
    // Cambio 48: lectura genérica (la usan la preparación de 1:1 y el perfil de liderazgo)
    async select(table, match = {}, { order, desc = false, limit = 500 } = {}) {
      let q = sb.from(table).select("*").match(match).limit(limit);
      if (order) q = q.order(order, { ascending: !desc });
      return check(await q) ?? [];
    },
    // Cambio 51: asignaciones no canceladas de estas personas que tocan esas fechas (para avisar si se cruzan)
    async asignacionesEntre(ids, desde, hasta) {
      return check(await sb.from("asignaciones").select("*").in("person_id", ids).neq("estado", "cancelada").lte("desde", hasta).gte("hasta", desde)) ?? [];
    },
    async removeWhere(table, match) {
      return check(await sb.from(table).delete().match(match));
    },
    async upsert(table, rows) {
      return check(await sb.from(table).upsert(rows).select());
    },
    async insert(table, rows) {
      return check(await sb.from(table).insert(rows).select());
    },
    async update(table, id, patch) {
      return check(await sb.from(table).update(patch).eq("id", id).select());
    },
    async updateWhere(table, match, patch) {
      return check(await sb.from(table).update(patch).match(match).select());
    },
    async rpc(name, args) {
      return check(await sb.rpc(name, args));
    },
    async remove(table, id) {
      return check(await sb.from(table).delete().eq("id", id));
    },
    async fn(action, payload = {}) {
      const { data, error } = await sb.functions.invoke("coach", { body: { action, ...payload } });
      if (error) {
        let msg = error.message;
        try {
          const j = await error.context.json();
          if (j?.error) msg = j.error;
        } catch (_) {}
        throw new Error(msg);
      }
      if (data?.error) throw new Error(data.error);
      return data;
    },
  };
}
