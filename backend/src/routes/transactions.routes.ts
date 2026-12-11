import { Router, Response, NextFunction } from 'express';
import { TransactionsService } from '../services/transactions.service.ts';
import { transactionSchema, updateTransactionSchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/transactions
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { type, accountId, categoryId, startDate, endDate, search, sortBy, limit, offset, page } = req.query;

    if (startDate !== undefined && typeof startDate !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Invalid startDate: expected a single date string.',
      });
    }
    if (endDate !== undefined && typeof endDate !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Invalid endDate: expected a single date string.',
      });
    }

    const startDateStr = typeof startDate === 'string' ? startDate : undefined;
    const endDateStr = typeof endDate === 'string' ? endDate : undefined;

    const parsedLimit = limit !== undefined ? parseInt(String(limit), 10) : 25;
    const limitNum = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 25;
    const parsedPage = page !== undefined ? parseInt(String(page), 10) : 1;
    const pageNum = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const parsedOffset = offset !== undefined ? parseInt(String(offset), 10) : (pageNum - 1) * limitNum;
    const offsetNum = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const result = await TransactionsService.getTransactions(req.user!.id, {
      type: type as string,
      accountId: accountId as string,
      categoryId: categoryId as string,
      startDate: startDateStr,
      endDate: endDateStr,
      search: search as string,
      sortBy: sortBy as any,
      limit: limitNum,
      offset: offsetNum,
    });

    const totalPages = Math.max(1, Math.ceil(result.total / result.limit));

    return res.json({
      success: true,
      data: {
        items: result.items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        page: pageNum,
        totalPages,
      },
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch transactions',
    });
  }
});

// GET /api/transactions/:id
router.get('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const transaction = await TransactionsService.getTransactionById(req.user!.id, req.params.id);
    return res.json({
      success: true,
      data: transaction,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 404,
      fallbackMessage: 'Transaction not found',
    });
  }
});

// POST /api/transactions
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = transactionSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid transaction data',
      });
    }

    const created = await TransactionsService.createTransaction(req.user!.id, parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Transaction recorded successfully',
      data: created,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create transaction',
    });
  }
});

// PUT /api/transactions/:id
router.put('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = updateTransactionSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid transaction data',
      });
    }

    const updated = await TransactionsService.updateTransaction(
      req.user!.id,
      req.params.id,
      parseResult.data
    );
    return res.json({
      success: true,
      message: 'Transaction updated successfully',
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update transaction',
    });
  }
});

// DELETE /api/transactions/:id
router.delete('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await TransactionsService.deleteTransaction(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to delete transaction',
    });
  }
});

export default router;
