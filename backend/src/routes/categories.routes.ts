import { Router, Response, NextFunction } from 'express';
import { CategoriesService } from '../services/categories.service.ts';
import { categorySchema, updateCategorySchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/categories
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const includeInactive = req.query.includeInactive !== 'false';
    const categories = await CategoriesService.getCategories(req.user!.id, { includeInactive });
    return res.json({
      success: true,
      data: categories,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch categories',
    });
  }
});

// POST /api/categories
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = categorySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid category data',
      });
    }

    const created = await CategoriesService.createCategory(req.user!.id, parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Category created successfully',
      data: created,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create category',
    });
  }
});

// PUT /api/categories/:id
router.put('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = updateCategorySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid category data',
      });
    }

    const updated = await CategoriesService.updateCategory(req.user!.id, req.params.id, parseResult.data);
    return res.json({
      success: true,
      message: 'Category updated successfully',
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update category',
    });
  }
});

// POST /api/categories/:id/reactivate
router.post('/:id/reactivate', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await CategoriesService.reactivateCategory(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to reactivate category',
    });
  }
});

// DELETE /api/categories/:id
router.delete('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await CategoriesService.deleteCategory(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
      action: result.action,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to delete category',
    });
  }
});

export default router;
