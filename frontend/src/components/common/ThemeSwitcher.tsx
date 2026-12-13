import React, { useState, useRef, useEffect } from 'react';
import { useTheme, ThemePreference } from '../../context/ThemeContext.tsx';
import { Sun, Moon, Monitor, Check } from 'lucide-react';
import { cn } from '../../utils/formatters.ts';

interface ThemeSwitcherProps {
  className?: string;
  variant?: 'segmented' | 'dropdown';
}

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = ({
  className,
  variant = 'segmented',
}) => {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const options: { id: ThemePreference; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'light', label: 'Light', icon: Sun },
    { id: 'system', label: 'System', icon: Monitor },
    { id: 'dark', label: 'Dark', icon: Moon },
  ];

  if (variant === 'segmented') {
    return (
      <div
        role="group"
        aria-label="Theme selection"
        className={cn(
          'flex items-center p-0.5 rounded-[4px] bg-slate-100 border-slate-200 dark:bg-[#0F1118] dark:border-white/[0.08] border transition-colors',
          className
        )}
      >
        {options.map((opt) => {
          const Icon = opt.icon;
          const isSelected = theme === opt.id;

          return (
            <button
              key={opt.id}
              type="button"
              id={`theme-btn-${opt.id}`}
              data-testid={`theme-btn-${opt.id}`}
              onClick={() => setTheme(opt.id)}
              aria-label={`${opt.label} theme`}
              aria-pressed={isSelected}
              title={
                opt.id === 'system'
                  ? `System mode (Currently: ${resolvedTheme})`
                  : `${opt.label} theme`
              }
              className={cn(
                'relative flex items-center justify-center p-1.5 rounded-[4px] text-xs font-medium transition-all duration-150 cursor-pointer min-h-[32px] min-w-[32px]',
                isSelected
                  ? 'bg-[#5B3BFF] text-white shadow-xs shadow-violet-600/30'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05]'
              )}
            >
              <Icon className="w-4 h-4" />
              <span className="sr-only">{opt.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  // Dropdown variant for compact header & mobile spaces
  const isDarkResolved = resolvedTheme === 'dark';

  return (
    <div ref={dropdownRef} className={cn('relative', className)}>
      <button
        type="button"
        id="theme-dropdown-toggle"
        data-testid="theme-dropdown-toggle"
        onClick={() => setIsOpen(!isOpen)}
        aria-label="Select color theme"
        aria-expanded={isOpen}
        title={`Theme: ${theme === 'system' ? `System (${resolvedTheme})` : theme}`}
        className="flex items-center justify-center w-9 h-9 rounded-[4px] bg-[#F4F5F8] hover:bg-slate-200/75 border border-slate-200/80 text-slate-900 dark:bg-[#141724] dark:border-white/[0.08] dark:text-slate-200 dark:hover:text-white dark:hover:bg-[#1C2032] transition-colors cursor-pointer shrink-0"
      >
        {isDarkResolved ? (
          <Sun className="w-[17px] h-[17px] text-amber-400" />
        ) : (
          <Moon className="w-[17px] h-[17px] fill-current" />
        )}
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-40 rounded-[4px] bg-white border border-slate-200 dark:bg-[#0F1118] dark:border-white/[0.1] shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-150">
          <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Appearance
          </p>
          <div className="space-y-0.5">
            {options.map((opt) => {
              const Icon = opt.icon;
              const isSelected = theme === opt.id;

              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`theme-opt-${opt.id}`}
                  data-testid={`theme-opt-${opt.id}`}
                  onClick={() => {
                    setTheme(opt.id);
                    setIsOpen(false);
                  }}
                  className={cn(
                    'w-full flex items-center justify-between px-2.5 py-2 rounded-[4px] text-xs font-medium transition-colors cursor-pointer text-left',
                    isSelected
                      ? 'bg-violet-50 text-violet-700 font-semibold dark:bg-violet-600/15 dark:text-violet-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.05]'
                  )}
                >
                  <div className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
