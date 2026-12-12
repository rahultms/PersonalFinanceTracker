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
    // Set-Cookie and Cookie header values (never expose raw session/CSRF cookies in logs or responses)
    .replace(/\b(set-cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    // X-CSRF-Token header values
    .replace(/\b(x-csrf-token\s*[:=]\s*)[^\s,;&'"}\]\r\n]+/gi, '$1[REDACTED]')
    // Named application session/CSRF cookies anywhere in text
    .replace(/\b((?:__Host-)?pft_(?:session|csrf)\s*=\s*)[^\s;,'"\r\n]+/gi, '$1[REDACTED]')
    // Bearer tokens in Authorization header strings
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    // JWT tokens (header.payload.signature)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    // Scoped signed CSRF tokens (anon.<64hex>.<64hex> or sess.<64hex>.<64hex>)
    .replace(/\b(?:anon|sess)\.[0-9a-f]{64}\.[0-9a-f]{64}\b/gi, '[REDACTED_CSRF]')
    // bcrypt hashes
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '[REDACTED_HASH]')
    // JSON-serialized sensitive properties
    .replace(
      /("(?:password|currentPassword|newPassword|passwordHash|password_hash|otp|otpHash|otp_hash|resetToken|reset_token|resetTokenHash|token|accessToken|refreshToken|csrfToken|csrf_token|csrfSecret|csrf_secret|cookie|setCookie|set_cookie|x-csrf-token|authorization|secret|authSecret|jwtSecret|apiKey|api_key|demoSeedSecret|demoUserPassword)"\s*:\s*)"[^"]*"/gi,
      '$1"[REDACTED]"'
    )
    // Key=value or key: value sensitive pairs
    .replace(
      /\b(password|passwd|pwd|secret|auth_secret|jwt_secret|csrf_secret|csrfSecret|demo_seed_secret|demo_user_password|api_key|apikey|token|reset_token|resetToken|csrf_token|csrfToken|x-csrf-token|cookie|set-cookie|otp|authorization)\s*([=:])\s*([^\s,;&'"}\]]+)/gi,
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
  // Secrets, tokens, cookies, hashes, or environment variables
  /\b(AUTH_SECRET|JWT_SECRET|CSRF_SECRET|DATABASE_URL|DEMO_SEED_SECRET|DEMO_USER_PASSWORD|MARKET_DATA_API_KEY|process\.env)\b/,
  /\b(?:set-cookie|cookie|x-csrf-token)\s*:/i,
  /\b(?:__Host-)?pft_(?:session|csrf)\s*=/i,
  /\b(?:anon|sess)\.[0-9a-f]{64}\.[0-9a-f]{64}\b/i,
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

const SAFE_OTP_MESSAGE_PATTERNS: RegExp[] = [
  /^Please wait \d+ seconds? before requesting another verification code\.$/i,
  /^Please wait before requesting another code\.$/i,
  /^Invalid or expired verification code\.$/i,
  /^Verification code has expired\. Please request a new code\.$/i,
  /^Maximum verification attempts exceeded\. Please request a new code\.$/i,
  /^Invalid or expired password reset session\.$/i,
  /^Password reset session has expired\. Please start over\.$/i,
  /^Verification failed\.$/i,
];

function getSafeOtpClientMessage(rawMessage: unknown, statusCode: number): string {
  const trimmed = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (
    trimmed &&
    !/[\r\n]/.test(trimmed) &&
    !isInternalOrSensitiveError(trimmed) &&
    SAFE_OTP_MESSAGE_PATTERNS.some((pattern) => pattern.test(trimmed))
  ) {
    return trimmed;
  }
  return statusCode === 429
    ? 'Too many requests. Please try again later.'
    : 'Verification failed.';
}

const RECOGNIZED_NOT_FOUND_PATTERNS: RegExp[] = [
  /^(?:user|account|asset|liability|category|transaction|holding|sip plan|investment account|investment instrument|investment transaction|investment goal|corporate action|notification|source (?:bank\/cash |bank |cash )?account|destination account|selected (?:account|destination account|category)|target instrument|source instrument|linked investment account)\s+not found(?:\s+or\s+(?:access denied|unauthorized|does not belong to user))?\.?$/i,
];

const RECOGNIZED_AUTHORIZATION_PATTERNS: RegExp[] = [
  /^Unauthorized import session\b/i,
  /^(?:Access denied|Forbidden)\.?$/i,
];

const RECOGNIZED_DOMAIN_VALIDATION_PATTERNS: RegExp[] = [
  /\balready exists\.?$/i,
  /^This preview has already been committed\.?$/i,
  /\b(?:cannot be modified|cannot be deleted|cannot be archived|cannot be added|cannot be empty|cannot be negative|cannot be in the past|cannot be after|cannot be later than|cannot be the same|cannot set goal status|cannot revoke|cannot be committed|cannot create sip|cannot update sip|cannot reactivate|cannot transition|cannot set sip status)\b/i,
  /\b(?:is required|are required|required for|requires quantity|requires a valid)\b/i,
  /\b(?:must be different|must be greater than|must be a valid|must be an integer|must be positive|must be non-negative|must be strictly after|must be one of|must be valid finite numbers|must be a 12-character)\b/i,
  /^(?:Invalid|Malformed|Unsupported|Insufficient)\b/i,
  /\b(?:exceeds entitlement|fractional share entitlement|instrument identity conflict|identical to the current active|validation failed|validation errors|outside valid range)\b/i,
  /^(?:Current password is incorrect\.|Credit cards are tracked as accounts|Import data is empty|CSV file does not contain|A valid previewId is required|Import preview session has expired|Import preview data integrity check failed|Changing symbol or ISIN requires|Effective date \(|Corporate action validation failed|Corporate action ratio|Target instrument|Source (?:account|cash account)|Subscription price|Subscribed quantity|Transaction parameters|Transaction quantity|SELL transaction requires|Market price|New symbol is required|SIP amount|day_of_month|Target date|Contribution amount)/i,
];

export function isRecognizedNotFoundError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 220 || /[\r\n]/.test(trimmed)) return false;
  if (isInternalOrSensitiveError(trimmed)) return false;
  return RECOGNIZED_NOT_FOUND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isRecognizedAuthorizationError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 220 || /[\r\n]/.test(trimmed)) return false;
  if (isInternalOrSensitiveError(trimmed)) return false;
  return RECOGNIZED_AUTHORIZATION_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isRecognizedDomainValidationError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 320 || /[\r\n]/.test(trimmed)) return false;
  if (isInternalOrSensitiveError(trimmed)) return false;
  return RECOGNIZED_DOMAIN_VALIDATION_PATTERNS.some((pattern) => pattern.test(trimmed));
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
  /** Expected HTTP status code for explicitly recognized business/domain errors caught by this route. */
  defaultStatus?: number;
  /** Safe user-facing fallback message when the underlying error has no safe message. */
  fallbackMessage?: string;
  /** If true, explicitly recognized resource not-found errors map to HTTP 404. */
  detectNotFound?: boolean;
  /** Optional route-specific allowlist predicate for known safe client errors. */
  isKnownClientError?: (err: unknown) => boolean;
}

/**
 * Classifies a caught route error into an `ApiError` and delegates it to Express's
 * centralized error handler using fail-closed classification:
 * - Preserves ApiError, OtpSecurityError (curated messages only), ZodError, and PG 22P02.
 * - Preserves explicitly recognized domain validation, authorization, and not-found errors.
 * - Treats all unknown runtime, database, and infrastructure errors as internal HTTP 500
 *   even if the route supplied `defaultStatus: 400` or `404`.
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

  // 1. Preserve OtpSecurityError status codes, Retry-After semantics, and safe curated messages only
  if (anyErr?.name === 'OtpSecurityError' && typeof anyErr.statusCode === 'number') {
    const statusCode =
      anyErr.statusCode >= 400 && anyErr.statusCode < 600 ? anyErr.statusCode : 400;
    const safeOtpMessage = getSafeOtpClientMessage(anyErr.message, statusCode);
    return next(
      new ApiError(statusCode, safeOtpMessage, {
        code: 'OTP_SECURITY_ERROR',
        expose: true,
        retryAfterSeconds:
          typeof anyErr.retryAfterSeconds === 'number' && anyErr.retryAfterSeconds > 0
            ? anyErr.retryAfterSeconds
            : undefined,
        cause: err,
      })
    );
  }

  // 2. Preserve Zod validation errors cleanly as HTTP 400 (supports Zod v3 and v4)
  if (anyErr?.name === 'ZodError') {
    return next(
      new ApiError(400, extractZodMessage(anyErr), {
        code: 'VALIDATION_ERROR',
        expose: true,
      })
    );
  }

  // 3. PostgreSQL invalid text representation (e.g., malformed UUID parameter) -> safe 400/404
  if (anyErr?.code === '22P02') {
    const status = options.defaultStatus === 404 ? 404 : 400;
    const msg =
      status === 404
        ? options.fallbackMessage || 'Requested resource not found.'
        : 'Invalid identifier or input format.';
    return next(new ApiError(status, msg, { code: 'INVALID_INPUT_FORMAT', expose: true, cause: err }));
  }

  // 4. Internal DB, filesystem, runtime, or sensitive errors MUST NEVER leak as 400/404 raw messages
  if (isInternalOrSensitiveError(err)) {
    return next(
      new ApiError(500, 'Internal server error.', {
        code: 'INTERNAL_ERROR',
        expose: false,
        cause: err,
      })
    );
  }

  const rawMsg = typeof anyErr?.message === 'string' ? anyErr.message.trim() : '';
  const defaultStatus = options.defaultStatus ?? 500;

  // 5. Explicitly recognized authorization errors (403)
  if (defaultStatus === 403 && isRecognizedAuthorizationError(rawMsg)) {
    return next(
      new ApiError(403, rawMsg, {
        code: 'FORBIDDEN',
        expose: true,
        cause: err,
      })
    );
  }

  // 6. Explicitly recognized resource not-found errors (404, or 400 on legacy delete routes)
  if (isRecognizedNotFoundError(rawMsg)) {
    if (options.detectNotFound || defaultStatus === 404) {
      return next(
        new ApiError(404, rawMsg, {
          code: 'NOT_FOUND',
          expose: true,
          cause: err,
        })
      );
    }
    if (defaultStatus === 400) {
      return next(
        new ApiError(400, rawMsg, {
          code: 'VALIDATION_ERROR',
          expose: true,
          cause: err,
        })
      );
    }
  }

  // 7. Explicitly recognized domain business/validation errors (400)
  if (
    defaultStatus === 400 &&
    rawMsg &&
    (isRecognizedDomainValidationError(rawMsg) || options.isKnownClientError?.(err) === true)
  ) {
    return next(
      new ApiError(400, rawMsg, {
        code: 'VALIDATION_ERROR',
        expose: true,
        cause: err,
      })
    );
  }

  // 8. Fail-closed: any unrecognized Error is treated as an unexpected internal error (HTTP 500)
  return next(
    new ApiError(500, 'Internal server error.', {
      code: 'INTERNAL_ERROR',
      expose: false,
      cause: err,
    })
  );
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
    const statusCode = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 400;
    const safeMessage = getSafeOtpClientMessage(err.message, statusCode);
    const retryAfter =
      typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
        ? err.retryAfterSeconds
        : undefined;
    if (retryAfter) {
      res.setHeader('Retry-After', String(retryAfter));
    }
    return res.status(statusCode).json({
      success: false,
      error: safeMessage,
      ...(retryAfter ? { retryAfterSeconds: retryAfter } : {}),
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

  if (err instanceof ApiError && err.code === 'CSRF_INVALID' && statusCode === 403) {
    payload.code = 'CSRF_INVALID';
  }
  if (err instanceof ApiError && err.code === 'ACTIVE_SIPS_EXIST' && statusCode === 409) {
    payload.code = 'ACTIVE_SIPS_EXIST';
    if (details && typeof details === 'object' && 'activeSipCount' in (details as Record<string, unknown>)) {
      payload.activeSipCount = (details as Record<string, unknown>).activeSipCount;
    }
  }
  if (retryAfterSeconds) {
    payload.retryAfterSeconds = retryAfterSeconds;
  }
  if (details !== undefined && statusCode < 500) {
    payload.errors = details;
  }

  return res.status(statusCode).json(payload);
}
