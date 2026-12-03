import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import Layout from './components/Layout';
import LoadError from './components/LoadError';
import { Spinner } from './components/ui';
import PageMetadata from './components/PageMetadata';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const AdminMfa = lazy(() => import('./components/AdminMfa'));
const PunchPage = lazy(() => import('./pages/PunchPage'));
const HistoryPage = lazy(() => import('./pages/HistoryPage'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const VacationsPage = lazy(() => import('./pages/VacationsPage'));
const RecoverPasswordPage = lazy(() => import('./pages/RecoverPasswordPage'));
const SetPasswordPage = lazy(() => import('./pages/SetPasswordPage'));
const LegalPage = lazy(() => import('./pages/LegalPage'));
const MarketingPage = lazy(() => import('./pages/MarketingPage'));
const SupportPage = lazy(() => import('./pages/SupportPage'));
const AdminSupport = lazy(() => import('./pages/admin/AdminSupport'));
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const AdminEmployees = lazy(() => import('./pages/admin/AdminEmployees'));
const AdminPjContracts = lazy(() => import('./pages/admin/AdminPjContracts'));
const AdminPjLunchRequests = lazy(() => import('./pages/admin/AdminPjLunchRequests'));
const AdminCalendar = lazy(() => import('./pages/admin/AdminCalendar'));
const AdminAudit = lazy(() => import('./pages/admin/AdminAudit'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ContactPage = lazy(() => import('./pages/ContactPage'));
const CookiesPage = lazy(() => import('./pages/CookiesPage'));
const LicensesPage = lazy(() => import('./pages/LicensesPage'));
const SupportConfirmationPage = lazy(() => import('./pages/SupportConfirmationPage'));

function SessionLoadError({ onRetry }) {
  return (
    <main className="public-state-page">
      <h1>Não foi possível restaurar sua sessão</h1>
      <LoadError message="Confira sua conexão e tente novamente para continuar." onRetry={onRetry} />
    </main>
  );
}

function ProfileLoadError() {
  const { refreshProfile, signOut } = useAuth();
  return (
    <main className="public-state-page">
      <h1>Não foi possível carregar seu cadastro</h1>
      <p>Tente novamente ou entre em contato com o suporte.</p>
      <div className="public-state-actions">
        <button className="btn btn-primary" onClick={refreshProfile}>Tentar novamente</button>
        <button className="btn btn-secondary" onClick={() => signOut().catch(() => {})}>Sair</button>
      </div>
    </main>
  );
}

// This controls presentation only. Database and Edge Functions enforce AAL2.
function hasSecondFactor(session) {
  try {
    const payload = session.access_token.split('.')[1];
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).aal === 'aal2';
  } catch {
    return false;
  }
}

function PrivateRoute({ children, requireAdmin = false, requireSupport = false, requireClt = false, allowOfflinePunch = false }) {
  const { session, profile, loading, sessionUnavailable, restoreSession, signOut, offlinePunchProfile } = useAuth();
  const location = useLocation();

  if (allowOfflinePunch && offlinePunchProfile) {
    return <Layout offlineProfile={offlinePunchProfile}>{children}</Layout>;
  }

  if (loading) {
    return <div className="flex flex-center" style={{ minHeight: '100vh' }}><Spinner size="lg" /></div>;
  }

  if (sessionUnavailable) return <SessionLoadError onRetry={restoreSession} />;

  if (!session) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (!profile) return <ProfileLoadError />;

  if (profile?.ativo === false) {
    return (
      <div className="login-page">
        <section className="card" style={{ maxWidth: 480, margin: 'auto' }}>
          <h1 className="card-title">Acesso desativado</h1>
          <p className="text-muted">Esta conta está inativa. Fale com a equipe administrativa se precisar de ajuda.</p>
          <button className="btn btn-primary" onClick={() => signOut().catch(() => {})}>Sair da conta</button>
        </section>
      </div>
    );
  }

  if (requireAdmin && profile?.role !== 'admin') {
    return <Navigate to="/ponto" replace />;
  }

  if (requireSupport && profile?.suporte !== true) {
    return <Navigate to={profile?.role === 'admin' ? '/admin' : '/ponto'} replace />;
  }

  if (requireClt && profile?.role !== 'admin' && profile?.tipo_contrato !== 'clt') {
    return <Navigate to="/ponto" replace />;
  }

  if (profile.role === 'admin' && !hasSecondFactor(session)) {
    return <AdminMfa key={session.user.id} onSignOut={signOut} />;
  }

  return <Layout>{children}</Layout>;
}

function PublicRoute({ children, loginForm = false }) {
  const { session, profile, loading, validatingLogin, sessionUnavailable, restoreSession, offlinePunchProfile } = useAuth();

  if (loginForm && validatingLogin) return children;
  if (offlinePunchProfile) return <Navigate to="/ponto" replace />;
  if (loading) {
    return <div className="flex flex-center" style={{ minHeight: '100vh' }}><Spinner size="lg" /></div>;
  }
  if (sessionUnavailable) return <SessionLoadError onRetry={restoreSession} />;

  if (session) {
    if (!profile) return <ProfileLoadError />;
    return <Navigate to={profile.role === 'admin' ? '/admin' : '/ponto'} replace />;
  }

  return children;
}

export default function App() {
  const { passwordRecoveryPending } = useAuth();
  const location = useLocation();

  if (passwordRecoveryPending && !['/definir-senha', '/privacidade', '/termos', '/cookies', '/contato', '/licencas', '/suporte'].includes(location.pathname.replace(/\/+$/, ''))) {
    return <Navigate to="/definir-senha" replace />;
  }

  return (
    <><PageMetadata /><Suspense fallback={<div className="flex flex-center" style={{ minHeight: '100vh' }}><Spinner size="lg" /></div>}>
      <Routes>
        <Route path="/" element={<PublicRoute><MarketingPage /></PublicRoute>} />
        <Route path="/suporte" element={<SupportPage />} />
        <Route path="/suporte/confirmacao" element={<SupportConfirmationPage />} />
        <Route path="/contato" element={<ContactPage />} />
        <Route path="/cookies" element={<CookiesPage />} />
        <Route path="/licencas" element={<LicensesPage />} />
        <Route path="/privacidade" element={<LegalPage type="privacy" />} />
        <Route path="/termos" element={<LegalPage type="terms" />} />
        <Route path="/login" element={<PublicRoute loginForm><LoginPage /></PublicRoute>} />
        <Route path="/recuperar-senha" element={<RecoverPasswordPage />} />
        <Route path="/definir-senha" element={<SetPasswordPage />} />

        {/* Rotas de Funcionário */}
        <Route path="/ponto" element={<PrivateRoute allowOfflinePunch><PunchPage /></PrivateRoute>} />
        <Route path="/historico" element={<PrivateRoute><HistoryPage /></PrivateRoute>} />
        <Route path="/documentos" element={<PrivateRoute requireClt><DocumentsPage /></PrivateRoute>} />
        <Route path="/perfil" element={<PrivateRoute><ProfilePage /></PrivateRoute>} />
        <Route path="/ferias" element={<PrivateRoute requireClt><VacationsPage /></PrivateRoute>} />

        {/* Rotas de Administração */}
        <Route path="/admin" element={<PrivateRoute requireAdmin><AdminDashboard /></PrivateRoute>} />
        <Route path="/admin/funcionarios" element={<PrivateRoute requireAdmin><AdminEmployees /></PrivateRoute>} />
        <Route path="/admin/contratos-pj" element={<PrivateRoute requireAdmin><AdminPjContracts /></PrivateRoute>} />
        <Route path="/admin/almoco-pj" element={<PrivateRoute requireAdmin><AdminPjLunchRequests /></PrivateRoute>} />
        <Route path="/admin/calendario" element={<PrivateRoute requireAdmin><AdminCalendar /></PrivateRoute>} />
        <Route path="/admin/auditoria" element={<PrivateRoute requireAdmin><AdminAudit /></PrivateRoute>} />
        <Route path="/admin/suporte" element={<PrivateRoute requireSupport><AdminSupport /></PrivateRoute>} />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense></>
  );
}
