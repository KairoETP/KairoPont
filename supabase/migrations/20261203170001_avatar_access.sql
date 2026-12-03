DROP POLICY IF EXISTS "Fotos públicas" ON storage.objects;
CREATE POLICY "Funcionário ativo ou admin lê foto autorizada"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'fotos-funcionarios' AND (
      EXISTS (
        SELECT 1 FROM public.funcionarios f
        WHERE f.auth_id = (SELECT auth.uid()) AND f.ativo IS TRUE
          AND f.id::text = (storage.foldername(name))[1]
      ) OR (SELECT public.is_admin())
    )
  );
-- Change the bucket visibility through the Storage API after the compatible
-- frontend is published. The configuration script now keeps the bucket private.
