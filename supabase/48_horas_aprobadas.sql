-- =====================================================================
--  TEAM COACH · Cambio 65: horas aprobadas en Bamboo, por persona y mes (columna "Aprobado" en Horas)
--
--    · bamboo_aprobacion: cuántos registros de horas tiene la persona en el mes y cuántos están aprobados en Bamboo.
--      La llena bamboo-sync (el mes en curso y el anterior). El mes está aprobado si lo están todos sus registros.
--    · La ven el admin y cada líder, de las mismas personas que ya ve en Horas. Una persona del equipo (member) no la ve.
--
--  Va DESPUÉS de 47_alerta_coverage.sql y ANTES de publicar bamboo-sync y la app. Re-ejecutable.
-- =====================================================================
create table if not exists public.bamboo_aprobacion (
  bamboo_id   text not null references public.bamboo_employees (bamboo_id) on delete cascade,
  mes         date not null check (extract(day from mes) = 1),
  registros   int not null check (registros >= 0),
  aprobados   int not null check (aprobados between 0 and registros),
  updated_at  timestamptz not null default now(),
  primary key (bamboo_id, mes)
);
alter table public.bamboo_aprobacion enable row level security;
revoke all on public.bamboo_aprobacion from public, anon, authenticated;
grant all on public.bamboo_aprobacion to service_role;
grant select on public.bamboo_aprobacion to authenticated;
drop policy if exists acceso_vigente on public.bamboo_aprobacion;
create policy acceso_vigente on public.bamboo_aprobacion as restrictive for all to authenticated
  using ((select privado.acceso_ok())) with check ((select privado.acceso_ok()));
drop policy if exists bamboo_aprobacion_select on public.bamboo_aprobacion;
create policy bamboo_aprobacion_select on public.bamboo_aprobacion for select to authenticated
  using ((select public.is_admin()) or (not (select public.is_member()) and bamboo_id in (select unnest(public.bamboo_visible()))));

notify pgrst, 'reload schema';
