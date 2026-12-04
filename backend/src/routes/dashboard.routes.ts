import { Router, Response } from 'express';
import { DashboardService } from '../services/dashboard.service.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';

const router = Router();
router.use(requireAuth);

// GET /api/dashboard/summary
router.get('/summary', async (req: AuthRequest, res: Response) => {
  try {
    const summary = await DashboardService.getSummary(req.user!.id);
    return res.json({
      success: true,
      data: summary,
    });
  } catch (err: any) {
    console.error('Dashboard error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to load dashboard summary',
    });
  }
});

// GET /api/dashboard/net-worth-trend
router.get('/net-worth-trend', async (req: AuthRequest, res: Response) => {
  try {
    const period = (req.query.period as '6M' | '1Y') || '6M';
    const trend = await DashboardService.getNetWorthTrend(req.user!.id, period);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: any) {
    console.error('Net worth trend error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to load net worth trend',
    });
  }
});

// GET /api/dashboard/income-expense-trend
router.get('/income-expense-trend', async (req: AuthRequest, res: Response) => {
  try {
    const months = req.query.months ? parseInt(req.query.months as string, 10) : 6;
    const trend = await DashboardService.getIncomeExpenseTrend(req.user!.id, months);
    return res.json({
      success: true,
      data: trend,
    });
  } catch (err: any) {
    console.error('Income expense trend error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to load income vs expense trend',
    });
  }
});

// GET /api/dashboard/expense-allocation
router.get('/expense-allocation', async (req: AuthRequest, res: Response) => {
  try {
    const period = (req.query.period as 'current_month' | 'last_30_days' | 'all_time') || 'current_month';
    const allocation = await DashboardService.getExpenseAllocation(req.user!.id, period);
    return res.json({
      success: true,
      data: allocation,
    });
  } catch (err: any) {
    console.error('Expense allocation error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to load expense allocation',
    });
  }
});

export default router;

