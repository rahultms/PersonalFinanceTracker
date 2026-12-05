import { Router, NextFunction } from 'express';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { TaxReportingService } from '../services/tax-reporting.service.ts';
import { TaxEngineService } from '../services/tax-engine.service.ts';
import { MANDATORY_TAX_DISCLAIMER } from '../utils/tax-rules.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();

// All tax routes require authentication and CSRF verification on mutations
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

/**
 * GET /api/tax/years
 * Returns all financial years for which the user has transactions/realizations.
 */
router.get('/years', async (req: any, res, next: NextFunction) => {
  try {
    const years = await TaxReportingService.getAvailableFinancialYears(req.user.id);
    res.json({
      success: true,
      data: {
        years,
        disclaimer: MANDATORY_TAX_DISCLAIMER,
      },
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve tax years.',
    });
  }
});

/**
 * GET /api/tax/summary
 * Returns aggregated capital gains summary for the requested financial year.
 * Query: financialYear (e.g. "FY 2024-25")
 */
router.get('/summary', async (req: any, res, next: NextFunction) => {
  try {
    const financialYear = req.query.financialYear as string | undefined;
    const summary = await TaxReportingService.getTaxSummary(req.user.id, financialYear);
    res.json({
      success: true,
      data: summary,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch tax summary.',
    });
  }
});

/**
 * GET /api/tax/lots
 * Returns individual FIFO matched lots for audit and schedule preparation.
 */
router.get('/lots', async (req: any, res, next: NextFunction) => {
  try {
    const financialYear = req.query.financialYear as string | undefined;
    const classification = req.query.classification as 'SHORT_TERM' | 'LONG_TERM' | undefined;
    const assetClass = req.query.assetClass as string | undefined;
    const instrumentId = req.query.instrumentId as string | undefined;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 200;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const lots = await TaxReportingService.getTaxLots(req.user.id, {
      financialYear,
      classification,
      assetClass,
      instrumentId,
      limit,
      offset,
    });

    res.json({
      success: true,
      data: {
        lots,
        total: lots.length,
        disclaimer: MANDATORY_TAX_DISCLAIMER,
      },
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to fetch tax lots.',
    });
  }
});

/**
 * POST /api/tax/recalculate
 * Replays all user investment transactions through deterministic FIFO engine.
 */
router.post('/recalculate', async (req: any, res, next: NextFunction) => {
  try {
    const financialYear = (req.body?.financialYear || req.query.financialYear) as string | undefined;
    const summary = await TaxReportingService.recalculateAndGetSummary(req.user.id, financialYear);
    res.json({
      success: true,
      message: 'Tax realizations recalculated successfully.',
      data: summary,
    });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to recalculate tax realizations.',
    });
  }
});

/**
 * GET /api/tax/export
 * Exports tax lots as CSV or JSON formatted report.
 */
router.get('/export', async (req: any, res, next: NextFunction) => {
  try {
    const financialYear = req.query.financialYear as string | undefined;
    const format = (req.query.format as string || 'csv').toLowerCase();

    const lots = await TaxReportingService.getTaxLots(req.user.id, {
      financialYear,
      limit: 5000,
    });
    const summary = await TaxReportingService.getTaxSummary(req.user.id, financialYear);

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="tax_capital_gains_${(financialYear || 'all').replace(/\s+/g, '_')}.json"`
      );
      return res.send(JSON.stringify({ summary, lots }, null, 2));
    }

    // CSV format
    const headers = [
      'Disposal Date',
      'Instrument Name',
      'Symbol',
      'ISIN',
      'Asset Type',
      'Account',
      'Quantity',
      'Acquisition Date',
      'Holding Period (Days)',
      'Classification',
      'Acquisition Price (INR)',
      'Acquisition Expenses (INR)',
      'Acquisition Cost (INR)',
      'Cost Basis (INR)',
      'Disposal Price (INR)',
      'Sale Proceeds (INR)',
      'Transfer Expenses (INR)',
      'Applicable Fees (INR)',
      'Deductible Expenses (INR)',
      'Non-Deductible STT (INR)',
      'Realized Gain/Loss (INR)',
      'Tax Year',
      'Tax Rule Version',
      'Applicable Rate',
      'Resolution Status',
      'Unresolved Reason',
      'Sell Transaction ID',
      'Buy Transaction ID',
    ];

    const rows = lots.map((l: any) => [
      l.disposalDate ? new Date(l.disposalDate).toISOString().split('T')[0] : '',
      `"${(l.instrumentName || '').replace(/"/g, '""')}"`,
      `"${(l.symbol || '').replace(/"/g, '""')}"`,
      `"${(l.isin || '').replace(/"/g, '""')}"`,
      l.taxAssetType || '',
      `"${(l.accountName || '').replace(/"/g, '""')}"`,
      l.matchedQuantity || '0',
      l.acquisitionDate ? new Date(l.acquisitionDate).toISOString().split('T')[0] : '',
      l.holdingPeriodDays ?? 0,
      l.classification || '',
      l.acquisitionPrice || '0',
      l.acquisitionExpenses || '0',
      l.acquisitionCost || l.costBasis || '0',
      l.costBasis || '0',
      l.disposalPrice || '0',
      l.saleProceeds || '0',
      l.transferExpenses || '0',
      l.applicableFees || '0',
      l.deductibleExpenses || l.applicableFees || '0',
      l.nonDeductibleStt || '0',
      l.realizedGain || '0',
      l.taxYear || '',
      l.taxRuleVersion || '',
      `"${(l.applicableTaxRate || '').replace(/"/g, '""')}"`,
      l.resolutionStatus || 'RESOLVED',
      `"${(l.unresolvedReason || '').replace(/"/g, '""')}"`,
      `"${(l.sellTransactionId || '').replace(/"/g, '""')}"`,
      `"${(l.buyTransactionId || '').replace(/"/g, '""')}"`,
    ]);

    const summaryLines = [
      `# ==============================================================================`,
      `# CAPITAL GAINS TAX AUDIT REPORT — ${financialYear || 'ALL YEARS'}`,
      `# Statutory Scheme: Income Tax Act, 1961`,
      `# Capital Gains Summary:`,
      `#   Total Realized Gains: INR ${summary.totalRealizedGain}`,
      `#   Section 111A Gains (Listed Equity STCG @ 20%): INR ${summary.capitalGainsSummary?.section111AGains || '0.00'}`,
      `#   Section 112A Gains (Equity LTCG Taxable Net of Exemption @ 12.5%): INR ${summary.capitalGainsSummary?.section112AGains || '0.00'}`,
      `#   Section 112 Gains (Other LTCG @ 12.5%): INR ${summary.capitalGainsSummary?.section112Gains || '0.00'}`,
      `#   Section 50AA Gains (Specified Debt Funds Deemed STCG): INR ${summary.capitalGainsSummary?.section50AAGains || '0.00'}`,
      `#   Other STCG (Slab Rate): INR ${summary.capitalGainsSummary?.otherSTCG || '0.00'}`,
      `#   Other LTCG: INR ${summary.capitalGainsSummary?.otherLTCG || '0.00'}`,
      `#   Realized Capital Losses: INR ${summary.capitalGainsSummary?.capitalLosses || '0.00'}`,
      `#   Dividend Income (Sec 56(2)(i)): INR ${summary.capitalGainsSummary?.dividendIncome || '0.00'}`,
      `#   Proceeds in Suspense: INR ${summary.capitalGainsSummary?.unresolvedAmount || '0.00'}`,
      `#   Total Tax-Relevant Gains: INR ${summary.capitalGainsSummary?.totalTaxRelevantGains || '0.00'}`,
      `# Statutory Rate Benchmark (NOT FINAL TAX LIABILITY):`,
      `#   STCG Benchmark: INR ${summary.statutoryRateBenchmark?.stcgBenchmark || '0.00'}`,
      `#   LTCG Benchmark: INR ${summary.statutoryRateBenchmark?.ltcgBenchmark || '0.00'}`,
      `#   Total Benchmark: INR ${summary.statutoryRateBenchmark?.totalBenchmark || '0.00'}`,
      `#   Notice: ${summary.statutoryRateBenchmark?.disclaimer || 'NOT FINAL TAX LIABILITY'}`,
      `# Section 48 Allowable Expenses Audit:`,
      `#   Acquisition Expenses: INR ${summary.totalAcquisitionExpenses}`,
      `#   Allowable Transfer Expenses: INR ${summary.totalTransferExpenses}`,
      `#   Non-Deductible STT: INR ${summary.totalNonDeductibleStt}`,
      `# ==============================================================================`,
      ``,
    ];

    const csvContent = [...summaryLines, headers.join(','), ...rows.map((r: any) => r.join(','))].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="tax_capital_gains_${(financialYear || 'all').replace(/\s+/g, '_')}.csv"`
    );
    return res.send(csvContent);
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to export tax report.',
    });
  }
});

export default router;
