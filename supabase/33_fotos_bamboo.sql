-- =====================================================================
--  TEAM COACH · Cambio 49: fotos de Bamboo
--  · bamboo-sync baja la foto de cada persona con la API key de Bamboo y la guarda en el
--    bucket PRIVADO "fotos" como <bamboo_id>.jpg. Nunca se usa un enlace público.
--  · Solo usuarios con sesión (authenticated) pueden leerlas, con URLs firmadas que caducan.
--    Nadie las sube ni las borra desde la app: solo la función (service role).
--  · photo_hash / photo_checked_at: para no volver a subir una foto que no cambió.
--
--  Va DESPUÉS de 32_prep_coach.sql. Re-ejecutable.
-- =====================================================================

alter table public.bamboo_employees add column if not exists photo_hash text;
alter table public.bamboo_employees add column if not exists photo_checked_at timestamptz;

-- Bucket privado (public = false: sin URL pública)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', false, 1048576, array['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Lectura solo con sesión. Sin políticas de insert/update/delete: la app no puede escribir.
drop policy if exists fotos_select on storage.objects;
create policy fotos_select on storage.objects for select to authenticated
  using (bucket_id = 'fotos');
