import { Router, NextFunction } from 'express';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { CorporateActionsService } from '../services/corporate-actions.service.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();

// Apply authentication and CSRF middleware to all corporate action endpoints
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

/**
 * POST /api/corporate-actions/preview
 * Validate payload and generate preview of affected accounts & holdings
 */
router.post('/preview', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const preview = await CorporateActionsService.previewCorporateAction(userId, req.body);
    return res.json({ success: true, data: preview });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to preview corporate action.',
    });
  }
});

/**
 * POST /api/corporate-actions/validate
 * Alias for /preview
 */
router.post('/validate', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const preview = await CorporateActionsService.previewCorporateAction(userId, req.body);
    return res.json({ success: true, data: preview });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to validate corporate action.',
    });
  }
});

/**
 * POST /api/corporate-actions
 * Create corporate action (defaults to DRAFT)
 */
router.post('/', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const action = await CorporateActionsService.createCorporateAction(userId, req.body);
    return res.status(201).json({ success: true, data: action });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create corporate action.',
    });
  }
});

/**
 * GET /api/corporate-actions
 * List corporate actions for user (with optional filters: instrumentId, status)
 */
router.get('/', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const { instrumentId, status } = req.query;
    const actions = await CorporateActionsService.getCorporateActions(userId, {
      instrumentId: instrumentId ? String(instrumentId) : undefined,
      status: status ? String(status) : undefined,
    });
    return res.json({ success: true, data: actions });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve corporate actions.',
    });
  }
});

/**
 * GET /api/corporate-actions/:id
 * Get corporate action by ID with audit adjustments
 */
router.get('/:id', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const result = await CorporateActionsService.getCorporateActionById(userId, req.params.id);
    if (!result) {
      return res.status(404).json({ success: false, error: 'Corporate action not found.' });
    }
    return res.json({ success: true, data: result });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve corporate action.',
    });
  }
});

/**
 * POST /api/corporate-actions/:id/apply
 * Apply corporate action (atomically, idempotently)
 */
router.post('/:id/apply', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const result = await CorporateActionsService.applyCorporateAction(userId, req.params.id, req.body);
    return res.json({ success: true, data: result });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to apply corporate action.',
    });
  }
});

/**
 * GET /api/corporate-actions/:id/adjustments
 * Get audit adjustments for corporate action
 */
router.get('/:id/adjustments', async (req: any, res, next: NextFunction) => {
  try {
    const userId = req.user.id;
    const adjustments = await CorporateActionsService.getCorporateActionAdjustments(userId, req.params.id);
    return res.json({ success: true, data: adjustments });
  } catch (error: unknown) {
    return forwardRouteError(error, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve corporate action adjustments.',
    });
  }
});

export default router;
