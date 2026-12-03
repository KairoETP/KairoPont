-- The client uses authenticated downloads. Keep the existing objects and
-- make the public serving route unavailable in every installation.
UPDATE storage.buckets SET public = false WHERE id = 'fotos-funcionarios';

ALTER POLICY "Funcionário remove suas fotos de perfil substituídas"
  ON storage.objects
  USING (
    bucket_id = 'fotos-funcionarios'
    AND name ~ '^[0-9a-f-]{36}/foto(-[0-9a-f-]{36})?\.(jpg|jpeg|png|webp)$'
    AND EXISTS (
      SELECT 1 FROM public.funcionarios f
      WHERE f.auth_id = (SELECT auth.uid()) AND f.ativo IS TRUE
        AND f.id::text = (storage.foldername(objects.name))[1]
        AND f.foto_url IS DISTINCT FROM objects.name
        AND pg_catalog.split_part(coalesce(f.foto_url, ''), '?', 1)
          NOT LIKE '%/storage/v1/object/public/fotos-funcionarios/' || objects.name
    )
  );
