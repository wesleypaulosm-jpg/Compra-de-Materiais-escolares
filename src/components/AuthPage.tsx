import { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { Eye, EyeOff, Moon, Sun } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import {
  setSupabaseSession,
  syncSelfToSupabaseAuth,
  verifySupabaseLogin,
} from '../lib/supabaseClient';

interface AuthPageProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

function mapAuthError(code: string): string {
  switch (code) {
    case 'auth/email-already-in-use':
      return 'Este e-mail já está cadastrado. Tente entrar com sua senha.';
    case 'auth/invalid-email':
      return 'Informe um endereço de e-mail válido.';
    case 'auth/weak-password':
      return 'A senha deve ter pelo menos 6 caracteres.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'E-mail ou senha incorretos. Se você entrou antes pelo Google, clique em "Entrar com Google" ou use "Esqueci minha senha" para criar uma senha.';
    case 'auth/too-many-requests':
      return 'Muitas tentativas seguidas. Aguarde alguns instantes e tente novamente.';
    case 'auth/popup-closed-by-user':
      return 'O acesso com Google foi cancelado antes da conclusão.';
    case 'auth/popup-blocked':
      return 'O navegador bloqueou a janela do Google. Permita pop-ups para este site e tente novamente.';
    case 'auth/unauthorized-domain':
      return `Este domínio (${typeof window !== 'undefined' ? window.location.hostname : 'Netlify'}) ainda não está autorizado no Firebase Console (Authentication → Settings → Domínios autorizados).`;
    case 'auth/account-exists-with-different-credential':
      return 'Este e-mail já está vinculado a outro método de login (Google ou senha). Entre pelo método usado originalmente.';
    case 'auth/operation-not-allowed':
    case 'auth/admin-restricted-operation':
      return 'O cadastro por E-mail/Senha ainda não foi ativado no Firebase Console (Authentication → Sign-in method → E-mail/senha). Enquanto isso, qualquer usuário pode criar sua conta clicando em "Entrar com Google" abaixo.';
    default:
      return code
        ? `Não foi possível concluir a autenticação (${code}). Verifique os dados e tente novamente.`
        : 'Não foi possível concluir a autenticação. Verifique os dados e tente novamente.';
  }
}

export function AuthPage({ theme, onToggleTheme }: AuthPageProps) {
  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [logoError, setLogoError] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMsg('Informe o seu e-mail.');
      return;
    }

    if (mode === 'register') {
      if (name.trim().length < 2) {
        setErrorMsg('Informe seu nome completo.');
        return;
      }
      if (password.length < 6) {
        setErrorMsg('A senha deve ter no mínimo 6 caracteres.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('As senhas digitadas não coincidem.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'register') {
        try {
          sessionStorage.setItem('pending_signup_name', name.trim());
        } catch {
          // Ignore storage error
        }
        const cred = await createUserWithEmailAndPassword(
          auth,
          trimmedEmail,
          password
        );
        await updateProfile(cred.user, { displayName: name.trim() });
        await syncSelfToSupabaseAuth({
          displayName: name.trim(),
          password,
        }).catch(() => {});
        try {
          await sendEmailVerification(cred.user);
        } catch {
          // Non-blocking if verification email fails
        }
      } else {
        try {
          await signInWithEmailAndPassword(auth, trimmedEmail, password);
          syncSelfToSupabaseAuth({ password }).catch(() => {});
        } catch (loginErr: unknown) {
          const loginCode =
            typeof loginErr === 'object' && loginErr !== null && 'code' in loginErr
              ? String((loginErr as { code: string }).code)
              : '';

          const canTrySupabaseBridge =
            loginCode === 'auth/user-not-found' ||
            loginCode === 'auth/wrong-password' ||
            loginCode === 'auth/invalid-credential' ||
            loginCode === 'auth/operation-not-allowed' ||
            loginCode === 'auth/admin-restricted-operation' ||
            loginCode === 'auth/too-many-requests';

          if (!canTrySupabaseBridge) {
            throw loginErr;
          }

          const sbVerify = await verifySupabaseLogin({
            email: trimmedEmail,
            password,
          });

          if (sbVerify?.verified && sbVerify.session) {
            setSupabaseSession(sbVerify.session);
            return;
          }

          if (sbVerify?.reason === 'email_not_confirmed') {
            setErrorMsg(
              'Este usuário foi criado no Supabase, mas o e-mail ainda não foi confirmado. No painel do Supabase (Authentication → Users), confirme o usuário ou ative "Auto Confirm User" e tente novamente.'
            );
            return;
          }

          if (sbVerify?.reason === 'too_many_requests') {
            setErrorMsg(
              'Muitas tentativas seguidas. Aguarde alguns instantes e tente novamente.'
            );
            return;
          }

          if (sbVerify?.reason === 'invalid_credentials') {
            setErrorMsg(
              'E-mail ou senha incorretos no aplicativo e no Supabase. Confira os dados ou clique no usuário em Authentication → Users no Supabase para definir/confirmar a senha.'
            );
            return;
          }

          throw loginErr;
        }
      }
    } catch (err: unknown) {
      try {
        sessionStorage.removeItem('pending_signup_name');
        sessionStorage.removeItem('pending_supabase_proof');
      } catch {
        // Ignore
      }
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: string }).code)
          : '';
      setErrorMsg(mapAuthError(code));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: string }).code)
          : '';
      setErrorMsg(mapAuthError(code));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    setErrorMsg('');
    setInfoMsg('');
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMsg('Digite seu e-mail acima para receber o link de redefinição de senha.');
      return;
    }
    setLoading(true);
    try {
      await sendPasswordResetEmail(auth, trimmedEmail);
      setInfoMsg('Enviamos um e-mail com o link para redefinir sua senha.');
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: string }).code)
          : '';
      setErrorMsg(mapAuthError(code));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Minimal Top Bar */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 py-4 sm:px-6 lg:px-8">
          <span className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            Lista Coletiva
          </span>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={
              theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro'
            }
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
                <span>Modo Claro</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-slate-600" aria-hidden="true" />
                <span>Modo Escuro</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Split Content */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 items-center px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid w-full grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
          {/* Left Column: Full-Fit Logo Showcase */}
          <div className="lg:col-span-6 flex items-center justify-center">
            <div className="w-full max-w-md lg:max-w-none lg:h-full aspect-square lg:aspect-auto overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#f6f6f3] flex items-center justify-center p-4">
              {!logoError ? (
                <img
                  src="/src/assets/images/logo_pilha_escolar_1796143718394.jpg"
                  alt="Logo Lista Coletiva — pilha de materiais escolares"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoError(true)}
                  className="h-full w-full max-h-[460px] object-contain"
                />
              ) : (
                <svg
                  viewBox="0 0 64 64"
                  className="h-32 w-32 text-blue-700"
                  fill="none"
                  aria-hidden="true"
                >
                  <rect x="10" y="40" width="44" height="10" rx="2" fill="currentColor" />
                  <rect x="14" y="28" width="36" height="10" rx="2" fill="#D97706" />
                  <rect x="18" y="16" width="28" height="10" rx="2" fill="#0F172A" />
                </svg>
              )}
            </div>
          </div>

          {/* Right Column: Registration / Login Card */}
          <div className="lg:col-span-6 flex flex-col justify-center">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8">
              {/* Segmented Tabs */}
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 mb-6">
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setErrorMsg('');
                  }}
                  className={`rounded-md py-2 text-xs sm:text-sm font-semibold transition-colors ${
                    mode === 'register'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Criar cadastro
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setErrorMsg('');
                  }}
                  className={`rounded-md py-2 text-xs sm:text-sm font-semibold transition-colors ${
                    mode === 'login'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Já tenho conta
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div>
                    <label
                      htmlFor="auth-name"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Nome completo
                    </label>
                    <input
                      id="auth-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Ex: Maria Clara Souza"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    E-mail
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="seuemail@exemplo.com"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Senha
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo de 6 caracteres"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-2.5 pl-3.5 pr-10 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {mode === 'register' && (
                  <div>
                    <label
                      htmlFor="auth-confirm-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Confirmar senha
                    </label>
                    <input
                      id="auth-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a senha"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                )}

                {mode === 'login' && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleResetPassword}
                      className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      Esqueci minha senha
                    </button>
                  </div>
                )}

                {infoMsg && (
                  <div
                    role="status"
                    className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                  >
                    {infoMsg}
                  </div>
                )}

                {errorMsg && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
                >
                  {loading
                    ? 'Processando...'
                    : mode === 'register'
                    ? 'Cadastrar e entrar'
                    : 'Entrar com e-mail'}
                </button>
              </form>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                <span className="text-xs text-slate-400 dark:text-slate-500">ou</span>
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleGoogleLogin}
                className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  />
                </svg>
                <span>Entrar com Google</span>
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
