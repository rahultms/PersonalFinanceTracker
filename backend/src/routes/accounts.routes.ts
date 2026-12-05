import { Router, Response, NextFunction } from 'express';
import { AccountsService } from '../services/accounts.service.ts';
import { accountSchema, updateAccountSchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/accounts
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const accounts = await AccountsService.getUserAccounts(req.user!.id);
    return res.json({
      success: true,
      data: accounts,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch accounts',
    });
  }
});

// GET /api/accounts/:id
router.get('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const account = await AccountsService.getAccountById(req.user!.id, req.params.id);
    return res.json({
      success: true,
      data: account,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 404,
      fallbackMessage: 'Account not found',
    });
  }
});

// POST /api/accounts
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = accountSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid account data',
      });
    }

    const created = await AccountsService.createAccount(req.user!.id, parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Account created successfully',
      data: created,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create account',
    });
  }
});

// PUT /api/accounts/:id
router.put('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = updateAccountSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid account data',
      });
    }

    const updated = await AccountsService.updateAccount(req.user!.id, req.params.id, parseResult.data);
    return res.json({
      success: true,
      message: 'Account updated successfully',
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update account',
    });
  }
});

// POST /api/accounts/:id/reconcile
router.post('/:id/reconcile', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const updated = await AccountsService.recalculateBalance(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: 'Account balance successfully reconciled against transaction ledger.',
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to reconcile account',
    });
  }
});

// DELETE /api/accounts/:id
router.delete('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await AccountsService.deleteAccount(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to delete account',
    });
  }
});

export default router;
