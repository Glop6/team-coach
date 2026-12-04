-- =====================================================================
--  TEAM COACH · Cambio 43: estado para el monitoreo diario (GitHub Action)
--  Va DESPUÉS de 28_perf_horas_por_persona.sql.
--  La Action usa solo la clave pública (sin sesión), así que esta función es lo ÚNICO que anon puede
--  ejecutar. Devuelve solo datos operativos, sin nombres, correos ni mensajes:
--    · si la última actualización de Bamboo terminó bien, cuándo, y si su parte de IA falló
--    · si el trabajo de pg_cron "bamboo-sync" está activo y cómo terminó su última corrida
--    · el tamaño de la base en MB (el plan gratis permite 500 MB)
--  Además, cada llamada es una consulta real a la base: mantiene el proyecto activo (plan gratis).
--  Re-ejecutable.
-- =====================================================================

create or replace function public.estado_monitor() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  sync record; ultima_ok timestamptz;
  cron_activo boolean; cron_estado text; cron_inicio timestamptz;
begin
  select s.started_at, s.finished_at, s.ok, coalesce(s.stats->>'ia', '') ia
    into sync from public.bamboo_sync_log s order by s.started_at desc limit 1;
  select max(s.started_at) into ultima_ok from public.bamboo_sync_log s where s.ok;

  -- pg_cron puede no estar instalado (copia local): entonces queda en null
  begin
    execute $q$ select j.active, d.status, d.start_time
                  from cron.job j
                  left join lateral (select status, start_time from cron.job_run_details r
                                      where r.jobid = j.jobid order by r.start_time desc limit 1) d on true
                 where j.jobname = 'bamboo-sync' $q$
      into cron_activo, cron_estado, cron_inicio;
  exception when others then null;
  end;

  return jsonb_build_object(
    'ahora', now(),
    'bamboo', jsonb_build_object(
      'ultima', sync.started_at,
      'ultima_ok', sync.ok,
      'ultima_terminada', sync.finished_at is not null,
      'ultima_exitosa', ultima_ok,
      'ia_ok', sync.ia is null or sync.ia not like 'error%'),
    'cron', jsonb_build_object('activo', cron_activo, 'ultimo_estado', cron_estado, 'ultimo_inicio', cron_inicio),
    'db_mb', (pg_database_size(current_database()) / 1048576)::int
  );
end $$;

revoke all on function public.estado_monitor() from public;
grant execute on function public.estado_monitor() to anon, authenticated;
