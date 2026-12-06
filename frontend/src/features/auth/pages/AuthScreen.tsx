import React, { useState } from 'react';
import { useAuth } from '../../../context/AuthContext.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { ForgotPasswordFlow } from '../components/ForgotPasswordFlow.tsx';
import {
  getSafeErrorMessage,
  isDemoLoginEnabled,
  type RuntimeBuildEnv,
} from '../../../utils/runtimeEnv.ts';
import { Zap, Sparkles, Lock, Mail, User as UserIcon, Shield, ArrowRight } from 'lucide-react';

export interface AuthScreenProps {
  /** Optional build-time environment metadata (defaults to Vite build env; used by unit tests). */
  buildEnv?: RuntimeBuildEnv;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ buildEnv }) => {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot-password'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [isLoading, setIsLoading] = useState(false);
  const [isDemoLoading, setIsDemoLoading] = useState(false);

  const demoLoginEnabled = isDemoLoginEnabled(buildEnv);
  const { login, register, loadDemoUser } = useAuth();
  const { error: toastError, success: toastSuccess } = useToast();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      if (mode === 'login') {
        await login(email, password);
        toastSuccess('Welcome back!');
      } else if (mode === 'register') {
        await register({ name, email, password, currency });
        toastSuccess('Account created successfully!');
      }
    } catch (err: any) {
      toastError(err.message || 'Authentication failed. Please check your credentials.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLaunchDemo = async () => {
    if (!demoLoginEnabled) {
      toastError(getSafeErrorMessage('demo_disabled'));
      return;
    }

    setIsDemoLoading(true);
    try {
      await loadDemoUser();
      toastSuccess('Demo portfolio loaded successfully!');
    } catch (err: unknown) {
      const demoDisabledMessage = getSafeErrorMessage('demo_disabled');
      const demoFailedMessage = getSafeErrorMessage('demo_failed');
      const safeMessage =
        err instanceof Error &&
        (err.message === demoDisabledMessage || err.message === demoFailedMessage)
          ? err.message
          : demoFailedMessage;
      toastError(safeMessage);
    } finally {
      setIsDemoLoading(false);
    }
  };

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
                    disabled={isDemoLoading || isLoading}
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
            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'register' && (
                <Input
                  label="Full Name"
                  placeholder="e.g. Rahul Sharma"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  leftIcon={<UserIcon className="w-4 h-4" />}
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
                  required
                  helperText={mode === 'register' ? 'Minimum 8 characters' : undefined}
                />
                {mode === 'login' && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setPassword('');
                        setMode('forgot-password');
                      }}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:underline cursor-pointer"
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
                disabled={isDemoLoading}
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
                  onClick={() => {
                    setPassword('');
                    setMode(mode === 'login' ? 'register' : 'login');
                  }}
                  className="ml-1.5 font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:underline cursor-pointer"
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
