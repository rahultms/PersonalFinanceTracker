import React, { useState, useEffect, useCallback } from 'react';
import { api, ApiRequestError } from '../../../services/api.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import {
  Mail,
  Lock,
  KeyRound,
  ArrowLeft,
  ArrowRight,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Info,
} from 'lucide-react';

export type ForgotPasswordStep = 'email' | 'otp' | 'new-password' | 'success';

export interface ForgotPasswordFlowProps {
  initialEmail?: string;
  initialStep?: ForgotPasswordStep;
  initialDeliveryConfigured?: boolean | null;
  onBackToLogin: (email?: string) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const ForgotPasswordFlow: React.FC<ForgotPasswordFlowProps> = ({
  initialEmail = '',
  initialStep = 'email',
  initialDeliveryConfigured = null,
  onBackToLogin,
}) => {
  const [step, setStep] = useState<ForgotPasswordStep>(initialStep);
  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState('');
  // Held strictly in transient React component memory; never stored in localStorage/sessionStorage
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [deliveryConfigured, setDeliveryConfigured] = useState<boolean | null>(
    initialDeliveryConfigured
  );
  const [expiresInMinutes, setExpiresInMinutes] = useState<number>(10);
  const [resendCooldown, setResendCooldown] = useState<number>(0);

  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Clear sensitive temporary state on unmount
  useEffect(() => {
    return () => {
      setOtp('');
      setResetToken(null);
      setNewPassword('');
      setConfirmPassword('');
    };
  }, []);

  // Countdown timer for resend OTP cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const clearSensitiveState = useCallback(() => {
    setOtp('');
    setResetToken(null);
    setNewPassword('');
    setConfirmPassword('');
  }, []);

  const handleBackToLogin = () => {
    clearSensitiveState();
    onBackToLogin(email.trim());
  };

  const handleRequestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setEmail(normalizedEmail);
    setIsLoading(true);
    try {
      const result = await api.auth.requestPasswordReset(normalizedEmail);
      setDeliveryConfigured(result.deliveryConfigured);
      setExpiresInMinutes(result.expiresInMinutes);
      setResendCooldown(result.resendCooldownSeconds);
      setOtp('');
      setResetToken(null);

      if (result.deliveryConfigured) {
        setInfoMessage(result.message);
      } else {
        setInfoMessage(null);
      }
      setStep('otp');
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.retryAfterSeconds) {
        setResendCooldown(err.retryAfterSeconds);
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to request a verification code right now.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendCode = async () => {
    if (resendCooldown > 0 || isResending || isLoading) return;
    setErrorMessage(null);
    setInfoMessage(null);
    setIsResending(true);

    try {
      const result = await api.auth.requestPasswordReset(email.trim().toLowerCase());
      setDeliveryConfigured(result.deliveryConfigured);
      setExpiresInMinutes(result.expiresInMinutes);
      setResendCooldown(result.resendCooldownSeconds);
      setOtp('');
      setResetToken(null);

      if (result.deliveryConfigured) {
        setInfoMessage(result.message);
      } else {
        setInfoMessage(null);
      }
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.retryAfterSeconds) {
        setResendCooldown(err.retryAfterSeconds);
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to resend verification code right now.'
      );
    } finally {
      setIsResending(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMessage('Enter the 6-digit numeric verification code.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await api.auth.verifyPasswordResetOtp(email.trim().toLowerCase(), cleanOtp);
      // Keep resetToken strictly in temporary component memory and clear OTP immediately
      setResetToken(result.resetToken);
      setOtp('');
      setInfoMessage('Verification code confirmed. Choose a new password below.');
      setStep('new-password');
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Invalid or expired verification code.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!resetToken) {
      setErrorMessage('Your verification session is missing or expired. Please start over.');
      setStep('email');
      return;
    }

    if (newPassword.length < 8) {
      setErrorMessage('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword.length > 128) {
      setErrorMessage('New password must be at most 128 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match. Please re-enter both fields.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await api.auth.confirmPasswordReset({
        email: email.trim().toLowerCase(),
        resetToken,
        newPassword,
      });
      // Immediately scrub sensitive state upon completion
      clearSensitiveState();
      setInfoMessage(result.message);
      setStep('success');
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to complete password reset. Please try again.';
      setErrorMessage(message);
      if (message.toLowerCase().includes('expired') || message.toLowerCase().includes('start over')) {
        setResetToken(null);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {step === 'email' && (
        <form onSubmit={handleRequestCode} className="space-y-4" noValidate>
          <Input
            label="Account Email Address"
            type="email"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            leftIcon={<Mail className="w-4 h-4" />}
            autoComplete="email"
            required
          />

          <Button
            type="submit"
            size="lg"
            variant="primary"
            isLoading={isLoading}
            rightIcon={<ArrowRight className="w-4 h-4" />}
            className="w-full"
          >
            Request Verification Code
          </Button>
        </form>
      )}

      {step === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="space-y-4" noValidate>
          {deliveryConfigured === false ? (
            <div
              role="status"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <p className="font-semibold">Verification code delivery is not configured yet</p>
                <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-200/90">
                  No email or SMS was sent because an outbound delivery provider has not been
                  configured on this server yet. Contact your administrator to enable delivery
                  before completing a remote reset.
                </p>
              </div>
            </div>
          ) : (
            <div
              role="status"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 text-xs text-indigo-800 dark:text-indigo-200"
            >
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
              <div className="space-y-1">
                <p className="font-medium">
                  {infoMessage ||
                    'If an account exists for this email address, a password reset verification code has been issued.'}
                </p>
                <p className="text-[11px] text-indigo-700/90 dark:text-indigo-300/90">
                  Codes expire after {expiresInMinutes} minutes and can only be used once.
                </p>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between text-xs px-3 py-2 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.08]">
            <span className="text-slate-600 dark:text-slate-300 truncate">{email}</span>
            <button
              type="button"
              onClick={() => {
                clearSensitiveState();
                setErrorMessage(null);
                setInfoMessage(null);
                setStep('email');
              }}
              className="ml-2 shrink-0 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Change
            </button>
          </div>

          <Input
            label="6-Digit Verification Code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            maxLength={6}
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            leftIcon={<KeyRound className="w-4 h-4" />}
            helperText="Enter the 6-digit numeric code"
            required
          />

          <Button
            type="submit"
            size="lg"
            variant="primary"
            isLoading={isLoading}
            disabled={isResending || otp.length !== 6}
            rightIcon={<ArrowRight className="w-4 h-4" />}
            className="w-full"
          >
            Verify Code
          </Button>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Need another code?
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              isLoading={isResending}
              disabled={resendCooldown > 0 || isLoading}
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={handleResendCode}
            >
              {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend Code'}
            </Button>
          </div>
        </form>
      )}

      {step === 'new-password' && (
        <form onSubmit={handleConfirmPasswordReset} className="space-y-4" noValidate>
          {infoMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-300"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{infoMessage}</span>
            </div>
          )}

          <Input
            label="New Password"
            type="password"
            placeholder="••••••••"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            leftIcon={<Lock className="w-4 h-4" />}
            autoComplete="new-password"
            helperText="Minimum 8 characters"
            required
          />

          <Input
            label="Confirm New Password"
            type="password"
            placeholder="••••••••"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            leftIcon={<Lock className="w-4 h-4" />}
            autoComplete="new-password"
            error={
              confirmPassword.length > 0 && confirmPassword !== newPassword
                ? 'Passwords do not match'
                : undefined
            }
            required
          />

          <Button
            type="submit"
            size="lg"
            variant="primary"
            isLoading={isLoading}
            rightIcon={<ArrowRight className="w-4 h-4" />}
            className="w-full"
          >
            Update Password
          </Button>
        </form>
      )}

      {step === 'success' && (
        <div className="space-y-4 text-center">
          <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 space-y-2">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <h2 className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
              Password Reset Complete
            </h2>
            <p className="text-xs text-emerald-800 dark:text-emerald-300/90 leading-relaxed">
              {infoMessage ||
                'Your password has been updated and previous sessions have been signed out. You can now sign in with your new password.'}
            </p>
          </div>

          <Button
            type="button"
            size="lg"
            variant="primary"
            leftIcon={<ArrowLeft className="w-4 h-4" />}
            onClick={handleBackToLogin}
            className="w-full"
          >
            Return to Sign In
          </Button>
        </div>
      )}

      {step !== 'success' && (
        <div className="pt-2 text-center">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}
            onClick={handleBackToLogin}
            disabled={isLoading || isResending}
          >
            Back to Sign In
          </Button>
        </div>
      )}
    </div>
  );
};
