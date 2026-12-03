CREATE OR REPLACE FUNCTION public.admin_edit_punch_boundaries(p_record_id uuid, p_changes jsonb, p_observacao text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores ativos.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.admin_edit_punch_boundaries(p_record_id, p_changes, p_observacao);
END;
$$;

CREATE OR REPLACE FUNCTION public.salvar_contrato_pj(
  p_id uuid, p_versao integer, p_nome text, p_referencia text, p_descricao text, p_prazo date, p_participantes uuid[]
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores ativos.' USING ERRCODE = '42501';
  END IF;
  RETURN private.salvar_contrato_pj(p_id, p_versao, p_nome, p_referencia, p_descricao, p_prazo, p_participantes);
END;
$$;

CREATE OR REPLACE FUNCTION public.decidir_solicitacao_almoco_pj(p_registro_id uuid, p_aprovar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores ativos.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.decidir_solicitacao_almoco_pj(p_registro_id, p_aprovar);
END;
$$;
