import { Router, NextFunction } from 'express';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';
import {
  investmentAccountSchema,
  updateInvestmentAccountSchema,
  investmentInstrumentSchema,
  updateInvestmentInstrumentSchema,
  recordMarketPriceSchema,
  investmentTransactionSchema,
  sipPlanSchema,
  updateSipPlanSchema,
  executeSipSchema,
  updateInvestmentHoldingSchema,
  changeIdentifierSchema,
  parseInvestmentTransactionListQuery,
} from '../utils/validation.ts';
import { InvestmentAccountsService } from '../services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../services/investment-instruments.service.ts';
import { MarketDataService } from '../services/market-data.service.ts';
import { InvestmentHoldingsService } from '../services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../services/investment-transactions.service.ts';
import { SIPService } from '../services/sip.service.ts';
import { PortfolioService } from '../services/portfolio.service.ts';
import { InvestmentAnalyticsService } from '../services/investment-analytics.service.ts';

const router = Router();

// All investment routes require authenticated user and CSRF verification on mutations
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

// ============================================================================
// 1. Investment Accounts
// ============================================================================

router.get('/accounts', async (req: any, res, next: NextFunction) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const accounts = await InvestmentAccountsService.listAccounts(req.user.id, includeInactive);
    return res.json({ success: true, data: accounts });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment accounts.',
    });
  }
});

router.get('/accounts/:id', async (req: any, res, next: NextFunction) => {
  try {
    const account = await InvestmentAccountsService.getAccountById(req.user.id, req.params.id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Investment account not found' });
    }
    return res.json({ success: true, data: account });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment account.',
    });
  }
});

router.get('/accounts/:id/summary', async (req: any, res, next: NextFunction) => {
  try {
    const summary = await PortfolioService.getAccountSummary(req.user.id, req.params.id);
    return res.json({ success: true, data: summary });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      detectNotFound: true,
      fallbackMessage: 'Failed to retrieve investment account summary.',
    });
  }
});

router.post('/accounts', async (req: any, res, next: NextFunction) => {
  try {
    const validated = investmentAccountSchema.parse(req.body);
    const account = await InvestmentAccountsService.createAccount(req.user.id, validated);
    return res.status(201).json({ success: true, data: account });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create investment account.',
    });
  }
});

router.put('/accounts/:id', async (req: any, res, next: NextFunction) => {
  try {
    const validated = updateInvestmentAccountSchema.parse(req.body);
    const account = await InvestmentAccountsService.updateAccount(req.user.id, req.params.id, validated);
    return res.json({ success: true, data: account });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update investment account.',
    });
  }
});

router.delete('/accounts/:id', async (req: any, res, next: NextFunction) => {
  try {
    const result = await InvestmentAccountsService.archiveAccount(req.user.id, req.params.id);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to archive investment account.',
    });
  }
});

// ============================================================================
// 2. Investment Instruments & Market Prices (PHASE 2C)
// ============================================================================

router.get('/instruments', async (req: any, res, next: NextFunction) => {
  try {
    const instruments = await InvestmentInstrumentsService.listInstruments(req.user.id, {
      instrumentType: req.query.instrumentType as string,
      includeInactive: req.query.includeInactive === 'true',
      search: req.query.search as string,
      exchange: req.query.exchange as string,
    });
    return res.json({ success: true, data: instruments });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment instruments.',
    });
  }
});

router.get('/instruments/search', async (req: any, res, next: NextFunction) => {
  try {
    const query = (req.query.q as string) || (req.query.search as string) || '';
    const type = req.query.type as string;
    const exchange = req.query.exchange as string;
    const instruments = await InvestmentInstrumentsService.searchInstruments(
      req.user.id,
      query,
      type,
      exchange
    );
    return res.json({ success: true, data: instruments });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to search investment instruments.',
    });
  }
});

router.get('/instruments/:id', async (req: any, res, next: NextFunction) => {
  try {
    const instrument = await InvestmentInstrumentsService.getInstrumentById(req.user.id, req.params.id);
    if (!instrument) {
      return res.status(404).json({ success: false, error: 'Investment instrument not found' });
    }
    return res.json({ success: true, data: instrument });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment instrument.',
    });
  }
});

router.post('/instruments', async (req: any, res, next: NextFunction) => {
  try {
    const validated = investmentInstrumentSchema.parse(req.body);
    const instrument = await InvestmentInstrumentsService.createInstrument(req.user.id, validated);
    return res.status(201).json({ success: true, data: instrument });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create investment instrument.',
    });
  }
});

router.put('/instruments/:id', async (req: any, res, next: NextFunction) => {
  try {
    const validated = updateInvestmentInstrumentSchema.parse(req.body);
    const instrument = await InvestmentInstrumentsService.updateInstrument(req.user.id, req.params.id, validated);
    return res.json({ success: true, data: instrument });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update investment instrument.',
    });
  }
});

router.delete('/instruments/:id', async (req: any, res, next: NextFunction) => {
  try {
    const result = await InvestmentInstrumentsService.archiveInstrument(req.user.id, req.params.id);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to archive investment instrument.',
    });
  }
});

// ============================================================================
// Phase 10.4: Symbol / ISIN Identifier History & Change Workflow Endpoints
// ============================================================================

router.get('/instruments/:id/identifier-history', async (req: any, res, next: NextFunction) => {
  try {
    const history = await InvestmentInstrumentsService.getIdentifierHistory(req.user.id, req.params.id);
    return res.json({ success: true, data: history });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to retrieve identifier history.',
    });
  }
});

router.post('/instruments/:id/change-identifier/preview', async (req: any, res, next: NextFunction) => {
  try {
    const validated = changeIdentifierSchema.parse(req.body);
    const preview = await InvestmentInstrumentsService.previewChangeIdentifier(req.user.id, req.params.id, validated);
    return res.json({ success: true, data: preview });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to preview identifier change.',
    });
  }
});

router.post('/instruments/:id/change-identifier', async (req: any, res, next: NextFunction) => {
  try {
    const validated = changeIdentifierSchema.parse(req.body);
    const result = await InvestmentInstrumentsService.changeIdentifier(req.user.id, req.params.id, validated);
    return res.status(200).json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to change identifier.',
    });
  }
});

router.get('/instruments/:id/identifier-at-date', async (req: any, res, next: NextFunction) => {
  try {
    const date = req.query.date as string;
    const type = (req.query.type as string) || 'SYMBOL';
    if (!date) {
      return res.status(400).json({ success: false, error: "Query parameter 'date' is required." });
    }
    const identifier = await InvestmentInstrumentsService.getIdentifierAtDate(
      req.user.id,
      req.params.id,
      type.toUpperCase() as any,
      date
    );
    return res.json({ success: true, data: { instrumentId: req.params.id, date, type, identifier } });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to look up historical identifier.',
    });
  }
});

// Market Price Endpoints (PHASE 2C & 2D)
router.get('/instruments/:id/prices', async (req: any, res, next: NextFunction) => {
  try {
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    const prices = await MarketDataService.getPriceHistory(req.user.id, req.params.id, {
      limit,
      startDate,
      endDate,
    });
    return res.json({ success: true, data: prices });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to retrieve price history.',
    });
  }
});

router.get('/instruments/:id/latest-price', async (req: any, res, next: NextFunction) => {
  try {
    const latest = await MarketDataService.getLatestPrice(req.user.id, req.params.id);
    return res.json({ success: true, data: latest });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to retrieve latest price.',
    });
  }
});

router.post('/instruments/:id/prices', async (req: any, res, next: NextFunction) => {
  try {
    const validated = recordMarketPriceSchema.parse(req.body);
    const priceRecord = await MarketDataService.recordPrice(req.user.id, req.params.id, validated);
    return res.status(201).json({ success: true, data: priceRecord });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to record market price.',
    });
  }
});

router.post('/instruments/:id/sync-history', async (req: any, res, next: NextFunction) => {
  try {
    const startDate = req.body.startDate || req.query.startDate;
    const endDate = req.body.endDate || req.query.endDate;
    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, error: 'startDate and endDate are required' });
    }
    const result = await MarketDataService.syncHistoricalPrices(req.user.id, req.params.id, startDate, endDate);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to sync historical prices.',
    });
  }
});

// PHASE 2D: Free Market Data Refresh & Search Endpoints
router.post('/market-data/refresh', async (req: any, res, next: NextFunction) => {
  try {
    const investmentAccountId = (req.body?.investmentAccountId || req.query?.investmentAccountId) as string;
    const summary = await MarketDataService.refreshUserHoldingsPrices(req.user.id, investmentAccountId);
    return res.json({ success: true, data: summary });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to refresh market prices.',
    });
  }
});

router.post('/market-data/refresh/:instrumentId', async (req: any, res, next: NextFunction) => {
  try {
    const result = await MarketDataService.refreshInstrumentPrice(req.user.id, req.params.instrumentId);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to refresh instrument price.',
    });
  }
});

router.get('/market-data/search', async (req: any, res, next: NextFunction) => {
  try {
    const query = (req.query.q as string) || (req.query.search as string) || '';
    const type = req.query.type as string;
    const exchange = req.query.exchange as string;
    const results = await MarketDataService.searchMarketData(query, type, exchange);
    return res.json({ success: true, data: results });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to search market data.',
    });
  }
});

// ============================================================================
// 3. Investment Holdings
// ============================================================================

router.get('/holdings', async (req: any, res, next: NextFunction) => {
  try {
    const holdings = await InvestmentHoldingsService.listHoldings(req.user.id, {
      investmentAccountId: req.query.investmentAccountId as string,
      instrumentType: req.query.instrumentType as string,
      includeInactive: req.query.includeInactive === 'true',
    });
    return res.json({ success: true, data: holdings });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve holdings.',
    });
  }
});

router.get('/holdings/:id', async (req: any, res, next: NextFunction) => {
  try {
    const holding = await InvestmentHoldingsService.getHoldingById(req.user.id, req.params.id);
    if (!holding) {
      return res.status(404).json({ success: false, error: 'Holding not found' });
    }
    return res.json({ success: true, data: holding });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve holding.',
    });
  }
});

router.put('/holdings/:id', async (req: any, res, next: NextFunction) => {
  try {
    const validated = updateInvestmentHoldingSchema.parse(req.body);
    const updated = await InvestmentHoldingsService.updateHoldingValuation(req.user.id, req.params.id, validated);
    return res.json({ success: true, data: updated });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update holding valuation.',
    });
  }
});

// ============================================================================
// 4. Investment Transactions
// ============================================================================

router.get('/transactions', async (req: any, res, next: NextFunction) => {
  try {
    let parsedQuery;
    try {
      parsedQuery = parseInvestmentTransactionListQuery(
        req.query as Record<string, unknown>
      );
    } catch (validationErr: unknown) {
      const message =
        validationErr instanceof Error
          ? validationErr.message
          : 'Invalid query parameters.';
      return res.status(400).json({ success: false, error: message });
    }

    const result = await InvestmentTransactionsService.listTransactions(
      req.user.id,
      parsedQuery
    );
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment transactions.',
    });
  }
});

router.get('/transactions/:id', async (req: any, res, next: NextFunction) => {
  try {
    const tx = await InvestmentTransactionsService.getTransactionById(req.user.id, req.params.id);
    if (!tx) {
      return res.status(404).json({ success: false, error: 'Transaction not found' });
    }
    return res.json({ success: true, data: tx });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve investment transaction.',
    });
  }
});

router.post('/transactions', async (req: any, res, next: NextFunction) => {
  try {
    const validated = investmentTransactionSchema.parse(req.body);
    const tx = await InvestmentTransactionsService.recordTransaction(req.user.id, validated as any);
    return res.status(201).json({ success: true, data: tx });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to record investment transaction.',
    });
  }
});

router.delete('/transactions/:id', async (req: any, res, next: NextFunction) => {
  try {
    const result = await InvestmentTransactionsService.deleteTransaction(req.user.id, req.params.id);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to delete investment transaction.',
    });
  }
});

router.get('/cash-movements', async (req: any, res, next: NextFunction) => {
  try {
    const movements = await InvestmentTransactionsService.getCashMovements(req.user.id, {
      investmentTransactionId: req.query.investmentTransactionId as string,
      accountId: req.query.accountId as string,
      direction: req.query.direction as string,
      movementType: req.query.movementType as string,
    });
    return res.json({ success: true, data: movements });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve cash movements.',
    });
  }
});

// ============================================================================
// 5. SIP Plans & Executions (PHASE 2E.3)
// ============================================================================

router.get('/sips', async (req: any, res, next: NextFunction) => {
  try {
    const sips = await SIPService.listSIPPlans(req.user.id, {
      investmentAccountId: req.query.investmentAccountId as string,
      status: req.query.status as string,
      includeInactive: req.query.includeInactive === 'true',
    });
    return res.json({ success: true, data: sips });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve SIP plans.',
    });
  }
});

router.get('/sips/due', async (req: any, res, next: NextFunction) => {
  try {
    const dueSips = await SIPService.listDueSIPs(req.user.id, req.query.asOfDate as string);
    return res.json({ success: true, data: dueSips });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve due SIP plans.',
    });
  }
});

router.get('/sips/executions', async (req: any, res, next: NextFunction) => {
  try {
    const result = await SIPService.listSIPExecutions(req.user.id, {
      sipPlanId: req.query.sipPlanId as string,
      status: req.query.status as string,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 50,
      offset: req.query.offset ? parseInt(req.query.offset as string, 10) : 0,
    });
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve SIP executions.',
    });
  }
});

router.get('/sips/:id', async (req: any, res, next: NextFunction) => {
  try {
    const sip = await SIPService.getSIPPlanById(req.user.id, req.params.id);
    if (!sip) {
      return res.status(404).json({ success: false, error: 'SIP plan not found' });
    }
    return res.json({ success: true, data: sip });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve SIP plan.',
    });
  }
});

router.post('/sips', async (req: any, res, next: NextFunction) => {
  try {
    const validated = sipPlanSchema.parse(req.body);
    const sip = await SIPService.createSIPPlan(req.user.id, validated);
    return res.status(201).json({ success: true, data: sip });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to create SIP plan.',
    });
  }
});

router.post('/sips/:id/execute', async (req: any, res, next: NextFunction) => {
  try {
    const validated = executeSipSchema.parse(req.body || {});
    const result = await SIPService.executeSIP(req.user.id, req.params.id, validated);
    if (!result.success) {
      return res.status(400).json({ success: false, data: result, error: result.message });
    }
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to execute SIP plan.',
    });
  }
});

router.put('/sips/:id', async (req: any, res, next: NextFunction) => {
  try {
    const validated = updateSipPlanSchema.parse(req.body);
    const sip = await SIPService.updateSIPPlan(req.user.id, req.params.id, validated);
    return res.json({ success: true, data: sip });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update SIP plan.',
    });
  }
});

router.patch('/sips/:id/status', async (req: any, res, next: NextFunction) => {
  try {
    const { status } = req.body;
    if (!['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid SIP status' });
    }
    const result = await SIPService.setStatus(req.user.id, req.params.id, status);
    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 400,
      fallbackMessage: 'Failed to update SIP status.',
    });
  }
});

// ============================================================================
// 6. Portfolio Analytics
// ============================================================================

router.get('/portfolio/summary', async (req: any, res, next: NextFunction) => {
  try {
    const summary = await PortfolioService.getPortfolioSummary(req.user.id);
    return res.json({ success: true, data: summary });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve portfolio summary.',
    });
  }
});

router.get('/portfolio/allocation-by-type', async (req: any, res, next: NextFunction) => {
  try {
    const allocation = await PortfolioService.getAllocationByType(req.user.id);
    return res.json({ success: true, data: allocation });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve portfolio allocation by type.',
    });
  }
});

router.get('/portfolio/allocation-by-account', async (req: any, res, next: NextFunction) => {
  try {
    const allocation = await PortfolioService.getAllocationByAccount(req.user.id);
    return res.json({ success: true, data: allocation });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve portfolio allocation by account.',
    });
  }
});

router.get('/analytics', async (req: any, res, next: NextFunction) => {
  try {
    const period = (req.query.period as string) || '1Y';
    const validPeriods = ['1M', '3M', '6M', '1Y', '3Y', '5Y', 'ALL'];
    if (!validPeriods.includes(period)) {
      return res.status(400).json({
        success: false,
        error: `Invalid period '${period}'. Must be one of: ${validPeriods.join(', ')}`,
      });
    }

    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const accountId = req.query.accountId as string | undefined;

    if (startDate) {
      const parsedStart = new Date(startDate);
      if (isNaN(parsedStart.getTime())) {
        return res.status(400).json({ success: false, error: 'Invalid startDate format' });
      }
      const startYear = parsedStart.getUTCFullYear();
      if (startYear < 1970 || startYear > 2100) {
        return res.status(400).json({ success: false, error: 'startDate out of sensible range (1970-2100)' });
      }
    }

    if (endDate) {
      const parsedEnd = new Date(endDate);
      if (isNaN(parsedEnd.getTime())) {
        return res.status(400).json({ success: false, error: 'Invalid endDate format' });
      }
      const endYear = parsedEnd.getUTCFullYear();
      if (endYear < 1970 || endYear > 2100) {
        return res.status(400).json({ success: false, error: 'endDate out of sensible range (1970-2100)' });
      }
    }

    if (startDate && endDate) {
      if (new Date(startDate) > new Date(endDate)) {
        return res.status(400).json({ success: false, error: 'startDate cannot be after endDate' });
      }
    }

    if (accountId) {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(accountId)) {
        return res.status(400).json({ success: false, error: 'Invalid accountId UUID format' });
      }
    }

    const analytics = await InvestmentAnalyticsService.getPortfolioAnalytics(req.user.id, {
      period: period as any,
      startDate,
      endDate,
      accountId,
    });

    return res.json({ success: true, data: analytics });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      detectNotFound: true,
      fallbackMessage: 'Failed to retrieve portfolio analytics.',
    });
  }
});

// ============================================================================
// 7. Yearly Investment Performance By Asset Category
// ============================================================================

router.get('/analytics/yearly-performance', async (req: any, res, next: NextFunction) => {
  try {
    let year: number | undefined;
    if (req.query.year) {
      const parsedYear = parseInt(req.query.year as string, 10);
      if (isNaN(parsedYear) || parsedYear < 1970 || parsedYear > 2100) {
        return res.status(400).json({
          success: false,
          error: 'Invalid year parameter. Must be an integer between 1970 and 2100.',
        });
      }
      year = parsedYear;
    }

    const accountId = req.query.accountId as string | undefined;
    if (accountId) {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(accountId)) {
        return res.status(400).json({ success: false, error: 'Invalid accountId UUID format' });
      }
    }

    const assetClass = req.query.assetClass as string | undefined;
    const category = req.query.category as string | undefined;

    const yearlyData = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(req.user.id, {
      year,
      accountId,
      assetClass,
      category,
    });

    return res.json({ success: true, data: yearlyData });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      detectNotFound: true,
      fallbackMessage: 'Failed to retrieve yearly investment performance.',
    });
  }
});

// Alias for convenience
router.get('/portfolio/yearly-performance', async (req: any, res) => {
  const query = new URLSearchParams(req.query as Record<string, string>).toString();
  res.redirect(`/api/investments/analytics/yearly-performance${query ? '?' + query : ''}`);
});

// Alias for convenience
router.get('/portfolio/analytics', async (req: any, res) => {
  const query = new URLSearchParams(req.query as Record<string, string>).toString();
  res.redirect(`/api/investments/analytics${query ? '?' + query : ''}`);
});

export default router;
