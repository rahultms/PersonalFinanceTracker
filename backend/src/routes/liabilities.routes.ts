import { Router, Response } from 'express';
import { LiabilitiesService } from '../services/liabilities.service.ts';
import { liabilitySchema, updateLiabilitySchema } from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';

const router = Router();
router.use(requireAuth);

// GET /api/liabilities
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
    const liabilities = await LiabilitiesService.getUserLiabilities(req.user!.id, { includeInactive });
    return res.json({
      success: true,
      data: liabilities,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch liabilities',
    });
  }
});

// GET /api/liabilities/:id
router.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const liability = await LiabilitiesService.getLiabilityById(req.user!.id, req.params.id);
    return res.json({
      success: true,
      data: liability,
    });
  } catch (err: any) {
    return res.status(404).json({
      success: false,
      error: err.message || 'Liability not found',
    });
  }
});

// POST /api/liabilities
router.post('/', async (req: AuthRequest, res: Response) => {
  try {
    const parseResult = liabilitySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid liability data',
      });
    }

    const created = await LiabilitiesService.createLiability(req.user!.id, parseResult.data);
    return res.status(201).json({
      success: true,
      message: 'Liability recorded successfully',
      data: created,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to record liability',
    });
  }
});

// PUT /api/liabilities/:id
router.put('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const parseResult = updateLiabilitySchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        error: parseResult.error.issues?.[0]?.message || 'Invalid liability data',
      });
    }

    const updated = await LiabilitiesService.updateLiability(
      req.user!.id,
      req.params.id,
      parseResult.data
    );
    return res.json({
      success: true,
      message: 'Liability updated successfully',
      data: updated,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to update liability',
    });
  }
});

// PATCH /api/liabilities/:id/toggle-active
router.patch('/:id/toggle-active', async (req: AuthRequest, res: Response) => {
  try {
    const liability = await LiabilitiesService.getLiabilityById(req.user!.id, req.params.id);
    const updated = await LiabilitiesService.updateLiability(req.user!.id, req.params.id, {
      isActive: !liability.isActive,
    });
    return res.json({
      success: true,
      message: `Liability ${updated.isActive ? 'activated' : 'deactivated'} successfully`,
      data: updated,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to toggle liability status',
    });
  }
});

// DELETE /api/liabilities/:id
router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const result = await LiabilitiesService.deleteLiability(req.user!.id, req.params.id);
    return res.json({
      success: true,
      message: result.message,
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: err.message || 'Failed to delete liability',
    });
  }
});

export default router;
