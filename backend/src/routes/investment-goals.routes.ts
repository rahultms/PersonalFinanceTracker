import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import {
  investmentGoalSchema,
  updateInvestmentGoalSchema,
  contributeGoalSchema,
} from '../utils/validation.ts';
import { InvestmentGoalsService } from '../services/investment-goals.service.ts';

const router = Router();

// All investment goals routes require authenticated user
router.use(requireAuth);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'An unexpected error occurred';
}

function handleGoalError(res: Response, err: unknown) {
  const message = getErrorMessage(err);
  if (
    message.includes('Linked investment account not found') ||
    message.includes('Target date') ||
    message.includes('Cannot set goal status to COMPLETED') ||
    message.includes('Contribution amount must be')
  ) {
    return res.status(400).json({ success: false, error: message });
  }
  if (message.includes('not found') || message.includes('access denied')) {
    return res.status(404).json({ success: false, error: message });
  }
  return res.status(500).json({ success: false, error: message });
}

// ============================================================================
// 1. Overview Summary & Listing
// ============================================================================

/**
 * GET /api/investment-goals/summary
 * Aggregate user goals summary statistics
 */
router.get('/summary', async (req: AuthRequest, res: Response) => {
  try {
    const summary = await InvestmentGoalsService.getGoalsSummary(req.user!.id);
    res.json({ success: true, data: summary });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * GET /api/investment-goals
 * List goals with optional filters (status, goalType)
 */
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const filters: { status?: string; goalType?: string } = {};
    if (req.query.status) filters.status = String(req.query.status).toUpperCase();
    if (req.query.goalType) filters.goalType = String(req.query.goalType).toUpperCase();

    const goals = await InvestmentGoalsService.listGoals(req.user!.id, filters);
    res.json({ success: true, data: goals });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

// ============================================================================
// 2. Individual Goal Operations
// ============================================================================

/**
 * GET /api/investment-goals/:id
 * Retrieve a specific goal with full metrics
 */
router.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid goal ID format' });
    }

    const goal = await InvestmentGoalsService.getGoalById(req.user!.id, id);
    if (!goal) {
      return res.status(404).json({ success: false, error: 'Investment goal not found' });
    }

    res.json({ success: true, data: goal });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * POST /api/investment-goals
 * Create a new goal
 */
router.post('/', async (req: AuthRequest, res: Response) => {
  try {
    const parsed = investmentGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || 'Validation failed',
        errors: parsed.error.issues,
      });
    }

    const newGoal = await InvestmentGoalsService.createGoal(req.user!.id, parsed.data);
    res.status(201).json({ success: true, data: newGoal });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * PATCH /api/investment-goals/:id
 * Update an existing goal
 */
router.patch('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid goal ID format' });
    }

    const parsed = updateInvestmentGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || 'Validation failed',
        errors: parsed.error.issues,
      });
    }

    const updated = await InvestmentGoalsService.updateGoal(req.user!.id, id, parsed.data);
    res.json({ success: true, data: updated });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * PUT /api/investment-goals/:id
 * Alias for PATCH update
 */
router.put('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid goal ID format' });
    }

    const parsed = updateInvestmentGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || 'Validation failed',
        errors: parsed.error.issues,
      });
    }

    const updated = await InvestmentGoalsService.updateGoal(req.user!.id, id, parsed.data);
    res.json({ success: true, data: updated });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * POST /api/investment-goals/:id/contribute
 * Quick balance addition or progress update
 */
router.post('/:id/contribute', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid goal ID format' });
    }

    const parsed = contributeGoalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || 'Validation failed',
      });
    }

    const updated = await InvestmentGoalsService.contributeToGoal(
      req.user!.id,
      id,
      parsed.data.amount,
      parsed.data.mode
    );
    res.json({ success: true, data: updated });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

/**
 * DELETE /api/investment-goals/:id
 * Delete a goal securely
 */
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid goal ID format' });
    }

    const deleted = await InvestmentGoalsService.deleteGoal(req.user!.id, id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Investment goal not found or access denied' });
    }

    res.json({ success: true, message: 'Investment goal deleted successfully' });
  } catch (err: unknown) {
    handleGoalError(res, err);
  }
});

export default router;
