-- =====================================================================
--  TEAM COACH · Cambio 66: Performance estable
--
--  Problema: abrir Performance recalculaba todo en cada visita (8 pedidos por persona). Con varias personas a la vez, la base
--  pasaba el límite de 8 s o se quedaba sin conexiones, y salía "Couldn't load the data".
--
--  1. perf.resumen_qa clasifica cada revisión una sola vez (antes, hasta 7). Mismo resultado.
--  2. Resúmenes guardados por persona y mes (perf.res_*). Cada cambio en los casos o en QA anota qué persona y mes tocó
--     (perf.resumen_pendiente) y perf.resumen_actualizar recalcula solo eso: al terminar una subida y, como respaldo, cada minuto.
--     Las reglas siguen en un solo lugar: los resúmenes se llenan con perf.resumen_casos, resumen_qa, horario_mes y resumen_entregables.
--     Cada noche se comparan con el cálculo completo; si algo no coincide, se corrige y queda anotado (PERF-DIF).
--  3. perf.rendimiento: una sola respuesta para la app. Si la versión no cambió, contesta "igual" y no manda datos.
--     Cada parte va por separado: si una falla, las demás llegan.
--  4. perf.data_epoch.resumen: versión de los datos. Sube con cualquier cambio (epoch solo sube al borrar o reemplazar).
--  5. perf.errores_carga: los fallos de carga, con su código. Solo los lee el admin.
--
--  No borra ni cambia casos ni revisiones. Va DESPUÉS de 48_horas_aprobadas.sql y ANTES de publicar la app. Re-ejecutable.
--  Si se repite el 23, el 27 o el 28, repetir este.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Funciones de cálculo
-- ---------------------------------------------------------------------
create or replace function perf.resumen_qa(p_desde date)
returns table (person_id uuid, mes text, total integer, errores integer, en_progreso integer,
               criticos integer, oportunidades integer, observados integer, sin_falla integer, na integer)
language sql stable security invoker set search_path = '' as $$
  select k.person_id, k.mes,
         count(*)::int,
         count(*) filter (where k.c = 'bug')::int,
         count(*) filter (where k.c = 'en_curso')::int,
         count(*) filter (where k.c = 'bug' and k.qa_status = 'Critical')::int,
         count(*) filter (where k.c = 'oportunidad')::int,
         count(*) filter (where k.c = 'oportunidad' and k.qa_status = 'Observed')::int,
         count(*) filter (where k.c = 'sin_falla')::int,
         count(*) filter (where k.c = 'sin_falla' and k.qa_status <> 'Passed')::int
  from (select q.person_id, to_char(q.date_completed at time zone 'America/La_Paz', 'YYYY-MM') mes, q.qa_status,
               perf.clase_qa(q.qa_status, coalesce(q.is_na, false)) c
        from perf.qa_records q
        where q.person_id is not null and q.date_completed is not null
          and q.date_completed >= (p_desde::timestamp at time zone 'America/La_Paz')
        offset 0) k   -- "offset 0" evita que Postgres repita la clasificación en cada columna
  group by 1, 2
$$;

-- Horario por mes. resumen_horario (27) sale de aquí: la regla queda una sola vez.
create or replace function perf.horario_mes(p_desde date)
returns table (person_id uuid, mes text, hora integer, dia integer, casos integer)
language sql stable security invoker set search_path = '' as $$
  select r.person_id,
         to_char(r.event_date at time zone 'America/La_Paz', 'YYYY-MM'),
         extract(hour from r.event_date at time zone 'America/La_Paz')::int,
         extract(isodow from r.event_date at time zone 'America/La_Paz')::int,
         count(*)::int
  from perf.records r
  where r.person_id is not null and r.event_date is not null
    and r.event_date >= (p_desde::timestamp at time zone 'America/La_Paz')
    and case when r.extra->>'sourceType' = 'cw' then coalesce(r.extra->>'status', '') = 'Completed'
             when r.extra->>'sourceType' = 'site_services' and coalesce(r.extra->>'status', '') <> '' then r.extra->>'status' like 'Closed%'
             else true end
    and r.categoria = 'produccion'
  group by 1, 2, 3, 4
$$;
create or replace function perf.resumen_horario(p_desde date)
returns table (person_id uuid, hora integer, dia integer, casos integer)
language sql stable security invoker set search_path = '' as $$
  select h.person_id, h.hora, h.dia, sum(h.casos)::int from perf.horario_mes(p_desde) h group by 1, 2, 3
$$;

-- ---------------------------------------------------------------------
-- 2) Resúmenes guardados (mismas columnas y mismo orden que las funciones que los llenan)
-- ---------------------------------------------------------------------
create table if not exists perf.res_casos (
  person_id uuid not null references perf.people(id) on delete cascade, mes text not null, proyecto text,
  casos integer, filas integer, loe_min numeric, loe_produccion numeric, loe_soporte numeric, loe_rework numeric);
create table if not exists perf.res_qa (
  person_id uuid not null references perf.people(id) on delete cascade, mes text not null, total integer, errores integer, en_progreso integer,
  criticos integer, oportunidades integer, observados integer, sin_falla integer, na integer);
create table if not exists perf.res_horario (
  person_id uuid not null references perf.people(id) on delete cascade, mes text not null, hora integer, dia integer, casos integer);
create table if not exists perf.res_entregables (
  person_id uuid not null references perf.people(id) on delete cascade, mes text not null, entregables numeric, dias integer, filas integer);
create index if not exists res_casos_idx on perf.res_casos (person_id, mes);
create index if not exists res_qa_idx on perf.res_qa (person_id, mes);
create index if not exists res_horario_idx on perf.res_horario (person_id, mes);
create index if not exists res_entregables_idx on perf.res_entregables (person_id, mes);

-- Lo que falta recalcular. Sin clave única: dos tandas de una subida que tocan a la misma persona no se esperan entre sí.
create table if not exists perf.resumen_pendiente (qa boolean not null, person_id uuid, mes text);

alter table perf.data_epoch add column if not exists resumen bigint not null default 1;

create table if not exists perf.errores_carga (
  id         bigint generated always as identity primary key,
  ocurrido   timestamptz not null default now(),
  user_id    uuid references auth.users(id) on delete cascade,
  codigo     text not null,
  seccion    text,
  detalle    text,
  version    text
);
create index if not exists errores_carga_idx on perf.errores_carga (ocurrido desc);
create index if not exists errores_carga_user_idx on perf.errores_carga (user_id, ocurrido);

do $$ declare t text; begin
  foreach t in array array['res_casos', 'res_qa', 'res_horario', 'res_entregables', 'resumen_pendiente', 'errores_carga'] loop
    execute format('alter table perf.%I enable row level security', t);
    execute format('revoke all on perf.%I from public, anon, authenticated', t);
    execute format('grant all on perf.%I to service_role', t);
    execute format('drop policy if exists acceso_vigente on perf.%I', t);
    execute format('create policy acceso_vigente on perf.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', t);
  end loop;
  -- Mismo alcance que los casos: cada quien, lo que ya podía ver
  foreach t in array array['res_casos', 'res_qa', 'res_horario', 'res_entregables'] loop
    execute format('grant select on perf.%I to authenticated', t);
    execute format('drop policy if exists res_select on perf.%I', t);
    execute format('create policy res_select on perf.%I for select to authenticated using ((select perf.can_upload()) or person_id = any (array(select perf.visible_person_ids())))', t);
  end loop;
end $$;
grant select on perf.errores_carga to authenticated;
drop policy if exists errores_admin on perf.errores_carga;
create policy errores_admin on perf.errores_carga for select to authenticated using ((select perf.is_owner()));

-- ("where true": la API de Supabase rechaza un delete sin where)
-- ---------- anotar lo que cambió ----------
do $$ declare x record; m text; begin
  for x in select * from (values ('records', 'event_date', false), ('qa_records', 'date_completed', true)) v(tabla, fecha, qa) loop
    m := format($f$to_char(z.%I at time zone 'America/La_Paz', 'YYYY-MM')$f$, x.fecha);
    execute format($f$
      create or replace function perf.tg_marcar_%1$s() returns trigger
      language plpgsql security definer set search_path = '' as $t$
      begin
        if tg_op = 'TRUNCATE' then
          %4$s
          insert into perf.resumen_pendiente values (%2$L, null, null);
        elsif tg_op = 'INSERT' then
          insert into perf.resumen_pendiente select distinct %2$L::boolean, z.person_id, %3$s from nuevas z;
        elsif tg_op = 'DELETE' then
          insert into perf.resumen_pendiente select distinct %2$L::boolean, z.person_id, %3$s from viejas z;
        else
          insert into perf.resumen_pendiente
            select %2$L::boolean, z.person_id, %3$s from viejas z union select %2$L::boolean, z.person_id, %3$s from nuevas z;
        end if;
        return null;
      end $t$ $f$, x.tabla, x.qa, m,
      case when x.qa then 'delete from perf.res_qa where true;' else 'delete from perf.res_casos where true; delete from perf.res_horario where true; delete from perf.res_entregables where true;' end);
    execute format('revoke all on function perf.tg_marcar_%s() from public, anon, authenticated', x.tabla);
    execute format('drop trigger if exists marcar_ins on perf.%1$I; drop trigger if exists marcar_upd on perf.%1$I; drop trigger if exists marcar_del on perf.%1$I; drop trigger if exists marcar_tru on perf.%1$I', x.tabla);
    execute format('create trigger marcar_ins after insert on perf.%1$I referencing new table as nuevas for each statement execute function perf.tg_marcar_%1$s()', x.tabla);
    execute format('create trigger marcar_upd after update on perf.%1$I referencing old table as viejas new table as nuevas for each statement execute function perf.tg_marcar_%1$s()', x.tabla);
    execute format('create trigger marcar_del after delete on perf.%1$I referencing old table as viejas for each statement execute function perf.tg_marcar_%1$s()', x.tabla);
    execute format('create trigger marcar_tru after truncate on perf.%1$I for each statement execute function perf.tg_marcar_%1$s()', x.tabla);
  end loop;
end $$;

-- ---------- recalcular solo lo anotado ----------
-- p_esperar: si hay una subida en curso, espera a que termine (lo usa la tarea de cada minuto).
create or replace function perf.resumen_actualizar(p_esperar boolean default false) returns boolean
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare v_c text[]; v_q text[]; d_c date; d_q date;
begin
  if auth.uid() is not null and not perf.can_upload() then raise exception 'Not allowed'; end if;
  if not exists (select 1 from perf.resumen_pendiente) then return false; end if;
  if p_esperar and exists (select 1 from perf.upload_batches b where not b.completa and b.created_at > now() - interval '15 minutes') then return false; end if;
  perform pg_advisory_xact_lock(hashtext('perf.resumen_actualizar'));
  -- Lo que otra sesión guarde después de este punto trae su propia anotación y queda para la siguiente vuelta
  with p as (delete from perf.resumen_pendiente where true returning *)
  select array_agg(distinct p.person_id || '|' || p.mes) filter (where not p.qa), array_agg(distinct p.person_id || '|' || p.mes) filter (where p.qa),
         (min(p.mes) filter (where not p.qa and p.person_id is not null) || '-01')::date, (min(p.mes) filter (where p.qa and p.person_id is not null) || '-01')::date
    into v_c, v_q, d_c, d_q from p;
  if d_c is not null then
    delete from perf.res_casos x where x.person_id || '|' || x.mes = any (v_c);
    insert into perf.res_casos select x.* from perf.resumen_casos(d_c) x where x.person_id || '|' || x.mes = any (v_c);
    delete from perf.res_horario x where x.person_id || '|' || x.mes = any (v_c);
    insert into perf.res_horario select x.* from perf.horario_mes(d_c) x where x.person_id || '|' || x.mes = any (v_c);
    delete from perf.res_entregables x where x.person_id || '|' || x.mes = any (v_c);
    insert into perf.res_entregables select x.* from perf.resumen_entregables(d_c) x where x.person_id || '|' || x.mes = any (v_c);
  end if;
  if d_q is not null then
    delete from perf.res_qa x where x.person_id || '|' || x.mes = any (v_q);
    insert into perf.res_qa select x.* from perf.resumen_qa(d_q) x where x.person_id || '|' || x.mes = any (v_q);
  end if;
  update perf.data_epoch set resumen = resumen + 1 where id = 1;
  return true;
end $$;

-- ---------- revisión completa: compara y corrige. Devuelve cuántas filas no coincidían ----------
create or replace function perf.resumen_revisar(p_anotar boolean default true) returns integer
language plpgsql security definer set search_path = '' set statement_timeout = '120s' as $$
declare x record; n integer; total integer := 0;
begin
  perform perf.resumen_actualizar();
  perform pg_advisory_xact_lock(hashtext('perf.resumen_actualizar'));
  -- Con algo recién cambiado y sin recalcular, la comparación daría diferencias falsas: queda para la próxima
  if exists (select 1 from perf.resumen_pendiente) then return 0; end if;
  for x in select * from (values ('res_casos', 'resumen_casos'), ('res_qa', 'resumen_qa'), ('res_horario', 'horario_mes'), ('res_entregables', 'resumen_entregables')) v(tabla, fn) loop
    execute format($f$ select count(*) from ((select * from perf.%1$I except all select * from perf.%2$I('2000-01-01'))
                                   union all (select * from perf.%2$I('2000-01-01') except all select * from perf.%1$I)) d $f$, x.tabla, x.fn) into n;
    if n > 0 then
      execute format('delete from perf.%I where true', x.tabla);
      execute format('insert into perf.%I select * from perf.%I(''2000-01-01'')', x.tabla, x.fn);
      if p_anotar then insert into perf.errores_carga (codigo, seccion, detalle) values ('PERF-DIF', x.tabla, n || ' filas no coincidían; se corrigieron'); end if;
      total := total + n;
    end if;
  end loop;
  if total > 0 then update perf.data_epoch set resumen = resumen + 1 where id = 1; end if;
  if p_anotar then delete from perf.errores_carga where ocurrido < now() - interval '90 days'; end if;
  return total;
end $$;

-- ---------------------------------------------------------------------
-- 3) Lo que lee la app: una sola respuesta, con los permisos de quien pregunta
-- ---------------------------------------------------------------------
-- La versión cambia si cambian los datos, las personas que esta sesión puede ver, los equipos o el rango de meses.
create or replace function perf.rendimiento(p_desde date, p_desde_horario date, p_version text default null) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare v text; r jsonb; errs jsonb := '[]'; x record; parte jsonb;
begin
  select md5(concat_ws('|', (select e.resumen from perf.data_epoch e where e.id = 1), p_desde, p_desde_horario,
      (select string_agg(concat_ws(',', p.id, p.full_name, p.active, p.tc_person_id), ';' order by p.id) from perf.people p),
      (select s.value::text from perf.app_settings s where s.key = 'team_config'))) into v;
  if v = p_version then return jsonb_build_object('version', v, 'igual', true); end if;
  r := jsonb_build_object('version', v);
  for x in select * from (values
    ('people', 'select jsonb_agg(z order by z.id) from (select id, full_name, active, tc_person_id from perf.people) z'),
    ('casos', 'select jsonb_agg(z order by z.person_id, z.mes, z.proyecto) from perf.res_casos z where z.mes >= to_char($1, ''YYYY-MM'')'),
    ('qa', 'select jsonb_agg(z order by z.person_id, z.mes) from perf.res_qa z where z.mes >= to_char($1, ''YYYY-MM'')'),
    ('horario', 'select jsonb_agg(z order by z.person_id, z.hora, z.dia) from (select person_id, hora, dia, sum(casos)::int casos from perf.res_horario where mes >= to_char($2, ''YYYY-MM'') group by 1, 2, 3) z'),
    ('entregables', 'select jsonb_agg(z order by z.person_id, z.mes) from perf.res_entregables z where z.mes >= to_char($1, ''YYYY-MM'')'),
    ('equipos', 'select value from perf.app_settings where key = ''team_config''')) q(seccion, consulta) loop
    begin
      execute x.consulta into parte using p_desde, p_desde_horario;
      r := r || jsonb_build_object(x.seccion, coalesce(parte, case when x.seccion = 'equipos' then 'null'::jsonb else '[]'::jsonb end));
    exception when others then
      errs := errs || jsonb_build_object('seccion', x.seccion, 'codigo', 'PERF-SQL', 'detalle', sqlstate || ' ' || sqlerrm);
    end;
  end loop;
  return r || jsonb_build_object('errores', errs);
end $$;

-- Para el dashboard: ¿cambió algo desde mi copia? resumen = null si hay cambios sin recalcular (entonces se pide como siempre).
create or replace function perf.version_datos() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('epoch', e.epoch, 'resumen', case when not exists (select 1 from perf.resumen_pendiente)
      then e.resumen || ':' || md5(perf.can_upload()::text || coalesce((select string_agg(i::text, ',' order by i) from perf.visible_person_ids() i), '')) end)
  from perf.data_epoch e where e.id = 1 and privado.acceso_ok() and perf.my_role() is not null
$$;

-- Fallos de carga. La app los guarda y los manda juntos cuando vuelve a cargar bien, para no sumar pedidos a una base ocupada.
create or replace function perf.registrar_errores(p_lista jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  if (select count(*) from perf.errores_carga where user_id = auth.uid() and ocurrido > now() - interval '1 day') >= 50 then return; end if;
  insert into perf.errores_carga (ocurrido, user_id, codigo, seccion, detalle, version)
  select least(now(), greatest(now() - interval '7 days', coalesce((e ->> 't')::timestamptz, now()))), auth.uid(), e ->> 'codigo', left(e ->> 'seccion', 40), left(e ->> 'detalle', 300), left(e ->> 'version', 40)
  from (select value e from jsonb_array_elements(p_lista) limit 10) z where e ->> 'codigo' ~ '^PERF-[A-Z]{2,12}$';
end $$;

do $$ declare f text; begin
  foreach f in array array['perf.resumen_qa(date)', 'perf.horario_mes(date)', 'perf.resumen_horario(date)', 'perf.resumen_actualizar(boolean)', 'perf.rendimiento(date, date, text)',
    'perf.version_datos()', 'perf.registrar_errores(jsonb)'] loop
    execute 'revoke all on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated, service_role';
  end loop;
end $$;
revoke all on function perf.resumen_revisar(boolean) from public, anon, authenticated;
grant execute on function perf.resumen_revisar(boolean) to service_role;

-- Primera carga de los resúmenes (y, si se repite este archivo, una revisión completa)
select perf.resumen_revisar(false) as filas_corregidas;
analyze perf.res_casos; analyze perf.res_qa; analyze perf.res_horario; analyze perf.res_entregables;

select cron.schedule('resumen-rendimiento', '* * * * *', 'select perf.resumen_actualizar(true)');
select cron.schedule('resumen-revision', '40 7 * * *', 'select perf.resumen_revisar()');   -- 3:40 en Bolivia

notify pgrst, 'reload schema';

-- Para ver los fallos:  select ocurrido, codigo, seccion, detalle, version from perf.errores_carga order by ocurrido desc limit 50;
-- Para deshacer: borrar los triggers marcar_* de perf.records y perf.qa_records y select cron.unschedule('resumen-rendimiento'), cron.unschedule('resumen-revision');
