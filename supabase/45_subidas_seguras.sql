-- =====================================================================
--  TEAM COACH · Cambio 62: subidas que no quedan a medias y "Deshacer" en orden
--  Va DESPUÉS de 44_capacidad_unificada.sql.
--   1. perf.upload_batches.completa: el dashboard registra la subida ANTES de tocar datos (completa = false) y
--      la marca al terminar. Si se corta, la línea ya existe y se puede deshacer.
--   2. perf.undo_import_batch: si una subida más nueva modificó o reemplazó filas de esta, pide deshacer primero
--      la más nueva. Antes, deshacer A y después B hacía reaparecer filas de A.
--  No borra ni cambia datos. Re-ejecutable.
-- =====================================================================

alter table perf.upload_batches add column if not exists completa boolean not null default true;

create index if not exists import_undo_origen_idx on perf.import_undo ((fila ->> 'import_batch_id'));

create or replace function perf.undo_import_batch(batch text) returns jsonb
language plpgsql set search_path = '' set statement_timeout = '120s' as $$
declare
  n_rec integer; n_qa integer; r_rec integer := 0; r_qa integer := 0;
  t text; cols text; n integer; v_nueva text;
begin
  if not perf.can_upload() then raise exception 'No tienes permiso para deshacer importaciones'; end if;
  -- Solo cuentan las subidas que siguen en el historial: las demás ya no se pueden deshacer
  select b.file_name into v_nueva
    from perf.import_undo u join perf.upload_batches b on b.batch_id = u.batch_id
   where u.fila ->> 'import_batch_id' = batch and u.batch_id <> batch
   order by b.created_at desc limit 1;
  if found then
    raise exception 'A newer upload ("%") changed rows from this one. Undo the newer upload first.', v_nueva;
  end if;
  delete from perf.records        where import_batch_id = batch;  get diagnostics n_rec = row_count;
  delete from perf.qa_records     where import_batch_id = batch;  get diagnostics n_qa  = row_count;
  foreach t in array array['records', 'qa_records'] loop
    -- todas las columnas que se pueden escribir (sin id ni las calculadas), así no hay que mantener una lista
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
     where table_schema = 'perf' and table_name = t and is_generated = 'NEVER' and column_name not in ('id', 'updated_at');
    execute format(
      'insert into perf.%I (%s, updated_at)
         select %s, now()
           from perf.import_undo u, jsonb_populate_record(null::perf.%I, u.fila) p
          where u.batch_id = $1 and u.tabla = %L
          order by u.id
       on conflict (dedup_hash) do nothing',
      t, cols, (select string_agg('p.' || c, ', ') from unnest(string_to_array(cols, ', ')) c), t, t)
    using batch;
    get diagnostics n = row_count;
    if t = 'records' then r_rec := n; else r_qa := n; end if;
  end loop;
  delete from perf.import_undo    where batch_id = batch;
  delete from perf.upload_batches where batch_id = batch;
  perform perf.bump_data_epoch();
  return jsonb_build_object('borrados', n_rec + n_qa, 'restaurados', r_rec + r_qa,
                            'casos_borrados', n_rec, 'casos_restaurados', r_rec,
                            'qa_borrados', n_qa, 'qa_restaurados', r_qa);
end $$;

revoke all on function perf.undo_import_batch(text) from public, anon;
grant execute on function perf.undo_import_batch(text) to authenticated, service_role;

notify pgrst, 'reload schema';
