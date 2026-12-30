-- =====================================================================
--  TEAM COACH · Cambio 54: app instalable, avisos y bajas inmediatas
--
--  A) BAJAS (funciona apenas se corre este archivo)
--     · Si una persona pasa a "inactivo" o "salió" (a mano o por bamboo-sync), en la misma operación se
--       bloquea su login, se borran sus sesiones y sus suscripciones de avisos.
--     · Mientras siga inactiva no se puede reactivar su acceso. Volver a "activo" NO devuelve el acceso:
--       lo hace un admin en Accesos → "Reactivar acceso". Las cuentas admin no se bloquean solas.
--     · Un acceso desactivado no puede hacer NINGUNA consulta, aunque tenga un token todavía vigente.
--     · AL CORRERLO: se bloquean las cuentas (no admin) de quienes YA están inactivos. Para verlas antes:
--         select pr.email, p.full_name, p.status from public.profiles pr join public.people p on p.id = pr.person_id
--          where p.status in ('inactivo','salió') and pr.role <> 'admin' and not pr.disabled;
--  B) SESIONES: se cierran a los 30 días sin uso (tarea diaria).
--  C) AVISOS: cola con preferencias, horario (lun–vie 8:00–19:00 Bolivia), máx. 3 por hora y resumen 8:30.
--     Los envía la Edge Function "avisos". Hasta pulsar "Lanzar a todos" (Accesos) solo le llegan al admin
--     y a las cuentas de prueba.
--  D) uno_a_uno: fecha y hora del próximo 1:1.
--
--  Lo interno vive en el esquema "privado", que la API no expone.
--  Va DESPUÉS de 35_personas_bamboo.sql (y del 36, si ya se corrió) y ANTES de publicar "avisos" y "coach".
--  Re-ejecutable.
-- =====================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

create schema if not exists privado;
revoke all on schema privado from public;
grant usage on schema privado to anon, authenticated, service_role;
alter default privileges for role postgres in schema privado revoke execute on functions from public;

-- La hora actual. (tc.ahora solo se usa para probar en una copia local.)
create or replace function privado.ahora() returns timestamptz
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('tc.ahora', true), '')::timestamptz, now());
$$;
create or replace function privado.local() returns timestamp
language sql stable set search_path = '' as $$ select privado.ahora() at time zone 'America/La_Paz'; $$;

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
-- Configuración: quién recibe avisos y dónde están las funciones
create table if not exists public.app_config (key text primary key, value jsonb not null);
insert into public.app_config (key, value) values ('avisos', '{"todos": false, "piloto": []}') on conflict (key) do nothing;
alter table public.app_config enable row level security;
revoke all on public.app_config from anon, authenticated;
grant select, update on public.app_config to authenticated;
grant all on public.app_config to service_role;
drop policy if exists app_config_select on public.app_config;
create policy app_config_select on public.app_config for select to authenticated using (true);
drop policy if exists app_config_admin on public.app_config;
create policy app_config_admin on public.app_config for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create table if not exists privado.ajustes (key text primary key, value text not null);
insert into privado.ajustes values ('funciones_url', 'https://sumxpfedmslrjalhebcd.supabase.co/functions/v1') on conflict do nothing;
revoke all on privado.ajustes from public, anon, authenticated;

-- Una fila por usuario; cada cambio le dice a la app abierta "vuelve a cargar" (o "tu acceso se cerró").
-- Viaja por Realtime y no lleva ningún dato.
create table if not exists public.senales (
  user_id uuid primary key references auth.users (id) on delete cascade,
  at      timestamptz not null default now(),
  cerrar  boolean not null default false
);
alter table public.senales enable row level security;
revoke all on public.senales from anon, authenticated;
grant select on public.senales to authenticated;
drop policy if exists senales_mias on public.senales;
create policy senales_mias on public.senales for select to authenticated using (user_id = auth.uid());
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'senales') then
    alter publication supabase_realtime add table public.senales;
  end if;
end $$;

-- Dispositivos con avisos activados
create table if not exists public.push_subs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  session_id  uuid,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  dispositivo text,
  created_at  timestamptz not null default now(),
  ultimo_ok   timestamptz
);
create index if not exists push_subs_user_idx on public.push_subs (user_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;
grant select (id, user_id, endpoint, dispositivo, created_at, ultimo_ok), delete on public.push_subs to authenticated;
grant all on public.push_subs to service_role;
drop policy if exists push_subs_mias on public.push_subs;
create policy push_subs_mias on public.push_subs for select to authenticated using (user_id = auth.uid());
drop policy if exists push_subs_borrar on public.push_subs;
create policy push_subs_borrar on public.push_subs for delete to authenticated using (user_id = auth.uid());

-- Qué avisos quiere cada uno: {"kudos": false}. Lo que no aparece está activado.
create table if not exists public.aviso_prefs (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  prefs   jsonb not null default '{}'::jsonb check (jsonb_typeof(prefs) = 'object' and length(prefs::text) < 1000)
);
alter table public.aviso_prefs enable row level security;
revoke all on public.aviso_prefs from anon, authenticated;
grant select, insert, update on public.aviso_prefs to authenticated;
drop policy if exists aviso_prefs_mias on public.aviso_prefs;
create policy aviso_prefs_mias on public.aviso_prefs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Cola de avisos. "clave" evita repetir el mismo aviso a la misma persona.
create table if not exists privado.avisos (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  tipo          text not null check (tipo in ('asignacion', 'uno_a_uno', 'tarea_hoy', 'incidencia', 'kudos', 'asig_confirmada', 'tarea_semana', 'resumen')),
  clave         text not null,
  titulo        text not null,
  url           text not null default '#/',
  -- pendiente → enviando → enviado · resumen = espera al próximo resumen · en_resumen = ya fue en uno
  estado        text not null default 'pendiente' check (estado in ('pendiente', 'enviando', 'enviado', 'resumen', 'en_resumen', 'descartado')),
  motivo        text,
  asignacion_id uuid references public.asignaciones (id) on delete cascade,
  asig_version  timestamptz,
  token_hash    text,
  vence_at      timestamptz,
  intentos      int not null default 0,
  created_at    timestamptz not null default now(),
  tomado_at     timestamptz,
  enviado_at    timestamptz,
  unique (user_id, clave)
);
create index if not exists avisos_cola_idx on privado.avisos (estado) where estado in ('pendiente', 'enviando', 'resumen');
create index if not exists avisos_hora_idx on privado.avisos (user_id, enviado_at);
revoke all on privado.avisos from public, anon, authenticated;

create table if not exists privado.resumenes (dia date primary key, hecho_at timestamptz not null default now());
revoke all on privado.resumenes from public, anon, authenticated;

-- Próximo 1:1: uno por líder y persona. Al pasar, se mueve solo (si se repite) o se borra.
create table if not exists public.uno_a_uno (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  fecha      date not null,
  hora       text not null check (hora ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  repite     text check (repite in ('semanal', 'quincenal', 'mensual')),
  updated_at timestamptz not null default now(),
  unique (created_by, person_id)
);
alter table public.uno_a_uno enable row level security;
revoke all on public.uno_a_uno from anon, authenticated;
grant select, insert, update, delete on public.uno_a_uno to authenticated;
grant all on public.uno_a_uno to service_role;
drop policy if exists uno_a_uno_mios on public.uno_a_uno;
create policy uno_a_uno_mios on public.uno_a_uno for all to authenticated
  using (created_by = auth.uid())
  with check (created_by = auth.uid() and public.can_write_about(person_id));

-- ---------------------------------------------------------------------
-- A) Bajas
-- ---------------------------------------------------------------------
create or replace function privado.acceso_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and not disabled);
$$;

create or replace function privado.esta_inactiva(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people where id = p and status in ('inactivo', 'salió'));
$$;

-- La API llama a esta función antes de cada consulta o rpc: sin acceso, no pasa nada.
create or replace function privado.antes_de_cada_consulta() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is not null and exists (select 1 from public.profiles where id = auth.uid() and disabled) then
    raise sqlstate 'PT403' using message = 'ACCESO_CERRADO';
  end if;
end;
$$;

-- Perfil: con la persona inactiva, el acceso queda cerrado sí o sí
create or replace function privado.perfil_antes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role <> 'admin' and not new.disabled and privado.esta_inactiva(new.person_id) then
    if tg_op = 'UPDATE' and old.disabled and old.person_id is not distinct from new.person_id then
      raise exception 'Esta persona está inactiva. Primero márcala como activa en Equipo y después reactiva su acceso.';
    end if;
    new.disabled := true;
  end if;
  return new;
end;
$$;
drop trigger if exists perfil_antes on public.profiles;
create trigger perfil_antes before insert or update on public.profiles for each row execute function privado.perfil_antes();

-- Perfil desactivado: login bloqueado, sin sesiones, sin avisos. Reactivado: puede volver a entrar.
create or replace function privado.perfil_despues() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.disabled and (tg_op = 'INSERT' or not old.disabled) then
    update auth.users set banned_until = now() + interval '100 years' where id = new.id;
    delete from auth.refresh_tokens where user_id = new.id::text;
    delete from auth.sessions where user_id = new.id;
    delete from public.push_subs where user_id = new.id;
    update privado.avisos set estado = 'descartado', motivo = 'baja' where user_id = new.id and estado in ('pendiente', 'enviando', 'resumen');
    insert into public.senales (user_id, at, cerrar) values (new.id, clock_timestamp(), true)
      on conflict (user_id) do update set at = excluded.at, cerrar = true;
  elsif tg_op = 'UPDATE' and old.disabled and not new.disabled then
    update auth.users set banned_until = null where id = new.id;
    update public.senales set cerrar = false, at = clock_timestamp() where user_id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists perfil_despues on public.profiles;
create trigger perfil_despues after insert or update on public.profiles for each row execute function privado.perfil_despues();

-- Persona inactiva (o borrada): se cierra su cuenta. Vale para la app y para bamboo-sync.
create or replace function privado.persona_baja() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.status not in ('inactivo', 'salió') then return null; end if;
    delete from public.uno_a_uno where person_id = new.id;
  end if;
  update public.profiles set disabled = true
   where role <> 'admin' and not disabled
     and (person_id = old.id or (person_id is null and old.email is not null and lower(email) = lower(old.email)));
  return case when tg_op = 'DELETE' then old end;
end;
$$;
drop trigger if exists persona_baja on public.people;
create trigger persona_baja after update of status on public.people for each row execute function privado.persona_baja();
drop trigger if exists persona_borrada on public.people;
create trigger persona_borrada before delete on public.people for each row execute function privado.persona_baja();

-- Quienes ya estaban inactivos o desactivados antes de este cambio
update public.profiles set disabled = true
 where role <> 'admin' and not disabled and privado.esta_inactiva(person_id);
update auth.users u set banned_until = now() + interval '100 years'
  from public.profiles p where p.id = u.id and p.disabled and (u.banned_until is null or u.banned_until < now());
delete from auth.refresh_tokens t using public.profiles p where t.user_id = p.id::text and p.disabled;
delete from auth.sessions s using public.profiles p where s.user_id = p.id and p.disabled;

-- Segunda barrera: todas las tablas y las fotos exigen acceso vigente (también fuera de la API)
do $$ declare r record; begin
  for r in select schemaname s, tablename t from pg_tables
            where schemaname in ('public', 'perf') and tablename not in ('profiles', 'senales') and rowsecurity loop
    execute format('drop policy if exists acceso_vigente on %I.%I', r.s, r.t);
    execute format('create policy acceso_vigente on %I.%I as restrictive for all to authenticated using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()))', r.s, r.t);
  end loop;
end $$;
drop policy if exists fotos_acceso_vigente on storage.objects;
create policy fotos_acceso_vigente on storage.objects as restrictive for all to authenticated
  using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()));

-- ---------------------------------------------------------------------
-- C) Avisos: crear
-- ---------------------------------------------------------------------
create or replace function privado.recibe_avisos(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p, public.app_config c
    where p.id = u and not p.disabled and c.key = 'avisos'
      and (p.role = 'admin' or c.value -> 'todos' = 'true'::jsonb or c.value -> 'piloto' ? u::text));
$$;
create or replace function privado.quiere(u uuid, p_tipo text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select prefs -> p_tipo <> 'false'::jsonb from public.aviso_prefs where user_id = u), true);
$$;
create or replace function privado.usuario_de(p uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles where person_id = p and not disabled order by created_at limit 1;
$$;
-- A quién se le avisa sobre alguien: los líderes de su grupo; si la persona es líder, el admin (como en Incidencias)
create or replace function privado.lideres_de(p uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select pr.id from public.profiles pr
   where not pr.disabled and pr.person_id is distinct from p and case when public.is_lead_person(p) then pr.role = 'admin'
     else pr.person_id in (select gl.person_id from public.group_leads gl join public.people x on x.group_id = gl.group_id where x.id = p) end;
$$;
create or replace function privado.senalar(us uuid[]) returns void
language sql security definer set search_path = '' as $$
  insert into public.senales (user_id, at) select distinct u, clock_timestamp() from unnest(us) u where exists (select 1 from auth.users where id = u)
  on conflict (user_id) do update set at = excluded.at;
$$;

-- El texto se ve con la pantalla bloqueada: corto, sin nombres ni detalles
create or replace function privado.titulo(u uuid, p_tipo text) returns text
language sql stable security definer set search_path = '' as $$
  select case when (select lang from public.profiles where id = u) = 'es' then
      case p_tipo when 'asignacion' then 'Nueva asignación' when 'tarea_hoy' then 'Una tarea vence hoy' else 'Tienes una novedad' end
    else
      case p_tipo when 'asignacion' then 'New assignment' when 'tarea_hoy' then 'A task is due today' else 'You have an update' end
    end;
$$;

create or replace function privado.crear_aviso(u uuid, p_tipo text, p_clave text, p_url text, p_titulo text default null,
                                               p_vence timestamptz default null, p_asig uuid default null, p_version timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if u is null or not privado.recibe_avisos(u) or not privado.quiere(u, p_tipo) then return; end if;
  insert into privado.avisos (user_id, tipo, clave, titulo, url, estado, vence_at, asignacion_id, asig_version, created_at)
  values (u, p_tipo, p_clave, coalesce(p_titulo, privado.titulo(u, p_tipo)), p_url,
          case when p_tipo in ('kudos', 'asig_confirmada', 'tarea_semana') then 'resumen' else 'pendiente' end,
          p_vence, p_asig, p_version, privado.ahora())
  on conflict (user_id, clave) do nothing;
end;
$$;

-- Llama a la función "avisos" (pg_net la envía apenas termina la operación)
create or replace function privado.despertar() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := (select value from privado.ajustes where key = 'funciones_url') || '/avisos',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.bamboo_private where key = 'cron_secret')),
    body := '{"action":"despachar"}'::jsonb, timeout_milliseconds := 30000);
exception when others then
  raise warning 'avisos: no se pudo llamar a la función (%)', sqlerrm;   -- un aviso nunca impide guardar
end;
$$;
create or replace function privado.avisos_despertar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from nuevos where estado = 'pendiente') then perform privado.despertar(); end if;
  return null;
end;
$$;
drop trigger if exists avisos_despertar on privado.avisos;
create trigger avisos_despertar after insert on privado.avisos referencing new table as nuevos
  for each statement execute function privado.avisos_despertar();

-- Asignaciones
create or replace function privado.asignacion_avisa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_yo uuid; v_l uuid[]; v_version timestamptz; l uuid;
begin
  v_yo := privado.usuario_de(new.person_id);
  v_l := array(select privado.lideres_de(new.person_id));
  begin
    if new.estado = 'pendiente' and new.hasta >= privado.local()::date and (tg_op = 'INSERT' or
        (new.person_id, new.desde, new.hasta, new.proyecto, new.minutos, new.todo_el_dia, new.hora_inicio) is distinct from
        (old.person_id, old.desde, old.hasta, old.proyecto, old.minutos, old.todo_el_dia, old.hora_inicio)) then
      v_version := coalesce(new.updated_at, new.created_at);
      update privado.avisos set estado = 'descartado', motivo = 'cambió' where asignacion_id = new.id and tipo = 'asignacion' and estado in ('pendiente', 'resumen');
      perform privado.crear_aviso(v_yo, 'asignacion', 'asig:' || new.id || ':' || extract(epoch from v_version), '#/asignacion/' || new.id, null,
        ((new.hasta + 1)::timestamp at time zone 'America/La_Paz'), new.id, v_version);
    elsif tg_op = 'UPDATE' and new.estado = 'confirmada' and old.estado <> 'confirmada' then
      update privado.avisos set estado = 'descartado', motivo = 'confirmada' where asignacion_id = new.id and tipo = 'asignacion' and estado in ('pendiente', 'resumen');
      foreach l in array v_l loop
        perform privado.crear_aviso(l, 'asig_confirmada', 'asigok:' || new.id || ':' || extract(epoch from new.confirmada_at), '#/equipo');
      end loop;
    elsif new.estado = 'cancelada' then
      update privado.avisos set estado = 'descartado', motivo = 'cancelada' where asignacion_id = new.id and estado in ('pendiente', 'resumen');
    end if;
    perform privado.senalar(v_l || v_yo || new.created_by);
  exception when others then raise warning 'avisos: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists asignacion_avisa on public.asignaciones;
create trigger asignacion_avisa after insert or update on public.asignaciones for each row execute function privado.asignacion_avisa();

-- Incidencias y kudos. Las automáticas del lunes: un solo aviso por líder, no uno por persona.
create or replace function privado.incidencia_avisa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_yo uuid; v_l uuid[]; l uuid;
begin
  begin
    v_p := coalesce(new.person_id, (select id from public.people where bamboo_id = new.bamboo_id limit 1));
    v_yo := privado.usuario_de(v_p);
    v_l := array(select privado.lideres_de(v_p));
    if tg_op = 'INSERT' and not new.voided then
      if new.kind = 'kudos' then
        perform privado.crear_aviso(v_yo, 'kudos', 'kudos:' || new.id, '#/incidencias');
      else
        perform privado.crear_aviso(v_yo, 'incidencia', 'inc:' || new.id, '#/incidencias');
        foreach l in array v_l loop
          if l is distinct from new.created_by then
            perform privado.crear_aviso(l, 'incidencia', case when new.source = 'bamboo' then 'inc-bamboo:' || coalesce(new.week_start, new.occurred_on) else 'inc:' || new.id end, '#/incidencias');
          end if;
        end loop;
      end if;
    end if;
    perform privado.senalar(v_l || v_yo);
  exception when others then raise warning 'avisos: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists incidencia_avisa on public.incidents;
create trigger incidencia_avisa after insert or update on public.incidents for each row execute function privado.incidencia_avisa();

-- Tareas: si algo pasa a vencer hoy después del resumen, se avisa en el momento
create or replace function privado.tarea_avisa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_yo uuid; v_hoy date := privado.local()::date;
begin
  begin
    v_yo := privado.usuario_de(new.owner_id);
    if v_yo is not null and not new.private then
      if new.due_date = v_hoy and new.status in ('pendiente', 'en curso', 'pausado') and v_yo is distinct from auth.uid()
         and exists (select 1 from privado.resumenes where dia = v_hoy)
         and (tg_op = 'INSERT' or (new.due_date, new.owner_id) is distinct from (old.due_date, old.owner_id)) then
        perform privado.crear_aviso(v_yo, 'tarea_hoy', 'hoy:' || new.id || ':' || new.due_date, '#/pendientes', null, ((v_hoy + 1)::timestamp at time zone 'America/La_Paz'));
      end if;
      perform privado.senalar(array[v_yo]);
    end if;
  exception when others then raise warning 'avisos: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists tarea_avisa on public.actions;
create trigger tarea_avisa after insert or update on public.actions for each row execute function privado.tarea_avisa();

-- ---------------------------------------------------------------------
-- C) Avisos: resumen de la mañana y reloj de cada minuto
-- ---------------------------------------------------------------------
-- Pendientes para el número del ícono: tareas de hoy o vencidas + asignaciones por confirmar
create or replace function privado.pendientes_n(u uuid) returns int
language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.actions a where a.status in ('pendiente', 'en curso', 'pausado') and a.due_date <= privado.local()::date
             and (a.owner_id = pr.person_id and (not a.private or pr.role = 'admin') or (a.owner_id is null and pr.role = 'admin')))
        + (select count(*) from public.asignaciones s where s.person_id = pr.person_id and s.estado = 'pendiente' and s.hasta >= privado.local()::date))::int
  from public.profiles pr where pr.id = u;
$$;

create or replace function privado.resumen_de(u uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  pr public.profiles; hoy date := privado.local()::date; domingo date := hoy + (7 - extract(isodow from hoy)::int);
  es boolean; tareas int := 0; asigs int := 0; horas text; hoy_txt text[] := '{}'; mas text[] := '{}'; n int; a record; txt text;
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

-- ¿Se puede avisar ahora? Lunes a viernes, de 8:00 a 19:00 (Bolivia)
create or replace function privado.en_horario() returns boolean
language sql stable set search_path = '' as $$
  select extract(isodow from privado.local()) < 6 and privado.local()::time >= '08:00' and privado.local()::time < '19:00';
$$;

create or replace function privado.reloj() returns void
language plpgsql security definer set search_path = '' as $$
declare ahora timestamp := privado.local(); u uuid; r record; f date;
begin
  -- 1:1 en los próximos 15 minutos
  for r in select x.*, (x.fecha + x.hora::time) cuando from public.uno_a_uno x
            where x.fecha = ahora::date and x.fecha + x.hora::time > ahora and x.fecha + x.hora::time <= ahora + interval '15 minutes' loop
    perform privado.crear_aviso(r.created_by, 'uno_a_uno', '1a1:' || r.id || ':' || r.fecha || ':' || r.hora, '#/preparar/' || r.person_id,
      (select case when lang = 'es' then '1:1 a las ' else '1:1 at ' end from public.profiles where id = r.created_by) || r.hora, r.cuando at time zone 'America/La_Paz');
  end loop;
  -- Los 1:1 que ya pasaron: siguiente fecha, o se borran
  for r in select * from public.uno_a_uno where fecha + hora::time < ahora - interval '2 hours' loop
    if r.repite is null then delete from public.uno_a_uno where id = r.id;
    else
      f := r.fecha;
      while f + r.hora::time < ahora - interval '2 hours' loop
        f := case r.repite when 'semanal' then f + 7 when 'quincenal' then f + 14 else (f + interval '1 month')::date end;
      end loop;
      update public.uno_a_uno set fecha = f where id = r.id;
    end if;
  end loop;
  -- Resumen: una vez por día hábil, desde las 8:30 (si algo falló, hasta las 11:00)
  if privado.en_horario() and ahora::time >= '08:30' and ahora::time < '11:00' then
    insert into privado.resumenes (dia) values (ahora::date) on conflict do nothing;
    if found then
      for u in select id from public.profiles where privado.recibe_avisos(id) loop
        begin
          if privado.quiere(u, 'resumen') then perform privado.resumen_de(u);
          else update privado.avisos set estado = 'descartado', motivo = 'sin resumen' where user_id = u and estado = 'resumen'; end if;
        exception when others then raise warning 'resumen de %: %', u, sqlerrm;
        end;
      end loop;
    end if;
  end if;
  -- Lo que quedó en la cola (reintentos, o si la llamada inmediata falló)
  if exists (select 1 from privado.avisos where estado = 'pendiente' or (estado = 'enviando' and tomado_at < privado.ahora() - interval '2 minutes')) then
    perform privado.despertar();
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- C) Avisos: enviar (solo la Edge Function, con la clave de servicio)
-- ---------------------------------------------------------------------
create or replace function public.avisos_tomar() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record; v_out jsonb := '[]'; v_subs jsonb; v_token text; v_n int; v_now timestamptz := privado.ahora(); v_asig public.asignaciones;
begin
  perform pg_advisory_xact_lock(5400054);   -- de a uno: el máximo por hora se cuenta bien
  update privado.avisos set estado = 'pendiente' where estado = 'enviando' and tomado_at < v_now - interval '2 minutes';
  for v in select * from privado.avisos where estado = 'pendiente'
            order by case tipo when 'uno_a_uno' then 0 when 'asignacion' then 1 when 'resumen' then 2 else 3 end, created_at limit 100 loop
    if (v.vence_at is not null and v.vence_at <= v_now) or v.intentos >= 3 or not privado.recibe_avisos(v.user_id) then
      update privado.avisos set estado = 'descartado', motivo = case when v.intentos >= 3 then 'no se pudo enviar' else 'venció' end where id = v.id; continue;
    end if;
    if not privado.en_horario() then
      -- Un 1:1 espera a las 8:00 (y vence solo); lo demás va al próximo resumen
      if v.tipo <> 'uno_a_uno' then update privado.avisos set estado = case when tipo = 'resumen' then 'descartado' else 'resumen' end, motivo = 'fuera de horario' where id = v.id; end if;
      continue;
    end if;
    if v.tipo <> 'uno_a_uno' then
      select count(*) into v_n from privado.avisos where user_id = v.user_id and tipo <> 'uno_a_uno'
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
    v_out := v_out || jsonb_build_object('id', v.id, 'subs', v_subs, 'alta', v.tipo in ('asignacion', 'uno_a_uno'),
      'segundos', greatest(60, least(43200, coalesce(extract(epoch from v.vence_at - v_now)::int, 43200))),
      'datos', jsonb_build_object('id', v.id, 'tipo', v.tipo, 'titulo', v.titulo, 'url', v.url, 'n', privado.pendientes_n(v.user_id), 'token', v_token,
        'lang', (select lang from public.profiles where id = v.user_id)));
  end loop;
  return v_out;
end;
$$;

create or replace function public.avisos_resultado(p_id uuid, p_ok boolean, p_muertas uuid[] default '{}', p_ok_subs uuid[] default '{}') returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_subs where id = any (p_muertas);
  update public.push_subs set ultimo_ok = now() where id = any (p_ok_subs);
  update privado.avisos set estado = case when p_ok then 'enviado' else 'pendiente' end, enviado_at = case when p_ok then privado.ahora() end
   where id = p_id and estado = 'enviando';
end;
$$;

-- Botón "Entendido" del aviso: clave de un solo uso, válida solo si la asignación no cambió
create or replace function public.avisos_entendido(p_id uuid, p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v privado.avisos; s public.asignaciones; ini int; fin int;
begin
  select * into v from privado.avisos where id = p_id and token_hash = encode(sha256(p_token::bytea), 'hex') for update;
  if v.id is null or v.vence_at <= privado.ahora() or exists (select 1 from public.profiles where id = v.user_id and disabled) then return false; end if;
  select * into s from public.asignaciones where id = v.asignacion_id for update;
  if s.estado = 'confirmada' then return true; end if;
  if s.id is null or s.estado <> 'pendiente' or coalesce(s.updated_at, s.created_at) is distinct from v.asig_version
     or s.hora_inicio is null or s.minutos is null or privado.usuario_de(s.person_id) is distinct from v.user_id then return false; end if;
  ini := left(s.hora_inicio, 2)::int * 60 + right(s.hora_inicio, 2)::int; fin := ini + s.minutos;
  update public.asignaciones set estado = 'confirmada', confirmada_at = now(),
    bloques = jsonb_build_array(jsonb_build_object('de', s.hora_inicio, 'a', lpad((fin / 60)::text, 2, '0') || ':' || lpad((fin % 60)::text, 2, '0'))) where id = s.id;
  update privado.avisos set token_hash = null where id = v.id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------
-- Para la app
-- ---------------------------------------------------------------------
-- Registra este dispositivo a nombre de quien tiene la sesión (si antes era de otra persona, pasa a ser suyo)
create or replace function public.registrar_push(p_endpoint text, p_p256dh text, p_auth text, p_dispositivo text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  -- Solo los servicios de avisos de los navegadores: la función nunca llama a otra dirección
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/'
     or length(p_endpoint) > 1000 or length(p_p256dh) > 200 or length(p_auth) > 100 then
    raise exception 'Este navegador no es compatible con los avisos.';
  end if;
  insert into public.push_subs (user_id, session_id, endpoint, p256dh, auth, dispositivo)
  values (auth.uid(), (auth.jwt() ->> 'session_id')::uuid, p_endpoint, p_p256dh, p_auth, left(p_dispositivo, 60))
  on conflict (endpoint) do update set user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh,
    auth = excluded.auth, dispositivo = excluded.dispositivo;
  delete from public.push_subs where user_id = auth.uid() and id not in
    (select id from public.push_subs where user_id = auth.uid() order by coalesce(ultimo_ok, created_at) desc limit 10);
end;
$$;

-- ---------------------------------------------------------------------
-- B) Sesiones sin uso y limpieza
-- ---------------------------------------------------------------------
create or replace function privado.limpieza_diaria() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.sessions where greatest(created_at, coalesce(refreshed_at at time zone 'UTC', created_at)) < now() - interval '30 days';
  delete from public.push_subs s where not exists (select 1 from auth.sessions x where x.id = s.session_id);
  delete from privado.avisos where created_at < now() - interval '60 days' and estado not in ('pendiente', 'resumen');
  delete from cron.job_run_details where end_time < now() - interval '7 days';   -- el reloj corre cada minuto
end;
$$;

-- ---------------------------------------------------------------------
-- Permisos de las funciones y tareas programadas
-- ---------------------------------------------------------------------
revoke all on all functions in schema privado from public, anon, authenticated;
grant execute on function privado.antes_de_cada_consulta() to anon, authenticated, service_role;
grant execute on function privado.acceso_ok() to authenticated;
revoke all on function public.avisos_tomar(), public.avisos_resultado(uuid, boolean, uuid[], uuid[]), public.avisos_entendido(uuid, text) from public, anon, authenticated;
grant execute on function public.avisos_tomar(), public.avisos_resultado(uuid, boolean, uuid[], uuid[]), public.avisos_entendido(uuid, text) to service_role;
revoke all on function public.registrar_push(text, text, text, text) from public, anon;
grant execute on function public.registrar_push(text, text, text, text) to authenticated;

select cron.schedule('avisos-reloj', '* * * * *', 'select privado.reloj()');
select cron.schedule('limpieza-diaria', '20 7 * * *', 'select privado.limpieza_diaria()');   -- 3:20 en Bolivia

-- La API revisa el acceso antes de cada consulta
alter role authenticator set pgrst.db_pre_request = 'privado.antes_de_cada_consulta';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';

-- Para deshacer solo la revisión de cada consulta: alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
-- Para apagar los avisos: select cron.unschedule('avisos-reloj');
