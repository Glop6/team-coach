-- =====================================================================
--  TEAM COACH · Cambio 41: las subidas ya no se cortan por tiempo (recálculo de horas solo de lo subido)
--  Va DESPUÉS de 27_perf_horas.sql. No cambia la regla de 27: mismo resultado, menos trabajo.
--
--  Problema: el trigger de 27 recalculaba reworks repetidos y avisos sobre TODA la tabla (más de 100 mil
--  filas) después de cada sentencia. Una subida guarda en tandas de 500 filas, tres a la vez, y cada
--  "upsert" dispara el recálculo dos veces (insert + update). Las tandas se esperaban entre sí y la
--  sentencia pasaba los 8 s del rol authenticated: "canceling statement due to statement timeout".
--  Darle 120 s a la función no sirve: corre dentro del upsert, que tiene el límite del usuario.
--
--  Arreglo:
--   1. perf.recalcular_horas(personas, ids) recalcula solo las personas tocadas por la sentencia.
--      Es exacto: una pareja de reworks siempre es de la misma persona, y los avisos dependen solo de la
--      propia fila, de su pareja o de los casos de la misma persona con el mismo ticket.
--      Las filas sin persona se revisan por id (solo pueden tener avisos de la propia fila).
--      Sin argumentos recalcula todo, como antes (para correrlo a mano).
--   2. Los triggers leen las filas de la sentencia (tablas de transición) y llaman a 1.
--      En update solo cuentan las filas donde cambió algo que afecta la regla.
--   3. El aviso "rework sin número" ya no pasa la expresión regular del número D- por toda la tabla:
--      solo por las filas que tienen pareja. Tres índices parciales nuevos y analyze.
--   4. Un candado por transacción hace que dos tandas no recalculen al mismo tiempo: la segunda espera
--      a que la primera termine y ve sus filas (antes podían quedar parejas sin detectar entre tandas).
--  Re-ejecutable.
-- =====================================================================

-- Índices chicos para que el recálculo por persona lea solo lo que necesita.
create index if not exists records_horas_repetidas_idx on perf.records (horas_repetidas_de)
  where horas_repetidas_de is not null;
create index if not exists records_reworks_persona_idx on perf.records (person_id)
  where project = 'CodeRoad Internal - Reworks';
create index if not exists records_avisos_persona_idx on perf.records (person_id)
  where categoria <> 'produccion' or aviso is not null;

drop function if exists perf.recalcular_horas();
drop function if exists perf.recalcular_horas(uuid[], bigint[]);

create function perf.recalcular_horas(p_personas uuid[] default null, p_ids bigint[] default null) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '120s' as $$
declare
  par record;
  todo boolean := p_personas is null and p_ids is null;
  personas uuid[] := coalesce(p_personas, '{}');
  ids bigint[] := coalesce(p_ids, '{}');
  usados_g bigint[] := '{}';
  usados_w bigint[] := '{}';
  n_rep integer; n_av integer;
  cambio_ids bigint[]; cambio_avisos text[];
begin
  if not todo and cardinality(personas) = 0 and cardinality(ids) = 0 then
    return jsonb_build_object('personas', 0, 'avisos_cambiados', 0);
  end if;
  -- Una sola recalculación a la vez; se libera al terminar la transacción.
  perform pg_advisory_xact_lock(hashtext('perf.recalcular_horas'));

  -- 1) Parejas Other Projects ↔ WOMS Reworks (una a una), solo de las personas tocadas
  for par in
    with rw as (
      select r.id, r.person_id, r.work_type, r.event_date, coalesce(r.loe_manual, r.loe) loe,
             r.extra->>'sourceType' st, perf.numero_d(coalesce(r.case_id, '') || ' ' || coalesce(r.title, '')) d
        from perf.records r
       where r.project = 'CodeRoad Internal - Reworks' and r.person_id is not null and r.event_date is not null
         and (todo or r.person_id = any(personas))
    )
    select g.id gid, w.id wid
      from rw g join rw w on w.person_id = g.person_id and w.work_type is not distinct from g.work_type and w.loe = g.loe
     where g.st = 'generic_case' and w.st = 'reworks' and g.loe > 0
       and (   (g.d = w.d and abs(extract(epoch from g.event_date - w.event_date)) <= 7 * 86400)
            or ((g.d is null or w.d is null) and abs(extract(epoch from g.event_date - w.event_date)) <= 2 * 86400))
     order by (g.d = w.d) desc nulls last, abs(extract(epoch from g.event_date - w.event_date)), g.id, w.id
  loop
    if not (par.gid = any(usados_g) or par.wid = any(usados_w)) then
      usados_g := usados_g || par.gid;
      usados_w := usados_w || par.wid;
    end if;
  end loop;

  update perf.records r set horas_repetidas_de = m.wid
    from unnest(usados_g, usados_w) as m(gid, wid)
   where r.id = m.gid and r.horas_repetidas_de is distinct from m.wid;
  update perf.records r set horas_repetidas_de = null
   where r.horas_repetidas_de is not null and not (r.id = any(usados_g))
     and (todo or r.person_id = any(personas) or r.id = any(ids));

  -- 2) Avisos de calidad de datos (misma regla que 27)
  -- WOMS cuya pareja de Other Projects trae número D-. Se calcula sobre las pocas filas con pareja
  -- (índice parcial) y no con la expresión regular sobre toda la tabla, que era lo más lento de 27.
  with con_d as (
    select distinct g.horas_repetidas_de wid
      from perf.records g
     where g.horas_repetidas_de is not null
       and perf.numero_d(coalesce(g.case_id, '') || ' ' || coalesce(g.title, '')) is not null
  ), a as (
    select r.id, r.aviso actual,
      case
        when r.horas_repetidas_de is not null then null
        when r.categoria = 'rework'
             and perf.numero_d(coalesce(r.case_id, '') || ' ' || coalesce(r.title, '')) is null
             and r.ticket is null
             and not (r.work_type = 'Recheck' and nullif(btrim(r.case_id), '') is not null)
             and not exists (select 1 from con_d where con_d.wid = r.id)
          then 'rework_sin_numero'
        when r.categoria = 'soporte' and r.ticket is null then 'soporte_sin_ticket'
        when r.categoria = 'soporte' and r.person_id is not null and exists (
               select 1 from perf.records s
                where s.ticket = r.ticket and s.ticket is not null and s.person_id = r.person_id
                  and s.categoria = 'produccion')
          then 'soporte_del_dueno'
      end aviso
    from perf.records r
    where (r.categoria <> 'produccion' or r.aviso is not null)
      and (todo or r.person_id = any(personas) or r.id = any(ids))
  )
  select coalesce(array_agg(a.id), '{}'), coalesce(array_agg(a.aviso), '{}')
    into cambio_ids, cambio_avisos
    from a where a.aviso is distinct from a.actual;
  update perf.records r set aviso = m.aviso
    from unnest(cambio_ids, cambio_avisos) as m(id, aviso)
   where r.id = m.id;

  -- Los totales solo en el recálculo completo (el trigger no los usa y contarlos cuesta).
  if todo then
    select count(*) into n_rep from perf.records where horas_repetidas_de is not null;
    select count(*) into n_av from perf.records where aviso is not null;
    return jsonb_build_object('reworks_repetidos', n_rep, 'avisos', n_av);
  end if;
  return jsonb_build_object('personas', cardinality(personas), 'avisos_cambiados', cardinality(cambio_ids));
end $$;
revoke all on function perf.recalcular_horas(uuid[], bigint[]) from public, anon, authenticated;
grant execute on function perf.recalcular_horas(uuid[], bigint[]) to service_role;

-- ---------- triggers: solo las filas de la sentencia ----------
create or replace function perf.tg_recalcular_horas() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  personas uuid[]; ids bigint[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct n.person_id) filter (where n.person_id is not null), array_agg(n.id)
      into personas, ids from nuevas n;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct o.person_id) filter (where o.person_id is not null)
      into personas from viejas o;
  else
    -- Solo cuentan las filas donde cambió algo que usa la regla. Así el propio recálculo
    -- (que cambia horas_repetidas_de y aviso) no se vuelve a disparar en cadena.
    with c as (
      select o.person_id p_old, n.person_id p_new, n.id
        from viejas o join nuevas n on n.id = o.id
       where (o.project, o.work_type, o.case_id, o.title, o.event_date, o.loe, o.loe_manual, o.person_id, o.extra)
             is distinct from
             (n.project, n.work_type, n.case_id, n.title, n.event_date, n.loe, n.loe_manual, n.person_id, n.extra)
    )
    select array(select p_old from c where p_old is not null union select p_new from c where p_new is not null),
           array(select id from c)
      into personas, ids;
  end if;
  perform perf.recalcular_horas(coalesce(personas, '{}'), coalesce(ids, '{}'));
  return null;
end $$;
revoke all on function perf.tg_recalcular_horas() from public, anon, authenticated;

drop trigger if exists records_recalcular_horas_ins on perf.records;
drop trigger if exists records_recalcular_horas_upd on perf.records;
drop trigger if exists records_recalcular_horas_del on perf.records;
create trigger records_recalcular_horas_ins after insert on perf.records
  referencing new table as nuevas
  for each statement execute function perf.tg_recalcular_horas();
create trigger records_recalcular_horas_upd after update on perf.records
  referencing old table as viejas new table as nuevas
  for each statement execute function perf.tg_recalcular_horas();
create trigger records_recalcular_horas_del after delete on perf.records
  referencing old table as viejas
  for each statement execute function perf.tg_recalcular_horas();

-- Estadísticas al día: las columnas nuevas de 27 no tenían, y sin ellas Postgres no usa los índices.
analyze perf.records;

-- Recálculo completo una vez, para dejar todo igual que con 27 (no debería cambiar nada).
select perf.recalcular_horas();
