-- =====================================================================
--  TEAM COACH · Cambio 58: tabla de áreas (prioridades de trabajo de cada persona)
--
--  Tablas
--    · persona_areas: una fila por persona, con sus 4 áreas en orden. Cada área guarda el texto original de la tabla
--      del cliente ("MS Support - …") y sus claves (una celda con dos áreas lleva dos claves). Una fila sin persona
--      (alguien que no está en Equipo) solo sirve para que la copia para el cliente salga completa.
--    · areas_cambios: quién cambió qué y cuándo, con el antes y el después.
--  Permisos
--    · Editan y cargan solo el admin y public.asignadores (can_assign), siempre con areas_guardar y areas_quitar.
--    · Cada persona lee su fila y cada líder las de su grupo. Los demás solo ven el área primaria (areas_primarias),
--      que es lo que usa la capacidad.
--  Avisos: tipo "prioridades" (sin sonido) cuando cambian las áreas de alguien. La primera carga no avisa.
--
--  Va DESPUÉS de 40_coverage.sql y ANTES de publicar la app. Re-ejecutable.
--  Si se corre otra vez el 40, hay que correr este después (vuelve a crear la lista de tipos de aviso).
-- =====================================================================

create table if not exists public.persona_areas (
  id               uuid primary key default gen_random_uuid(),
  person_id        uuid unique references public.people (id) on delete cascade,
  nombre           text not null check (length(nombre) between 1 and 120),   -- como está en la tabla del cliente: "Nombre (Old*)"
  orden            int not null default 0,
  areas            jsonb not null,               -- 4 celdas: [{"txt":"MS Support - LP Build | Postings","k":["lp","post"]}, …]
  updated_at       timestamptz not null default clock_timestamp(),
  updated_by_name  text,
  cambio_at        timestamptz,                  -- última vez que cambiaron sus prioridades (null = desde la primera carga)
  visto_at         timestamptz                   -- cuándo abrió sus prioridades
);
create table if not exists public.areas_cambios (
  id         bigserial primary key,
  at         timestamptz not null default clock_timestamp(),
  by_user    uuid default auth.uid(),
  by_name    text,
  person_id  uuid references public.people (id) on delete set null,
  persona    text not null,
  archivo    text,                               -- si vino de una carga
  antes      jsonb,                              -- null = no estaba en la tabla
  despues    jsonb                               -- null = se quitó
);
create index if not exists areas_cambios_at_idx on public.areas_cambios (at desc);

do $$ declare tb text; begin
  foreach tb in array array['persona_areas', 'areas_cambios'] loop
    execute format('alter table public.%I enable row level security', tb);
    execute format('revoke all on public.%I from public, anon, authenticated', tb);
    execute format('grant all on public.%I to service_role', tb);
    execute format('grant select on public.%I to authenticated', tb);
    execute format('drop policy if exists acceso_vigente on public.%I', tb);
    execute format('create policy acceso_vigente on public.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', tb);
  end loop;
end $$;
drop policy if exists persona_areas_ver on public.persona_areas;
create policy persona_areas_ver on public.persona_areas for select to authenticated using ((select public.can_assign()) or public.can_see_person(person_id));
drop policy if exists areas_cambios_ver on public.areas_cambios;
create policy areas_cambios_ver on public.areas_cambios for select to authenticated using ((select public.can_assign()));

-- ---------------------------------------------------------------------
-- Piezas internas
-- ---------------------------------------------------------------------
-- Deja las 4 celdas limpias, o falla si algo no es válido. Las claves son las de src/areas_archivo.js.
create or replace function privado.areas_limpias(a jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare c jsonb; k text; v_out jsonb := '[]';
begin
  if jsonb_typeof(a) is distinct from 'array' or jsonb_array_length(a) <> 4 then raise exception 'La tabla de áreas no es válida.'; end if;
  for c in select value from jsonb_array_elements(a) with ordinality order by ordinality loop
    if jsonb_typeof(c -> 'txt') is distinct from 'string' or length(c ->> 'txt') > 120 or jsonb_typeof(c -> 'k') is distinct from 'array' or jsonb_array_length(c -> 'k') > 4 then
      raise exception 'La tabla de áreas no es válida.';
    end if;
    for k in select jsonb_array_elements_text(c -> 'k') loop
      if k <> all (array['ss', 'lp', 'post', 'sne', 'sonic', 'seo', 'design', 'ops', 'lead', 'rep', 'audit']) then raise exception 'La tabla de áreas no es válida.'; end if;
    end loop;
    v_out := v_out || jsonb_build_array(jsonb_build_object('txt', trim(c ->> 'txt'), 'k', c -> 'k'));
  end loop;
  if v_out -> 0 ->> 'txt' = '' then raise exception 'Falta el área primaria.'; end if;
  return v_out;
end;
$$;
-- Lo que importa a la persona: las áreas y su orden, no cómo están escritas. Un texto que no se reconoce cuenta como tal.
create or replace function privado.areas_claves(a jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_agg(case when jsonb_array_length(c -> 'k') > 0 then c -> 'k' else to_jsonb(lower(c ->> 'txt')) end order by n) from jsonb_array_elements(a) with ordinality x(c, n);
$$;

-- ---------------------------------------------------------------------
-- Leer
-- ---------------------------------------------------------------------
-- Área primaria de cada persona de la tabla (para la capacidad). Todos con sesión, como el proyecto de cada persona.
create or replace function public.areas_primarias() returns table (person_id uuid, claves jsonb)
language sql stable security definer set search_path = '' as $$
  select a.person_id, a.areas -> 0 -> 'k' from public.persona_areas a where a.person_id is not null and privado.acceso_ok() order by a.person_id;
$$;

-- ---------------------------------------------------------------------
-- Editar y cargar
-- ---------------------------------------------------------------------
-- p_filas: [{"id":"uuid"|null,"person_id":"uuid"|null,"nombre":"Nombre (Old*)","orden":1,"areas":[4 celdas]}, …].
-- Con "id" edita esa fila; sin "id", la de esa persona (o la que tiene ese nombre, si no está vinculada) o una nueva.
-- Sin "orden" conserva el que tenía. p_completa = true: recarga completa, lo que no está en p_filas sale de la tabla.
create or replace function public.areas_guardar(p_filas jsonb, p_archivo text default null, p_completa boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare f record; v public.persona_areas; v_nuevas jsonb; v_hay boolean; v_primera boolean; v_nom text; v_yo text := public.my_display_name();
  v_cambio bigint; v_fila uuid; u uuid; v_us uuid[] := '{}'; v_ids uuid[] := '{}'; v_archivo text := left(nullif(trim(p_archivo), ''), 200); n int := 0; n_fuera int := 0;
begin
  perform privado.coverage_permiso();
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) not between 1 and 500 then raise exception 'No hay personas para guardar.'; end if;
  v_primera := not exists (select 1 from public.areas_cambios);

  for f in select * from jsonb_to_recordset(p_filas) x(id uuid, person_id uuid, nombre text, orden int, areas jsonb) loop
    v_nuevas := privado.areas_limpias(f.areas);
    if f.id is not null then
      select * into v from public.persona_areas where id = f.id;
      if not found then raise exception 'Esa fila ya no está en la tabla. Recarga e intenta otra vez.'; end if;
      f.person_id := v.person_id;
    elsif f.person_id is not null then select * into v from public.persona_areas where person_id = f.person_id;
    else select * into v from public.persona_areas where person_id is null and lower(nombre) = lower(trim(f.nombre)) limit 1;
    end if;
    v_hay := found;
    v_nom := nullif(trim(f.nombre), '');
    if f.person_id is not null then
      select full_name into v_nom from public.people where id = f.person_id;
      if not found then raise exception 'Una de las personas ya no existe. Recarga e intenta otra vez.'; end if;
    end if;
    if v_nom is null then raise exception 'Falta el nombre.'; end if;
    v_nom := left(v_nom, 120);
    if v_hay then
      update public.persona_areas set nombre = left(coalesce(nullif(trim(f.nombre), ''), nombre), 120), orden = coalesce(f.orden, orden), areas = v_nuevas where id = v.id returning id into v_fila;
    else
      insert into public.persona_areas (person_id, nombre, orden, areas, updated_by_name)
      values (f.person_id, left(coalesce(nullif(trim(f.nombre), ''), v_nom), 120), coalesce(f.orden, (select coalesce(max(orden), 0) + 1 from public.persona_areas)), v_nuevas, v_yo) returning id into v_fila;
    end if;
    if v_fila = any (v_ids) then raise exception 'Hay una persona repetida en la tabla.'; end if;
    v_ids := v_ids || v_fila;
    if v_hay and v.areas = v_nuevas then continue; end if;

    n := n + 1;
    update public.persona_areas set updated_at = clock_timestamp(), updated_by_name = v_yo where id = v_fila;
    insert into public.areas_cambios (by_name, person_id, persona, archivo, antes, despues)
    values (v_yo, f.person_id, v_nom, v_archivo, case when v_hay then v.areas end, v_nuevas) returning id into v_cambio;
    -- Se avisa si cambian las prioridades, no si solo cambia cómo están escritas
    if f.person_id is not null and not v_primera and (not v_hay or privado.areas_claves(v.areas) <> privado.areas_claves(v_nuevas)) then
      update public.persona_areas set cambio_at = clock_timestamp() where id = v_fila;
      u := privado.usuario_de(f.person_id);
      if u is not null then
        v_us := v_us || u;
        begin
          perform privado.crear_aviso(u, 'prioridades', 'areas:' || v_cambio, '#/prioridades', case when privado.en_es(u) then 'Cambiaron tus prioridades de trabajo' else 'Your work priorities changed' end);
        exception when others then raise warning 'avisos: %', sqlerrm;   -- un aviso nunca impide guardar
        end;
      end if;
    end if;
  end loop;

  if p_completa then
    with fuera as (delete from public.persona_areas a where a.id <> all (v_ids) returning a.*)
    insert into public.areas_cambios (by_name, person_id, persona, archivo, antes)
    select v_yo, x.person_id, coalesce(p.full_name, x.nombre), v_archivo, x.areas from fuera x left join public.people p on p.id = x.person_id;
    get diagnostics n_fuera = row_count;
  end if;
  perform privado.senalar(array(select distinct x from unnest(privado.gestores() || v_us) x));   -- sin repetidos: quien gestiona puede cambiar lo suyo
  return jsonb_build_object('cambios', n, 'quitadas', n_fuera, 'avisadas', cardinality(v_us));
end;
$$;

create or replace function public.areas_quitar(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform privado.coverage_permiso();
  with fuera as (delete from public.persona_areas where id = p_id returning *)
  insert into public.areas_cambios (by_name, person_id, persona, antes)
  select public.my_display_name(), x.person_id, coalesce(p.full_name, x.nombre), x.areas from fuera x left join public.people p on p.id = x.person_id;
  perform privado.senalar(privado.gestores());
end;
$$;

-- La persona abrió sus prioridades: deja de verse resaltado
create or replace function public.areas_vistas() returns void
language sql security definer set search_path = '' as $$
  update public.persona_areas set visto_at = clock_timestamp() where person_id = public.my_person_id() and privado.acceso_ok();
$$;

-- ---------------------------------------------------------------------
-- Avisos: tipo nuevo
-- ---------------------------------------------------------------------
alter table privado.avisos drop constraint if exists avisos_tipo_check;
alter table privado.avisos add constraint avisos_tipo_check
  check (tipo in ('asignacion', 'uno_a_uno', 'tarea_hoy', 'incidencia', 'kudos', 'asig_confirmada', 'tarea_semana', 'resumen', 'feedback',
                  'coverage', 'coverage_cambio', 'coverage_feriado', 'coverage_gestion', 'daily', 'prioridades'));

revoke all on function privado.areas_limpias(jsonb), privado.areas_claves(jsonb) from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['areas_primarias()', 'areas_guardar(jsonb, text, boolean)', 'areas_quitar(uuid)', 'areas_vistas()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
notify pgrst, 'reload schema';
