-- =====================================================================
--  TEAM COACH · Cambio 57: coverage, calendario del equipo, lead de la semana y "Mi equipo"
--
--  Tablas
--    · coverage_dias / coverage_turnos: el calendario. Un día sin turnos es un día sin coverage (motivo = texto del Excel).
--    · coverage_metas: cuántas personas se pidieron por día (solo admin y asignadores).
--    · coverage_cargas: cada Excel cargado, con lo que había antes (para deshacer).
--    · coverage_cambios: quién cambió qué y cuándo.
--    · coverage_correos: a quién corresponde cada correo que se confirmó a mano.
--    · coverage_pto: ausencias aprobadas en Bamboo, sin tipo ni motivo, con la fecha de aprobación (la llena bamboo-sync).
--    · dailies_lead: quién lidera cada daily, por semana (lunes).
--    · persona_proyecto: proyecto principal de cada persona (para la capacidad).
--  Permisos
--    · Todos con sesión leen el calendario, la rotación, el proyecto y quién está fuera (nunca el motivo).
--    · Solo admin y public.asignadores cargan y editan. Todo lo que escribe pasa por funciones que lo comprueban.
--    · Cada persona mueve solo su propio feriado, y solo si ese día está en coverage; su líder lo ve y lo revierte.
--  Avisos: víspera a las 17:00 (el del lunes, el viernes), choques con PTO, feriados, dailies y cierre de mes.
--    Los crea la tarea "coverage-reloj" (cada 5 minutos) en la cola del SQL 37. Aquí se vuelven a crear
--    privado.resumen_de y public.avisos_tomar: si se corre otra vez el 37, hay que correr este después.
--
--  Va DESPUÉS de 39_prep_grupal.sql y ANTES de publicar bamboo-sync y la app. Re-ejecutable.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
create table if not exists public.coverage_cargas (
  id              uuid primary key default gen_random_uuid(),
  at              timestamptz not null default clock_timestamp(),
  by_user         uuid default auth.uid(),
  by_name         text,
  file_name       text not null,
  meses           text[] not null,              -- {'2027-01'}
  dias            int not null default 0,
  antes           jsonb not null,               -- {"dias": [...], "turnos": [...]} de esos meses antes de cargar
  undone_at       timestamptz,
  undone_by_name  text
);
create table if not exists public.coverage_dias (
  day       date primary key,
  motivo    text check (length(motivo) <= 200),
  carga_id  uuid references public.coverage_cargas (id) on delete set null
);
create table if not exists public.coverage_turnos (
  day        date not null references public.coverage_dias (day) on delete cascade,
  person_id  uuid not null references public.people (id) on delete cascade,
  es_ic      boolean not null default false,
  primary key (day, person_id)
);
create unique index if not exists coverage_turnos_un_ic on public.coverage_turnos (day) where es_ic;
create index if not exists coverage_turnos_persona_idx on public.coverage_turnos (person_id, day);
create table if not exists public.coverage_metas (
  day   date primary key references public.coverage_dias (day) on delete cascade,
  meta  int not null check (meta between 0 and 500)
);
create table if not exists public.coverage_cambios (
  id       bigserial primary key,
  at       timestamptz not null default clock_timestamp(),
  by_user  uuid default auth.uid(),
  by_name  text,
  tipo     text not null check (tipo in ('carga', 'deshacer', 'intercambio', 'reemplazo', 'ic', 'daily', 'feriado', 'feriado_revertido')),
  datos    jsonb not null default '{}'::jsonb
);
create table if not exists public.coverage_correos (
  usuario    text primary key check (usuario = lower(usuario) and length(usuario) between 1 and 200),
  person_id  uuid not null references public.people (id) on delete cascade
);
create table if not exists public.coverage_pto (
  bamboo_id  text not null references public.bamboo_employees (bamboo_id) on delete cascade,
  day        date not null,
  ausente    numeric not null check (ausente > 0 and ausente <= 1),   -- 0.5 = medio día
  aprobado   date,
  primary key (bamboo_id, day)
);
create table if not exists public.dailies_lead (
  semana      date not null check (extract(isodow from semana) = 1),
  daily       text not null check (daily in ('lp', 'ss')),
  person_id   uuid not null references public.people (id) on delete cascade,
  en_lugar_de uuid references public.people (id) on delete set null,   -- si alguien lo reemplaza
  primary key (semana, daily)
);
create table if not exists public.persona_proyecto (
  person_id  uuid primary key references public.people (id) on delete cascade,
  proyecto   text not null check (proyecto in ('lp', 'ss', 'seo', 'cw', 'otros'))
);
insert into public.app_config (key, value) values ('coverage', '{"umbral": 80}') on conflict (key) do nothing;

-- Un feriado movido por coverage se distingue de los que mueve un líder en Reglas
alter table public.holiday_moves add column if not exists origen text;

-- Choques ya avisados: si uno se resuelve y vuelve a aparecer, se avisa de nuevo
create table if not exists privado.coverage_vistos (
  tipo       text not null check (tipo in ('pto', 'feriado')),
  day        date not null,
  person_id  uuid not null references public.people (id) on delete cascade,
  visto_at   timestamptz not null,
  primary key (tipo, day, person_id)
);
revoke all on privado.coverage_vistos from public, anon, authenticated;

do $$ declare tb text; begin
  foreach tb in array array['coverage_cargas', 'coverage_dias', 'coverage_turnos', 'coverage_metas', 'coverage_cambios', 'coverage_correos', 'coverage_pto', 'dailies_lead', 'persona_proyecto'] loop
    execute format('alter table public.%I enable row level security', tb);
    execute format('revoke all on public.%I from public, anon, authenticated', tb);
    execute format('grant all on public.%I to service_role', tb);
    execute format('drop policy if exists acceso_vigente on public.%I', tb);
    execute format('create policy acceso_vigente on public.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', tb);
  end loop;
  foreach tb in array array['coverage_dias', 'coverage_turnos', 'dailies_lead', 'persona_proyecto'] loop   -- los leen todos
    execute format('grant select on public.%I to authenticated', tb);
    execute format('drop policy if exists %I on public.%I', tb || '_ver', tb);
    execute format('create policy %I on public.%I for select to authenticated using (true)', tb || '_ver', tb);
  end loop;
  foreach tb in array array['coverage_cargas', 'coverage_metas', 'coverage_cambios', 'coverage_correos'] loop   -- solo admin y asignadores
    execute format('grant select on public.%I to authenticated', tb);
    execute format('drop policy if exists %I on public.%I', tb || '_ver', tb);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_assign()))', tb || '_ver', tb);
  end loop;
end $$;
grant insert, update, delete on public.persona_proyecto to authenticated;
drop policy if exists persona_proyecto_editar on public.persona_proyecto;
create policy persona_proyecto_editar on public.persona_proyecto for all to authenticated
  using ((select public.can_assign())) with check ((select public.can_assign()));
-- coverage_pto no tiene política de lectura: se lee con coverage_fuera, que decide qué se muestra

-- ---------------------------------------------------------------------
-- Piezas internas
-- ---------------------------------------------------------------------
create or replace function privado.fecha_txt(d date, es boolean) returns text
language sql immutable set search_path = '' as $$
  select case when es then extract(day from d)::int || ' ' || (array['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'])[extract(month from d)::int]
    else (array['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'])[extract(month from d)::int] || ' ' || extract(day from d)::int end;
$$;
create or replace function privado.mes_txt(d date, es boolean) returns text
language sql immutable set search_path = '' as $$
  select case when es then (array['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'])[extract(month from d)::int]
    else (array['January','February','March','April','May','June','July','August','September','October','November','December'])[extract(month from d)::int] end;
$$;
create or replace function privado.en_es(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce((select lang = 'es' from public.profiles where id = u), false); $$;

create or replace function privado.coverage_ic(d date) returns text
language sql stable security definer set search_path = '' as $$
  select p.full_name from public.coverage_turnos c join public.people p on p.id = c.person_id where c.day = d and c.es_ic;
$$;

-- Admin y quienes asignan
create or replace function privado.gestores() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.id), '{}') from public.profiles p
   where not p.disabled and (p.role = 'admin' or exists (select 1 from public.asignadores a where a.user_id = p.id));
$$;

create or replace function privado.es_bolivia(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people x join public.bamboo_employees e on e.bamboo_id = x.bamboo_id
                  where x.id = p and x.status in ('activo', 'pausado') and e.country = 'bolivia');
$$;

create or replace function privado.con_pto(p uuid, d date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.coverage_pto t join public.people x on x.bamboo_id = t.bamboo_id where x.id = p and t.day = d);
$$;

-- Feriados de cada persona entre dos fechas: nacionales + el de su ciudad, en la fecha en que los toma.
-- Misma regla que feriadosPersona (bamboo-sync) y feriadosDe (src/bamboo.js): si cambia una, cambian las tres.
create or replace function privado.feriados_personas(p_desde date, p_hasta date)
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
    where p.status in ('activo', 'pausado')
  )
  select pe.id, pe.bamboo_id, coalesce(m.new_day, h.day), h.name, h.fraction, h.day, m.id, m.origen
  from pe join public.rule_holidays h on h.country = pe.country and (h.region is null or h.region = pe.region)
  left join public.holiday_moves m on m.bamboo_id = pe.bamboo_id and m.original_day = h.day
  where coalesce(m.new_day, h.day) between p_desde and p_hasta;
$$;

create or replace function privado.coverage_permiso() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_assign() then raise exception 'Solo el admin y quienes asignan pueden usar esta acción.'; end if;
  perform pg_advisory_xact_lock(5700057);   -- los cambios de coverage van de a uno
end;
$$;

-- Avisa a cada persona afectada y a sus líderes (menos a quien hizo el cambio)
create or replace function privado.coverage_avisar_cambio(p uuid, p_dia date, p_clave text, p_es text, p_en text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_yo uuid := privado.usuario_de(p); l uuid; n text;
begin
  if p_dia < privado.local()::date then return; end if;
  select full_name into n from public.people where id = p;
  if v_yo is distinct from auth.uid() then
    perform privado.crear_aviso(v_yo, 'coverage_cambio', 'covcambio:' || p_clave || ':' || p, '#/coverage/' || p_dia, case when privado.en_es(v_yo) then p_es else p_en end);
  end if;
  for l in select privado.lideres_de(p) loop
    if l is distinct from auth.uid() then
      perform privado.crear_aviso(l, 'coverage_cambio', 'covcambio:' || p_clave || ':' || p, '#/coverage/' || p_dia,
        case when privado.en_es(l) then 'Cambió el coverage de ' || n else n || '''s coverage changed' end);
    end if;
  end loop;
  perform privado.senalar(array(select privado.lideres_de(p)) || v_yo);
exception when others then raise warning 'avisos: %', sqlerrm;   -- un aviso nunca impide guardar
end;
$$;

-- Movió su feriado por un coverage que ya no tiene: su líder lo revisa
create or replace function privado.coverage_revisar_feriados() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; l uuid;
begin
  for r in select m.id, m.original_day, p.id person_id, p.full_name from public.holiday_moves m join public.people p on p.bamboo_id = m.bamboo_id
            where m.origen = 'coverage' and m.new_day >= privado.local()::date
              and not exists (select 1 from public.coverage_turnos c where c.person_id = p.id and c.day = m.original_day) loop
    for l in select privado.lideres_de(r.person_id) loop
      perform privado.crear_aviso(l, 'coverage_feriado', 'covsin:' || r.id || ':' || r.original_day, '#/coverage/' || r.original_day,
        case when privado.en_es(l) then r.full_name || ' ya no está en coverage el ' || privado.fecha_txt(r.original_day, true) || ', pero movió su feriado. Revísalo.'
          else r.full_name || ' is no longer on coverage on ' || privado.fecha_txt(r.original_day, false) || ' but moved their holiday. Please review.' end);
    end loop;
  end loop;
exception when others then raise warning 'avisos: %', sqlerrm;
end;
$$;

-- ---------------------------------------------------------------------
-- Leer (todos con sesión)
-- ---------------------------------------------------------------------
-- Nombre y foto de las personas del calendario. "cubre" = puede hacer coverage (equipo de Bolivia).
create or replace function public.coverage_gente()
returns table (id uuid, full_name text, nickname text, bamboo_id text, color text, cubre boolean, activa boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.nickname, p.bamboo_id, g.color, privado.es_bolivia(p.id), p.status in ('activo', 'pausado')
  from public.people p left join public.groups g on g.id = p.group_id
  where privado.acceso_ok() and (p.status in ('activo', 'pausado') or exists (select 1 from public.coverage_turnos c where c.person_id = p.id))
  order by p.full_name;
$$;

-- Quién está fuera por ausencia aprobada. Sin tipo ni motivo. "tardio" (aprobado ya empezado el mes) solo para quien gestiona.
create or replace function public.coverage_fuera(p_desde date, p_hasta date)
returns table (person_id uuid, day date, ausente numeric, tardio boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, t.day, t.ausente, case when public.can_assign() then coalesce(t.aprobado >= date_trunc('month', t.day)::date, false) end
  from public.coverage_pto t join public.people p on p.bamboo_id = t.bamboo_id
  where privado.acceso_ok() and p.status in ('activo', 'pausado') and t.day between p_desde and p_hasta
  order by t.day, p.id;
$$;

create or replace function public.coverage_feriados(p_desde date, p_hasta date)
returns table (person_id uuid, day date, nombre text, fraccion numeric, original date, move_id uuid, origen text)
language sql stable security definer set search_path = '' as $$
  select f.person_id, f.day, f.nombre, f.fraccion, f.original, f.move_id, f.origen
  from privado.feriados_personas(p_desde, p_hasta) f where privado.acceso_ok() order by f.day, f.person_id;
$$;

-- "Mi equipo": el líder y los compañeros de grupo. Solo nombre y foto.
create or replace function public.mi_equipo(p_person uuid)
returns table (id uuid, full_name text, nickname text, bamboo_id text, es_lider boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.nickname, p.bamboo_id, l.person_id is not null
  from public.people yo
  join public.people p on p.id <> yo.id and p.status in ('activo', 'pausado')
  left join public.group_leads l on l.group_id = yo.group_id and l.person_id = p.id
  where yo.id = p_person and privado.acceso_ok() and public.can_see_person(p_person) and (p.group_id = yo.group_id or l.person_id is not null)
  order by (l.person_id is not null) desc, coalesce(l.is_primary, false) desc, p.full_name;
$$;

-- Para unir los correos del Excel (lo que va antes de la @). Solo quien carga.
create or replace function public.coverage_usuarios() returns table (person_id uuid, usuario text)
language sql stable security definer set search_path = '' as $$
  select p.id, lower(split_part(coalesce(p.email, e.email), '@', 1)) from public.people p left join public.bamboo_employees e on e.bamboo_id = p.bamboo_id
   where public.can_assign() and p.status in ('activo', 'pausado') and coalesce(p.email, e.email) is not null;
$$;

-- Proyecto sugerido según los casos de los últimos 60 días con datos. pct = parte de sus casos en ese proyecto.
create or replace function public.proyectos_sugeridos() returns table (person_id uuid, proyecto text, pct int)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.tc_person_id p, case
        when r.project in ('CodeRoad Internal - LP', 'CodeRoad Internal - Postings', 'CodeRoad Internal - Reworks') then 'lp'
        when r.project = 'Site Services' then 'ss'
        when r.project in ('CodeRoad Internal - SEO', 'CodeRoad Internal - Core SEO', 'CodeRoad Internal - PPR SEO') then 'seo'
        when r.project = 'CodeRoad Internal - Copywriting' then 'cw' else 'otros' end pr, count(*) n
    from perf.records r join perf.people x on x.id = r.person_id
    where public.can_assign() and x.tc_person_id is not null and r.event_date > (select max(event_date) from perf.records where event_date <= now()) - interval '60 days'
    group by 1, 2)
  select distinct on (p) p, pr, round(100.0 * n / sum(n) over (partition by p))::int from r order by p, n desc, pr;
$$;

-- ---------------------------------------------------------------------
-- Cargar y deshacer
-- ---------------------------------------------------------------------
-- p_dias: [{"day":"2027-01-04","motivo":null,"meta":11,"ic":"uuid","personas":["uuid",…]}, …]. Reemplaza los meses que aparecen.
-- p_correos: [{"usuario":"nombre.apellido","person_id":"uuid"}] confirmados a mano.
create or replace function public.coverage_cargar(p_archivo text, p_dias jsonb, p_correos jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_meses text[]; v_antes jsonb; v_n int;
begin
  perform privado.coverage_permiso();
  if jsonb_typeof(p_dias) is distinct from 'array' or jsonb_array_length(p_dias) = 0 then raise exception 'No hay días para cargar.'; end if;
  if jsonb_array_length(p_dias) > 400 then raise exception 'El archivo tiene demasiados días.'; end if;
  select array_agg(distinct left(x ->> 'day', 7)) into v_meses from jsonb_array_elements(p_dias) x;
  select jsonb_build_object(
    'dias', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'motivo', d.motivo, 'carga_id', d.carga_id, 'meta', m.meta)) from public.coverage_dias d
        left join public.coverage_metas m on m.day = d.day where to_char(d.day, 'YYYY-MM') = any (v_meses)), '[]'::jsonb),
    'turnos', coalesce((select jsonb_agg(to_jsonb(c)) from public.coverage_turnos c where to_char(c.day, 'YYYY-MM') = any (v_meses)), '[]'::jsonb)) into v_antes;
  insert into public.coverage_cargas (by_name, file_name, meses, dias, antes)
  values (public.my_display_name(), left(coalesce(nullif(trim(p_archivo), ''), 'coverage.xlsx'), 200), v_meses, jsonb_array_length(p_dias), v_antes) returning id into v_id;

  delete from public.coverage_dias where to_char(day, 'YYYY-MM') = any (v_meses);
  insert into public.coverage_dias (day, motivo, carga_id)
  select (x ->> 'day')::date, nullif(left(trim(x ->> 'motivo'), 200), ''), v_id from jsonb_array_elements(p_dias) x;
  insert into public.coverage_metas (day, meta)
  select (x ->> 'day')::date, (x ->> 'meta')::int from jsonb_array_elements(p_dias) x where x ->> 'meta' is not null;
  insert into public.coverage_turnos (day, person_id, es_ic)
  select (x ->> 'day')::date, (x ->> 'ic')::uuid, true from jsonb_array_elements(p_dias) x where x ->> 'ic' is not null;
  insert into public.coverage_turnos (day, person_id)
  select distinct (x ->> 'day')::date, y::uuid from jsonb_array_elements(p_dias) x, jsonb_array_elements_text(coalesce(x -> 'personas', '[]'::jsonb)) y
   where y is distinct from x ->> 'ic';
  get diagnostics v_n = row_count;
  insert into public.coverage_correos (usuario, person_id)
  select distinct on (lower(c.usuario)) lower(c.usuario), c.person_id from jsonb_to_recordset(coalesce(p_correos, '[]'::jsonb)) c(usuario text, person_id uuid) where trim(c.usuario) <> ''
  on conflict (usuario) do update set person_id = excluded.person_id;

  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'carga', jsonb_build_object('archivo', p_archivo, 'meses', v_meses, 'dias', jsonb_array_length(p_dias)));
  perform privado.coverage_revisar_feriados();
  perform privado.senalar(privado.gestores());
  return jsonb_build_object('id', v_id, 'dias', jsonb_array_length(p_dias), 'turnos', v_n);
end;
$$;

create or replace function public.coverage_deshacer(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.coverage_cargas;
begin
  perform privado.coverage_permiso();
  select * into c from public.coverage_cargas where id = p_id and undone_at is null for update;
  if not found then raise exception 'Esta carga ya se deshizo.'; end if;
  if exists (select 1 from public.coverage_cargas o where o.undone_at is null and o.at > c.at and o.meses && c.meses) then
    raise exception 'Hay una carga más nueva de ese mes. Deshaz primero la más nueva.';
  end if;
  delete from public.coverage_dias where to_char(day, 'YYYY-MM') = any (c.meses);
  insert into public.coverage_dias (day, motivo, carga_id)
  select d.day, d.motivo, (select id from public.coverage_cargas where id = d.carga_id) from jsonb_to_recordset(c.antes -> 'dias') d(day date, motivo text, carga_id uuid);
  insert into public.coverage_metas (day, meta) select d.day, d.meta from jsonb_to_recordset(c.antes -> 'dias') d(day date, meta int) where d.meta is not null;
  insert into public.coverage_turnos (day, person_id, es_ic)
  select t.day, t.person_id, t.es_ic from jsonb_to_recordset(c.antes -> 'turnos') t(day date, person_id uuid, es_ic boolean) join public.people p on p.id = t.person_id;
  update public.coverage_cargas set undone_at = now(), undone_by_name = public.my_display_name() where id = p_id;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'deshacer', jsonb_build_object('archivo', c.file_name, 'meses', c.meses));
  perform privado.coverage_revisar_feriados();
  perform privado.senalar(privado.gestores());
end;
$$;

-- ---------------------------------------------------------------------
-- Cambios manuales
-- ---------------------------------------------------------------------
-- A pasa del día A al día B y B del día B al día A. Cada quien toma el lugar del otro (también si era el IC).
create or replace function public.coverage_intercambiar(p_dia_a date, p_persona_a uuid, p_dia_b date, p_persona_b uuid, p_con_pto boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ic_a boolean; v_ic_b boolean; v_id bigint; v_na text; v_nb text;
begin
  perform privado.coverage_permiso();
  if p_dia_a = p_dia_b or p_persona_a = p_persona_b then raise exception 'Elige dos personas y dos días distintos.'; end if;
  select es_ic into v_ic_a from public.coverage_turnos where day = p_dia_a and person_id = p_persona_a;
  select es_ic into v_ic_b from public.coverage_turnos where day = p_dia_b and person_id = p_persona_b;
  if v_ic_a is null or v_ic_b is null then raise exception 'El coverage cambió mientras lo editabas. Recarga e intenta otra vez.'; end if;
  if exists (select 1 from public.coverage_turnos where (day = p_dia_b and person_id = p_persona_a) or (day = p_dia_a and person_id = p_persona_b)) then
    raise exception 'Una de las dos personas ya está en coverage el otro día.';
  end if;
  if not p_con_pto and (privado.con_pto(p_persona_a, p_dia_b) or privado.con_pto(p_persona_b, p_dia_a)) then
    raise exception 'Hay un choque con PTO en el nuevo día.';
  end if;
  delete from public.coverage_turnos where (day = p_dia_a and person_id = p_persona_a) or (day = p_dia_b and person_id = p_persona_b);
  insert into public.coverage_turnos (day, person_id, es_ic) values (p_dia_b, p_persona_a, v_ic_b), (p_dia_a, p_persona_b, v_ic_a);
  select full_name into v_na from public.people where id = p_persona_a;
  select full_name into v_nb from public.people where id = p_persona_b;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'intercambio',
    jsonb_build_object('dia_a', p_dia_a, 'a', v_na, 'dia_b', p_dia_b, 'b', v_nb)) returning id into v_id;
  perform privado.coverage_avisar_cambio(p_persona_a, greatest(p_dia_a, p_dia_b), v_id::text,
    'Tu coverage del ' || privado.fecha_txt(p_dia_a, true) || ' pasó al ' || privado.fecha_txt(p_dia_b, true), 'Your coverage moved from ' || privado.fecha_txt(p_dia_a, false) || ' to ' || privado.fecha_txt(p_dia_b, false));
  perform privado.coverage_avisar_cambio(p_persona_b, greatest(p_dia_a, p_dia_b), v_id::text,
    'Tu coverage del ' || privado.fecha_txt(p_dia_b, true) || ' pasó al ' || privado.fecha_txt(p_dia_a, true), 'Your coverage moved from ' || privado.fecha_txt(p_dia_b, false) || ' to ' || privado.fecha_txt(p_dia_a, false));
  perform privado.coverage_revisar_feriados();
end;
$$;

-- Una persona por otra en un día. Si quien entra ya estaba ese día y quien sale es el IC, solo cambian de rol.
create or replace function public.coverage_reemplazar(p_dia date, p_sale uuid, p_entra uuid, p_con_pto boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ic boolean; v_esta boolean; v_id bigint; v_s text; v_e text; f_es text := privado.fecha_txt(p_dia, true); f_en text := privado.fecha_txt(p_dia, false);
begin
  perform privado.coverage_permiso();
  if p_sale = p_entra then raise exception 'Elige a otra persona.'; end if;
  select es_ic into v_ic from public.coverage_turnos where day = p_dia and person_id = p_sale;
  if v_ic is null then raise exception 'El coverage cambió mientras lo editabas. Recarga e intenta otra vez.'; end if;
  v_esta := exists (select 1 from public.coverage_turnos where day = p_dia and person_id = p_entra);
  if v_esta and not v_ic then raise exception 'Esa persona ya está en coverage ese día.'; end if;
  if not v_esta and not privado.es_bolivia(p_entra) then raise exception 'Solo el equipo de Bolivia hace coverage.'; end if;
  if not p_con_pto and privado.con_pto(p_entra, p_dia) then raise exception 'Hay un choque con PTO en el nuevo día.'; end if;
  select full_name into v_s from public.people where id = p_sale;
  select full_name into v_e from public.people where id = p_entra;
  if v_esta then
    update public.coverage_turnos set es_ic = false where day = p_dia and person_id = p_sale;
    update public.coverage_turnos set es_ic = true where day = p_dia and person_id = p_entra;
  else
    delete from public.coverage_turnos where day = p_dia and person_id = p_sale;
    insert into public.coverage_turnos (day, person_id, es_ic) values (p_dia, p_entra, v_ic);
  end if;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), case when v_ic then 'ic' else 'reemplazo' end,
    jsonb_build_object('dia', p_dia, 'sale', v_s, 'entra', v_e, 'sigue', v_esta)) returning id into v_id;
  perform privado.coverage_avisar_cambio(p_sale, p_dia, v_id::text,
    case when v_esta then 'Ya no eres in charge el ' || f_es || '; sigues en coverage' else 'Ya no estás en coverage el ' || f_es end,
    case when v_esta then 'You''re no longer in charge on ' || f_en || '; you''re still on coverage' else 'You''re no longer on coverage on ' || f_en end);
  perform privado.coverage_avisar_cambio(p_entra, p_dia, v_id::text,
    case when v_ic then 'Estás in charge del coverage el ' || f_es else 'Estás en coverage el ' || f_es end,
    case when v_ic then 'You''re in charge of coverage on ' || f_en else 'You''re on coverage on ' || f_en end);
  perform privado.coverage_revisar_feriados();
end;
$$;

-- ---------------------------------------------------------------------
-- Mover mi feriado
-- ---------------------------------------------------------------------
create or replace function public.coverage_mover_feriado(p_dia date, p_nuevo date) returns void
language plpgsql security definer set search_path = '' as $$
declare v_yo uuid := public.my_person_id(); f record; l uuid; n text;
begin
  if v_yo is null then raise exception 'Tu usuario todavía no está vinculado a tu perfil.'; end if;
  if not exists (select 1 from public.coverage_turnos where day = p_dia and person_id = v_yo) then raise exception 'Ese día no estás en coverage.'; end if;
  select * into f from privado.feriados_personas(p_dia, p_dia) x where x.person_id = v_yo limit 1;
  if not found then raise exception 'Ese día no es feriado para ti.'; end if;
  if date_trunc('month', p_nuevo) <> date_trunc('month', p_dia) then raise exception 'Elige un día del mismo mes.'; end if;
  if p_nuevo < privado.local()::date then raise exception 'Elige un día que no haya pasado.'; end if;
  if extract(isodow from p_nuevo) > 5 then raise exception 'La nueva fecha cae en fin de semana.'; end if;
  if exists (select 1 from privado.feriados_personas(p_nuevo, p_nuevo) x where x.person_id = v_yo) then raise exception 'Ese día ya es feriado para ti.'; end if;
  if exists (select 1 from public.coverage_turnos where day = p_nuevo and person_id = v_yo) then raise exception 'Ese día estás en coverage.'; end if;
  if privado.con_pto(v_yo, p_nuevo) then raise exception 'Ese día ya tienes PTO.'; end if;
  if p_nuevo = f.original then delete from public.holiday_moves where id = f.move_id;
  else
    insert into public.holiday_moves (bamboo_id, original_day, new_day, note, origen) values (f.bamboo_id, f.original, p_nuevo, 'En coverage el ' || to_char(p_dia, 'DD/MM'), 'coverage')
    on conflict (bamboo_id, original_day) do update set new_day = excluded.new_day, note = excluded.note, origen = excluded.origen;
  end if;
  select full_name into n from public.people where id = v_yo;
  insert into public.coverage_cambios (by_name, tipo, datos) values (n, 'feriado', jsonb_build_object('persona', n, 'feriado', f.nombre, 'dia', p_dia, 'nuevo', p_nuevo));
  begin
    for l in select privado.lideres_de(v_yo) loop
      perform privado.crear_aviso(l, 'coverage_feriado', 'covmovio:' || v_yo || ':' || f.original || ':' || p_nuevo || ':' || extract(epoch from now()), '#/coverage/' || p_nuevo,
        case when privado.en_es(l) then n || ' movió su feriado del ' || privado.fecha_txt(p_dia, true) || ' al ' || privado.fecha_txt(p_nuevo, true) || ' por coverage'
          else n || ' moved their ' || privado.fecha_txt(p_dia, false) || ' holiday to ' || privado.fecha_txt(p_nuevo, false) || ' because of coverage' end);
    end loop;
    perform privado.senalar(array(select privado.lideres_de(v_yo)));
  exception when others then raise warning 'avisos: %', sqlerrm;
  end;
end;
$$;

-- El líder del grupo (o el admin) devuelve el feriado a su fecha. Nunca el propio.
create or replace function public.coverage_revertir_feriado(p_move uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m record; v_u uuid;
begin
  select h.*, p.id person_id, p.group_id, p.full_name into m from public.holiday_moves h join public.people p on p.bamboo_id = h.bamboo_id where h.id = p_move and h.origen = 'coverage';
  if not found then raise exception 'Ese cambio de feriado ya no existe.'; end if;
  if not (public.is_admin() or (not public.is_member() and m.person_id is distinct from public.my_person_id()
          and m.group_id in (select public.my_group_ids()))) then
    raise exception 'Solo el líder del grupo o el admin pueden revertirlo.';
  end if;
  delete from public.holiday_moves where id = p_move;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'feriado_revertido', jsonb_build_object('persona', m.full_name, 'dia', m.original_day, 'nuevo', m.new_day));
  v_u := privado.usuario_de(m.person_id);
  perform privado.crear_aviso(v_u, 'coverage_feriado', 'covrev:' || p_move, '#/coverage/' || m.original_day,
    case when privado.en_es(v_u) then 'Tu líder revirtió tu cambio de feriado del ' || privado.fecha_txt(m.new_day, true) else 'Your lead reverted your holiday change for ' || privado.fecha_txt(m.new_day, false) end);
  perform privado.senalar(array[v_u]);
end;
$$;

-- ---------------------------------------------------------------------
-- Lead de la semana
-- ---------------------------------------------------------------------
create or replace function privado.daily_txt(d text) returns text
language sql immutable set search_path = '' as $$ select case d when 'lp' then 'LP Build + Postings' else 'Site Services' end; $$;

create or replace function privado.pto_semana(p uuid, p_semana date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.coverage_pto t join public.people x on x.bamboo_id = t.bamboo_id where x.id = p and t.day between p_semana and p_semana + 4);
$$;

-- Semanas en que quien lidera tiene PTO. Lo ven quien gestiona (todas) y cada persona (las suyas).
create or replace function public.dailies_con_pto() returns table (semana date, daily text)
language sql stable security definer set search_path = '' as $$
  select d.semana, d.daily from public.dailies_lead d
   where d.semana >= privado.local()::date - 6 and (public.can_assign() or d.person_id = public.my_person_id()) and privado.pto_semana(d.person_id, d.semana);
$$;

create or replace function public.dailies_cargar(p_filas jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform privado.coverage_permiso();
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) not between 1 and 400 then raise exception 'No hay semanas para cargar.'; end if;
  insert into public.dailies_lead (semana, daily, person_id)
  select distinct on (f.semana, f.daily) f.semana, f.daily, f.person_id from jsonb_to_recordset(p_filas) f(semana date, daily text, person_id uuid)
  on conflict (semana, daily) do update set person_id = excluded.person_id, en_lugar_de = null where dailies_lead.person_id <> excluded.person_id;
  get diagnostics n = row_count;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'daily', jsonb_build_object('semanas', n));
  return n;
end;
$$;

create or replace function public.dailies_reemplazar(p_semana date, p_daily text, p_persona uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_antes uuid; v_u uuid; v_a text; v_n text;
begin
  select person_id into v_antes from public.dailies_lead where semana = p_semana and daily = p_daily for update;
  if not found then raise exception 'Esa semana no está en la rotación.'; end if;
  if not public.can_assign() and v_antes is distinct from public.my_person_id() then raise exception 'Solo quien lidera esa semana puede elegir su reemplazo.'; end if;
  if p_semana + 4 < privado.local()::date then raise exception 'Esa semana ya pasó.'; end if;
  if v_antes = p_persona or not exists (select 1 from public.people where id = p_persona and status in ('activo', 'pausado')) then raise exception 'Elige a otra persona.'; end if;
  update public.dailies_lead set person_id = p_persona, en_lugar_de = v_antes where semana = p_semana and daily = p_daily;
  select full_name into v_a from public.people where id = v_antes;
  select full_name into v_n from public.people where id = p_persona;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'daily', jsonb_build_object('semana', p_semana, 'daily', p_daily, 'sale', v_a, 'entra', v_n));
  v_u := privado.usuario_de(p_persona);
  if v_u is distinct from auth.uid() then
    perform privado.crear_aviso(v_u, 'daily', 'dailyre:' || p_semana || ':' || p_daily || ':' || extract(epoch from now()), '#/coverage',
      case when privado.en_es(v_u) then 'Eres el lead de ' || privado.daily_txt(p_daily) || ' la semana del ' || privado.fecha_txt(p_semana, true)
        else 'You''re leading ' || privado.daily_txt(p_daily) || ' the week of ' || privado.fecha_txt(p_semana, false) end);
  end if;
  perform privado.senalar(array[v_u, privado.usuario_de(v_antes)]);
end;
$$;

-- ---------------------------------------------------------------------
-- Ausencias desde Bamboo (solo bamboo-sync): reemplaza el rango de una vez
-- ---------------------------------------------------------------------
create or replace function public.coverage_pto_reemplazar(p_desde date, p_hasta date, p_filas jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.coverage_pto where day between p_desde and p_hasta;
  insert into public.coverage_pto (bamboo_id, day, ausente, aprobado)
  select f.bamboo_id, f.day, f.ausente, f.aprobado from jsonb_to_recordset(p_filas) f(bamboo_id text, day date, ausente numeric, aprobado date)
    join public.bamboo_employees e on e.bamboo_id = f.bamboo_id where f.day between p_desde and p_hasta
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------
-- Avisos
-- ---------------------------------------------------------------------
alter table privado.avisos drop constraint if exists avisos_tipo_check;
alter table privado.avisos add constraint avisos_tipo_check
  check (tipo in ('asignacion', 'uno_a_uno', 'tarea_hoy', 'incidencia', 'kudos', 'asig_confirmada', 'tarea_semana', 'resumen', 'feedback',
                  'coverage', 'coverage_cambio', 'coverage_feriado', 'coverage_gestion', 'daily'));

create or replace function privado.resumen_de(u uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  pr public.profiles; hoy date := privado.local()::date; domingo date := hoy + (7 - extract(isodow from hoy)::int);
  es boolean; tareas int := 0; asigs int := 0; horas text; hoy_txt text[] := '{}'; mas text[] := '{}'; n int; a record; txt text; cov record;
begin
  select * into pr from public.profiles where id = u;
  es := pr.lang = 'es';
  if privado.quiere(u, 'tarea_hoy') then
    select count(*) into tareas from public.actions x where x.due_date = hoy and x.status in ('pendiente', 'en curso', 'pausado')
      and (x.owner_id = pr.person_id and (not x.private or pr.role = 'admin') or (x.owner_id is null and pr.role = 'admin'));
  end if;
  if privado.quiere(u, 'asignacion') then
    select count(*) into asigs from public.asignaciones x where x.person_id = pr.person_id and x.estado <> 'cancelada' and hoy between x.desde and x.hasta;
  end if;
  if privado.quiere(u, 'uno_a_uno') then
    select string_agg(x.hora, ', ' order by x.hora) into horas from public.uno_a_uno x where x.created_by = u and x.fecha = hoy;
  end if;
  -- Tareas de esta semana: cada una se cuenta una sola vez
  if privado.quiere(u, 'tarea_semana') then
    for a in select x.id, x.due_date from public.actions x where x.due_date > hoy and x.due_date <= domingo and x.status in ('pendiente', 'en curso', 'pausado')
               and x.owner_id = pr.person_id and not x.private loop
      perform privado.crear_aviso(u, 'tarea_semana', 'semana:' || a.id || ':' || a.due_date, '#/pendientes');
    end loop;
  end if;

  if tareas > 0 then hoy_txt := hoy_txt || (tareas || case when es then case when tareas = 1 then ' tarea' else ' tareas' end else case when tareas = 1 then ' task' else ' tasks' end end); end if;
  if asigs > 0 then hoy_txt := hoy_txt || (asigs || case when es then case when asigs = 1 then ' asignación' else ' asignaciones' end else case when asigs = 1 then ' assignment' else ' assignments' end end); end if;
  if horas is not null then hoy_txt := hoy_txt || (case when es then '1:1 a las ' else '1:1 at ' end || horas); end if;

  -- Cambio 57: coverage de hoy
  if privado.quiere(u, 'coverage') then
    select c.es_ic, privado.coverage_ic(hoy) ic, (select count(*) from public.coverage_turnos o where o.day = hoy and not o.es_ic) otros
      into cov from public.coverage_turnos c where c.day = hoy and c.person_id = pr.person_id;
    if found then
      hoy_txt := hoy_txt || case when cov.es_ic then case when es then 'in charge del coverage (' || cov.otros || case when cov.otros = 1 then ' persona)' else ' personas)' end else 'in charge of coverage (' || cov.otros || case when cov.otros = 1 then ' person)' else ' people)' end end
        else 'coverage' || coalesce(' (in charge: ' || cov.ic || ')', '') end;
    end if;
  end if;

  -- Lo que esperaba al resumen. Una asignación o tarea de hoy ya está contada arriba.
  for a in select v.tipo, count(*)::int c from privado.avisos v left join public.asignaciones s on s.id = v.asignacion_id
            where v.user_id = u and v.estado = 'resumen' and v.tipo not in ('resumen', 'uno_a_uno', 'tarea_hoy') and (v.vence_at is null or v.vence_at > privado.ahora())
              and not (v.tipo = 'asignacion' and hoy between s.desde and s.hasta)
            group by v.tipo order by v.tipo loop
    n := a.c;
    mas := mas || (n || ' ' || case a.tipo
      when 'kudos' then 'kudos'
      when 'tarea_semana' then case when es then case when n = 1 then 'tarea vence esta semana' else 'tareas vencen esta semana' end else case when n = 1 then 'task due this week' else 'tasks due this week' end end
      when 'asig_confirmada' then case when es then case when n = 1 then 'asignación confirmada' else 'asignaciones confirmadas' end else case when n = 1 then 'assignment confirmed' else 'assignments confirmed' end end
      when 'asignacion' then case when es then case when n = 1 then 'asignación nueva' else 'asignaciones nuevas' end else case when n = 1 then 'new assignment' else 'new assignments' end end
      else case when es then case when n = 1 then 'novedad' else 'novedades' end else case when n = 1 then 'update' else 'updates' end end end);
  end loop;
  update privado.avisos set estado = 'en_resumen' where user_id = u and estado = 'resumen';

  if hoy_txt = '{}' and mas = '{}' then return; end if;
  txt := concat_ws(' · ', case when hoy_txt <> '{}' then case when es then 'Hoy: ' else 'Today: ' end || array_to_string(hoy_txt, ', ') end,
                   case when mas <> '{}' then array_to_string(mas, ' · ') end);
  perform privado.crear_aviso(u, 'resumen', 'resumen:' || hoy, '#/', txt, ((hoy + 1)::timestamp at time zone 'America/La_Paz'));
end;
$$;

create or replace function public.avisos_tomar() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record; v_out jsonb := '[]'; v_subs jsonb; v_token text; v_n int; v_now timestamptz := privado.ahora(); v_asig public.asignaciones;
begin
  perform pg_advisory_xact_lock(5400054);   -- de a uno: el máximo por hora se cuenta bien
  update privado.avisos set estado = 'pendiente' where estado = 'enviando' and tomado_at < v_now - interval '2 minutes';
  for v in select * from privado.avisos where estado = 'pendiente'
            order by case tipo when 'uno_a_uno' then 0 when 'coverage' then 1 when 'asignacion' then 1 when 'resumen' then 2 else 3 end, created_at limit 100 loop
    if (v.vence_at is not null and v.vence_at <= v_now) or v.intentos >= 3 or not privado.recibe_avisos(v.user_id) then
      update privado.avisos set estado = 'descartado', motivo = case when v.intentos >= 3 then 'no se pudo enviar' else 'venció' end where id = v.id; continue;
    end if;
    if not privado.en_horario() then
      -- Un 1:1 espera a las 8:00 (y vence solo); lo demás va al próximo resumen
      if v.tipo <> 'uno_a_uno' then update privado.avisos set estado = case when tipo = 'resumen' then 'descartado' else 'resumen' end, motivo = 'fuera de horario' where id = v.id; end if;
      continue;
    end if;
    if v.tipo not in ('uno_a_uno', 'coverage') then   -- Cambio 57: el de la víspera de coverage no se posterga
      select count(*) into v_n from privado.avisos where user_id = v.user_id and tipo not in ('uno_a_uno', 'coverage')
         and ((estado = 'enviado' and enviado_at > v_now - interval '1 hour') or estado = 'enviando');
      if v_n >= 3 then update privado.avisos set estado = 'resumen', motivo = 'máximo por hora' where id = v.id; continue; end if;
    end if;
    -- Solo dispositivos con la sesión abierta
    select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) into v_subs
      from public.push_subs s where s.user_id = v.user_id and exists (select 1 from auth.sessions x where x.id = s.session_id);
    if v_subs is null then update privado.avisos set estado = 'descartado', motivo = 'sin dispositivos' where id = v.id; continue; end if;

    -- "Entendido" directo: solo si ya tiene hora de inicio y duración
    v_token := null;
    if v.tipo = 'asignacion' then
      select * into v_asig from public.asignaciones where id = v.asignacion_id;
      if v_asig.estado = 'pendiente' and v_asig.hora_inicio is not null and v_asig.minutos is not null then
        v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
      end if;
    end if;
    update privado.avisos set estado = 'enviando', tomado_at = v_now, intentos = intentos + 1,
      token_hash = case when v_token is not null then encode(sha256(v_token::bytea), 'hex') end where id = v.id;
    v_out := v_out || jsonb_build_object('id', v.id, 'subs', v_subs, 'alta', v.tipo in ('asignacion', 'uno_a_uno', 'coverage'),
      'segundos', greatest(60, least(43200, coalesce(extract(epoch from v.vence_at - v_now)::int, 43200))),
      'datos', jsonb_build_object('id', v.id, 'tipo', v.tipo, 'titulo', v.titulo, 'url', v.url, 'n', privado.pendientes_n(v.user_id), 'token', v_token,
        'lang', (select lang from public.profiles where id = v.user_id)));
  end loop;
  return v_out;
end;
$$;

create or replace function privado.coverage_reloj() returns void
language plpgsql security definer set search_path = '' as $$
declare
  ahora timestamp := privado.local(); hoy date := ahora::date; hora time := ahora::time; dow int := extract(isodow from hoy);
  fin_mes date := (date_trunc('month', hoy) + interval '1 month - 1 day')::date; sello text := extract(epoch from privado.ahora())::bigint::text;
  obj date; r record; u uuid; l uuid; n int; es boolean; cuando text; ic text; sem date;
begin
  if not privado.en_horario() then return; end if;

  -- 1) La víspera, desde las 17:00. El viernes se avisa el lunes (no hay avisos en fin de semana).
  if hora >= '17:00' then
    obj := hoy + case when dow = 5 then 3 else 1 end;
    ic := privado.coverage_ic(obj);
    select count(*) into n from public.coverage_turnos where day = obj and not es_ic;
    for r in select person_id, es_ic from public.coverage_turnos where day = obj loop
      u := privado.usuario_de(r.person_id); es := privado.en_es(u);
      cuando := case when dow = 5 then case when es then 'El lunes' else 'On Monday' end else case when es then 'Mañana' else 'Tomorrow' end end;
      perform privado.crear_aviso(u, 'coverage', 'cov:' || obj || ':' || case when r.es_ic then 'ic' else 'p' end, '#/coverage/' || obj,
        case when r.es_ic then case when es then cuando || ' estás in charge del coverage (' || n || case when n = 1 then ' persona)' else ' personas)' end else cuando || ' you''re in charge of coverage (' || n || case when n = 1 then ' person)' else ' people)' end end
          else case when es then cuando || ' estás en coverage.' else cuando || ' you''re on coverage.' end || coalesce(' In charge: ' || ic, '') end,
        obj::timestamp at time zone 'America/La_Paz');
    end loop;
  end if;

  -- 2) Coverage con PTO aprobado: a la persona, y un solo aviso con todos los nuevos a quien gestiona
  delete from privado.coverage_vistos v where v.tipo = 'pto' and not (exists (select 1 from public.coverage_turnos c where c.day = v.day and c.person_id = v.person_id) and privado.con_pto(v.person_id, v.day));
  n := 0;
  for r in insert into privado.coverage_vistos (tipo, day, person_id, visto_at)
           select 'pto', c.day, c.person_id, privado.ahora() from public.coverage_turnos c where c.day >= hoy and privado.con_pto(c.person_id, c.day)
           on conflict do nothing returning day, person_id loop
    n := n + 1; obj := least(case when n = 1 then r.day else obj end, r.day);
    u := privado.usuario_de(r.person_id);
    perform privado.crear_aviso(u, 'coverage_cambio', 'covpto:' || r.day || ':' || sello, '#/coverage/' || r.day,
      case when privado.en_es(u) then 'Tienes PTO y coverage el ' || privado.fecha_txt(r.day, true) || '. Estamos buscando un reemplazo.'
        else 'You have PTO and coverage on ' || privado.fecha_txt(r.day, false) || '. We''re looking for a replacement.' end);
  end loop;
  if n > 0 then
    foreach u in array privado.gestores() loop
      perform privado.crear_aviso(u, 'coverage_gestion', 'covpto:' || sello || ':g', '#/coverage/' || obj,
        case when privado.en_es(u) then case when n = 1 then 'Una persona en coverage tiene PTO. Elige un reemplazo.' else n || ' turnos de coverage chocan con PTO. Elige reemplazos.' end
          else case when n = 1 then 'Someone on coverage has PTO. Choose a replacement.' else n || ' coverage shifts clash with PTO. Choose replacements.' end end);
    end loop;
  end if;

  -- 3) Coverage en su feriado: elegir otro día del mes
  delete from privado.coverage_vistos v where v.tipo = 'feriado' and not (exists (select 1 from public.coverage_turnos c where c.day = v.day and c.person_id = v.person_id)
    and exists (select 1 from privado.feriados_personas(v.day, v.day) f where f.person_id = v.person_id));
  for r in with nuevos as (
             insert into privado.coverage_vistos (tipo, day, person_id, visto_at)
             select distinct 'feriado', c.day, c.person_id, privado.ahora() from public.coverage_turnos c
               join privado.feriados_personas(hoy, hoy + 120) f on f.person_id = c.person_id and f.day = c.day
             on conflict do nothing returning day, person_id)
           select x.day, x.person_id, (select f.nombre from privado.feriados_personas(x.day, x.day) f where f.person_id = x.person_id limit 1) nombre from nuevos x loop
    u := privado.usuario_de(r.person_id);
    perform privado.crear_aviso(u, 'coverage_feriado', 'covfer:' || r.day || ':' || sello, '#/coverage/' || r.day,
      case when privado.en_es(u) then 'Estás en coverage el ' || privado.fecha_txt(r.day, true) || ', tu feriado (' || r.nombre || '). Elige otro día de ' || privado.mes_txt(r.day, true) || ' para tomarlo.'
        else 'You''re on coverage on ' || privado.fecha_txt(r.day, false) || ', your holiday (' || r.nombre || '). Choose another day in ' || privado.mes_txt(r.day, false) || ' to take it.' end);
  end loop;
  -- Sin elegir: recordatorio desde el día 15 y, la última semana del mes, a su líder
  if hora >= '09:00' and extract(day from hoy) >= 15 then
    for r in select v.day, v.person_id, p.full_name, v.visto_at from privado.coverage_vistos v join public.people p on p.id = v.person_id
              where v.tipo = 'feriado' and date_trunc('month', v.day) = date_trunc('month', hoy) loop
      if (r.visto_at at time zone 'America/La_Paz')::date < hoy then
        u := privado.usuario_de(r.person_id);
        perform privado.crear_aviso(u, 'coverage_feriado', 'covfer15:' || r.day, '#/coverage/' || r.day,
          case when privado.en_es(u) then 'Recuerda elegir otro día de ' || privado.mes_txt(r.day, true) || ' para tu feriado del ' || privado.fecha_txt(r.day, true)
            else 'Remember to choose another day in ' || privado.mes_txt(r.day, false) || ' for your ' || privado.fecha_txt(r.day, false) || ' holiday' end);
      end if;
      if hoy > fin_mes - 7 then
        for l in select privado.lideres_de(r.person_id) loop
          perform privado.crear_aviso(l, 'coverage_feriado', 'covferlider:' || r.day || ':' || r.person_id, '#/coverage/' || r.day,
            case when privado.en_es(l) then r.full_name || ' todavía no eligió cuándo tomar su feriado del ' || privado.fecha_txt(r.day, true)
              else r.full_name || ' hasn''t chosen when to take their ' || privado.fecha_txt(r.day, false) || ' holiday' end);
        end loop;
      end if;
    end loop;
  end if;

  -- 4) Lead de la próxima semana. Con PTO: se le pide un reemplazo desde el lunes; si no elige, el viernes se avisa a quien gestiona.
  if hora >= '09:00' then
    sem := hoy + (8 - dow);
    for r in select d.*, privado.pto_semana(d.person_id, d.semana) pto from public.dailies_lead d where d.semana = sem loop
      u := privado.usuario_de(r.person_id); es := privado.en_es(u);
      if r.pto then
        perform privado.crear_aviso(u, 'daily', 'dailypto:' || sem || ':' || r.daily || ':' || r.person_id, '#/coverage',
          case when es then 'Lideras ' || privado.daily_txt(r.daily) || ' la próxima semana y tienes PTO. Elige un reemplazo.' else 'You lead ' || privado.daily_txt(r.daily) || ' next week and have PTO. Choose a replacement.' end);
        if dow = 5 then
          foreach l in array privado.gestores() loop
            perform privado.crear_aviso(l, 'coverage_gestion', 'dailypto:' || sem || ':' || r.daily || ':g', '#/coverage',
              case when privado.en_es(l) then 'Falta reemplazo para el lead de ' || privado.daily_txt(r.daily) || ' de la próxima semana' else 'Next week''s ' || privado.daily_txt(r.daily) || ' lead needs a replacement' end);
          end loop;
        end if;
      elsif dow >= 4 then
        perform privado.crear_aviso(u, 'daily', 'daily:' || sem || ':' || r.daily || ':' || r.person_id, '#/coverage',
          case when es then 'La próxima semana eres el lead de ' || privado.daily_txt(r.daily) else 'Next week you''re leading ' || privado.daily_txt(r.daily) end);
      end if;
    end loop;
  end if;

  -- 5) Último día hábil del mes: resumen para el cliente
  if hora >= '09:00' and hoy = (select max(d)::date from generate_series(fin_mes - 10, fin_mes, interval '1 day') d
       where extract(isodow from d) < 6 and not exists (select 1 from public.rule_holidays h where h.country = 'bolivia' and h.region is null and h.fraction = 1 and h.day = d::date)) then
    for u in select id from public.profiles where role = 'admin' and not disabled loop
      perform privado.crear_aviso(u, 'coverage_gestion', 'covmes:' || (fin_mes + 1), '#/coverage-cliente/' || to_char(fin_mes + 1, 'YYYY-MM'),
        case when privado.en_es(u) then 'Revisa y envía el resumen de ' || privado.mes_txt(fin_mes + 1, true) else 'Review and send the ' || privado.mes_txt(fin_mes + 1, false) || ' summary' end);
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Permisos de las funciones y tarea programada
-- ---------------------------------------------------------------------
revoke all on all functions in schema privado from public, anon, authenticated;
grant execute on function privado.antes_de_cada_consulta() to anon, authenticated, service_role;
grant execute on function privado.acceso_ok() to authenticated;
do $$ declare f text; begin
  foreach f in array array['coverage_gente()', 'coverage_fuera(date, date)', 'coverage_feriados(date, date)', 'mi_equipo(uuid)', 'coverage_usuarios()', 'proyectos_sugeridos()',
    'coverage_cargar(text, jsonb, jsonb)', 'coverage_deshacer(uuid)', 'coverage_intercambiar(date, uuid, date, uuid, boolean)', 'coverage_reemplazar(date, uuid, uuid, boolean)',
    'coverage_mover_feriado(date, date)', 'coverage_revertir_feriado(uuid)', 'dailies_con_pto()', 'dailies_cargar(jsonb)', 'dailies_reemplazar(date, text, uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
revoke all on function public.coverage_pto_reemplazar(date, date, jsonb), public.avisos_tomar() from public, anon, authenticated;
grant execute on function public.coverage_pto_reemplazar(date, date, jsonb), public.avisos_tomar() to service_role;

select cron.schedule('coverage-reloj', '*/5 * * * *', 'select privado.coverage_reloj()');
notify pgrst, 'reload schema';

-- Para apagar solo los avisos de coverage: select cron.unschedule('coverage-reloj');
