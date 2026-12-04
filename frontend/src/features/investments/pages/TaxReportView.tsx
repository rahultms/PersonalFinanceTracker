import React, { useState, useEffect, useMemo } from 'react';
import {
  Receipt,
  Download,
  RefreshCw,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  TrendingUp,
  TrendingDown,
  Info,
  Layers,
  Search,
  Filter,
  ArrowUpRight,
  ShieldAlert,
  FileText,
  FileSpreadsheet,
} from 'lucide-react';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';

interface TaxSummary {
  financialYear: string;
  totalRealizedGain: string;
  totalProceeds: string;
  totalCostBasis: string;
  totalAcquisitionExpenses?: string;
  totalAcquisitionCost?: string;
  totalTransferExpenses?: string;
  totalFees: string;
  totalDeductibleExpenses?: string;
  totalNonDeductibleStt?: string;
  stcgGross: string;
  equityStcgGross?: string;
  otherStcgGross?: string;
  ltcgGross: string;
  equityLtcgGross: string;
  equityLtcgExemptionLimit: string;
  equityLtcgExemptionApplied: string;
  equityLtcgTaxable: string;
  otherLtcgGross: string;
  totalTaxableLtcg: string;
  lotsCount: number;
  resolvedLotsCount?: number;
  unresolvedLotsCount?: number;
  disclaimer: string;
  capitalGainsSchedule?: {
    stcgSec111A: { gains: string; applicableRate: string; statutorySection: string; description: string };
    stcgSec50AA: { gains: string; applicableRate: string; statutorySection: string; description: string };
    stcgOtherSlab: { gains: string; applicableRate: string; statutorySection: string; description: string };
    ltcgSec112A: { grossGains: string; exemptionLimit: string; exemptionApplied: string; taxableGains: string; applicableRate: string; statutorySection: string; description: string };
    ltcgSec112: { grossGains: string; taxableGains: string; applicableRate: string; statutorySection: string; description: string };
    expenseSummary: { allowableDeductionsSec48: string; nonDeductibleSttChapterVII: string; notes: string };
  };
  capitalGainsSummary?: {
    section111AGains: string;
    section112AGains: string;
    section112Gains: string;
    section50AAGains: string;
    otherSTCG: string;
    otherLTCG: string;
    capitalLosses: string;
    dividendIncome: string;
    unresolvedAmount: string;
    stcgGross: string;
    ltcgGross: string;
    totalGains: string;
    totalTaxableLtcg: string;
    exemptEquityLtcg: string;
    totalTaxRelevantGains: string;
  };
  statutoryRateBenchmark?: {
    stcgBenchmark: string;
    ltcgBenchmark: string;
    totalBenchmark: string;
    disclaimer: string;
  };
  dividendIncome?: {
    totalDividends: string;
    count: number;
    statutorySection: string;
    taxTreatment: string;
  };
  unresolvedAcquisitions?: {
    count: number;
    unallocatedQuantity: string;
    unallocatedProceeds: string;
    status: 'CLEAN' | 'ACTION_REQUIRED';
    auditNote: string;
  };
  unresolvedTaxClassifications?: {
    count: number;
    status: 'CLEAN' | 'ACTION_REQUIRED';
    auditNote: string;
  };
  taxRelevantGainsSummary?: {
    stcg20PercentBase: string;
    stcgSlabRateBase: string;
    ltcg12_5PercentBase: string;
    exemptEquityLtcg: string;
    totalTaxRelevantGains: string;
    inclusionsExclusionsNote: string;
  };
  quarterlyBreakdown: {
    q1_apr_jun: { stcg: string; ltcg: string; total: string };
    q2_jul_sep: { stcg: string; ltcg: string; total: string };
    q3_oct_dec: { stcg: string; ltcg: string; total: string };
    q4_jan_mar: { stcg: string; ltcg: string; total: string };
  };
}

interface TaxLot {
  id: string;
  holdingId?: string;
  instrumentName: string;
  instrumentSymbol?: string;
  symbol?: string;
  taxAssetType: string;
  classification: 'SHORT_TERM' | 'LONG_TERM';
  taxYear: string;
  taxRuleVersion: string;
  acquisitionDate: string | null;
  disposalDate: string;
  holdingPeriodDays: number | null;
  matchedQuantity: string;
  acquisitionPrice?: string;
  acquisitionExpenses?: string;
  acquisitionCost?: string;
  costBasis: string;
  saleProceeds: string;
  transferExpenses?: string;
  applicableFees: string;
  deductibleExpenses?: string;
  nonDeductibleStt?: string;
  realizedGain: string;
  resolutionStatus?: 'RESOLVED' | 'UNRESOLVED_ACQUISITION' | 'UNRESOLVED_TAX_CLASSIFICATION';
  unresolvedReason?: string | null;
  rateDescription?: string;
  applicableTaxRate?: string;
  notes?: string;
  lotIndex: number;
}

export const TaxReportView: React.FC = () => {
  const { toast } = useToast();
  const [financialYears, setFinancialYears] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>('FY 2024-25');
  const [summary, setSummary] = useState<TaxSummary | null>(null);
  const [lots, setLots] = useState<TaxLot[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRecalculating, setIsRecalculating] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [classificationFilter, setClassificationFilter] = useState<'ALL' | 'SHORT_TERM' | 'LONG_TERM' | 'UNRESOLVED'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // 1. Fetch available financial years on mount
  useEffect(() => {
    let mounted = true;
    const fetchYears = async () => {
      try {
        const data = await api.tax.getYears();
        if (mounted && data?.years && Array.isArray(data.years) && data.years.length > 0) {
          setFinancialYears(data.years);
          setSelectedYear(data.currentYear || data.years[0]);
        }
      } catch (err) {
        console.error('Failed to fetch tax years:', err);
      }
    };
    fetchYears();
    return () => {
      mounted = false;
    };
  }, []);

  // 2. Fetch summary & lots when selectedYear changes
  const loadTaxData = async (fy: string) => {
    setIsLoading(true);
    try {
      const [summaryData, lotsData] = await Promise.all([
        api.tax.getSummary(fy),
        api.tax.getLots(fy),
      ]);

      setSummary(summaryData);
      setLots(lotsData?.lots || []);
    } catch (err: any) {
      console.error('Error loading tax data:', err);
      toast(err.message || 'Could not fetch capital gains calculations.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (selectedYear) {
      loadTaxData(selectedYear);
    }
  }, [selectedYear]);

  // Recalculate trigger
  const handleRecalculate = async () => {
    setIsRecalculating(true);
    try {
      const updatedSummary = await api.tax.recalculate(selectedYear);
      setSummary(updatedSummary);
      await loadTaxData(selectedYear);

      toast('Replayed transaction history with deterministic FIFO matching.', 'success');
    } catch (err: any) {
      toast(err.message || 'Failed to recompute tax lots.', 'error');
    } finally {
      setIsRecalculating(false);
    }
  };

  // Export handlers
  const handleExport = async (format: 'csv' | 'json') => {
    setIsExporting(true);
    try {
      const blob = await api.tax.exportReport(selectedYear, format);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tax-capital-gains-${selectedYear.replace(/[^a-zA-Z0-9]/g, '_')}.${format}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      toast(`Capital gains report for ${selectedYear} exported as ${format.toUpperCase()}.`, 'success');
    } catch (err: any) {
      toast(err.message || 'Could not generate report file.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  // Format currency
  const formatCurrency = (val?: string | number | null) => {
    if (val === undefined || val === null || val === '') return '₹0.00';
    const num = typeof val === 'string' ? parseFloat(val) : val;
    if (isNaN(num)) return '₹0.00';
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2,
    }).format(num);
  };

  const formatDate = (dStr?: string | null) => {
    if (!dStr) return '—';
    try {
      const date = new Date(dStr);
      return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch {
      return dStr;
    }
  };

  // Filtered lots
  const filteredLots = useMemo(() => {
    return lots.filter((lot) => {
      if (classificationFilter === 'UNRESOLVED') {
        if (
          lot.resolutionStatus !== 'UNRESOLVED_ACQUISITION' &&
          lot.resolutionStatus !== 'UNRESOLVED_TAX_CLASSIFICATION'
        ) {
          return false;
        }
      } else if (classificationFilter !== 'ALL' && lot.classification !== classificationFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const sym = (lot.symbol || lot.instrumentSymbol || '').toLowerCase();
        const name = (lot.instrumentName || '').toLowerCase();
        return sym.includes(q) || name.includes(q);
      }
      return true;
    });
  }, [lots, classificationFilter, searchQuery]);

  const totalGainNum = parseFloat(summary?.totalRealizedGain || '0');
  const isGainPositive = totalGainNum >= 0;

  return (
    <div className="space-y-6 pb-12">
      {/* 1. Header & Navigation Controls */}
      <Card variant="default" padding="none" radius="2xl" className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 sm:p-6">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
                Capital Gains & Tax Schedule
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Deterministic FIFO cost-basis matching aligned with the Finance (No. 2) Act, 2024
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:self-center">
          {/* Financial Year Selector */}
          <div className="relative">
            <select
              id="tax-year-select"
              aria-label="Select Tax Financial Year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="appearance-none bg-slate-50 dark:bg-[#0F1118] border border-slate-200 dark:border-white/10 hover:border-violet-500/40 text-slate-800 dark:text-white text-xs sm:text-sm font-semibold rounded-xl pl-9 pr-8 py-2 focus:outline-none focus:ring-2 focus:ring-violet-500/30 cursor-pointer transition-all shadow-xs"
            >
              {financialYears.length > 0 ? (
                financialYears.map((fy) => (
                  <option key={fy} value={fy} className="bg-white dark:bg-[#0F1118] text-slate-800 dark:text-white">
                    {fy}
                  </option>
                ))
              ) : (
                <>
                  <option value="FY 2024-25">FY 2024-25</option>
                  <option value="FY 2023-24">FY 2023-24</option>
                  <option value="FY 2025-26">FY 2025-26</option>
                </>
              )}
            </select>
            <Calendar className="w-4 h-4 text-violet-600 dark:text-violet-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          {/* Recalculate Button */}
          <button
            type="button"
            id="recalculate-tax-btn"
            onClick={handleRecalculate}
            disabled={isRecalculating || isLoading}
            className="inline-flex flex-row items-center justify-center gap-2 whitespace-nowrap px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] active:bg-slate-300 dark:active:bg-white/[0.12] border border-slate-200 dark:border-white/10 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 transition-all cursor-pointer disabled:opacity-50"
            title="Recalculate cost-basis matching from raw transaction ledger"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isRecalculating ? 'animate-spin text-violet-600 dark:text-violet-400' : ''}`} />
            <span>{isRecalculating ? 'Recomputing...' : 'Recalculate'}</span>
          </button>

          {/* Export Actions */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              id="export-tax-csv-btn"
              onClick={() => handleExport('csv')}
              disabled={isExporting || isLoading}
              className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-3 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 dark:bg-violet-600/20 dark:hover:bg-violet-600/30 border border-violet-200 dark:border-violet-500/30 text-xs sm:text-sm font-semibold text-violet-700 dark:text-violet-300 transition-all cursor-pointer disabled:opacity-50"
              title="Export Schedule of Capital Gains as CSV"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              id="export-tax-json-btn"
              onClick={() => handleExport('json')}
              disabled={isExporting || isLoading}
              className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-slate-200 dark:border-white/10 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 transition-all cursor-pointer disabled:opacity-50"
              title="Export Full Tax Report as JSON"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>JSON</span>
            </button>
          </div>
        </div>
      </Card>

      {/* 2. Mandatory Regulatory Disclaimer Banner */}
      <div
        id="mandatory-tax-disclaimer-banner"
        className="rounded-xl border border-amber-300 dark:border-amber-500/30 bg-amber-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-amber-500/15 dark:via-amber-500/5 dark:to-transparent p-4 flex items-start gap-3 text-amber-900 dark:text-amber-200/90 text-xs sm:text-sm shadow-sm"
      >
        <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-semibold text-amber-950 dark:text-amber-300 flex items-center gap-2">
            <span>Mandatory Statutory Disclaimer</span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-200/60 dark:bg-amber-400/10 border border-amber-300 dark:border-amber-400/20 text-amber-900 dark:text-amber-300">
              Finance (No. 2) Act, 2024
            </span>
          </div>
          <p className="text-xs text-amber-900 dark:text-amber-200/80 leading-relaxed">
            {summary?.disclaimer ||
              'Tax reports and capital gains calculations provided by this application are estimates based on your recorded transactions and Indian tax rules (including the Finance (No. 2) Act, 2024). They are for informational and planning purposes only and do not constitute official tax advice or filing certification. Please verify all calculations and schedules with a qualified chartered accountant or tax professional before filing your returns.'}
          </p>
        </div>
      </div>

      {/* 2b. Missing Acquisition Lots (Section 48 Suspense Alert) */}
      {summary?.unresolvedAcquisitions && summary.unresolvedAcquisitions.count > 0 && (
        <div
          id="unresolved-acquisitions-alert"
          className="rounded-xl border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-rose-500/15 dark:via-rose-500/5 dark:to-transparent p-4 flex items-start gap-3 text-rose-900 dark:text-rose-200/90 text-xs sm:text-sm shadow-sm"
        >
          <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1.5 flex-1">
            <div className="font-semibold text-rose-950 dark:text-rose-300 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span>Missing Acquisition Lots Detected ({summary.unresolvedAcquisitions.count} lot{summary.unresolvedAcquisitions.count > 1 ? 's' : ''})</span>
                <Badge variant="rose" size="sm">
                  Action Required
                </Badge>
              </div>
              <button
                type="button"
                onClick={() => setClassificationFilter('UNRESOLVED')}
                className="text-xs text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white underline cursor-pointer font-medium"
              >
                View Unresolved Lots
              </button>
            </div>
            <p className="text-xs text-rose-900 dark:text-rose-200/80 leading-relaxed">
              {summary.unresolvedAcquisitions.auditNote}
            </p>
            <div className="flex flex-wrap gap-4 pt-1 font-mono text-[11px] text-rose-900 dark:text-rose-300/90 border-t border-rose-200 dark:border-rose-500/20">
              <span>Unallocated Quantity Sold: <strong>{parseFloat(summary.unresolvedAcquisitions.unallocatedQuantity).toLocaleString('en-IN', { maximumFractionDigits: 4 })}</strong></span>
              <span>Proceeds in Suspense: <strong>{formatCurrency(summary.unresolvedAcquisitions.unallocatedProceeds)}</strong></span>
            </div>
          </div>
        </div>
      )}

      {/* 2c. Unresolved Tax Classification (Missing Metadata Suspense Alert) */}
      {summary?.unresolvedTaxClassifications && summary.unresolvedTaxClassifications.count > 0 && (
        <div
          id="unresolved-classifications-alert"
          className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-amber-500/15 dark:via-orange-500/10 dark:to-transparent p-4 flex items-start gap-3 text-amber-900 dark:text-amber-200/90 text-xs sm:text-sm shadow-sm"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1.5 flex-1">
            <div className="font-semibold text-amber-950 dark:text-amber-300 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span>Unresolved Tax Classifications Detected ({summary.unresolvedTaxClassifications.count} lot{summary.unresolvedTaxClassifications.count > 1 ? 's' : ''})</span>
                <Badge variant="amber" size="sm">
                  Classification Required
                </Badge>
              </div>
              <button
                type="button"
                onClick={() => setClassificationFilter('UNRESOLVED')}
                className="text-xs text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-white underline cursor-pointer font-medium"
              >
                View Pending Lots
              </button>
            </div>
            <p className="text-xs text-amber-900 dark:text-amber-200/80 leading-relaxed">
              {summary.unresolvedTaxClassifications.auditNote}
            </p>
          </div>
        </div>
      )}

      {/* 3. Primary KPI Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Net Realized Gain */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">
            <span>Net Realized Gain</span>
            {isGainPositive ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl sm:text-3xl font-bold tracking-tight ${
              isGainPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency(summary?.totalRealizedGain)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>Proceeds: {formatCurrency(summary?.totalProceeds)}</span>
            <span>Cost: {formatCurrency(summary?.totalCostBasis)}</span>
          </div>
        </Card>

        {/* Short-Term Capital Gains (STCG) */}
        <Card variant="default" padding="md" radius="2xl">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">
            <span>Short-Term (STCG)</span>
            <Badge variant="amber" size="sm">
              Sec 111A / Slab
            </Badge>
          </div>
          <div className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {formatCurrency(summary?.stcgGross)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>Equity (Sec 111A): {formatCurrency(summary?.capitalGainsSchedule?.stcgSec111A.gains || summary?.equityStcgGross)}</span>
            <span>Debt/Other: {formatCurrency(summary?.capitalGainsSchedule ? (parseFloat(summary.capitalGainsSchedule.stcgSec50AA.gains) + parseFloat(summary.capitalGainsSchedule.stcgOtherSlab.gains)).toFixed(2) : summary?.otherStcgGross)}</span>
          </div>
        </Card>

        {/* Long-Term Capital Gains (Gross & Exemption) */}
        <Card variant="default" padding="md" radius="2xl">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">
            <span>Equity LTCG Gross</span>
            <Badge variant="violet" size="sm">
              Sec 112A
            </Badge>
          </div>
          <div className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {formatCurrency(summary?.equityLtcgGross)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>Exemption Used: {formatCurrency(summary?.equityLtcgExemptionApplied)}</span>
            <span className="text-violet-600 dark:text-violet-400" title="Section 112A annual exemption limit">
              Cap: {formatCurrency(summary?.equityLtcgExemptionLimit)}
            </span>
          </div>
        </Card>

        {/* Total Taxable LTCG */}
        <Card variant="default" padding="md" radius="2xl">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium uppercase tracking-wider mb-2">
            <span>Taxable LTCG (Net)</span>
            <Badge variant="emerald" size="sm">
              12.5% Rate
            </Badge>
          </div>
          <div className="text-2xl sm:text-3xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
            {formatCurrency(summary?.totalTaxableLtcg)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>Equity Taxable: {formatCurrency(summary?.equityLtcgTaxable)}</span>
            <span>Other LTCG: {formatCurrency(summary?.otherLtcgGross)}</span>
          </div>
        </Card>
      </div>

      {/* 3b. Statutory Capital Gains Schedule & Expense Audit (Income Tax Act, 1961) */}
      <Card variant="default" padding="md" radius="2xl" className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <span>Statutory Capital Gains Schedule</span>
            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
              (Income Tax Act, 1961 • Post-July 23, 2024 Regime)
            </span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Categorization by statutory sections determining applicable tax rates and exemptions.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Section 111A */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Section 111A</span>
                <Badge variant="amber" size="sm">{summary?.capitalGainsSchedule?.stcgSec111A.applicableRate || '20%'}</Badge>
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">Listed Equity STCG</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {summary?.capitalGainsSchedule?.stcgSec111A.description || 'Listed shares & equity MFs held ≤ 12 months'}
              </p>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-3 font-mono">
              {formatCurrency(summary?.capitalGainsSchedule?.stcgSec111A.gains || summary?.equityStcgGross)}
            </div>
          </Card>

          {/* Section 50AA */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Section 50AA</span>
                <Badge variant="slate" size="sm">{summary?.capitalGainsSchedule?.stcgSec50AA.applicableRate || 'Slab Rate'}</Badge>
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">Specified Debt Funds</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {summary?.capitalGainsSchedule?.stcgSec50AA.description || 'Debt funds (≤35% equity) acquired on/after Apr 1, 2023 deemed STCG'}
              </p>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-3 font-mono">
              {formatCurrency(summary?.capitalGainsSchedule?.stcgSec50AA.gains || '0')}
            </div>
          </Card>

          {/* Section 112A */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Section 112A</span>
                <Badge variant="violet" size="sm">{summary?.capitalGainsSchedule?.ltcgSec112A.applicableRate || '12.5%'}</Badge>
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">Equity LTCG (Net)</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Gross: {formatCurrency(summary?.capitalGainsSchedule?.ltcgSec112A.grossGains || summary?.equityLtcgGross)} • Exempt: {formatCurrency(summary?.capitalGainsSchedule?.ltcgSec112A.exemptionApplied || summary?.equityLtcgExemptionApplied)}
              </p>
            </div>
            <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 mt-3 font-mono">
              {formatCurrency(summary?.capitalGainsSchedule?.ltcgSec112A.taxableGains || summary?.equityLtcgTaxable)}
            </div>
          </Card>

          {/* Section 112 */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Section 112</span>
                <Badge variant="emerald" size="sm">{summary?.capitalGainsSchedule?.ltcgSec112.applicableRate || '12.5%'}</Badge>
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white">Other LTCG (Unlisted/Bonds)</div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {summary?.capitalGainsSchedule?.ltcgSec112.description || 'Taxable at 12.5% without indexation (Finance Act 2024)'}
              </p>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mt-3 font-mono">
              {formatCurrency(summary?.capitalGainsSchedule?.ltcgSec112.taxableGains || summary?.otherLtcgGross)}
            </div>
          </Card>
        </div>

        {/* Section 48 Expense Treatment Audit & Dividend Income */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
          {/* Section 48 Allowable Expenses Audit */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-200">Section 48 Allowable Expenses Audit</span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono font-medium">Proviso Compliant</span>
            </div>
            <div className="flex justify-between items-center text-slate-600 dark:text-slate-300">
              <span>Acquisition Expenses (Added to Cost Basis):</span>
              <span className="font-mono text-emerald-600 dark:text-emerald-300 font-semibold">
                {formatCurrency(summary?.totalAcquisitionExpenses || '0')}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-600 dark:text-slate-300">
              <span>Allowable Transfer Expenses (Sec 48(i)):</span>
              <span className="font-mono text-emerald-600 dark:text-emerald-300 font-semibold">
                {formatCurrency(summary?.totalTransferExpenses || summary?.capitalGainsSchedule?.expenseSummary.allowableDeductionsSec48 || summary?.totalDeductibleExpenses || summary?.totalFees)}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-500 dark:text-slate-400">
              <span title="Securities Transaction Tax cannot be deducted under Section 48">
                Non-Deductible STT (Sec 48 Proviso / Chapter VII):
              </span>
              <span className="font-mono text-amber-600 dark:text-amber-300 font-medium">
                {formatCurrency(summary?.totalNonDeductibleStt || summary?.capitalGainsSchedule?.expenseSummary.nonDeductibleSttChapterVII || '0')}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200 dark:border-white/[0.04]">
              {summary?.capitalGainsSchedule?.expenseSummary.notes ||
                'STT is excluded from cost of acquisition and transfer expenses per Section 48 proviso.'}
            </p>
          </Card>

          {/* Dividend Income (Section 56(2)(i)) */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-200">Dividend Income (Section 56(2)(i))</span>
              <Badge variant="slate" size="sm">Other Sources</Badge>
            </div>
            <div className="flex justify-between items-center text-slate-600 dark:text-slate-300">
              <span>Total Dividends Recorded ({summary?.dividendIncome?.count || 0} payout{(summary?.dividendIncome?.count || 0) === 1 ? '' : 's'}):</span>
              <span className="font-mono text-violet-600 dark:text-violet-300 font-bold text-sm">
                {formatCurrency(summary?.dividendIncome?.totalDividends || '0')}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200 dark:border-white/[0.04]">
              {summary?.dividendIncome?.taxTreatment ||
                'Dividends are taxable under Income from Other Sources at applicable investor slab rates, distinct from capital gains.'}
            </p>
          </Card>
        </div>

        {/* Schedule Disclaimers */}
        <div className="text-[11px] text-slate-500 dark:text-slate-400 italic pt-1">
          {summary?.taxRelevantGainsSummary?.inclusionsExclusionsNote ||
            'Summary presents taxable capital gain bases. Final tax payable will depend on applicable surcharges, 4% Health and Education Cess, Chapter VI-A deductions, and individual taxable income slab.'}
        </div>
      </Card>

      {/* 3c. Capital Gains Summary & Tax-Relevant Gains */}
      <Card variant="default" padding="md" radius="2xl" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Capital Gains Summary</span>
              <Badge variant="blue" size="sm">Tax-Relevant Gains</Badge>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Statutory capital gain bases for tax computation under Income Tax Act, 1961 provisions.
            </p>
          </div>
          <div className="text-right">
            <span className="text-xs text-slate-500 dark:text-slate-400 block">Total Tax-Relevant Gains</span>
            <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400 font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.totalTaxRelevantGains || summary?.taxRelevantGainsSummary?.totalTaxRelevantGains || '0')}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Section 111A (Equity STCG)</div>
              <div className="text-xs text-amber-600 dark:text-amber-400 font-mono">20% Statutory Rate</div>
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.section111AGains || '0')}
            </div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Section 112A (Net Equity LTCG)</div>
              <div className="text-xs text-violet-600 dark:text-violet-400 font-mono">12.5% over ₹1.25L</div>
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.section112AGains || '0')}
            </div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Section 112 (Other LTCG)</div>
              <div className="text-xs text-emerald-600 dark:text-emerald-400 font-mono">12.5% Rate</div>
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.section112Gains || '0')}
            </div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Section 50AA (Debt MF Deemed STCG)</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">Investor Slab Rates</div>
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.section50AAGains || '0')}
            </div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Other STCG</div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">Investor Slab Rates</div>
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.otherSTCG || '0')}
            </div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3 flex justify-between items-center">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Realized Capital Losses</div>
              <div className="text-xs text-rose-600 dark:text-rose-400 font-mono">Eligible for Set-off</div>
            </div>
            <div className="text-sm font-bold text-rose-600 dark:text-rose-400 font-mono">
              {formatCurrency(summary?.capitalGainsSummary?.capitalLosses || '0')}
            </div>
          </Card>
        </div>

        {/* Statutory Rate Benchmark */}
        <div className="bg-amber-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-amber-500/10 dark:to-transparent border border-amber-200 dark:border-amber-500/25 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">Statutory Rate Benchmark</span>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30">
                NOT FINAL TAX LIABILITY
              </span>
            </div>
            <div className="text-right">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-2">Indicative Benchmark:</span>
              <span className="text-base font-bold text-amber-700 dark:text-amber-300 font-mono">
                {formatCurrency(summary?.statutoryRateBenchmark?.totalBenchmark || '0')}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex justify-between items-center bg-white dark:bg-[#07080D]/70 p-2 rounded-lg border border-slate-200 dark:border-white/[0.04] shadow-xs">
              <span>STCG Benchmark (20% on Sec 111A):</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                {formatCurrency(summary?.statutoryRateBenchmark?.stcgBenchmark || '0')}
              </span>
            </div>
            <div className="flex justify-between items-center bg-white dark:bg-[#07080D]/70 p-2 rounded-lg border border-slate-200 dark:border-white/[0.04] shadow-xs">
              <span>LTCG Benchmark (12.5% on Taxable LTCG):</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                {formatCurrency(summary?.statutoryRateBenchmark?.ltcgBenchmark || '0')}
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 italic leading-relaxed">
            {summary?.statutoryRateBenchmark?.disclaimer ||
              'NOT FINAL TAX LIABILITY — Indicative statutory rate benchmark only. Does not compute individual slab taxes, surcharges, 4% Health & Education cess, Section 87A rebate, Chapter VI-A deductions, or loss carry-forward.'}
          </p>
        </div>
      </Card>

      {/* 4. Advance Tax Quarterly Schedule (Crucial for Indian Tax Compliance) */}
      <Card variant="default" padding="md" radius="2xl">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Advance Tax Installment Breakdown</span>
              <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                (Section 208 / 211, Income Tax Act)
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Capital gains realized across the financial year categorized by advance tax payment quarters.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Q1 */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Q1: Apr 1 – Jun 15</span>
              <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-medium">15% Due</span>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mb-1">
              {formatCurrency(summary?.quarterlyBreakdown.q1_apr_jun.total)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex justify-between">
              <span>STCG: {formatCurrency(summary?.quarterlyBreakdown.q1_apr_jun.stcg)}</span>
              <span>LTCG: {formatCurrency(summary?.quarterlyBreakdown.q1_apr_jun.ltcg)}</span>
            </div>
          </Card>

          {/* Q2 */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Q2: Jun 16 – Sep 15</span>
              <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-medium">45% Due</span>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mb-1">
              {formatCurrency(summary?.quarterlyBreakdown.q2_jul_sep.total)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex justify-between">
              <span>STCG: {formatCurrency(summary?.quarterlyBreakdown.q2_jul_sep.stcg)}</span>
              <span>LTCG: {formatCurrency(summary?.quarterlyBreakdown.q2_jul_sep.ltcg)}</span>
            </div>
          </Card>

          {/* Q3 */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Q3: Sep 16 – Dec 15</span>
              <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-medium">75% Due</span>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mb-1">
              {formatCurrency(summary?.quarterlyBreakdown.q3_oct_dec.total)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex justify-between">
              <span>STCG: {formatCurrency(summary?.quarterlyBreakdown.q3_oct_dec.stcg)}</span>
              <span>LTCG: {formatCurrency(summary?.quarterlyBreakdown.q3_oct_dec.ltcg)}</span>
            </div>
          </Card>

          {/* Q4 */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200">Q4: Dec 16 – Mar 31</span>
              <span className="text-[10px] text-violet-600 dark:text-violet-400 font-mono font-medium">100% Due</span>
            </div>
            <div className="text-lg font-bold text-slate-900 dark:text-white mb-1">
              {formatCurrency(summary?.quarterlyBreakdown.q4_jan_mar.total)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex justify-between">
              <span>STCG: {formatCurrency(summary?.quarterlyBreakdown.q4_jan_mar.stcg)}</span>
              <span>LTCG: {formatCurrency(summary?.quarterlyBreakdown.q4_jan_mar.ltcg)}</span>
            </div>
          </Card>
        </div>
      </Card>

      {/* 5. Detailed Matched Realization Lots Table */}
      <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
        {/* Table Filter Bar */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-white/[0.08] flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <span>Matched Realization Lots (FIFO)</span>
              <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                ({filteredLots.length} {filteredLots.length === 1 ? 'lot' : 'lots'})
              </span>
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Search */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Search symbol or name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="bg-slate-50 dark:bg-[#0F1118] border border-slate-200 dark:border-white/10 text-slate-900 dark:text-white placeholder-slate-400 text-xs rounded-xl pl-8 pr-3 py-1.5 focus:outline-none focus:ring-1 focus:ring-violet-500/40 w-44 sm:w-56"
              />
            </div>

            {/* Classification Filters */}
            <div className="flex items-center bg-slate-100 dark:bg-[#0F1118] rounded-xl p-1 border border-slate-200 dark:border-white/10 text-xs">
              <button
                type="button"
                onClick={() => setClassificationFilter('ALL')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all ${
                  classificationFilter === 'ALL'
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                All ({lots.length})
              </button>
              <button
                type="button"
                onClick={() => setClassificationFilter('SHORT_TERM')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all ${
                  classificationFilter === 'SHORT_TERM'
                    ? 'bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                STCG ({lots.filter((l) => l.classification === 'SHORT_TERM' && l.resolutionStatus !== 'UNRESOLVED_ACQUISITION' && l.resolutionStatus !== 'UNRESOLVED_TAX_CLASSIFICATION').length})
              </button>
              <button
                type="button"
                onClick={() => setClassificationFilter('LONG_TERM')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all ${
                  classificationFilter === 'LONG_TERM'
                    ? 'bg-violet-100 text-violet-800 border border-violet-300 dark:bg-violet-500/20 dark:text-violet-300 dark:border-violet-500/30 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                LTCG ({lots.filter((l) => l.classification === 'LONG_TERM' && l.resolutionStatus !== 'UNRESOLVED_ACQUISITION' && l.resolutionStatus !== 'UNRESOLVED_TAX_CLASSIFICATION').length})
              </button>
              {lots.some((l) => l.resolutionStatus === 'UNRESOLVED_ACQUISITION' || l.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION') && (
                <button
                  type="button"
                  onClick={() => setClassificationFilter('UNRESOLVED')}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-all ${
                    classificationFilter === 'UNRESOLVED'
                      ? 'bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-500/30 font-semibold'
                      : 'text-rose-600/80 dark:text-rose-400/80 hover:text-rose-700 dark:hover:text-rose-300'
                  }`}
                >
                  Unresolved ({lots.filter((l) => l.resolutionStatus === 'UNRESOLVED_ACQUISITION' || l.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION').length})
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Lots Content */}
        {isLoading ? (
          <div className="py-16 text-center text-slate-500 dark:text-slate-400 text-sm">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-violet-600 dark:text-violet-400" />
            <span>Calculating deterministic FIFO tax lots...</span>
          </div>
        ) : filteredLots.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<Receipt className="w-10 h-10 text-slate-400 dark:text-slate-500" />}
              title="No Realized Capital Gains"
              description={`There are no investment sale transactions recorded in ${selectedYear}. Sell transactions are matched against purchase lots using FIFO cost basis to calculate realized gains.`}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
              <thead className="bg-slate-50 dark:bg-[#141724]/80 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200/90 dark:border-white/[0.08]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Instrument</th>
                  <th className="px-4 py-3 font-semibold">Classification</th>
                  <th className="px-4 py-3 font-semibold text-right">Matched Qty</th>
                  <th className="px-4 py-3 font-semibold">Acquisition</th>
                  <th className="px-4 py-3 font-semibold">Disposal</th>
                  <th className="px-4 py-3 font-semibold">Holding Period</th>
                  <th className="px-4 py-3 font-semibold text-right">Cost Basis</th>
                  <th className="px-4 py-3 font-semibold text-right">Proceeds</th>
                  <th className="px-4 py-3 font-semibold text-right">Deductible Fees</th>
                  <th className="px-4 py-3 font-semibold text-right">Realized Gain</th>
                  <th className="px-4 py-3 font-semibold">Applicable Rule / Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.04]">
                {filteredLots.map((lot) => {
                  const isUnresolvedAcq = lot.resolutionStatus === 'UNRESOLVED_ACQUISITION';
                  const isUnresolvedClass = lot.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION';
                  const isUnresolved = isUnresolvedAcq || isUnresolvedClass;
                  const gainNum = parseFloat(lot.realizedGain || '0');
                  const isGain = gainNum >= 0;
                  return (
                    <tr
                      key={lot.id}
                      className={`hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors ${
                        isUnresolvedAcq ? 'bg-rose-500/[0.04]' : isUnresolvedClass ? 'bg-amber-500/[0.04]' : ''
                      }`}
                    >
                      {/* Instrument */}
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">
                        <div className="font-semibold text-slate-900 dark:text-white">{lot.symbol || lot.instrumentSymbol}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[140px]" title={lot.instrumentName}>
                          {lot.instrumentName}
                        </div>
                      </td>

                      {/* Classification Badge */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        {isUnresolved ? (
                          <Badge variant="rose" size="sm" title={lot.unresolvedReason || 'Missing acquisition lot'}>
                            UNRESOLVED
                          </Badge>
                        ) : (
                          <Badge
                            variant={lot.classification === 'LONG_TERM' ? 'violet' : 'amber'}
                            size="sm"
                          >
                            {lot.classification === 'LONG_TERM' ? 'LTCG' : 'STCG'}
                          </Badge>
                        )}
                      </td>

                      {/* Matched Qty */}
                      <td className="px-4 py-3 text-right font-mono text-slate-800 dark:text-slate-200">
                        {parseFloat(lot.matchedQuantity).toLocaleString('en-IN', {
                          maximumFractionDigits: 4,
                        })}
                      </td>

                      {/* Dates */}
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                        {lot.acquisitionDate ? (
                          formatDate(lot.acquisitionDate)
                        ) : (
                          <span className="text-rose-600 dark:text-rose-400 italic">Missing</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                        {formatDate(lot.disposalDate)}
                      </td>

                      {/* Holding Period */}
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300 font-mono">
                        {lot.holdingPeriodDays !== null && lot.holdingPeriodDays !== undefined ? (
                          <>
                            <span>{lot.holdingPeriodDays} days</span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 ml-1">
                              (~{Math.round((lot.holdingPeriodDays / 30) * 10) / 10}m)
                            </span>
                          </>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>

                      {/* Cost & Proceeds */}
                      <td className="px-4 py-3 text-right font-mono text-slate-700 dark:text-slate-300">
                        {isUnresolvedAcq ? (
                          <span className="text-rose-600 dark:text-rose-400 italic" title="Cost unknown; excluded from taxable gain">
                            Pending Acquisition
                          </span>
                        ) : (
                          formatCurrency(lot.costBasis)
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700 dark:text-slate-300">
                        {formatCurrency(lot.saleProceeds)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500 dark:text-slate-400">
                        <div>{formatCurrency(lot.deductibleExpenses || lot.applicableFees)}</div>
                        {lot.nonDeductibleStt && parseFloat(lot.nonDeductibleStt) > 0 && (
                          <div className="text-[10px] text-slate-500" title="STT non-deductible under Sec 48 proviso">
                            STT: {formatCurrency(lot.nonDeductibleStt)}
                          </div>
                        )}
                      </td>

                      {/* Realized Gain */}
                      <td className="px-4 py-3 text-right font-mono font-bold whitespace-nowrap">
                        {isUnresolved ? (
                          <span className={isUnresolvedAcq ? "text-rose-600 dark:text-rose-400" : "text-amber-600 dark:text-amber-400"} title={lot.unresolvedReason || 'In suspense'}>
                            {isUnresolvedAcq ? 'Unresolved' : 'Suspense'}
                          </span>
                        ) : (
                          <span className={isGain ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                            {formatCurrency(lot.realizedGain)}
                          </span>
                        )}
                      </td>

                      {/* Applicable Rule / Status */}
                      <td className="px-4 py-3 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {isUnresolved ? (
                          <>
                            <div className={`font-medium truncate max-w-[160px] ${isUnresolvedAcq ? "text-rose-600 dark:text-rose-300" : "text-amber-600 dark:text-amber-300"}`} title={lot.unresolvedReason || ''}>
                              {lot.unresolvedReason || (isUnresolvedAcq ? 'Acquisition lot missing' : 'Tax classification pending')}
                            </div>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500">Excluded from tax schedule</div>
                          </>
                        ) : (
                          <>
                            <div className="font-medium text-slate-700 dark:text-slate-300">
                              {lot.applicableTaxRate || lot.rateDescription}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              {lot.taxRuleVersion === 'IN_TAX_POST_JULY_2024'
                                ? 'Post July 23, 2024'
                                : 'Pre July 23, 2024'}
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
};
export default TaxReportView;
