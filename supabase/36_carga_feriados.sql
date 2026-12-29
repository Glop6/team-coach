-- =====================================================================
--  TEAM COACH · Cambio 53: carga masiva de feriados desde el archivo oficial (.xlsx)
--  · rule_holiday_batches: una fila por carga (archivo, quién, cuándo, cuántos y si se deshizo). Solo la ve el admin.
--  · rule_holidays.batch_id: con qué carga entró cada feriado (null = a mano o de antes).
--  · cargar_feriados: agrega en un solo paso los que no están. Un feriado que ya existe (mismo país y fecha)
--    no se toca ni se duplica.
--  · deshacer_carga: quita solo los feriados que entraron con esa carga. Si alguien ya había movido uno de fecha,
--    también se quita ese movimiento (queda en Reglas → Cambios).
--
--  Va DESPUÉS de 35_personas_bamboo.sql. Re-ejecutable.
-- =====================================================================

create table if not exists public.rule_holiday_batches (
  id              uuid primary key default gen_random_uuid(),
  at              timestamptz not null default now(),
  by_user         uuid default auth.uid(),
  by_name         text,
  file_name       text not null,
  total           integer not null default 0,
  undone_at       timestamptz,
  undone_by_name  text
);
alter table public.rule_holiday_batches enable row level security;
revoke all on public.rule_holiday_batches from anon, authenticated;
grant select on public.rule_holiday_batches to authenticated;
drop policy if exists rule_holiday_batches_admin on public.rule_holiday_batches;
create policy rule_holiday_batches_admin on public.rule_holiday_batches for select to authenticated using (public.is_admin());

alter table public.rule_holidays add column if not exists batch_id uuid references public.rule_holiday_batches(id) on delete set null;
create index if not exists rule_holidays_batch_idx on public.rule_holidays(batch_id);

-- p_filas: [{"country": "bolivia", "day": "2027-01-01", "name": "Año Nuevo", "fraction": 1, "region": null}, ...]
create or replace function public.cargar_feriados(p_archivo text, p_filas jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_n integer;
begin
  if not public.is_admin() then raise exception 'Solo Gus (admin) puede usar esta acción.'; end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'No hay feriados para cargar.'; end if;
  if jsonb_array_length(p_filas) > 2000 then raise exception 'El archivo tiene demasiados feriados.'; end if;
  if exists (select 1 from jsonb_to_recordset(p_filas) as f(country text, day date, name text)
              where coalesce(trim(f.country), '') = '' or f.day is null or coalesce(trim(f.name), '') = '') then
    raise exception 'Hay feriados sin país, fecha o nombre.';
  end if;

  insert into public.rule_holiday_batches (by_name, file_name)
  values (public.my_display_name(), left(coalesce(nullif(trim(p_archivo), ''), 'feriados.xlsx'), 200)) returning id into v_id;
  insert into public.rule_holidays (country, day, name, fraction, region, batch_id)
  select lower(trim(f.country)), f.day, trim(f.name), coalesce(f.fraction, 1), nullif(trim(f.region), ''), v_id
    from jsonb_to_recordset(p_filas) as f(country text, day date, name text, fraction numeric, region text)
  on conflict (country, day) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Todos esos feriados ya estaban cargados.'; end if;   -- revierte también la fila de la carga
  update public.rule_holiday_batches set total = v_n where id = v_id;
  return jsonb_build_object('id', v_id, 'cargados', v_n, 'ya_estaban', jsonb_array_length(p_filas) - v_n);
end;
$$;

create or replace function public.deshacer_carga(p_id uuid)
returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if not public.is_admin() then raise exception 'Solo Gus (admin) puede usar esta acción.'; end if;
  perform 1 from public.rule_holiday_batches where id = p_id and undone_at is null for update;
  if not found then raise exception 'Esta carga ya se deshizo.'; end if;
  delete from public.holiday_moves m using public.bamboo_employees e, public.rule_holidays h
   where h.batch_id = p_id and e.bamboo_id = m.bamboo_id and e.country = h.country and m.original_day = h.day;
  delete from public.rule_holidays where batch_id = p_id;
  get diagnostics v_n = row_count;
  update public.rule_holiday_batches set undone_at = now(), undone_by_name = public.my_display_name() where id = p_id;
  return v_n;
end;
$$;

revoke all on function public.cargar_feriados(text, jsonb), public.deshacer_carga(uuid) from public, anon;
grant execute on function public.cargar_feriados(text, jsonb), public.deshacer_carga(uuid) to authenticated;

-- La API vuelve a leer las columnas de la tabla
notify pgrst, 'reload schema';
