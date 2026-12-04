import { Router, Response } from 'express';
import { NetWorthService } from '../services/networth.service.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';

const router = Router();
router.use(requireAuth);

// GET /api/net-worth/summary
router.get('/summary', async (req: AuthRequest, res: Response) => {
  try {
    const summary = await NetWorthService.calculateNetWorth(req.user!.id);
    return res.json({
      success: true,
      data: summary,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to calculate net worth',
    });
  }
});

// GET /api/net-worth/asset-allocation
router.get('/asset-allocation', async (req: AuthRequest, res: Response) => {
  try {
    const allocation = await NetWorthService.getAssetAllocation(req.user!.id);
    return res.json({
      success: true,
      data: allocation,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to calculate asset allocation',
    });
  }
});

// GET /api/net-worth/liability-breakdown
router.get('/liability-breakdown', async (req: AuthRequest, res: Response) => {
  try {
    const breakdown = await NetWorthService.getLiabilityBreakdown(req.user!.id);
    return res.json({
      success: true,
      data: breakdown,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to calculate liability breakdown',
    });
  }
});

// GET /api/net-worth/trend
router.get('/trend', async (req: AuthRequest, res: Response) => {
  try {
    const period = (req.query.period as '6M' | '1Y') || '6M';
    const trend = await NetWorthService.getNetWorthTrend(req.user!.id, period);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch net worth trend',
    });
  }
});

// POST /api/net-worth/snapshot
router.post('/snapshot', async (req: AuthRequest, res: Response) => {
  try {
    const snapshot = await NetWorthService.recordSnapshot(req.user!.id, req.body?.date);
    return res.status(201).json({
      success: true,
      message: 'Net worth snapshot recorded successfully',
      data: snapshot,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to record snapshot',
    });
  }
});

export default router;
