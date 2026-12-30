-- =====================================================================
--  TEAM COACH · Cambio 56: preparación de reuniones grupales
--  Tipos: "grupo" (el líder con su grupo), "leads" (Leads sync) y "equipo" (Team meeting). Los dos últimos, solo del admin.
--
--  · preps_grupales: lo que se puede mostrar en pantalla. La escribe la función "coach"; la app solo cambia
--    el checklist y la reunión a la que queda vinculada.
--  · prep_grupal_lider: "Solo para el líder" (quién está en riesgo y por qué). Va en OTRA tabla para que nunca viaje
--    con lo que se muestra. Cada fila sobre una persona la ve solo quien puede escribir sobre ella
--    (public.can_write_about): lo que trata de un líder o co-líder lo ve solo el admin.
--  · prep_grupal_marcas: "Útil" / "Descartar" de cada punto de la IA, por líder (de ahí aprende la siguiente).
--  · temas_grupo: marcas "resuelto" / "se repite" de los temas que se repiten en el grupo.
--  · bamboo_proximos: ausencias y feriados de las próximas semanas (la llena "bamboo-sync"; bamboo_days llega
--    solo hasta fin de mes). Sin el tipo ni el motivo de la ausencia.
--  · perf.resumen_rango: casos, horas y QA por persona entre dos fechas (solo para la función "coach").
--  Las personas (rol "member") no ven nada de esto. Nada para anon.
--
--  Va DESPUÉS de 38_feedback.sql y ANTES de publicar "coach" y "bamboo-sync". Solo agrega. Re-ejecutable.
-- =====================================================================

-- Quién puede ver y usar la preparación: el admin todas; cada líder, la de sus grupos
create or replace function public.puede_prep_grupal(p_tipo text, p_group uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or (p_tipo = 'grupo' and p_group is not null and not public.is_member() and p_group in (select public.my_group_ids()));
$$;
revoke all on function public.puede_prep_grupal(text, uuid) from public, anon;
grant execute on function public.puede_prep_grupal(text, uuid) to authenticated, service_role;

-- 1) La preparación (compartible)
create table if not exists public.preps_grupales (
  id              uuid primary key default gen_random_uuid(),
  tipo            text not null check (tipo in ('grupo', 'leads', 'equipo')),
  group_id        uuid references public.groups (id) on delete cascade,
  result          jsonb not null,
  checklist       jsonb not null default '{}'::jsonb check (jsonb_typeof(checklist) = 'object' and length(checklist::text) <= 4000),
  meeting_id      uuid references public.meetings (id) on delete set null,
  created_by      uuid,
  created_by_name text,
  created_at      timestamptz not null default now(),
  constraint preps_grupales_grupo check ((tipo = 'grupo') = (group_id is not null))
);
create index if not exists preps_grupales_idx on public.preps_grupales (tipo, group_id, created_at desc);
create index if not exists preps_grupales_meeting_idx on public.preps_grupales (meeting_id);

-- 2) Solo para el líder
create table if not exists public.prep_grupal_lider (
  id         uuid primary key default gen_random_uuid(),
  prep_id    uuid not null references public.preps_grupales (id) on delete cascade,
  person_id  uuid references public.people (id) on delete cascade,   -- null: dato del grupo (por ejemplo, un grupo de 2)
  clase      text not null check (clase in ('riesgo', 'patron', 'kudo', 'tarea', 'bamboo', 'numeros')),
  datos      jsonb not null,
  solo_admin boolean not null default false
);
create index if not exists prep_grupal_lider_idx on public.prep_grupal_lider (prep_id);

-- 3) Útil / Descartar
create table if not exists public.prep_grupal_marcas (
  prep_id    uuid not null references public.preps_grupales (id) on delete cascade,
  clave      text not null check (length(clave) <= 40),
  created_by uuid not null default auth.uid(),
  util       boolean not null,
  seccion    text not null check (seccion in ('bien', 'mejorar', 'agenda')),
  texto      text not null check (length(texto) <= 400),
  created_at timestamptz not null default now(),
  primary key (prep_id, clave, created_by)
);
create index if not exists prep_grupal_marcas_autor_idx on public.prep_grupal_marcas (created_by, created_at desc);

-- 4) Temas que se repiten en el grupo (una fila por marca)
create table if not exists public.temas_grupo (
  id              uuid primary key default gen_random_uuid(),
  tipo            text not null check (tipo in ('grupo', 'leads', 'equipo')),
  group_id        uuid references public.groups (id) on delete cascade,
  categoria       text not null check (length(categoria) between 1 and 200),
  estado          text not null check (estado in ('resuelto', 'se repite')),
  prep_id         uuid references public.preps_grupales (id) on delete set null,
  created_by      uuid not null default auth.uid(),
  created_by_name text,
  created_at      timestamptz not null default now(),
  constraint temas_grupo_grupo check ((tipo = 'grupo') = (group_id is not null))
);
create index if not exists temas_grupo_idx on public.temas_grupo (tipo, group_id, created_at desc);

create or replace function public.temas_grupo_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid(); new.created_by_name := public.my_display_name(); new.created_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.temas_grupo_stamp() from public, anon, authenticated;
drop trigger if exists temas_grupo_stamp on public.temas_grupo;
create trigger temas_grupo_stamp before insert on public.temas_grupo for each row execute function public.temas_grupo_stamp();

-- 5) Próximas semanas (Bamboo)
create table if not exists public.bamboo_proximos (
  bamboo_id text not null references public.bamboo_employees (bamboo_id) on delete cascade,
  day       date not null,
  ausente   numeric not null default 0,   -- 1 = todo el día, 0.5 = medio día, 0 = solo feriado
  feriado   text,
  primary key (bamboo_id, day)
);

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
do $$ declare tb text; begin
  foreach tb in array array['preps_grupales', 'prep_grupal_lider', 'prep_grupal_marcas', 'temas_grupo', 'bamboo_proximos'] loop
    execute format('alter table public.%I enable row level security', tb);
    execute format('revoke all on public.%I from public, anon, authenticated', tb);
    execute format('grant all on public.%I to service_role', tb);
    -- Un acceso desactivado no ve nada (igual que en las demás tablas, SQL 37)
    execute format('drop policy if exists acceso_vigente on public.%I', tb);
    execute format('create policy acceso_vigente on public.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', tb);
  end loop;
end $$;

grant select, update (checklist, meeting_id), delete on public.preps_grupales to authenticated;
drop policy if exists preps_grupales_ver on public.preps_grupales;
create policy preps_grupales_ver on public.preps_grupales for select to authenticated
  using (public.puede_prep_grupal(tipo, group_id));
drop policy if exists preps_grupales_editar on public.preps_grupales;
create policy preps_grupales_editar on public.preps_grupales for update to authenticated
  using (public.puede_prep_grupal(tipo, group_id))
  with check (public.puede_prep_grupal(tipo, group_id));
drop policy if exists preps_grupales_borrar on public.preps_grupales;
create policy preps_grupales_borrar on public.preps_grupales for delete to authenticated using (public.is_admin());

-- Solo se vincula una reunión que esa cuenta puede ver
create or replace function public.preps_grupales_reunion() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.meeting_id is not null and new.meeting_id is distinct from old.meeting_id
     and not public.is_admin() and not exists (select 1 from public.meetings m where m.id = new.meeting_id and m.created_by = auth.uid()) then
    raise exception 'Solo puedes vincular una reunión que subiste tú.';
  end if;
  return new;
end;
$$;
revoke all on function public.preps_grupales_reunion() from public, anon, authenticated;
drop trigger if exists preps_grupales_reunion on public.preps_grupales;
create trigger preps_grupales_reunion before update on public.preps_grupales for each row execute function public.preps_grupales_reunion();

grant select on public.prep_grupal_lider to authenticated;
drop policy if exists prep_grupal_lider_ver on public.prep_grupal_lider;
create policy prep_grupal_lider_ver on public.prep_grupal_lider for select to authenticated
  using (public.is_admin()
         or (not solo_admin and not public.is_member()
             and exists (select 1 from public.preps_grupales g where g.id = prep_id)   -- con el RLS de preps_grupales
             and (person_id is null or public.can_write_about(person_id))));

grant select, insert, update, delete on public.prep_grupal_marcas to authenticated;
drop policy if exists prep_grupal_marcas_mias on public.prep_grupal_marcas;
create policy prep_grupal_marcas_mias on public.prep_grupal_marcas for all to authenticated
  using (created_by = auth.uid() and exists (select 1 from public.preps_grupales g where g.id = prep_id))
  with check (created_by = auth.uid() and exists (select 1 from public.preps_grupales g where g.id = prep_id));

grant select, insert, delete on public.temas_grupo to authenticated;
drop policy if exists temas_grupo_ver on public.temas_grupo;
create policy temas_grupo_ver on public.temas_grupo for select to authenticated using (public.puede_prep_grupal(tipo, group_id));
drop policy if exists temas_grupo_marcar on public.temas_grupo;
create policy temas_grupo_marcar on public.temas_grupo for insert to authenticated with check (public.puede_prep_grupal(tipo, group_id));
drop policy if exists temas_grupo_borrar on public.temas_grupo;
create policy temas_grupo_borrar on public.temas_grupo for delete to authenticated using (public.is_admin());

-- bamboo_proximos: igual que bamboo_days (cada quien, su cadena; el admin, todo)
grant select on public.bamboo_proximos to authenticated;
drop policy if exists bamboo_proximos_ver on public.bamboo_proximos;
create policy bamboo_proximos_ver on public.bamboo_proximos for select to authenticated
  using (public.is_admin() or bamboo_id in (select unnest(public.bamboo_visible())));

-- ---------------------------------------------------------------------
-- Casos, horas y QA por persona entre dos fechas (las dos inclusive, hora de Bolivia).
-- Mismas reglas que perf.resumen_casos (27_perf_horas.sql) y perf.resumen_qa (23_perf_qa_reglas.sql):
-- si cambia una, cambia la otra. Horas en minutos, como en resumen_casos.
-- ---------------------------------------------------------------------
create or replace function perf.resumen_rango(p_desde date, p_hasta date)
returns table (person_id uuid, casos integer, loe_produccion numeric, loe_soporte numeric, loe_rework numeric, qa_cerradas integer, qa_errores integer)
language sql stable security invoker set search_path = '' as $$
  with l as (select p_desde::timestamp at time zone 'America/La_Paz' de, (p_hasta + 1)::timestamp at time zone 'America/La_Paz' a),
  c as (
    select r.person_id, count(*) filter (where r.categoria = 'produccion')::int casos,
           coalesce(sum(x.loe) filter (where r.categoria = 'produccion'), 0) prod,
           coalesce(sum(x.loe) filter (where r.categoria = 'soporte'), 0) sop,
           coalesce(sum(x.loe) filter (where r.categoria = 'rework'), 0) rw
    from l, perf.records r
    cross join lateral (select case when r.horas_repetidas_de is null then coalesce(r.loe_manual, r.loe) end loe) x
    where r.person_id is not null and r.event_date >= l.de and r.event_date < l.a
      and case when r.extra->>'sourceType' = 'cw' then coalesce(r.extra->>'status', '') = 'Completed'
               when r.extra->>'sourceType' = 'site_services' and coalesce(r.extra->>'status', '') <> '' then r.extra->>'status' like 'Closed%'
               else true end
    group by 1
  ),
  q as (
    select q.person_id, count(*) filter (where k.c <> 'en_curso' or k.c is null)::int cerradas, count(*) filter (where k.c = 'bug')::int errores
    from l, perf.qa_records q
    cross join lateral (select perf.clase_qa(q.qa_status, coalesce(q.is_na, false)) c) k
    where q.person_id is not null and q.date_completed >= l.de and q.date_completed < l.a
    group by 1
  )
  select coalesce(c.person_id, q.person_id), coalesce(c.casos, 0), coalesce(c.prod, 0), coalesce(c.sop, 0), coalesce(c.rw, 0),
         coalesce(q.cerradas, 0), coalesce(q.errores, 0)
  from c full join q on q.person_id = c.person_id
$$;
revoke all on function perf.resumen_rango(date, date) from public, anon, authenticated;
grant execute on function perf.resumen_rango(date, date) to service_role;

notify pgrst, 'reload schema';
