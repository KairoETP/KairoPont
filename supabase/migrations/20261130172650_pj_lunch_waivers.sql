ALTER TABLE public.registros_ponto ADD COLUMN situacao_almoco_pj text;
ALTER TABLE public.registros_ponto ADD CONSTRAINT registros_ponto_almoco_pj_check
  CHECK (situacao_almoco_pj IS NULL OR (tipo_contrato IS NOT DISTINCT FROM 'pj'
    AND situacao_almoco_pj IN ('pendente', 'aprovada', 'recusada')));

CREATE TABLE public.solicitacoes_almoco_pj (
  registro_id uuid PRIMARY KEY REFERENCES public.registros_ponto(id) ON DELETE CASCADE,
  marcacao_id uuid NOT NULL,
  justificativa text NOT NULL CHECK (char_length(justificativa) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.solicitacoes_almoco_pj ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.solicitacoes_almoco_pj FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.solicitacoes_almoco_pj TO authenticated;
CREATE POLICY solicitacoes_almoco_pj_admin ON public.solicitacoes_almoco_pj
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

CREATE FUNCTION private.set_pj_lunch_status(p_registro_id uuid, p_situacao text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_edit_flag text := current_setting('kairopont.allow_historical_punch_edit', true);
BEGIN
  -- Review may take longer than the ordinary punch correction window.
  PERFORM pg_catalog.set_config('kairopont.allow_historical_punch_edit', 'on', true);
  UPDATE public.registros_ponto SET situacao_almoco_pj = p_situacao WHERE id = p_registro_id;
  PERFORM pg_catalog.set_config('kairopont.allow_historical_punch_edit', COALESCE(v_edit_flag, 'off'), true);
END;
$$;
REVOKE ALL ON FUNCTION private.set_pj_lunch_status(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.sincronizar_saida_pj_sem_almoco(
  p_funcionario_id uuid, p_marcacao_id uuid, p_jornada_id uuid,
  p_ocorrido_em timestamptz, p_localizacao jsonb, p_justificativa text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reason text := pg_catalog.regexp_replace(p_justificativa, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_punch public.registros_ponto%ROWTYPE;
  v_result jsonb;
BEGIN
  -- Use the same employee lock as the normal sync RPC to serialize retries.
  PERFORM 1 FROM public.funcionarios
  WHERE id = p_funcionario_id AND auth_id = auth.uid() AND ativo IS TRUE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário inválido ou inativo.' USING ERRCODE = '42501'; END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Informe uma justificativa de até 1000 caracteres.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_punch FROM public.registros_ponto
  WHERE id = p_jornada_id AND funcionario_id = p_funcionario_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM private.punch_sync_receipts
    WHERE funcionario_id = p_funcionario_id AND marcacao_id = p_marcacao_id) THEN
    IF v_punch.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.solicitacoes_almoco_pj
      WHERE registro_id = v_punch.id AND marcacao_id = p_marcacao_id AND justificativa = v_reason) THEN
      RAISE EXCEPTION 'Esta marcação já foi sincronizada com outros dados.' USING ERRCODE = '22023';
    END IF;
    RETURN public.sincronizar_marcacao_ponto(p_funcionario_id, p_marcacao_id, 'saida', p_jornada_id, p_ocorrido_em, p_localizacao);
  END IF;

  IF v_punch.tipo_contrato IS DISTINCT FROM 'pj' OR v_punch.saida IS NOT NULL
    OR v_punch.saida_almoco IS NOT NULL OR v_punch.retorno_almoco IS NOT NULL THEN
    RAISE EXCEPTION 'A solicitação exige uma jornada PJ aberta e sem intervalo registrado.' USING ERRCODE = '22023';
  END IF;

  v_result := public.sincronizar_marcacao_ponto(p_funcionario_id, p_marcacao_id, 'saida', p_jornada_id, p_ocorrido_em, p_localizacao);
  INSERT INTO public.solicitacoes_almoco_pj (registro_id, marcacao_id, justificativa)
  VALUES (p_jornada_id, p_marcacao_id, v_reason);
  PERFORM private.set_pj_lunch_status(p_jornada_id, 'pendente');
  RETURN pg_catalog.jsonb_set(v_result, '{registro,situacao_almoco_pj}', '"pendente"'::jsonb);
END;
$$;

CREATE FUNCTION public.decidir_solicitacao_almoco_pj(p_registro_id uuid, p_aprovar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_admin_id uuid;
  v_punch public.registros_ponto%ROWTYPE;
  v_decision text := CASE WHEN p_aprovar THEN 'aprovada' ELSE 'recusada' END;
BEGIN
  SELECT id INTO v_admin_id FROM public.funcionarios
  WHERE auth_id = auth.uid() AND role = 'admin' AND ativo IS TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Operação restrita a administradores.' USING ERRCODE = '42501'; END IF;
  IF p_aprovar IS NULL THEN RAISE EXCEPTION 'Informe uma decisão.' USING ERRCODE = '22023'; END IF;

  SELECT p.* INTO v_punch FROM public.registros_ponto p
  JOIN public.solicitacoes_almoco_pj s ON s.registro_id = p.id
  WHERE p.id = p_registro_id FOR UPDATE OF p;
  IF v_punch.situacao_almoco_pj = v_decision THEN RETURN; END IF;
  IF v_punch.situacao_almoco_pj IS DISTINCT FROM 'pendente' THEN
    RAISE EXCEPTION 'Este pedido já foi analisado ou não está disponível.' USING ERRCODE = '22023';
  END IF;
  IF p_aprovar AND (v_punch.saida IS NULL OR v_punch.saida_almoco IS NOT NULL OR v_punch.retorno_almoco IS NOT NULL) THEN
    RAISE EXCEPTION 'A jornada precisa estar concluída e sem intervalo registrado para conceder a dispensa.' USING ERRCODE = '22023';
  END IF;

  PERFORM private.set_pj_lunch_status(p_registro_id, v_decision);
  INSERT INTO public.auditoria (admin_id, acao, alvo_id, detalhes)
  VALUES (v_admin_id, 'decidir_solicitacao_almoco_pj', v_punch.funcionario_id,
    pg_catalog.jsonb_build_object('registro_id', p_registro_id, 'status', v_decision));
END;
$$;

REVOKE ALL ON FUNCTION public.sincronizar_saida_pj_sem_almoco(uuid, uuid, uuid, timestamptz, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sincronizar_saida_pj_sem_almoco(uuid, uuid, uuid, timestamptz, jsonb, text)
  TO authenticated;
REVOKE ALL ON FUNCTION public.decidir_solicitacao_almoco_pj(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decidir_solicitacao_almoco_pj(uuid, boolean) TO authenticated;
