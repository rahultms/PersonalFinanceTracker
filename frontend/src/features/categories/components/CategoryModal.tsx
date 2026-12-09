import React, { useState, useEffect } from 'react';
import { Category, CategoryType } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';

interface CategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const PRESET_COLORS = [
  '#8B5CF6', // Electric Violet
  '#06B6D4', // Cool Cyan
  '#10B981', // Soft Mint
  '#F43F5E', // Soft Coral
  '#F59E0B', // Amber
  '#3B82F6', // Blue
  '#EC4899', // Pink
  '#14B8A6', // Teal
];

export const CategoryModal: React.FC<CategoryModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [name, setName] = useState('');
  const [type, setType] = useState<CategoryType>('EXPENSE');
  const [color, setColor] = useState(PRESET_COLORS[0]);
  const [icon, setIcon] = useState('Tag');
  const [isLoading, setIsLoading] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen) {
      setName('');
      setType('EXPENSE');
      setColor(PRESET_COLORS[0]);
      setIcon('Tag');
    }
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      await api.categories.create({
        name,
        type,
        color,
        icon,
      });
      success('Custom category created');
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to create category');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Create Custom Category"
      description="Organize your income and expenses with personalized tags and colors"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Category Name"
          placeholder="e.g. Fitness & Gym, Freelance Projects"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />

        <Select
          label="Category Type"
          value={type}
          onChange={(e) => setType(e.target.value as CategoryType)}
          options={[
            { value: 'EXPENSE', label: 'Expense Category' },
            { value: 'INCOME', label: 'Income Category' },
          ]}
        />

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-2">
            Badge Accent Color
          </label>
          <div className="flex items-center gap-2.5">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                className={`w-7 h-7 rounded-full transition-transform cursor-pointer border ${
                  color === c ? 'scale-125 border-slate-900 dark:border-white shadow-md' : 'border-transparent hover:scale-110'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200 dark:border-white/[0.06]">
          <Button type="button" onClick={onClose} variant="ghost" size="sm" className="min-h-[44px] sm:min-h-[38px]">
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={isLoading} className="bg-violet-600 hover:bg-violet-500 text-white min-h-[44px] sm:min-h-[38px]">
            Create Category
          </Button>
        </div>
      </form>
    </Modal>
  );
};
