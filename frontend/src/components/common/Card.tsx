import React from 'react';
import { cn } from '../../utils/formatters.ts';

export type CardVariant =
  | 'default'
  | 'elevated'
  | 'subtle'
  | 'interactive'
  | 'error'
  | 'warning'
  | 'dashed'
  | 'skeleton';

export type CardPadding = 'none' | 'sm' | 'md' | 'lg';
export type CardRadius = 'xl' | '2xl' | '3xl';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  padding?: CardPadding;
  radius?: CardRadius;
  disabled?: boolean;
}

const variantClasses: Record<CardVariant, string> = {
  default: 'surface-card',
  elevated: 'surface-card-elevated',
  subtle: 'surface-card-subtle',
  interactive: 'surface-card-interactive',
  error:
    'bg-rose-50 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-500/25 shadow-sm',
  warning:
    'bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-500/25 shadow-sm',
  dashed:
    'bg-white dark:bg-[#0F1118] border border-dashed border-slate-300 dark:border-white/[0.12]',
  skeleton: 'surface-card animate-pulse',
};

const paddingClasses: Record<CardPadding, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

const radiusClasses: Record<CardRadius, string> = {
  xl: 'rounded-[4px]',
  '2xl': 'rounded-[4px]',
  '3xl': 'rounded-[4px]',
};

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  (
    {
      variant = 'default',
      padding = 'md',
      radius = '2xl',
      disabled = false,
      className,
      children,
      ...props
    },
    ref
  ) => {
    return (
      <div
        ref={ref}
        aria-disabled={disabled || undefined}
        className={cn(
          variantClasses[variant],
          paddingClasses[padding],
          radiusClasses[radius],
          disabled &&
            'bg-slate-50/95 dark:bg-[#0B0D14] border-slate-200/80 dark:border-white/[0.06] opacity-80 select-none',
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

Card.displayName = 'Card';

export const CardHeader: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...props
}) => (
  <div
    className={cn('flex items-start justify-between gap-3 mb-4', className)}
    {...props}
  />
);

export const CardTitle: React.FC<React.HTMLAttributes<HTMLHeadingElement>> = ({
  className,
  ...props
}) => (
  <h3
    className={cn(
      'text-base font-semibold tracking-tight text-slate-900 dark:text-white',
      className
    )}
    {...props}
  />
);

export const CardDescription: React.FC<React.HTMLAttributes<HTMLParagraphElement>> = ({
  className,
  ...props
}) => (
  <p
    className={cn('text-xs text-slate-500 dark:text-slate-400 mt-0.5', className)}
    {...props}
  />
);

export const CardContent: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...props
}) => <div className={cn('', className)} {...props} />;

export const CardFooter: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...props
}) => (
  <div
    className={cn(
      'mt-4 pt-3.5 border-t border-slate-200/80 dark:border-white/[0.06] flex items-center justify-between gap-2',
      className
    )}
    {...props}
  />
);
