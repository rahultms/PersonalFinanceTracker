import React from 'react';
import { cn } from '../../utils/formatters.ts';

export type BadgeVariant =
  | 'emerald'
  | 'rose'
  | 'indigo'
  | 'violet'
  | 'cyan'
  | 'amber'
  | 'slate'
  | 'blue'
  | 'purple'
  | 'success'
  | 'warning'
  | 'danger'
  | 'secondary';

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
  className?: string;
  title?: string;
}

export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'slate',
  size = 'sm',
  className,
  title,
}) => {
  const variantStyles: Record<BadgeVariant, string> = {
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
    rose: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
    violet: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30 shadow-sm shadow-violet-500/10',
    cyan: 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-500/10 dark:text-cyan-400 dark:border-cyan-500/25',
    amber: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
    slate: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-[#141724] dark:text-slate-300 dark:border-white/[0.08]',
    blue: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
    purple: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/10 dark:text-purple-400 dark:border-purple-500/25',
    success: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
    warning: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
    danger: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
    secondary: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-[#141724] dark:text-slate-300 dark:border-white/[0.08]',
  };

  const sizeStyles = {
    sm: 'text-[11px] px-2 py-0.5 rounded-[4px] font-medium border',
    md: 'text-xs px-2.5 py-1 rounded-[4px] font-medium border',
  };

  return (
    <span
      title={title}
      className={cn('inline-flex items-center gap-1 shrink-0', sizeStyles[size], variantStyles[variant], className)}
    >
      {children}
    </span>
  );
};
