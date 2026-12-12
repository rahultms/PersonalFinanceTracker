import {
  User,
  Account,
  Category,
  Transaction,
  Asset,
  Liability,
  DashboardSummary,
  NetWorthSummary,
  NetWorthTrendData,
  AssetAllocationResponse,
  LiabilityBreakdownResponse,
  IncomeExpenseTrendPoint,
  ExpenseAllocationData,
  ApiResponse,
  InvestmentAccount,
  InvestmentInstrument,
  InvestmentHolding,
  InvestmentTransaction,
  InvestmentTransactionListResponse,
  MarketPrice,
  SIPPlan,
  SIPExecution,
  SIPExecutionResult,
  PortfolioSummary,
  PortfolioAllocationResponse,
  AccountSummary,
  InvestmentAnalyticsResponse,
  AnalyticsPeriod,
  AppNotification,
  NotificationListResponse,
  InvestmentGoal,
  InvestmentGoalsSummary,
  YearlyPerformanceResponse,
  ImportPreviewResult,
  ImportCommitResult,
  InstrumentIdentifierHistory,
  IdentifierChangePreview,
  InsurancePolicy,
  InsurancePolicyDetail,
  InsuranceDashboardData,
  InsuranceRenewalsData,
  InsurancePremiumPayment,
  InsurancePaginatedResult,
  InsurancePolicyListParams,
  InsurancePaymentListParams,
  CreateInsurancePolicyPayload,
  UpdateInsurancePolicyPayload,
  AmendInsuranceTermPayload,
  AmendInsuranceTermResult,
  RenewInsurancePolicyPayload,
  RenewInsurancePolicyResult,
  RecordInsurancePaymentPayload,
  RecordInsurancePaymentResult,
  DeleteInsurancePolicyResult,
} from '../types/index.ts';

const LEGACY_TOKEN_KEY = 'finance_tracker_jwt_token';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type CsrfScope = 'anonymous' | 'authenticated';

export interface CsrfBootstrapResponse {
  csrfToken: string;
  scope: CsrfScope;
}

export interface AuthSessionResult {
  user: User;
  csrfToken: string;
}

let inMemoryCsrfToken: string | null = null;
let inMemoryCsrfScope: CsrfScope | null = null;
let csrfBootstrapInFlight: Promise<CsrfBootstrapResponse> | null = null;

/**
 * One-time migration cleanup: removes only the legacy JWT localStorage key
 * without touching unrelated browser storage entries (e.g. theme preferences).
 */
export function clearLegacyStoredJwt(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
    } else if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
      (globalThis as any).localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
  } catch {
    // Ignore restricted storage environments (privacy mode, sandboxed iframes, SSR)
  }
}

export function getInMemoryCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function getInMemoryCsrfScope(): CsrfScope | null {
  return inMemoryCsrfScope;
}

export function setInMemoryCsrfToken(token: string, scope: CsrfScope): void {
  inMemoryCsrfToken = token;
  inMemoryCsrfScope = scope;
}

export function clearInMemoryCsrfToken(): void {
  inMemoryCsrfToken = null;
  inMemoryCsrfScope = null;
}

function normalizeHttpMethod(method?: string): string {
  return (method || 'GET').toUpperCase();
}

function isStateChangingMethod(method?: string): boolean {
  return !SAFE_HTTP_METHODS.has(normalizeHttpMethod(method));
}

function handleUnauthorizedResponse(options?: {
  suppressEvent?: boolean;
  preserveAnonymousCsrf?: boolean;
  skipCsrfClear?: boolean;
}): void {
  if (
    !options?.skipCsrfClear &&
    (!options?.preserveAnonymousCsrf || inMemoryCsrfScope === 'authenticated')
  ) {
    clearInMemoryCsrfToken();
  }
  if (!options?.suppressEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('auth_unauthorized'));
  }
}

function buildHeaders(
  baseHeaders: HeadersInit | undefined,
  extraHeaders?: Record<string, string>,
  includeJsonContentType = true
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (includeJsonContentType) {
    merged['Content-Type'] = 'application/json';
  }
  if (baseHeaders) {
    if (typeof Headers !== 'undefined' && baseHeaders instanceof Headers) {
      baseHeaders.forEach((value, key) => {
        if (key.toLowerCase() !== 'authorization') {
          merged[key] = value;
        }
      });
    } else if (Array.isArray(baseHeaders)) {
      for (const [key, value] of baseHeaders) {
        if (key.toLowerCase() !== 'authorization') {
          merged[key] = value;
        }
      }
    } else {
      for (const [key, value] of Object.entries(baseHeaders)) {
        if (value !== undefined && key.toLowerCase() !== 'authorization') {
          merged[key] = String(value);
        }
      }
    }
  }
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (key.toLowerCase() !== 'authorization') {
        merged[key] = value;
      }
    }
  }
  return merged;
}

export const DEFAULT_API_TIMEOUT_MS = 15_000;
const MAX_API_TIMEOUT_MS = 60_000;
export const API_TIMEOUT_ERROR_CODE = 'REQUEST_TIMEOUT';

export interface ApiRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class ApiRequestError extends Error {
  status?: number;
  retryAfterSeconds?: number;
  code?: string;

  constructor(message: string, status?: number, retryAfterSeconds?: number, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.code = code;
  }
}

export class ApiTimeoutError extends ApiRequestError {
  readonly timeoutMs: number;

  constructor(
    timeoutMs: number,
    message = 'Request timed out. Please check your connection and try again.'
  ) {
    super(message, undefined, undefined, API_TIMEOUT_ERROR_CODE);
    this.name = 'ApiTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export function isApiTimeoutError(error: unknown): error is ApiTimeoutError {
  return (
    error instanceof ApiTimeoutError ||
    (error instanceof ApiRequestError && error.code === API_TIMEOUT_ERROR_CODE)
  );
}

export function isRequestAbortError(error: unknown): boolean {
  if (isApiTimeoutError(error)) {
    return false;
  }
  if (!error || typeof error !== 'object') {
    return false;
  }
  return (error as { name?: unknown }).name === 'AbortError';
}

function resolveTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_API_TIMEOUT_MS;
  }
  return Math.min(timeoutMs, MAX_API_TIMEOUT_MS);
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function getCallerAbortReason(signal: AbortSignal): unknown {
  return signal.reason !== undefined ? signal.reason : createAbortError();
}

/**
 * Executes fetch() and response body consumption under a single bounded
 * AbortController timeout while preserving any caller-provided AbortSignal.
 * Guarantees timer and event-listener cleanup on success, HTTP error,
 * network error, timeout, and caller-triggered cancellation.
 *
 * All response body reading (e.g. `response.json()` / `response.blob()`) must
 * happen inside `consumeResponse` so body streams stay bounded before the timer
 * is cleared in `finally`.
 */
export async function fetchWithTimeout<T>(
  input: RequestInfo | URL,
  init: RequestInit,
  options: ApiRequestOptions | undefined,
  consumeResponse: (response: Response, assertNotAborted: () => void) => Promise<T>
): Promise<T> {
  const timeoutMs = resolveTimeoutMs(options?.timeoutMs);
  const callerSignals: AbortSignal[] = [];
  if (init.signal) {
    callerSignals.push(init.signal);
  }
  if (options?.signal && options.signal !== init.signal) {
    callerSignals.push(options.signal);
  }

  for (const sig of callerSignals) {
    if (sig.aborted) {
      throw getCallerAbortReason(sig);
    }
  }

  const controller = new AbortController();
  let didTimeout = false;
  let abortedByCaller = false;
  let callerAbortReason: unknown;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  let rejectOnAbort: ((reason?: unknown) => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  abortPromise.catch(() => {});

  const clearTimer = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  const callerListeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
  for (const sig of callerSignals) {
    const listener = () => {
      if (didTimeout || abortedByCaller) {
        return;
      }
      abortedByCaller = true;
      callerAbortReason = getCallerAbortReason(sig);
      clearTimer();
      controller.abort(callerAbortReason);
      rejectOnAbort?.(callerAbortReason);
    };
    sig.addEventListener('abort', listener, { once: true });
    callerListeners.push({ signal: sig, listener });
  }

  timeoutId = setTimeout(() => {
    if (abortedByCaller || didTimeout) {
      return;
    }
    didTimeout = true;
    timeoutId = null;
    const timeoutError = new ApiTimeoutError(timeoutMs);
    controller.abort(timeoutError);
    rejectOnAbort?.(timeoutError);
  }, timeoutMs);

  const assertNotAborted = () => {
    if (didTimeout) {
      throw new ApiTimeoutError(timeoutMs);
    }
    if (abortedByCaller) {
      throw callerAbortReason !== undefined ? callerAbortReason : createAbortError();
    }
  };

  try {
    const fetchInit: RequestInit = {
      ...init,
      signal: controller.signal,
    };

    const fetchPromise = fetch(input, fetchInit);
    fetchPromise.catch(() => {});

    const response = await Promise.race([fetchPromise, abortPromise]);
    assertNotAborted();

    const bodyPromise = Promise.resolve(consumeResponse(response, assertNotAborted));
    bodyPromise.catch(() => {});

    const result = await Promise.race([bodyPromise, abortPromise]);
    assertNotAborted();
    return result;
  } catch (err: unknown) {
    if (didTimeout) {
      throw new ApiTimeoutError(timeoutMs);
    }
    if (abortedByCaller) {
      throw callerAbortReason !== undefined ? callerAbortReason : createAbortError();
    }
    throw err;
  } finally {
    clearTimer();
    for (const { signal, listener } of callerListeners) {
      signal.removeEventListener('abort', listener);
    }
  }
}

/**
 * Fetches a fresh CSRF token from GET /api/auth/csrf with credentials included
 * and retains it strictly in memory. Concurrent callers share the in-flight request
 * unless force=true or custom request options (signal/timeoutMs) are provided.
 */
export async function bootstrapCsrfToken(options?: {
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<CsrfBootstrapResponse> {
  const force = Boolean(options?.force);
  const callerSignal = options?.signal;

  if (callerSignal?.aborted) {
    throw getCallerAbortReason(callerSignal);
  }

  const canShareInFlight = !callerSignal && options?.timeoutMs === undefined;

  if (!force && canShareInFlight && csrfBootstrapInFlight) {
    return csrfBootstrapInFlight;
  }

  const requestOptions: ApiRequestOptions = {
    timeoutMs: options?.timeoutMs,
    signal: callerSignal,
  };

  const promise = (async (): Promise<CsrfBootstrapResponse> => {
    const { response, payload } = await fetchWithTimeout(
      '/api/auth/csrf',
      {
        method: 'GET',
        credentials: 'include',
      },
      requestOptions,
      async (res, assertNotAborted) => {
        let parsed: {
          success?: boolean;
          csrfToken?: string;
          scope?: CsrfScope;
          error?: string;
        };
        try {
          parsed = (await res.json()) as {
            success?: boolean;
            csrfToken?: string;
            scope?: CsrfScope;
            error?: string;
          };
        } catch {
          assertNotAborted();
          parsed = {
            success: false,
            error: 'Failed to initialize security token',
          };
        }
        return { response: res, payload: parsed };
      }
    );

    if (
      !response.ok ||
      !payload.success ||
      typeof payload.csrfToken !== 'string' ||
      payload.csrfToken.length === 0 ||
      (payload.scope !== 'anonymous' && payload.scope !== 'authenticated')
    ) {
      clearInMemoryCsrfToken();
      throw new ApiRequestError(
        payload.error || 'Failed to initialize CSRF security token',
        response.status
      );
    }

    setInMemoryCsrfToken(payload.csrfToken, payload.scope);
    return {
      csrfToken: payload.csrfToken,
      scope: payload.scope,
    };
  })();

  if (canShareInFlight) {
    csrfBootstrapInFlight = promise;
  }
  try {
    return await promise;
  } finally {
    if (csrfBootstrapInFlight === promise) {
      csrfBootstrapInFlight = null;
    }
  }
}

function createCsrfScopeMismatchError(
  requiredScope: CsrfScope,
  actualScope: CsrfScope
): ApiRequestError {
  const message =
    requiredScope === 'authenticated'
      ? `Security token initialization failed: expected authenticated CSRF scope, received ${actualScope}. Please sign in again.`
      : `Security token initialization failed: expected anonymous CSRF scope, received ${actualScope}. Please sign out or refresh before continuing.`;

  return new ApiRequestError(message, 403, undefined, 'CSRF_SCOPE_MISMATCH');
}

async function ensureCsrfToken(
  requiredScope: CsrfScope,
  requestOptions?: ApiRequestOptions
): Promise<string> {
  if (requestOptions?.signal?.aborted) {
    throw getCallerAbortReason(requestOptions.signal);
  }

  if (inMemoryCsrfToken && inMemoryCsrfScope === requiredScope) {
    return inMemoryCsrfToken;
  }

  const bootstrapped = await bootstrapCsrfToken({
    force: inMemoryCsrfToken !== null,
    timeoutMs: requestOptions?.timeoutMs,
    signal: requestOptions?.signal,
  });

  if (bootstrapped.scope !== requiredScope) {
    throw createCsrfScopeMismatchError(requiredScope, bootstrapped.scope);
  }

  return bootstrapped.csrfToken;
}

interface InternalRequestConfig {
  csrfScope?: CsrfScope;
  suppressUnauthorizedEvent?: boolean;
  preserveAnonymousCsrfOn401?: boolean;
  skipCsrfClearOn401?: boolean;
  skipUnauthorizedForErrorMessage?: string;
  timeoutMs?: number;
  returnEnvelope?: boolean;
}

async function request<T>(
  endpoint: string,
  options: RequestInit = {},
  config: InternalRequestConfig = {}
): Promise<T> {
  const method = normalizeHttpMethod(options.method);
  const mutating = isStateChangingMethod(method);
  const csrfScope: CsrfScope = config.csrfScope ?? 'authenticated';
  const requestOptions: ApiRequestOptions = {
    timeoutMs: config.timeoutMs,
    signal: options.signal ?? undefined,
  };

  let csrfToken: string | undefined;
  if (mutating) {
    csrfToken = await ensureCsrfToken(csrfScope, requestOptions);
  }

  let hasRetriedCsrf = false;

  while (true) {
    const headers = buildHeaders(
      options.headers,
      mutating && csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined,
      true
    );

    const { response, data } = await fetchWithTimeout(
      endpoint,
      {
        ...options,
        method,
        credentials: 'include',
        headers,
      },
      requestOptions,
      async (res, assertNotAborted) => {
        let parsed: ApiResponse<T> & { code?: string };
        try {
          parsed = (await res.json()) as ApiResponse<T> & { code?: string };
        } catch {
          assertNotAborted();
          parsed = {
            success: false,
            error: 'Server returned an invalid response',
          };
        }
        return { response: res, data: parsed };
      }
    );

    if (!response.ok || !data.success) {
      if (
        mutating &&
        !hasRetriedCsrf &&
        response.status === 403 &&
        data.code === 'CSRF_INVALID'
      ) {
        hasRetriedCsrf = true;
        const refreshed = await bootstrapCsrfToken({
          force: true,
          timeoutMs: requestOptions.timeoutMs,
          signal: requestOptions.signal,
        });
        if (refreshed.scope !== csrfScope) {
          throw createCsrfScopeMismatchError(csrfScope, refreshed.scope);
        }
        csrfToken = refreshed.csrfToken;
        continue;
      }

      if (response.status === 401) {
        const isExpectedCredentialError =
          Boolean(config.skipUnauthorizedForErrorMessage) &&
          data.error === config.skipUnauthorizedForErrorMessage;

        if (!isExpectedCredentialError) {
          handleUnauthorizedResponse({
            suppressEvent: config.suppressUnauthorizedEvent,
            preserveAnonymousCsrf: config.preserveAnonymousCsrfOn401 ?? true,
            skipCsrfClear: config.skipCsrfClearOn401,
          });
        }
      }

      throw new ApiRequestError(
        data.error || 'An unexpected error occurred',
        response.status,
        undefined,
        data.code
      );
    }

    if (config.returnEnvelope) {
      return data as unknown as T;
    }

    return (data.data !== undefined ? data.data : data) as T;
  }
}

async function publicAuthRequest<T>(
  endpoint: string,
  body: Record<string, unknown>,
  requestOptions?: ApiRequestOptions
): Promise<{ message: string; data: T }> {
  let csrfToken = await ensureCsrfToken('anonymous', requestOptions);
  let hasRetriedCsrf = false;

  while (true) {
    const { response, payload } = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(body),
      },
      requestOptions,
      async (res, assertNotAborted) => {
        let parsed: ApiResponse<T> & { retryAfterSeconds?: number; code?: string };
        try {
          parsed = (await res.json()) as ApiResponse<T> & {
            retryAfterSeconds?: number;
            code?: string;
          };
        } catch {
          assertNotAborted();
          parsed = {
            success: false,
            error: 'Server returned an invalid response',
          };
        }
        return { response: res, payload: parsed };
      }
    );

    if (!response.ok || !payload.success) {
      if (!hasRetriedCsrf && response.status === 403 && payload.code === 'CSRF_INVALID') {
        hasRetriedCsrf = true;
        const refreshed = await bootstrapCsrfToken({
          force: true,
          timeoutMs: requestOptions?.timeoutMs,
          signal: requestOptions?.signal,
        });
        if (refreshed.scope !== 'anonymous') {
          throw createCsrfScopeMismatchError('anonymous', refreshed.scope);
        }
        csrfToken = refreshed.csrfToken;
        continue;
      }

      const retryHeader = response.headers.get('retry-after');
      const parsedHeader = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
      const retryAfterSeconds =
        typeof payload.retryAfterSeconds === 'number' && Number.isFinite(payload.retryAfterSeconds)
          ? payload.retryAfterSeconds
          : Number.isFinite(parsedHeader)
            ? parsedHeader
            : undefined;

      throw new ApiRequestError(
        payload.error || 'An unexpected error occurred',
        response.status,
        retryAfterSeconds,
        payload.code
      );
    }

    return {
      message: payload.message || '',
      data: payload.data as T,
    };
  }
}

async function downloadAuthenticatedBlob(
  endpoint: string,
  fallbackError: string,
  requestOptions?: ApiRequestOptions
): Promise<Blob> {
  return fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      credentials: 'include',
    },
    requestOptions,
    async (res, assertNotAborted) => {
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorizedResponse({ preserveAnonymousCsrf: true });
        }
        throw new ApiRequestError(fallbackError, res.status);
      }

      try {
        return await res.blob();
      } catch (err) {
        assertNotAborted();
        throw err;
      }
    }
  );
}

export interface PasswordResetRequestResult {
  message: string;
  expiresInMinutes: number;
  resendCooldownSeconds: number;
  deliveryConfigured: boolean;
}

export interface PasswordResetVerifyOtpResult {
  message: string;
  resetToken: string;
  expiresAt: string;
}

export interface PasswordResetConfirmResult {
  message: string;
}

export const api = {
  // Auth API
  auth: {
    getCsrf: (options?: { force?: boolean; timeoutMs?: number; signal?: AbortSignal }) =>
      bootstrapCsrfToken(options),
    register: async (body: {
      name: string;
      email: string;
      password: string;
      currency?: string;
      timezone?: string;
    }): Promise<AuthSessionResult> => {
      return request<AuthSessionResult>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
        {
          csrfScope: 'anonymous',
          suppressUnauthorizedEvent: true,
          preserveAnonymousCsrfOn401: true,
          skipCsrfClearOn401: true,
        }
      );
    },
    login: async (body: { email: string; password: string }): Promise<AuthSessionResult> => {
      return request<AuthSessionResult>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
        {
          csrfScope: 'anonymous',
          suppressUnauthorizedEvent: true,
          preserveAnonymousCsrfOn401: true,
          skipCsrfClearOn401: true,
        }
      );
    },
    me: (options?: ApiRequestOptions) =>
      request<User>(
        '/api/auth/me',
        { method: 'GET', signal: options?.signal },
        {
          suppressUnauthorizedEvent: true,
          preserveAnonymousCsrfOn401: true,
          timeoutMs: options?.timeoutMs,
        }
      ),
    updateProfile: (body: { name?: string; currency?: string; timezone?: string }) =>
      request<User>('/api/auth/profile', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    changePassword: async (body: {
      currentPassword: string;
      newPassword: string;
    }): Promise<{ csrfToken: string }> => {
      const result = await request<{ csrfToken: string }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
        {
          csrfScope: 'authenticated',
          skipUnauthorizedForErrorMessage: 'Current password is incorrect.',
        }
      );
      if (result?.csrfToken) {
        setInMemoryCsrfToken(result.csrfToken, 'authenticated');
      }
      return result;
    },
    logout: async () => {
      try {
        return await request<{ message: string }>('/api/auth/logout', {
          method: 'POST',
        });
      } finally {
        clearInMemoryCsrfToken();
      }
    },
    logoutAll: async () => {
      try {
        return await request<{ message: string }>('/api/auth/logout-all', {
          method: 'POST',
        });
      } finally {
        clearInMemoryCsrfToken();
      }
    },
    requestPasswordReset: async (email: string): Promise<PasswordResetRequestResult> => {
      const res = await publicAuthRequest<{
        expiresInMinutes: number;
        resendCooldownSeconds?: number;
        deliveryConfigured: boolean;
      }>('/api/auth/password-reset/request', { email });
      return {
        message: res.message,
        expiresInMinutes: res.data?.expiresInMinutes ?? 10,
        resendCooldownSeconds: res.data?.resendCooldownSeconds ?? 60,
        deliveryConfigured: Boolean(res.data?.deliveryConfigured),
      };
    },
    verifyPasswordResetOtp: async (
      email: string,
      otp: string
    ): Promise<PasswordResetVerifyOtpResult> => {
      const res = await publicAuthRequest<{
        resetToken: string;
        expiresAt: string;
      }>('/api/auth/password-reset/verify-otp', { email, otp });
      return {
        message: res.message,
        resetToken: res.data.resetToken,
        expiresAt: res.data.expiresAt,
      };
    },
    confirmPasswordReset: async (body: {
      email: string;
      resetToken: string;
      newPassword: string;
    }): Promise<PasswordResetConfirmResult> => {
      const res = await publicAuthRequest<undefined>('/api/auth/password-reset/confirm', body);
      clearInMemoryCsrfToken();
      return {
        message: res.message || 'Password has been reset successfully.',
      };
    },
  },

  // Dashboard API
  dashboard: {
    getSummary: () => request<DashboardSummary>('/api/dashboard/summary'),
    getNetWorthTrend: (period: '6M' | '1Y' = '6M') =>
      request<NetWorthTrendData>(`/api/dashboard/net-worth-trend?period=${period}`),
    getIncomeExpenseTrend: (months: number = 6) =>
      request<IncomeExpenseTrendPoint[]>(`/api/dashboard/income-expense-trend?months=${months}`),
    getExpenseAllocation: (period: 'current_month' | 'last_30_days' | 'all_time' = 'current_month') =>
      request<ExpenseAllocationData>(`/api/dashboard/expense-allocation?period=${period}`),
  },

  // Accounts API
  accounts: {
    getAll: () => request<Account[]>('/api/accounts'),
    getById: (id: string) => request<Account>(`/api/accounts/${id}`),
    create: (body: Partial<Account>) =>
      request<Account>('/api/accounts', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (id: string, body: Partial<Account>) =>
      request<Account>(`/api/accounts/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    reconcile: (id: string) =>
      request<Account>(`/api/accounts/${id}/reconcile`, {
        method: 'POST',
      }),
    delete: (id: string) =>
      request<{ message: string }>(`/api/accounts/${id}`, {
        method: 'DELETE',
      }),
  },

  // Categories API
  categories: {
    getAll: (includeInactive = true) =>
      request<Category[]>(`/api/categories?includeInactive=${includeInactive}`),
    create: (body: Partial<Category>) =>
      request<Category>('/api/categories', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (id: string, body: Partial<Category>) =>
      request<Category>(`/api/categories/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    reactivate: (id: string) =>
      request<Category>(`/api/categories/${id}/reactivate`, {
        method: 'POST',
      }),
    delete: (id: string) =>
      request<{ success: boolean; message: string; action?: 'ARCHIVED' | 'DELETED' }>(`/api/categories/${id}`, {
        method: 'DELETE',
      }),
  },

  // Transactions API
  transactions: {
    getAll: (params?: {
      type?: string;
      accountId?: string;
      categoryId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      sortBy?: 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
      limit?: number;
      offset?: number;
      page?: number;
    }) => {
      const searchParams = new URLSearchParams();
      if (params) {
        Object.entries(params).forEach(([key, val]) => {
          if (val !== undefined && val !== null && val !== '') {
            searchParams.append(key, String(val));
          }
        });
      }
      const qs = searchParams.toString();
      return request<{
        items: Transaction[];
        total: number;
        limit: number;
        offset: number;
        page: number;
        totalPages: number;
      }>(`/api/transactions${qs ? '?' + qs : ''}`);
    },
    getById: (id: string) => request<Transaction>(`/api/transactions/${id}`),
    create: (body: any) =>
      request<Transaction>('/api/transactions', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (id: string, body: any) =>
      request<Transaction>(`/api/transactions/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    delete: (id: string) =>
      request<{ message: string }>(`/api/transactions/${id}`, {
        method: 'DELETE',
      }),
  },

  // Assets API
  assets: {
    getAll: (includeInactive: boolean = true) =>
      request<Asset[]>(`/api/assets${includeInactive ? '?includeInactive=true' : ''}`),
    getById: (id: string) => request<Asset>(`/api/assets/${id}`),
    create: (body: Partial<Asset>) =>
      request<Asset>('/api/assets', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (id: string, body: Partial<Asset>) =>
      request<Asset>(`/api/assets/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    toggleActive: (id: string) =>
      request<Asset>(`/api/assets/${id}/toggle-active`, {
        method: 'PATCH',
      }),
    delete: (id: string) =>
      request<{ message: string }>(`/api/assets/${id}`, {
        method: 'DELETE',
      }),
  },

  // Liabilities API
  liabilities: {
    getAll: (includeInactive: boolean = true) =>
      request<Liability[]>(`/api/liabilities${includeInactive ? '?includeInactive=true' : ''}`),
    getById: (id: string) => request<Liability>(`/api/liabilities/${id}`),
    create: (body: Partial<Liability>) =>
      request<Liability>('/api/liabilities', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (id: string, body: Partial<Liability>) =>
      request<Liability>(`/api/liabilities/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    toggleActive: (id: string) =>
      request<Liability>(`/api/liabilities/${id}/toggle-active`, {
        method: 'PATCH',
      }),
    delete: (id: string) =>
      request<{ message: string }>(`/api/liabilities/${id}`, {
        method: 'DELETE',
      }),
  },

  // Net Worth API
  netWorth: {
    getSummary: () => request<NetWorthSummary>('/api/net-worth/summary'),
    getAssetAllocation: () => request<AssetAllocationResponse>('/api/net-worth/asset-allocation'),
    getLiabilityBreakdown: () => request<LiabilityBreakdownResponse>('/api/net-worth/liability-breakdown'),
    getTrend: (period: '6M' | '1Y' = '6M') =>
      request<NetWorthTrendData>(`/api/net-worth/trend?period=${period}`),
    recordSnapshot: (date?: string) =>
      request<any>('/api/net-worth/snapshot', {
        method: 'POST',
        body: JSON.stringify({ date }),
      }),
  },

  // Seed Demo API
  seed: {
    demo: async (): Promise<AuthSessionResult> => {
      const result = await request<AuthSessionResult>(
        '/api/seed/demo',
        {
          method: 'POST',
        },
        {
          csrfScope: 'anonymous',
          suppressUnauthorizedEvent: true,
          preserveAnonymousCsrfOn401: true,
        }
      );
      if (result?.csrfToken) {
        setInMemoryCsrfToken(result.csrfToken, 'authenticated');
      }
      return result;
    },
  },

  // Investments API
  investments: {
    getSummary: () => request<PortfolioSummary>('/api/investments/portfolio/summary'),
    getAllocationByType: () =>
      request<PortfolioAllocationResponse>('/api/investments/portfolio/allocation-by-type'),
    getAllocationByAccount: () =>
      request<{ totalValue: string; accounts: any[] }>('/api/investments/portfolio/allocation-by-account'),
    getAnalytics: (params?: {
      period?: AnalyticsPeriod;
      startDate?: string;
      endDate?: string;
      accountId?: string;
    }) => {
      const sp = new URLSearchParams();
      if (params?.period) sp.append('period', params.period);
      if (params?.startDate) sp.append('startDate', params.startDate);
      if (params?.endDate) sp.append('endDate', params.endDate);
      if (params?.accountId) sp.append('accountId', params.accountId);
      const qs = sp.toString();
      return request<InvestmentAnalyticsResponse>(`/api/investments/analytics${qs ? '?' + qs : ''}`);
    },
    getYearlyPerformance: (params?: {
      year?: number;
      accountId?: string;
      assetClass?: string;
      category?: string;
    }) => {
      const sp = new URLSearchParams();
      if (params?.year) sp.append('year', String(params.year));
      if (params?.accountId) sp.append('accountId', params.accountId);
      if (params?.assetClass) sp.append('assetClass', params.assetClass);
      if (params?.category) sp.append('category', params.category);
      const qs = sp.toString();
      return request<YearlyPerformanceResponse>(`/api/investments/analytics/yearly-performance${qs ? '?' + qs : ''}`);
    },

    // Accounts
    getAccounts: (includeInactive = true) =>
      request<InvestmentAccount[]>(`/api/investments/accounts${includeInactive ? '?includeInactive=true' : ''}`),
    getAccountById: (id: string) => request<InvestmentAccount>(`/api/investments/accounts/${id}`),
    getAccountSummary: (id: string) => request<AccountSummary>(`/api/investments/accounts/${id}/summary`),
    createAccount: (body: Partial<InvestmentAccount>) =>
      request<InvestmentAccount>('/api/investments/accounts', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateAccount: (id: string, body: Partial<InvestmentAccount>) =>
      request<InvestmentAccount>(`/api/investments/accounts/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    archiveAccount: (id: string) =>
      request<{ success: boolean; message: string }>(`/api/investments/accounts/${id}`, {
        method: 'DELETE',
      }),

    // Instruments
    getInstruments: (params?: { instrumentType?: string; includeInactive?: boolean; search?: string; exchange?: string }) => {
      const sp = new URLSearchParams();
      if (params?.instrumentType) sp.append('instrumentType', params.instrumentType);
      if (params?.includeInactive) sp.append('includeInactive', 'true');
      if (params?.search) sp.append('search', params.search);
      if (params?.exchange) sp.append('exchange', params.exchange);
      const qs = sp.toString();
      return request<InvestmentInstrument[]>(`/api/investments/instruments${qs ? '?' + qs : ''}`);
    },
    searchInstruments: (query: string, params?: { type?: string; exchange?: string }) => {
      const sp = new URLSearchParams();
      if (query) sp.append('q', query);
      if (params?.type) sp.append('type', params.type);
      if (params?.exchange) sp.append('exchange', params.exchange);
      const qs = sp.toString();
      return request<InvestmentInstrument[]>(`/api/investments/instruments/search${qs ? '?' + qs : ''}`);
    },
    getInstrumentById: (id: string) => request<InvestmentInstrument>(`/api/investments/instruments/${id}`),
    createInstrument: (body: Partial<InvestmentInstrument>) =>
      request<InvestmentInstrument>('/api/investments/instruments', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateInstrument: (id: string, body: Partial<InvestmentInstrument>) =>
      request<InvestmentInstrument>(`/api/investments/instruments/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    archiveInstrument: (id: string) =>
      request<{ success: boolean; message: string }>(`/api/investments/instruments/${id}`, {
        method: 'DELETE',
      }),
    getIdentifierHistory: (instrumentId: string) =>
      request<InstrumentIdentifierHistory[]>(`/api/investments/instruments/${instrumentId}/identifier-history`),
    previewChangeIdentifier: (
      instrumentId: string,
      body: { identifierType: 'SYMBOL' | 'ISIN'; newValue: string; effectiveDate: string; changeReason?: string | null }
    ) =>
      request<IdentifierChangePreview>(`/api/investments/instruments/${instrumentId}/change-identifier/preview`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    changeIdentifier: (
      instrumentId: string,
      body: { identifierType: 'SYMBOL' | 'ISIN'; newValue: string; effectiveDate: string; changeReason?: string | null }
    ) =>
      request<{ instrument: InvestmentInstrument; historyRecord: InstrumentIdentifierHistory }>(
        `/api/investments/instruments/${instrumentId}/change-identifier`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      ),
    getIdentifierAtDate: (instrumentId: string, date: string, type: 'SYMBOL' | 'ISIN' = 'SYMBOL') =>
      request<{ instrumentId: string; date: string; type: string; identifier: string | null }>(
        `/api/investments/instruments/${instrumentId}/identifier-at-date?date=${encodeURIComponent(date)}&type=${type}`
      ),
    getPriceHistory: (id: string, params?: { limit?: number; startDate?: string; endDate?: string }) => {
      const sp = new URLSearchParams();
      if (params?.limit) sp.append('limit', String(params.limit));
      if (params?.startDate) sp.append('startDate', params.startDate);
      if (params?.endDate) sp.append('endDate', params.endDate);
      const qs = sp.toString();
      return request<MarketPrice[]>(`/api/investments/instruments/${id}/prices${qs ? '?' + qs : ''}`);
    },
    recordPrice: (id: string, body: { price: string; currency?: string; priceTimestamp?: string; source?: string }) =>
      request<MarketPrice>(`/api/investments/instruments/${id}/prices`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getLatestPrice: (id: string) => request<MarketPrice | null>(`/api/investments/instruments/${id}/latest-price`),
    refreshInstrumentPrice: (id: string) =>
      request<{
        success: boolean;
        updated: boolean;
        status: string;
        message: string;
        latestPrice?: MarketPrice;
        source?: string;
      }>(`/api/investments/market-data/refresh/${id}`, {
        method: 'POST',
      }),
    refreshHoldingsPrices: (investmentAccountId?: string) =>
      request<{
        total: number;
        updated: number;
        failed: number;
        skipped: number;
        results: Array<{
          instrumentId: string;
          instrumentName: string;
          symbol?: string | null;
          isin?: string | null;
          status: string;
          message: string;
          price?: string | null;
          source?: string | null;
        }>;
      }>('/api/investments/market-data/refresh', {
        method: 'POST',
        body: JSON.stringify({ investmentAccountId }),
      }),
    searchMarketData: (query: string, type?: string, exchange?: string) => {
      const sp = new URLSearchParams();
      sp.append('q', query);
      if (type) sp.append('type', type);
      if (exchange) sp.append('exchange', exchange);
      return request<
        Array<{
          name: string;
          symbol?: string | null;
          isin?: string | null;
          exchange?: string | null;
          instrumentType: string;
          source: string;
        }>
      >(`/api/investments/market-data/search?${sp.toString()}`);
    },

    // Holdings
    getHoldings: (params?: { investmentAccountId?: string; instrumentType?: string; includeInactive?: boolean }) => {
      const sp = new URLSearchParams();
      if (params?.investmentAccountId) sp.append('investmentAccountId', params.investmentAccountId);
      if (params?.instrumentType) sp.append('instrumentType', params.instrumentType);
      if (params?.includeInactive) sp.append('includeInactive', 'true');
      const qs = sp.toString();
      return request<InvestmentHolding[]>(`/api/investments/holdings${qs ? '?' + qs : ''}`);
    },
    getHoldingById: (id: string) => request<InvestmentHolding>(`/api/investments/holdings/${id}`),
    updateHoldingValuation: (id: string, body: { currentPrice: string }) =>
      request<InvestmentHolding>(`/api/investments/holdings/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),

    // Transactions
    getTransactions: (params?: {
      investmentAccountId?: string;
      instrumentId?: string;
      transactionType?: string;
      search?: string;
      page?: number;
      limit?: number;
      offset?: number;
    }) => {
      const sp = new URLSearchParams();
      if (params?.investmentAccountId) sp.append('investmentAccountId', params.investmentAccountId);
      if (params?.instrumentId) sp.append('instrumentId', params.instrumentId);
      if (params?.transactionType) sp.append('transactionType', params.transactionType);
      if (params?.search !== undefined && params.search.trim() !== '') {
        sp.append('search', params.search.trim());
      }
      if (params?.page !== undefined) sp.append('page', String(params.page));
      if (params?.limit !== undefined) sp.append('limit', String(params.limit));
      if (params?.offset !== undefined) sp.append('offset', String(params.offset));
      const qs = sp.toString();
      return request<InvestmentTransactionListResponse>(
        `/api/investments/transactions${qs ? '?' + qs : ''}`
      );
    },
    getTransactionById: (id: string) => request<InvestmentTransaction>(`/api/investments/transactions/${id}`),
    createTransaction: (body: any) =>
      request<InvestmentTransaction>('/api/investments/transactions', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    deleteTransaction: (id: string) =>
      request<{ success: boolean; message: string }>(`/api/investments/transactions/${id}`, {
        method: 'DELETE',
      }),

    // SIP Plans & Executions (PHASE 2E.3)
    getSIPs: (params?: { investmentAccountId?: string; status?: string; includeInactive?: boolean }) => {
      const sp = new URLSearchParams();
      if (params?.investmentAccountId) sp.append('investmentAccountId', params.investmentAccountId);
      if (params?.status) sp.append('status', params.status);
      if (params?.includeInactive) sp.append('includeInactive', 'true');
      const qs = sp.toString();
      return request<SIPPlan[]>(`/api/investments/sips${qs ? '?' + qs : ''}`);
    },
    getDueSIPs: (asOfDate?: string) => {
      const sp = new URLSearchParams();
      if (asOfDate) sp.append('asOfDate', asOfDate);
      const qs = sp.toString();
      return request<SIPPlan[]>(`/api/investments/sips/due${qs ? '?' + qs : ''}`);
    },
    getSIPById: (id: string) => request<SIPPlan>(`/api/investments/sips/${id}`),
    createSIP: (body: Partial<SIPPlan>) =>
      request<SIPPlan>('/api/investments/sips', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateSIP: (id: string, body: Partial<SIPPlan>) =>
      request<SIPPlan>(`/api/investments/sips/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    setSIPStatus: (id: string, status: 'ACTIVE' | 'PAUSED' | 'CANCELLED' | 'COMPLETED') =>
      request<{ success: boolean; id: string; status: string }>(`/api/investments/sips/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    executeSIP: (id: string) =>
      request<SIPExecutionResult>(`/api/investments/sips/${id}/execute`, {
        method: 'POST',
      }),
    getSIPExecutions: (params?: { sipPlanId?: string; status?: string; limit?: number; offset?: number }) => {
      const sp = new URLSearchParams();
      if (params?.sipPlanId) sp.append('sipPlanId', params.sipPlanId);
      if (params?.status) sp.append('status', params.status);
      if (params?.limit) sp.append('limit', String(params.limit));
      if (params?.offset) sp.append('offset', String(params.offset));
      const qs = sp.toString();
      return request<{ items: SIPExecution[]; total: number; limit: number; offset: number; page: number; totalPages: number }>(
        `/api/investments/sips/executions${qs ? '?' + qs : ''}`
      );
    },
  },
  notifications: {
    list: (params?: { limit?: number; offset?: number; unreadOnly?: boolean }) => {
      const sp = new URLSearchParams();
      if (params?.limit) sp.append('limit', String(params.limit));
      if (params?.offset) sp.append('offset', String(params.offset));
      if (params?.unreadOnly !== undefined) sp.append('unreadOnly', String(params.unreadOnly));
      const qs = sp.toString();
      return request<NotificationListResponse>(`/api/notifications${qs ? '?' + qs : ''}`);
    },
    getUnreadCount: () =>
      request<{ unreadCount: number }>('/api/notifications/unread-count'),
    markAsRead: (id: string, isRead = true) =>
      request<AppNotification>(`/api/notifications/${id}/read`, {
        method: 'PATCH',
        body: JSON.stringify({ isRead }),
      }),
    markAllAsRead: () =>
      request<{ updatedCount: number }>('/api/notifications/read-all', {
        method: 'PATCH',
      }),
  },
  goals: {
    list: (params?: { status?: string; goalType?: string }) => {
      const sp = new URLSearchParams();
      if (params?.status) sp.append('status', params.status);
      if (params?.goalType) sp.append('goalType', params.goalType);
      const qs = sp.toString();
      return request<InvestmentGoal[]>(`/api/investment-goals${qs ? '?' + qs : ''}`);
    },
    getSummary: () => request<InvestmentGoalsSummary>('/api/investment-goals/summary'),
    getById: (id: string) => request<InvestmentGoal>(`/api/investment-goals/${id}`),
    create: (body: {
      name: string;
      goalType: string;
      targetAmount: string;
      targetDate: string;
      currentAmount?: string;
      initialAmount?: string;
      linkedAccountId?: string | null;
      description?: string | null;
      status?: string;
      priority?: string | null;
    }) =>
      request<InvestmentGoal>('/api/investment-goals', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    update: (
      id: string,
      body: Partial<{
        name: string;
        goalType: string;
        targetAmount: string;
        targetDate: string;
        currentAmount: string;
        initialAmount: string;
        linkedAccountId: string | null;
        description: string | null;
        status: string;
        priority: string | null;
      }>
    ) =>
      request<InvestmentGoal>(`/api/investment-goals/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    contribute: (id: string, amount: string, mode: 'ADD' | 'SET' = 'ADD') =>
      request<InvestmentGoal>(`/api/investment-goals/${id}/contribute`, {
        method: 'POST',
        body: JSON.stringify({ amount, mode }),
      }),
    delete: (id: string) =>
      request<{ success: boolean; message: string }>(`/api/investment-goals/${id}`, {
        method: 'DELETE',
      }),
  },
  importExport: {
    preview: (rawData: string, format?: string) =>
      request<ImportPreviewResult>('/api/import/preview', {
        method: 'POST',
        body: JSON.stringify({ rawData, format }),
      }),
    commit: (params: { previewId?: string; payload?: any; skipDuplicates?: boolean }) =>
      request<ImportCommitResult>('/api/import/commit', {
        method: 'POST',
        body: JSON.stringify(params),
      }),
    downloadBackup: async () => {
      const blob = await downloadAuthenticatedBlob('/api/export/backup', 'Failed to export backup');
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wealth-os-backup-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    },
    downloadTransactionsCsv: async () => {
      const blob = await downloadAuthenticatedBlob(
        '/api/export/transactions.csv',
        'Failed to export transactions CSV'
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wealth-os-transactions-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    },
    downloadInvestmentsCsv: async () => {
      const blob = await downloadAuthenticatedBlob(
        '/api/export/investments.csv',
        'Failed to export investments CSV'
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wealth-os-investments-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    },
  },
  tax: {
    getYears: () =>
      request<{ years: string[]; currentYear?: string; disclaimer?: string }>('/api/tax/years'),
    getSummary: (financialYear?: string) =>
      request<any>(
        financialYear
          ? `/api/tax/summary?financialYear=${encodeURIComponent(financialYear)}`
          : '/api/tax/summary'
      ),
    getLots: (financialYear?: string) =>
      request<{ lots: any[]; total: number; disclaimer?: string }>(
        financialYear
          ? `/api/tax/lots?financialYear=${encodeURIComponent(financialYear)}`
          : '/api/tax/lots'
      ),
    recalculate: (financialYear?: string) =>
      request<any>('/api/tax/recalculate', {
        method: 'POST',
        body: JSON.stringify({ financialYear }),
      }),
    exportReport: async (financialYear: string, format: 'csv' | 'json') => {
      return downloadAuthenticatedBlob(
        `/api/tax/export?financialYear=${encodeURIComponent(financialYear)}&format=${format}`,
        'Export failed'
      );
    },
  },
  insurance: {
    getDashboard: (renewalWindowDays?: number, options?: ApiRequestOptions) => {
      const sp = new URLSearchParams();
      if (renewalWindowDays !== undefined) {
        sp.append('renewalWindowDays', String(renewalWindowDays));
      }
      const qs = sp.toString();
      return request<InsuranceDashboardData>(
        `/api/insurance/dashboard${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    getRenewals: (days?: number, options?: ApiRequestOptions) => {
      const sp = new URLSearchParams();
      if (days !== undefined) {
        sp.append('days', String(days));
      }
      const qs = sp.toString();
      return request<InsuranceRenewalsData>(
        `/api/insurance/renewals${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    listPolicies: (params?: InsurancePolicyListParams, options?: ApiRequestOptions) => {
      const sp = new URLSearchParams();
      if (params) {
        if (params.search && params.search.trim()) sp.append('search', params.search.trim());
        if (params.policyType) sp.append('policyType', params.policyType);
        if (params.status) sp.append('status', params.status);
        if (params.storedStatus) sp.append('storedStatus', params.storedStatus);
        if (params.includeArchived !== undefined) {
          sp.append('includeArchived', String(params.includeArchived));
        }
        if (params.sortBy) sp.append('sortBy', params.sortBy);
        if (params.sortOrder) sp.append('sortOrder', params.sortOrder);
        if (params.page !== undefined) sp.append('page', String(params.page));
        if (params.limit !== undefined) sp.append('limit', String(params.limit));
        if (params.renewalWindowDays !== undefined) {
          sp.append('renewalWindowDays', String(params.renewalWindowDays));
        }
      }
      const qs = sp.toString();
      return request<InsurancePaginatedResult<InsurancePolicy>>(
        `/api/insurance/policies${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    getPolicyDetail: (id: string, renewalWindowDays?: number, options?: ApiRequestOptions) => {
      const sp = new URLSearchParams();
      if (renewalWindowDays !== undefined) {
        sp.append('renewalWindowDays', String(renewalWindowDays));
      }
      const qs = sp.toString();
      return request<InsurancePolicyDetail>(
        `/api/insurance/policies/${encodeURIComponent(id)}${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    createPolicy: (body: CreateInsurancePolicyPayload) =>
      request<InsurancePolicyDetail>('/api/insurance/policies', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updatePolicy: (id: string, body: UpdateInsurancePolicyPayload) =>
      request<InsurancePolicy>(`/api/insurance/policies/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    amendCurrentTerm: (id: string, body: AmendInsuranceTermPayload) =>
      request<AmendInsuranceTermResult>(
        `/api/insurance/policies/${encodeURIComponent(id)}/terms/amend`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      ),
    renewPolicy: (id: string, body: RenewInsurancePolicyPayload) =>
      request<RenewInsurancePolicyResult>(
        `/api/insurance/policies/${encodeURIComponent(id)}/renew`,
        {
          method: 'POST',
          headers: body.idempotencyKey ? { 'Idempotency-Key': body.idempotencyKey } : undefined,
          body: JSON.stringify(body),
        }
      ),
    archivePolicy: (id: string) =>
      request<InsurancePolicy>(`/api/insurance/policies/${encodeURIComponent(id)}/archive`, {
        method: 'POST',
      }),
    restorePolicy: (id: string) =>
      request<InsurancePolicy>(`/api/insurance/policies/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
      }),
    deletePolicy: async (
      id: string,
      mode: 'auto' | 'archive' | 'delete' = 'auto'
    ): Promise<DeleteInsurancePolicyResult> => {
      const sp = new URLSearchParams();
      if (mode) sp.append('mode', mode);
      const envelope = await request<{
        success: boolean;
        action: 'ARCHIVED' | 'DELETED';
        message: string;
        data: InsurancePolicy | null;
      }>(
        `/api/insurance/policies/${encodeURIComponent(id)}?${sp.toString()}`,
        { method: 'DELETE' },
        { returnEnvelope: true }
      );
      return {
        action: envelope.action,
        message: envelope.message,
        policy: envelope.data ?? null,
      };
    },
    listPayments: (params?: InsurancePaymentListParams, options?: ApiRequestOptions) => {
      const sp = new URLSearchParams();
      if (params) {
        if (params.policyId) sp.append('policyId', params.policyId);
        if (params.policyTermId) sp.append('policyTermId', params.policyTermId);
        if (params.paymentMethod) sp.append('paymentMethod', params.paymentMethod);
        if (params.startDate) sp.append('startDate', params.startDate);
        if (params.endDate) sp.append('endDate', params.endDate);
        if (params.page !== undefined) sp.append('page', String(params.page));
        if (params.limit !== undefined) sp.append('limit', String(params.limit));
      }
      const qs = sp.toString();
      return request<InsurancePaginatedResult<InsurancePremiumPayment>>(
        `/api/insurance/payments${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    listPolicyPayments: (
      policyId: string,
      params?: Omit<InsurancePaymentListParams, 'policyId'>,
      options?: ApiRequestOptions
    ) => {
      const sp = new URLSearchParams();
      if (params) {
        if (params.policyTermId) sp.append('policyTermId', params.policyTermId);
        if (params.paymentMethod) sp.append('paymentMethod', params.paymentMethod);
        if (params.startDate) sp.append('startDate', params.startDate);
        if (params.endDate) sp.append('endDate', params.endDate);
        if (params.page !== undefined) sp.append('page', String(params.page));
        if (params.limit !== undefined) sp.append('limit', String(params.limit));
      }
      const qs = sp.toString();
      return request<InsurancePaginatedResult<InsurancePremiumPayment>>(
        `/api/insurance/policies/${encodeURIComponent(policyId)}/payments${qs ? '?' + qs : ''}`,
        { method: 'GET', signal: options?.signal },
        { timeoutMs: options?.timeoutMs }
      );
    },
    recordPayment: async (
      policyId: string,
      body: RecordInsurancePaymentPayload
    ): Promise<RecordInsurancePaymentResult> => {
      const envelope = await request<{
        success: boolean;
        message: string;
        deduplicated?: boolean;
        data: InsurancePremiumPayment;
      }>(
        `/api/insurance/policies/${encodeURIComponent(policyId)}/payments`,
        {
          method: 'POST',
          headers: body.idempotencyKey ? { 'Idempotency-Key': body.idempotencyKey } : undefined,
          body: JSON.stringify(body),
        },
        { returnEnvelope: true }
      );
      return {
        payment: envelope.data,
        deduplicated: Boolean(envelope.deduplicated),
        message: envelope.message || 'Premium payment recorded successfully',
      };
    },
  },
};
