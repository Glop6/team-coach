-- =====================================================================
--  TEAM COACH · Cambio 52: sincronizar personas entre Bamboo y Team Coach, con validación del admin
--  · bamboo_employees.left_at: quien sale de Bamboo (o del equipo) ya no se borra; queda con su fecha de
--    salida y conserva horas, goals, training, vacaciones y feriados. job_title: cargo en Bamboo.
--  · bamboo_novedades: una fila por persona de Bamboo con lo último que pasó. Solo la ve el admin.
--      tipo   nueva  = está en Bamboo y no en Team Coach
--             volvio = la sincronización la había dejado inactiva y volvió a Bamboo
--             baja   = Bamboo confirmó que salió; quedó inactiva en Team Coach
--             fuera  = ya no aparece en el equipo, pero no se la inactivó; decide el admin (ver motivo)
--      motivo (solo "fuera") supervisor | excluida | sin_confirmar | muchas
--      estado pendiente | aceptada | ignorada
--    Escriben ahí la función bamboo-sync y las dos funciones de abajo; la app solo lee.
--  · aceptar_bamboo: crea, vincula o reactiva a la persona (grupo, rol, líder) en un solo paso.
--    No crea cuentas ni contraseñas: eso sigue en Accesos.
--  · resolver_novedad: ignorar, recuperar, inactivar o marcar como vista.
--
--  Va DESPUÉS de 34_asignacion_hora.sql y ANTES de publicar bamboo-sync. Re-ejecutable.
-- =====================================================================

alter table public.bamboo_employees add column if not exists left_at date;
alter table public.bamboo_employees add column if not exists job_title text;

create table if not exists public.bamboo_novedades (
  bamboo_id    text primary key,
  tipo         text not null check (tipo in ('nueva', 'volvio', 'baja', 'fuera')),
  motivo       text check (motivo in ('supervisor', 'excluida', 'sin_confirmar', 'muchas')),
  estado       text not null default 'pendiente' check (estado in ('pendiente', 'aceptada', 'ignorada')),
  full_name    text not null,
  person_id    uuid references public.people(id) on delete set null,
  detected_at  timestamptz not null default now(),
  resolved_at  timestamptz
);

alter table public.bamboo_novedades enable row level security;
revoke all on public.bamboo_novedades from anon, authenticated;
grant select on public.bamboo_novedades to authenticated;
grant all on public.bamboo_novedades to service_role;
drop policy if exists bamboo_novedades_select on public.bamboo_novedades;
create policy bamboo_novedades_select on public.bamboo_novedades for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------
-- Aceptar: p_person null = crear (o reactivar, si ya está vinculada); con valor = vincular a esa ficha.
-- p_group / p_cargo null = no cambiar lo que ya tenga la ficha.
-- ---------------------------------------------------------------------
create or replace function public.aceptar_bamboo(p_bamboo text, p_group uuid default null, p_lider boolean default false,
                                                 p_cargo text default null, p_person uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  e        public.bamboo_employees;
  v_pid    uuid;
  v_grupo  uuid;
  v_correo text;
  v_otro   text;
begin
  if not public.is_admin() then raise exception 'Solo Gus (admin) puede usar esta acción.'; end if;

  select * into e from public.bamboo_employees where bamboo_id = p_bamboo and left_at is null;
  if e.bamboo_id is null then raise exception 'Esta persona ya no está en los datos de Bamboo. Actualiza desde Bamboo.'; end if;

  select id, full_name into v_pid, v_otro from public.people where bamboo_id = p_bamboo;
  if p_person is not null and v_pid is not null and v_pid <> p_person then
    raise exception 'Esta persona de Bamboo ya está vinculada a "%".', v_otro;
  end if;

  -- El correo es único: solo se copia si nadie más lo usa
  if e.email is not null and not exists (select 1 from public.people where lower(email) = lower(e.email)) then v_correo := e.email; end if;

  if p_person is not null then
    if exists (select 1 from public.people where id = p_person and bamboo_id is not null and bamboo_id <> p_bamboo) then
      raise exception 'Esa ficha ya está vinculada a otra persona de Bamboo.';
    end if;
    v_pid := p_person;
  end if;

  if v_pid is null then
    -- Sin vínculo pero con el mismo nombre o correo: es casi seguro la misma persona; no se duplica
    select full_name into v_otro from public.people
     where bamboo_id is null and (lower(trim(full_name)) = lower(trim(e.full_name)) or lower(email) = lower(e.email)) limit 1;
    if found then raise exception 'Ya existe "%" en Team Coach. Usa "Vincular a alguien que ya existe".', v_otro; end if;
    if exists (select 1 from public.people where full_name = e.full_name) then
      raise exception 'Ya hay otra persona llamada "%". Agrégala desde Accesos con un nombre distinto y elige su ficha de Bamboo.', e.full_name;
    end if;
    insert into public.people (full_name, email, title, group_id, status, bamboo_id)
    values (e.full_name, v_correo, nullif(trim(p_cargo), ''), p_group, 'activo', p_bamboo)
    returning id into v_pid;
  else
    update public.people set bamboo_id = p_bamboo, status = 'activo', group_id = coalesce(p_group, group_id),
           title = coalesce(nullif(trim(p_cargo), ''), title), email = coalesce(email, v_correo)
     where id = v_pid;
    if not found then raise exception 'Persona no encontrada.'; end if;
  end if;

  if p_lider then
    select group_id into v_grupo from public.people where id = v_pid;
    if v_grupo is null then raise exception 'Para que sea líder hay que elegir un grupo.'; end if;
    update public.people set is_lead = true where id = v_pid;
    insert into public.group_leads (group_id, person_id, is_primary)
    values (v_grupo, v_pid, not exists (select 1 from public.group_leads where group_id = v_grupo and is_primary))
    on conflict (group_id, person_id) do nothing;
  end if;

  update public.bamboo_employees set person_id = v_pid where bamboo_id = p_bamboo;
  update public.bamboo_novedades set estado = 'aceptada', person_id = v_pid, resolved_at = now() where bamboo_id = p_bamboo;
  return v_pid;
end;
$$;

-- ---------------------------------------------------------------------
-- ignorar   (nueva, volvio, fuera) no volver a mostrarla · en "fuera" = dejarla activa
-- recuperar (nueva, volvio) vuelve a la lista
-- inactivar (fuera) la persona queda inactiva, con su historial
-- visto     (baja) aviso leído
-- ---------------------------------------------------------------------
create or replace function public.resolver_novedad(p_bamboo text, p_accion text)
returns void
language plpgsql security definer set search_path = '' as $$
declare n public.bamboo_novedades;
begin
  if not public.is_admin() then raise exception 'Solo Gus (admin) puede usar esta acción.'; end if;
  select * into n from public.bamboo_novedades where bamboo_id = p_bamboo for update;
  if n.bamboo_id is null then raise exception 'Esta novedad ya no existe. Recarga la página.'; end if;

  if p_accion = 'ignorar' and n.tipo in ('nueva', 'volvio', 'fuera') then
    update public.bamboo_novedades set estado = 'ignorada', resolved_at = now() where bamboo_id = p_bamboo;
  elsif p_accion = 'recuperar' and n.tipo in ('nueva', 'volvio') and n.estado = 'ignorada' then
    update public.bamboo_novedades set estado = 'pendiente', resolved_at = null where bamboo_id = p_bamboo;
  elsif p_accion = 'inactivar' and n.tipo = 'fuera' then
    update public.people set status = 'inactivo' where id = n.person_id and status in ('activo', 'pausado');
    update public.bamboo_novedades set tipo = 'baja', motivo = null, estado = 'aceptada', resolved_at = now() where bamboo_id = p_bamboo;
  elsif p_accion = 'visto' and n.tipo = 'baja' then
    update public.bamboo_novedades set estado = 'aceptada', resolved_at = now() where bamboo_id = p_bamboo;
  else
    raise exception 'Acción desconocida: %', p_accion;
  end if;
end;
$$;

revoke all on function public.aceptar_bamboo(text, uuid, boolean, text, uuid), public.resolver_novedad(text, text) from public, anon;
grant execute on function public.aceptar_bamboo(text, uuid, boolean, text, uuid), public.resolver_novedad(text, text) to authenticated;

-- La API vuelve a leer las columnas de la tabla
notify pgrst, 'reload schema';
