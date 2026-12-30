-- =====================================================================
--  TEAM COACH · Cambio 55: "Enviar feedback" y encuesta de la primera semana
--
--  · feedback: lo que envía cada persona, con su estado y la respuesta del admin. Las encuestas llegan aquí (tipo "encuesta").
--  · feedback_encuesta: cuándo abrió cada persona la app instalada por primera vez y si ya respondió o saltó la encuesta.
--  · Permisos: la persona crea y ve SOLO lo suyo, y no puede cambiarlo; el admin ve todo y solo edita estado y respuesta.
--    Los líderes no ven lo que envía su equipo.
--  · Un envío nuevo le avisa al admin (campanita y aviso sin sonido, con el horario y el máximo por hora de siempre).
--    La respuesta solo le sale a la persona en su campanita.
--
--  Va DESPUÉS de 37_app_instalable.sql y ANTES de publicar la app. No hay que volver a publicar Edge Functions.
--  Re-ejecutable.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
create table if not exists public.feedback (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid default auth.uid() references auth.users (id) on delete set null,
  tipo           text not null check (tipo in ('falla', 'idea', 'aviso', 'otro', 'encuesta')),
  nota           text check (length(nota) <= 1000),
  respuestas     jsonb check (jsonb_typeof(respuestas) = 'object' and length(respuestas::text) <= 3000),
  pantalla       text check (pantalla ~ '^[a-z0-9-]{1,40}$'),   -- solo el nombre: nunca el id de una persona o reunión
  version        text check (length(version) <= 40),
  dispositivo    text check (length(dispositivo) <= 60),
  estado         text not null default 'nuevo' check (estado in ('nuevo', 'en_revision', 'resuelto', 'descartado')),
  respuesta      text check (length(respuesta) <= 1000),
  respondida_at  timestamptz,
  created_at     timestamptz not null default now(),
  constraint feedback_contenido check (case when tipo = 'encuesta' then respuestas is not null and nota is null
                                            else respuestas is null and nota is not null and btrim(nota) <> '' end)
);
create index if not exists feedback_user_idx on public.feedback (user_id, created_at);

create table if not exists public.feedback_encuesta (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  instalada_at  timestamptz not null default now(),
  estado        text check (estado in ('respondida', 'saltada')),
  cerrada_at    timestamptz
);

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
alter table public.feedback enable row level security;
alter table public.feedback_encuesta enable row level security;
revoke all on public.feedback, public.feedback_encuesta from anon, authenticated;
-- Por columnas: nadie elige el autor, la fecha ni el estado al enviar, ni toca el texto de otro después
grant select, insert (tipo, nota, pantalla, version, dispositivo), update (estado, respuesta) on public.feedback to authenticated;
grant select on public.feedback_encuesta to authenticated;
grant all on public.feedback, public.feedback_encuesta to service_role;

drop policy if exists feedback_ver on public.feedback;
create policy feedback_ver on public.feedback for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists feedback_enviar on public.feedback;
create policy feedback_enviar on public.feedback for insert to authenticated with check (user_id = auth.uid() and tipo <> 'encuesta');
drop policy if exists feedback_admin on public.feedback;
create policy feedback_admin on public.feedback for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists feedback_encuesta_ver on public.feedback_encuesta;
create policy feedback_encuesta_ver on public.feedback_encuesta for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- Un acceso desactivado no ve ni envía nada (igual que en las demás tablas, SQL 37)
drop policy if exists acceso_vigente on public.feedback;
create policy acceso_vigente on public.feedback as restrictive for all to authenticated
  using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()));
drop policy if exists acceso_vigente on public.feedback_encuesta;
create policy acceso_vigente on public.feedback_encuesta as restrictive for all to authenticated
  using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()));

-- ---------------------------------------------------------------------
-- Reglas y avisos
-- ---------------------------------------------------------------------
create or replace function privado.feedback_antes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.tipo <> 'encuesta' and (select count(*) from public.feedback where user_id = new.user_id and tipo <> 'encuesta' and created_at > now() - interval '1 day') >= 20 then
      raise exception 'Llegaste al máximo de 20 envíos por día. Intenta mañana.';
    end if;
  else
    new.respuesta := nullif(btrim(new.respuesta), '');
    if new.respuesta is distinct from old.respuesta then
      new.respondida_at := case when new.respuesta is not null then now() end;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists feedback_antes on public.feedback;
create trigger feedback_antes before insert or update on public.feedback for each row execute function privado.feedback_antes();

-- La cola de avisos acepta el tipo nuevo
alter table privado.avisos drop constraint if exists avisos_tipo_check;
alter table privado.avisos add constraint avisos_tipo_check
  check (tipo in ('asignacion', 'uno_a_uno', 'tarea_hoy', 'incidencia', 'kudos', 'asig_confirmada', 'tarea_semana', 'resumen', 'feedback'));

create or replace function privado.feedback_avisa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_admins uuid[]; a uuid;
begin
  begin
    v_admins := array(select id from public.profiles where role = 'admin' and not disabled);
    if tg_op = 'INSERT' then
      foreach a in array v_admins loop
        if a is distinct from new.user_id then perform privado.crear_aviso(a, 'feedback', 'feedback:' || new.id, '#/feedback'); end if;
      end loop;
    end if;
    perform privado.senalar(v_admins || new.user_id);
  exception when others then raise warning 'avisos: %', sqlerrm;   -- un aviso nunca impide enviar
  end;
  return null;
end;
$$;
drop trigger if exists feedback_avisa on public.feedback;
create trigger feedback_avisa after insert or update on public.feedback for each row execute function privado.feedback_avisa();

-- ---------------------------------------------------------------------
-- Encuesta (para la app)
-- ---------------------------------------------------------------------
-- Primera vez que la persona abre la app instalada. Las siguientes veces, o en otro dispositivo, no cambia nada.
create or replace function public.app_instalada() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  insert into public.feedback_encuesta (user_id) values (auth.uid()) on conflict (user_id) do nothing;
end;
$$;

-- Responder (con p_respuestas) o saltar (sin ellas). Solo cuenta la primera vez.
create or replace function public.cerrar_encuesta(p_respuestas jsonb default null, p_version text default null, p_dispositivo text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not privado.acceso_ok() then raise exception 'Tu acceso está desactivado.'; end if;
  update public.feedback_encuesta set estado = case when p_respuestas is null then 'saltada' else 'respondida' end, cerrada_at = now()
   where user_id = auth.uid() and estado is null;
  if found and p_respuestas is not null then
    insert into public.feedback (user_id, tipo, respuestas, version, dispositivo)
    values (auth.uid(), 'encuesta', p_respuestas, left(p_version, 40), left(p_dispositivo, 60));
  end if;
end;
$$;

revoke all on function privado.feedback_antes(), privado.feedback_avisa() from public, anon, authenticated;
revoke all on function public.app_instalada(), public.cerrar_encuesta(jsonb, text, text) from public, anon;
grant execute on function public.app_instalada(), public.cerrar_encuesta(jsonb, text, text) to authenticated;

notify pgrst, 'reload schema';
