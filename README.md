# Team Coach

App interna de coaching del equipo, con la sección **Rendimiento** y las vistas detalladas del Performance Dashboard.
Usa un solo proyecto Supabase, con login y roles de Team Coach (admin, lead, member).

Este repo es público: aquí no van nombres, correos ni datos del equipo. Esos datos viven en la base y en los archivos privados que se describen abajo.

## Estructura

| Carpeta / archivo | Qué contiene |
|---|---|
| `index.html`, `styles.css`, `app.js` | La app publicada. `app.js` se genera con `npm run build` y se commitea. |
| `sw.js`, `manifest-*.webmanifest`, `icons/` | La app instalable (Cambio 54). `sw.js` y los manifiestos también salen de `npm run build` (`scripts/build.mjs`) y se commitean junto con `app.js`: si cambia cualquier archivo publicado, incluido `styles.css` o `index.html`, hay que volver a generar. |
| `src/instalar.js`, `src/avisos.js`, `src/unoauno.js`, `src/sw.js` | Instalación y actualización, avisos del dispositivo, próximo 1:1 y service worker. |
| `src/` | Código de la app (Preact + htm). `src/config.js` tiene la dirección y la clave publishable de Supabase; también la usa el dashboard. |
| `src/perf/motor.js` | Las reglas de cálculo del dashboard como funciones puras. Es la referencia con la que se verificaron los resúmenes de `20_perf_resumen.sql`; la app solo toma de aquí los nombres de proyecto (a través de `equipos.js`). |
| `src/perf_carga.js`, `src/perf/errores.js` | Carga de Rendimiento: copia en el dispositivo, reintentos y códigos de error (Cambio 66). |
| `src/perf/equipos.js` | Reparto en los tres equipos del Monthly Meeting (Primary, SEO y Copywriters). Es el único lugar de esa regla: lo usan Rendimiento y el dashboard. |
| `src/perf/qa.js` | Reglas de QA: bug (Failed/Critical), oportunidad (Opportunity/Observed), sin falla (Passed o respuesta NA; NA mezclado con Fixed es bug) y en curso, fuera del cálculo. Único lugar en JS (dashboard, `motor.js` y Rendimiento); su par en SQL está en `23_perf_qa_reglas.sql`. |
| `dashboard/` | Vistas detalladas y comparativas del Performance Dashboard (admin y líderes). Lee el esquema `perf` y comparte la sesión con la app. Las personas del equipo ven ahí un aviso que las manda a "My performance". |
| `supabase/NN_*.sql` | Cambios de la base, numerados en el orden en que se ejecutan. Cada uno dice al inicio qué hace y después de cuál va. |
| `supabase/functions/` | Edge Functions: `coach` (IA de reuniones), `bamboo-sync` (horas desde BambooHR), `avisos` (notificaciones a los dispositivos) y `ai-proxy` (IA del dashboard, con topes de costo). |
| `supabase/carga/` | Carga inicial de los datos de MS Dash en `perf` y la comparación de totales (ver su `LEEME.md`). |
| `supabase/PASOS_BAMBOO.md` | Pasos para configurar la integración con BambooHR. |
| `scripts/respaldo.sh` | Respaldo completo con un solo comando (ver *Respaldos*). |

## Recrear la base desde cero

1. **Base de Team Coach (01 a 05):** estos archivos no están en el repo porque incluyen datos del equipo (están en `.gitignore`). La copia privada está en `~/Backups/supabase/AAAA-MM-DD/sql_privados/`, junto con `06b`. Los datos de `02_seed.sql` son los del primer día; para tener la base al día, se restaura el respaldo más reciente (ver *Respaldos*).
2. **Ejecutar en el SQL Editor, en este orden** (todos se pueden volver a ejecutar sin romper nada):

   | Archivo | Cambio | Fecha |
   |---|---|---|
   | `06_bamboo.sql`, después `06b_bamboo_datos.sql` (privado) | 13 · BambooHR | 2026-10-26 |
   | `07_bamboo_cron.sql` (después de publicar `bamboo-sync`) | 13b · actualización automática | 2026-10-26 |
   | `08_equipo_desde_bamboo.sql` | 14 · grupos desde Bamboo | 2026-10-26 |
   | `09_feriados_regionales.sql` | 15 · feriados regionales | 2026-10-26 |
   | `10_editar_notas.sql` | 16 · editar notas | 2026-10-26 |
   | `11_historial_ia.sql` | 17 · historial de IA | 2026-10-26 |
   | `12_incidencias.sql` | 18 · incidencias | 2026-10-26 |
   | `13_campana.sql` | 19 · campanita | 2026-10-26 |
   | `14_vista_personal.sql` | 20 · rol member ("Mi espacio") | 2026-10-27 |
   | `15_seguridad.sql` | 21 · ajustes de seguridad | 2026-10-27 |
   | `16_ingles_kudos.sql` | 22 · inglés y kudos | 2026-10-27 |
   | `17_traducciones.sql` | 24 · traducción automática | 2026-10-28 |
   | `18_cerrar_anon.sql` | 25 · funciones solo con sesión | 2026-10-28 |
   | `19_perf_dashboard.sql` | 26 · esquema `perf` (vacío) | 2026-10-29 |
   | `20_perf_resumen.sql` | 28 · resúmenes de rendimiento | 2026-10-29 |
   | `21_perf_ai_tope.sql` | 29 · topes de costo de la IA | 2026-10-29 |
   | `22_perf_config_lider.sql` | 32 · un líder recibe solo la configuración de su gente | 2026-11-03 |
   | `23_perf_qa_reglas.sql` | 34 · reglas de QA (bugs, oportunidades y sin falla) | 2026-11-04 |
   | `24_perf_entregables.sql` | 35 · Deliverables Used de Copywriters por mes | 2026-11-05 |
   | `25_bamboo_fin_semana.sql` (antes de publicar `bamboo-sync`) | 36 · semana de Bamboo por persona | 2026-11-05 |
   | `26_perf_deshacer_seguro.sql` (antes de publicar el dashboard) | 37 · subidas sin duplicados y "Deshacer" sin borrar el historial | pendiente |
   | `35_personas_bamboo.sql` (después del 34 y antes de publicar `bamboo-sync`) | 52 · personas nuevas y bajas desde Bamboo | pendiente |
   | `36_carga_feriados.sql` | 53 · carga masiva de feriados desde el archivo oficial | pendiente |
   | `37_app_instalable.sql` (después del 36 y antes de publicar `avisos` y `coach`) | 54 · app instalable, avisos y bajas inmediatas | 2026-12-29 |
   | `38_feedback.sql` (después del 37 y antes de publicar la app) | 55 · "Enviar feedback" y encuesta de la primera semana | pendiente |
   | `40_coverage.sql` (después del 39 y antes de publicar `bamboo-sync` y la app) | 57 · coverage, calendario del equipo, lead de la semana y "Mi equipo" | pendiente |
   | `41_areas.sql` (después del 40 y antes de publicar la app) | 58 · tabla de áreas y prioridades de cada persona | pendiente |
   | `42_tips_pedidos.sql` (después del 41 y antes de publicar `coach` y la app; si se repite el 37, el 40 o el 41, hay que repetir este) | 59 · Tips & Tricks y Request Log | pendiente |
   | `44_capacidad_unificada.sql` (después del 43 y antes de publicar `bamboo-sync`, `coach` y la app) | 61 · una sola definición de capacidad y equipos de la vista del cliente | pendiente |
   | `45_subidas_seguras.sql` (después del 44 y antes de publicar la app) | 62 · subidas que no quedan a medias | pendiente |
   | `46_panel_rapido.sql` (después del 45 y antes de publicar `bamboo-sync` y la app; si se repite el 44, hay que repetir este) | 63 · panel rápido, feriado movido dentro del mes y fecha de ingreso desde Bamboo | pendiente |
   | `47_alerta_coverage.sql` (después del 46 y antes de publicar la app; si se repite el 40, hay que repetir este) | 64 · alerta de choques de coverage con PTO y filtro de equipos para el PTO | pendiente |
   | `48_horas_aprobadas.sql` (después del 47 y antes de publicar `bamboo-sync` y la app) | 65 · horas aprobadas en Bamboo | pendiente |
   | `49_performance_estable.sql` (después del 48 y antes de publicar la app; si se repite el 23, el 27 o el 28, hay que repetir este) | 66 · resúmenes de Performance guardados y carga en una sola respuesta | pendiente |

3. **Exponer el esquema `perf`** en la API (Settings → API → Exposed schemas).
4. **Cargar los datos del dashboard** en `perf`: `supabase/carga/LEEME.md`. Los ajustes con nombres del equipo (`app_settings.team_config`) están en un SQL privado.
5. **Edge Functions:** publicar `coach`, `bamboo-sync`, `ai-proxy` y `avisos` (esta última con "Verify JWT" apagado: valida cada llamada por su cuenta). Secretos: `ANTHROPIC_API_KEY`, `BAMBOO_API_KEY` (opcional: `BAMBOO_SUBDOMAIN`) y, para los avisos, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT` (`mailto:…`). Las claves VAPID se crean con `npx web-push generate-vapid-keys` y nunca van en el repo; si se cambian, cada persona vuelve a registrar su dispositivo al abrir la app.
6. **App:** `npm install`, `npm run build` y publicar la raíz del repo (incluida `dashboard/`).

Un SQL nuevo lleva el siguiente número libre y empieza con un encabezado que dice el número de cambio, qué hace y después de cuál archivo va.

## Sesiones, bajas y avisos

- La sesión se mantiene abierta y se cierra tras 30 días sin uso (tarea diaria `limpieza-diaria` en la base).
- Una persona inactiva (a mano o por Bamboo) pierde el acceso en el momento: sesiones cerradas, dispositivos borrados y entrada bloqueada hasta que un admin reactive su acceso en *Accesos*.
- Los avisos salen de una cola en la base (`privado.avisos`) y solo llevan un título corto y un enlace. En *Accesos → App y avisos* se eligen las cuentas de prueba y se lanza a todos.

## Carga de Performance (Cambio 66)

- Los totales por persona y mes se guardan en `perf.res_*`. Cada cambio en `perf.records` o `perf.qa_records` anota qué recalcular; lo hace el dashboard al terminar una subida y, como respaldo, la tarea `resumen-rendimiento` cada minuto. `resumen-revision` compara todo cada noche.
- Las reglas de cálculo no cambian de lugar: los resúmenes se llenan con `resumen_casos`, `resumen_qa`, `horario_mes` y `resumen_entregables`.
- `perf.data_epoch.resumen` es la versión de los datos. Si no cambió, la app usa la copia del dispositivo (se borra al salir).
- Códigos: `PERF-TIMEOUT` (consulta cortada por tiempo), `PERF-POOL` (base sin conexiones libres), `PERF-RED` (sin respuesta), `PERF-SQL` (otro error) y `PERF-DIF` (la revisión nocturna corrigió algo). Quedan en `perf.errores_carga`, que solo lee el admin.
- Una versión nueva de la app entra en un momento al azar dentro de los 2 minutos siguientes a encontrarla.

## Feedback (Cambio 55)

- Cada persona ve solo sus envíos; el admin ve todos en *Feedback* y edita solo el estado y la respuesta. Los líderes no ven los de su equipo.
- De la pantalla se guarda solo el nombre, nunca el id de la persona o la reunión. Los textos no pasan por la traducción con IA.
- La encuesta sale 7 días después de que la persona abre por primera vez la app instalada, una sola vez. Al admin no le sale.
- La versión (por ejemplo `55-a1b2c3`) la pone `npm run build`: el número de cambio más alto en `src/` y la huella de lo compilado.

## Tips & Tricks y Request Log (Cambio 59)

- Los nombres reales de los grupos del cliente y quién registra pedidos se ponen en la app (*Request Log → Ajustes*) y viven solo en la base.
- El Sheet se importa con vista previa: columnas `Date | Group | Request (short) | Taken by | Logged by`. Cada importación se puede deshacer.
- En el resumen aparecen las personas activas de LP y Site Services (*Coverage → Capacidad*) y cualquiera que ya tenga pedidos.

## Capacidad y vista del cliente (Cambio 61)

- **Utilización = horas de producción y soporte / horas disponibles.** Los reworks van aparte, como % de las horas. Horas disponibles = días que trabaja la persona − feriados de su país y ciudad − PTO aprobado, × horas efectivas por día (*Reglas → Configuración*).
- La regla vive solo en `perf.disponibilidad` (SQL 44). La usan el dashboard (Capacity, By Groups, Monthly Meeting) y `coach` (1:1 y grupales).
- En Capacity, dos checks cambian solo esa pestaña y no se guardan: descontar PTO y feriados (activado) e incluir reworks (desactivado).
- `bamboo-sync` mantiene el PTO desde el mes anterior. Lo de antes se carga una vez en *Reglas → Actualización y enlaces*.
- *Coverage → Vista para el cliente → Ajustes*: grupos y personas que aparecen. Todo empieza desmarcado y vive solo en la base.

## Panel rápido, feriados y actualizaciones (Cambio 63)

- **Panel de Performance:** al abrir baja solo el mes en curso y los dos anteriores. Los meses más viejos se piden cuando hacen falta: un filtro de fechas, otro mes en Monthly o QA, "Months to show", una subida (siempre se compara con todo lo guardado) o *Load full history*. Mientras tanto, la tendencia de 6 meses y las listas de meses salen de un resumen que calcula la base (`perf.panel_resumen`).
- La copia local guarda solo esos tres meses. Sin el SQL 46, el panel sigue funcionando y carga como antes.
- Las librerías del panel están en `dashboard/vendor/`, con versión fija. La de Excel se carga solo al subir o exportar.
- **Líderes en la capacidad:** cuentan en su grupo, igual en Capacity y en By Groups. Quedan fuera solo si su área primaria (*Coverage → Tabla de áreas*) es únicamente Lead o Reports. En las dos pestañas, un mes sin trabajo de una persona no le suma horas disponibles.
- **Feriado movido:** a un día hábil del mismo mes que no haya pasado, antes o después. Lo valida la base. Si no queda ninguno, se avisa al líder, que decide y puede elegir cualquier día hábil de ese mes.
- **Versión nueva:** entra sola al abrir la app o al volver después de 10 minutos. Si hay una ventana abierta o algo escrito sin guardar, no recarga y queda el botón "Actualizar".
- **Fecha de ingreso:** `bamboo-sync` la guarda en `bamboo_ingresos` y se usa cuando en Settings está vacía. La escrita a mano manda. El % de jornada es manual.

## Choques de coverage y filtro de PTO (Cambio 64)

- **Choque:** alguien en coverage, de hoy en adelante, con PTO aprobado ese día. No se guarda: se quita solo al resolverse o si el PTO se cancela en Bamboo (en la siguiente actualización).
- Lo ven el admin, quienes asignan y el líder del grupo. El líder puede reemplazar o intercambiar solo para resolver el choque de alguien de su grupo.
- El recordatorio sale 2 días antes, sin sonido (el viernes, si cae en fin de semana). Tarea `coverage-recordatorio`.
- **Filtro de PTO:** por defecto, los grupos marcados en *Vista para el cliente → Ajustes*. Cuenta el grupo, no las personas sueltas. Si no hay ninguno marcado, no hay filtro y se ve todo. La elección se guarda por usuario en cada dispositivo.

## Horas aprobadas (Cambio 65)

- `bamboo-sync` lee el campo `approved` de cada registro de horas y guarda por persona y mes cuántos hay y cuántos están aprobados (mes en curso y anterior). ✓ solo si están aprobados todos, de cualquier proyecto; el detalle sale al pasar el mouse.
- La columna y el filtro están en *Horas → Mensual*, y solo en meses con ese dato. Cada quien los ve para la misma gente que ya ve en Horas.

## Respaldos y exportaciones

Después de cada carga mensual: `scripts/respaldo.sh` (o `scripts/respaldo.sh --ms-dash` mientras MS Dash siga activo). Pide la contraseña de cada base, verifica que el respaldo se abre y nunca sobrescribe uno del mismo día.

Siempre fuera del repo, en una carpeta por fecha:

```
~/Backups/supabase/AAAA-MM-DD/
  team-coach.dump      respaldo completo (pg_dump, formato custom): esquema, datos y auth
  ms-dash.dump         lo mismo para MS Dash, mientras siga activo
  ref_*.csv            números de referencia para comparar después de una migración
  sql_privados/        los SQL con datos del equipo (01 a 05 y 06b)
```

Los respaldos tienen datos personales y hashes de contraseñas: no se suben a ningún repo ni a la nube sin cifrar.
