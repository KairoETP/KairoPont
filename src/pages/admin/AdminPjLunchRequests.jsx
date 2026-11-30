import { useEffect, useState } from 'react';
import LoadError from '../../components/LoadError';
import { ConfirmDialog, EmptyState, Spinner } from '../../components/ui';
import { useToast } from '../../contexts/ToastContext';
import { fetchAllRows, supabase } from '../../lib/supabase';
import { formatDate, formatPunchExitDate, formatTime } from '../../lib/utils';

export default function AdminPjLunchRequests() {
  const toast = useToast();
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [decision, setDecision] = useState(null);
  const [deciding, setDeciding] = useState(false);

  const refresh = () => {
    setLoading(true);
    setLoadError(false);
    setAttempt((current) => current + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const rows = await fetchAllRows(() => supabase.from('solicitacoes_almoco_pj')
          .select('registro_id, registros_ponto!inner(data,entrada,saida,saida_data,situacao_almoco_pj,funcionarios(nome)), justificativa')
          .eq('registros_ponto.situacao_almoco_pj', 'pendente')
          .order('created_at').order('registro_id').abortSignal(controller.signal));
        if (!controller.signal.aborted) setRequests(rows);
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [attempt]);

  const decide = async ({ request, approve }) => {
    setDeciding(true);
    try {
      const { error } = await supabase.rpc('decidir_solicitacao_almoco_pj', {
        p_registro_id: request.registro_id,
        p_aprovar: approve,
      });
      if (error) throw error;
      toast.success(approve ? 'Dispensa do desconto de almoço aprovada.' : 'Pedido recusado. O desconto foi mantido.');
    } catch (error) {
      toast.error(error.message || 'Não foi possível registrar a decisão.');
    } finally {
      setDeciding(false);
      refresh();
    }
  };

  return (
    <div>
      <header className="page-header">
        <div className="page-header-left">
          <h2 className="page-title">Pedidos de almoço PJ</h2>
          <p className="page-subtitle">Analise os pedidos de dispensa do desconto de almoço.</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" disabled={loading || deciding} onClick={refresh}>Atualizar</button>
      </header>

      {loading ? <div className="flex flex-center"><Spinner /></div>
        : loadError ? <LoadError message="Não foi possível carregar os pedidos de almoço." onRetry={refresh} />
          : requests.length === 0 ? <EmptyState title="Nenhum pedido pendente" />
            : <div className="pj-lunch-queue" aria-busy={deciding}>
              {requests.map((request) => {
                const punch = request.registros_ponto;
                return (
                  <article key={request.registro_id} className="card">
                    <h3 className="card-title">{punch.funcionarios?.nome || 'Prestador PJ'}</h3>
                    <p className="page-subtitle">{formatDate(punch.data)} · {formatTime(punch.entrada)} a {formatTime(punch.saida)}
                      {punch.saida_data && punch.saida_data !== punch.data && ` (${formatPunchExitDate(punch)})`}</p>
                    <p className="pj-lunch-justification">{request.justificativa}</p>
                    <div className="pj-lunch-actions">
                      <button type="button" className="btn btn-secondary btn-sm" disabled={deciding} onClick={() => setDecision({ request, approve: false })}>Recusar</button>
                      <button type="button" className="btn btn-primary btn-sm" disabled={deciding} onClick={() => setDecision({ request, approve: true })}>Aprovar dispensa</button>
                    </div>
                  </article>
                );
              })}
            </div>}

      {decision && <ConfirmDialog isOpen onClose={() => setDecision(null)} onConfirm={() => decide(decision)}
        title={decision.approve ? 'Aprovar a dispensa do desconto?' : 'Recusar o pedido?'}
        message={decision.approve ? 'O total de horas desta jornada será recalculado.' : 'O desconto de almoço será mantido.'}
        confirmText={decision.approve ? 'Aprovar' : 'Recusar'} danger={!decision.approve} />}
    </div>
  );
}
