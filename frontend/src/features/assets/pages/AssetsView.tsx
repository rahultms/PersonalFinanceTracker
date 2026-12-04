import React, { useState, useEffect, useMemo } from 'react';
import { Asset, AssetType } from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { AssetModal } from '../components/AssetModal.tsx';
import {
  Building2,
  Car,
  Gem,
  Tv,
  Package,
  Plus,
  Edit2,
  Archive,
  RotateCcw,
  TrendingUp,
  TrendingDown,
  Filter,
} from 'lucide-react';

export const AssetsView: React.FC = () => {
  const { user } = useAuth();
  const { success, error: toastError } = useToast();

  const [assets, setAssets] = useState<Asset[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [selectedFilter, setSelectedFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  // Archive Confirmation State
  const [assetToArchive, setAssetToArchive] = useState<Asset | null>(null);
  const [isArchiving, setIsArchiving] = useState(false);

  const currency = user?.currency || 'INR';

  const loadAssets = async () => {
    setIsLoading(true);
    try {
      // Fetch all assets including inactive
      const data = await api.assets.getAll(true);
      setAssets(data);
    } catch (err: any) {
      toastError(err.message || 'Failed to load assets');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAssets();
  }, []);

  const handleAddNew = () => {
    setEditingAsset(null);
    setIsModalOpen(true);
  };

  const handleEdit = (asset: Asset) => {
    setEditingAsset(asset);
    setIsModalOpen(true);
  };

  const handleReactivate = async (asset: Asset) => {
    try {
      await api.assets.update(asset.id, { isActive: true });
      success('Asset reactivated successfully.');
      loadAssets();
    } catch (err: any) {
      toastError(err.message || 'Failed to reactivate asset');
    }
  };

  const handleConfirmArchive = async () => {
    if (!assetToArchive || isArchiving) return;
    setIsArchiving(true);
    try {
      await api.assets.delete(assetToArchive.id);
      success('Asset archived successfully.');
      setAssetToArchive(null);
      loadAssets();
    } catch (err: any) {
      toastError(err.message || 'Failed to archive asset');
    } finally {
      setIsArchiving(false);
    }
  };

  const getAssetIcon = (type: AssetType | string) => {
    switch (type) {
      case 'PROPERTY':
        return <Building2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />;
      case 'VEHICLE':
        return <Car className="w-5 h-5 text-sky-600 dark:text-sky-400" />;
      case 'GOLD':
        return <Gem className="w-5 h-5 text-amber-600 dark:text-amber-400" />;
      case 'ELECTRONICS':
        return <Tv className="w-5 h-5 text-purple-600 dark:text-purple-400" />;
      default:
        return <Package className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />;
    }
  };

  const getAssetTypeName = (type: AssetType | string) => {
    switch (type) {
      case 'PROPERTY':
        return 'Real Estate / Property';
      case 'VEHICLE':
        return 'Automobile / Vehicle';
      case 'GOLD':
        return 'Gold & Precious Metals';
      case 'ELECTRONICS':
        return 'Hardware & Electronics';
      default:
        return 'Other Tangible';
    }
  };

  // Metrics across active assets
  const activeAssets = useMemo(() => assets.filter((a) => a.isActive), [assets]);
  const totalActiveValue = useMemo(
    () => activeAssets.reduce((sum, a) => sum + parseFloat(a.currentValue || '0'), 0),
    [activeAssets]
  );
  const totalActiveCost = useMemo(
    () => activeAssets.reduce((sum, a) => sum + (a.purchaseValue ? parseFloat(a.purchaseValue) : 0), 0),
    [activeAssets]
  );
  const totalAppreciation = totalActiveValue - totalActiveCost;

  // Filtered Assets for Display
  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (selectedFilter === 'ACTIVE' && !a.isActive) return false;
      if (selectedFilter === 'INACTIVE' && a.isActive) return false;
      const effectiveType = a.assetType;
      if (selectedCategory !== 'ALL' && effectiveType !== selectedCategory) return false;
      return true;
    });
  }, [assets, selectedFilter, selectedCategory]);

  return (
    <div className="space-y-6 text-left pb-12">
      {/* Portfolio Banner */}
      <Card variant="default" padding="none" radius="3xl" className="flex flex-col md:flex-row md:items-center justify-between gap-6 p-6 sm:p-8 relative overflow-hidden">
        <div className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">
            Fixed & Physical Asset Portfolio
          </span>
          <div className="flex items-baseline gap-3">
            <h2 className="text-3xl sm:text-4xl font-bold text-slate-900 dark:text-white font-mono mt-1">
              {formatCurrency(totalActiveValue.toFixed(2), currency)}
            </h2>
            {totalActiveCost > 0 && (
              <span
                className={`text-xs font-medium px-2 py-0.5 rounded-md ${
                  totalAppreciation >= 0
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                }`}
              >
                {totalAppreciation >= 0 ? '+' : ''}
                {formatCurrency(totalAppreciation.toFixed(2), currency)}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {activeAssets.length} active holdings contributing to dynamic Net Worth calculation
          </p>
        </div>

        <Button onClick={handleAddNew} leftIcon={<Plus className="w-4 h-4" />}>
          Add Asset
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
            Active ({activeAssets.length})
          </button>
          <button
            onClick={() => setSelectedFilter('ALL')}
            className={`px-3 py-1.5 text-xs font-medium rounded-xl transition-all cursor-pointer ${
              selectedFilter === 'ALL'
                ? 'bg-violet-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            All ({assets.length})
          </button>
          <button
            onClick={() => setSelectedFilter('INACTIVE')}
            className={`px-3 py-1.5 text-xs font-medium rounded-xl transition-all cursor-pointer ${
              selectedFilter === 'INACTIVE'
                ? 'bg-violet-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            Archived ({assets.length - activeAssets.length})
          </button>
        </div>

        {/* Category Filter */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400 hidden sm:inline">Category:</span>
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="bg-slate-50 dark:bg-[#07080D] text-slate-800 dark:text-slate-200 text-xs px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/[0.08] focus:outline-none focus:border-violet-500 cursor-pointer"
          >
            <option value="ALL">All Categories</option>
            <option value="PROPERTY">Real Estate</option>
            <option value="VEHICLE">Vehicles</option>
            <option value="GOLD">Gold & Metals</option>
            <option value="ELECTRONICS">Electronics</option>
            <option value="OTHER">Other</option>
          </select>
        </div>
      </Card>

      {/* Assets Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Card key={i} variant="skeleton" padding="none" radius="2xl" className="h-48" />
          ))}
        </div>
      ) : filteredAssets.length === 0 ? (
        <EmptyState
          icon={<Building2 className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />}
          title="No Assets in this View"
          description={
            selectedFilter === 'INACTIVE'
              ? 'No archived assets recorded.'
              : 'Add real estate, vehicles, physical gold, or electronics to track total equity.'
          }
          actionLabel={selectedFilter !== 'INACTIVE' ? 'Add Asset' : undefined}
          onAction={selectedFilter !== 'INACTIVE' ? handleAddNew : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredAssets.map((asset) => {
            const purchaseVal = asset.purchaseValue ? parseFloat(asset.purchaseValue) : null;
            const currentVal = parseFloat(asset.currentValue);
            const valueDiff = purchaseVal !== null ? currentVal - purchaseVal : null;
            const percentageDiff =
              purchaseVal && purchaseVal > 0 ? ((valueDiff! / purchaseVal) * 100).toFixed(1) : null;
            const effectiveType = asset.assetType;

            return (
              <Card
                key={asset.id}
                variant={asset.isActive ? 'interactive' : 'default'}
                disabled={!asset.isActive}
                padding="md"
                radius="2xl"
                className="flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] flex items-center justify-center shrink-0">
                        {getAssetIcon(effectiveType)}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <h4 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">{asset.name}</h4>
                          {!asset.isActive && (
                            <span className="text-[10px] bg-slate-200 dark:bg-white/[0.08] text-slate-700 dark:text-slate-300 px-1.5 py-0.5 rounded">
                              Archived
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {getAssetTypeName(effectiveType)}
                        </span>
                      </div>
                    </div>

                    {percentageDiff !== null && (
                      <Badge
                        variant={parseFloat(percentageDiff) >= 0 ? 'emerald' : 'rose'}
                        size="sm"
                      >
                        {parseFloat(percentageDiff) >= 0 ? (
                          <TrendingUp className="w-3 h-3" />
                        ) : (
                          <TrendingDown className="w-3 h-3" />
                        )}
                        <span>{parseFloat(percentageDiff) >= 0 ? `+${percentageDiff}%` : `${percentageDiff}%`}</span>
                      </Badge>
                    )}
                  </div>

                  {/* Valuation Display */}
                  <Card variant="subtle" padding="none" radius="xl" className="my-3 p-3.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-0.5">
                      Current Valuation
                    </span>
                    <p className="text-xl font-bold font-mono text-slate-900 dark:text-white">
                      {formatCurrency(asset.currentValue, currency)}
                    </p>
                    {purchaseVal !== null && (
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        <span>Cost: {formatCurrency(asset.purchaseValue || '0', currency)}</span>
                        {valueDiff !== null && (
                          <span
                            className={`font-medium ${
                              valueDiff >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {valueDiff >= 0 ? '+' : ''}
                            {formatCurrency(valueDiff.toFixed(2), currency)}
                          </span>
                        )}
                      </div>
                    )}
                  </Card>

                  {asset.notes && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mb-2 truncate">
                      {asset.notes}
                    </p>
                  )}
                  {asset.purchaseDate && (
                    <span className="text-[11px] text-slate-400 dark:text-slate-500 block mb-2">
                      Acquired: {formatDate(asset.purchaseDate)}
                    </span>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.06] flex items-center justify-between text-xs">
                  {asset.isActive ? (
                    <button
                      type="button"
                      onClick={() => setAssetToArchive(asset)}
                      className="text-[11px] font-medium text-slate-500 hover:text-amber-600 dark:text-slate-400 dark:hover:text-amber-400 transition-colors inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Archive className="w-3 h-3" />
                      <span>Archive</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleReactivate(asset)}
                      className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reactivate</span>
                    </button>
                  )}

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleEdit(asset)}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                      title="Edit Asset"
                      aria-label={`Edit asset ${asset.name}`}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    {asset.isActive && (
                      <button
                        type="button"
                        onClick={() => setAssetToArchive(asset)}
                        className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-amber-500/80 hover:text-amber-600 hover:bg-amber-500/10 dark:text-amber-400/80 dark:hover:text-amber-400 transition-colors cursor-pointer"
                        title="Archive Asset"
                        aria-label={`Archive asset ${asset.name}`}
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

      {/* Asset Modal */}
      <AssetModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadAssets}
        assetToEdit={editingAsset}
      />

      {/* Archive Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(assetToArchive)}
        onClose={() => !isArchiving && setAssetToArchive(null)}
        onConfirm={handleConfirmArchive}
        title="Archive Asset?"
        message="This asset will be hidden from active assets. Historical information will be preserved."
        actionType="ARCHIVE"
        confirmLabel="Archive Asset"
        cancelLabel="Cancel"
        isLoading={isArchiving}
      />
    </div>
  );
};
