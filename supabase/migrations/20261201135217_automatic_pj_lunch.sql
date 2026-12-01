-- Jornadas PJ registram apenas entrada e saída. O desconto do almoço é calculado no total de horas.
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
  IF v_tipo_contrato = 'pj' AND p_tipo IN ('saida_almoco', 'retorno_almoco') THEN
    RAISE EXCEPTION 'O almoço da jornada PJ é calculado automaticamente.'
      USING ERRCODE = '22023', DETAIL = 'pj_lunch_is_automatic';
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
      IF v_tipo_contrato = 'clt' AND v_now < v_lunch_start + interval '1 hour' THEN
        RAISE EXCEPTION 'A pausa de almoço deve durar pelo menos 1 hora.';
      END IF;
      UPDATE public.registros_ponto SET retorno_almoco = v_hora WHERE id = v_record.id;
    WHEN 'saida' THEN
      IF NOT v_has_fixed_lunch THEN
        IF v_tipo_contrato = 'clt' THEN
          IF v_record.saida_almoco IS NULL AND v_record.retorno_almoco IS NOT NULL THEN
            RAISE EXCEPTION 'O retorno do almoço não pode existir sem a saída correspondente.';
          ELSIF v_record.saida_almoco IS NOT NULL AND v_record.retorno_almoco IS NULL THEN
            RAISE EXCEPTION 'Registre o retorno do almoço após completar 1 hora de pausa.';
          END IF;
        END IF;
        -- Uma única marcação de almoço PJ anterior à mudança não impede a saída.
        IF v_record.saida_almoco IS NOT NULL AND v_record.retorno_almoco IS NOT NULL THEN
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
