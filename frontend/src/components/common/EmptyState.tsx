import React from 'react';
import { Button } from './Button.tsx';

interface EmptyStateProps {
  icon?: React.ReactNode | React.ElementType<{ className?: string }>;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  action?: React.ReactNode;
}

const isComponentType = (
  value: unknown
): value is React.ElementType<{ className?: string }> => {
  if (typeof value === 'function') {
    return true;
  }
  if (typeof value === 'object' && value !== null) {
    const candidate = value as Record<string, unknown>;
    // Check for forwardRef component (render function or $$typeof is Symbol(react.forward_ref))
    if (typeof candidate.render === 'function') {
      return true;
    }
    const symbolStr = typeof candidate.$$typeof === 'symbol' ? candidate.$$typeof.toString() : '';
    if (
      candidate.$$typeof === Symbol.for('react.forward_ref') ||
      candidate.$$typeof === Symbol.for('react.memo') ||
      symbolStr.includes('react.forward_ref') ||
      symbolStr.includes('react.memo')
    ) {
      return true;
    }
  }
  return false;
};

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  action,
}) => {
  const renderIcon = () => {
    if (!icon) return null;

    // 1. Instantiated React element (e.g. <Calendar className="w-6 h-6" />)
    if (React.isValidElement(icon)) {
      return icon;
    }

    // 2. Component type (function, forwardRef such as Lucide icons, or memo)
    if (isComponentType(icon)) {
      return React.createElement(icon, { className: 'w-6 h-6' });
    }

    // 3. Primitive ReactNode (string, number)
    if (typeof icon === 'string' || typeof icon === 'number') {
      return icon;
    }

    // 4. Do not blindly render arbitrary objects to avoid React child runtime errors
    return null;
  };

  return (
    <div className="flex flex-col items-center justify-center p-8 sm:p-12 text-center rounded-[4px] border border-dashed border-slate-300 dark:border-white/[0.12] bg-white dark:bg-[#0F1118] shadow-sm my-4">
      <div className="w-14 h-14 rounded-[4px] bg-slate-50 dark:bg-[#151824] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center text-slate-600 dark:text-slate-300 mb-4 shadow-xs">
        {renderIcon()}
      </div>
      <h4 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">{title}</h4>
      <p className="text-sm text-slate-600 dark:text-slate-400 max-w-sm mt-1 mb-6 leading-relaxed">{description}</p>
      {action ? (
        action
      ) : actionLabel && onAction ? (
        <Button onClick={onAction} size="md">
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
};

