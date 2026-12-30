-- =====================================================================
--  TEAM COACH · Cambio 60: el resumen del Request Log usa la tabla de áreas
--
--  Antes mostraba a las personas de LP y Site Services según persona_proyecto, que ya no se edita en la app.
--  Ahora manda el área primaria de persona_areas: LPs o Site Services (una celda con dos áreas cuenta si una es de estas).
--  Quien tiene pedidos registrados sigue apareciendo, aunque no esté en la tabla o ya no esté activo.
--
--  Va DESPUÉS de 42_tips_pedidos.sql. Re-ejecutable. Si se corre otra vez el 42, hay que correr este después.
-- =====================================================================
create or replace function public.pedidos_personas() returns table (person_id uuid, nombre text, cuenta boolean)
language sql stable security definer set search_path = '' as $$
  with x as (
    select p.id, p.full_name, p.status = 'activo' and exists (
      select 1 from public.persona_areas a where a.person_id = p.id and (a.areas -> 0 -> 'k') ?| array['lp', 'ss']) as cuenta
    from public.people p
  )
  select x.id, x.full_name, x.cuenta from x
  where privado.acceso_ok() and (x.cuenta or exists (select 1 from public.pedidos q where q.person_id = x.id))
  order by x.full_name;
$$;
revoke all on function public.pedidos_personas() from public, anon;
grant execute on function public.pedidos_personas() to authenticated;
notify pgrst, 'reload schema';
