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
    rose: 'bg-[#FEE2E2]/80 text-[#DC2626] border-[#FECACA]/70 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
    indigo: 'bg-[#E0E7FF]/80 text-[#4338CA] border-[#C7D2FE]/70 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-500/25',
    violet: 'bg-[#ECE9FE] text-[#5B3BFF] border-[#DDD6FE]/70 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
    cyan: 'bg-[#E0F2FE] text-[#0369A1] border-[#BAE6FD]/70 dark:bg-cyan-500/10 dark:text-cyan-400 dark:border-cyan-500/25',
    amber: 'bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]/70 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
    slate: 'bg-white text-slate-700 border-slate-200/90 dark:bg-[#141724] dark:text-slate-300 dark:border-white/[0.08]',
    blue: 'bg-[#E0F2FE] text-[#2563EB] border-[#BAE6FD]/70 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-500/25',
    purple: 'bg-[#F3E8FF] text-[#7E22CE] border-[#E9D5FF]/70 dark:bg-purple-500/10 dark:text-purple-400 dark:border-purple-500/25',
    success: 'bg-[#D1FAE5]/80 text-[#059669] border-[#A7F3D0]/60 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25',
    warning: 'bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]/70 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/25',
    danger: 'bg-[#FEE2E2]/80 text-[#DC2626] border-[#FECACA]/70 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/25',
    secondary: 'bg-white text-slate-900 border-slate-200/90 font-semibold dark:bg-[#141724] dark:text-slate-300 dark:border-white/[0.08]',
  };

  const sizeStyles = {
    sm: 'text-[11px] px-2 py-0.5 rounded-[4px] font-semibold border',
    md: 'text-xs px-2.5 py-1 rounded-[4px] font-semibold border',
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
