CREATE FUNCTION public.admin_edit_punch_boundaries(
  p_record_id uuid,
  p_changes jsonb,
  p_observacao text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid;
  v_record public.registros_ponto%ROWTYPE;
  v_entry time;
  v_exit time;
  v_exit_date date;
  v_end_date date;
  v_entry_at timestamp;
  v_exit_at timestamp;
  v_original_entry_at timestamp;
  v_lunch_start timestamp;
  v_lunch_return timestamp;
  v_historical boolean;
  v_edit_flag text := current_setting('kairopont.allow_historical_punch_edit', true);
BEGIN
  SELECT id INTO v_admin_id FROM public.funcionarios
  WHERE auth_id = auth.uid() AND role = 'admin' AND ativo = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação restrita a administradores ativos.' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_observacao, ''))) < 10 THEN
    RAISE EXCEPTION 'Informe uma observação com pelo menos 10 caracteres.';
  END IF;
  IF p_changes IS NULL OR pg_catalog.jsonb_typeof(p_changes) <> 'object'
    OR (p_changes - ARRAY['entrada', 'saida', 'saida_data']) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Informe apenas os campos de entrada e saída.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_record FROM public.registros_ponto WHERE id = p_record_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registro de ponto não encontrado.'; END IF;
  v_historical := v_record.created_at IS NULL OR pg_catalog.clock_timestamp() >= v_record.created_at + interval '4 days';
  IF v_historical AND NOT EXISTS (
    SELECT 1 FROM public.funcionarios WHERE id = v_record.funcionario_id AND ativo = true
  ) THEN
    RAISE EXCEPTION 'Funcionário ativo não encontrado.';
  END IF;

  v_entry := CASE WHEN p_changes ? 'entrada' THEN (p_changes->>'entrada')::time ELSE v_record.entrada END;
  v_exit := CASE WHEN p_changes ? 'saida' THEN (p_changes->>'saida')::time ELSE v_record.saida END;
  v_exit_date := CASE WHEN p_changes ? 'saida_data' THEN (p_changes->>'saida_data')::date
                     WHEN v_exit IS NOT NULL THEN v_record.saida_data END;
  IF (v_entry, v_exit, v_exit_date) IS NOT DISTINCT FROM (v_record.entrada, v_record.saida, v_record.saida_data) THEN
    RETURN;
  END IF;
  IF v_entry IS NULL THEN RAISE EXCEPTION 'A entrada precisa ter um horário.'; END IF;
  IF v_exit IS NULL AND v_exit_date IS NOT NULL THEN
    RAISE EXCEPTION 'Informe a data da saída somente quando houver horário de saída.';
  END IF;

  v_entry_at := v_record.data + v_entry;
  v_end_date := COALESCE(v_exit_date, v_record.data);
  v_exit_at := v_end_date + v_exit;
  IF v_exit IS NOT NULL AND (v_end_date NOT BETWEEN v_record.data AND v_record.data + 1 OR v_exit_at <= v_entry_at) THEN
    RAISE EXCEPTION 'A saída precisa ocorrer depois da entrada, no mesmo dia ou no dia seguinte.';
  END IF;

  -- Derive the original dates of existing meal punches before validating the corrected shift.
  v_original_entry_at := v_record.data + COALESCE(v_record.entrada, v_entry);
  v_lunch_start := v_record.data + v_record.saida_almoco;
  IF v_lunch_start < v_original_entry_at THEN v_lunch_start := v_lunch_start + interval '1 day'; END IF;
  v_lunch_return := v_record.data + v_record.retorno_almoco;
  IF v_lunch_return < COALESCE(v_lunch_start, v_original_entry_at) THEN
    v_lunch_return := v_lunch_return + interval '1 day';
  END IF;

  IF v_entry IS DISTINCT FROM v_record.entrada AND (
    v_entry_at >= COALESCE(v_lunch_start, v_lunch_return)
    OR (v_lunch_start >= v_record.data + interval '1 day' AND v_entry <= v_record.saida_almoco)
  ) THEN
    RAISE EXCEPTION 'A entrada precisa manter a ordem e a data das marcações de almoço.';
  END IF;
  IF (v_exit, v_exit_date) IS DISTINCT FROM (v_record.saida, v_record.saida_data)
    AND v_exit_at <= COALESCE(v_lunch_return, v_lunch_start) THEN
    RAISE EXCEPTION 'A saída precisa ocorrer depois das marcações de almoço.';
  END IF;

  IF v_historical THEN
    PERFORM pg_catalog.set_config('kairopont.allow_historical_punch_edit', 'on', true);
  END IF;
  UPDATE public.registros_ponto
  SET entrada = v_entry, saida = v_exit, saida_data = v_exit_date
  WHERE id = v_record.id;
  IF v_historical THEN
    PERFORM pg_catalog.set_config('kairopont.allow_historical_punch_edit', COALESCE(v_edit_flag, 'off'), true);
  END IF;

  INSERT INTO public.auditoria (admin_id, acao, alvo_id, detalhes)
  VALUES (
    v_admin_id,
    CASE WHEN v_historical THEN 'editar_registro_historico' ELSE 'editar_registro_ponto' END,
    v_record.funcionario_id,
    pg_catalog.jsonb_build_object(
      'registro_id', v_record.id, 'data', v_record.data, 'observacao', pg_catalog.btrim(p_observacao),
      'antes', pg_catalog.jsonb_build_object('entrada', v_record.entrada, 'saida', v_record.saida, 'saida_data', v_record.saida_data),
      'depois', pg_catalog.jsonb_build_object('entrada', v_entry, 'saida', v_exit, 'saida_data', v_exit_date)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_edit_punch_boundaries(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_edit_punch_boundaries(uuid, jsonb, text) TO authenticated;
