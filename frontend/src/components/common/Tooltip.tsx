import React, { useState, useId } from 'react';
import { Info } from 'lucide-react';

export interface TooltipProps {
  content: React.ReactNode;
  children?: React.ReactNode;
  label?: string;
  align?: 'center' | 'left' | 'right';
  position?: 'top' | 'bottom';
  className?: string;
}

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  label = 'More information',
  align = 'center',
  position = 'top',
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const tooltipId = useId();

  const getAlignmentClasses = () => {
    switch (align) {
      case 'left':
        return 'left-0';
      case 'right':
        return 'right-0';
      case 'center':
      default:
        return 'left-1/2 -translate-x-1/2';
    }
  };

  const getPositionClasses = () => {
    switch (position) {
      case 'bottom':
        return 'top-full mt-2';
      case 'top':
      default:
        return 'bottom-full mb-2';
    }
  };

  const getArrowClasses = () => {
    const vertical =
      position === 'bottom'
        ? 'bottom-full -mb-1 border-b-white dark:border-b-[#151824]'
        : 'top-full -mt-1 border-t-white dark:border-t-[#151824]';
    switch (align) {
      case 'left':
        return `${vertical} left-3`;
      case 'right':
        return `${vertical} right-3`;
      case 'center':
      default:
        return `${vertical} left-1/2 -translate-x-1/2`;
    }
  };

  return (
    <span className={`relative inline-flex items-center ${className}`}>
      {children ? (
        <span
          tabIndex={0}
          role="button"
          aria-describedby={tooltipId}
          aria-label={label}
          onMouseEnter={() => setIsOpen(true)}
          onMouseLeave={() => setIsOpen(false)}
          onFocus={() => setIsOpen(true)}
          onBlur={() => setIsOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsOpen(false);
          }}
          className="inline-flex items-center cursor-help focus:outline-none focus:ring-2 focus:ring-violet-500/50 rounded"
        >
          {children}
        </span>
      ) : (
        <button
          type="button"
          aria-describedby={tooltipId}
          aria-label={label}
          onClick={(e) => {
            e.stopPropagation();
            setIsOpen((prev) => !prev);
          }}
          onMouseEnter={() => setIsOpen(true)}
          onMouseLeave={() => setIsOpen(false)}
          onFocus={() => setIsOpen(true)}
          onBlur={() => setIsOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsOpen(false);
          }}
          className="p-0.5 text-slate-500 hover:text-slate-900 focus:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 dark:focus:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/50 rounded-[4px] transition-colors cursor-help inline-flex items-center justify-center min-h-[20px] min-w-[20px]"
        >
          <Info className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="sr-only">{label}</span>
        </button>
      )}

      {/* Accessible Tooltip Flyout */}
      <span
        id={tooltipId}
        role="tooltip"
        aria-hidden={!isOpen}
        className={`absolute ${getPositionClasses()} ${getAlignmentClasses()} z-50 w-max max-w-[240px] sm:max-w-[280px] p-2.5 rounded-[4px] bg-white border border-slate-200 text-[11px] font-normal leading-relaxed text-slate-700 shadow-lg shadow-slate-900/10 dark:bg-[#151824] dark:border-white/[0.12] dark:text-slate-200 dark:shadow-2xl dark:shadow-black/60 pointer-events-none transition-all duration-150 text-left ${
          isOpen ? 'opacity-100 scale-100 visible' : 'opacity-0 scale-95 invisible'
        }`}
      >
        {content}
        <span className={`absolute border-4 border-transparent ${getArrowClasses()}`} aria-hidden="true" />
      </span>
    </span>
  );
};
