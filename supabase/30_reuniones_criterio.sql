-- =====================================================================
--  TEAM COACH · Cambio 44: análisis de reuniones con criterio
--  Va DESPUÉS de 29_estado_monitor.sql (o del último que se haya corrido).
--  Solo agrega; no borra ni cambia datos existentes. Re-ejecutable.
--  1) actions.scope: "equipo" o "individual" (null en los pendientes viejos).
--     actions.link: a qué KPI o goal apunta la tarea (texto corto, opcional).
--  2) ai_feedback: qué sugerencias de la IA marcó o desmarcó cada líder al revisar
--     una reunión. Se usa para (a) dar ejemplos al analizar la siguiente reunión de
--     ese líder y (b) medir el % de sugerencias aceptadas.
--     Cada líder ve y escribe solo lo suyo; el admin ve todo.
-- =====================================================================

alter table public.actions add column if not exists scope text;
alter table public.actions add column if not exists link text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'actions_scope_check') then
    alter table public.actions add constraint actions_scope_check check (scope is null or scope in ('equipo', 'individual'));
  end if;
end $$;

create table if not exists public.ai_feedback (
  id          uuid primary key default gen_random_uuid(),
  meeting_id  uuid references public.meetings(id) on delete set null,
  leader_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_type   text not null check (item_type in ('tarea', 'alerta', 'kudos')),
  origin      text not null default 'ia' check (origin in ('ia', 'lider')),   -- 'lider' = lo agregó a mano (la IA no lo vio)
  accepted    boolean not null,
  edited      boolean not null default false,
  body        text not null,          -- texto final (o el sugerido, si se rechazó)
  original    text,                   -- lo que sugirió la IA, si el líder lo editó
  scope       text,
  link        text,
  meeting_kind text,
  created_at  timestamptz not null default now()
);
create index if not exists ai_feedback_leader_idx on public.ai_feedback (leader_id, created_at desc);
create index if not exists ai_feedback_meeting_idx on public.ai_feedback (meeting_id);

alter table public.ai_feedback enable row level security;
revoke all on public.ai_feedback from anon;
grant select, insert on public.ai_feedback to authenticated;

drop policy if exists ai_feedback_select on public.ai_feedback;
create policy ai_feedback_select on public.ai_feedback for select to authenticated
  using (is_admin() or leader_id = (select auth.uid()));

drop policy if exists ai_feedback_insert on public.ai_feedback;
create policy ai_feedback_insert on public.ai_feedback for insert to authenticated
  with check (leader_id = (select auth.uid()) and not is_member());

drop policy if exists ai_feedback_delete on public.ai_feedback;
create policy ai_feedback_delete on public.ai_feedback for delete to authenticated
  using (is_admin());
