-- =====================================================================
--  TEAM COACH · Cambio 47: asignaciones temporales
--  Gus (admin) o alguien de public.asignadores mueve a una persona unas horas a otro proyecto.
--  La persona confirma ("Entendido" + hora de inicio) y su líder lo ve en Team y en la campanita.
--  Es solo visibilidad: no toca Rendimiento (perf) ni las horas de Bamboo.
--
--  Permisos (RLS, nada para anon):
--    · admin y asignadores: ven, crean, editan y cancelan todo
--    · la persona: ve solo lo suyo y solo puede confirmar / elegir su horario
--    · su líder: solo ve las de la gente de su grupo
--
--  Va DESPUÉS de 30_reuniones_criterio.sql. Re-ejecutable.
--  Quién asigna (además del admin) se agrega a mano, por correo:
--    insert into public.asignadores (user_id)
--    select id from auth.users where lower(email) = lower('correo@ejemplo.com') on conflict do nothing;
-- =====================================================================

-- 1) Quién puede asignar (además del admin)
create table if not exists public.asignadores (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.asignadores enable row level security;
revoke all on public.asignadores from anon, public;
grant select, insert, delete on public.asignadores to authenticated;
drop policy if exists asignadores_select on public.asignadores;
create policy asignadores_select on public.asignadores for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists asignadores_admin on public.asignadores;
create policy asignadores_admin on public.asignadores for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create or replace function public.can_assign() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and not p.disabled
      and (p.role = 'admin' or exists (select 1 from public.asignadores a where a.user_id = p.id)));
$$;
revoke all on function public.can_assign() from public, anon;
grant execute on function public.can_assign() to authenticated;

-- 2) Proyectos (la lista crece con lo que se escribe en "Otro") y si piden detalle
create table if not exists public.asignacion_proyectos (
  nombre       text primary key check (length(trim(nombre)) between 1 and 60),
  pide_detalle boolean not null default false,
  pide_caso    boolean not null default false,   -- el detalle debe traer un número de caso
  orden        int not null default 100,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
insert into public.asignacion_proyectos (nombre, pide_detalle, pide_caso, orden) values
  ('Site Services', true, true, 1), ('Blogs', false, false, 2), ('Postings', false, false, 3),
  ('Coverage', false, false, 4), ('QA Shadow', false, false, 5), ('Studio', false, false, 6)
on conflict (nombre) do nothing;
alter table public.asignacion_proyectos enable row level security;
revoke all on public.asignacion_proyectos from anon, public;
grant select, insert, update on public.asignacion_proyectos to authenticated;
drop policy if exists asig_proy_select on public.asignacion_proyectos;
create policy asig_proy_select on public.asignacion_proyectos for select to authenticated using (public.can_assign());
drop policy if exists asig_proy_insert on public.asignacion_proyectos;
create policy asig_proy_insert on public.asignacion_proyectos for insert to authenticated with check (public.can_assign());
drop policy if exists asig_proy_update on public.asignacion_proyectos;
create policy asig_proy_update on public.asignacion_proyectos for update to authenticated
  using (public.can_assign()) with check (public.can_assign());

-- 3) Asignaciones
--    minutos: tiempo por día (30, 60, 90, 120, 180 o 240); null si es "todo el día".
--    bloques: horario que elige la persona, el mismo para cada día del rango: [{"de":"15:00","a":"17:00"}, …]
create table if not exists public.asignaciones (
  id              uuid primary key default gen_random_uuid(),
  person_id       uuid not null references public.people (id) on delete cascade,
  desde           date not null default current_date,
  hasta           date not null default current_date,
  proyecto        text not null,
  detalle         text,
  minutos         int,
  todo_el_dia     boolean not null default false,
  nota            text,
  estado          text not null default 'pendiente' check (estado in ('pendiente', 'confirmada', 'cancelada')),
  bloques         jsonb not null default '[]'::jsonb,
  confirmada_at   timestamptz,
  created_by      uuid default auth.uid(),
  created_by_name text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz,
  constraint asig_rango check (hasta >= desde and hasta - desde <= 31),
  constraint asig_tiempo check ((todo_el_dia and minutos is null) or (not todo_el_dia and minutos in (30, 60, 90, 120, 180, 240)))
);
create index if not exists asignaciones_person_idx on public.asignaciones (person_id, hasta);

-- Valida el horario: lista de {de, a} en HH:MM, en medias horas, de < a, sin superponerse
create or replace function public.asig_bloques_ok(b jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare x jsonb; prev_a text := null; d text; a text;
begin
  if b is null or jsonb_typeof(b) <> 'array' or jsonb_array_length(b) > 12 then return false; end if;
  for x in select value from jsonb_array_elements(b) order by value ->> 'de' loop
    d := x ->> 'de'; a := x ->> 'a';
    if d is null or a is null or d !~ '^([01][0-9]|2[0-3]):(00|30)$' or a !~ '^(([01][0-9]|2[0-3]):(00|30)|24:00)$' then return false; end if;
    if a <= d then return false; end if;
    if prev_a is not null and d < prev_a then return false; end if;
    prev_a := a;
  end loop;
  return true;
end;
$$;

create or replace function public.asignaciones_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr public.asignacion_proyectos;
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.created_by_name := public.my_display_name();
      new.created_at := now();
      new.estado := 'pendiente'; new.bloques := '[]'::jsonb; new.confirmada_at := null;
    end if;
  elsif auth.uid() is not null and not public.can_assign() then
    -- La persona: solo confirma y elige su horario. Todo lo demás queda como estaba.
    if new.estado = 'cancelada' or old.estado = 'cancelada' then
      raise exception 'Esta asignación no se puede cambiar.';
    end if;
    new.person_id := old.person_id; new.desde := old.desde; new.hasta := old.hasta; new.proyecto := old.proyecto;
    new.detalle := old.detalle; new.minutos := old.minutos; new.todo_el_dia := old.todo_el_dia; new.nota := old.nota;
    new.created_by := old.created_by; new.created_by_name := old.created_by_name; new.created_at := old.created_at;
    new.estado := 'confirmada';
    new.confirmada_at := coalesce(old.confirmada_at, now());
    if jsonb_array_length(coalesce(new.bloques, '[]'::jsonb)) = 0 then
      raise exception 'Elige a qué hora vas a trabajar en esta asignación.';
    end if;
  else
    -- Quien asigna: si cambia qué, cuándo o cuánto, la persona vuelve a confirmar
    new.created_by := old.created_by; new.created_by_name := old.created_by_name; new.created_at := old.created_at;
    if new.estado <> 'cancelada' and (new.person_id, new.desde, new.hasta, new.proyecto, new.minutos, new.todo_el_dia)
         is distinct from (old.person_id, old.desde, old.hasta, old.proyecto, old.minutos, old.todo_el_dia) then
      new.estado := 'pendiente'; new.bloques := '[]'::jsonb; new.confirmada_at := null;
    end if;
    if new.estado = 'confirmada' and old.estado <> 'confirmada' and auth.uid() is not null then
      if old.person_id is distinct from public.my_person_id() then
        new.estado := old.estado;   -- confirmar le toca a la persona
      elsif jsonb_array_length(coalesce(new.bloques, '[]'::jsonb)) = 0 then
        raise exception 'Elige a qué hora vas a trabajar en esta asignación.';
      else
        new.confirmada_at := now();
      end if;
    end if;
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;

  new.proyecto := trim(new.proyecto);
  new.detalle := nullif(trim(coalesce(new.detalle, '')), '');
  new.nota := nullif(trim(coalesce(new.nota, '')), '');
  if not public.asig_bloques_ok(new.bloques) then
    raise exception 'El horario no es válido: usa medias horas y bloques que no se superpongan.';
  end if;
  select * into pr from public.asignacion_proyectos where nombre = new.proyecto;
  if not found then
    raise exception 'El proyecto "%" no está en la lista.', new.proyecto;
  end if;
  if pr.pide_detalle and new.detalle is null then
    raise exception 'Para % hay que escribir el caso o la tarea.', pr.nombre;
  end if;
  if pr.pide_caso and coalesce(new.detalle, '') !~ '[0-9]{3,}' then
    raise exception 'Para % el detalle debe incluir el número de caso.', pr.nombre;
  end if;
  return new;
end;
$$;
drop trigger if exists asignaciones_stamp on public.asignaciones;
create trigger asignaciones_stamp before insert or update on public.asignaciones
  for each row execute function public.asignaciones_stamp();

alter table public.asignaciones enable row level security;
revoke all on public.asignaciones from anon, public;
grant select, insert, update, delete on public.asignaciones to authenticated;
drop policy if exists asignaciones_select on public.asignaciones;
create policy asignaciones_select on public.asignaciones for select to authenticated
  using (public.can_assign()
         or person_id = public.my_person_id()
         or (not public.is_member() and exists (
               select 1 from public.people x where x.id = person_id and x.group_id in (select public.my_group_ids()))));
drop policy if exists asignaciones_insert on public.asignaciones;
create policy asignaciones_insert on public.asignaciones for insert to authenticated
  with check (public.can_assign());
drop policy if exists asignaciones_update on public.asignaciones;
create policy asignaciones_update on public.asignaciones for update to authenticated
  using (public.can_assign() or person_id = public.my_person_id())
  with check (public.can_assign() or person_id = public.my_person_id());
drop policy if exists asignaciones_delete on public.asignaciones;
create policy asignaciones_delete on public.asignaciones for delete to authenticated
  using (public.is_admin());

-- 4) Para quien asigna: personas activas de TODOS los grupos (solo lo necesario) y sus líderes.
--    Un líder que asigna (p. ej. de Code Runners) no ve a la gente de otros grupos en people.
create or replace function public.personas_para_asignar()
returns table (id uuid, full_name text, nickname text, group_id uuid, group_name text, group_color text,
               lead_names text, lead_person_ids uuid[])
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.nickname, p.group_id, g.name, g.color,
         (select string_agg(lp.full_name, ', ' order by gl.is_primary desc, lp.full_name)
            from public.group_leads gl join public.people lp on lp.id = gl.person_id
           where gl.group_id = p.group_id and gl.person_id <> p.id),
         coalesce((select array_agg(gl.person_id) from public.group_leads gl
                    where gl.group_id = p.group_id and gl.person_id <> p.id), '{}')
  from public.people p
  left join public.groups g on g.id = p.group_id
  where public.can_assign() and p.status in ('activo', 'pausado')
  order by g.sort nulls last, p.full_name;
$$;
revoke all on function public.personas_para_asignar() from public, anon;
grant execute on function public.personas_para_asignar() to authenticated;
