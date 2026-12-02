ALTER TABLE public.registros_ponto
  ADD COLUMN veio_carro_proprio boolean,
  ADD COLUMN carona_observacao text,
  ADD CONSTRAINT registros_ponto_carona_check CHECK (
    (veio_carro_proprio IS NULL OR entrada IS NOT NULL)
    AND CASE WHEN veio_carro_proprio IS TRUE THEN
      carona_observacao IS NOT NULL AND pg_catalog.char_length(carona_observacao) BETWEEN 1 AND 500
      AND carona_observacao ~ '[^[:space:]]'
    ELSE carona_observacao IS NULL END
  );

CREATE FUNCTION public.sincronizar_entrada_com_deslocamento(
  p_funcionario_id uuid, p_marcacao_id uuid, p_ocorrido_em timestamptz, p_localizacao jsonb,
  p_veio_carro_proprio boolean, p_carona_observacao text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_observacao text := pg_catalog.regexp_replace(p_carona_observacao, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_already_synced boolean;
  v_result jsonb;
  v_record jsonb;
BEGIN
  -- Share the employee lock with punch sync so a receipt cannot appear between the check and the insert.
  PERFORM 1 FROM public.funcionarios
  WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo IS TRUE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;
  IF p_veio_carro_proprio IS NULL
    OR (p_veio_carro_proprio AND (v_observacao IS NULL OR pg_catalog.char_length(v_observacao) NOT BETWEEN 1 AND 500))
    OR (NOT p_veio_carro_proprio AND p_carona_observacao IS NOT NULL) THEN
    RAISE EXCEPTION 'Confira a resposta sobre carro próprio e carona.' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (SELECT 1 FROM private.punch_sync_receipts
    WHERE funcionario_id = p_funcionario_id AND marcacao_id = p_marcacao_id) INTO v_already_synced;
  v_result := public.sincronizar_marcacao_ponto(
    p_funcionario_id, p_marcacao_id, 'entrada', p_marcacao_id, p_ocorrido_em, p_localizacao);

  IF v_already_synced THEN RETURN v_result; END IF;

  UPDATE public.registros_ponto AS registro
  SET veio_carro_proprio = p_veio_carro_proprio, carona_observacao = v_observacao
  WHERE registro.id = p_marcacao_id AND registro.funcionario_id = p_funcionario_id
  RETURNING pg_catalog.to_jsonb(registro) INTO v_record;
  RETURN pg_catalog.jsonb_set(v_result, '{registro}', v_record);
END;
$$;

REVOKE ALL ON FUNCTION public.sincronizar_entrada_com_deslocamento(uuid, uuid, timestamptz, jsonb, boolean, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sincronizar_entrada_com_deslocamento(uuid, uuid, timestamptz, jsonb, boolean, text)
TO authenticated;
