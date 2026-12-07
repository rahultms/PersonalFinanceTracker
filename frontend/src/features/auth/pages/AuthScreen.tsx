import React, { useRef, useState } from 'react';
import {
  SAFE_AUTH_PAYLOAD_ERROR_MESSAGE,
  useAuth,
} from '../../../context/AuthContext.tsx';
import { ApiRequestError, isApiTimeoutError } from '../../../services/api.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { ForgotPasswordFlow } from '../components/ForgotPasswordFlow.tsx';
import { getSafeErrorMessage, isDemoLoginEnabled } from '../../../utils/runtimeEnv.ts';
import { Zap, Sparkles, Lock, Mail, User as UserIcon, Shield, ArrowRight } from 'lucide-react';

export type AuthScreenMode = 'login' | 'register' | 'forgot-password';

export const AUTH_FORM_TIMEOUT_ERROR_MESSAGE =
  'Authentication request timed out. Please check your connection and try again.';
export const AUTH_FORM_FALLBACK_ERROR_MESSAGE =
  'Authentication failed. Please check your connection and try again.';

/**
 * Acquires a synchronous ref-based submission lock before starting an async
 * auth request and always releases it in `finally` (success, error, or timeout).
 * Returns `false` immediately if another auth request is already in flight.
 */
export async function runWithSubmissionLock(
  lockRef: { current: boolean },
  task: () => Promise<void>
): Promise<boolean> {
  if (lockRef.current) {
    return false;
  }
  lockRef.current = true;
  try {
    await task();
    return true;
  } finally {
    lockRef.current = false;
  }
}

/**
 * Classifies Login/Register errors into user-safe messages:
 * 1. `ApiTimeoutError` (checked BEFORE `ApiRequestError` since it extends it) -> fixed timeout copy.
 * 2. Structured backend `ApiRequestError` -> preserves legitimate validation/auth feedback.
 * 3. Safe auth payload error -> preserves fixed safe message.
 * 4. Raw network `TypeError` or unexpected exceptions -> fixed safe fallback.
 */
export function resolveAuthFormErrorMessage(err: unknown): string {
  if (isApiTimeoutError(err)) {
    return AUTH_FORM_TIMEOUT_ERROR_MESSAGE;
  }
  if (err instanceof ApiRequestError) {
    const trimmed = typeof err.message === 'string' ? err.message.trim() : '';
    return trimmed.length > 0 ? trimmed : AUTH_FORM_FALLBACK_ERROR_MESSAGE;
  }
  if (err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE) {
    return SAFE_AUTH_PAYLOAD_ERROR_MESSAGE;
  }
  return AUTH_FORM_FALLBACK_ERROR_MESSAGE;
}

export interface AuthScreenHandlersDeps {
  lockRef: { current: boolean };
  getMode: () => AuthScreenMode;
  getFormValues: () => { name: string; email: string; password: string; currency: string };
  isBusy: () => boolean;
  demoLoginEnabled: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: {
    name: string;
    email: string;
    password: string;
    currency?: string;
  }) => Promise<void>;
  loadDemoUser: () => Promise<void>;
  setIsLoading: (loading: boolean) => void;
  setIsDemoLoading: (loading: boolean) => void;
  setPassword: (value: string) => void;
  setMode: (mode: AuthScreenMode) => void;
  toastSuccess: (message: string) => void;
  toastError: (message: string) => void;
}

export function createAuthScreenHandlers(deps: AuthScreenHandlersDeps) {
  const handleSubmit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (deps.lockRef.current || deps.isBusy()) {
      return;
    }

    const activeMode = deps.getMode();
    if (activeMode !== 'login' && activeMode !== 'register') {
      return;
    }

    const { name, email, password, currency } = deps.getFormValues();

    await runWithSubmissionLock(deps.lockRef, async () => {
      deps.setIsLoading(true);
      try {
        if (activeMode === 'login') {
          await deps.login(email, password);
          deps.toastSuccess('Welcome back!');
        } else {
          await deps.register({ name, email, password, currency });
          deps.toastSuccess('Account created successfully!');
        }
      } catch (err: unknown) {
        deps.toastError(resolveAuthFormErrorMessage(err));
      } finally {
        deps.setIsLoading(false);
      }
    });
  };

  const handleLaunchDemo = async () => {
    if (!deps.demoLoginEnabled) {
      deps.toastError(getSafeErrorMessage('demo_disabled'));
      return;
    }
    if (deps.lockRef.current || deps.isBusy()) {
      return;
    }

    await runWithSubmissionLock(deps.lockRef, async () => {
      deps.setIsDemoLoading(true);
      try {
        await deps.loadDemoUser();
        deps.toastSuccess('Demo portfolio loaded successfully!');
      } catch (err: unknown) {
        const demoDisabledMessage = getSafeErrorMessage('demo_disabled');
        const demoFailedMessage = getSafeErrorMessage('demo_failed');
        const safeMessage =
          err instanceof Error &&
          (err.message === demoDisabledMessage || err.message === demoFailedMessage)
            ? err.message
            : demoFailedMessage;
        deps.toastError(safeMessage);
      } finally {
        deps.setIsDemoLoading(false);
      }
    });
  };

  const handleOpenForgotPassword = () => {
    if (deps.lockRef.current || deps.isBusy()) {
      return;
    }
    deps.setPassword('');
    deps.setMode('forgot-password');
  };

  const handleToggleMode = () => {
    if (deps.lockRef.current || deps.isBusy()) {
      return;
    }
    deps.setPassword('');
    deps.setMode(deps.getMode() === 'login' ? 'register' : 'login');
  };

  return {
    handleSubmit,
    handleLaunchDemo,
    handleOpenForgotPassword,
    handleToggleMode,
  };
}

export const AuthScreen: React.FC = () => {
  const [mode, setMode] = useState<AuthScreenMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [isLoading, setIsLoading] = useState(false);
  const [isDemoLoading, setIsDemoLoading] = useState(false);
  const submissionLockRef = useRef(false);

  const isSubmitting = isLoading || isDemoLoading;

  const demoLoginEnabled =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env !== 'undefined' &&
    import.meta.env.DEV === true &&
    import.meta.env.PROD === false &&
    isDemoLoginEnabled();
  const { login, register, loadDemoUser } = useAuth();
  const { error: toastError, success: toastSuccess } = useToast();

  const {
    handleSubmit,
    handleLaunchDemo,
    handleOpenForgotPassword,
    handleToggleMode,
  } = createAuthScreenHandlers({
    lockRef: submissionLockRef,
    getMode: () => mode,
    getFormValues: () => ({ name, email, password, currency }),
    isBusy: () => isSubmitting,
    demoLoginEnabled,
    login,
    register,
    loadDemoUser,
    setIsLoading,
    setIsDemoLoading,
    setPassword,
    setMode,
    toastSuccess,
    toastError,
  });

  const headingText =
    mode === 'login'
      ? 'Welcome Back'
      : mode === 'register'
        ? 'Create an Account'
        : 'Reset Password';

  const subtitleText =
    mode === 'login'
      ? 'Access your unified PostgreSQL personal finance command center'
      : mode === 'register'
        ? 'Start tracking your net worth, bank accounts, assets, and liabilities'
        : 'Verify your identity with a one-time code to set a new password';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#07080D] flex flex-col justify-center items-center p-4 sm:p-6 relative overflow-hidden">
      {/* Ambient background glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] bg-violet-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-[400px] h-[400px] bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

      {/* Main card */}
      <div className="relative w-full max-w-md bg-white dark:bg-[#0F1118] border border-slate-200/90 dark:border-white/[0.08] rounded-3xl p-6 sm:p-8 shadow-xl shadow-slate-900/5 dark:shadow-[0_20px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur-xl">
        {/* Brand header */}
        <div className="flex flex-col items-center text-center mb-8">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-violet-600 to-emerald-400 p-[1px] shadow-xl shadow-violet-500/20 mb-3">
            <div className="w-full h-full bg-white dark:bg-[#07080D] rounded-[15px] flex items-center justify-center">
              <Zap className="w-6 h-6 text-emerald-600 dark:text-emerald-400 fill-emerald-400/20" />
            </div>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {headingText}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs">
            {subtitleText}
          </p>
        </div>

        {mode === 'forgot-password' ? (
          <ForgotPasswordFlow
            initialEmail={email}
            onBackToLogin={(resetEmail) => {
              if (resetEmail) setEmail(resetEmail);
              setPassword('');
              setMode('login');
            }}
          />
        ) : (
          <>
            {/* 1-Click Instant Demo Button (strictly development-only; backend guards remain authoritative) */}
            {demoLoginEnabled && (
              <div className="mb-6 p-3 rounded-2xl bg-gradient-to-r from-amber-500/10 via-indigo-500/10 to-emerald-500/10 border border-amber-200 dark:border-amber-500/20">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0" />
                    <div className="text-left">
                      <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Instant Evaluation</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Try with realistic demo data</p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    onClick={handleLaunchDemo}
                    disabled={isSubmitting}
                    isLoading={isDemoLoading}
                    size="sm"
                    variant="secondary"
                    className="border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-xs shrink-0"
                  >
                    Demo Login
                  </Button>
                </div>
              </div>
            )}

            {/* Form */}
            <form onSubmit={handleSubmit} aria-busy={isSubmitting || undefined} className="space-y-4">
              {mode === 'register' && (
                <Input
                  label="Full Name"
                  placeholder="e.g. Rahul Sharma"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  leftIcon={<UserIcon className="w-4 h-4" />}
                  disabled={isSubmitting}
                  required
                />
              )}

              <Input
                label="Email Address"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                leftIcon={<Mail className="w-4 h-4" />}
                disabled={isSubmitting}
                required
              />

              <div className="space-y-1.5">
                <Input
                  label="Password"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  leftIcon={<Lock className="w-4 h-4" />}
                  disabled={isSubmitting}
                  required
                  helperText={mode === 'register' ? 'Minimum 8 characters' : undefined}
                />
                {mode === 'login' && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={handleOpenForgotPassword}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                )}
              </div>

              {mode === 'register' && (
                <Select
                  label="Default Base Currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  disabled={isSubmitting}
                  options={[
                    { value: 'INR', label: 'INR (₹) - Indian Rupee' },
                    { value: 'USD', label: 'USD ($) - US Dollar' },
                    { value: 'EUR', label: 'EUR (€) - Euro' },
                    { value: 'GBP', label: 'GBP (£) - British Pound' },
                    { value: 'AED', label: 'AED (د.إ) - UAE Dirham' },
                    { value: 'SGD', label: 'SGD (S$) - Singapore Dollar' },
                  ]}
                />
              )}

              <Button
                type="submit"
                size="lg"
                variant="primary"
                isLoading={isLoading}
                disabled={isSubmitting}
                rightIcon={<ArrowRight className="w-4 h-4" />}
                className="w-full mt-2"
              >
                {mode === 'login' ? 'Sign In to Tracker' : 'Create Account'}
              </Button>
            </form>

            {/* Toggle Mode */}
            <div className="mt-6 pt-5 border-t border-slate-200/80 dark:border-white/[0.08] text-center">
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {mode === 'login' ? "Don't have an account yet?" : 'Already have an account?'}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleToggleMode}
                  className="ml-1.5 font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
                >
                  {mode === 'login' ? 'Sign up' : 'Log in'}
                </button>
              </p>
            </div>
          </>
        )}

        {/* Security badge */}
        <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <Shield className="w-3.5 h-3.5" />
          <span>Local PostgreSQL • BCrypt Hashing • User-isolated data</span>
        </div>
      </div>
    </div>
  );
};
