import React, {useEffect, useRef, useState} from 'react';
import {
  ArrowRight,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Phone,
} from 'lucide-react';
import type {AuthSession} from '../types/drive';
import {loginWithTelegramCredentials} from '../services/telegramClient';
import {
  clearSavedApiCredentials,
  loadSavedApiCredentials,
} from '../services/sessionStorage';
import {PWAInstallButton} from './PWAInstallButton';
import ninjaIcon from '../assets/images/icone_ninja.png';

interface LoginScreenProps {
  onAuthenticated: (session: AuthSession) => void;
}

type AuthStep = 'credentials' | 'code' | 'password';

export const LoginScreen: React.FC<LoginScreenProps> = ({onAuthenticated}) => {
  const [apiIdInput, setApiIdInput] = useState('');
  const [apiHashInput, setApiHashInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('+55');
  const [codeInput, setCodeInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordHint, setPasswordHint] = useState<string | undefined>();
  const [showHash, setShowHash] = useState(false);

  const [step, setStep] = useState<AuthStep>('credentials');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const codeResolverRef = useRef<((code: string) => void) | null>(null);
  const passwordResolverRef = useRef<((pwd: string) => void) | null>(null);

  useEffect(() => {
    let active = true;
    void loadSavedApiCredentials().then((creds) => {
      if (!active || !creds) return;
      setApiIdInput(String(creds.apiId));
      setApiHashInput(creds.apiHash);
      if (creds.phone) {
        setPhoneInput(creds.phone);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleClearSavedKeys = async () => {
    await clearSavedApiCredentials();
    setApiIdInput('');
    setApiHashInput('');
    setPhoneInput('+55');
    setErrorMessage(null);
  };

  const handleStartConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const parsedApiId = Number(apiIdInput.trim());
    const trimmedHash = apiHashInput.trim();
    const trimmedPhone = phoneInput.trim();

    if (!apiIdInput.trim() || !Number.isInteger(parsedApiId) || parsedApiId <= 0) {
      setErrorMessage('Informe um API ID numérico válido.');
      return;
    }
    if (trimmedHash.length < 16) {
      setErrorMessage('Informe o API Hash completo obtido em my.telegram.org.');
      return;
    }
    if (!/^\+\d{8,15}$/.test(trimmedPhone.replace(/[\s()-]/g, ''))) {
      setErrorMessage('Informe um telefone válido com DDI (ex: +5511999998888).');
      return;
    }

    setLoading(true);
    try {
      const session = await loginWithTelegramCredentials({
        apiId: parsedApiId,
        apiHash: trimmedHash,
        phoneNumber: trimmedPhone.replace(/[\s()-]/g, ''),
        handlers: {
          onCodeRequired: () =>
            new Promise<string>((resolve) => {
              setLoading(false);
              setStep('code');
              codeResolverRef.current = resolve;
            }),
          onPasswordRequired: (hint?: string) =>
            new Promise<string>((resolve) => {
              setLoading(false);
              setPasswordHint(hint);
              setStep('password');
              passwordResolverRef.current = resolve;
            }),
          onError: (err) => {
            setErrorMessage(
              err.message || 'Erro retornado pelo servidor MTProto do Telegram.'
            );
            setLoading(false);
          },
        },
      });
      onAuthenticated(session);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Não foi possível conectar aos servidores do Telegram.'
      );
      setStep('credentials');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitCode = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const code = codeInput.trim();
    if (code.length < 4) {
      setErrorMessage('Digite o código de verificação recebido no Telegram.');
      return;
    }
    if (codeResolverRef.current) {
      setLoading(true);
      const resolve = codeResolverRef.current;
      codeResolverRef.current = null;
      resolve(code);
    }
  };

  const handleSubmitPassword = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!passwordInput.trim()) {
      setErrorMessage('Informe sua senha de verificação em duas etapas (2FA).');
      return;
    }
    if (passwordResolverRef.current) {
      setLoading(true);
      const resolve = passwordResolverRef.current;
      passwordResolverRef.current = null;
      resolve(passwordInput);
    }
  };

  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-[#0B0F17] px-4 py-5 text-slate-100">
      <div className="w-full max-w-sm rounded-xl border border-[#1F2A3D] bg-[#111827] p-6">
        {/* Compact Brand Header */}
        <div className="flex flex-col items-center text-center">
          <img
            src={ninjaIcon}
            alt="NinjaDrive"
            className="w-16 h-16 rounded-2xl object-cover shadow-lg mx-auto mb-3"
          />
          <h1 className="font-display text-xl font-bold tracking-tight text-slate-50">
            NinjaDrive
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            Conexão direta MTProto
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {errorMessage}
          </div>
        )}

        {/* Step 1: Credentials */}
        {step === 'credentials' && (
          <form onSubmit={handleStartConnect} className="mt-5 space-y-3.5" noValidate>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="telegram-api-id"
                  className="block text-xs font-medium text-slate-300"
                >
                  API ID
                </label>
                {(apiIdInput.trim() || apiHashInput.trim()) && (
                  <button
                    type="button"
                    onClick={() => void handleClearSavedKeys()}
                    className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors whitespace-nowrap"
                  >
                    Limpar chaves
                  </button>
                )}
              </div>
              <div className="relative mt-1">
                <KeyRound
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  id="telegram-api-id"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Ex: 28491032"
                  value={apiIdInput}
                  onChange={(e) => setApiIdInput(e.target.value)}
                  className="w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] py-2 pl-9 pr-3 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="telegram-api-hash"
                  className="block text-xs font-medium text-slate-300"
                >
                  API Hash
                </label>
                <a
                  href="https://my.telegram.org"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 transition-colors whitespace-nowrap"
                >
                  <span>my.telegram.org</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
              <div className="relative mt-1">
                <Lock
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  id="telegram-api-hash"
                  type={showHash ? 'text' : 'password'}
                  autoComplete="off"
                  placeholder="Hash de 32 caracteres"
                  value={apiHashInput}
                  onChange={(e) => setApiHashInput(e.target.value)}
                  className="w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] py-2 pl-9 pr-9 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
                <button
                  type="button"
                  onClick={() => setShowHash((v) => !v)}
                  aria-label={showHash ? 'Ocultar API Hash' : 'Mostrar API Hash'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                >
                  {showHash ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="telegram-phone"
                className="block text-xs font-medium text-slate-300"
              >
                Telefone
              </label>
              <div className="relative mt-1">
                <Phone
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  id="telegram-phone"
                  type="tel"
                  autoComplete="tel"
                  placeholder="+5511999998888"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  className="w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] py-2 pl-9 pr-3 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
              </div>
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
              >
                <span>{loading ? 'Conectando...' : 'Conectar'}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </form>
        )}

        {/* Step 2: Verification Code */}
        {step === 'code' && (
          <form onSubmit={handleSubmitCode} className="mt-5 space-y-3.5">
            <div>
              <label
                htmlFor="telegram-code"
                className="block text-xs font-medium text-slate-300"
              >
                Código de verificação
              </label>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Enviado pelo Telegram para {phoneInput}
              </p>
              <input
                id="telegram-code"
                type="text"
                inputMode="numeric"
                autoFocus
                placeholder="Ex: 58391"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                className="mt-2 w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-4 py-2.5 text-center font-mono text-lg tracking-widest text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setStep('credentials');
                  setCodeInput('');
                  setErrorMessage(null);
                }}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-3.5 py-2.5 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
              >
                Voltar
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                {loading ? 'Validando...' : 'Confirmar código'}
              </button>
            </div>
          </form>
        )}

        {/* Step 3: 2FA Password */}
        {step === 'password' && (
          <form onSubmit={handleSubmitPassword} className="mt-5 space-y-3.5">
            <div>
              <label
                htmlFor="telegram-2fa"
                className="block text-xs font-medium text-slate-300"
              >
                Senha 2FA
              </label>
              {passwordHint && (
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Dica: <span className="text-slate-200">{passwordHint}</span>
                </p>
              )}
              <input
                id="telegram-2fa"
                type="password"
                autoFocus
                placeholder="Senha em duas etapas"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {loading ? 'Autenticando...' : 'Desbloquear'}
            </button>
          </form>
        )}

        <div className="mt-3 empty:hidden">
          <PWAInstallButton compact />
        </div>
      </div>
    </main>
  );
};
