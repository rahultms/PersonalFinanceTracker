import { Router, Response, NextFunction } from 'express';
import { DashboardService } from '../services/dashboard.service.ts';
import { NetWorthService } from '../services/networth.service.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/dashboard/summary
router.get('/summary', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const summary = await DashboardService.getSummary(req.user!.id);
    return res.json({
      success: true,
      data: summary,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to load dashboard summary.',
    });
  }
});

// GET /api/dashboard/net-worth-trend
router.get('/net-worth-trend', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const period = NetWorthService.parseTrendPeriod(req.query.period);
    const trend = await DashboardService.getNetWorthTrend(req.user!.id, period);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to load net worth trend.',
    });
  }
});

// GET /api/dashboard/income-expense-trend
router.get('/income-expense-trend', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const months = DashboardService.parseIncomeExpenseTrendMonths(req.query.months);
    const trend = await DashboardService.getIncomeExpenseTrend(req.user!.id, months);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to load income vs expense trend.',
    });
  }
});

// GET /api/dashboard/expense-allocation
router.get('/expense-allocation', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const period = DashboardService.parseExpenseAllocationPeriod(req.query.period);
    const allocation = await DashboardService.getExpenseAllocation(req.user!.id, period);
    return res.json({
      success: true,
      data: allocation,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to load expense allocation.',
    });
  }
});

export default router;

