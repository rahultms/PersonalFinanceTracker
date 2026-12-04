import { Router, Response } from 'express';
import { CategoriesService } from '../services/categories.service.ts';
import { categorySchema, updateCategorySchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';

const router = Router();
router.use(requireAuth);

// GET /api/categories
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive !== 'false';
    const categories = await CategoriesService.getCategories(req.user!.id, { includeInactive });
    return res.json({
      success: true,
      data: categories,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch categories',
    });
  }
});

// POST /api/categories
router.post('/', async (req: AuthRequest, res: Response) => {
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
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to create category',
    });
  }
});

// PUT /api/categories/:id
router.put('/:id', async (req: AuthRequest, res: Response) => {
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
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to update category',
    });
  }
});

// POST /api/categories/:id/reactivate
router.post('/:id/reactivate', async (req: AuthRequest, res: Response) => {
  try {
    const result = await CategoriesService.reactivateCategory(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to reactivate category',
    });
  }
});

// DELETE /api/categories/:id
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const result = await CategoriesService.deleteCategory(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
      action: result.action,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to delete category',
    });
  }
});

export default router;
