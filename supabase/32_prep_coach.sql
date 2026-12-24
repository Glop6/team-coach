-- =====================================================================
--  TEAM COACH · Cambio 48: preparación de 1:1 como team coach
--  · preparaciones: checklist de la conversación y "de acuerdo" con la foto del mes, de cada
--    preparación (ai_generations), y la reunión a la que quedó vinculada.
--  · temas_recurrentes: historial de marcas "resuelto" / "se repite" por persona (una fila por marca).
--  · perfil_liderazgo: cómo prefiere la persona que la lideren (lo usará prep más adelante).
--  Todo es SOLO DEL LÍDER: admin y líderes del grupo de la persona (public.can_write_about).
--  La persona no lo ve, tampoco si es líder (lo que se escribe sobre ella).
--  Nada para anon.
--
--  Va DESPUÉS de 31_asignaciones.sql. Re-ejecutable.
-- =====================================================================

-- 1) Preparaciones (una por preparación generada y líder)
create table if not exists public.preparaciones (
  id            uuid primary key default gen_random_uuid(),
  person_id     uuid not null references public.people (id) on delete cascade,
  generation_id uuid references public.ai_generations (id) on delete set null,
  meeting_id    uuid references public.meetings (id) on delete set null,
  checklist     jsonb not null default '{}'::jsonb,   -- {clave: {ok: bool, nota: text}}
  acuerdo_foto  jsonb not null default '{}'::jsonb,   -- {clave: true (de acuerdo) | false (no)}
  created_by    uuid not null default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists preparaciones_gen_autor on public.preparaciones (generation_id, created_by);
create index if not exists preparaciones_person_idx on public.preparaciones (person_id, created_at desc);

create or replace function public.preparaciones_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then new.created_by := auth.uid(); new.created_at := now();
    else new.created_by := old.created_by; new.created_at := old.created_at; new.person_id := old.person_id; end if;
  end if;
  new.updated_at := now();
  if jsonb_typeof(new.checklist) <> 'object' or jsonb_typeof(new.acuerdo_foto) <> 'object'
     or length(new.checklist::text) > 8000 then
    raise exception 'La preparación no tiene un formato válido.';
  end if;
  return new;
end;
$$;
drop trigger if exists preparaciones_stamp on public.preparaciones;
create trigger preparaciones_stamp before insert or update on public.preparaciones
  for each row execute function public.preparaciones_stamp();

alter table public.preparaciones enable row level security;
revoke all on public.preparaciones from anon, public, authenticated;
grant select, insert, update, delete on public.preparaciones to authenticated;
drop policy if exists preparaciones_select on public.preparaciones;
create policy preparaciones_select on public.preparaciones for select to authenticated
  using (public.is_admin() or (created_by = auth.uid() and public.can_write_about(person_id)));
drop policy if exists preparaciones_insert on public.preparaciones;
create policy preparaciones_insert on public.preparaciones for insert to authenticated
  with check (public.can_write_about(person_id));
drop policy if exists preparaciones_update on public.preparaciones;
create policy preparaciones_update on public.preparaciones for update to authenticated
  using (public.is_admin() or (created_by = auth.uid() and public.can_write_about(person_id)))
  with check (public.is_admin() or (created_by = auth.uid() and public.can_write_about(person_id)));
drop policy if exists preparaciones_delete on public.preparaciones;
create policy preparaciones_delete on public.preparaciones for delete to authenticated
  using (public.is_admin());

-- 2) Temas recurrentes: historial (solo se agregan filas; corregir o borrar, el admin)
create table if not exists public.temas_recurrentes (
  id              uuid primary key default gen_random_uuid(),
  person_id       uuid not null references public.people (id) on delete cascade,
  tema            text not null check (length(trim(tema)) between 1 and 200),
  categoria       text,
  estado          text not null check (estado in ('resuelto', 'se repite')),
  nota            text check (nota is null or length(nota) <= 500),
  preparacion_id  uuid references public.preparaciones (id) on delete set null,
  created_by      uuid not null default auth.uid(),
  created_by_name text,
  created_at      timestamptz not null default now()
);
create index if not exists temas_recurrentes_person_idx on public.temas_recurrentes (person_id, created_at desc);

create or replace function public.temas_recurrentes_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
    new.created_by_name := public.my_display_name();
    new.created_at := now();
  end if;
  new.tema := trim(new.tema);
  new.nota := nullif(trim(coalesce(new.nota, '')), '');
  return new;
end;
$$;
drop trigger if exists temas_recurrentes_stamp on public.temas_recurrentes;
create trigger temas_recurrentes_stamp before insert on public.temas_recurrentes
  for each row execute function public.temas_recurrentes_stamp();

alter table public.temas_recurrentes enable row level security;
revoke all on public.temas_recurrentes from anon, public, authenticated;
grant select, insert, delete on public.temas_recurrentes to authenticated;
drop policy if exists temas_select on public.temas_recurrentes;
create policy temas_select on public.temas_recurrentes for select to authenticated
  using (public.can_write_about(person_id));
drop policy if exists temas_insert on public.temas_recurrentes;
create policy temas_insert on public.temas_recurrentes for insert to authenticated
  with check (public.can_write_about(person_id));
drop policy if exists temas_delete on public.temas_recurrentes;
create policy temas_delete on public.temas_recurrentes for delete to authenticated
  using (public.is_admin());

-- 3) Estilo de liderazgo preferido (preparado; prep lo usará más adelante)
create table if not exists public.perfil_liderazgo (
  person_id       uuid primary key references public.people (id) on delete cascade,
  estilos         text[] not null default '{}',
  nota            text check (nota is null or length(nota) <= 500),
  updated_by      uuid default auth.uid(),
  updated_by_name text,
  updated_at      timestamptz not null default now()
);
create or replace function public.perfil_liderazgo_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then new.updated_by := auth.uid(); new.updated_by_name := public.my_display_name(); end if;
  new.updated_at := now();
  new.nota := nullif(trim(coalesce(new.nota, '')), '');
  if coalesce(array_length(new.estilos, 1), 0) > 10 then raise exception 'Demasiados estilos.'; end if;
  return new;
end;
$$;
drop trigger if exists perfil_liderazgo_stamp on public.perfil_liderazgo;
create trigger perfil_liderazgo_stamp before insert or update on public.perfil_liderazgo
  for each row execute function public.perfil_liderazgo_stamp();

alter table public.perfil_liderazgo enable row level security;
revoke all on public.perfil_liderazgo from anon, public, authenticated;
grant select, insert, update on public.perfil_liderazgo to authenticated;
drop policy if exists perfil_lid_select on public.perfil_liderazgo;
create policy perfil_lid_select on public.perfil_liderazgo for select to authenticated
  using (public.can_write_about(person_id));
drop policy if exists perfil_lid_insert on public.perfil_liderazgo;
create policy perfil_lid_insert on public.perfil_liderazgo for insert to authenticated
  with check (public.can_write_about(person_id));
drop policy if exists perfil_lid_update on public.perfil_liderazgo;
create policy perfil_lid_update on public.perfil_liderazgo for update to authenticated
  using (public.can_write_about(person_id)) with check (public.can_write_about(person_id));
