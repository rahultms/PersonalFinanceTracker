import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl';
  size?: 'sm' | 'md' | 'lg' | 'xl' | string;
}

// ============================================================================
// Module-level modal stack & body scroll-lock manager
// ============================================================================
const openModalStack: string[] = [];
const modalStackListeners = new Set<() => void>();
let savedBodyOverflow: string | null = null;

// Deterministic z-index progression tied directly to modal stack depth (0 -> z-50, 1 -> z-[60], ...)
const MODAL_STACK_Z_CLASSES = ['z-50', 'z-[60]', 'z-[70]', 'z-[80]', 'z-[90]'] as const;

function notifyModalStackListeners(): void {
  for (const listener of modalStackListeners) {
    listener();
  }
}

export function subscribeModalStack(listener: () => void): () => void {
  modalStackListeners.add(listener);
  return () => {
    modalStackListeners.delete(listener);
  };
}

export function getOpenModalStack(): readonly string[] {
  return [...openModalStack];
}

export function getModalStackIndex(id: string): number {
  return openModalStack.indexOf(id);
}

export function isTopModal(id: string): boolean {
  return openModalStack.length > 0 && openModalStack[openModalStack.length - 1] === id;
}

export function getModalStackZClass(stackIndex: number): string {
  const clamped = Math.max(0, Math.min(stackIndex, MODAL_STACK_Z_CLASSES.length - 1));
  return MODAL_STACK_Z_CLASSES[clamped];
}

export function pushModalToStack(id: string): number {
  const existingIndex = openModalStack.indexOf(id);
  if (existingIndex !== -1) {
    return existingIndex;
  }

  const wasEmpty = openModalStack.length === 0;
  openModalStack.push(id);

  if (wasEmpty && typeof document !== 'undefined' && document.body) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }

  notifyModalStackListeners();
  return openModalStack.length - 1;
}

export function removeModalFromStack(id: string): void {
  const idx = openModalStack.indexOf(id);
  if (idx === -1) {
    return;
  }

  openModalStack.splice(idx, 1);

  if (openModalStack.length === 0 && typeof document !== 'undefined' && document.body) {
    if (savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
  }

  notifyModalStackListeners();
}

export function attachModalLifecycle(
  modalId: string,
  getOnClose: () => void
): () => void {
  pushModalToStack(modalId);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isTopModal(modalId)) {
      e.stopPropagation();
      getOnClose();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeyDown);
  }

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleKeyDown);
    }
    removeModalFromStack(modalId);
  };
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  description,
  children,
  maxWidth,
  size,
}) => {
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const stackIndex = useSyncExternalStore(
    subscribeModalStack,
    () => getModalStackIndex(modalId),
    () => 0
  );

  // Preserve the modal's last active depth during exit transitions so a closing child stays above its parent
  const lastStackDepthRef = useRef(0);
  if (stackIndex >= 0) {
    lastStackDepthRef.current = stackIndex;
  }
  const effectiveDepth = stackIndex >= 0 ? stackIndex : lastStackDepthRef.current;

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    return attachModalLifecycle(modalId, () => onCloseRef.current());
  }, [isOpen, modalId]);

  const handleBackdropClick = () => {
    if (isTopModal(modalId)) {
      onCloseRef.current();
    }
  };

  const effectiveSize = (size && ['sm', 'md', 'lg', 'xl'].includes(size) ? size : maxWidth) || 'md';

  const maxWStyles: Record<string, string> = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
  };

  const zIndexClass = getModalStackZClass(effectiveDepth);

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-4 overflow-y-auto`}
          data-modal-depth={effectiveDepth}
        >
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleBackdropClick}
            className="fixed inset-0 bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm transition-opacity"
          />

          {/* Modal Card */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ type: 'spring', duration: 0.3 }}
            className={`relative w-full ${maxWStyles[effectiveSize]} bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.09] rounded-[4px] shadow-2xl shadow-slate-900/15 dark:shadow-black/80 overflow-hidden z-10 my-8`}
          >
            {/* Header */}
            <div className="flex items-start justify-between p-5 sm:p-6 border-b border-slate-200/90 dark:border-white/[0.07] bg-slate-50/90 dark:bg-[#141724]/70">
              <div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white tracking-tight">{title}</h3>
                {description && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{description}</p>}
              </div>
              <button
                type="button"
                onClick={() => onCloseRef.current()}
                className="inline-flex items-center justify-center w-9 h-9 shrink-0 text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.08] rounded-[4px] transition-colors cursor-pointer"
                title="Close modal"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content */}
            <div className="p-5 sm:p-6 max-h-[80vh] overflow-y-auto">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
