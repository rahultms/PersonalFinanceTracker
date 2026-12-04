import type { Request, Response, NextFunction } from 'express';

export interface ApiErrorOptions {
  code?: string;
  expose?: boolean;
  details?: unknown;
  retryAfterSeconds?: number;
  cause?: unknown;
}

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;
  public readonly expose: boolean;
  public readonly details?: unknown;
  public readonly retryAfterSeconds?: number;
  public readonly originalCause?: unknown;

  constructor(statusCode: number, message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = options.code;
    this.expose = options.expose ?? statusCode < 500;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.originalCause = options.cause;
  }
}

export function isProductionMode(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * Redacts credentials, connection strings, tokens, OTPs, passwords, and hashes
 * from text before writing to server logs or development diagnostic responses.
 */
export function sanitizeSensitiveText(input: unknown): string {
  const raw =
    input instanceof Error
      ? input.message
      : typeof input === 'string'
        ? input
        : input === undefined || input === null
          ? ''
          : String(input);

  if (!raw) return '';

  return raw
    // Database / service URLs with embedded credentials
    .replace(/((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/)([^/\s@]+@)/gi, '$1***:***@')
    // Bearer tokens in Authorization header strings
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    // JWT tokens (header.payload.signature)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    // bcrypt hashes
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '[REDACTED_HASH]')
    // JSON-serialized sensitive properties
    .replace(
      /("(?:password|currentPassword|newPassword|passwordHash|password_hash|otp|otpHash|otp_hash|resetToken|reset_token|resetTokenHash|token|accessToken|refreshToken|authorization|secret|authSecret|jwtSecret|apiKey|api_key|demoSeedSecret|demoUserPassword)"\s*:\s*)"[^"]*"/gi,
      '$1"[REDACTED]"'
    )
    // Key=value or key: value sensitive pairs
    .replace(
      /\b(password|passwd|pwd|secret|auth_secret|jwt_secret|demo_seed_secret|demo_user_password|api_key|apikey|token|reset_token|resetToken|otp|authorization)\s*([=:])\s*([^\s,;&'"}\]]+)/gi,
      '$1$2[REDACTED]'
    );
}

const PG_SQLSTATE_REGEX = /^[0-9A-Z]{5}$/;

const NODE_SYSTEM_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EACCES',
  'EPERM',
  'ENOENT',
  'EISDIR',
  'ENOTDIR',
  'EMFILE',
  'EPIPE',
  'ENOSPC',
  'EROFS',
]);

const INTERNAL_ERROR_PATTERNS: RegExp[] = [
  // SQL keywords & PostgreSQL internal error text
  /\b(SELECT\s+.+\s+FROM|INSERT\s+INTO\s+|UPDATE\s+\w+\s+SET\s+|DELETE\s+FROM\s+|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i,
  /syntax error at or near/i,
  /relation\s+"[^"]+"\s+does not exist/i,
  /column\s+"[^"]+"\s+does not exist/i,
  /violates\s+(unique|foreign key|not-null|check|exclusion)\s+constraint/i,
  /duplicate key value violates/i,
  /invalid input syntax for type/i,
  /deadlock detected/i,
  /pg_catalog|pg_advisory|pglite|postmaster|drizzle/i,
  // Connection strings / transport errors
  /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\//i,
  /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ENOENT|EACCES)\b/,
  // Filesystem paths & stack trace lines
  /(?:^|[\s'"(])(?:\/app\/|\/home\/|\/Users\/|\/var\/|\/etc\/|\/tmp\/|\/usr\/|[A-Za-z]:\\)/,
  /\.(?:ts|js|cjs|mjs|sql):\d+(?::\d+)?/,
  /\n\s+at\s+/,
  // Secrets, tokens, hashes, or environment variables
  /\b(AUTH_SECRET|JWT_SECRET|DATABASE_URL|DEMO_SEED_SECRET|DEMO_USER_PASSWORD|MARKET_DATA_API_KEY|process\.env)\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/,
];

/**
 * Detects whether an error originates from internal database, filesystem, runtime,
 * or sensitive subsystems and must NEVER be echoed verbatim to clients in production.
 */
export function isInternalOrSensitiveError(err: unknown): boolean {
  if (!err) return false;

  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof RangeError ||
    err instanceof URIError ||
    err instanceof EvalError
  ) {
    return true;
  }

  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const code = typeof obj.code === 'string' ? obj.code : '';
    if (
      PG_SQLSTATE_REGEX.test(code) ||
      NODE_SYSTEM_ERROR_CODES.has(code) ||
      code.startsWith('ERR_')
    ) {
      return true;
    }

    // PostgreSQL driver error metadata fields
    if (
      typeof obj.severity === 'string' ||
      typeof obj.routine === 'string' ||
      typeof obj.schema === 'string' ||
      typeof obj.table === 'string' ||
      typeof obj.constraint === 'string' ||
      typeof obj.internalQuery === 'string'
    ) {
      return true;
    }
  }

  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!msg) return false;

  return INTERNAL_ERROR_PATTERNS.some((pattern) => pattern.test(msg));
}

function getSafeDefaultMessageForStatus(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'Invalid request data.';
    case 401:
      return 'Authentication required.';
    case 403:
      return 'Access denied.';
    case 404:
      return 'Requested resource not found.';
    case 409:
      return 'Request conflicts with current resource state.';
    case 413:
      return 'Request payload exceeds the allowed size limit.';
    case 429:
      return 'Too many requests. Please try again later.';
    case 503:
      return 'Service temporarily unavailable.';
    default:
      return statusCode >= 500 ? 'Internal server error.' : 'Request could not be processed.';
  }
}

function extractZodMessage(err: any): string {
  const issues = Array.isArray(err?.issues)
    ? err.issues
    : Array.isArray(err?.errors)
      ? err.errors
      : [];
  const firstMsg = issues[0]?.message;
  return typeof firstMsg === 'string' && firstMsg.trim() ? firstMsg.trim() : 'Invalid request data.';
}

/**
 * Formats and writes an actionable, redacted diagnostic error entry to server logs.
 * Never logs raw request bodies, Authorization headers, passwords, OTPs, JWTs, or reset tokens.
 */
export function formatSafeServerLog(
  context: string,
  err: unknown,
  meta?: { method?: string; path?: string; statusCode?: number; code?: string }
): string {
  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const errName = err instanceof Error ? err.name : 'Error';
  const errCode =
    meta?.code ||
    (errObj && typeof errObj.code === 'string' ? errObj.code : undefined);
  const safeMessage = sanitizeSensitiveText(err) || 'Unexpected error';

  const parts: string[] = [`[${context}]`];
  if (meta?.method && meta?.path) {
    // Strip query string so query parameters cannot accidentally leak into logs
    const cleanPath = meta.path.split('?')[0];
    parts.push(`${meta.method} ${cleanPath}`);
  }
  if (meta?.statusCode) {
    parts.push(`status=${meta.statusCode}`);
  }
  parts.push(`${errName}${errCode ? `(${errCode})` : ''}: ${safeMessage}`);

  return parts.join(' ');
}

export function logSafeServerError(
  context: string,
  err: unknown,
  meta?: { method?: string; path?: string; statusCode?: number; code?: string }
): void {
  console.error(formatSafeServerLog(context, err, meta));
}

/**
 * Express 4 async route wrapper ensuring unhandled promise rejections always reach
 * the centralized Express error handler.
 */
export function asyncHandler<TReq extends Request = Request>(
  fn: (req: TReq, res: Response, next: NextFunction) => Promise<unknown> | unknown
) {
  return (req: TReq, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export interface RouteErrorForwardOptions {
  /** Expected HTTP status code for clean business/domain errors caught by this route. */
  defaultStatus?: number;
  /** Safe user-facing fallback message when the underlying error has no safe message. */
  fallbackMessage?: string;
  /** If true, clean domain errors mentioning "not found" or "access denied" map to 404. */
  detectNotFound?: boolean;
}

/**
 * Classifies a caught route error into an `ApiError` and delegates it to Express's
 * centralized error handler while preventing SQL/DB/runtime/secret leakage.
 */
export function forwardRouteError(
  err: unknown,
  next: NextFunction,
  options: RouteErrorForwardOptions = {}
): void {
  if (err instanceof ApiError) {
    return next(err);
  }

  const anyErr = err as any;

  // Preserve OtpSecurityError status codes and Retry-After semantics
  if (anyErr?.name === 'OtpSecurityError' && typeof anyErr.statusCode === 'number') {
    return next(
      new ApiError(anyErr.statusCode, anyErr.message || 'Verification failed.', {
        code: 'OTP_SECURITY_ERROR',
        expose: true,
        retryAfterSeconds: anyErr.retryAfterSeconds,
      })
    );
  }

  // Preserve Zod validation errors cleanly as HTTP 400 (supports Zod v3 and v4)
  if (anyErr?.name === 'ZodError') {
    return next(
      new ApiError(400, extractZodMessage(anyErr), {
        code: 'VALIDATION_ERROR',
        expose: true,
      })
    );
  }

  // PostgreSQL invalid text representation (e.g., malformed UUID parameter) -> safe 400/404
  if (anyErr?.code === '22P02') {
    const status = options.defaultStatus === 404 ? 404 : 400;
    const msg =
      status === 404
        ? options.fallbackMessage || 'Requested resource not found.'
        : 'Invalid identifier or input format.';
    return next(new ApiError(status, msg, { code: 'INVALID_INPUT_FORMAT', expose: true, cause: err }));
  }

  // Internal DB, filesystem, runtime, or sensitive errors MUST NEVER leak as 400/404 raw messages
  if (isInternalOrSensitiveError(err)) {
    return next(
      new ApiError(500, options.fallbackMessage || 'Internal server error.', {
        code: 'INTERNAL_ERROR',
        expose: false,
        cause: err,
      })
    );
  }

  const rawMsg = typeof anyErr?.message === 'string' ? anyErr.message.trim() : '';
  let status =
    typeof anyErr?.statusCode === 'number' && anyErr.statusCode >= 400 && anyErr.statusCode < 600
      ? anyErr.statusCode
      : options.defaultStatus ?? 500;

  if (options.detectNotFound && /not found|access denied/i.test(rawMsg)) {
    status = 404;
  }

  // Any 5xx error is treated as non-exposed in production
  if (status >= 500) {
    return next(
      new ApiError(status, options.fallbackMessage || 'Internal server error.', {
        code: 'INTERNAL_ERROR',
        expose: false,
        cause: err,
      })
    );
  }

  const safeClientMessage = rawMsg || options.fallbackMessage || getSafeDefaultMessageForStatus(status);
  return next(new ApiError(status, safeClientMessage, { expose: true, cause: err }));
}

/**
 * Handles unmatched `/api/*` endpoints with a consistent JSON 404 response.
 */
export function apiNotFoundHandler(_req: Request, res: Response): Response | void {
  if (res.headersSent) {
    return;
  }
  return res.status(404).json({
    success: false,
    error: 'API endpoint not found.',
  });
}

/**
 * Centralized Express error-handling middleware for all `/api/*` routes.
 * - Guards against duplicate responses when headers are already sent.
 * - Preserves expected 4xx validation/auth/authz/not-found/rate-limit codes.
 * - Prevents stack traces, SQL/PostgreSQL details, filesystem paths, and secrets
 *   from ever appearing in production responses.
 * - Logs redacted diagnostics server-side without sensitive payloads.
 */
export function centralizedErrorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): Response | void {
  // Never attempt to send a duplicate response if headers were already written
  if (res.headersSent) {
    return next(err);
  }

  const prod = isProductionMode();

  // 1. Express body-parser payload limit exceeded -> 413
  if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
    return res.status(413).json({
      success: false,
      error: 'Request payload exceeds the allowed size limit.',
    });
  }

  // 2. Express body-parser malformed JSON -> 400
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err as any)?.status === 400)) {
    return res.status(400).json({
      success: false,
      error: 'Malformed JSON request body.',
    });
  }

  // 3. Uncaught ZodError reaching centralized handler directly -> 400
  if (err?.name === 'ZodError') {
    return res.status(400).json({
      success: false,
      error: extractZodMessage(err),
    });
  }

  // 4. Uncaught OtpSecurityError reaching centralized handler directly
  if (err?.name === 'OtpSecurityError' && typeof err.statusCode === 'number') {
    if (err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    return res.status(err.statusCode).json({
      success: false,
      error: err.message,
      ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    });
  }

  // 5. Resolve normalized status code, exposure flag, and original cause
  let statusCode = 500;
  let expose = false;
  let retryAfterSeconds: number | undefined;
  let details: unknown;
  let clientMessage = 'Internal server error.';
  let causeForLog: unknown = err;

  if (err instanceof ApiError) {
    statusCode = err.statusCode;
    expose = err.expose;
    retryAfterSeconds = err.retryAfterSeconds;
    details = err.details;
    clientMessage = err.message;
    causeForLog = err.originalCause ?? err;
  } else {
    const rawStatus =
      typeof err?.statusCode === 'number'
        ? err.statusCode
        : typeof err?.status === 'number'
          ? err.status
          : 500;

    if (err?.code === '22P02') {
      statusCode = 400;
      expose = true;
      clientMessage = 'Invalid identifier or input format.';
    } else if (isInternalOrSensitiveError(err) || rawStatus >= 500) {
      statusCode = rawStatus >= 500 && rawStatus < 600 ? rawStatus : 500;
      expose = false;
      clientMessage = 'Internal server error.';
    } else if (rawStatus >= 400 && rawStatus < 500) {
      statusCode = rawStatus;
      expose = true;
      clientMessage =
        typeof err?.message === 'string' && err.message.trim()
          ? err.message.trim()
          : getSafeDefaultMessageForStatus(statusCode);
    }
  }

  // Final defense-in-depth: never leak internal/sensitive error text even on 4xx in production.
  // For intentionally curated ApiError instances (expose === true), inspect clientMessage
  // while keeping originalCause solely for redacted server-side diagnostics.
  const underlyingInternal =
    err instanceof ApiError && expose
      ? isInternalOrSensitiveError(clientMessage)
      : isInternalOrSensitiveError(causeForLog) || isInternalOrSensitiveError(clientMessage);

  if (statusCode >= 500 || !expose || (prod && underlyingInternal)) {
    logSafeServerError('API Error', causeForLog, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode,
      code: err instanceof ApiError ? err.code : undefined,
    });
  }

  if (retryAfterSeconds) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
  }

  let responseErrorMessage: string;
  if (prod) {
    if (statusCode >= 500 || !expose || underlyingInternal) {
      responseErrorMessage = getSafeDefaultMessageForStatus(statusCode);
    } else {
      responseErrorMessage = sanitizeSensitiveText(clientMessage) || getSafeDefaultMessageForStatus(statusCode);
    }
  } else {
    // Development mode: return actionable sanitized message (secrets/tokens/DB passwords still redacted!)
    if (statusCode >= 500) {
      const devMsg = sanitizeSensitiveText(causeForLog) || clientMessage;
      responseErrorMessage = devMsg || 'Internal server error.';
    } else {
      responseErrorMessage = sanitizeSensitiveText(clientMessage) || getSafeDefaultMessageForStatus(statusCode);
    }
  }

  const payload: Record<string, unknown> = {
    success: false,
    error: responseErrorMessage,
  };

  if (retryAfterSeconds) {
    payload.retryAfterSeconds = retryAfterSeconds;
  }
  if (details !== undefined && statusCode < 500) {
    payload.errors = details;
  }

  return res.status(statusCode).json(payload);
}
