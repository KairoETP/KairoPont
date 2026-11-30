-- Permite que jornadas PJ registrem uma pausa opcional.
CREATE OR REPLACE FUNCTION private.apply_punch(p_funcionario_id uuid, p_tipo text, p_time timestamptz, p_expected_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now timestamp without time zone := timezone('America/Sao_Paulo', p_time);
  v_data date := (timezone('America/Sao_Paulo', p_time))::date;
  v_hora time := (timezone('America/Sao_Paulo', p_time))::time;
  v_record public.registros_ponto%ROWTYPE;
  v_tipo_contrato text;
  v_schedule jsonb;
  v_shift text;
  v_start timestamp without time zone;
  v_lunch_start timestamp without time zone;
  v_lunch_return timestamp without time zone;
  v_has_fixed_lunch boolean;
BEGIN
  SELECT tipo_contrato, escala_trabalho INTO v_tipo_contrato, v_schedule
  FROM public.funcionarios
  WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo = true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;
  IF p_tipo IS NULL OR p_tipo NOT IN ('entrada', 'saida_almoco', 'retorno_almoco', 'saida') THEN
    RAISE EXCEPTION 'Tipo de registro inválido para este vínculo.';
  END IF;

  IF p_tipo = 'entrada' THEN
    IF EXISTS (SELECT 1 FROM public.registros_ponto WHERE funcionario_id = p_funcionario_id
      AND entrada IS NOT NULL AND saida IS NULL AND data BETWEEN v_data - 1 AND v_data)
      OR EXISTS (SELECT 1 FROM public.registros_ponto WHERE funcionario_id = p_funcionario_id
      AND data = v_data AND entrada IS NOT NULL) THEN
      RAISE EXCEPTION 'Já existe uma jornada em andamento ou uma entrada registrada.';
    END IF;
    v_shift := public.kairopont_infer_employee_schedule(v_schedule, v_hora);
    INSERT INTO public.registros_ponto (id, funcionario_id, data, entrada, turno_trabalhado)
    VALUES (COALESCE(p_expected_id, pg_catalog.gen_random_uuid()), p_funcionario_id, v_data, v_hora,
      CASE WHEN v_tipo_contrato = 'pj' THEN NULL ELSE v_shift END)
    RETURNING id INTO v_record.id;
    RETURN v_record.id;
  END IF;

  SELECT * INTO v_record FROM public.registros_ponto
  WHERE funcionario_id = p_funcionario_id AND data = v_data AND entrada IS NOT NULL AND saida IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO v_record FROM public.registros_ponto
    WHERE funcionario_id = p_funcionario_id AND data = v_data - 1 AND entrada IS NOT NULL AND saida IS NULL
      AND (COALESCE(tipo_contrato, v_tipo_contrato) = 'pj' OR turno_trabalhado = 'turno3') FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Não há jornada aberta para registrar este ponto.'; END IF;

  v_tipo_contrato := COALESCE(v_record.tipo_contrato, v_tipo_contrato);
  v_start := v_record.data + v_record.entrada;
  IF p_expected_id IS NOT NULL AND (p_expected_id <> v_record.id OR v_now < v_start OR EXISTS (
    SELECT 1 FROM public.registros_ponto AS later
    WHERE later.funcionario_id = p_funcionario_id
      AND (later.data + later.entrada) > v_start AND (later.data + later.entrada) <= v_now
  )) THEN
    RAISE EXCEPTION 'A jornada mudou. Confira a marcação com a administração.';
  END IF;
  v_has_fixed_lunch := v_tipo_contrato = 'clt'
    AND extract(isodow FROM v_record.data) BETWEEN 1 AND 5
    AND v_record.turno_trabalhado IN ('turno1', 'turno2', 'turno3');
  CASE p_tipo
    WHEN 'saida_almoco' THEN
      IF v_has_fixed_lunch THEN RAISE EXCEPTION 'Esta jornada usa o almoço fixo.'; END IF;
      IF v_record.saida_almoco IS NOT NULL OR v_record.retorno_almoco IS NOT NULL THEN RAISE EXCEPTION 'A pausa já foi registrada.'; END IF;
      IF v_now <= v_start THEN RAISE EXCEPTION 'A saída para almoço precisa ocorrer depois da entrada.'; END IF;
      UPDATE public.registros_ponto SET saida_almoco = v_hora WHERE id = v_record.id;
    WHEN 'retorno_almoco' THEN
      IF v_has_fixed_lunch OR v_record.saida_almoco IS NULL OR v_record.retorno_almoco IS NOT NULL THEN
        RAISE EXCEPTION 'Sequência de ponto inválida para o retorno do almoço.';
      END IF;
      v_lunch_start := v_record.data + v_record.saida_almoco;
      IF v_lunch_start < v_start THEN v_lunch_start := v_lunch_start + interval '1 day'; END IF;
      IF v_tipo_contrato = 'pj' AND v_now <= v_lunch_start THEN
        RAISE EXCEPTION 'O retorno do almoço precisa ocorrer depois da saída para almoço.';
      ELSIF v_tipo_contrato = 'clt' AND v_now < v_lunch_start + interval '1 hour' THEN
        RAISE EXCEPTION 'A pausa de almoço deve durar pelo menos 1 hora.';
      END IF;
      UPDATE public.registros_ponto SET retorno_almoco = v_hora WHERE id = v_record.id;
    WHEN 'saida' THEN
      IF NOT v_has_fixed_lunch THEN
        IF v_record.saida_almoco IS NULL AND v_record.retorno_almoco IS NOT NULL THEN RAISE EXCEPTION 'O retorno do almoço não pode existir sem a saída correspondente.'; END IF;
        IF v_record.saida_almoco IS NOT NULL AND v_record.retorno_almoco IS NULL THEN
          IF v_tipo_contrato = 'clt' THEN RAISE EXCEPTION 'Registre o retorno do almoço após completar 1 hora de pausa.'; END IF;
          RAISE EXCEPTION 'Registre o retorno do almoço antes da saída final.';
        END IF;
        IF v_record.saida_almoco IS NOT NULL THEN
          v_lunch_start := v_record.data + v_record.saida_almoco;
          IF v_lunch_start < v_start THEN v_lunch_start := v_lunch_start + interval '1 day'; END IF;
          v_lunch_return := v_record.data + v_record.retorno_almoco;
          IF v_lunch_return < v_lunch_start THEN v_lunch_return := v_lunch_return + interval '1 day'; END IF;
          IF v_tipo_contrato = 'clt' AND v_lunch_return < v_lunch_start + interval '1 hour' THEN
            RAISE EXCEPTION 'A pausa de almoço deve durar pelo menos 1 hora.';
          ELSIF v_tipo_contrato = 'pj' AND v_now <= v_lunch_return THEN
            RAISE EXCEPTION 'A saída final precisa ocorrer depois do retorno do almoço.';
          END IF;
        ELSIF v_tipo_contrato = 'clt' AND v_now > v_start + interval '6 hours' THEN
          RAISE EXCEPTION 'Jornadas acima de 6 horas exigem uma pausa de almoço de 1 hora.';
        END IF;
      END IF;
      IF v_record.saida IS NOT NULL THEN RAISE EXCEPTION 'Saída já registrada.'; END IF;
      UPDATE public.registros_ponto SET saida = v_hora, saida_data = v_data WHERE id = v_record.id;
  END CASE;
  RETURN v_record.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_edit_punch_record(
  p_record_id uuid,
  p_entrada time,
  p_saida_almoco time,
  p_retorno_almoco time,
  p_saida time,
  p_saida_data date
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_record public.registros_ponto%ROWTYPE;
  v_admin_id uuid;
  v_turno text;
  v_is_pj boolean;
  v_weekday integer;
  v_has_fixed_lunch boolean;
  v_requires_fixed_lunch_marks boolean;
  v_work_start timestamp without time zone;
  v_lunch_start timestamp without time zone;
  v_lunch_return timestamp without time zone;
  v_work_end timestamp without time zone;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_admin_id FROM public.funcionarios
  WHERE auth_id = auth.uid() AND role = 'admin' AND ativo = true;
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Administrador ativo não encontrado.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_record FROM public.registros_ponto WHERE id = p_record_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registro de ponto não encontrado.'; END IF;
  IF v_record.created_at IS NULL OR pg_catalog.clock_timestamp() >= v_record.created_at + interval '4 days' THEN
    RAISE EXCEPTION 'Prazo expirado. Este registro está bloqueado para alterações.' USING ERRCODE = '42501';
  END IF;
  IF p_entrada IS NULL THEN RAISE EXCEPTION 'A entrada precisa ter um horário.'; END IF;

  SELECT COALESCE(v_record.tipo_contrato, f.tipo_contrato) = 'pj' INTO v_is_pj
  FROM public.funcionarios f WHERE f.id = v_record.funcionario_id;
  v_turno := CASE WHEN NOT v_is_pj THEN public.kairopont_infer_shift(p_entrada) END;
  v_weekday := extract(isodow FROM v_record.data)::integer;
  v_has_fixed_lunch := NOT v_is_pj AND v_weekday BETWEEN 1 AND 5 AND v_turno IN ('turno1', 'turno2', 'turno3');
  v_requires_fixed_lunch_marks := NOT v_is_pj AND v_weekday BETWEEN 1 AND 5 AND v_turno IN ('turno1', 'turno2');
  v_work_start := v_record.data + p_entrada;

  IF (p_saida_almoco IS NULL) <> (p_retorno_almoco IS NULL) THEN
    RAISE EXCEPTION 'Preencha os dois horários de almoço ou deixe ambos vazios.';
  END IF;
  IF v_requires_fixed_lunch_marks AND p_saida_almoco IS NULL THEN
    RAISE EXCEPTION 'Para este turno em dia útil, informe saída e retorno do almoço.';
  END IF;

  IF p_saida_almoco IS NOT NULL THEN
    v_lunch_start := v_record.data + p_saida_almoco;
    IF v_lunch_start < v_work_start THEN v_lunch_start := v_lunch_start + interval '1 day'; END IF;
    v_lunch_return := v_record.data + p_retorno_almoco;
    IF v_lunch_return < v_lunch_start OR (NOT v_is_pj AND v_lunch_return = v_lunch_start) THEN
      v_lunch_return := v_lunch_return + interval '1 day';
    END IF;
    IF v_is_pj AND v_lunch_return <= v_lunch_start THEN
      RAISE EXCEPTION 'O retorno do almoço precisa ocorrer depois da saída para almoço.';
    END IF;
    IF v_lunch_start <= v_work_start THEN
      RAISE EXCEPTION 'A saída para almoço precisa ocorrer depois da entrada.';
    END IF;
    IF NOT v_is_pj AND NOT v_has_fixed_lunch THEN
      IF v_lunch_return < v_lunch_start + interval '1 hour' THEN
        RAISE EXCEPTION 'A pausa de almoço deve durar pelo menos 1 hora.';
      END IF;
    END IF;
  END IF;

  IF p_saida IS NULL THEN
    IF p_saida_data IS NOT NULL THEN
      RAISE EXCEPTION 'Informe a data da saída somente quando houver horário de saída.';
    END IF;
  ELSE
    IF p_saida_data IS NULL THEN RAISE EXCEPTION 'Informe a data da saída.'; END IF;
    IF v_is_pj THEN
      IF p_saida_data NOT BETWEEN v_record.data AND v_record.data + 1
        OR p_saida_data + p_saida <= v_work_start THEN
        RAISE EXCEPTION 'Confira a data e a ordem do horário de saída.';
      END IF;
    ELSIF v_turno = 'turno3' AND p_saida < p_entrada THEN
      IF p_saida_data IS DISTINCT FROM (v_record.data + 1) THEN
        RAISE EXCEPTION 'A saída antes da entrada no relógio deve ser registrada no dia seguinte.';
      END IF;
    ELSIF p_saida_data IS DISTINCT FROM v_record.data OR p_saida <= p_entrada THEN
      RAISE EXCEPTION 'Confira a data e a ordem do horário de saída.';
    END IF;

    v_work_end := p_saida_data + p_saida;
    IF p_saida_almoco IS NOT NULL AND v_lunch_return >= v_work_end THEN
      RAISE EXCEPTION 'O retorno do almoço precisa ocorrer antes da saída final.';
    END IF;
    IF NOT v_is_pj AND NOT v_has_fixed_lunch AND p_saida_almoco IS NULL
      AND v_work_end > v_work_start + interval '6 hours' THEN
      RAISE EXCEPTION 'Jornadas acima de 6 horas exigem uma pausa de almoço de 1 hora.';
    END IF;
  END IF;

  UPDATE public.registros_ponto
  SET entrada = p_entrada,
      saida_almoco = p_saida_almoco,
      retorno_almoco = p_retorno_almoco,
      saida = p_saida,
      saida_data = p_saida_data,
      turno_trabalhado = v_turno
  WHERE id = p_record_id;

  INSERT INTO public.auditoria (admin_id, acao, alvo_id, detalhes)
  VALUES (
    v_admin_id,
    'editar_registro_ponto',
    v_record.funcionario_id,
    jsonb_build_object(
      'registro_id', p_record_id,
      'antes', jsonb_build_object('entrada', v_record.entrada, 'saida_almoco', v_record.saida_almoco, 'retorno_almoco', v_record.retorno_almoco, 'saida', v_record.saida, 'saida_data', v_record.saida_data, 'turno_trabalhado', v_record.turno_trabalhado),
      'depois', jsonb_build_object('entrada', p_entrada, 'saida_almoco', p_saida_almoco, 'retorno_almoco', p_retorno_almoco, 'saida', p_saida, 'saida_data', p_saida_data, 'turno_trabalhado', v_turno)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_apply_historical_punch(
  p_record_id uuid,
  p_funcionario_id uuid,
  p_data date,
  p_entrada time,
  p_saida_almoco time,
  p_retorno_almoco time,
  p_saida time,
  p_saida_data date,
  p_motivo text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid;
  v_record public.registros_ponto%ROWTYPE;
  v_schedule jsonb;
  v_is_pj boolean;
  v_shift text;
  v_result_id uuid;
  v_lunch_start timestamp without time zone;
  v_lunch_return timestamp without time zone;
  v_work_start timestamp without time zone;
  v_work_end timestamp without time zone;
  v_action text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Operação restrita a administradores.' USING ERRCODE = '42501'; END IF;
  SELECT id INTO v_admin_id FROM public.funcionarios
  WHERE auth_id = auth.uid() AND role = 'admin' AND ativo = true;
  IF v_admin_id IS NULL THEN RAISE EXCEPTION 'Administrador ativo não encontrado.' USING ERRCODE = '42501'; END IF;
  IF p_funcionario_id IS NULL OR p_data IS NULL OR p_entrada IS NULL
    OR pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_motivo, ''))) < 10 THEN
    RAISE EXCEPTION 'Informe funcionário, data, entrada e um motivo com pelo menos 10 caracteres.';
  END IF;
  SELECT f.escala_trabalho, COALESCE(history.tipo_contrato, f.tipo_contrato) = 'pj'
  INTO v_schedule, v_is_pj
  FROM public.funcionarios f
  LEFT JOIN LATERAL (
    SELECT h.tipo_contrato FROM private.punch_contract_history h
    WHERE h.funcionario_id = f.id AND h.vigente_desde <= (p_data + p_entrada) AT TIME ZONE 'America/Sao_Paulo'
    ORDER BY h.vigente_desde DESC LIMIT 1
  ) history ON true
  WHERE f.id = p_funcionario_id AND f.ativo = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário ativo não encontrado.'; END IF;
  IF p_record_id IS NOT NULL THEN
    SELECT * INTO v_record FROM public.registros_ponto WHERE id = p_record_id AND funcionario_id = p_funcionario_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Registro de ponto não encontrado para este funcionário.'; END IF;
    IF v_record.data IS DISTINCT FROM p_data THEN RAISE EXCEPTION 'A data do registro não pode ser alterada.'; END IF;
    v_is_pj := COALESCE(v_record.tipo_contrato = 'pj', v_is_pj);
  END IF;
  v_shift := CASE WHEN NOT v_is_pj THEN public.kairopont_infer_employee_schedule(v_schedule, p_entrada) END;
  IF (p_saida_almoco IS NULL) <> (p_retorno_almoco IS NULL) THEN RAISE EXCEPTION 'Preencha os dois horários de almoço ou deixe ambos vazios.'; END IF;
  v_work_start := p_data + p_entrada;
  IF p_saida_almoco IS NOT NULL THEN
    v_lunch_start := p_data + p_saida_almoco;
    IF v_lunch_start < v_work_start OR (NOT v_is_pj AND v_lunch_start = v_work_start) THEN
      v_lunch_start := v_lunch_start + interval '1 day';
    END IF;
    v_lunch_return := p_data + p_retorno_almoco;
    IF v_lunch_return < v_lunch_start OR (NOT v_is_pj AND v_lunch_return = v_lunch_start) THEN
      v_lunch_return := v_lunch_return + interval '1 day';
    END IF;
    IF v_is_pj AND (v_lunch_start <= v_work_start OR v_lunch_return <= v_lunch_start) THEN
      RAISE EXCEPTION 'Confira a ordem dos horários do almoço.';
    ELSIF NOT v_is_pj AND (v_lunch_start <= v_work_start OR v_lunch_return < v_lunch_start + interval '1 hour') THEN
      RAISE EXCEPTION 'Confira os horários e a duração mínima de uma hora do almoço.';
    END IF;
  END IF;
  IF p_saida IS NULL THEN
    IF p_saida_data IS NOT NULL THEN RAISE EXCEPTION 'Informe a data da saída somente quando houver horário de saída.'; END IF;
  ELSE
    IF p_saida_data IS NULL OR p_saida_data NOT BETWEEN p_data AND p_data + 1 THEN RAISE EXCEPTION 'Confira a data da saída.'; END IF;
    v_work_end := p_saida_data + p_saida;
    IF v_work_end <= v_work_start THEN RAISE EXCEPTION 'A saída deve ocorrer depois da entrada.'; END IF;
    IF p_saida_almoco IS NOT NULL AND v_lunch_return >= v_work_end THEN RAISE EXCEPTION 'O retorno do almoço precisa ocorrer antes da saída.'; END IF;
  END IF;

  PERFORM pg_catalog.set_config('kairopont.allow_historical_punch_edit', 'on', true);
  IF p_record_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.registros_ponto WHERE funcionario_id = p_funcionario_id AND data = p_data) THEN
      RAISE EXCEPTION 'Já existe um registro para este funcionário e data.';
    END IF;
    INSERT INTO public.registros_ponto (funcionario_id, data, entrada, saida_almoco, retorno_almoco, saida, saida_data, turno_trabalhado)
    VALUES (p_funcionario_id, p_data, p_entrada, p_saida_almoco, p_retorno_almoco, p_saida, p_saida_data, v_shift)
    RETURNING id INTO v_result_id;
    v_action := 'criar_registro_historico';
    INSERT INTO public.auditoria (admin_id, acao, alvo_id, detalhes)
    VALUES (v_admin_id, v_action, p_funcionario_id, jsonb_build_object(
      'registro_id', v_result_id, 'motivo', pg_catalog.btrim(p_motivo),
      'depois', jsonb_build_object('data', p_data, 'entrada', p_entrada, 'saida_almoco', p_saida_almoco,
        'retorno_almoco', p_retorno_almoco, 'saida', p_saida, 'saida_data', p_saida_data, 'horario', v_shift)));
  ELSE
    UPDATE public.registros_ponto
    SET entrada = p_entrada, saida_almoco = p_saida_almoco, retorno_almoco = p_retorno_almoco,
      saida = p_saida, saida_data = p_saida_data, turno_trabalhado = v_shift
    WHERE id = p_record_id;
    v_result_id := p_record_id;
    v_action := 'editar_registro_historico';
    INSERT INTO public.auditoria (admin_id, acao, alvo_id, detalhes)
    VALUES (v_admin_id, v_action, p_funcionario_id, jsonb_build_object(
      'registro_id', p_record_id, 'motivo', pg_catalog.btrim(p_motivo),
      'antes', jsonb_build_object('entrada', v_record.entrada, 'saida_almoco', v_record.saida_almoco,
        'retorno_almoco', v_record.retorno_almoco, 'saida', v_record.saida, 'saida_data', v_record.saida_data,
        'horario', v_record.turno_trabalhado),
      'depois', jsonb_build_object('entrada', p_entrada, 'saida_almoco', p_saida_almoco,
        'retorno_almoco', p_retorno_almoco, 'saida', p_saida, 'saida_data', p_saida_data, 'horario', v_shift)));
  END IF;
  RETURN v_result_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.registrar_ponto(p_funcionario_id uuid, p_tipo text, p_localizacao jsonb, p_captura_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_today date := (pg_catalog.timezone('America/Sao_Paulo', pg_catalog.now()))::date;
  v_contract text;
  v_record_id uuid;
  v_location jsonb;
BEGIN
  SELECT tipo_contrato INTO v_contract FROM public.funcionarios
  WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo = true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;

  IF p_tipo IN ('entrada', 'saida') THEN
    IF p_captura_id IS NOT NULL THEN
      v_location := pg_catalog.jsonb_build_object(
        'status', 'not_collected', 'recorded_at', pg_catalog.clock_timestamp(), 'captura_id', p_captura_id);
    ELSE
      v_location := private.normalize_punch_location(p_localizacao, pg_catalog.now());
    END IF;
  END IF;

  IF p_tipo = 'saida' THEN
    SELECT id INTO v_record_id FROM public.registros_ponto
    WHERE funcionario_id = p_funcionario_id AND data = v_today AND entrada IS NOT NULL AND saida IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      SELECT id INTO v_record_id FROM public.registros_ponto
      WHERE funcionario_id = p_funcionario_id AND data = v_today - 1 AND entrada IS NOT NULL AND saida IS NULL
        AND (COALESCE(tipo_contrato, v_contract) = 'pj' OR turno_trabalhado = 'turno3') FOR UPDATE;
    END IF;
  END IF;

  PERFORM public.registrar_ponto(p_funcionario_id, p_tipo);
  IF p_tipo = 'entrada' THEN
    UPDATE public.registros_ponto SET entrada_localizacao = v_location
    WHERE funcionario_id = p_funcionario_id AND data = v_today RETURNING id INTO v_record_id;
  ELSIF p_tipo = 'saida' THEN
    UPDATE public.registros_ponto SET saida_localizacao = v_location WHERE id = v_record_id;
  END IF;
  RETURN v_record_id;
END;
$$;
