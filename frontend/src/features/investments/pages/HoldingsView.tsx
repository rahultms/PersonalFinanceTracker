import React, { useState, useEffect, useMemo } from 'react';
import { InvestmentHolding, InvestmentAccount } from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatUnitPrice } from '../../../utils/formatters.ts';
import { HoldingDetailsModal } from '../components/HoldingDetailsModal.tsx';
import {
  Layers,
  Search,
  Plus,
  TrendingUp,
  TrendingDown,
  Filter,
  Loader2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';

interface HoldingsViewProps {
  onOpenTradeModal: () => void;
}

export const HoldingsView: React.FC<HoldingsViewProps> = ({ onOpenTradeModal }) => {
  const [holdings, setHoldings] = useState<InvestmentHolding[]>([]);
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<string>('ALL');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'value' | 'pnl' | 'name' | 'return'>('value');

  // Selected Holding for Details Modal
  const [selectedHolding, setSelectedHolding] = useState<InvestmentHolding | null>(null);
  const [isDetailsModalOpen, setIsDetailsModalOpen] = useState(false);
  const [isRefreshingPrices, setIsRefreshingPrices] = useState(false);

  const { success, error, info } = useToast();

  const loadData = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [holds, accs] = await Promise.all([
        api.investments.getHoldings({ includeInactive: false }),
        api.investments.getAccounts(false),
      ]);
      const refreshedHoldings = holds || [];
      setHoldings(refreshedHoldings);
      setAccounts(accs || []);
      setSelectedHolding((prev) =>
        prev ? refreshedHoldings.find((h) => h.id === prev.id) || prev : null
      );
    } catch (err: any) {
      const msg = err.message || 'Failed to load holdings';
      setErrorMsg(msg);
      error(msg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshPrices = async () => {
    setIsRefreshingPrices(true);
    try {
      const res = await api.investments.refreshHoldingsPrices(
        selectedAccountId !== 'ALL' ? selectedAccountId : undefined
      );
      if (res.updated > 0) {
        success(`Refreshed prices for ${res.updated} instrument${res.updated > 1 ? 's' : ''}`);
      } else if (res.failed > 0) {
        info('Market data temporarily unavailable from external providers. Existing prices retained.');
      } else {
        info('No instruments requiring automated price updates.');
      }
      await loadData();
    } catch (err: any) {
      error(err.message || 'Failed to refresh market prices');
    } finally {
      setIsRefreshingPrices(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Filter and Sort logic
  const filteredAndSortedHoldings = useMemo(() => {
    return holdings
      .filter((h) => {
        // Search filter
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchName = h.instrumentName.toLowerCase().includes(q);
          const matchSymbol = h.symbol ? h.symbol.toLowerCase().includes(q) : false;
          if (!matchName && !matchSymbol) return false;
        }

        // Type filter
        if (selectedType !== 'ALL' && h.instrumentType !== selectedType) {
          return false;
        }

        // Account filter
        if (selectedAccountId !== 'ALL' && h.investmentAccountId !== selectedAccountId) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        const valA = parseFloat(a.currentValue || '0');
        const valB = parseFloat(b.currentValue || '0');
        const invA = parseFloat(a.investedAmount || '0');
        const invB = parseFloat(b.investedAmount || '0');
        const pnlA = valA - invA;
        const pnlB = valB - invB;
        const retA = invA > 0 ? (pnlA / invA) * 100 : 0;
        const retB = invB > 0 ? (pnlB / invB) * 100 : 0;

        if (sortBy === 'value') return valB - valA;
        if (sortBy === 'pnl') return pnlB - pnlA;
        if (sortBy === 'return') return retB - retA;
        if (sortBy === 'name') return a.instrumentName.localeCompare(b.instrumentName);
        return 0;
      });
  }, [holdings, searchQuery, selectedType, selectedAccountId, sortBy]);

  // Unique instrument types present in active holdings
  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    holdings.forEach((h) => {
      if (h.instrumentType) set.add(h.instrumentType);
    });
    return Array.from(set);
  }, [holdings]);

  const handleHoldingClick = (h: InvestmentHolding) => {
    setSelectedHolding(h);
    setIsDetailsModalOpen(true);
  };

  const getInstrumentBadgeVariant = (type: string) => {
    switch (type) {
      case 'STOCK':
        return 'indigo';
      case 'MUTUAL_FUND':
        return 'violet';
      case 'ETF':
        return 'cyan';
      case 'GOLD':
      case 'SGB':
        return 'amber';
      case 'FD':
      case 'RD':
      case 'BOND':
        return 'emerald';
      default:
        return 'slate';
    }
  };

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium">Loading portfolio holdings...</p>
      </div>
    );
  }

  if (errorMsg && holdings.length === 0) {
    return (
      <Card variant="error" padding="lg" radius="2xl" className="p-8 text-center space-y-4 max-w-xl mx-auto my-8">
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">Error loading holdings</h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
        <Button
          onClick={loadData}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Holdings</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Current asset quantities, weighted cost bases, and unrealized returns
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="outline"
            onClick={handleRefreshPrices}
            disabled={isRefreshingPrices || holdings.length === 0}
            leftIcon={
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPrices ? 'animate-spin text-violet-500' : 'text-slate-500 dark:text-slate-300'}`} />
            }
            className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.04]"
          >
            {isRefreshingPrices ? 'Refreshing Daily Prices...' : 'Refresh Daily Prices'}
          </Button>

          <Button
            onClick={onOpenTradeModal}
            leftIcon={<Plus className="w-4 h-4" />}
            className="bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20"
          >
            Add Investment / Buy
          </Button>
        </div>
      </div>

      {holdings.length === 0 ? (
        <EmptyState
          icon={<Layers className="w-7 h-7 text-violet-500 dark:text-violet-400" />}
          title="Your portfolio is empty"
          description="Record your first investment purchase to start tracking holdings, average cost prices, and returns."
          actionLabel="Add Investment"
          onAction={onOpenTradeModal}
        />
      ) : (
        <>
          {/* Filters, Search & Sort Bar */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search by company or ticker symbol..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-violet-500/50"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Asset Type Filter */}
              <select
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-violet-500/50 cursor-pointer"
              >
                <option value="ALL">All Asset Types</option>
                {availableTypes.map((t) => (
                  <option key={t} value={t}>
                    {t.replace('_', ' ')}
                  </option>
                ))}
              </select>

              {/* Account Filter */}
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-violet-500/50 cursor-pointer"
              >
                <option value="ALL">All Accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>

              {/* Sort By Filter */}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="px-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-violet-500/50 cursor-pointer"
              >
                <option value="value">Sort: Value (High to Low)</option>
                <option value="pnl">Sort: Total P&L</option>
                <option value="return">Sort: Return %</option>
                <option value="name">Sort: Name (A-Z)</option>
              </select>
            </div>
          </Card>

          {/* Holdings Table */}
          {filteredAndSortedHoldings.length === 0 ? (
            <Card variant="default" padding="none" radius="2xl" className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No holdings match your search & filter criteria.
            </Card>
          ) : (
            <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/90 dark:border-white/[0.08] bg-slate-50 dark:bg-black/30 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      <th className="py-3 px-4">Instrument</th>
                      <th className="py-3 px-3">Account</th>
                      <th className="py-3 px-3 text-right">Quantity</th>
                      <th className="py-3 px-3 text-right">Avg Cost</th>
                      <th className="py-3 px-3 text-right">Invested</th>
                      <th className="py-3 px-3 text-right">Market Price</th>
                      <th className="py-3 px-3 text-right">Current Value</th>
                      <th className="py-3 px-4 text-right">P&L (% Return)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-white/[0.04] text-xs">
                    {filteredAndSortedHoldings.map((holding) => {
                      const unrealizedPnlVal = parseFloat(holding.unrealizedPnl || holding.unrealizedGainLoss || '0');
                      const rawReturnPct = holding.unrealizedReturnPercentage ?? holding.unrealizedGainLossPercentage ?? 0;
                      const returnPct = typeof rawReturnPct === 'number' ? rawReturnPct : (Number(rawReturnPct) || 0);
                      const isProfit = unrealizedPnlVal >= 0;

                      return (
                        <tr
                          key={holding.id}
                          onClick={() => handleHoldingClick(holding)}
                          className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer group"
                        >
                          {/* Instrument Name, Symbol & Type */}
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2">
                              <div className="font-semibold text-slate-900 dark:text-white group-hover:text-violet-600 dark:group-hover:text-violet-300 transition-colors">
                                {holding.instrumentName}
                              </div>
                              {holding.symbol && (
                                <span className="font-mono text-[10px] text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.04] px-1.5 py-0.5 rounded border border-slate-200/90 dark:border-white/[0.08]">
                                  {holding.symbol}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5">
                              <Badge
                                variant={getInstrumentBadgeVariant(holding.instrumentType) as any}
                                size="sm"
                              >
                                {holding.instrumentType.replace('_', ' ')}
                              </Badge>
                              {holding.realizedPnl && parseFloat(holding.realizedPnl) !== 0 && (
                                <span className="text-[10px] font-mono text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.03] px-1.5 py-0.5 rounded border border-slate-200 dark:border-white/[0.05]">
                                  Realized: {parseFloat(holding.realizedPnl) > 0 ? '+' : ''}{formatCurrency(holding.realizedPnl, holding.currency)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Account */}
                          <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 font-medium whitespace-nowrap">
                            {holding.accountName}
                          </td>

                          {/* Quantity */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-800 dark:text-slate-200 font-medium">
                            {holding.quantity}
                          </td>

                          {/* Average Cost */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                            {formatUnitPrice(holding.averageCost, holding.currency)}
                          </td>

                          {/* Total Invested */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                            {formatCurrency(holding.investedAmount, holding.currency)}
                          </td>

                          {/* Current Market Price */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-800 dark:text-slate-200 font-medium">
                            {parseFloat(holding.currentPrice || '0') > 0 ? (
                              <div className="flex flex-col items-end gap-0.5">
                                <span>{formatUnitPrice(holding.currentPrice, holding.currency)}</span>
                                {holding.priceSource && (
                                  <span className={`text-[9px] px-1 py-0.2 rounded font-sans tracking-wide uppercase ${
                                    holding.priceSource === 'AMFI'
                                      ? 'text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-500/20'
                                      : holding.priceSource === 'FREE_STOCK_PROVIDER'
                                      ? 'text-cyan-600 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-950/40 border border-cyan-200 dark:border-cyan-500/20'
                                      : 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.04] border border-slate-200/90 dark:border-white/[0.08]'
                                  }`}>
                                    {holding.priceSource === 'FREE_STOCK_PROVIDER' ? 'Free Feed' : holding.priceSource}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500 italic text-[11px]">Price unavailable</span>
                            )}
                          </td>

                          {/* Current Value */}
                          <td className="py-3.5 px-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                            {formatCurrency(holding.currentValue, holding.currency)}
                          </td>

                          {/* P&L & Return % */}
                          <td className="py-3.5 px-4 text-right">
                            <div
                              className={`font-mono font-semibold flex items-center justify-end gap-1 ${
                                isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {isProfit ? (
                                <TrendingUp className="w-3.5 h-3.5" />
                              ) : (
                                <TrendingDown className="w-3.5 h-3.5" />
                              )}
                              {isProfit ? '+' : ''}
                              {formatCurrency(unrealizedPnlVal, holding.currency)}
                            </div>
                            <div
                              className={`text-[10px] font-mono font-medium ${
                                isProfit ? 'text-emerald-600/80 dark:text-emerald-400/80' : 'text-rose-600/80 dark:text-rose-400/80'
                              }`}
                            >
                              {isProfit ? '+' : ''}
                              {returnPct.toFixed(2)}%
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* Market Data Provider Notice */}
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 dark:bg-emerald-400 animate-pulse" />
              <span>
                Mutual fund NAVs are refreshed from <strong className="text-slate-900 dark:text-slate-200">AMFI</strong> via ISIN; stock & ETF feeds use public free data providers. Paid/licensed real-time feeds are omitted.
              </span>
            </div>
          </Card>
        </>
      )}

      {/* Holding Details Modal */}
      <HoldingDetailsModal
        isOpen={isDetailsModalOpen}
        onClose={() => setIsDetailsModalOpen(false)}
        holding={selectedHolding}
        onValuationUpdated={() => {
          loadData();
        }}
      />
    </div>
  );
};
