import React, { useState, useEffect, useMemo } from 'react';
import {
  InvestmentGoal,
  InvestmentGoalsSummary,
  InvestmentGoalType,
  InvestmentGoalStatus,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, cn } from '../../../utils/formatters.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { GoalModal } from '../components/GoalModal.tsx';
import { GoalContributeModal } from '../components/GoalContributeModal.tsx';
import {
  Target,
  Plus,
  GraduationCap,
  Home,
  Sunrise,
  Car,
  ShieldCheck,
  Plane,
  Sparkles,
  TrendingUp,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  MoreVertical,
  Edit2,
  Trash2,
  Landmark,
  Search,
  Filter,
  RefreshCw,
} from 'lucide-react';

interface InvestmentGoalsViewProps {
  onNavigate?: (view: string) => void;
}

export const InvestmentGoalsView: React.FC<InvestmentGoalsViewProps> = ({ onNavigate }) => {
  const [goals, setGoals] = useState<InvestmentGoal[]>([]);
  const [summary, setSummary] = useState<InvestmentGoalsSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');

  // Modals state
  const [isGoalModalOpen, setIsGoalModalOpen] = useState(false);
  const [goalToEdit, setGoalToEdit] = useState<InvestmentGoal | null>(null);

  const [isContributeModalOpen, setIsContributeModalOpen] = useState(false);
  const [goalToContribute, setGoalToContribute] = useState<InvestmentGoal | null>(null);

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [goalToDelete, setGoalToDelete] = useState<InvestmentGoal | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [goalsRes, summaryRes] = await Promise.all([
        api.goals.list(),
        api.goals.getSummary(),
      ]);
      setGoals(goalsRes || []);
      setSummary(summaryRes || null);
    } catch (err: unknown) {
      error(err instanceof Error ? err.message : 'Failed to load investment goals');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!goalToDelete) return;
    setIsDeleting(true);
    try {
      await api.goals.delete(goalToDelete.id);
      success(`Goal "${goalToDelete.name}" deleted successfully`);
      setIsDeleteModalOpen(false);
      setGoalToDelete(null);
      loadData();
    } catch (err: unknown) {
      error(err instanceof Error ? err.message : 'Failed to delete investment goal');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCreateNew = () => {
    setGoalToEdit(null);
    setIsGoalModalOpen(true);
  };

  const handleEdit = (goal: InvestmentGoal) => {
    setGoalToEdit(goal);
    setIsGoalModalOpen(true);
  };

  const handleContribute = (goal: InvestmentGoal) => {
    setGoalToContribute(goal);
    setIsContributeModalOpen(true);
  };

  const openDeleteConfirmation = (goal: InvestmentGoal) => {
    setGoalToDelete(goal);
    setIsDeleteModalOpen(true);
  };

  // Helper for Goal Type Icon
  const getGoalTypeIcon = (type: InvestmentGoalType) => {
    switch (type) {
      case 'EDUCATION':
        return <GraduationCap className="w-5 h-5 text-blue-600 dark:text-blue-400" />;
      case 'HOME':
        return <Home className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />;
      case 'RETIREMENT':
        return <Sunrise className="w-5 h-5 text-amber-600 dark:text-amber-400" />;
      case 'VEHICLE':
        return <Car className="w-5 h-5 text-violet-600 dark:text-violet-400" />;
      case 'EMERGENCY_FUND':
        return <ShieldCheck className="w-5 h-5 text-teal-600 dark:text-teal-400" />;
      case 'TRAVEL':
        return <Plane className="w-5 h-5 text-sky-600 dark:text-sky-400" />;
      default:
        return <Target className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />;
    }
  };

  const getGoalTypeLabel = (type: InvestmentGoalType) => {
    switch (type) {
      case 'EDUCATION':
        return 'Education';
      case 'HOME':
        return 'Home';
      case 'RETIREMENT':
        return 'Retirement';
      case 'VEHICLE':
        return 'Vehicle';
      case 'EMERGENCY_FUND':
        return 'Emergency Fund';
      case 'TRAVEL':
        return 'Travel';
      default:
        return 'Custom';
    }
  };

  // Filtered Goals
  const filteredGoals = useMemo(() => {
    return goals.filter((g) => {
      if (statusFilter !== 'ALL' && g.status !== statusFilter) return false;
      if (typeFilter !== 'ALL' && g.goalType !== typeFilter) return false;
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesName = g.name.toLowerCase().includes(query);
        const matchesDesc = g.description?.toLowerCase().includes(query) ?? false;
        const matchesType = g.goalType.toLowerCase().includes(query);
        if (!matchesName && !matchesDesc && !matchesType) return false;
      }
      return true;
    });
  }, [goals, statusFilter, typeFilter, searchQuery]);

  return (
    <div className="space-y-6 pb-12">
      {/* 1. Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
              <Target className="w-6 h-6 text-violet-600 dark:text-violet-400" />
              Investment Goals
            </h1>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-violet-500/10 text-violet-600 dark:text-violet-300 border border-violet-500/20">
              Phase 1
            </span>
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Track milestones, automate required monthly contributions, and link targets to investment accounts
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="ghost"
            size="icon"
            onClick={loadData}
            disabled={isLoading}
            className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            title="Refresh goals"
            aria-label="Refresh goals"
          >
            <RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin')} />
          </Button>

          <Button
            id="create-goal-button"
            variant="primary"
            onClick={handleCreateNew}
            leftIcon={<Plus className="w-4 h-4" />}
            className="shadow-lg shadow-violet-600/20"
          >
            New Goal
          </Button>
        </div>
      </div>

      {/* 2. Top Summary KPI Cards */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Target & Saved */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Total Portfolio Targets
              </span>
              <div className="w-8 h-8 rounded-xl bg-violet-500/10 flex items-center justify-center text-violet-600 dark:text-violet-400 border border-violet-500/20">
                <Target className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                ₹{formatCurrency(parseFloat(summary.totalTargetAmount))}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
                <span>Across</span>
                <span className="text-slate-700 dark:text-slate-200 font-medium">{summary.activeGoals} active</span>
                <span>goals</span>
              </div>
            </div>
          </Card>

          {/* Current Saved */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Total Saved / Invested
              </span>
              <div className="w-8 h-8 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <TrendingUp className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tracking-tight">
                ₹{formatCurrency(parseFloat(summary.totalCurrentAmount))}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{summary.overallProgressPercentage}%</span>
                <span>overall progress</span>
              </div>
            </div>
          </Card>

          {/* Remaining Target */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Remaining Gap
              </span>
              <div className="w-8 h-8 rounded-xl bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400 border border-sky-500/20">
                <Clock className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                ₹{formatCurrency(parseFloat(summary.totalRemainingAmount))}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {summary.completedGoals} completed
              </div>
            </div>
          </Card>

          {/* Monthly Required Contribution */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Est. Monthly Required
              </span>
              <div className="w-8 h-8 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400 border border-amber-500/20">
                <Calendar className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold text-amber-600 dark:text-amber-300 tracking-tight">
                ₹{formatCurrency(parseFloat(summary.totalMonthlyRequiredContribution))}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Monthly SIP required to meet deadlines
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* 3. Filter & Search Controls */}
      <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        {/* Status Tabs */}
        <div className="flex flex-wrap gap-1 bg-slate-100 dark:bg-[#0F1118] p-1 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
          {[
            { id: 'ALL', label: 'All Goals' },
            { id: 'ACTIVE', label: 'Active' },
            { id: 'COMPLETED', label: 'Completed' },
            { id: 'PAUSED', label: 'Paused' },
            { id: 'ARCHIVED', label: 'Archived' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer',
                statusFilter === tab.id
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/[0.04]'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Search & Category Filter */}
        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search goals..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-white dark:bg-[#0F1118] border border-slate-200/90 dark:border-white/[0.08] rounded-xl pl-9 pr-3.5 py-1.5 text-xs text-slate-900 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500/30 transition-all shadow-xs"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-white dark:bg-[#0F1118] border border-slate-200/90 dark:border-white/[0.08] rounded-xl px-3 py-1.5 text-xs text-slate-800 dark:text-slate-300 focus:outline-none focus:border-violet-500 transition-all cursor-pointer shadow-xs"
          >
            <option value="ALL">All Categories</option>
            <option value="EDUCATION">Education</option>
            <option value="HOME">Home</option>
            <option value="RETIREMENT">Retirement</option>
            <option value="VEHICLE">Vehicle</option>
            <option value="EMERGENCY_FUND">Emergency Fund</option>
            <option value="TRAVEL">Travel</option>
            <option value="CUSTOM">Custom</option>
          </select>
        </div>
      </div>

      {/* 4. Goals Cards Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Card key={i} variant="skeleton" padding="md" radius="2xl" className="h-64" />
          ))}
        </div>
      ) : filteredGoals.length === 0 ? (
        /* Empty State */
        <Card variant="default" padding="none" radius="2xl" className="p-10 text-center flex flex-col items-center justify-center max-w-xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-violet-500/10 flex items-center justify-center text-violet-600 dark:text-violet-400 border border-violet-500/20 mb-4">
            <Target className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">No Investment Goals Found</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1.5 max-w-md">
            {searchQuery || statusFilter !== 'ALL' || typeFilter !== 'ALL'
               ? 'No goals matched your active filters. Try clearing search or category filters.'
              : 'Create your first investment goal to track milestones like home purchase, education, or retirement.'}
          </p>

          <div className="mt-6 flex flex-wrap gap-2 justify-center">
            <Button
              variant="primary"
              onClick={handleCreateNew}
              leftIcon={<Plus className="w-4 h-4" />}
            >
              Create First Goal
            </Button>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredGoals.map((goal) => {
            const isCompleted = goal.status === 'COMPLETED' || goal.isTargetAchieved;
            const isPaused = goal.status === 'PAUSED';
            const isArchived = goal.status === 'ARCHIVED';

            return (
              <Card
                key={goal.id}
                id={`goal-card-${goal.id}`}
                variant={isArchived ? 'default' : 'interactive'}
                disabled={isArchived}
                padding="md"
                radius="2xl"
                className={cn(
                  'flex flex-col justify-between relative group',
                  !isArchived && isCompleted && 'border-emerald-300 dark:border-emerald-500/30',
                  !isArchived && !isCompleted && goal.isOverdue && 'border-rose-300 dark:border-rose-500/30'
                )}
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center shrink-0">
                        {getGoalTypeIcon(goal.goalType)}
                      </div>
                      <div>
                        <h4 className="font-semibold text-slate-900 dark:text-white text-base leading-snug group-hover:text-violet-600 dark:group-hover:text-violet-300 transition-colors">
                          {goal.name}
                        </h4>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.04] text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-white/[0.08]">
                            {getGoalTypeLabel(goal.goalType)}
                          </span>

                          {goal.priority && (
                            <span
                              className={cn(
                                'text-[10px] font-medium px-1.5 py-0.5 rounded',
                                goal.priority === 'HIGH'
                                  ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300 border border-rose-500/20'
                                  : goal.priority === 'MEDIUM'
                                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-300 border border-amber-500/20'
                                  : 'bg-slate-100 dark:bg-slate-500/10 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-500/20'
                              )}
                            >
                              {goal.priority}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Status Badge */}
                    <div>
                      {isCompleted ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" />
                          Achieved
                        </span>
                      ) : isPaused ? (
                        <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                          Paused
                        </span>
                      ) : isArchived ? (
                        <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-500/15 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-500/30">
                          Archived
                        </span>
                      ) : goal.isOverdue ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                          <AlertCircle className="w-3 h-3" />
                          Overdue
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-500/30">
                          Active
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Progress Bar & Amounts */}
                  <div className="mt-5 space-y-2">
                    <div className="flex justify-between items-baseline">
                      <div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold block">
                          Current Saved
                        </span>
                        <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                          ₹{formatCurrency(parseFloat(goal.currentAmount))}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-semibold block">
                          Target
                        </span>
                        <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                          ₹{formatCurrency(parseFloat(goal.targetAmount))}
                        </span>
                      </div>
                    </div>

                    {/* Visual Progress Bar */}
                    <div className="w-full h-2 bg-slate-100 dark:bg-white/[0.06] rounded-full overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-500',
                          isCompleted
                            ? 'bg-emerald-500 dark:bg-emerald-400'
                            : 'bg-gradient-to-r from-violet-500 to-indigo-500'
                        )}
                        style={{ width: `${Math.min(100, goal.progressPercentage)}%` }}
                      />
                    </div>

                    <div className="flex justify-between items-center text-xs text-slate-500 dark:text-slate-400 pt-0.5">
                      <span className="font-semibold text-violet-600 dark:text-violet-300">
                        {goal.progressPercentage}% Completed
                      </span>
                      <span>
                        {isCompleted
                          ? 'Target reached'
                          : `₹${formatCurrency(parseFloat(goal.remainingAmount))} to go`}
                      </span>
                    </div>
                  </div>

                  {/* Timeline & Monthly Contribution Badge */}
                  <div className="mt-4 pt-3.5 border-t border-slate-200/90 dark:border-white/[0.08] space-y-2 text-xs">
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span className="flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                        Target: {new Date(goal.targetDate).toLocaleDateString('en-IN', {
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                      <span
                        className={cn(
                          'font-medium',
                          goal.isOverdue ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-300'
                        )}
                      >
                        {goal.timeRemainingLabel}
                      </span>
                    </div>

                    {!isCompleted && parseFloat(goal.monthlyContributionEstimate) > 0 && (
                      <div className="flex items-center justify-between bg-violet-50 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-500/15 rounded-xl px-2.5 py-1.5">
                        <span className="text-slate-600 dark:text-slate-400 text-[11px]">Est. Monthly SIP:</span>
                        <span className="text-violet-700 dark:text-violet-300 font-semibold text-xs">
                          ₹{formatCurrency(parseFloat(goal.monthlyContributionEstimate))} / mo
                        </span>
                      </div>
                    )}

                    {/* Linked Account Tag */}
                    {goal.linkedAccountName && (
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                        <span className="flex items-center gap-1.5">
                          <Landmark className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                          <span>Linked: {goal.linkedAccountName}</span>
                        </span>
                        <span className="text-[10px] text-slate-400 dark:text-slate-500 font-normal">Reference</span>
                      </div>
                    )}

                    {goal.description && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 italic line-clamp-1 pt-0.5">
                        {goal.description}
                      </p>
                    )}
                  </div>
                </div>

                {/* Card Actions Footer */}
                <div className="mt-5 pt-3 border-t border-slate-200/90 dark:border-white/[0.08] flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleContribute(goal)}
                    leftIcon={<Plus className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
                    className="flex-1 text-xs py-1.5 bg-slate-50 hover:bg-violet-50 hover:border-violet-300 hover:text-violet-700 dark:bg-white/[0.02] dark:hover:bg-violet-600/15 dark:hover:border-violet-500/30 dark:hover:text-violet-200 border-slate-200 dark:border-white/[0.1]"
                  >
                    Contribute
                  </Button>

                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    onClick={() => handleEdit(goal)}
                    className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                    title="Edit Goal"
                    aria-label={`Edit goal ${goal.name}`}
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </Button>

                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    onClick={() => openDeleteConfirmation(goal)}
                    className="text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                    title="Delete Goal"
                    aria-label={`Delete goal ${goal.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Goal Modal (Create / Edit) */}
      <GoalModal
        isOpen={isGoalModalOpen}
        onClose={() => {
          setIsGoalModalOpen(false);
          setGoalToEdit(null);
        }}
        onSuccess={loadData}
        goalToEdit={goalToEdit}
      />

      {/* Goal Contribute Modal */}
      <GoalContributeModal
        isOpen={isContributeModalOpen}
        onClose={() => {
          setIsContributeModalOpen(false);
          setGoalToContribute(null);
        }}
        onSuccess={loadData}
        goal={goalToContribute}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmationModal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          setIsDeleteModalOpen(false);
          setGoalToDelete(null);
        }}
        onConfirm={handleDelete}
        title="Delete Investment Goal"
        message={`Are you sure you want to delete "${goalToDelete?.name}"? This action cannot be undone. Any linked investment accounts will remain intact.`}
        confirmLabel="Delete Goal"
        actionType="DELETE"
        isLoading={isDeleting}
      />
    </div>
  );
};
