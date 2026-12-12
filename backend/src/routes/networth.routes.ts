import { Router, Response, NextFunction } from 'express';
import { NetWorthService } from '../services/networth.service.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { ApiError, forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/net-worth/summary
router.get('/summary', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const summary = await NetWorthService.calculateNetWorth(req.user!.id);
    return res.json({
      success: true,
      data: summary,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to calculate net worth.',
    });
  }
});

// GET /api/net-worth/asset-allocation
router.get('/asset-allocation', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const allocation = await NetWorthService.getAssetAllocation(req.user!.id);
    return res.json({
      success: true,
      data: allocation,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to calculate asset allocation.',
    });
  }
});

// GET /api/net-worth/liability-breakdown
router.get('/liability-breakdown', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const breakdown = await NetWorthService.getLiabilityBreakdown(req.user!.id);
    return res.json({
      success: true,
      data: breakdown,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to calculate liability breakdown.',
    });
  }
});

// GET /api/net-worth/trend
router.get('/trend', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const period = NetWorthService.parseTrendPeriod(req.query.period);
    const trend = await NetWorthService.getNetWorthTrend(req.user!.id, period);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch net worth trend.',
    });
  }
});

// POST /api/net-worth/snapshot
router.post('/snapshot', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (
      req.body !== undefined &&
      (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body))
    ) {
      throw new ApiError(400, 'Invalid request body: expected a JSON object.');
    }
    const snapshot = await NetWorthService.recordSnapshot(req.user!.id, req.body?.date);
    return res.status(201).json({
      success: true,
      message: 'Net worth snapshot recorded successfully',
      data: snapshot,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to record snapshot.',
    });
  }
});

export default router;
