import { Router, Response } from 'express';
import { TransactionsService } from '../services/transactions.service.ts';
import { transactionSchema, updateTransactionSchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';

const router = Router();
router.use(requireAuth);

// GET /api/transactions
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const { type, accountId, categoryId, startDate, endDate, search, sortBy, limit, offset, page } = req.query;
    const limitNum = limit ? parseInt(limit as string, 10) : 25;
    const pageNum = page ? Math.max(1, parseInt(page as string, 10)) : 1;
    const offsetNum = offset ? parseInt(offset as string, 10) : (pageNum - 1) * limitNum;

    const result = await TransactionsService.getTransactions(req.user!.id, {
      type: type as string,
      accountId: accountId as string,
      categoryId: categoryId as string,
      startDate: startDate as string,
      endDate: endDate as string,
      search: search as string,
      sortBy: sortBy as any,
      limit: limitNum,
      offset: offsetNum,
    });

    const totalPages = Math.max(1, Math.ceil(result.total / limitNum));

    return res.json({
      success: true,
      data: {
        items: result.items,
        total: result.total,
        limit: limitNum,
        offset: offsetNum,
        page: pageNum,
        totalPages,
      },
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch transactions',
    });
  }
});

// GET /api/transactions/:id
router.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const transaction = await TransactionsService.getTransactionById(req.user!.id, req.params.id);
    return res.json({
      success: true,
      data: transaction,
    });
  } catch (err: any) {
    return res.status(404).json({
      success: false,
      error: err.message || 'Transaction not found',
    });
  }
});

// POST /api/transactions
router.post('/', async (req: AuthRequest, res: Response) => {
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
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to create transaction',
    });
  }
});

// PUT /api/transactions/:id
router.put('/:id', async (req: AuthRequest, res: Response) => {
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
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to update transaction',
    });
  }
});

// DELETE /api/transactions/:id
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const result = await TransactionsService.deleteTransaction(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to delete transaction',
    });
  }
});

export default router;
