import React from 'react';
import { Modal } from './Modal.tsx';
import { Button } from './Button.tsx';
import { Archive, RotateCcw, Trash2 } from 'lucide-react';

export type ConfirmationActionType = 'DELETE' | 'ARCHIVE' | 'DELETE_AND_REVERSE';

interface ConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  message: string | React.ReactNode;
  actionType?: ConfirmationActionType;
  confirmLabel?: string;
  cancelLabel?: string;
  isLoading?: boolean;
}

export const ConfirmationModal: React.FC<ConfirmationModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  actionType = 'DELETE',
  confirmLabel,
  cancelLabel = 'Cancel',
  isLoading = false,
}) => {
  const getIcon = () => {
    switch (actionType) {
      case 'ARCHIVE':
        return <Archive className="w-5 h-5 text-amber-600 dark:text-amber-400" />;
      case 'DELETE_AND_REVERSE':
        return <RotateCcw className="w-5 h-5 text-rose-600 dark:text-rose-400" />;
      case 'DELETE':
      default:
        return <Trash2 className="w-5 h-5 text-rose-600 dark:text-rose-400" />;
    }
  };

  const getConfirmButtonStyles = () => {
    switch (actionType) {
      case 'ARCHIVE':
        return 'bg-amber-600 hover:bg-amber-500 text-white shadow-lg shadow-amber-600/20';
      case 'DELETE_AND_REVERSE':
      case 'DELETE':
      default:
        return 'bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-600/20';
    }
  };

  const getDefaultConfirmLabel = () => {
    switch (actionType) {
      case 'ARCHIVE':
        return 'Archive';
      case 'DELETE_AND_REVERSE':
        return 'Delete & Reverse';
      case 'DELETE':
      default:
        return 'Delete';
    }
  };

  const handleConfirm = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (isLoading) return;
    await onConfirm();
  };

  return (
    <Modal isOpen={isOpen} onClose={isLoading ? () => {} : onClose} title={title} maxWidth="md">
      <div className="space-y-5 text-left">
        <div className="flex items-start gap-4">
          <div className="w-10 h-10 rounded-[4px] bg-slate-100 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center shrink-0 mt-0.5">
            {getIcon()}
          </div>
          <div className="flex-1 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            {typeof message === 'string' ? <p>{message}</p> : message}
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-white/[0.08]">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            disabled={isLoading}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleConfirm}
            isLoading={isLoading}
            disabled={isLoading}
            className={getConfirmButtonStyles()}
          >
            {confirmLabel || getDefaultConfirmLabel()}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
