import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

export default function AdminMfa() {
  const [factor, setFactor] = useState(null);
  const [active, setActive] = useState(false);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    supabase.auth.mfa.listFactors().then(({ data, error }) => {
      if (!mounted) return;
      if (error) setStatus('Não foi possível verificar a configuração. Recarregue a página.');
      else {
        const existing = data.totp.find((item) => item.status === 'verified');
        if (existing) { setFactor({ id: existing.id }); setActive(true); }
        setReady(true);
      }
    }).catch(() => { if (mounted) setStatus('Não foi possível verificar a configuração. Recarregue a página.'); });
    return () => { mounted = false; };
  }, []);

  async function enroll() {
    setBusy(true);
    setStatus('');
    try {
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (error || !data?.id || !data.totp?.qr_code) throw new Error();
      setFactor({ id: data.id, qr: data.totp.qr_code });
    } catch { setStatus('Não foi possível iniciar. Tente novamente.'); }
    finally { setBusy(false); }
  }

  async function verify(event) {
    event.preventDefault();
    if (busy || !factor || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    setStatus('');
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      if (error) throw new Error();
      setActive(true);
      setFactor({ id: factor.id });
      setCode('');
      setStatus('Segundo fator verificado nesta sessão.');
    } catch { setStatus('Não foi possível confirmar o código. Confira seu autenticador e tente novamente.'); }
    finally { setBusy(false); }
  }

  return (
    <section className="card" aria-labelledby="admin-mfa-title">
      <div className="card-body">
        <h2 id="admin-mfa-title">Autenticação em duas etapas</h2>
        <p>{active ? 'Autenticador cadastrado.' : 'Cadastre um aplicativo autenticador antes de a proteção se tornar obrigatória.'}</p>
        {ready && !factor && <button type="button" className="btn btn-secondary" disabled={busy} onClick={enroll}>Cadastrar autenticador</button>}
        {factor && (
          <form onSubmit={verify}>
            {factor.qr && (
              <>
                <p>Escaneie o QR Code no seu autenticador. Não compartilhe este código.</p>
                <img src={factor.qr} width={176} height={176} alt="QR Code para configurar seu autenticador" referrerPolicy="no-referrer" />
              </>
            )}
            <label htmlFor="admin-mfa-code">Código de seis dígitos</label>
            <input id="admin-mfa-code" className="form-input" inputMode="numeric" autoComplete="one-time-code" value={code}
              maxLength={6} pattern="[0-9]{6}" onChange={(event) => setCode(event.target.value)} required />
            <button type="submit" className="btn btn-primary" disabled={busy || !/^\d{6}$/.test(code)}>Verificar código</button>
          </form>
        )}
        {status && <p role="status">{status}</p>}
      </div>
    </section>
  );
}
