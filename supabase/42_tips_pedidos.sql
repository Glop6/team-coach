-- =====================================================================
--  TEAM COACH · Cambio 59: Tips & Tricks y Request Log
--
--  Tips & Tricks
--    · tips: título, cómo, enlace (https), código y etiquetas. Estados: pendiente → aprobado | devuelto (con una nota).
--    · tip_lecturas: quién lo leyó y quién lo usó.
--    · Aprueba el líder del grupo de quien lo comparte, o el admin (public.can_write_about). Nadie aprueba lo suyo:
--      el de un líder lo aprueba el admin. Los del admin salen aprobados. Editar uno aprobado lo devuelve a revisión.
--  Request Log
--    · pedidos: pedidos del cliente. pedidos_grupos: los dos grupos; el admin escribe el nombre real en la app
--      (el repo es público: aquí solo hay "Grupo 1" y "Grupo 2").
--    · pedidos_registradores: quién registra, además del admin (se elige en la app).
--    · pedidos_importaciones: cada importación del Sheet, para deshacerla.
--    · Registran y corrigen todo el admin y los registradores. El lead de "LP Build + Postings" de la semana
--      (dailies_lead, contando reemplazos), solo durante su semana y solo lo que registró él.
--  Permisos
--    · Todos con sesión leen los tips aprobados y el resumen por persona y mes. El texto de un pedido lo ven quien
--      registra, quien lo tomó y su líder. Todo se escribe con funciones que revisan el permiso. Nada para anon.
--  Avisos: tipo "tip", de prioridad baja (va al resumen de la mañana).
--
--  Va DESPUÉS de 41_areas.sql y ANTES de publicar "coach" y la app. Re-ejecutable.
--  Vuelve a crear privado.crear_aviso, privado.resumen_de y la lista de tipos de aviso: si se corre otra vez el 37,
--  el 40 o el 41, hay que correr este después.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
create table if not exists public.tips (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid references auth.users (id) on delete set null,
  person_id      uuid references public.people (id) on delete set null,   -- null: lo compartió el admin
  autor          text not null,
  titulo         text not null check (length(titulo) between 1 and 120),
  como           text not null check (length(como) between 1 and 500),
  enlace         text check (enlace ~ '^https://[^[:space:]]+$' and length(enlace) <= 500),
  codigo         text check (length(codigo) <= 5000),
  etiquetas      text[] not null default '{}' check (cardinality(etiquetas) <= 5),
  estado         text not null default 'pendiente' check (estado in ('pendiente', 'aprobado', 'devuelto')),
  nota_revision  text check (length(nota_revision) <= 300),
  revisado_por   text,
  aprobado_at    timestamptz,                    -- la primera vez que se aprobó
  created_at     timestamptz not null default clock_timestamp(),
  updated_at     timestamptz not null default clock_timestamp()
);
create index if not exists tips_estado_idx on public.tips (estado, aprobado_at desc);
create index if not exists tips_persona_idx on public.tips (person_id, aprobado_at);
create table if not exists public.tip_lecturas (
  tip_id     uuid not null references public.tips (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  person_id  uuid references public.people (id) on delete cascade,
  usado      boolean not null default false,     -- "Lo usé" cuenta también como leído
  at         timestamptz not null default clock_timestamp(),
  primary key (tip_id, user_id)
);

create table if not exists public.pedidos_grupos (
  id      smallint primary key check (id in (1, 2)),
  nombre  text not null check (length(trim(nombre)) between 1 and 60)
);
insert into public.pedidos_grupos (id, nombre) values (1, 'Grupo 1'), (2, 'Grupo 2') on conflict (id) do nothing;
create table if not exists public.pedidos_registradores (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create table if not exists public.pedidos_importaciones (
  id              uuid primary key default gen_random_uuid(),
  at              timestamptz not null default clock_timestamp(),
  by_name         text,
  archivo         text not null,
  filas           int not null,
  undone_at       timestamptz,
  undone_by_name  text
);
create table if not exists public.pedidos (
  id              uuid primary key default gen_random_uuid(),
  fecha           date not null,
  grupo           smallint not null references public.pedidos_grupos (id),
  pedido          text not null check (length(pedido) between 1 and 300),
  person_id       uuid not null references public.people (id) on delete cascade,   -- quién lo tomó
  registrado_por  text,                          -- automático; en una importación, el que dice el Sheet
  created_by      uuid references auth.users (id) on delete set null,
  importacion_id  uuid references public.pedidos_importaciones (id) on delete cascade,
  created_at      timestamptz not null default clock_timestamp()
);
create index if not exists pedidos_persona_idx on public.pedidos (person_id, fecha);
create index if not exists pedidos_fecha_idx on public.pedidos (fecha desc);

-- ---------------------------------------------------------------------
-- Quién puede
-- ---------------------------------------------------------------------
create or replace function public.puede_aprobar_tip(p_person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select privado.acceso_ok() and (public.is_admin() or (p_person is not null and coalesce(public.can_write_about(p_person), false)));
$$;

-- 'todo' (admin y registradores), 'semana' (lead de LP de esta semana) o null
create or replace function public.pedidos_puede() returns text
language sql stable security definer set search_path = '' as $$
  select case when not privado.acceso_ok() then null
    when public.is_admin() or exists (select 1 from public.pedidos_registradores r where r.user_id = auth.uid()) then 'todo'
    when exists (select 1 from public.dailies_lead d where d.daily = 'lp' and d.person_id = public.my_person_id()
                  and d.semana = date_trunc('week', privado.local())::date) then 'semana' end;
$$;

do $$ declare tb text; begin
  foreach tb in array array['tips', 'tip_lecturas', 'pedidos_grupos', 'pedidos_registradores', 'pedidos_importaciones', 'pedidos'] loop
    execute format('alter table public.%I enable row level security', tb);
    execute format('revoke all on public.%I from public, anon, authenticated', tb);
    execute format('grant all on public.%I to service_role', tb);
    execute format('grant select on public.%I to authenticated', tb);
    execute format('drop policy if exists acceso_vigente on public.%I', tb);
    execute format('create policy acceso_vigente on public.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', tb);
    execute format('drop policy if exists %I on public.%I', tb || '_ver', tb);
  end loop;
end $$;
create policy tips_ver on public.tips for select to authenticated
  using (estado = 'aprobado' or user_id = (select auth.uid()) or public.puede_aprobar_tip(person_id));
create policy tip_lecturas_ver on public.tip_lecturas for select to authenticated
  using (user_id = (select auth.uid()) or public.puede_aprobar_tip(person_id));
create policy pedidos_grupos_ver on public.pedidos_grupos for select to authenticated using (true);
create policy pedidos_registradores_ver on public.pedidos_registradores for select to authenticated using ((select public.is_admin()));
create policy pedidos_importaciones_ver on public.pedidos_importaciones for select to authenticated using ((select public.pedidos_puede()) = 'todo');
create policy pedidos_ver on public.pedidos for select to authenticated
  using ((select public.pedidos_puede()) is not null or created_by = (select auth.uid()) or public.can_see_person(person_id));
-- El admin pone los nombres de los grupos y elige quién registra
grant update (nombre) on public.pedidos_grupos to authenticated;
drop policy if exists pedidos_grupos_editar on public.pedidos_grupos;
create policy pedidos_grupos_editar on public.pedidos_grupos for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
grant insert, delete on public.pedidos_registradores to authenticated;
drop policy if exists pedidos_registradores_agregar on public.pedidos_registradores;
create policy pedidos_registradores_agregar on public.pedidos_registradores for insert to authenticated with check ((select public.is_admin()));
drop policy if exists pedidos_registradores_quitar on public.pedidos_registradores;
create policy pedidos_registradores_quitar on public.pedidos_registradores for delete to authenticated using ((select public.is_admin()));

-- ---------------------------------------------------------------------
-- Avisos: tipo "tip", siempre en el resumen de la mañana
-- ---------------------------------------------------------------------
alter table privado.avisos drop constraint if exists avisos_tipo_check;
alter table privado.avisos add constraint avisos_tipo_check
  check (tipo in ('asignacion', 'uno_a_uno', 'tarea_hoy', 'incidencia', 'kudos', 'asig_confirmada', 'tarea_semana', 'resumen', 'feedback',
                  'coverage', 'coverage_cambio', 'coverage_feriado', 'coverage_gestion', 'daily', 'prioridades', 'tip'));

-- Igual que en el SQL 37, con "tip" entre los que esperan al resumen
create or replace function privado.crear_aviso(u uuid, p_tipo text, p_clave text, p_url text, p_titulo text default null,
                                               p_vence timestamptz default null, p_asig uuid default null, p_version timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if u is null or not privado.recibe_avisos(u) or not privado.quiere(u, p_tipo) then return; end if;
  insert into privado.avisos (user_id, tipo, clave, titulo, url, estado, vence_at, asignacion_id, asig_version, created_at)
  values (u, p_tipo, p_clave, coalesce(p_titulo, privado.titulo(u, p_tipo)), p_url,
          case when p_tipo in ('kudos', 'asig_confirmada', 'tarea_semana', 'tip') then 'resumen' else 'pendiente' end,
          p_vence, p_asig, p_version, privado.ahora())
  on conflict (user_id, clave) do nothing;
end;
$$;

-- Igual que en el SQL 40, con "tips nuevos"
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
      when 'tip' then case when es then case when n = 1 then 'tip nuevo' else 'tips nuevos' end else case when n = 1 then 'new tip' else 'new tips' end end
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

-- ---------------------------------------------------------------------
-- Tips
-- ---------------------------------------------------------------------
create or replace function privado.tip_publicado(t public.tips) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select id from public.profiles where not disabled and id is distinct from t.user_id loop
    perform privado.crear_aviso(u, 'tip', 'tip:' || t.id, '#/tips');
  end loop;
  perform privado.senalar(array(select id from public.profiles where not disabled));
exception when others then raise warning 'avisos: %', sqlerrm;   -- un aviso nunca impide guardar
end;
$$;

-- Compartir (p_id null) o editar lo propio
create or replace function public.tip_guardar(p_id uuid, p_titulo text, p_como text, p_enlace text default null, p_codigo text default null, p_etiquetas text[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.tips; v_adm boolean := public.is_admin(); v_yo uuid := public.my_person_id(); v_et text[]; v_enl text := nullif(trim(p_enlace), '');
begin
  if not privado.acceso_ok() or (v_yo is null and not v_adm) then raise exception 'Tu usuario todavía no está vinculado a tu perfil.'; end if;
  if coalesce(trim(p_titulo), '') = '' or coalesce(trim(p_como), '') = '' then raise exception 'Escribe el título y cómo se hace.'; end if;
  if length(trim(p_titulo)) > 120 or length(trim(p_como)) > 500 or length(p_codigo) > 5000 then raise exception 'El tip es demasiado largo.'; end if;
  if v_enl is not null and (v_enl !~ '^https://[^[:space:]]+$' or length(v_enl) > 500) then raise exception 'El enlace tiene que empezar con https://'; end if;
  select coalesce(array_agg(x order by n), '{}') into v_et from (
    select x, min(n) n from (select left(lower(regexp_replace(trim(e), '^#+|\s+', '', 'g')), 30) x, n from unnest(coalesce(p_etiquetas, '{}')) with ordinality q(e, n)) z where x <> '' group by x) y;
  if cardinality(v_et) > 5 then raise exception 'Usa hasta 5 etiquetas.'; end if;
  if p_id is null then
    insert into public.tips (user_id, person_id, autor, titulo, como, enlace, codigo, etiquetas, estado, revisado_por, aprobado_at)
    values (auth.uid(), v_yo, public.my_display_name(), trim(p_titulo), trim(p_como), v_enl, nullif(rtrim(p_codigo), ''), v_et,
            case when v_adm then 'aprobado' else 'pendiente' end, case when v_adm then public.my_display_name() end, case when v_adm then clock_timestamp() end)
    returning * into v;
  else
    update public.tips set titulo = trim(p_titulo), como = trim(p_como), enlace = v_enl, codigo = nullif(rtrim(p_codigo), ''), etiquetas = v_et,
      estado = case when v_adm then 'aprobado' else 'pendiente' end, nota_revision = null, updated_at = clock_timestamp(),
      aprobado_at = case when v_adm then coalesce(aprobado_at, clock_timestamp()) else aprobado_at end
     where id = p_id and user_id = auth.uid() returning * into v;
    if not found then raise exception 'Solo puedes editar los tips que compartiste tú.'; end if;
  end if;
  if v.estado = 'aprobado' then perform privado.tip_publicado(v);
  else
    delete from privado.avisos where clave = 'tip:' || v.id and tipo = 'tip' and estado = 'resumen';   -- vuelve a revisión: ya no se anuncia
    perform privado.senalar(array(select privado.lideres_de(v.person_id) union select id from public.profiles where role = 'admin' and not disabled));   -- sin repetidos
  end if;
  return v.id;
end;
$$;

create or replace function public.tip_revisar(p_id uuid, p_aprobar boolean, p_nota text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.tips;
begin
  select * into v from public.tips where id = p_id for update;
  if not found or not public.puede_aprobar_tip(v.person_id) then raise exception 'Solo el líder del grupo o el admin pueden revisar este tip.'; end if;
  if v.estado <> 'pendiente' then raise exception 'Este tip ya se revisó.'; end if;
  if not coalesce(p_aprobar, false) and coalesce(trim(p_nota), '') = '' then raise exception 'Escribe qué le falta al tip.'; end if;
  update public.tips set estado = case when p_aprobar then 'aprobado' else 'devuelto' end, nota_revision = case when p_aprobar then null else left(trim(p_nota), 300) end,
    revisado_por = public.my_display_name(), aprobado_at = case when p_aprobar then coalesce(aprobado_at, clock_timestamp()) else aprobado_at end, updated_at = clock_timestamp()
   where id = p_id returning * into v;
  if p_aprobar then perform privado.tip_publicado(v); else perform privado.senalar(array[v.user_id]); end if;
end;
$$;

create or replace function public.tip_borrar(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  delete from public.tips where id = p_id and (user_id = auth.uid() or public.is_admin());
  if not found then raise exception 'Solo puedes borrar los tips que compartiste tú.'; end if;
  delete from privado.avisos where clave = 'tip:' || p_id and tipo = 'tip' and estado = 'resumen';
end;
$$;

-- p_marca: 'leido', 'usado' o null (quitar la marca)
create or replace function public.tip_marcar(p_id uuid, p_marca text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  if p_marca is null then delete from public.tip_lecturas where tip_id = p_id and user_id = auth.uid(); return; end if;
  if p_marca not in ('leido', 'usado') or not exists (select 1 from public.tips where id = p_id and estado = 'aprobado') then raise exception 'Este tip ya no está disponible.'; end if;
  insert into public.tip_lecturas (tip_id, user_id, person_id, usado) values (p_id, auth.uid(), public.my_person_id(), p_marca = 'usado')
  on conflict (tip_id, user_id) do update set usado = excluded.usado;
end;
$$;

-- Quién no lo leyó 2 días después de aprobado: cada líder, los de su grupo; el admin, todos. Solo personas activas que
-- ya tenían acceso cuando se aprobó. Últimos 90 días.
create or replace function public.tips_sin_leer() returns table (tip_id uuid, person_id uuid)
language sql stable security definer set search_path = '' as $$
  select t.id, p.id
  from public.tips t cross join public.people p join public.profiles pr on pr.person_id = p.id and not pr.disabled
  where privado.acceso_ok() and not public.is_member() and p.status = 'activo' and public.puede_aprobar_tip(p.id)
    and t.estado = 'aprobado' and t.aprobado_at between privado.ahora() - interval '90 days' and privado.ahora() - interval '2 days'
    and pr.created_at <= t.aprobado_at and p.id is distinct from t.person_id
    and not exists (select 1 from public.tip_lecturas l where l.tip_id = t.id and l.user_id = pr.id)
  order by t.aprobado_at desc, p.full_name;
$$;

-- ---------------------------------------------------------------------
-- Request Log: leer
-- ---------------------------------------------------------------------
-- Resumen para todos: cuántos por persona, mes y grupo (sin el texto)
create or replace function public.pedidos_resumen() returns table (person_id uuid, mes text, grupo smallint, n int)
language sql stable security definer set search_path = '' as $$
  select p.person_id, to_char(p.fecha, 'YYYY-MM'), p.grupo, count(*)::int from public.pedidos p where privado.acceso_ok() group by 1, 2, 3 order by 2, 1, 3;
$$;
-- Quién aparece en el resumen: las personas activas de LP y Site Services (persona_proyecto) y cualquiera con pedidos
create or replace function public.pedidos_personas() returns table (person_id uuid, nombre text, cuenta boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.status = 'activo' and coalesce(x.proyecto in ('lp', 'ss'), false)
  from public.people p left join public.persona_proyecto x on x.person_id = p.id
  where privado.acceso_ok() and ((p.status = 'activo' and x.proyecto in ('lp', 'ss')) or exists (select 1 from public.pedidos q where q.person_id = p.id))
  order by p.full_name;
$$;
-- Para el formulario y la importación (también quienes ya no están). Solo quien registra.
create or replace function public.pedidos_gente() returns table (id uuid, full_name text, nickname text, activa boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.nickname, p.status in ('activo', 'pausado') from public.people p where public.pedidos_puede() is not null order by p.full_name;
$$;

-- ---------------------------------------------------------------------
-- Request Log: escribir
-- ---------------------------------------------------------------------
create or replace function privado.pedido_valido(p_fecha date, p_grupo int, p_pedido text, p_person uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_fecha is null or p_fecha < '2020-01-01' then raise exception 'La fecha no es válida.'; end if;
  if p_fecha > privado.local()::date then raise exception 'La fecha no puede ser futura.'; end if;
  if p_grupo is null or p_grupo not in (1, 2) then raise exception 'Elige el grupo.'; end if;
  if coalesce(trim(p_pedido), '') = '' or length(trim(p_pedido)) > 300 then raise exception 'Escribe el pedido (máximo 300 caracteres).'; end if;
  if p_person is null or not exists (select 1 from public.people where id = p_person) then raise exception 'Elige quién lo tomó.'; end if;
end;
$$;

create or replace function public.pedido_guardar(p_id uuid, p_fecha date, p_grupo int, p_pedido text, p_person uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_puede text := public.pedidos_puede(); v_id uuid;
begin
  if v_puede is null then raise exception 'No puedes registrar pedidos.'; end if;
  perform privado.pedido_valido(p_fecha, p_grupo, p_pedido, p_person);
  if p_id is null then
    insert into public.pedidos (fecha, grupo, pedido, person_id, registrado_por, created_by)
    values (p_fecha, p_grupo, trim(p_pedido), p_person, public.my_display_name(), auth.uid()) returning id into v_id;
  else
    update public.pedidos set fecha = p_fecha, grupo = p_grupo, pedido = trim(p_pedido), person_id = p_person
     where id = p_id and (v_puede = 'todo' or (created_by = auth.uid() and importacion_id is null)) returning id into v_id;
    if v_id is null then raise exception 'Solo puedes corregir los pedidos que registraste tú.'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.pedido_borrar(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_puede text := public.pedidos_puede();
begin
  if v_puede is null then raise exception 'No puedes registrar pedidos.'; end if;
  delete from public.pedidos where id = p_id and (v_puede = 'todo' or (created_by = auth.uid() and importacion_id is null));
  if not found then raise exception 'Solo puedes corregir los pedidos que registraste tú.'; end if;
end;
$$;

-- p_filas: [{"fecha":"2026-12-28","grupo":1,"pedido":"…","person_id":"uuid","registrado_por":"…"}, …]. Todo o nada.
create or replace function public.pedidos_importar(p_archivo text, p_filas jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; f record; n int := 0;
begin
  if public.pedidos_puede() is distinct from 'todo' then raise exception 'Solo el admin y quienes registran pedidos pueden importar.'; end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) not between 1 and 5000 then raise exception 'No hay pedidos para importar.'; end if;
  insert into public.pedidos_importaciones (by_name, archivo, filas)
  values (public.my_display_name(), left(coalesce(nullif(trim(p_archivo), ''), 'Request Log'), 200), jsonb_array_length(p_filas)) returning id into v_id;
  for f in select * from jsonb_to_recordset(p_filas) x(fecha date, grupo int, pedido text, person_id uuid, registrado_por text) loop
    perform privado.pedido_valido(f.fecha, f.grupo, f.pedido, f.person_id);
    insert into public.pedidos (fecha, grupo, pedido, person_id, registrado_por, created_by, importacion_id)
    values (f.fecha, f.grupo, trim(f.pedido), f.person_id, left(nullif(trim(f.registrado_por), ''), 120), auth.uid(), v_id);
    n := n + 1;
  end loop;
  return jsonb_build_object('id', v_id, 'filas', n);
end;
$$;

create or replace function public.pedidos_deshacer(p_id uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if public.pedidos_puede() is distinct from 'todo' then raise exception 'Solo el admin y quienes registran pedidos pueden importar.'; end if;
  update public.pedidos_importaciones set undone_at = clock_timestamp(), undone_by_name = public.my_display_name() where id = p_id and undone_at is null;
  if not found then raise exception 'Esta carga ya se deshizo.'; end if;
  delete from public.pedidos where importacion_id = p_id;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------
-- Permisos de las funciones
-- ---------------------------------------------------------------------
revoke all on function privado.crear_aviso(uuid, text, text, text, text, timestamptz, uuid, timestamptz), privado.resumen_de(uuid),
  privado.tip_publicado(public.tips), privado.pedido_valido(date, int, text, uuid) from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['puede_aprobar_tip(uuid)', 'pedidos_puede()', 'tip_guardar(uuid, text, text, text, text, text[])', 'tip_revisar(uuid, boolean, text)', 'tip_borrar(uuid)',
    'tip_marcar(uuid, text)', 'tips_sin_leer()', 'pedidos_resumen()', 'pedidos_personas()', 'pedidos_gente()', 'pedido_guardar(uuid, date, int, text, uuid)', 'pedido_borrar(uuid)',
    'pedidos_importar(text, jsonb)', 'pedidos_deshacer(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
notify pgrst, 'reload schema';
