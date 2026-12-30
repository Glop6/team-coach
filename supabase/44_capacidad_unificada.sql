-- =====================================================================
--  TEAM COACH · Cambio 61: una sola definición de capacidad y equipos de la vista del cliente
--
--  1. Horas disponibles = días que trabaja la persona − feriados de su país y ciudad (en la fecha en que los toma)
--     − PTO aprobado (medio día = la mitad), × horas efectivas por día. La regla vive SOLO aquí (perf.disponibilidad):
--     la usan el dashboard (Capacity, By Groups y Monthly Meeting) y la función "coach" (1:1 y reuniones grupales),
--     que solo suman los días que les tocan.
--       · Horas efectivas por día: rule_config "effective_hours_per_day" (Reglas → Configuración). No es lo mismo que
--         "hours_per_day", que son las horas que se registran en Bamboo.
--       · Horario propio (rule_schedules), fecha de ingreso y % de jornada (perf.app_settings "owner_people_settings").
--     Utilización = horas de producción y soporte / horas disponibles. Los reworks van aparte, como % de las horas.
--  2. rule_config "pto_desde": desde qué día hay PTO cargado. Lo adelanta la carga única de PTO (bamboo-sync, "historial").
--  3. Vista del cliente: qué grupos aparecen y qué personas se incluyen o excluyen sueltas. Todo empieza desmarcado.
--     La marca el admin desde la app: aquí no va ningún nombre.
--
--  Va DESPUÉS de 43_pedidos_areas.sql y ANTES de publicar bamboo-sync, coach y la app. Re-ejecutable.
--  Si se corre otra vez el 40, no hace falta repetir este.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Configuración
-- ---------------------------------------------------------------------
insert into public.rule_config (key, value) values ('effective_hours_per_day', '6.5') on conflict (key) do nothing;
insert into public.rule_config (key, value)
select 'pto_desde', to_jsonb(date_trunc('month', min(day))::date) from public.coverage_pto having min(day) is not null
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 2) Feriados de cada persona. Es la regla que tenía privado.feriados_personas (40), sin mirar si la persona sigue activa:
--    los meses pasados de quien ya salió también se calculan bien. La del 40 ahora sale de esta.
-- ---------------------------------------------------------------------
create or replace function privado.feriados_todos(p_desde date, p_hasta date)
returns table (person_id uuid, bamboo_id text, day date, nombre text, fraccion numeric, original date, move_id uuid, origen text)
language sql stable security definer set search_path = '' as $$
  with defs as (select coalesce((select value from public.rule_config where key = 'default_regions'), '{}'::jsonb) v),
  pe as (
    select p.id, e.bamboo_id, e.country, coalesce(
        (select c.region from public.holiday_choices c where c.bamboo_id = e.bamboo_id
            and exists (select 1 from public.rule_holidays h where h.country = e.country and h.region = c.region)),
        defs.v ->> e.country,
        (select h.region from public.rule_holidays h where h.country = e.country and h.region is not null order by h.day limit 1)) region
    from defs, public.people p join public.bamboo_employees e on e.bamboo_id = p.bamboo_id
  )
  select pe.id, pe.bamboo_id, coalesce(m.new_day, h.day), h.name, h.fraction, h.day, m.id, m.origen
  from pe join public.rule_holidays h on h.country = pe.country and (h.region is null or h.region = pe.region)
  left join public.holiday_moves m on m.bamboo_id = pe.bamboo_id and m.original_day = h.day
  where coalesce(m.new_day, h.day) between p_desde and p_hasta;
$$;
create or replace function privado.feriados_personas(p_desde date, p_hasta date)
returns table (person_id uuid, bamboo_id text, day date, nombre text, fraccion numeric, original date, move_id uuid, origen text)
language sql stable security definer set search_path = '' as $$
  select f.* from privado.feriados_todos(p_desde, p_hasta) f join public.people p on p.id = f.person_id where p.status in ('activo', 'pausado');
$$;
revoke all on function privado.feriados_todos(date, date), privado.feriados_personas(date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3) Disponibilidad por persona y día
--    teorica[i] y neta[i] = parte del día (0 a 1) que la persona tiene disponible el día p_desde + (i − 1):
--      teorica: días que trabaja (con ingreso, salida y jornada), sin descontar nada
--      neta:    lo mismo, menos feriados y PTO
--    Horas = suma de los días × horas_dia. sin_feriados = años del rango sin feriados cargados para su país.
--    Cada quien recibe solo a las personas que puede ver en Rendimiento; "coach" (service_role), a todas.
-- ---------------------------------------------------------------------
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
    select gente.*, nullif(a.v ->> 'hireDate', '')::date ingreso, greatest(0, coalesce(nullif(a.v ->> 'capacityPct', '')::numeric, 100)) / 100 jornada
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

-- ---------------------------------------------------------------------
-- 4) Vista del cliente: quién aparece
-- ---------------------------------------------------------------------
create table if not exists public.coverage_cliente_grupos (
  group_id uuid primary key references public.groups (id) on delete cascade
);
create table if not exists public.coverage_cliente_personas (
  person_id uuid primary key references public.people (id) on delete cascade,
  incluida  boolean not null      -- manda sobre su grupo: true = incluir, false = excluir
);
do $$ declare tb text; begin
  foreach tb in array array['coverage_cliente_grupos', 'coverage_cliente_personas'] loop
    execute format('alter table public.%I enable row level security', tb);
    execute format('revoke all on public.%I from public, anon, authenticated', tb);
    execute format('grant all on public.%I to service_role', tb);
    execute format('grant select, insert, update, delete on public.%I to authenticated', tb);
    execute format('drop policy if exists acceso_vigente on public.%I', tb);
    execute format('create policy acceso_vigente on public.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', tb);
    execute format('drop policy if exists %I on public.%I', tb || '_admin', tb);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', tb || '_admin', tb);
  end loop;
end $$;

-- Personas que aparecen, ya resueltas (quien asigna no lee todos los grupos). Vacío = el admin todavía no marcó nada.
create or replace function public.coverage_cliente_gente() returns table (person_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.id from public.people p
  left join public.coverage_cliente_personas x on x.person_id = p.id
  where privado.acceso_ok() and public.can_assign()
    and coalesce(x.incluida, exists (select 1 from public.coverage_cliente_grupos g where g.group_id = p.group_id));
$$;
revoke all on function public.coverage_cliente_gente() from public, anon;
grant execute on function public.coverage_cliente_gente() to authenticated;

notify pgrst, 'reload schema';
