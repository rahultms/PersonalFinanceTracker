import { Router, Response, NextFunction } from 'express';
import { AssetsService } from '../services/assets.service.ts';
import { assetSchema, updateAssetSchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// GET /api/assets
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
    const assets = await AssetsService.getUserAssets(req.user!.id, { includeInactive });
    return res.json({
      success: true,
      data: assets,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch assets',
    });
  }
});

// GET /api/assets/:id
router.get('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const asset = await AssetsService.getAssetById(req.user!.id, req.params.id);
    return res.json({
      success: true,
      data: asset,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 404,
      fallbackMessage: 'Asset not found',
    });
  }
});

// POST /api/assets
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = assetSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid asset data',
      });
    }

    const created = await AssetsService.createAsset(req.user!.id, parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Asset recorded successfully',
      data: created,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create asset',
    });
  }
});

// PUT /api/assets/:id
router.put('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parseResult = updateAssetSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid asset data',
      });
    }

    const updated = await AssetsService.updateAsset(req.user!.id, req.params.id, parseResult.data);
    return res.json({
      success: true,
      message: 'Asset updated successfully',
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update asset',
    });
  }
});

// PATCH /api/assets/:id/toggle-active
router.patch('/:id/toggle-active', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const asset = await AssetsService.getAssetById(req.user!.id, req.params.id);
    const updated = await AssetsService.updateAsset(req.user!.id, req.params.id, {
      isActive: !asset.isActive,
    });
    return res.json({
      success: true,
      message: `Asset ${updated.isActive ? 'activated' : 'deactivated'} successfully`,
      data: updated,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to toggle asset status',
    });
  }
});

// DELETE /api/assets/:id
router.delete('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await AssetsService.deleteAsset(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to delete asset',
    });
  }
});

export default router;
