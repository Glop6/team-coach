-- =====================================================================
--  TEAM COACH · Cambio 64: alerta de choques de coverage con PTO y filtro de equipos para el PTO
--
--    · Choque = alguien en coverage, de hoy en adelante, con PTO aprobado ese día. No se guarda: se calcula, y por eso
--      desaparece solo al reemplazar, intercambiar o si el PTO se cancela en Bamboo.
--    · El líder del grupo puede usar Reemplazar e Intercambiar SOLO para resolver el choque de alguien de su grupo (nunca el
--      propio) y sin crear otro choque. Para todo lo demás siguen siendo solo el admin y quienes asignan.
--    · Recordatorio (sin sonido) 2 días antes a quien gestiona y al líder. Si cae en fin de semana, el viernes.
--    · coverage_grupos_pto: personas de los grupos marcados en "Aparece en la vista del cliente", para el filtro del calendario.
--
--  Va DESPUÉS de 46_panel_rapido.sql y ANTES de publicar la app. Si se repite el 40, hay que repetir este. Re-ejecutable.
-- =====================================================================

create or replace function privado.coverage_choques() returns table (day date, person_id uuid)
language sql stable security definer set search_path = '' as $$
  select c.day, c.person_id from public.coverage_turnos c
   where c.day >= privado.local()::date and privado.con_pto(c.person_id, c.day);
$$;

-- ---------------------------------------------------------------------
-- 1) Resolver: admin, quienes asignan y el líder de la persona con el choque
-- ---------------------------------------------------------------------
create or replace function privado.coverage_permiso_choque(p_dia date, p_persona uuid, p_otro_dia date, p_con_pto boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.can_assign() then perform privado.coverage_permiso(); return; end if;
  perform pg_advisory_xact_lock(5700057);   -- el mismo turno que coverage_permiso
  if public.is_member() or p_persona is not distinct from public.my_person_id() or p_otro_dia < privado.local()::date
     or not exists (select 1 from public.people p where p.id = p_persona and p.group_id in (select public.my_group_ids()))
     or not exists (select 1 from privado.coverage_choques() c where c.day = p_dia and c.person_id = p_persona) then
    raise exception 'Solo el admin y quienes asignan pueden usar esta acción.';
  end if;
  if p_con_pto then raise exception 'Hay un choque con PTO en el nuevo día.'; end if;
end;
$$;

-- Iguales a las del SQL 40, con el permiso de arriba
create or replace function public.coverage_intercambiar(p_dia_a date, p_persona_a uuid, p_dia_b date, p_persona_b uuid, p_con_pto boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ic_a boolean; v_ic_b boolean; v_id bigint; v_na text; v_nb text;
begin
  perform privado.coverage_permiso_choque(p_dia_a, p_persona_a, p_dia_b, p_con_pto);
  if p_dia_a = p_dia_b or p_persona_a = p_persona_b then raise exception 'Elige dos personas y dos días distintos.'; end if;
  select es_ic into v_ic_a from public.coverage_turnos where day = p_dia_a and person_id = p_persona_a;
  select es_ic into v_ic_b from public.coverage_turnos where day = p_dia_b and person_id = p_persona_b;
  if v_ic_a is null or v_ic_b is null then raise exception 'El coverage cambió mientras lo editabas. Recarga e intenta otra vez.'; end if;
  if exists (select 1 from public.coverage_turnos where (day = p_dia_b and person_id = p_persona_a) or (day = p_dia_a and person_id = p_persona_b)) then
    raise exception 'Una de las dos personas ya está en coverage el otro día.';
  end if;
  if not p_con_pto and (privado.con_pto(p_persona_a, p_dia_b) or privado.con_pto(p_persona_b, p_dia_a)) then
    raise exception 'Hay un choque con PTO en el nuevo día.';
  end if;
  delete from public.coverage_turnos where (day = p_dia_a and person_id = p_persona_a) or (day = p_dia_b and person_id = p_persona_b);
  insert into public.coverage_turnos (day, person_id, es_ic) values (p_dia_b, p_persona_a, v_ic_b), (p_dia_a, p_persona_b, v_ic_a);
  select full_name into v_na from public.people where id = p_persona_a;
  select full_name into v_nb from public.people where id = p_persona_b;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), 'intercambio',
    jsonb_build_object('dia_a', p_dia_a, 'a', v_na, 'dia_b', p_dia_b, 'b', v_nb)) returning id into v_id;
  perform privado.coverage_avisar_cambio(p_persona_a, greatest(p_dia_a, p_dia_b), v_id::text,
    'Tu coverage del ' || privado.fecha_txt(p_dia_a, true) || ' pasó al ' || privado.fecha_txt(p_dia_b, true), 'Your coverage moved from ' || privado.fecha_txt(p_dia_a, false) || ' to ' || privado.fecha_txt(p_dia_b, false));
  perform privado.coverage_avisar_cambio(p_persona_b, greatest(p_dia_a, p_dia_b), v_id::text,
    'Tu coverage del ' || privado.fecha_txt(p_dia_b, true) || ' pasó al ' || privado.fecha_txt(p_dia_a, true), 'Your coverage moved from ' || privado.fecha_txt(p_dia_b, false) || ' to ' || privado.fecha_txt(p_dia_a, false));
  perform privado.coverage_revisar_feriados();
  perform privado.senalar(privado.gestores());   -- la alerta se quita sola en las apps abiertas
end;
$$;

create or replace function public.coverage_reemplazar(p_dia date, p_sale uuid, p_entra uuid, p_con_pto boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ic boolean; v_esta boolean; v_id bigint; v_s text; v_e text; f_es text := privado.fecha_txt(p_dia, true); f_en text := privado.fecha_txt(p_dia, false);
begin
  perform privado.coverage_permiso_choque(p_dia, p_sale, p_dia, p_con_pto);
  if p_sale = p_entra then raise exception 'Elige a otra persona.'; end if;
  select es_ic into v_ic from public.coverage_turnos where day = p_dia and person_id = p_sale;
  if v_ic is null then raise exception 'El coverage cambió mientras lo editabas. Recarga e intenta otra vez.'; end if;
  v_esta := exists (select 1 from public.coverage_turnos where day = p_dia and person_id = p_entra);
  if v_esta and not v_ic then raise exception 'Esa persona ya está en coverage ese día.'; end if;
  if not v_esta and not privado.es_bolivia(p_entra) then raise exception 'Solo el equipo de Bolivia hace coverage.'; end if;
  if not p_con_pto and privado.con_pto(p_entra, p_dia) then raise exception 'Hay un choque con PTO en el nuevo día.'; end if;
  select full_name into v_s from public.people where id = p_sale;
  select full_name into v_e from public.people where id = p_entra;
  if v_esta then
    update public.coverage_turnos set es_ic = false where day = p_dia and person_id = p_sale;
    update public.coverage_turnos set es_ic = true where day = p_dia and person_id = p_entra;
  else
    delete from public.coverage_turnos where day = p_dia and person_id = p_sale;
    insert into public.coverage_turnos (day, person_id, es_ic) values (p_dia, p_entra, v_ic);
  end if;
  insert into public.coverage_cambios (by_name, tipo, datos) values (public.my_display_name(), case when v_ic then 'ic' else 'reemplazo' end,
    jsonb_build_object('dia', p_dia, 'sale', v_s, 'entra', v_e, 'sigue', v_esta)) returning id into v_id;
  perform privado.coverage_avisar_cambio(p_sale, p_dia, v_id::text,
    case when v_esta then 'Ya no eres in charge el ' || f_es || '; sigues en coverage' else 'Ya no estás en coverage el ' || f_es end,
    case when v_esta then 'You''re no longer in charge on ' || f_en || '; you''re still on coverage' else 'You''re no longer on coverage on ' || f_en end);
  perform privado.coverage_avisar_cambio(p_entra, p_dia, v_id::text,
    case when v_ic then 'Estás in charge del coverage el ' || f_es else 'Estás en coverage el ' || f_es end,
    case when v_ic then 'You''re in charge of coverage on ' || f_en else 'You''re on coverage on ' || f_en end);
  perform privado.coverage_revisar_feriados();
  perform privado.senalar(privado.gestores());   -- la alerta se quita sola en las apps abiertas
end;
$$;

-- ---------------------------------------------------------------------
-- 2) Bamboo cambió las ausencias: si apareció o se fue un choque, las apps abiertas se ponen al día
-- ---------------------------------------------------------------------
create or replace function public.coverage_pto_reemplazar(p_desde date, p_hasta date, p_filas jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int; v_antes jsonb; v_ahora jsonb; p uuid;
begin
  select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_antes from privado.coverage_choques() c;
  delete from public.coverage_pto where day between p_desde and p_hasta;
  insert into public.coverage_pto (bamboo_id, day, ausente, aprobado)
  select f.bamboo_id, f.day, f.ausente, f.aprobado from jsonb_to_recordset(p_filas) f(bamboo_id text, day date, ausente numeric, aprobado date)
    join public.bamboo_employees e on e.bamboo_id = f.bamboo_id where f.day between p_desde and p_hasta
  on conflict do nothing;
  get diagnostics n = row_count;
  begin
    select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_ahora from privado.coverage_choques() c;
    for p in select distinct (x ->> 'person_id')::uuid from jsonb_array_elements(v_antes || v_ahora) x where not (v_antes @> jsonb_build_array(x) and v_ahora @> jsonb_build_array(x)) loop
      perform privado.senalar(privado.gestores() || array(select privado.lideres_de(p)) || privado.usuario_de(p));
    end loop;
  exception when others then raise warning 'avisos: %', sqlerrm;   -- nunca impide guardar lo de Bamboo
  end;
  return n;
end;
$$;

-- ---------------------------------------------------------------------
-- 3) Recordatorio 2 días antes
-- ---------------------------------------------------------------------
-- Un aviso por persona avisada y día. Si el choque apareció hoy, no: el primer aviso acaba de salir.
create or replace function privado.coverage_recordatorio() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; hoy date := privado.local()::date; g uuid[] := privado.gestores();
begin
  if not privado.en_horario() or privado.local()::time < '09:00' then return; end if;
  for r in
    with ch as (
      select c.day, c.person_id, p.full_name from privado.coverage_choques() c join public.people p on p.id = c.person_id
        join privado.coverage_vistos v on v.tipo = 'pto' and v.day = c.day and v.person_id = c.person_id
       where (v.visto_at at time zone 'America/La_Paz')::date < hoy
         and hoy = c.day - 2 - case extract(isodow from c.day - 2)::int when 6 then 1 when 7 then 2 else 0 end)
    select x.u, ch.day, count(*)::int n, min(ch.full_name) nombre
      from ch cross join lateral (select unnest(g) u union select privado.lideres_de(ch.person_id)) x group by x.u, ch.day loop
    perform privado.crear_aviso(r.u, case when r.u = any (g) then 'coverage_gestion' else 'coverage_cambio' end, 'covpto2:' || r.day, '#/coverage/' || r.day,
      case when privado.en_es(r.u) then case when r.n = 1 then r.nombre || ' está en coverage el ' || privado.fecha_txt(r.day, true) || ' y tiene PTO. Falta un reemplazo.'
          else r.n || ' personas en coverage el ' || privado.fecha_txt(r.day, true) || ' tienen PTO. Faltan reemplazos.' end
        else case when r.n = 1 then r.nombre || ' is on coverage on ' || privado.fecha_txt(r.day, false) || ' and has PTO. A replacement is still needed.'
          else r.n || ' people on coverage on ' || privado.fecha_txt(r.day, false) || ' have PTO. Replacements are still needed.' end end,
      r.day::timestamp at time zone 'America/La_Paz');
  end loop;
end;
$$;
select cron.schedule('coverage-recordatorio', '12 * * * *', 'select privado.coverage_recordatorio()');

-- ---------------------------------------------------------------------
-- 4) Filtro de PTO del calendario. Solo personas, para todos con sesión; los ajustes los sigue leyendo solo el admin.
-- ---------------------------------------------------------------------
create or replace function public.coverage_grupos_pto() returns table (person_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.id from public.people p join public.coverage_cliente_grupos g on g.group_id = p.group_id
   where privado.acceso_ok() order by p.id;
$$;

revoke all on function privado.coverage_choques(), privado.coverage_permiso_choque(date, uuid, date, boolean), privado.coverage_recordatorio() from public, anon, authenticated;
revoke all on function public.coverage_grupos_pto() from public, anon;
grant execute on function public.coverage_grupos_pto() to authenticated;
notify pgrst, 'reload schema';

-- Para apagar solo el recordatorio: select cron.unschedule('coverage-recordatorio');
