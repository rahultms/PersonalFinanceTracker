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
} from '../types/index.ts';

const TOKEN_KEY = 'finance_tracker_jwt_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken() {
  localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (token) {
    (headers as any)['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(endpoint, {
    ...options,
    headers,
  });

  const data: ApiResponse<T> = await response.json().catch(() => ({
    success: false,
    error: 'Server returned an invalid response',
  }));

  if (!response.ok || !data.success) {
    if (response.status === 401) {
      // Clear token on authentication failure
      clearStoredToken();
      window.dispatchEvent(new Event('auth_unauthorized'));
    }
    throw new Error(data.error || 'An unexpected error occurred');
  }

  return data.data as T;
}

export class ApiRequestError extends Error {
  status?: number;
  retryAfterSeconds?: number;

  constructor(message: string, status?: number, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function publicAuthRequest<T>(
  endpoint: string,
  body: Record<string, unknown>
): Promise<{ message: string; data: T }> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const payload = (await response.json().catch(() => ({
    success: false,
    error: 'Server returned an invalid response',
  }))) as ApiResponse<T> & { retryAfterSeconds?: number };

  if (!response.ok || !payload.success) {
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
      retryAfterSeconds
    );
  }

  return {
    message: payload.message || '',
    data: payload.data as T,
  };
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
    register: (body: { name: string; email: string; password: string; currency?: string; timezone?: string }) =>
      request<{ user: User; token: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    login: (body: { email: string; password: string }) =>
      request<{ user: User; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    me: () => request<User>('/api/auth/me'),
    updateProfile: (body: { name?: string; currency?: string; timezone?: string }) =>
      request<User>('/api/auth/profile', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    logout: () =>
      request<{ message: string }>('/api/auth/logout', {
        method: 'POST',
      }),
    logoutAll: () =>
      request<{ message: string }>('/api/auth/logout-all', {
        method: 'POST',
      }),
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
      request<{ success: boolean; data: Category; message: string }>(`/api/categories/${id}/reactivate`, {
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
    demo: () =>
      request<{ user: User; token: string }>('/api/seed/demo', {
        method: 'POST',
      }),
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
      limit?: number;
      offset?: number;
    }) => {
      const sp = new URLSearchParams();
      if (params?.investmentAccountId) sp.append('investmentAccountId', params.investmentAccountId);
      if (params?.instrumentId) sp.append('instrumentId', params.instrumentId);
      if (params?.transactionType) sp.append('transactionType', params.transactionType);
      if (params?.limit) sp.append('limit', String(params.limit));
      if (params?.offset) sp.append('offset', String(params.offset));
      const qs = sp.toString();
      return request<{ items: InvestmentTransaction[]; total: number; limit: number; offset: number }>(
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
      const token = getStoredToken();
      const res = await fetch('/api/export/backup', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to export backup');
      const blob = await res.blob();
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
      const token = getStoredToken();
      const res = await fetch('/api/export/transactions.csv', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to export transactions CSV');
      const blob = await res.blob();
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
      const token = getStoredToken();
      const res = await fetch('/api/export/investments.csv', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to export investments CSV');
      const blob = await res.blob();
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
      const token = getStoredToken();
      const res = await fetch(
        `/api/tax/export?financialYear=${encodeURIComponent(financialYear)}&format=${format}`,
        {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }
      );
      if (!res.ok) throw new Error(`Export failed (${res.statusText || res.status})`);
      return res.blob();
    },
  },
};
