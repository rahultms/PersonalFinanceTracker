import React, { useState, useEffect } from 'react';
import { Asset, AssetType } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';

interface AssetModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  assetToEdit?: Asset | null;
}

const ASSET_TYPE_OPTIONS: { value: AssetType; label: string }[] = [
  { value: 'PROPERTY', label: 'Real Estate / Property' },
  { value: 'VEHICLE', label: 'Automobile / Vehicle' },
  { value: 'GOLD', label: 'Gold & Precious Metals' },
  { value: 'ELECTRONICS', label: 'Electronics & Hardware' },
  { value: 'OTHER', label: 'Other Fixed Asset' },
];

export const AssetModal: React.FC<AssetModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  assetToEdit,
}) => {
  const [name, setName] = useState(assetToEdit?.name || '');
  const [assetType, setAssetType] = useState<AssetType>(assetToEdit?.assetType || 'PROPERTY');
  const [purchaseValue, setPurchaseValue] = useState(assetToEdit?.purchaseValue ?? '');
  const [currentValue, setCurrentValue] = useState(assetToEdit?.currentValue || '');
  const [purchaseDate, setPurchaseDate] = useState(
    assetToEdit?.purchaseDate ? new Date(assetToEdit.purchaseDate).toISOString().split('T')[0] : ''
  );
  const [notes, setNotes] = useState(assetToEdit?.notes || '');
  const [isActive, setIsActive] = useState(assetToEdit?.isActive !== undefined ? assetToEdit.isActive : true);
  const [isLoading, setIsLoading] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (assetToEdit) {
      setName(assetToEdit.name);
      setAssetType(assetToEdit.assetType || 'PROPERTY');
      setPurchaseValue(assetToEdit.purchaseValue ?? '');
      setCurrentValue(assetToEdit.currentValue);
      setPurchaseDate(
        assetToEdit.purchaseDate
          ? new Date(assetToEdit.purchaseDate).toISOString().split('T')[0]
          : ''
      );
      setNotes(assetToEdit.notes || '');
      setIsActive(assetToEdit.isActive !== undefined ? assetToEdit.isActive : true);
    } else {
      setName('');
      setAssetType('PROPERTY');
      setPurchaseValue('');
      setCurrentValue('');
      setPurchaseDate('');
      setNotes('');
      setIsActive(true);
    }
  }, [assetToEdit, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      error('Asset name is required');
      return;
    }
    const trimmedCurrentValue = currentValue.trim();
    if (!trimmedCurrentValue || isNaN(Number(trimmedCurrentValue)) || Number(trimmedCurrentValue) < 0) {
      error('Please enter a valid current valuation');
      return;
    }
    const trimmedPurchaseValue = purchaseValue.trim();
    if (trimmedPurchaseValue && (isNaN(Number(trimmedPurchaseValue)) || Number(trimmedPurchaseValue) < 0)) {
      error('Please enter a valid non-negative purchase value');
      return;
    }

    setIsLoading(true);
    try {
      const payload = {
        name: name.trim(),
        assetType,
        purchaseValue: trimmedPurchaseValue ? trimmedPurchaseValue : null,
        currentValue: trimmedCurrentValue,
        purchaseDate: purchaseDate ? new Date(purchaseDate).toISOString() : null,
        notes: notes.trim() || null,
        isActive,
      };

      if (assetToEdit) {
        await api.assets.update(assetToEdit.id, payload);
        success('Asset updated successfully');
      } else {
        await api.assets.create(payload);
        success('Asset recorded in portfolio');
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to save asset');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={assetToEdit ? 'Edit Asset' : 'Add Physical / Fixed Asset'}
      description="Track property, vehicles, physical gold, and valuable personal assets"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Asset Name"
          placeholder="e.g. 3BHK Penthouse, Hyundai Creta, Gold Sovereign"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Asset Category"
            value={assetType}
            onChange={(e) => setAssetType(e.target.value as AssetType)}
            options={ASSET_TYPE_OPTIONS}
          />

          <Input
            label="Purchase Date"
            type="date"
            value={purchaseDate}
            onChange={(e) => setPurchaseDate(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Purchase Value / Cost"
            type="number"
            step="0.01"
            placeholder="0.00"
            value={purchaseValue}
            onChange={(e) => {
              setPurchaseValue(e.target.value);
              if (!currentValue) setCurrentValue(e.target.value);
            }}
          />

          <Input
            label="Current Estimated Valuation"
            type="number"
            step="0.01"
            placeholder="0.00"
            value={currentValue}
            onChange={(e) => setCurrentValue(e.target.value)}
            required
            helperText="Contributes to Net Worth calculation"
          />
        </div>

        <Input
          label="Notes / Location / Documentation"
          placeholder="e.g. Registered in Bengaluru, Bank Locker #12"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        <div className="flex items-center gap-2 pt-1">
          <input
            id="asset-active-checkbox"
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="w-4 h-4 rounded bg-white dark:bg-[#07080D] border-slate-300 dark:border-white/[0.12] text-violet-600 focus:ring-violet-500 cursor-pointer"
          />
          <label htmlFor="asset-active-checkbox" className="text-xs text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
            Active Asset (Include in dynamic Net Worth calculation)
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200/80 dark:border-white/[0.08]">
          <Button type="button" onClick={onClose} variant="ghost" size="sm">
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={isLoading}>
            {assetToEdit ? 'Save Changes' : 'Record Asset'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
