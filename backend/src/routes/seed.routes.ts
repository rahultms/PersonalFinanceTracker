import { Router, Request, Response, NextFunction } from 'express';
import { seedDemoData, getDemoCredentials } from '../db/seed.ts';
import { AuthService } from '../services/auth.service.ts';
import { seedDemoInvestments } from '../../../scripts/seed-demo-investments.ts';
import { resetDemoInvestments } from '../../../scripts/reset-demo-investments.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { seedRateLimiter } from '../middleware/rate-limit.middleware.ts';
import { isStrongDemoSeedSecret, isStrongDemoUserPassword } from '../config/env.ts';
import { constantTimeEqualSecret } from '../utils/auth.ts';
import { logSafeServerError } from '../middleware/error.middleware.ts';

const router = Router();

/**
 * Blocks demo seed endpoints in production unless ENABLE_DEMO_SEED=true AND strong
 * production demo configuration is present.
 */
function requireDemoSeedAllowed(_req: Request, res: Response, next: NextFunction) {
  if (process.env.NODE_ENV !== 'production') {
    return next();
  }

  if (process.env.ENABLE_DEMO_SEED !== 'true') {
    return res.status(403).json({
      success: false,
      error: 'Demo seeding endpoints are disabled in production.',
    });
  }

  const demoPassword = (process.env.DEMO_USER_PASSWORD || '').trim();
  if (!isStrongDemoUserPassword(demoPassword)) {
    return res.status(403).json({
      success: false,
      error:
        'Production demo seeding requires a strong, non-default DEMO_USER_PASSWORD (minimum 12 characters).',
    });
  }

  return next();
}

/**
 * In production, POST /api/seed/demo must be explicitly authorized via a strong DEMO_SEED_SECRET
 * passed in the X-Demo-Seed-Secret header so enabling ENABLE_DEMO_SEED cannot expose
 * unrestricted anonymous demo-account creation or resets.
 */
function requireProductionSeedSecret(req: Request, res: Response, next: NextFunction) {
  if (process.env.NODE_ENV !== 'production') {
    return next();
  }

  const configuredSecret = (process.env.DEMO_SEED_SECRET || '').trim();
  if (!isStrongDemoSeedSecret(configuredSecret)) {
    return res.status(403).json({
      success: false,
      error:
        'Production demo seeding requires a strong DEMO_SEED_SECRET (minimum 24 characters) to be configured.',
    });
  }

  const rawHeader = req.headers['x-demo-seed-secret'];
  const providedSecret = typeof rawHeader === 'string' ? rawHeader.trim() : '';
  if (!providedSecret || !constantTimeEqualSecret(providedSecret, configuredSecret)) {
    return res.status(403).json({
      success: false,
      error: 'Unauthorized demo seed request.',
    });
  }

  return next();
}

router.use(requireDemoSeedAllowed);
router.use(seedRateLimiter);

// POST /api/seed/demo
router.post('/demo', requireProductionSeedSecret, async (req: Request, res: Response) => {
  try {
    const seeded = await seedDemoData();

    // In production, never issue a session token directly from a seed endpoint;
    // callers must authenticate through standard POST /api/auth/login.
    if (process.env.NODE_ENV === 'production') {
      return res.json({
        success: true,
        message: 'Demo dataset populated. Sign in via standard authentication to start a session.',
        data: {
          seeded: true,
          email: seeded.email,
        },
      });
    }

    // Preserve 1-click local development/preview demo login experience
    const { email, password } = getDemoCredentials();
    const { user, token } = await AuthService.login({ email, password });

    return res.json({
      success: true,
      message: 'Demo dataset populated and user authenticated successfully.',
      data: { user, token },
    });
  } catch (err: any) {
    logSafeServerError('Seed error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Failed to seed demo data',
    });
  }
});

// POST /api/seed/demo-investments (requires authenticated demo user)
router.post('/demo-investments', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { email: demoEmail } = getDemoCredentials();
    if (req.user!.email.toLowerCase() !== demoEmail.toLowerCase()) {
      return res.status(403).json({
        success: false,
        error: 'Only the demo account may run demo investment seeding.',
      });
    }

    const result = await seedDemoInvestments();
    return res.json({
      success: true,
      message: 'Demo investments seeded successfully.',
      data: result,
    });
  } catch (err: any) {
    logSafeServerError('Demo investment seed error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Failed to seed demo investments',
    });
  }
});

// POST /api/seed/reset-demo-investments (requires authenticated demo user)
router.post('/reset-demo-investments', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { email: demoEmail } = getDemoCredentials();
    if (req.user!.email.toLowerCase() !== demoEmail.toLowerCase()) {
      return res.status(403).json({
        success: false,
        error: 'Only the demo account may reset demo investments.',
      });
    }

    const result = await resetDemoInvestments();
    return res.json({
      success: true,
      message: 'Demo investments reset successfully and Demo Bank Account restored to ₹500,000.',
      data: result,
    });
  } catch (err: any) {
    logSafeServerError('Demo investment reset error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Failed to reset demo investments',
    });
  }
});

export default router;
