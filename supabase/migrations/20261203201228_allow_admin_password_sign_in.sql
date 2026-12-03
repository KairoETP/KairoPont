CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.funcionarios
    WHERE auth_id = auth.uid() AND role = 'admin' AND ativo IS TRUE
  );
$$;
