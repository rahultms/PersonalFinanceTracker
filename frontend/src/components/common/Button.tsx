import React from 'react';
import { cn } from '../../utils/formatters.ts';
import { Loader2 } from 'lucide-react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost' | 'glass' | 'heroPrimary' | 'heroGlass';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  iconOnly?: boolean;
  isLoading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      children,
      className,
      variant = 'primary',
      size = 'md',
      iconOnly = false,
      isLoading = false,
      leftIcon,
      rightIcon,
      disabled,
      ...props
    },
    ref
  ) => {
    const isSquareIconButton = iconOnly || size === 'icon';

    const baseStyles =
      'inline-flex flex-row items-center justify-center whitespace-nowrap font-medium transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-[#07080d] disabled:opacity-40 disabled:cursor-not-allowed select-none active:scale-[0.98] cursor-pointer shrink-0';

    const sizeStyles: Record<'sm' | 'md' | 'lg' | 'icon', string> = {
      sm: isSquareIconButton
        ? 'h-8 w-8 p-0 rounded-[4px] min-h-[32px] min-w-[32px]'
        : 'text-xs px-3.5 py-2 rounded-[4px] gap-1.5 min-h-[36px] sm:min-h-[32px]',
      md: isSquareIconButton
        ? 'h-10 w-10 p-0 rounded-[4px] min-h-[40px] min-w-[40px]'
        : 'text-sm px-4 py-2.5 rounded-[4px] gap-2 min-h-[44px] sm:min-h-[40px]',
      lg: isSquareIconButton
        ? 'h-12 w-12 p-0 rounded-[4px] min-h-[48px] min-w-[48px]'
        : 'text-base px-6 py-3.5 rounded-[4px] gap-2.5 min-h-[48px]',
      icon: 'h-9 w-9 p-0 rounded-[4px] min-h-[36px] min-w-[36px]',
    };

    const variantStyles = {
      primary:
        'bg-gradient-to-r from-[#5B3BFF] to-[#7452FF] hover:from-[#5031F2] hover:to-[#6946FA] text-white shadow-sm shadow-violet-600/25 focus:ring-violet-500 border border-violet-500/30',
      secondary:
        'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300 dark:bg-[#141724] dark:hover:bg-[#1a1e30] dark:text-slate-100 dark:border-white/[0.08] hover:border-violet-500/30 focus:ring-slate-500 border',
      outline:
        'border border-slate-300 text-slate-700 hover:border-violet-500/40 hover:bg-violet-600/10 dark:border-white/[0.12] dark:text-slate-200 focus:ring-violet-500 bg-transparent',
      danger:
        'bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white shadow-sm shadow-rose-600/20 focus:ring-rose-500 border border-rose-400/30',
      ghost:
        'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.06] focus:ring-violet-500 bg-transparent',
      glass:
        'bg-white/90 hover:bg-slate-100/90 text-slate-800 border border-slate-200 shadow-sm backdrop-blur-md dark:bg-[#0F1118]/80 dark:hover:bg-[#161924]/90 dark:text-white dark:border-white/[0.1] hover:border-violet-500/40',
      heroPrimary:
        'bg-white hover:bg-white/95 text-[#5B3BFF] font-semibold shadow-sm border border-white/80 focus:ring-white',
      heroGlass:
        'bg-[#0F1118]/30 hover:bg-[#0F1118]/45 text-white font-medium border border-white/20 backdrop-blur-sm focus:ring-white/60',
    };

    const hasChildren = children !== undefined && children !== null && children !== false;

    return (
      <button
        ref={ref}
        className={cn(baseStyles, sizeStyles[size], variantStyles[variant], className)}
        disabled={disabled || isLoading}
        {...props}
      >
        {isLoading ? (
          <Loader2 className="w-4 h-4 animate-spin text-current shrink-0" aria-hidden="true" />
        ) : (
          leftIcon && (
            <span className="inline-flex items-center justify-center shrink-0" aria-hidden="true">
              {leftIcon}
            </span>
          )
        )}
        {hasChildren && (
          <span className="inline-flex flex-row items-center justify-center gap-1.5 leading-none">
            {children}
          </span>
        )}
        {!isLoading && rightIcon && (
          <span className="inline-flex items-center justify-center shrink-0" aria-hidden="true">
            {rightIcon}
          </span>
        )}
      </button>
    );
  }
);

Button.displayName = 'Button';
