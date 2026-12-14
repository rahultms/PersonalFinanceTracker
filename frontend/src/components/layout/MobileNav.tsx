import React from 'react';
import {
  LayoutDashboard,
  ArrowLeftRight,
  Landmark,
  Building2,
  MoreHorizontal,
} from 'lucide-react';
import { NavView } from './Sidebar.tsx';
import { cn } from '../../utils/formatters.ts';

interface MobileNavProps {
  currentView: NavView;
  onSelectView: (view: NavView) => void;
  onOpenMoreMenu: () => void;
}

export const MobileNav: React.FC<MobileNavProps> = ({
  currentView,
  onSelectView,
  onOpenMoreMenu,
}) => {
  const items = [
    { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
    { id: 'accounts', label: 'Accounts', icon: Landmark },
    { id: 'assets', label: 'Assets', icon: Building2 },
  ];

  const isMoreActive = ![
    'dashboard',
    'transactions',
    'accounts',
    'assets',
  ].includes(currentView);

  return (
    <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 border-t border-slate-200 dark:bg-[#07080D]/95 dark:border-white/[0.08] backdrop-blur-xl px-1.5 flex items-center justify-around gap-0.5">
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = currentView === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectView(item.id as NavView)}
            className={cn(
              'flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-[4px] transition-all cursor-pointer',
              isActive ? 'text-violet-600 dark:text-violet-400 font-semibold' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            )}
          >
            <Icon className="w-5 h-5 shrink-0" />
            <span className="text-[10px] font-medium tracking-tight truncate max-w-full">{item.label}</span>
          </button>
        );
      })}

      <button
        type="button"
        onClick={onOpenMoreMenu}
        className={cn(
          'flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded-[4px] transition-all cursor-pointer',
          isMoreActive ? 'text-violet-600 dark:text-violet-400 font-semibold' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
        )}
      >
        <MoreHorizontal className="w-5 h-5 shrink-0" />
        <span className="text-[10px] font-medium tracking-tight truncate max-w-full">More</span>
      </button>
    </nav>
  );
};
