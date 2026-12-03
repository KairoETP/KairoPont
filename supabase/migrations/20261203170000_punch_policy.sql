-- Preserve the proven locking/idempotency core; only private wrappers may call it.
ALTER FUNCTION public.sincronizar_marcacao_ponto(uuid, uuid, text, uuid, timestamptz, jsonb) SET SCHEMA private;
REVOKE EXECUTE ON FUNCTION private.sincronizar_marcacao_ponto(uuid, uuid, text, uuid, timestamptz, jsonb)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.enforce_punch_sync_window(p_funcionario_id uuid, p_marcacao_id uuid, p_ocorrido_em timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF p_ocorrido_em IS NULL OR p_ocorrido_em >= pg_catalog.clock_timestamp() - interval '96 hours' THEN RETURN; END IF;
  -- Serialize with normal synchronization, and grandfather already-received marks
  -- so late location updates and idempotent retries do not alter original records.
  PERFORM 1 FROM public.funcionarios WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo IS TRUE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.punch_sync_receipts WHERE funcionario_id = p_funcionario_id AND marcacao_id = p_marcacao_id) THEN
    RAISE EXCEPTION 'Esta marcação ultrapassou 96 horas. Solicite revisão à administração.'
      USING ERRCODE = '22023', DETAIL = 'offline_sync_window_expired';
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION private.enforce_punch_sync_window(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.sincronizar_marcacao_ponto(
   p_funcionario_id uuid, p_marcacao_id uuid, p_tipo text, p_jornada_id uuid,
   p_ocorrido_em timestamptz, p_localizacao jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_tipo = 'entrada' THEN
    PERFORM 1 FROM public.funcionarios WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo IS TRUE FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;
    -- Existing receipts only: legacy clients can still finalize location.
    IF NOT EXISTS (SELECT 1 FROM private.punch_sync_receipts WHERE funcionario_id = p_funcionario_id AND marcacao_id = p_marcacao_id AND tipo = 'entrada') THEN
      RAISE EXCEPTION 'Atualize o aplicativo e confirme o deslocamento antes de registrar a entrada.'
        USING ERRCODE = '22023', DETAIL = 'commute_required';
    END IF;
  END IF;
  PERFORM private.enforce_punch_sync_window(p_funcionario_id, p_marcacao_id, p_ocorrido_em);
  RETURN private.sincronizar_marcacao_ponto(p_funcionario_id, p_marcacao_id, p_tipo, p_jornada_id, p_ocorrido_em, p_localizacao);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.sincronizar_marcacao_ponto(uuid, uuid, text, uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sincronizar_marcacao_ponto(uuid, uuid, text, uuid, timestamptz, jsonb) TO authenticated;

-- The old location overloads share the two-argument function. Preserve
-- non-entry behavior for old clients while requiring the declared entry path.
CREATE OR REPLACE FUNCTION public.registrar_ponto(p_funcionario_id uuid, p_tipo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_tipo = 'entrada' THEN
    RAISE EXCEPTION 'Atualize o aplicativo e confirme o deslocamento antes de registrar a entrada.'
      USING ERRCODE = '22023', DETAIL = 'commute_required';
  END IF;
  PERFORM private.apply_punch(p_funcionario_id, p_tipo, pg_catalog.now(), NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.sincronizar_entrada_com_deslocamento(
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
  PERFORM private.enforce_punch_sync_window(p_funcionario_id, p_marcacao_id, p_ocorrido_em);
  v_result := private.sincronizar_marcacao_ponto(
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
