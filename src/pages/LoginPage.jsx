import { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Spinner } from '../components/ui';
import InstallAppButton from '../components/InstallAppButton';
import { Link } from 'react-router-dom';
import LegalLinks from '../components/LegalLinks';

export default function LoginPage() {
  const { signInWithEmail, validatingLogin: loading } = useAuth();
  const toast = useToast();
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [contractType, setContractType] = useState('clt');

  const handleLogin = async (event) => {
    event.preventDefault();
    try {
      if (!loginEmail || !loginPassword) {
        toast.warning('Preencha todos os campos.');
        return;
      }
      const { profile, requiredContract } = await signInWithEmail(loginEmail.trim().toLowerCase(), loginPassword, contractType);
      if (!profile) {
        toast.error('Não encontramos um cadastro de funcionário para esta conta.');
        return;
      }
      if (requiredContract) {
        toast.warning(`Esta conta está cadastrada como ${requiredContract === 'pj' ? 'PJ' : 'CLT'}. Selecione esse tipo de vínculo para entrar.`);
        return;
      }
      toast.success('Login realizado com sucesso!');
    } catch (error) {
      const invalidCredentials = error.code === 'invalid_credentials' || /invalid login credentials/i.test(error.message || '');
      toast.error(invalidCredentials ? 'E-mail ou senha incorretos. Confira os dados e tente novamente.' : 'Não foi possível entrar. Confira sua conexão e tente novamente.');
    }
  };

  return (
    <div className="login-page">
      <div className="login-brand">
        <div className="login-brand-content">
          <div className="brand-lockup">
            <img src={`${import.meta.env.BASE_URL}assets/brand/web/mark-96.webp`} width="42" height="42" alt="" />
            <span><strong>KairoPont</strong><small>Controle de ponto</small></span>
          </div>

          <InstallAppButton />
        </div>
      </div>
      <div className="login-form-container">
        <div className="login-form">
          <h1>Entrar</h1>

          <form onSubmit={handleLogin}>
            <div className="form-group login-contract-type">
              <span className="form-label">Tipo de vínculo</span>
              <div className="login-contract-options" role="group" aria-label="Tipo de vínculo">
                <button type="button" className={contractType === 'clt' ? 'active' : ''} aria-pressed={contractType === 'clt'} onClick={() => setContractType('clt')} disabled={loading}>CLT</button>
                <button type="button" className={contractType === 'pj' ? 'active' : ''} aria-pressed={contractType === 'pj'} onClick={() => setContractType('pj')} disabled={loading}>PJ</button>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="login-email">E-mail corporativo</label>
              <input id="login-email" type="email" required className="form-input" placeholder="seu.nome@kairoautomacoes.com.br" value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)} disabled={loading} autoComplete="username" />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="login-password">Senha</label>
              <input id="login-password" type="password" required className="form-input" placeholder="Sua senha" value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} disabled={loading} autoComplete="current-password" />
              <Link className="password-recovery-link" to="/recuperar-senha">Esqueci minha senha</Link>
            </div>
            <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={loading}>{loading ? <Spinner /> : 'Entrar'}</button>
          </form>
          <p className="login-subtitle" style={{ marginTop: 24 }}>Sem acesso? Solicite um convite ao administrador.</p>
          <LegalLinks className="login-legal-links" />
        </div>
      </div>
    </div>
  );
}
