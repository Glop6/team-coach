// =====================================================================
//  Cambio 22: textos que vienen del servidor (Bamboo, reglas, errores) en inglés.
//  El servidor sigue guardando su texto de siempre (así la lógica de horas queda
//  igual a Bamboo Check); acá se traduce al mostrarlo cuando la app está en inglés.
//  Lo que escribe una persona (notas, motivos, comentarios) no se toca, salvo las fechas.
// =====================================================================
const MES = { ene: "Jan", feb: "Feb", mar: "Mar", abr: "Apr", may: "May", jun: "Jun", jul: "Jul", ago: "Aug", sep: "Sep", oct: "Oct", nov: "Nov", dic: "Dec" };
const DIA = { Lun: "Mon", Mar: "Tue", "Mié": "Wed", Jue: "Thu", Vie: "Fri", "Sáb": "Sat", Dom: "Sun" };
const CLAVE = { lun: "Mon", mar: "Tue", mie: "Wed", jue: "Thu", vie: "Fri", sab: "Sat", dom: "Sun" };
const M = "(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)";
const fecha = (d, m) => `${MES[m]} ${Number(d)}`;
/** "12 oct" → "Oct 12" (también dentro de un texto). */
export const fechasEn = (s) => s
  .replace(new RegExp(`\\b(Lun|Mar|Mié|Jue|Vie|Sáb|Dom) (\\d{1,2}) ${M}\\b`, "g"), (_, w, d, m) => `${DIA[w]} ${fecha(d, m)}`)
  .replace(new RegExp(`\\b(\\d{1,2}) ${M}\\b`, "g"), (_, d, m) => fecha(d, m));

const PAIS = { "México": "Mexico", "Perú": "Peru", "Panamá": "Panama", "República Dominicana": "Dominican Republic", "España": "Spain", "Brasil": "Brazil", "Estados Unidos": "United States" };
const pais = (p) => PAIS[p] ?? p;

// Frases fijas que arma el servidor (en orden: las más largas primero)
const REGLAS = [
  // Errores de la base y de las funciones
  [/^La ciudad "(.+)" no tiene feriado cargado para este país\.$/, (_, c) => `The city "${c}" has no holiday loaded for this country.`],
  [/^El (\d{4}-\d{2}-\d{2}) no es feriado en el país de esta persona\.$/, (_, d) => `${d} is not a holiday in this person's country.`],
  [/^No encontré a "(.+)" en los datos de Bamboo\..*$/, (_, n) => `Couldn't find "${n}" in the Bamboo data. Update from Bamboo and check how the name is spelled.`],
  // Cambio 47: asignaciones temporales
  [/^Para (.+) hay que escribir el caso o la tarea\.$/, (_, p) => `For ${p} you need to enter the case or task.`],
  [/^Para (.+) el detalle debe incluir el número de caso\.$/, (_, p) => `For ${p} the detail must include the case number.`],
  [/^El proyecto "(.+)" no está en la lista\.$/, (_, p) => `The project "${p}" is not on the list.`],
  [/^Elige a qué hora vas a trabajar en esta asignación\.$/, () => "Choose what time you'll work on this assignment."],
  [/^El horario no es válido: usa medias horas y bloques que no se superpongan\.$/, () => "The schedule isn't valid: use half hours and blocks that don't overlap."],
  [/^Esta asignación no se puede cambiar\.$/, () => "This assignment can't be changed."],
  // Cambio 52: personas desde Bamboo
  [/^Esta persona de Bamboo ya está vinculada a "(.+)"\.$/, (_, n) => `This Bamboo person is already linked to "${n}".`],
  [/^Ya existe "(.+)" en Team Coach\. Usa "Vincular a alguien que ya existe"\.$/, (_, n) => `"${n}" already exists in Team Coach. Use "Link to someone who already exists".`],
  [/^Ya hay otra persona llamada "(.+)"\. Agrégala.*$/, (_, n) => `There is already another person named "${n}". Add them from Access with a different name and pick their Bamboo record.`],
  [/^Próximas ausencias: falta correr (.+)$/, (_, f) => `Upcoming time off: ${f} hasn't been run yet`],
  [/^No pude leer las próximas ausencias: (.+)$/, (_, e) => `Couldn't read upcoming time off: ${e}`],
  [/^Personas: falta correr (.+)$/, (_, f) => `People: ${f} hasn't been run yet`],
  [/^Personas: no se pudo consultar a (\d+) que ya no aparecen; se reintenta en la próxima$/, (_, n) => `People: couldn't check ${n} who no longer appear; will retry on the next update`],
  [/^Personas: faltan (\d+) de golpe en Bamboo; no se inactivó a nadie\. Revísalas en Equipo$/, (_, n) => `People: ${n} went missing from Bamboo at once; nobody was set to inactive. Review them in Team`],
  [/duplicate key value violates unique constraint "people_full_name_key"/, () => "Someone with that name already exists in Team Coach."],
  [/duplicate key value violates unique constraint "people_email_key"/, () => "Someone with that email already exists in Team Coach."],
  [/^Acción desconocida: (.*)$/, (_, a) => `Unknown action: ${a}`],
  [/^La contraseña no funciona al entrar: (.*)$/, (_, e) => `The password doesn't work to sign in: ${e}`],
  [/^Se creó el usuario, pero la contraseña no funciona al entrar: (.*)\. Usa "Nueva contraseña"\.$/, (_, e) => `The user was created, but the password doesn't work to sign in: ${e}. Use "New password".`],
  [/^No se pudo guardar el perfil \((.*)\)\. No se creó el acceso; vuelve a intentarlo\.$/, (_, e) => `Couldn't save the profile (${e}). The login wasn't created; try again.`],
  [/^Se (reactivó|bloqueó) el login, pero no se pudo marcar el perfil: (.*)$/, (_, a, e) => `The login was ${a === "reactivó" ? "reactivated" : "blocked"}, but the profile couldn't be updated: ${e}`],
  [/new row violates row-level security policy.*/, () => "You don't have permission to do that."],
  [/^permission denied for table .*/, () => "You don't have permission to do that."],
  // Horas (Bamboo): motivo del día (la frase de feriado movido va antes que la regla general "Feriado X: ")
  [/^Feriado del (\d{1,2} \w{3}) movido al (\d{1,2} \w{3})(?: por ([^:.]+))?(?:: (.*))?\.$/, (_, a, b, q, n) => `Holiday on ${a} moved to ${b}${q ? ` by ${q}` : ""}${n ? `: ${n}` : ""}.`],
  [/^Día no laborable según su horario$/, () => "Non-working day per their schedule"],
  [/En coverage el (\d{2})\/(\d{2})/g, (_, d, m) => `On coverage on ${Number(m)}/${Number(d)}`],   // Cambio 57: nota del feriado movido
  [/Feriado ([^:·]+): /g, (_, p) => `Holiday ${pais(p.trim())}: `],
  [/ \(medio día\)/g, () => " (half day)"],
  [/ \(ciudad elegida en Reglas por ([^,)]+)(, [^)]*)?\)/g, (_, q, f) => ` (city chosen in Rules by ${q}${f ?? ""})`],
  [/ \(movido del (\d{1,2} \w{3})( en Reglas por ([^,:)]+)(, \d{1,2} \w{3})?)?(: ([^)]*))?\)/g, (_, d, _a, q, f, _b, n) => ` (moved from ${d}${q ? ` in Rules by ${q}${f ?? ""}` : ""}${n ? `: ${n}` : ""})`],
  [/\b(\S+) aprobado\b/g, (_, x) => `${x} approved`],
  // Observaciones en Horas
  [/^Feriado regional de (.+?)(?: \(elegido por (.+)\))?\.$/, (_, r, q) => `Regional holiday of ${r}${q ? ` (chosen by ${q})` : ""}.`],
  [/^Registró ([\d.,]+)h el (\d{1,2} \w{3}); se esperaban ([\d.,]+)h \((.*)\)\.$/, (_, h, d, e, m) => `Logged ${h}h on ${d}; ${e}h expected (${m}).`],
  [/^Registró ([\d.,]+)h el (\d{1,2} \w{3}), que era /, (_, h, d) => `Logged ${h}h on ${d}, which was `],
  [/feriado \(([^)]*)\)\. /g, (_, n) => `a holiday (${n}). `],
  [/\bPTO\. Si cambió/g, () => "PTO. Si cambió"],
  [/día no laborable según su horario\. /g, () => "a non-working day per their schedule. "],
  [/Posible cambio de feriado al (\d{1,2} \w{3}) \(0h con comentario: (“.*”)\)\. Valídalo o activa el análisis con IA\./g, (_, d, c) => `Possible holiday swap to ${d} (0h with comment: ${c}). Validate it or turn on AI analysis.`],
  [/Si cambió de día, debería haber otro día en 0 con comentario\./g, () => "If they swapped days, another day should show 0h with a comment."],
  [/^Comentario del (\d{1,2} \w{3}): /, (_, d) => `Comment on ${d}: `],
  [/^Más horas de lo esperado \(([\d.,]+)h\/día\): (.*)\. Total \+([\d.,]+)h en proyecto principal\.$/, (_, h, det, t) => `More hours than expected (${h}h/day): ${det}. Total +${t}h on the main project.`],
  [/^País no detectado en BambooHR: no se aplicaron feriados\.$/, () => "Country not detected in BambooHR: holidays weren't applied."],
  [/^No hay feriados de (.+) cargados en Reglas: no se aplicaron feriados\.$/, (_, p) => `No holidays for ${pais(p)} loaded in Rules: holidays weren't applied.`],
  [/^País no detectado/, () => "Country not detected"],
  [/Horario (lun|mar|mie|jue|vie|sab|dom) a (lun|mar|mie|jue|vie|sab|dom)/, (_, a, b) => `Schedule ${CLAVE[a]} to ${CLAVE[b]}`],
  [/Horario ((?:lun|mar|mie|jue|vie|sab|dom)(?:, (?:lun|mar|mie|jue|vie|sab|dom))*)/, (_, l) => `Schedule ${l.split(", ").map((k) => CLAVE[k]).join(", ")}`],
  // Incidencias automáticas (detalle)
  [/: sin registro/g, () => ": not logged"],
  [/: ([\d.,]+) de ([\d.,]+)h/g, (_, a, b) => `: ${a} of ${b}h`],
  [/h en feriado sin comentario/g, () => "h on a holiday with no comment"],
  [/h en PTO sin comentario/g, () => "h on PTO with no comment"],
  [/h en día libre sin comentario/g, () => "h on a day off with no comment"],
  [/h \(más de ([\d.,]+)h\) sin comentario/g, (_, e) => `h (over ${e}h) with no comment`],
  // Avisos y resumen de la sincronización (solo Gus)
  [/^(\d+) personas · semana: (\d+) con horas pendientes · mes: (\d+)$/, (_, p, s, m) => `${p} people · week: ${s} with pending hours · month: ${m}`],
  [/^No pude leer el PTO aprobado: /, () => "Couldn't read approved PTO: "],
  [/^Vacaciones: /, () => "Time off: "],
  [/^Horas aprobadas: falta correr (.+)$/, (_, f) => `Approved hours: ${f} hasn't been run yet`],   // Cambio 65
  [/^Horas aprobadas: Bamboo no devolvió el estado de aprobación$/, () => "Approved hours: Bamboo didn't return the approval status"],
  [/^Fecha de ingreso: (falta correr (.+)$)?/, (_, x, f) => "Hire date: " + (x ? `${f} hasn't been run yet` : "")],
  [/: sin permiso en BambooHR$/, () => ": no permission in BambooHR"],
  [/: no se pudo leer a (\d+) de (\d+) personas$/, (_, a, b) => `: couldn't read ${a} of ${b} people`],
  [/^No pude enlazar a (.+?): /, (_, n) => `Couldn't link ${n}: `],
  [/^No pude registrar incidencias: /, () => "Couldn't log incidents: "],
  [/^Países sin feriados cargados: (.*)$/, (_, l) => `Countries without holidays loaded: ${l.split(", ").map(pais).join(", ")}`],
  [/^No hay feriados cargados para (.+)\.$/, (_, l) => `No holidays loaded for ${l}.`],
  [/^Bamboo \(automático\)$/, () => "Bamboo (automatic)"],
  [/^Goal sin título$/, () => "Untitled goal"],
];

/** Frases exactas (errores fijos). */
const EXACTAS = {
  "No se puede cambiar quién creó el pendiente.": "You can't change who created the follow-up.",
  "Para anular una incidencia hay que escribir el motivo.": "To void an incident you must write the reason.",
  "Solo Gus puede cambiar a quién se refiere este registro.": "Only Gus can change who this record is about.",
  "Solo Gus puede cambiar el texto del pendiente o su reunión.": "Only Gus can change the follow-up's text or its meeting.",
  "Solo Gus puede reactivar una incidencia anulada.": "Only Gus can reactivate a voided incident.",
  "Solo el admin puede crear grupos desde Bamboo.": "Only the admin can create groups from Bamboo.",
  "Solo puedes reactivar las incidencias que anulaste tú. Las demás las reactiva Gus.": "You can only reactivate incidents you voided. Gus reactivates the rest.",
  "Solo quien creó el pendiente, el líder de esa persona o Gus pueden cambiar el responsable, la fecha o la prioridad.": "Only the creator, the person's lead or Gus can change the owner, due date or priority.",
  "Esta función es solo para líderes.": "This feature is for leads only.",
  "Falta el secreto BAMBOO_API_KEY en Supabase (Edge Functions → Secrets).": "The BAMBOO_API_KEY secret is missing in Supabase (Edge Functions → Secrets).",
  "Falta el secreto ANTHROPIC_API_KEY en Supabase (Edge Functions → Secrets).": "The ANTHROPIC_API_KEY secret is missing in Supabase (Edge Functions → Secrets).",
  "La contraseña debe tener al menos 8 caracteres.": "The password must be at least 8 characters.",
  "No autorizado.": "Not authorized.",
  "Sesión inválida. Vuelve a iniciar sesión.": "Invalid session. Please sign in again.",
  "Solo Gus (admin) puede usar esta acción.": "Only Gus (admin) can use this action.",
  "Solo Gus puede actualizar desde Bamboo.": "Only Gus can update from Bamboo.",
  "La base no respondió. Revisa tu conexión.": "The database didn't respond. Check your connection.",
  "Falta correr 44_capacidad_unificada.sql en Supabase.": "44_capacidad_unificada.sql still needs to be run in Supabase.",
  "Falta publicar la función bamboo-sync nueva.": "The new bamboo-sync function still needs to be deployed.",
  "Fecha de inicio no válida para cargar el PTO.": "Invalid start date to load PTO.",
  "Bamboo no devolvió ausencias para esos meses. No se cambió nada.": "Bamboo returned no time off for those months. Nothing was changed.",
  "Ya hay una actualización en curso; espera un minuto.": "An update is already running; wait a minute.",
  "Se reflejará en la próxima actualización.": "It will show in the next update.",
  "Bamboo no devolvió el usuario de la API key.": "Bamboo didn't return the API key's user.",
  "Idea no encontrada.": "Idea not found.",
  "La IA no devolvió JSON.": "The AI didn't return JSON.",
  "La IA no devolvió el formato esperado. Vuelve a intentarlo.": "The AI didn't return the expected format. Try again.",
  "La reunión no tiene texto.": "The meeting has no text.",
  "La reunión no tiene transcripción o notas.": "The meeting has no transcript or notes.",
  "No encontré personas a tu cargo en Bamboo (revisa que el campo Supervisor esté visible).": "No people reporting to you were found in Bamboo (check that the Supervisor field is visible).",
  "Persona no encontrada o sin acceso.": "Person not found or no access.",
  "Persona no encontrada.": "Person not found.",
  "Reunión no encontrada.": "Meeting not found.",
  "Revisión no encontrada.": "Review not found.",
  "Solo puedes analizar reuniones que subiste tú.": "You can only analyze meetings you uploaded.",
  "Solo puedes pedir recomendaciones de reuniones que subiste tú.": "You can only ask for recommendations on meetings you uploaded.",
  "Correo inválido.": "Invalid email.",
  "Ya existe un usuario con este correo.": "A user with this email already exists.",
  "No puedes desactivar tu propio acceso.": "You can't disable your own access.",
  "Usuario no encontrado.": "User not found.",
  "No se puede desactivar a un admin.": "An admin can't be disabled.",
  "Esta persona ya no está en los datos de Bamboo. Actualiza desde Bamboo.": "This person is no longer in the Bamboo data. Update from Bamboo.",
  "Esa ficha ya está vinculada a otra persona de Bamboo.": "That person is already linked to someone else in Bamboo.",
  "Para que sea líder hay que elegir un grupo.": "To make them a lead, choose a group.",
  "Esta novedad ya no existe. Recarga la página.": "This item no longer exists. Reload the page.",
  "No hay feriados para cargar.": "There are no holidays to load.",
  "El archivo tiene demasiados feriados.": "The file has too many holidays.",
  "Hay feriados sin país, fecha o nombre.": "Some holidays are missing a country, date or name.",
  "Todos esos feriados ya estaban cargados.": "All of those holidays were already loaded.",
  "Esta carga ya se deshizo.": "This upload was already undone.",
  "No pude leer el archivo. Tiene que ser un .xlsx (en Google Sheets: Archivo → Descargar → Microsoft Excel).": "Couldn't read the file. It must be an .xlsx (in Google Sheets: File → Download → Microsoft Excel).",
  "No tienes acceso a esta preparación.": "You don't have access to this prep.",
  "Tipo de reunión grupal desconocido.": "Unknown group meeting type.",
  "Falta correr 39_prep_grupal.sql en Supabase.": "39_prep_grupal.sql still needs to be run in Supabase.",
  "Solo puedes vincular una reunión que subiste tú.": "You can only link a meeting you uploaded.",
  "Solo el admin y quienes asignan pueden usar esta acción.": "Only the admin and assigners can do this.",
  "No hay días para cargar.": "There are no days to load.",
  "El archivo tiene demasiados días.": "The file has too many days.",
  "Hay una carga más nueva de ese mes. Deshaz primero la más nueva.": "There's a newer upload for that month. Undo the newest one first.",
  "Elige dos personas y dos días distintos.": "Choose two different people and two different days.",
  "El coverage cambió mientras lo editabas. Recarga e intenta otra vez.": "Coverage changed while you were editing. Reload and try again.",
  "Una de las dos personas ya está en coverage el otro día.": "One of them is already on coverage on the other day.",
  "Hay un choque con PTO en el nuevo día.": "There's a PTO clash on the new day.",
  "Elige a otra persona.": "Choose someone else.",
  "Esa persona ya está en coverage ese día.": "That person is already on coverage that day.",
  "Solo el equipo de Bolivia hace coverage.": "Only the Bolivia team does coverage.",
  "Tu usuario todavía no está vinculado a tu perfil.": "Your user isn't linked to your profile yet.",
  "Ese día no estás en coverage.": "You're not on coverage that day.",
  "Ese día no es feriado para ti.": "That day isn't a holiday for you.",
  "Elige un día del mismo mes.": "Choose a day in the same month.",
  "Elige un día que no haya pasado.": "Choose a day that hasn't passed.",
  "La nueva fecha cae en fin de semana.": "The new date falls on a weekend.",
  "Ese día ya es feriado para ti.": "That day is already a holiday for you.",
  "Ese día ya es feriado para esta persona.": "That day is already a holiday for this person.",
  "Esta persona tiene PTO ese día.": "This person has PTO that day.",
  "Esta persona está en coverage ese día.": "This person is on coverage that day.",
  "Ese día estás en coverage.": "You're on coverage that day.",
  "Ese día ya tienes PTO.": "You already have PTO that day.",
  "Ese cambio de feriado ya no existe.": "That holiday change no longer exists.",
  "Solo el líder del grupo o el admin pueden revertirlo.": "Only the group's lead or the admin can revert it.",
  "No hay semanas para cargar.": "There are no weeks to load.",
  "Esa semana no está en la rotación.": "That week isn't in the rotation.",
  "Solo quien lidera esa semana puede elegir su reemplazo.": "Only that week's lead can choose a replacement.",
  "Esa semana ya pasó.": "That week has already passed.",
  "La tabla de áreas no es válida.": "The area table isn't valid.",
  "Falta el área primaria.": "The primary area is missing.",
  "No hay personas para guardar.": "There are no people to save.",
  "Hay una persona repetida en la tabla.": "Someone appears twice in the table.",
  "Una de las personas ya no existe. Recarga e intenta otra vez.": "One of the people no longer exists. Reload and try again.",
  "Esa fila ya no está en la tabla. Recarga e intenta otra vez.": "That row is no longer in the table. Reload and try again.",
  "Falta el nombre.": "The name is missing.",
  "Escribe el título y cómo se hace.": "Add the title and how to do it.",
  "El tip es demasiado largo.": "The tip is too long.",
  "El enlace tiene que empezar con https://": "The link must start with https://",
  "Usa hasta 5 etiquetas.": "Use up to 5 tags.",
  "Solo puedes editar los tips que compartiste tú.": "You can only edit tips you shared.",
  "Solo el líder del grupo o el admin pueden revisar este tip.": "Only the group's lead or the admin can review this tip.",
  "Este tip ya se revisó.": "This tip was already reviewed.",
  "Escribe qué le falta al tip.": "Say what the tip is missing.",
  "Solo puedes borrar los tips que compartiste tú.": "You can only delete tips you shared.",
  "Este tip ya no está disponible.": "This tip is no longer available.",
  "La fecha no es válida.": "The date isn't valid.",
  "La fecha no puede ser futura.": "The date can't be in the future.",
  "Elige el grupo.": "Choose the group.",
  "Escribe el pedido (máximo 300 caracteres).": "Write the request (300 characters maximum).",
  "Elige quién lo tomó.": "Choose who took it.",
  "No puedes registrar pedidos.": "You can't log requests.",
  "Solo puedes corregir los pedidos que registraste tú.": "You can only edit requests you logged.",
  "Solo el admin y quienes registran pedidos pueden importar.": "Only the admin and authorized people can import.",
  "No hay pedidos para importar.": "There are no requests to import.",
  "Tu acceso está desactivado.": "Your access is disabled.",
  "Esta persona está inactiva. Primero márcala como activa en Equipo y después reactiva su acceso.": "This person is inactive. Set them to active in Team first, then restore their access.",
  "El navegador está tardando en activar los avisos. Espera un minuto y vuelve a intentarlo.": "Your browser is taking a while to turn on notifications. Wait a minute and try again.",
  "Este navegador no es compatible con los avisos.": "This browser doesn't support notifications.",
  "No se pudo enviar el aviso de prueba. Apaga y vuelve a activar los avisos.": "Couldn't send the test notification. Turn notifications off and on again.",
  "Llegaste al máximo de 20 envíos por día. Intenta mañana.": "You've reached the limit of 20 submissions per day. Try again tomorrow.",
  "Faltan los secretos VAPID en Supabase (Edge Functions → Secrets).": "The VAPID secrets are missing in Supabase (Edge Functions → Secrets).",
};

/** Traduce un texto del servidor al inglés (si la app está en inglés). */
export function deServidor(s, lang) {
  if (lang !== "en" || s == null || s === "") return s;
  let out = String(s);
  if (EXACTAS[out]) return EXACTAS[out];
  for (const [re, fn] of REGLAS) out = out.replace(re, fn);
  return fechasEn(out);
}

// ---------------------------------------------------------------------
// Cambio 24: ¿el texto está en español? (para pedir su traducción solo cuando hace falta)
// ---------------------------------------------------------------------
const PAL_ES = new Set(("de la el que en los las con para por del se una un es su al lo como más pero sus le ya fue este ha porque esta entre cuando muy sin sobre también " +
  "hasta hay donde quien desde todo nos durante todos uno les ni otros ese eso ante ellos esto antes algunos qué unos otro otras otra tanto esa estos mucho " +
  "nada muchos cual poco ella estar estas algunas algo hizo hace tiene debe puede bien mejor equipo cliente caso casos semana día días mes reunión tarea " +
  "pendiente revisar hablar avisar entrega trabajo registro horas aplicó acordamos falta faltan nota privada").split(" "));
export function pareceEspanol(s) {
  if (!s || typeof s !== "string") return false;
  const txt = s.toLowerCase();
  if (/[áéíóúñ¿¡]/.test(txt)) return true;
  const pals = txt.match(/[a-záéíóúñü]+/g) ?? [];
  if (!pals.length) return false;
  const n = pals.filter((w) => PAL_ES.has(w)).length;
  if (pals.length <= 6) return n >= 1 || pals.some((w) => /(ción|ciones|dad|dades|mente|ismo|ivo|iva|ado|ada|ido|ida)$/.test(w));
  return n >= 2 && n / pals.length >= 0.15;
}
