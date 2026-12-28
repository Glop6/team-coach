-- =====================================================================
--  TEAM COACH · Cambio 51: hora de inicio en las asignaciones temporales
--  Quien asigna puede fijar la hora de inicio (la misma para todas las personas elegidas). La persona la ve ya
--  puesta al pulsar "Entendido" y puede ajustarla. Vacía (null) = la elige la persona, como hasta ahora.
--  · asignaciones.hora_inicio: "HH:MM" en medias horas; con tiempo definido, no puede pasar de las 24:00.
--  · asignaciones_stamp: igual que en el 31, más hora_inicio (la persona no la cambia; si la cambia quien
--    asigna, se vuelve a confirmar).
--  Los permisos (RLS) no cambian: solo el admin y public.asignadores crean asignaciones.
--
--  Va DESPUÉS de 33_fotos_bamboo.sql. Re-ejecutable. Si se vuelve a correr el 31, correr este otra vez.
-- =====================================================================

alter table public.asignaciones add column if not exists hora_inicio text;
alter table public.asignaciones drop constraint if exists asig_hora_inicio;
-- El CASE evita convertir a número un texto que no tiene forma de hora
alter table public.asignaciones add constraint asig_hora_inicio check (
  case when hora_inicio is null then true
       when hora_inicio !~ '^([01][0-9]|2[0-3]):(00|30)$' then false
       else left(hora_inicio, 2)::int * 60 + right(hora_inicio, 2)::int + coalesce(minutos, 0) <= 1440 end);

create or replace function public.asignaciones_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
declare pr public.asignacion_proyectos;
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.created_by_name := public.my_display_name();
      new.created_at := now();
      new.estado := 'pendiente'; new.bloques := '[]'::jsonb; new.confirmada_at := null;
    end if;
  elsif auth.uid() is not null and not public.can_assign() then
    -- La persona: solo confirma y elige su horario. Todo lo demás queda como estaba.
    if new.estado = 'cancelada' or old.estado = 'cancelada' then
      raise exception 'Esta asignación no se puede cambiar.';
    end if;
    new.person_id := old.person_id; new.desde := old.desde; new.hasta := old.hasta; new.proyecto := old.proyecto;
    new.detalle := old.detalle; new.minutos := old.minutos; new.todo_el_dia := old.todo_el_dia; new.nota := old.nota;
    new.hora_inicio := old.hora_inicio;
    new.created_by := old.created_by; new.created_by_name := old.created_by_name; new.created_at := old.created_at;
    new.estado := 'confirmada';
    new.confirmada_at := coalesce(old.confirmada_at, now());
    if jsonb_array_length(coalesce(new.bloques, '[]'::jsonb)) = 0 then
      raise exception 'Elige a qué hora vas a trabajar en esta asignación.';
    end if;
  else
    -- Quien asigna: si cambia qué, cuándo o cuánto, la persona vuelve a confirmar
    new.created_by := old.created_by; new.created_by_name := old.created_by_name; new.created_at := old.created_at;
    if new.estado <> 'cancelada' and (new.person_id, new.desde, new.hasta, new.proyecto, new.minutos, new.todo_el_dia, new.hora_inicio)
         is distinct from (old.person_id, old.desde, old.hasta, old.proyecto, old.minutos, old.todo_el_dia, old.hora_inicio) then
      new.estado := 'pendiente'; new.bloques := '[]'::jsonb; new.confirmada_at := null;
    end if;
    if new.estado = 'confirmada' and old.estado <> 'confirmada' and auth.uid() is not null then
      if old.person_id is distinct from public.my_person_id() then
        new.estado := old.estado;   -- confirmar le toca a la persona
      elsif jsonb_array_length(coalesce(new.bloques, '[]'::jsonb)) = 0 then
        raise exception 'Elige a qué hora vas a trabajar en esta asignación.';
      else
        new.confirmada_at := now();
      end if;
    end if;
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;

  new.proyecto := trim(new.proyecto);
  new.detalle := nullif(trim(coalesce(new.detalle, '')), '');
  new.nota := nullif(trim(coalesce(new.nota, '')), '');
  if not public.asig_bloques_ok(new.bloques) then
    raise exception 'El horario no es válido: usa medias horas y bloques que no se superpongan.';
  end if;
  select * into pr from public.asignacion_proyectos where nombre = new.proyecto;
  if not found then
    raise exception 'El proyecto "%" no está en la lista.', new.proyecto;
  end if;
  if pr.pide_detalle and new.detalle is null then
    raise exception 'Para % hay que escribir el caso o la tarea.', pr.nombre;
  end if;
  if pr.pide_caso and coalesce(new.detalle, '') !~ '[0-9]{3,}' then
    raise exception 'Para % el detalle debe incluir el número de caso.', pr.nombre;
  end if;
  return new;
end;
$$;

-- La API vuelve a leer las columnas de la tabla
notify pgrst, 'reload schema';
