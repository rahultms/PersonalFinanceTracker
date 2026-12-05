import { Router, Request, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service.ts';
import { PasswordResetService } from '../services/password-reset.service.ts';
import {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
  passwordResetRequestSchema,
  passwordResetVerifyOtpSchema,
  passwordResetConfirmSchema,
} from '../utils/validation.ts';
import {
  requireAuth,
  peekAuthenticatedCookieSession,
  AuthRequest,
} from '../middleware/auth.middleware.ts';
import {
  requirePreAuthCsrf,
  requireAuthenticatedCsrf,
} from '../middleware/csrf.middleware.ts';
import {
  loginRateLimiter,
  registerRateLimiter,
  otpRequestRateLimiter,
  otpVerifyRateLimiter,
} from '../middleware/rate-limit.middleware.ts';
import { forwardRouteError, logSafeServerError } from '../middleware/error.middleware.ts';
import {
  generateAnonymousCsrfToken,
  generateAuthenticatedCsrfToken,
} from '../utils/csrf.ts';
import {
  clearSessionCookies,
  issueSessionCookies,
  setCsrfEndpointCookie,
} from '../utils/auth-cookies.ts';

const router = Router();

// GET /api/auth/csrf
// Read-only cookie peek: issues a session-bound (`sess.`) CSRF token when a valid, active
// authenticated session cookie exists, or an anonymous (`anon.`) CSRF token otherwise.
router.get('/csrf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const activeSession = await peekAuthenticatedCookieSession(req);
    if (activeSession) {
      const csrfToken = generateAuthenticatedCsrfToken(activeSession.authToken.jti);
      const remainingSeconds = Math.max(
        1,
        activeSession.authToken.exp - Math.floor(Date.now() / 1000)
      );
      setCsrfEndpointCookie(res, csrfToken, remainingSeconds);
      return res.json({
        success: true,
        csrfToken,
        scope: 'authenticated',
      });
    }

    const csrfToken = generateAnonymousCsrfToken();
    setCsrfEndpointCookie(res, csrfToken);
    return res.json({
      success: true,
      csrfToken,
      scope: 'anonymous',
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Unable to initialize CSRF protection.',
    });
  }
});

// POST /api/auth/register
router.post(
  '/register',
  requirePreAuthCsrf,
  registerRateLimiter,
  async (req, res: Response, next: NextFunction) => {
    try {
      const parseResult = registerSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid input data',
        });
      }

      const { user, token } = await AuthService.register(parseResult.data);
      const { csrfToken } = issueSessionCookies(res, token);

      return res.status(201).json({
        success: true,
        message: 'Account registered successfully',
        data: { user, csrfToken },
      });
    } catch (err: any) {
      const isExpectedClientError =
        typeof err?.message === 'string' && err.message.includes('already exists');
      if (isExpectedClientError) {
        return res.status(400).json({
          success: false,
          error: 'Unable to register with the provided details.',
        });
      }
      return forwardRouteError(err, next, {
        defaultStatus: 400,
        fallbackMessage: 'Registration failed',
      });
    }
  }
);

// POST /api/auth/login
router.post('/login', requirePreAuthCsrf, loginRateLimiter, async (req, res: Response) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid credentials',
      });
    }

    const { user, token } = await AuthService.login(parseResult.data);
    const { csrfToken } = issueSessionCookies(res, token);

    return res.json({
      success: true,
      message: 'Logged in successfully',
      data: { user, csrfToken },
    });
  } catch (err: any) {
    const isExpectedAuthError =
      typeof err?.message === 'string' && err.message === 'Invalid email or password.';
    if (!isExpectedAuthError) {
      logSafeServerError('Login error', err, {
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 401,
      });
    }
    return res.status(401).json({
      success: false,
      error: 'Invalid email or password.',
    });
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const profile = await AuthService.getProfile(req.user!.id);
    return res.json({
      success: true,
      data: profile,
    });
  } catch (err: any) {
    return forwardRouteError(err, next, {
      defaultStatus: 404,
      fallbackMessage: 'User not found',
    });
  }
});

// PUT /api/auth/profile
router.put(
  '/profile',
  requireAuth,
  requireAuthenticatedCsrf,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parseResult = updateProfileSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid profile data',
        });
      }

      const updated = await AuthService.updateProfile(req.user!.id, parseResult.data);
      return res.json({
        success: true,
        message: 'Profile updated successfully',
        data: updated,
      });
    } catch (err: any) {
      return forwardRouteError(err, next, {
        defaultStatus: 400,
        fallbackMessage: 'Failed to update profile',
      });
    }
  }
);

// POST /api/auth/change-password
router.post(
  '/change-password',
  requireAuth,
  requireAuthenticatedCsrf,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parseResult = changePasswordSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid password input',
        });
      }

      const result = await AuthService.changePassword(
        req.user!.id,
        parseResult.data.currentPassword,
        parseResult.data.newPassword
      );
      const { csrfToken } = issueSessionCookies(res, result.token);

      return res.json({
        success: true,
        message: 'Password updated and previous sessions invalidated.',
        data: { csrfToken },
      });
    } catch (err: any) {
      if (err?.message === 'Current password is incorrect.') {
        return res.status(401).json({
          success: false,
          error: 'Current password is incorrect.',
        });
      }
      return forwardRouteError(err, next, {
        defaultStatus: 400,
        fallbackMessage: 'Failed to update password',
      });
    }
  }
);

// POST /api/auth/logout (revokes active JWT token immediately and clears session cookies)
router.post(
  '/logout',
  requireAuth,
  requireAuthenticatedCsrf,
  async (req: AuthRequest, res: Response) => {
    try {
      await AuthService.revokeToken(
        req.user!.id,
        req.authToken!.jti,
        req.authToken!.exp
      );
      clearSessionCookies(res);
      return res.json({
        success: true,
        message: 'Logged out successfully',
      });
    } catch (err: any) {
      logSafeServerError('Logout error', err, {
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 500,
      });
      return res.status(500).json({
        success: false,
        error: 'Failed to revoke session token.',
      });
    }
  }
);

// POST /api/auth/logout-all (invalidates all issued tokens for the authenticated user and clears cookies)
router.post(
  '/logout-all',
  requireAuth,
  requireAuthenticatedCsrf,
  async (req: AuthRequest, res: Response) => {
    try {
      await AuthService.revokeAllSessions(req.user!.id);
      clearSessionCookies(res);
      return res.json({
        success: true,
        message: 'All active sessions have been revoked.',
      });
    } catch (err: any) {
      logSafeServerError('Logout-all error', err, {
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: 500,
      });
      return res.status(500).json({
        success: false,
        error: 'Failed to revoke all sessions.',
      });
    }
  }
);

// POST /api/auth/password-reset/request
router.post(
  '/password-reset/request',
  requirePreAuthCsrf,
  otpRequestRateLimiter,
  async (req, res: Response, next: NextFunction) => {
    try {
      const parseResult = passwordResetRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid email address',
        });
      }

      const result = await PasswordResetService.requestPasswordResetOtp(parseResult.data.email);
      return res.json({
        success: true,
        message: result.message,
        data: {
          expiresInMinutes: result.expiresInMinutes,
          resendCooldownSeconds: result.resendCooldownSeconds,
          deliveryConfigured: result.deliveryConfigured,
        },
      });
    } catch (err: unknown) {
      return forwardRouteError(err, next, {
        defaultStatus: 500,
        fallbackMessage: 'Unable to process password reset request.',
      });
    }
  }
);

// POST /api/auth/password-reset/verify-otp
router.post(
  '/password-reset/verify-otp',
  requirePreAuthCsrf,
  otpVerifyRateLimiter,
  async (req, res: Response, next: NextFunction) => {
    try {
      const parseResult = passwordResetVerifyOtpSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid verification code',
        });
      }

      const result = await PasswordResetService.verifyPasswordResetOtp(
        parseResult.data.email,
        parseResult.data.otp
      );
      return res.json({
        success: true,
        message: 'Verification code confirmed.',
        data: result,
      });
    } catch (err: unknown) {
      return forwardRouteError(err, next, {
        defaultStatus: 500,
        fallbackMessage: 'Unable to verify password reset code.',
      });
    }
  }
);

// POST /api/auth/password-reset/confirm
router.post(
  '/password-reset/confirm',
  requirePreAuthCsrf,
  otpVerifyRateLimiter,
  async (req, res: Response, next: NextFunction) => {
    try {
      const parseResult = passwordResetConfirmSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          success: false,
          error: parseResult.error.issues?.[0]?.message || 'Invalid password reset request',
        });
      }

      const result = await PasswordResetService.confirmPasswordReset(
        parseResult.data.email,
        parseResult.data.resetToken,
        parseResult.data.newPassword
      );
      clearSessionCookies(res);
      return res.json({
        success: true,
        message: result.message,
      });
    } catch (err: unknown) {
      return forwardRouteError(err, next, {
        defaultStatus: 500,
        fallbackMessage: 'Unable to confirm password reset.',
      });
    }
  }
);

export default router;
