import { Router, Response, NextFunction } from 'express';
import { InsuranceService } from '../services/insurance.service.ts';
import {
  amendInsurancePolicyTermSchema,
  createInsurancePolicySchema,
  listInsurancePaymentsQuerySchema,
  listInsurancePoliciesQuerySchema,
  recordInsurancePaymentSchema,
  renewInsurancePolicySchema,
  updateInsurancePolicySchema,
} from '../utils/validation.ts';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { ApiError, forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function parseOptionalWindowDays(
  raw: unknown,
  defaultValue = 30
): { value: number; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { value: defaultValue };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { value: defaultValue, error: 'Renewal window days must be an integer between 1 and 365.' };
  }
  const num = Number.parseInt(str, 10);
  if (!Number.isInteger(num) || num < 1 || num > 365) {
    return { value: defaultValue, error: 'Renewal window days must be between 1 and 365.' };
  }
  return { value: num };
}

function mergeIdempotencyKeyFromHeader(
  req: AuthRequest
): { body: Record<string, unknown>; error?: string } {
  const rawBody =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? ({ ...(req.body as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const headerKey = req.get('Idempotency-Key');

  if (headerKey !== undefined) {
    if (rawBody.idempotencyKey === undefined || rawBody.idempotencyKey === null) {
      rawBody.idempotencyKey = headerKey;
    } else if (
      typeof rawBody.idempotencyKey === 'string' &&
      rawBody.idempotencyKey.trim() !== headerKey.trim()
    ) {
      return {
        body: rawBody,
        error: 'Idempotency-Key header does not match idempotencyKey in request body.',
      };
    }
  }

  return { body: rawBody };
}

function handleInsuranceRouteError(
  err: unknown,
  res: Response,
  next: NextFunction,
  fallbackMessage: string
) {
  if (err instanceof ApiError && err.expose && err.statusCode >= 400 && err.statusCode < 500) {
    const payload: Record<string, unknown> = {
      success: false,
      error: err.message,
    };
    if (err.code) {
      payload.code = err.code;
    }
    if (err.details) {
      payload.errors = err.details;
    }
    return res.status(err.statusCode).json(payload);
  }

  return forwardRouteError(err, next, {
    defaultStatus: 500,
    fallbackMessage,
  });
}

// ============================================================================
// GET /api/insurance/dashboard
// ============================================================================
router.get('/dashboard', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsedWindow = parseOptionalWindowDays(
      req.query.renewalWindowDays ?? req.query.windowDays,
      30
    );
    if (parsedWindow.error) {
      return res.status(400).json({
        success: false,
        error: parsedWindow.error,
        code: 'INVALID_QUERY',
      });
    }

    const dashboard = await InsuranceService.getDashboard(req.user!.id, {
      renewalWindowDays: parsedWindow.value,
    });

    return res.json({
      success: true,
      data: dashboard,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to fetch insurance dashboard');
  }
});

// ============================================================================
// GET /api/insurance/renewals
// ============================================================================
router.get('/renewals', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsedWindow = parseOptionalWindowDays(
      req.query.days ?? req.query.windowDays ?? req.query.renewalWindowDays,
      30
    );
    if (parsedWindow.error) {
      return res.status(400).json({
        success: false,
        error: parsedWindow.error,
        code: 'INVALID_QUERY',
      });
    }

    const renewals = await InsuranceService.getRenewals(req.user!.id, {
      windowDays: parsedWindow.value,
    });

    return res.json({
      success: true,
      data: renewals,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to fetch insurance renewals');
  }
});

// ============================================================================
// GET /api/insurance/payments
// ============================================================================
router.get('/payments', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = listInsurancePaymentsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues?.[0]?.message || 'Invalid payment query parameters',
        code: 'VALIDATION_ERROR',
      });
    }

    if (
      parsed.data.startDate &&
      parsed.data.endDate &&
      parsed.data.endDate < parsed.data.startDate
    ) {
      return res.status(400).json({
        success: false,
        error: 'End date cannot be before start date',
        code: 'INVALID_DATE_RANGE',
      });
    }

    const result = await InsuranceService.listPayments(req.user!.id, parsed.data);

    return res.json({
      success: true,
      data: result,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to fetch insurance payments');
  }
});

// ============================================================================
// GET /api/insurance/policies
// ============================================================================
router.get('/policies', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = listInsurancePoliciesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues?.[0]?.message || 'Invalid policy query parameters',
        code: 'VALIDATION_ERROR',
      });
    }

    const result = await InsuranceService.listPolicies(req.user!.id, parsed.data);

    return res.json({
      success: true,
      data: result,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to fetch insurance policies');
  }
});

// ============================================================================
// POST /api/insurance/policies
// ============================================================================
router.post('/policies', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = createInsurancePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues?.[0]?.message || 'Invalid insurance policy data',
        code: 'VALIDATION_ERROR',
      });
    }

    const created = await InsuranceService.createPolicy(req.user!.id, {
      ...parsed.data,
      sumInsured: parsed.data.sumInsured!,
      premiumAmount: parsed.data.premiumAmount!,
    });

    return res.status(201).json({
      success: true,
      message: 'Insurance policy created successfully',
      data: created,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to create insurance policy');
  }
});

// ============================================================================
// GET /api/insurance/policies/:id
// ============================================================================
router.get('/policies/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const parsedWindow = parseOptionalWindowDays(
      req.query.renewalWindowDays ?? req.query.windowDays,
      30
    );
    if (parsedWindow.error) {
      return res.status(400).json({
        success: false,
        error: parsedWindow.error,
        code: 'INVALID_QUERY',
      });
    }

    const detail = await InsuranceService.getPolicyDetail(req.user!.id, req.params.id, {
      renewalWindowDays: parsedWindow.value,
    });
    if (!detail) {
      return res.status(404).json({
        success: false,
        error: 'Insurance policy not found.',
        code: 'POLICY_NOT_FOUND',
      });
    }

    return res.json({
      success: true,
      data: detail,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to fetch insurance policy details');
  }
});

// ============================================================================
// PATCH /api/insurance/policies/:id
// ============================================================================
router.patch('/policies/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const parsed = updateInsurancePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues?.[0]?.message || 'Invalid insurance policy update data',
        code: 'VALIDATION_ERROR',
      });
    }

    const updated = await InsuranceService.updatePolicy(
      req.user!.id,
      req.params.id,
      parsed.data
    );

    return res.json({
      success: true,
      message: 'Insurance policy updated successfully',
      data: updated,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to update insurance policy');
  }
});

// ============================================================================
// DELETE /api/insurance/policies/:id
// ============================================================================
router.delete('/policies/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const rawMode = req.query.mode === undefined ? 'auto' : String(req.query.mode).trim().toLowerCase();
    if (rawMode !== 'auto' && rawMode !== 'archive' && rawMode !== 'delete') {
      return res.status(400).json({
        success: false,
        error: 'Delete mode must be one of: auto, archive, delete',
        code: 'INVALID_QUERY',
      });
    }

    const result = await InsuranceService.deletePolicy(req.user!.id, req.params.id, rawMode);

    return res.json({
      success: true,
      action: result.action,
      message: result.message,
      data: result.policy ?? null,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to delete insurance policy');
  }
});

// ============================================================================
// POST /api/insurance/policies/:id/archive
// ============================================================================
router.post('/policies/:id/archive', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const archived = await InsuranceService.archivePolicy(req.user!.id, req.params.id);

    return res.json({
      success: true,
      message: 'Insurance policy archived successfully',
      data: archived,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to archive insurance policy');
  }
});

// ============================================================================
// POST /api/insurance/policies/:id/restore
// ============================================================================
router.post('/policies/:id/restore', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const restored = await InsuranceService.restorePolicy(req.user!.id, req.params.id);

    return res.json({
      success: true,
      message: 'Insurance policy restored successfully',
      data: restored,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to restore insurance policy');
  }
});

// ============================================================================
// POST /api/insurance/policies/:id/terms/amend
// ============================================================================
router.post(
  '/policies/:id/terms/amend',
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid policy ID format',
          code: 'INVALID_POLICY_ID',
        });
      }

      const parsed = amendInsurancePolicyTermSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: parsed.error.issues?.[0]?.message || 'Invalid term amendment payload',
          code: 'VALIDATION_ERROR',
        });
      }

      const result = await InsuranceService.amendCurrentTerm(
        req.user!.id,
        req.params.id,
        parsed.data
      );

      return res.json({
        success: true,
        message: 'Current policy term amended and recorded in audit trail',
        data: result,
      });
    } catch (err: unknown) {
      return handleInsuranceRouteError(err, res, next, 'Failed to amend current policy term');
    }
  }
);

// ============================================================================
// POST /api/insurance/policies/:id/renew
// ============================================================================
router.post('/policies/:id/renew', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid policy ID format',
        code: 'INVALID_POLICY_ID',
      });
    }

    const merged = mergeIdempotencyKeyFromHeader(req);
    if (merged.error) {
      return res.status(400).json({
        success: false,
        error: merged.error,
        code: 'VALIDATION_ERROR',
      });
    }

    const parsed = renewInsurancePolicySchema.safeParse(merged.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues?.[0]?.message || 'Invalid policy renewal payload',
        code: 'VALIDATION_ERROR',
      });
    }

    const result = await InsuranceService.renewPolicy(
      req.user!.id,
      req.params.id,
      parsed.data
    );

    return res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      message: result.deduplicated
        ? 'Policy renewal already processed for this idempotency key'
        : 'Insurance policy renewed successfully',
      deduplicated: result.deduplicated,
      data: result,
    });
  } catch (err: unknown) {
    return handleInsuranceRouteError(err, res, next, 'Failed to renew insurance policy');
  }
});

// ============================================================================
// GET /api/insurance/policies/:id/payments
// ============================================================================
router.get(
  '/policies/:id/payments',
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid policy ID format',
          code: 'INVALID_POLICY_ID',
        });
      }

      const parsed = listInsurancePaymentsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: parsed.error.issues?.[0]?.message || 'Invalid payment query parameters',
          code: 'VALIDATION_ERROR',
        });
      }

      if (
        parsed.data.startDate &&
        parsed.data.endDate &&
        parsed.data.endDate < parsed.data.startDate
      ) {
        return res.status(400).json({
          success: false,
          error: 'End date cannot be before start date',
          code: 'INVALID_DATE_RANGE',
        });
      }

      await InsuranceService.assertPolicyOwnership(req.user!.id, req.params.id);

      const result = await InsuranceService.listPayments(req.user!.id, {
        ...parsed.data,
        policyId: req.params.id,
      });

      return res.json({
        success: true,
        data: result,
      });
    } catch (err: unknown) {
      return handleInsuranceRouteError(err, res, next, 'Failed to fetch policy payments');
    }
  }
);

// ============================================================================
// POST /api/insurance/policies/:id/payments
// ============================================================================
router.post(
  '/policies/:id/payments',
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid policy ID format',
          code: 'INVALID_POLICY_ID',
        });
      }

      const merged = mergeIdempotencyKeyFromHeader(req);
      if (merged.error) {
        return res.status(400).json({
          success: false,
          error: merged.error,
          code: 'VALIDATION_ERROR',
        });
      }

      const parsed = recordInsurancePaymentSchema.safeParse(merged.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: parsed.error.issues?.[0]?.message || 'Invalid premium payment payload',
          code: 'VALIDATION_ERROR',
        });
      }

      const result = await InsuranceService.recordPayment(req.user!.id, req.params.id, {
        ...parsed.data,
        amountPaid: parsed.data.amountPaid!,
      });

      return res.status(result.deduplicated ? 200 : 201).json({
        success: true,
        message: result.deduplicated
          ? 'Premium payment already recorded for this idempotency key'
          : 'Premium payment recorded successfully',
        deduplicated: result.deduplicated,
        data: result.payment,
      });
    } catch (err: unknown) {
      return handleInsuranceRouteError(err, res, next, 'Failed to record premium payment');
    }
  }
);

export default router;
