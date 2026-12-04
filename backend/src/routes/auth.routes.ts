import { Router, Response, NextFunction } from 'express';
import { AuthService } from '../services/auth.service.ts';
import { PasswordResetService, OtpSecurityError } from '../services/password-reset.service.ts';
import {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
  passwordResetRequestSchema,
  passwordResetVerifyOtpSchema,
  passwordResetConfirmSchema,
} from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import {
  loginRateLimiter,
  registerRateLimiter,
  otpRequestRateLimiter,
  otpVerifyRateLimiter,
} from '../middleware/rate-limit.middleware.ts';
import { forwardRouteError, logSafeServerError } from '../middleware/error.middleware.ts';

const router = Router();

// POST /api/auth/register
router.post('/register', registerRateLimiter, async (req, res: Response, next: NextFunction) => {
  try {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid input data',
      });
    }

    const { user, token } = await AuthService.register(parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Account registered successfully',
      data: { user, token },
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
});

// POST /api/auth/login
router.post('/login', loginRateLimiter, async (req, res: Response) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid credentials',
      });
    }

    const { user, token } = await AuthService.login(parseResult.data);
    return res.json({
      success: true,
      message: 'Logged in successfully',
      data: { user, token },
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
router.put('/profile', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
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
});

// POST /api/auth/change-password
router.post('/change-password', requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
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
    return res.json({
      success: true,
      message: 'Password updated and previous sessions invalidated.',
      data: result,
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
});

// POST /api/auth/logout (revokes active JWT token immediately)
router.post('/logout', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await AuthService.revokeToken(
      req.user!.id,
      req.authToken!.jti,
      req.authToken!.exp
    );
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
});

// POST /api/auth/logout-all (invalidates all issued tokens for the authenticated user)
router.post('/logout-all', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await AuthService.revokeAllSessions(req.user!.id);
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
});

// POST /api/auth/password-reset/request
router.post('/password-reset/request', otpRequestRateLimiter, async (req, res: Response) => {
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
  } catch (err: any) {
    if (err instanceof OtpSecurityError) {
      if (err.retryAfterSeconds) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
        ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
      });
    }
    logSafeServerError('Password reset request error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Unable to process password reset request.',
    });
  }
});

// POST /api/auth/password-reset/verify-otp
router.post('/password-reset/verify-otp', otpVerifyRateLimiter, async (req, res: Response) => {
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
  } catch (err: any) {
    if (err instanceof OtpSecurityError) {
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
      });
    }
    logSafeServerError('Password reset verify error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 400,
    });
    return res.status(400).json({
      success: false,
      error: 'Invalid or expired verification code.',
    });
  }
});

// POST /api/auth/password-reset/confirm
router.post('/password-reset/confirm', otpVerifyRateLimiter, async (req, res: Response) => {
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
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: any) {
    if (err instanceof OtpSecurityError) {
      return res.status(err.statusCode).json({
        success: false,
        error: err.message,
      });
    }
    logSafeServerError('Password reset confirm error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 400,
    });
    return res.status(400).json({
      success: false,
      error: 'Invalid or expired password reset session.',
    });
  }
});

export default router;
