import { createContext, useContext, useState, useEffect, useRef } from 'react';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { punchAccountKey, readOfflinePunchProfile, rememberOfflinePunchProfile, subscribeToPunchQueue, syncPunchQueue } from '../lib/offlinePunches';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [cachedPunchProfile, setCachedPunchProfile] = useState(readOfflinePunchProfile);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [validatingLogin, setValidatingLogin] = useState(false);
  const [passwordRecoveryPending, setPasswordRecoveryPending] = useState(false);
  const authUserId = useRef(null);
  const authEventId = useRef(0);
  const profileRequestId = useRef(0);
  const wasOffline = useRef(!navigator.onLine);

  useEffect(() => {
    let pending;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      authEventId.current += 1;
      window.clearTimeout(pending);
      if (event === 'PASSWORD_RECOVERY') setPasswordRecoveryPending(true);
      if (event === 'SIGNED_OUT') {
        setPasswordRecoveryPending(false);
        saveOfflineProfile(null);
      }

      // Supabase also emits a null initial session when a token refresh fails temporarily.
      // Read the actual result after the auth callback has returned.
      if (event === 'INITIAL_SESSION' && !nextSession && navigator.onLine) {
        pending = window.setTimeout(restoreSession, 0);
        return;
      }

      const userId = applySession(nextSession);
      if (userId && navigator.onLine) {
        const requestId = ++profileRequestId.current;
        pending = window.setTimeout(() => fetchProfile(userId, requestId), 0);
      }
    });

    return () => {
      window.clearTimeout(pending);
      authEventId.current += 1;
      profileRequestId.current += 1;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const updateConnection = () => setOnline(navigator.onLine);
    const updateCachedProfile = () => setCachedPunchProfile(readOfflinePunchProfile());
    window.addEventListener('online', updateConnection);
    window.addEventListener('offline', updateConnection);
    window.addEventListener('storage', updateCachedProfile);
    return () => {
      window.removeEventListener('online', updateConnection);
      window.removeEventListener('offline', updateConnection);
      window.removeEventListener('storage', updateCachedProfile);
    };
  }, []);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    void restoreSession();
  // This effect retries on the transition back to an online connection.
  }, [online]);

  useEffect(() => {
    if (validatingLogin || !online || !session || !profile?.ativo || session.user.id !== profile.auth_id) return;
    const sync = () => { void syncPunchQueue(supabase, profile).catch(() => {}); };
    const unsubscribe = subscribeToPunchQueue(punchAccountKey(profile), sync);
    const timer = setInterval(sync, 6000);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      unsubscribe();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [validatingLogin, online, session?.user.id, profile]);

  function saveOfflineProfile(value) {
    rememberOfflinePunchProfile(value);
    setCachedPunchProfile(readOfflinePunchProfile());
  }

  function applySession(nextSession) {
    const userId = nextSession?.user.id ?? null;
    if (authUserId.current !== userId) {
      authUserId.current = userId;
      profileRequestId.current += 1;
      setProfile(null);
      setProfileUnavailable(false);
      const cached = readOfflinePunchProfile();
      if (userId && cached && cached.auth_id !== userId) saveOfflineProfile(null);
      if (userId && navigator.onLine) setLoading(true);
    }
    setSession(nextSession);
    setSessionUnavailable(false);
    if (!userId || !navigator.onLine) setLoading(false);
    return userId;
  }

  async function restoreSession() {
    const eventId = authEventId.current;
    if (!authUserId.current && navigator.onLine) setLoading(true);
    let result;
    try {
      result = await supabase.auth.getSession();
    } catch (error) {
      if (eventId === authEventId.current) {
        console.warn('Não foi possível consultar a sessão:', error);
        if (!authUserId.current) setSessionUnavailable(true);
        setLoading(false);
      }
      return;
    }
    if (eventId !== authEventId.current) return;
    if (isAuthRetryableFetchError(result.error)) {
      if (!authUserId.current) setSessionUnavailable(true);
      setLoading(false);
      return;
    }

    const userId = applySession(result.data.session);
    if (navigator.onLine) {
      if (userId) await fetchProfile(userId);
      else saveOfflineProfile(null);
    }
  }

  async function fetchProfile(userId, requestId = ++profileRequestId.current) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      const { data, error, status } = await supabase
        .from('funcionarios')
        .select('id,auth_id,nome,cpf,email,cargo,ativo,role,suporte,foto_url,tipo_contrato,data_admissao,escala_trabalho')
        .eq('auth_id', userId)
        .single()
        .abortSignal(controller.signal);

      if (error && error.code !== 'PGRST116') {
        console.error('Erro ao buscar perfil:', error);
      }

      if (requestId === profileRequestId.current && userId === authUserId.current) {
        const unavailable = Boolean(error && error.code !== 'PGRST116' && status !== 401 && status !== 403);
        setProfileUnavailable(unavailable);
        if (!unavailable) {
          setProfile(data || null);
          saveOfflineProfile(data);
        }
      }
    } catch (err) {
      console.error('Erro ao buscar perfil:', err);
      if (requestId === profileRequestId.current) setProfileUnavailable(true);
    } finally {
      window.clearTimeout(timeout);
      if (requestId === profileRequestId.current) setLoading(false);
    }
  }

  async function signInWithEmail(email, password, contractType) {
    setValidatingLogin(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;

      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 6000);
      const result = await supabase.from('funcionarios')
        .select('role,tipo_contrato')
        .eq('auth_id', data.user.id)
        .abortSignal(controller.signal)
        .maybeSingle()
        .then((reply) => reply, (error) => ({ data: null, error }))
        .finally(() => window.clearTimeout(timeout));

      const loginProfile = result.data;
      const recordedContract = loginProfile?.tipo_contrato || 'clt';
      const requiredContract = loginProfile && loginProfile.role !== 'admin' && recordedContract !== contractType
        ? recordedContract : null;
      if (result.error || !loginProfile || requiredContract) await signOut();
      if (result.error) throw result.error;
      return { profile: loginProfile, requiredContract };
    } finally {
      setValidatingLogin(false);
    }
  }

  async function signOut() {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
  }

  function clearPasswordRecovery() {
    setPasswordRecoveryPending(false);
  }

  async function refreshProfile() {
    if (session?.user) {
      if (!profile) setLoading(true);
      await fetchProfile(session.user.id);
    }
  }

  const currentSession = validatingLogin ? null : session;
  const currentProfile = validatingLogin ? null : profile;
  const value = {
    session: currentSession,
    user: currentSession?.user ?? null,
    profile: currentProfile,
    loading: loading || validatingLogin,
    validatingLogin,
    online,
    sessionUnavailable,
    restoreSession,
    offlinePunchProfile: !validatingLogin && (!online || (!profile && profileUnavailable && session))
      && (!session || session.user.id === cachedPunchProfile?.auth_id)
      ? cachedPunchProfile : null,
    isAdmin: currentProfile?.role === 'admin',
    isSupport: currentProfile?.ativo === true && currentProfile?.suporte === true,
    isActive: currentProfile?.ativo === true,
    passwordRecoveryPending,
    clearPasswordRecovery,
    signInWithEmail,
    signOut,
    refreshProfile,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth deve ser usado dentro de um AuthProvider');
  }
  return context;
}
