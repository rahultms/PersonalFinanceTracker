import React, { useState, useEffect } from 'react';
import { Category } from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { CategoryModal } from '../components/CategoryModal.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { Plus, Trash2, Archive, RotateCcw, ShieldCheck } from 'lucide-react';

export const CategoriesView: React.FC = () => {
  const { success, error: toastError } = useToast();
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'ARCHIVED'>('ACTIVE');

  // Confirmation Modal state
  const [confirmTarget, setConfirmTarget] = useState<Category | null>(null);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadCategories = async () => {
    setIsLoading(true);
    try {
      const data = await api.categories.getAll(true);
      setCategories(data);
    } catch (err: any) {
      toastError(err.message || 'Failed to load categories');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadCategories();
  }, []);

  const handleOpenActionModal = (cat: Category) => {
    if (cat.isSystem) return;
    setConfirmTarget(cat);
    setIsConfirmOpen(true);
  };

  const handleExecuteAction = async () => {
    if (!confirmTarget || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const res = await api.categories.delete(confirmTarget.id);
      success(res.message || (confirmTarget.isUsed ? 'Category archived successfully.' : 'Category deleted successfully.'));
      setIsConfirmOpen(false);
      setConfirmTarget(null);
      await loadCategories();
    } catch (err: any) {
      toastError(err.message || 'Action failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReactivate = async (cat: Category) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const res = await api.categories.reactivate(cat.id);
      success(res.message || 'Category reactivated successfully.');
      await loadCategories();
    } catch (err: any) {
      toastError(err.message || 'Failed to reactivate category');
    } finally {
      setIsSubmitting(false);
    }
  };

  const activeCategories = categories.filter((c) => c.isActive !== false);
  const archivedCategories = categories.filter((c) => c.isActive === false);

  const incomeCategories = activeCategories.filter((c) => c.type === 'INCOME');
  const expenseCategories = activeCategories.filter((c) => c.type === 'EXPENSE');

  return (
    <div className="space-y-6 text-left pb-12">
      {/* Banner */}
      <Card variant="default" padding="lg" radius="3xl" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Taxonomy & Labels
          </span>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight mt-1">
            Categories
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            System defaults and custom user tags for budgeting, classification, and reporting
          </p>
        </div>

        <Button
          onClick={() => setIsModalOpen(true)}
          leftIcon={<Plus className="w-4 h-4" />}
          className="bg-violet-600 hover:bg-violet-500 text-white min-h-[44px] sm:min-h-[38px]"
        >
          New Category
        </Button>
      </Card>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 dark:border-white/[0.08] pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('ACTIVE')}
          className={`px-4 py-2 text-xs font-semibold rounded-xl transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'ACTIVE'
              ? 'bg-violet-600/15 text-violet-700 dark:text-violet-300 border border-violet-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
          }`}
        >
          <span>Active Categories</span>
          <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-slate-100 dark:bg-white/[0.08] text-slate-700 dark:text-slate-300">
            {activeCategories.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('ARCHIVED')}
          className={`px-4 py-2 text-xs font-semibold rounded-xl transition-all cursor-pointer flex items-center gap-2 ${
            activeTab === 'ARCHIVED'
              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
          }`}
        >
          <span>Archived Categories</span>
          <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-slate-100 dark:bg-white/[0.08] text-slate-700 dark:text-slate-300">
            {archivedCategories.length}
          </span>
        </button>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <Card variant="skeleton" padding="none" radius="2xl" className="h-32" />
          <Card variant="skeleton" padding="none" radius="2xl" className="h-32" />
        </div>
      ) : activeTab === 'ACTIVE' ? (
        <div className="space-y-8">
          {/* Income Categories */}
          <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6">
            <div className="flex items-center gap-2 mb-4">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white uppercase tracking-wider">
                Income Streams ({incomeCategories.length})
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {incomeCategories.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] hover:border-slate-300 dark:hover:border-white/[0.12] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0 shadow-sm"
                      style={{ backgroundColor: c.color || '#10B981' }}
                    />
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">{c.name}</span>
                  </div>

                  {c.isSystem ? (
                    <span title="System Category (Protected)">
                      <ShieldCheck className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    </span>
                  ) : c.isUsed ? (
                    <button
                      type="button"
                      onClick={() => handleOpenActionModal(c)}
                      className="inline-flex items-center justify-center w-9 h-9 shrink-0 text-slate-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors cursor-pointer rounded-lg hover:bg-amber-400/10"
                      title="Archive Category (In Use)"
                      aria-label={`Archive category ${c.name}`}
                    >
                      <Archive className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleOpenActionModal(c)}
                      className="inline-flex items-center justify-center w-9 h-9 shrink-0 text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 transition-colors cursor-pointer rounded-lg hover:bg-rose-400/10"
                      title="Delete Category (Unused)"
                      aria-label={`Delete category ${c.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {/* Expense Categories */}
          <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6">
            <div className="flex items-center gap-2 mb-4">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white uppercase tracking-wider">
                Expense Outflows ({expenseCategories.length})
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {expenseCategories.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] hover:border-slate-300 dark:hover:border-white/[0.12] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0 shadow-sm"
                      style={{ backgroundColor: c.color || '#F43F5E' }}
                    />
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">{c.name}</span>
                  </div>

                  {c.isSystem ? (
                    <span title="System Category (Protected)">
                      <ShieldCheck className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    </span>
                  ) : c.isUsed ? (
                    <button
                      type="button"
                      onClick={() => handleOpenActionModal(c)}
                      className="inline-flex items-center justify-center w-9 h-9 shrink-0 text-slate-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors cursor-pointer rounded-lg hover:bg-amber-400/10"
                      title="Archive Category (In Use)"
                      aria-label={`Archive category ${c.name}`}
                    >
                      <Archive className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleOpenActionModal(c)}
                      className="inline-flex items-center justify-center w-9 h-9 shrink-0 text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 transition-colors cursor-pointer rounded-lg hover:bg-rose-400/10"
                      title="Delete Category (Unused)"
                      aria-label={`Delete category ${c.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : (
        /* Archived Categories Tab */
        <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6">
          <div className="flex items-center gap-2 mb-4">
            <Archive className="w-4 h-4 text-amber-500 dark:text-amber-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white uppercase tracking-wider">
              Archived Categories ({archivedCategories.length})
            </h3>
          </div>

          {archivedCategories.length === 0 ? (
            <div className="text-center py-12 text-slate-500 dark:text-slate-400 text-sm">
              No archived categories found. In-use custom categories that you remove will appear here to preserve historical records.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {archivedCategories.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] opacity-80 hover:opacity-100 transition-opacity"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0 shadow-sm opacity-60"
                      style={{ backgroundColor: c.color || '#6366F1' }}
                    />
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate block">{c.name}</span>
                      <span className="text-[10px] text-amber-600 dark:text-amber-400/90 font-medium uppercase tracking-wider block">
                        Archived • {c.type}
                      </span>
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => handleReactivate(c)}
                    disabled={isSubmitting}
                    leftIcon={<RotateCcw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
                    className="text-xs text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-500/10 px-2.5 py-1 min-h-[32px]"
                  >
                    Reactivate
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Confirmation Modal */}
      {confirmTarget && (
        <ConfirmationModal
          isOpen={isConfirmOpen}
          onClose={() => {
            if (!isSubmitting) {
              setIsConfirmOpen(false);
              setConfirmTarget(null);
            }
          }}
          onConfirm={handleExecuteAction}
          isLoading={isSubmitting}
          actionType={confirmTarget.isUsed ? 'ARCHIVE' : 'DELETE'}
          title={confirmTarget.isUsed ? 'Archive Category?' : 'Delete Category?'}
          message={
            confirmTarget.isUsed
              ? 'This category is used by existing transactions. It will be hidden from active categories while historical transactions are preserved.'
              : 'This category has no transaction history and can be permanently deleted.'
          }
          confirmLabel={confirmTarget.isUsed ? 'Archive Category' : 'Delete Category'}
        />
      )}

      {/* Category Modal */}
      <CategoryModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadCategories}
      />
    </div>
  );
};
