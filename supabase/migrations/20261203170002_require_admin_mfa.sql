-- The access token's AAL is issued by Supabase Auth after factor verification.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal' = 'aal2', false) AND EXISTS (
    SELECT 1 FROM public.funcionarios
    WHERE auth_id = auth.uid() AND role = 'admin' AND ativo IS TRUE
  );
$$;

-- These RPCs used their own active-admin lookup instead of is_admin().
ALTER FUNCTION public.admin_edit_punch_boundaries(uuid, jsonb, text) SET SCHEMA private;
ALTER FUNCTION public.salvar_contrato_pj(uuid, integer, text, text, text, date, uuid[]) SET SCHEMA private;
ALTER FUNCTION public.decidir_solicitacao_almoco_pj(uuid, boolean) SET SCHEMA private;

REVOKE ALL ON FUNCTION private.admin_edit_punch_boundaries(uuid, jsonb, text),
  private.salvar_contrato_pj(uuid, integer, text, text, text, date, uuid[]),
  private.decidir_solicitacao_almoco_pj(uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_edit_punch_boundaries(p_record_id uuid, p_changes jsonb, p_observacao text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores com autenticação em duas etapas.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.admin_edit_punch_boundaries(p_record_id, p_changes, p_observacao);
END;
$$;

CREATE FUNCTION public.salvar_contrato_pj(
  p_id uuid, p_versao integer, p_nome text, p_referencia text, p_descricao text, p_prazo date, p_participantes uuid[]
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores com autenticação em duas etapas.' USING ERRCODE = '42501';
  END IF;
  RETURN private.salvar_contrato_pj(p_id, p_versao, p_nome, p_referencia, p_descricao, p_prazo, p_participantes);
END;
$$;

CREATE FUNCTION public.decidir_solicitacao_almoco_pj(p_registro_id uuid, p_aprovar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Operação restrita a administradores com autenticação em duas etapas.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.decidir_solicitacao_almoco_pj(p_registro_id, p_aprovar);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_edit_punch_boundaries(uuid, jsonb, text),
  public.salvar_contrato_pj(uuid, integer, text, text, text, date, uuid[]),
  public.decidir_solicitacao_almoco_pj(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_edit_punch_boundaries(uuid, jsonb, text),
  public.salvar_contrato_pj(uuid, integer, text, text, text, date, uuid[]),
  public.decidir_solicitacao_almoco_pj(uuid, boolean) TO authenticated;

-- Administrative reopening requires MFA; assigned PJ staff may still conclude their contracts.
CREATE OR REPLACE FUNCTION public.atualizar_conclusao_contrato_pj(p_id uuid, p_versao integer, p_concluir boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ator public.funcionarios%ROWTYPE;
  v_contrato public.contratos_pj%ROWTYPE;
  v_admin boolean;
BEGIN
  SELECT * INTO v_ator FROM public.funcionarios WHERE auth_id = auth.uid() AND ativo IS TRUE;
  IF NOT FOUND OR p_concluir IS NULL THEN
    RAISE EXCEPTION 'Você não tem acesso a esta operação.' USING ERRCODE = '42501';
  END IF;
  v_admin := public.is_admin();

  SELECT * INTO v_contrato FROM public.contratos_pj WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR (NOT v_admin AND (
    NOT p_concluir OR v_ator.tipo_contrato IS DISTINCT FROM 'pj'
    OR NOT EXISTS (
      SELECT 1 FROM public.contratos_pj_participantes
      WHERE contrato_id = p_id AND funcionario_id = v_ator.id
    )
  )) THEN
    RAISE EXCEPTION 'Você não tem acesso a esta operação.' USING ERRCODE = '42501';
  END IF;

  IF p_concluir = (v_contrato.concluido_em IS NOT NULL) THEN RETURN; END IF;
  IF v_contrato.versao IS DISTINCT FROM p_versao THEN
    RAISE EXCEPTION 'O contrato foi atualizado. Confira os dados e tente novamente.' USING ERRCODE = '40001';
  END IF;

  UPDATE public.contratos_pj
  SET concluido_em = CASE WHEN p_concluir THEN now() END,
    concluido_por = CASE WHEN p_concluir THEN v_ator.id END,
    versao = versao + 1
  WHERE id = p_id;

  INSERT INTO public.auditoria (admin_id, acao, detalhes, created_at)
  VALUES (
    CASE WHEN v_admin THEN v_ator.id END,
    CASE WHEN p_concluir THEN 'concluir_contrato_pj' ELSE 'reabrir_contrato_pj' END,
    pg_catalog.jsonb_build_object('contrato_id', p_id, 'contrato', v_contrato.nome,
      'ator_id', v_ator.id, 'ator_nome', v_ator.nome), now()
  );
END;
$$;
