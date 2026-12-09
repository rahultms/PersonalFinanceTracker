import React, { useState, useEffect, useMemo } from 'react';
import { Liability, LiabilityType } from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { LiabilityModal } from '../components/LiabilityModal.tsx';
import {
  FileSpreadsheet,
  Home,
  Car,
  GraduationCap,
  CreditCard,
  Plus,
  Edit2,
  Archive,
  RotateCcw,
  Percent,
} from 'lucide-react';

export const LiabilitiesView: React.FC = () => {
  const { user } = useAuth();
  const { success, error: toastError } = useToast();

  const [liabilities, setLiabilities] = useState<Liability[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingLiability, setEditingLiability] = useState<Liability | null>(null);
  const [selectedFilter, setSelectedFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [selectedType, setSelectedType] = useState<string>('ALL');

  // Archive Confirmation State
  const [liabilityToArchive, setLiabilityToArchive] = useState<Liability | null>(null);
  const [isArchiving, setIsArchiving] = useState(false);

  const currency = user?.currency || 'INR';

  const loadLiabilities = async () => {
    setIsLoading(true);
    try {
      const data = await api.liabilities.getAll(true);
      setLiabilities(data);
    } catch (err: any) {
      toastError(err.message || 'Failed to load liabilities');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadLiabilities();
  }, []);

  const handleAddNew = () => {
    setEditingLiability(null);
    setIsModalOpen(true);
  };

  const handleEdit = (item: Liability) => {
    setEditingLiability(item);
    setIsModalOpen(true);
  };

  const handleReactivate = async (liability: Liability) => {
    try {
      await api.liabilities.update(liability.id, { isActive: true });
      success('Liability reactivated successfully.');
      loadLiabilities();
    } catch (err: any) {
      toastError(err.message || 'Failed to reactivate liability');
    }
  };

  const handleConfirmArchive = async () => {
    if (!liabilityToArchive || isArchiving) return;
    setIsArchiving(true);
    try {
      await api.liabilities.delete(liabilityToArchive.id);
      success('Liability archived successfully.');
      setLiabilityToArchive(null);
      loadLiabilities();
    } catch (err: any) {
      toastError(err.message || 'Failed to archive liability');
    } finally {
      setIsArchiving(false);
    }
  };

  const getLoanIcon = (type: LiabilityType | string) => {
    switch (type) {
      case 'HOME_LOAN':
        return <Home className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />;
      case 'CAR_LOAN':
        return <Car className="w-5 h-5 text-sky-600 dark:text-sky-400" />;
      case 'PERSONAL_LOAN':
        return <GraduationCap className="w-5 h-5 text-amber-600 dark:text-amber-400" />;
      case 'CREDIT_CARD':
        return <CreditCard className="w-5 h-5 text-rose-600 dark:text-rose-400" />;
      default:
        return <FileSpreadsheet className="w-5 h-5 text-rose-600 dark:text-rose-400" />;
    }
  };

  const getLoanTypeName = (type: LiabilityType | string) => {
    switch (type) {
      case 'HOME_LOAN':
        return 'Home Mortgage';
      case 'CAR_LOAN':
        return 'Auto / Vehicle Loan';
      case 'PERSONAL_LOAN':
        return 'Personal Loan';
      case 'CREDIT_CARD':
        return 'Credit Card (Legacy Record)';
      default:
        return 'Debt Obligation';
    }
  };

  // Active calculations: exclude CREDIT_CARD because credit-card debt is authoritative in Accounts
  const activeLiabilities = useMemo(() => liabilities.filter((l) => l.isActive && l.type !== 'CREDIT_CARD'), [liabilities]);

  const totalOutstanding = useMemo(
    () => activeLiabilities.reduce((sum, l) => sum + parseFloat(l.outstandingAmount || '0'), 0),
    [activeLiabilities]
  );

  const totalMonthlyEmi = useMemo(
    () => activeLiabilities.reduce((sum, l) => sum + (l.emiAmount ? parseFloat(l.emiAmount) : 0), 0),
    [activeLiabilities]
  );

  const filteredLiabilities = useMemo(() => {
    return liabilities.filter((l) => {
      if (selectedFilter === 'ACTIVE' && !l.isActive) return false;
      if (selectedFilter === 'INACTIVE' && l.isActive) return false;
      if (selectedType !== 'ALL' && l.type !== selectedType) return false;
      return true;
    });
  }, [liabilities, selectedFilter, selectedType]);

  return (
    <div className="space-y-6 text-left pb-12">
      {/* Banner */}
      <Card variant="default" padding="none" radius="3xl" className="flex flex-col md:flex-row md:items-center justify-between gap-6 p-6 sm:p-8 relative overflow-hidden">
        <div className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">
            Total Outstanding Liabilities & Debt
          </span>
          <div className="flex items-baseline gap-3">
            <h2 className="text-3xl sm:text-4xl font-bold text-rose-600 dark:text-rose-400 font-mono mt-1">
              {formatCurrency(totalOutstanding.toFixed(2), currency)}
            </h2>
            {totalMonthlyEmi > 0 && (
              <span className="text-xs text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#151824] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-white/[0.08]">
                Monthly EMI Outflow: <strong className="text-slate-900 dark:text-white font-mono">{formatCurrency(totalMonthlyEmi.toFixed(2), currency)}</strong>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {activeLiabilities.length} active loan accounts deducting from dynamic Net Worth
          </p>
        </div>

        <Button onClick={handleAddNew} leftIcon={<Plus className="w-4 h-4" />}>
          Add Liability
        </Button>
      </Card>

      {/* Filter and Tab Controls */}
      <Card variant="default" padding="none" radius="2xl" className="flex flex-wrap items-center justify-between gap-3 p-3">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setSelectedFilter('ACTIVE')}
            className={`px-3 py-1.5 text-xs font-medium rounded-xl transition-all cursor-pointer ${
              selectedFilter === 'ACTIVE'
                ? 'bg-violet-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            Active Loans ({activeLiabilities.length})
          </button>
          <button
            onClick={() => setSelectedFilter('ALL')}
            className={`px-3 py-1.5 text-xs font-medium rounded-xl transition-all cursor-pointer ${
              selectedFilter === 'ALL'
                ? 'bg-violet-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            All ({liabilities.length})
          </button>
          <button
            onClick={() => setSelectedFilter('INACTIVE')}
            className={`px-3 py-1.5 text-xs font-medium rounded-xl transition-all cursor-pointer ${
              selectedFilter === 'INACTIVE'
                ? 'bg-violet-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            Archived ({liabilities.filter((l) => !l.isActive).length})
          </button>
        </div>

        {/* Loan Type Filter */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400 hidden sm:inline">Type:</span>
          <select
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value)}
            className="bg-slate-50 dark:bg-[#07080D] text-slate-800 dark:text-slate-200 text-xs px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/[0.08] focus:outline-none focus:border-violet-500 cursor-pointer"
          >
            <option value="ALL">All Types</option>
            <option value="HOME_LOAN">Home Loans</option>
            <option value="CAR_LOAN">Auto Loans</option>
            <option value="PERSONAL_LOAN">Personal Loans</option>
            <option value="OTHER">Other Debt</option>
          </select>
        </div>
      </Card>

      {/* Liabilities Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Card key={i} variant="skeleton" padding="none" radius="2xl" className="h-48" />
          ))}
        </div>
      ) : filteredLiabilities.length === 0 ? (
        <EmptyState
          icon={<FileSpreadsheet className="w-6 h-6 text-rose-600 dark:text-rose-400" />}
          title="No Liabilities in this View"
          description={
            selectedFilter === 'INACTIVE'
              ? 'No archived liabilities recorded.'
              : 'Debt-free? If you have home loans, car loans, or other obligations, record them to monitor your net equity.'
          }
          actionLabel={selectedFilter !== 'INACTIVE' ? 'Record Loan' : undefined}
          onAction={selectedFilter !== 'INACTIVE' ? handleAddNew : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredLiabilities.map((loan) => {
            const principal = loan.principalAmount ? parseFloat(loan.principalAmount) : null;
            const outstanding = parseFloat(loan.outstandingAmount);
            let paidPercentage = 0;
            if (principal && principal > 0) {
              const paid = principal - outstanding;
              paidPercentage = Math.max(0, Math.min(100, Math.round((paid / principal) * 100)));
            }

            return (
              <Card
                key={loan.id}
                variant={loan.isActive ? 'interactive' : 'default'}
                disabled={!loan.isActive}
                padding="md"
                radius="2xl"
                className="flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] flex items-center justify-center shrink-0">
                        {getLoanIcon(loan.type)}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">{loan.name}</h4>
                          {!loan.isActive && (
                            <span className="text-[10px] bg-slate-200 dark:bg-white/[0.08] text-slate-700 dark:text-slate-300 px-1.5 py-0.5 rounded">
                              Archived
                            </span>
                          )}
                          {loan.type === 'CREDIT_CARD' && (
                            <span className="text-[10px] bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/40 px-1.5 py-0.5 rounded">
                              Legacy Record
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{getLoanTypeName(loan.type)}</p>
                      </div>
                    </div>

                    {loan.interestRate && Number(loan.interestRate) > 0 && (
                      <Badge variant="amber" size="sm">
                        <Percent className="w-3 h-3" />
                        <span>{loan.interestRate}%</span>
                      </Badge>
                    )}
                  </div>

                  {/* Outstanding Display */}
                  <Card variant="subtle" padding="none" radius="xl" className="my-3 p-3.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-0.5">
                      Outstanding Balance
                    </span>
                    <p className="text-xl font-bold font-mono text-rose-600 dark:text-rose-400">
                      {formatCurrency(loan.outstandingAmount, currency)}
                    </p>
                    {principal !== null && (
                      <div className="mt-2 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span>Principal: {formatCurrency(loan.principalAmount || '0', currency)}</span>
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">{paidPercentage}% Repaid</span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 rounded-full transition-all"
                            style={{ width: `${paidPercentage}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </Card>

                  {/* EMI & Dates */}
                  <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400 mb-2">
                    {loan.emiAmount && (
                      <div className="flex items-center justify-between">
                        <span>Monthly EMI:</span>
                        <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                          {formatCurrency(loan.emiAmount, currency)}
                        </span>
                      </div>
                    )}
                    {loan.endDate && (
                      <div className="flex items-center justify-between text-[11px]">
                        <span>Payoff Target:</span>
                        <span className="text-slate-700 dark:text-slate-300">{formatDate(loan.endDate)}</span>
                      </div>
                    )}
                    {loan.notes && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 truncate">{loan.notes}</p>
                    )}
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.06] flex items-center justify-between text-xs">
                  {loan.isActive ? (
                    <button
                      type="button"
                      onClick={() => setLiabilityToArchive(loan)}
                      className="text-[11px] font-medium text-slate-500 hover:text-amber-600 dark:text-slate-400 dark:hover:text-amber-400 transition-colors inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Archive className="w-3 h-3" />
                      <span>Archive</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleReactivate(loan)}
                      className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reactivate</span>
                    </button>
                  )}

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleEdit(loan)}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                      title="Edit Liability"
                      aria-label={`Edit liability ${loan.name}`}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    {loan.isActive && (
                      <button
                        type="button"
                        onClick={() => setLiabilityToArchive(loan)}
                        className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-amber-500/80 hover:text-amber-600 hover:bg-amber-500/10 dark:text-amber-400/80 dark:hover:text-amber-400 transition-colors cursor-pointer"
                        title="Archive Liability"
                        aria-label={`Archive liability ${loan.name}`}
                      >
                        <Archive className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Liability Modal */}
      <LiabilityModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadLiabilities}
        liabilityToEdit={editingLiability}
      />

      {/* Archive Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(liabilityToArchive)}
        onClose={() => !isArchiving && setLiabilityToArchive(null)}
        onConfirm={handleConfirmArchive}
        title="Archive Liability?"
        message="This liability will be removed from active records. Historical information will be preserved."
        actionType="ARCHIVE"
        confirmLabel="Archive Liability"
        cancelLabel="Cancel"
        isLoading={isArchiving}
      />
    </div>
  );
};
