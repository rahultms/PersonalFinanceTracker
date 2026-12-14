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
import { Lock, Mail, User as UserIcon, ArrowRight, Eye, EyeOff, Banknote } from 'lucide-react';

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
  login: (email: string, password: string) => Promise<void>;
  register: (data: {
    name: string;
    email: string;
    password: string;
    currency?: string;
  }) => Promise<void>;
  setIsLoading: (loading: boolean) => void;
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
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const submissionLockRef = useRef(false);

  const isSubmitting = isLoading;

  const { login, register } = useAuth();
  const { error: toastError, success: toastSuccess } = useToast();

  const {
    handleSubmit,
    handleOpenForgotPassword,
    handleToggleMode,
  } = createAuthScreenHandlers({
    lockRef: submissionLockRef,
    getMode: () => mode,
    getFormValues: () => ({ name, email, password, currency }),
    isBusy: () => isSubmitting,
    login,
    register,
    setIsLoading,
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
      {/* Soft cool-lavender canvas wash (Light) & deep obsidian wash (Dark) */}
      <div
        aria-hidden="true"
        className="absolute inset-0 z-0 pointer-events-none bg-gradient-to-br from-[#F6F6FE] via-[#F4F5FC] to-[#ECEAFF]/85 dark:from-[#07080D] dark:via-[#080A12] dark:to-[#100D22]"
      />

      {/* Fine 20px square grid pattern + continuous vertical shimmer wave matching Sidebar */}
      <div
        aria-hidden="true"
        className="absolute inset-0 z-0 pointer-events-none select-none overflow-hidden sidebar-grid-bg"
      >
        <div className="absolute inset-x-0 -top-full h-[200%] w-full pointer-events-none sidebar-shimmer-wave" />
      </div>

      {/* Sweeping financial growth curve background decoration */}
      <div
        aria-hidden="true"
        className="absolute inset-0 z-0 pointer-events-none select-none overflow-hidden"
      >
        <svg
          viewBox="0 0 1440 900"
          preserveAspectRatio="none"
          className="w-full h-full"
        >
          <defs>
            <linearGradient id="authCurveAreaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6D4AFF" stopOpacity="0.16" />
              <stop offset="65%" stopColor="#8B5CF6" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="authCurveStroke" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.55" />
              <stop offset="48%" stopColor="#34D399" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#5B3BFF" stopOpacity="0.65" />
            </linearGradient>
          </defs>

          {/* Soft lavender area fill beneath the growth trajectory */}
          <path
            d="M -20 740 C 180 715, 340 645, 520 658 C 700 672, 860 535, 1060 495 C 1220 462, 1340 385, 1460 280 L 1460 920 L -20 920 Z"
            fill="url(#authCurveAreaFill)"
          />

          {/* Subtle solid lavender backing hairline */}
          <path
            d="M -20 740 C 180 715, 340 645, 520 658 C 700 672, 860 535, 1060 495 C 1220 462, 1340 385, 1460 280"
            fill="none"
            stroke="#7452FF"
            strokeOpacity="0.24"
            strokeWidth="2.5"
          />

          {/* Animated flowing emerald-violet dashed equity line */}
          <path
            d="M -20 740 C 180 715, 340 645, 520 658 C 700 672, 860 535, 1060 495 C 1220 462, 1340 385, 1460 280"
            fill="none"
            stroke="url(#authCurveStroke)"
            strokeWidth="2.5"
            strokeDasharray="10 8"
            strokeLinecap="round"
            className="hero-dash-flow"
          />

          {/* Live glowing milestone node on rising trajectory */}
          <g transform="translate(1078, 491)">
            <circle r="11" fill="#10B981" fillOpacity="0.16" />
            <circle r="5" fill="#10B981" />
          </g>
        </svg>
      </div>

      {/* Main auth card */}
      <div className="relative z-10 w-full max-w-[424px] bg-white dark:bg-[#0F1118] border border-slate-200/80 dark:border-white/[0.08] rounded-[4px] px-7 py-8 sm:px-9 sm:py-10 shadow-[0_20px_50px_-15px_rgba(91,59,255,0.12),0_4px_16px_-4px_rgba(15,23,42,0.06)] dark:shadow-[0_24px_48px_-12px_rgba(0,0,0,0.85)]">
        {/* Brand header */}
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-11 h-11 rounded-[4px] bg-gradient-to-br from-[#5B3BFF] to-[#7452FF] flex items-center justify-center shadow-md shadow-violet-600/30 border border-violet-400/30 mb-4">
            <svg
              viewBox="0 0 24 24"
              className="w-[22px] h-[22px] text-white"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M21 18v1c0 1.1-.9 2-2 2H5c-1.11 0-2-.9-2-2V5c0-1.1.89-2 2-2h14c1.1 0 2 .9 2 2v1h-9c-1.11 0-2 .9-2 2v8c0 1.1.89 2 2 2h9zm-9-2h10V8H12v8zm4-2.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" />
            </svg>
          </div>
          <h1 className="text-[24px] font-extrabold tracking-tight text-slate-950 dark:text-white leading-tight">
            {headingText}
          </h1>
          <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-1.5 max-w-[300px] leading-relaxed">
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
            {/* Form */}
            <form onSubmit={handleSubmit} aria-busy={isSubmitting || undefined} className="space-y-4">
              {mode === 'register' && (
                <Input
                  label="Full Name"
                  placeholder="e.g. Rahul Sharma"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  leftIcon={<UserIcon className="w-4 h-4 text-[#5B3BFF] dark:text-violet-400" />}
                  className="bg-[#F4F5F8] dark:bg-[#141724] focus:bg-white dark:focus:bg-[#151824] border-slate-200/90"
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
                leftIcon={<Mail className="w-4 h-4 text-[#5B3BFF] dark:text-violet-400" />}
                className="bg-[#F4F5F8] dark:bg-[#141724] focus:bg-white dark:focus:bg-[#151824] border-slate-200/90"
                disabled={isSubmitting}
                required
              />

              <div className="space-y-1.5">
                <Input
                  label="Password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  leftIcon={<Lock className="w-4 h-4 text-[#5B3BFF] dark:text-violet-400" />}
                  rightAction={
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      disabled={isLoading}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="p-1.5 rounded-[4px] text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  }
                  className="bg-[#F4F5F8] dark:bg-[#141724] focus:bg-white dark:focus:bg-[#151824] border-slate-200/90"
                  disabled={isSubmitting}
                  required
                  helperText={mode === 'register' ? 'Minimum 8 characters' : undefined}
                />
                {mode === 'login' && (
                  <div className="flex justify-end pt-0.5">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={handleOpenForgotPassword}
                      className="text-[12px] font-semibold text-[#5B3BFF] dark:text-violet-400 hover:text-[#4A2CE8] dark:hover:text-violet-300 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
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
                  leftIcon={<Banknote className="w-4 h-4 text-[#5B3BFF] dark:text-violet-400" />}
                  className="bg-[#F4F5F8] dark:bg-[#141724] focus:bg-white dark:focus:bg-[#151824] border-slate-200/90 font-medium"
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
                className="w-full mt-2 h-11 rounded-[4px] bg-gradient-to-r from-[#5B3BFF] to-[#6E4AFF] hover:from-[#4F30EE] hover:to-[#623FF5] shadow-lg shadow-violet-600/25 text-[13.5px] font-semibold"
              >
                {mode === 'login' ? 'Sign In to Tracker' : 'Create Account'}
              </Button>
            </form>

            {/* Toggle Mode */}
            <div className="mt-6 pt-5 border-t border-slate-200/80 dark:border-white/[0.08] text-center">
              <p className="text-[12px] text-slate-600 dark:text-slate-400">
                {mode === 'login' ? "Don't have an account yet?" : 'Already have an account?'}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleToggleMode}
                  className="ml-1.5 font-semibold text-[#5B3BFF] dark:text-violet-400 hover:text-[#4A2CE8] dark:hover:text-violet-300 hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
                >
                  {mode === 'login' ? 'Sign up' : 'Log in'}
                </button>
              </p>
            </div>
          </>
        )}

        {/* Security footer */}
        <div className="mt-4 flex items-center justify-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
          <span>Local PostgreSQL · BCrypt Hashing · User-isolated data</span>
        </div>
      </div>
    </div>
  );
};
