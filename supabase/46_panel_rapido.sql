-- =====================================================================
--  TEAM COACH · Cambio 63: panel rápido, feriado movido dentro del mes y fecha de ingreso desde Bamboo
--
--  1. Panel de Performance: la página pide solo los meses que muestra, en pocas respuestas grandes (perf.panel_casos y
--     perf.panel_qa), y de los meses anteriores recibe un resumen por mes (perf.panel_resumen, perf.panel_resumen_qa).
--     Todas corren con los permisos de quien pregunta: cada quien recibe lo mismo que ya podía leer.
--     Índices: los que usan estas consultas (fecha, updated_at, persona) ya existen desde el 19 y el 20; no hace falta ninguno nuevo.
--  2. Feriado movido: siempre a un día hábil del mismo mes que no haya pasado, antes o después del feriado. La regla vive en
--     la base y vale igual para el formulario del líder y para "Mover mi feriado". Si no queda ningún día, se avisa al líder,
--     que decide: solo en ese caso puede registrar cualquier día hábil de ese mes.
--  3. Fecha de ingreso: bamboo-sync la guarda en public.bamboo_ingresos (nadie la lee directo) y se usa cuando en Settings
--     está vacía. La escrita a mano manda. El % de jornada sigue siendo manual.
--
--  Va DESPUÉS de 45_subidas_seguras.sql y ANTES de publicar bamboo-sync y la app. Re-ejecutable.
--  Si se corre otra vez el 44, repetir este (los dos definen perf.disponibilidad).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Panel de Performance
-- ---------------------------------------------------------------------
-- Casos en filas sin nombres de columna (el orden lo lee filaACaso y filaAQa en dashboard/index.html: si cambia uno, cambian los dos).
-- Lo que se repite en miles de filas (de quién es, de qué archivo salió) va una sola vez, en "personas" y "origenes"; la fila lleva su número.
-- p_desde/p_hasta: rango de fechas (null = sin límite). p_sin_fecha: también los que no tienen fecha.
-- p_cambios: solo lo que cambió después de ese momento. p_despues y p_tope: páginas por id.
create or replace function perf.panel_casos(p_desde timestamptz default null, p_hasta timestamptz default null, p_sin_fecha boolean default false,
                                            p_cambios timestamptz default null, p_despues bigint default 0, p_tope int default 10000)
returns json language sql stable security invoker set search_path = '' as $$
  with f as (
    select r.* from perf.records r
     where r.id > p_despues
       and ((r.event_date is null and (p_sin_fecha or (p_desde is null and p_hasta is null)))
            or ((p_desde is null or r.event_date >= p_desde) and (p_hasta is null or r.event_date < p_hasta)))
       and (p_cambios is null or r.updated_at > p_cambios)
     order by r.id limit least(greatest(p_tope, 1), 20000)),
  g as (
    select f.*, jsonb_build_array(f.owner_raw, f.extra -> 'ownerKey', f.extra -> 'ownerDisplay', f.extra -> 'isQueue') per,
           jsonb_build_array(f.import_batch_id, f.source_file, f.extra -> 'sourceSheet', f.extra -> 'loadedAt', f.extra -> 'sourceType', f.project, f.work_type, f.system,
                             f.categoria, f.extra -> 'originalType', f.extra -> 'status', f.extra -> 'account', f.extra -> 'caseIdIsNumber', f.loe_ok) ori
    from f),
  p as (select x.per, row_number() over () - 1 i from (select distinct g.per from g) x),
  o as (select x.ori, row_number() over () - 1 i from (select distinct g.ori from g) x)
  select json_build_object('n', count(*), 'hasta', max(g.id), 'cambio', max(g.updated_at),
    'personas', (select coalesce(json_agg(p.per order by p.i), '[]'::json) from p), 'origenes', (select coalesce(json_agg(o.ori order by o.i), '[]'::json) from o),
    'filas', coalesce(json_agg(json_build_array(g.id, g.dedup_key, p.i, o.i, g.case_id, g.title, g.event_date, g.loe, g.loe_manual, g.ticket, g.horas_repetidas_de, g.aviso,
      g.extra -> 'guid', g.extra -> 'description', g.extra -> 'url', g.extra -> 'deliverablesUsed', g.extra -> 'about') order by g.id), '[]'::json))
  from g join p on p.per = g.per join o on o.ori = g.ori;
$$;

create or replace function perf.panel_qa(p_desde timestamptz default null, p_hasta timestamptz default null, p_sin_fecha boolean default false,
                                         p_cambios timestamptz default null, p_despues bigint default 0, p_tope int default 10000)
returns json language sql stable security invoker set search_path = '' as $$
  with f as (
    select r.* from perf.qa_records r
     where r.id > p_despues
       and ((r.date_completed is null and (p_sin_fecha or (p_desde is null and p_hasta is null)))
            or ((p_desde is null or r.date_completed >= p_desde) and (p_hasta is null or r.date_completed < p_hasta)))
       and (p_cambios is null or r.updated_at > p_cambios)
     order by r.id limit least(greatest(p_tope, 1), 20000)),
  g as (
    select f.*, jsonb_build_array(f.owner_raw, f.extra -> 'ownerKey', f.extra -> 'ownerDisplay') per,
           jsonb_build_array(f.import_batch_id, f.extra -> 'sourceFile', f.extra -> 'sourceSheet', f.extra -> 'loadedAt', f.reviewer, f.extra -> 'reviewerDisplay',
                             f.qa_status, f.extra -> 'qaType', f.is_na, f.extra -> 'caseIdIsNumber') ori
    from f),
  p as (select x.per, row_number() over () - 1 i from (select distinct g.per from g) x),
  o as (select x.ori, row_number() over () - 1 i from (select distinct g.ori from g) x)
  select json_build_object('n', count(*), 'hasta', max(g.id), 'cambio', max(g.updated_at),
    'personas', (select coalesce(json_agg(p.per order by p.i), '[]'::json) from p), 'origenes', (select coalesce(json_agg(o.ori order by o.i), '[]'::json) from o),
    'filas', coalesce(json_agg(json_build_array(g.id, g.dedup_key, p.i, o.i, g.case_id, g.date_completed, g.secondary_date, g.fix_comment, g.follow_up_level,
      g.extra -> 'qaComment') order by g.id), '[]'::json))
  from g join p on p.per = g.per join o on o.ori = g.ori;
$$;

-- Resumen por mes: lo que necesitan la tendencia de 6 meses, la lista de meses y los avisos de Overview, sin mandar los casos.
-- Los meses se cortan en la zona horaria de quien mira, igual que hace la página. Los reworks repetidos no entran (Cambio 39).
create or replace function perf.panel_resumen(p_desde timestamptz, p_hasta timestamptz, p_zona text default 'America/La_Paz')
returns json language sql stable security invoker set search_path = '' as $$
  select coalesce(json_agg(json_build_array(x.mes, x.persona, x.nombre, x.crudo, x.project, x.system, x.work_type, x.about, x.origen, x.estado, x.cola, x.categoria, x.n)), '[]'::json)
  from (
    select to_char(r.event_date at time zone p_zona, 'YYYY-MM') mes, r.extra ->> 'ownerKey' persona, max(r.extra ->> 'ownerDisplay') nombre, max(r.owner_raw) crudo,
           r.project, r.system, r.work_type, r.extra ->> 'about' about, r.extra ->> 'sourceType' origen, r.extra ->> 'status' estado,
           coalesce(r.extra ->> 'isQueue', 'false') = 'true' cola, r.categoria, count(*) n
    from perf.records r
    where r.event_date >= p_desde and r.event_date < p_hasta and r.horas_repetidas_de is null
    group by 1, 2, r.project, r.system, r.work_type, 8, 9, 10, 11, r.categoria) x;
$$;

create or replace function perf.panel_resumen_qa(p_desde timestamptz, p_hasta timestamptz, p_zona text default 'America/La_Paz')
returns json language sql stable security invoker set search_path = '' as $$
  select coalesce(json_agg(json_build_array(x.mes, x.persona, x.crudo, x.n)), '[]'::json)
  from (
    select to_char(q.date_completed at time zone p_zona, 'YYYY-MM') mes, q.extra ->> 'ownerKey' persona, max(q.owner_raw) crudo, count(*) n
    from perf.qa_records q where q.date_completed >= p_desde and q.date_completed < p_hasta group by 1, 2) x;
$$;

-- Documentos cargados (pestaña Files loaded), de todo el historial
create or replace function perf.panel_documentos()
returns json language sql stable security invoker set search_path = '' as $$
  select coalesce(json_agg(json_build_array(x.f, x.casos, x.qa, x.a, x.b)), '[]'::json)
  from (
    select z.f, sum(z.casos) casos, sum(z.qa) qa, min(z.a) a, max(z.b) b from (
      select r.source_file f, count(*) casos, 0 qa, min(r.event_date) a, max(r.event_date) b from perf.records r where r.source_file is not null group by 1
      union all
      select q.extra ->> 'sourceFile', 0, count(*), min(q.date_completed), max(q.date_completed) from perf.qa_records q where q.extra ->> 'sourceFile' is not null group by 1) z
    group by z.f) x;
$$;

-- ---------------------------------------------------------------------
-- 2) Fecha de ingreso desde Bamboo
-- ---------------------------------------------------------------------
create table if not exists public.bamboo_ingresos (
  bamboo_id  text primary key,
  hire_date  date not null,
  updated_at timestamptz not null default now()
);
alter table public.bamboo_ingresos enable row level security;   -- sin políticas: solo la leen las funciones de abajo y bamboo-sync
revoke all on public.bamboo_ingresos from public, anon, authenticated;
grant all on public.bamboo_ingresos to service_role;

-- Para Settings (solo el admin): la fecha de Bamboo de cada persona, con los nombres que usa el panel
create or replace function perf.fechas_ingreso() returns table (claves text[], hire_date date)
language sql stable security definer set search_path = '' as $$
  select array(select distinct k from unnest(array[perf.nombre_clave(x.full_name)] || x.name_keys) k where k is not null), i.hire_date
  from perf.people x join public.people p on p.id = x.tc_person_id join public.bamboo_ingresos i on i.bamboo_id = p.bamboo_id
  where privado.acceso_ok() and public.is_admin();
$$;

-- La misma del 44; lo único nuevo es la fecha de ingreso de Bamboo cuando no hay una escrita a mano
create or replace function perf.disponibilidad(p_desde date, p_hasta date)
returns table (person_id uuid, tc_person_id uuid, claves text[], horas_dia numeric, desde date, teorica numeric[], neta numeric[],
               con_bamboo boolean, pto_desde date, sin_feriados int[])
language plpgsql stable security definer set search_path = '' as $$
declare v_todos boolean := coalesce(auth.role(), '') = 'service_role'; v_horas numeric; v_pto date;
begin
  if not v_todos and not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  if p_hasta < p_desde or p_hasta - p_desde > 2200 then raise exception 'Rango de fechas no válido.'; end if;
  select coalesce((select (c.value #>> '{}')::numeric from public.rule_config c where c.key = 'effective_hours_per_day'), 6.5) into v_horas;
  select (c.value #>> '{}')::date into v_pto from public.rule_config c where c.key = 'pto_desde';
  return query
  with cfg as (select coalesce((select s.value from perf.app_settings s where s.key = 'owner_people_settings'), '{}'::jsonb) v),
  gente as (
    select x.id, x.tc_person_id tc, e.bamboo_id bid, e.country, e.left_at,
           array(select distinct k from unnest(array[perf.nombre_clave(x.full_name)] || x.name_keys) k where k is not null) ks,
           coalesce((select r.days from public.rule_schedules r where perf.nombre_clave(r.full_name) = perf.nombre_clave(e.full_name) limit 1), array[0, 1, 2, 3, 4]) trabaja
    from perf.people x
    left join public.people p on p.id = x.tc_person_id
    left join public.bamboo_employees e on e.bamboo_id = p.bamboo_id
    where v_todos or x.id = any (array(select perf.visible_person_ids()))
  ),
  g as (
    select gente.*, coalesce(nullif(a.v ->> 'hireDate', '')::date, (select i.hire_date from public.bamboo_ingresos i where i.bamboo_id = gente.bid)) ingreso, greatest(0, coalesce(nullif(a.v ->> 'capacityPct', '')::numeric, 100)) / 100 jornada
    from gente cross join cfg
    left join lateral (select cfg.v -> k v from unnest(gente.ks) k where cfg.v ? k order by k limit 1) a on true
  ),
  dias as (select d::date d from generate_series(p_desde::timestamp, p_hasta::timestamp, interval '1 day') d),
  libres as (
    select z.bid, z.day, sum(z.f) f from (
      select f.bamboo_id bid, f.day, f.fraccion f from privado.feriados_todos(p_desde, p_hasta) f
      union all
      select t.bamboo_id, t.day, t.ausente from public.coverage_pto t where t.day between p_desde and p_hasta) z
    group by 1, 2
  ),
  xs as (
    select g.id, dias.d, case when extract(isodow from dias.d)::int - 1 = any (g.trabaja)
          and (g.ingreso is null or dias.d >= g.ingreso) and (g.left_at is null or dias.d <= g.left_at) then g.jornada else 0 end t,
        greatest(0, 1 - coalesce(l.f, 0)) queda
    from g cross join dias left join libres l on l.bid = g.bid and l.day = dias.d
  ),
  sumas as (select xs.id, array_agg(round(xs.t, 3) order by xs.d) t, array_agg(round(xs.t * xs.queda, 3) order by xs.d) n from xs group by xs.id)
  select g.id, g.tc, g.ks, v_horas, p_desde, s.t, s.n, g.bid is not null, v_pto,
         array(select a from generate_series(extract(year from p_desde)::int, extract(year from p_hasta)::int) a
                where g.bid is not null and not exists (select 1 from public.rule_holidays h where h.country = g.country and extract(year from h.day) = a))
  from g join sumas s on s.id = g.id
  order by g.id;
end;
$$;
revoke all on function perf.disponibilidad(date, date) from public, anon;
grant execute on function perf.disponibilidad(date, date) to authenticated, service_role;

do $$ declare f text; begin
  foreach f in array array['perf.panel_casos(timestamptz, timestamptz, boolean, timestamptz, bigint, int)', 'perf.panel_qa(timestamptz, timestamptz, boolean, timestamptz, bigint, int)',
    'perf.panel_resumen(timestamptz, timestamptz, text)', 'perf.panel_resumen_qa(timestamptz, timestamptz, text)', 'perf.panel_documentos()', 'perf.fechas_ingreso()'] loop
    execute 'revoke all on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3) Feriado movido: dentro del mismo mes
-- ---------------------------------------------------------------------
-- Días a los que esta persona puede mover su feriado: hábiles del mismo mes, desde hoy, sin otro feriado, PTO ni coverage.
-- Misma regla que diasParaFeriado (src/coverage.js): si cambia una, cambian las dos.
create or replace function privado.dias_para_feriado(p_person uuid, p_original date) returns setof date
language sql stable security definer set search_path = '' as $$
  with m as (select date_trunc('month', p_original)::date a, (date_trunc('month', p_original) + interval '1 month - 1 day')::date b)
  select d::date from m, generate_series(greatest(m.a, privado.local()::date)::timestamp, m.b::timestamp, interval '1 day') d
   where extract(isodow from d) <= 5 and d::date <> p_original
     and not exists (select 1 from privado.feriados_personas(m.a, m.b) f where f.person_id = p_person and f.day = d::date and f.original <> p_original)
     and not exists (select 1 from public.coverage_turnos t where t.person_id = p_person and t.day = d::date)
     and not privado.con_pto(p_person, d::date);
$$;

create or replace function privado.feriado_movido_regla() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_persona uuid;
begin
  if auth.uid() is null then return new; end if;   -- cargas por SQL y bamboo-sync
  if tg_op = 'UPDATE' then if new.new_day = old.new_day and new.original_day = old.original_day then return new; end if; end if;
  if date_trunc('month', new.new_day) <> date_trunc('month', new.original_day) then raise exception 'Elige un día del mismo mes.'; end if;
  if extract(isodow from new.new_day) > 5 then raise exception 'La nueva fecha cae en fin de semana.'; end if;
  select id into v_persona from public.people where bamboo_id = new.bamboo_id limit 1;
  if exists (select 1 from privado.feriados_personas(new.new_day, new.new_day) f where f.person_id = v_persona and f.original <> new.original_day) then
    raise exception 'Ese día ya es feriado para esta persona.';
  end if;
  -- Sin días libres, decide el líder: cualquier día hábil del mes, aunque haya pasado
  if not exists (select 1 from privado.dias_para_feriado(v_persona, new.original_day)) then return new; end if;
  if new.new_day < privado.local()::date then raise exception 'Elige un día que no haya pasado.'; end if;
  if privado.con_pto(v_persona, new.new_day) then raise exception 'Esta persona tiene PTO ese día.'; end if;
  if exists (select 1 from public.coverage_turnos where person_id = v_persona and day = new.new_day) then raise exception 'Esta persona está en coverage ese día.'; end if;
  return new;
end;
$$;
drop trigger if exists holiday_moves_regla on public.holiday_moves;
create trigger holiday_moves_regla before insert or update on public.holiday_moves for each row execute function privado.feriado_movido_regla();

-- Tiene coverage en su feriado y ya no le queda ningún día del mes: su líder decide. Un solo aviso por feriado.
-- Devuelve si a alguien le llegó (un líder sin avisos activados lo ve en Coverage, pero no recibe nada).
create or replace function privado.avisar_feriado_sin_dia(p_person uuid, p_dia date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare f record; l uuid; n text;
begin
  if not exists (select 1 from public.coverage_turnos where day = p_dia and person_id = p_person) then return false; end if;
  select * into f from privado.feriados_personas(p_dia, p_dia) x where x.person_id = p_person limit 1;
  if not found or exists (select 1 from privado.dias_para_feriado(p_person, f.original) d where d <> p_dia) then return false; end if;
  select full_name into n from public.people where id = p_person;
  for l in select privado.lideres_de(p_person) loop
    perform privado.crear_aviso(l, 'coverage_feriado', 'covsindia:' || f.original || ':' || p_person, '#/coverage/' || p_dia,
      case when privado.en_es(l) then 'A ' || n || ' no le quedan días en ' || privado.mes_txt(p_dia, true) || ' para tomar su feriado del ' || privado.fecha_txt(p_dia, true) || '. Decide tú.'
        else n || ' has no days left in ' || privado.mes_txt(p_dia, false) || ' to take their ' || privado.fecha_txt(p_dia, false) || ' holiday. You decide.' end);
  end loop;
  return exists (select 1 from privado.avisos where clave = 'covsindia:' || f.original || ':' || p_person);
end;
$$;

-- La persona abre "Mover mi feriado" y no hay días: el aviso sale en ese momento
create or replace function public.coverage_feriado_sin_dias(p_dia date) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() or public.my_person_id() is null then raise exception 'Tu acceso está desactivado.'; end if;
  return privado.avisar_feriado_sin_dia(public.my_person_id(), p_dia);
end;
$$;
revoke all on function public.coverage_feriado_sin_dias(date) from public, anon;
grant execute on function public.coverage_feriado_sin_dias(date) to authenticated;

-- Y aunque no la abra: una revisión por hora, en horario de avisos
create or replace function privado.feriados_sin_dia() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; v_mes date := date_trunc('month', privado.local())::date;
begin
  if not privado.en_horario() then return; end if;
  for r in select distinct t.person_id, t.day from public.coverage_turnos t
             join privado.feriados_personas(v_mes, (v_mes + interval '1 month - 1 day')::date) f on f.person_id = t.person_id and f.day = t.day loop
    perform privado.avisar_feriado_sin_dia(r.person_id, r.day);
  end loop;
end;
$$;
revoke all on function privado.dias_para_feriado(uuid, date), privado.feriado_movido_regla(), privado.avisar_feriado_sin_dia(uuid, date), privado.feriados_sin_dia() from public, anon, authenticated;
select cron.schedule('feriados-sin-dia', '7 * * * *', 'select privado.feriados_sin_dia()');

notify pgrst, 'reload schema';
