import { Router, Response, NextFunction } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { ImportExportService } from '../services/import-export.service.ts';
import {
  ApiError,
  forwardRouteError,
  isInternalOrSensitiveError,
} from '../middleware/error.middleware.ts';

const KNOWN_IMPORT_COMMIT_VALIDATION_PATTERNS: RegExp[] = [
  /^A valid previewId is required before import can be committed\.?$/i,
  /^Import preview session has expired(?: or is invalid)?\. Please preview your file again\.?$/i,
  /^This preview has already been committed\.?$/i,
  /^Import preview data integrity check failed: payload was tampered with\.?$/i,
  /^Import cannot be committed due to \d+ validation errors\.?$/i,
];

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

/**
 * GET /api/export/backup
 * Download full system JSON backup
 */
router.get('/backup', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const backup = await ImportExportService.exportFullBackup(userId);
    const filename = `wealth-os-backup-${new Date().toISOString().split('T')[0]}.json`;

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(JSON.stringify(backup, null, 2));
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to export backup.',
    });
  }
});

/**
 * GET /api/export/transactions.csv
 * Download standard transactions as CSV
 */
router.get('/transactions.csv', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const csv = await ImportExportService.exportTransactionsCsv(userId);
    const filename = `wealth-os-transactions-${new Date().toISOString().split('T')[0]}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(csv);
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to export transactions CSV.',
    });
  }
});

/**
 * GET /api/export/investments.csv
 * Download investment trades as CSV
 */
router.get('/investments.csv', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const csv = await ImportExportService.exportInvestmentsCsv(userId);
    const filename = `wealth-os-investments-${new Date().toISOString().split('T')[0]}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(csv);
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to export investments CSV.',
    });
  }
});

/**
 * POST /api/import/preview
 * Validate import file and return detailed pre-commit diff & preview
 */
router.post('/preview', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { rawData, format } = req.body;

    if (!rawData || typeof rawData !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'File content (rawData) is required and must be a string.',
      });
    }

    const preview = await ImportExportService.previewImport(userId, {
      rawData,
      format,
    });

    return res.json({
      success: true,
      data: preview,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Validation failed for the provided file.',
    });
  }
});

/**
 * POST /api/import/commit
 * Commit validated import atomically using previewId.
 * Direct payload/data submissions are strictly forbidden.
 */
router.post('/commit', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { previewId, payload, data, skipDuplicates } = req.body;

    // Reject direct payload or data submissions
    if (payload !== undefined || data !== undefined) {
      return res.status(400).json({
        success: false,
        error: 'A valid previewId is required before import can be committed.',
      });
    }

    if (!previewId || typeof previewId !== 'string' || !previewId.trim()) {
      return res.status(400).json({
        success: false,
        error: 'A valid previewId is required before import can be committed.',
      });
    }

    const result = await ImportExportService.commitImport(userId, {
      previewId: previewId.trim(),
      skipDuplicates: skipDuplicates !== false,
    });

    return res.json({
      success: true,
      data: result,
    });
  } catch (err: unknown) {
    if (isInternalOrSensitiveError(err)) {
      return forwardRouteError(err, next, {
        defaultStatus: 500,
        fallbackMessage: 'Import commit failed and was rolled back.',
      });
    }

    const msg = err instanceof Error ? err.message.trim() : '';

    if (/^Unauthorized import session\b/i.test(msg)) {
      return next(
        new ApiError(403, 'Unauthorized import session: preview belongs to a different user.', {
          code: 'FORBIDDEN',
          expose: true,
          cause: err,
        })
      );
    }

    if (KNOWN_IMPORT_COMMIT_VALIDATION_PATTERNS.some((pattern) => pattern.test(msg))) {
      return next(
        new ApiError(400, msg, {
          code: 'IMPORT_VALIDATION_ERROR',
          expose: true,
          cause: err,
        })
      );
    }

    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Import commit failed and was rolled back.',
    });
  }
});

export default router;
