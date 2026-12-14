import React from 'react';
import { Sidebar, NavView } from './Sidebar.tsx';
import { Header } from './Header.tsx';
import { MobileNav } from './MobileNav.tsx';
import { TransactionType } from '../../types/index.ts';

interface MainLayoutProps {
  currentView: NavView;
  currentViewTitle: string;
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  onCloseSidebar: () => void;
  onOpenSidebar: () => void;
  onSelectView: (view: NavView) => void;
  onOpenNewTransaction: (defaultType?: TransactionType) => void;
  children: React.ReactNode;
}

export const MainLayout: React.FC<MainLayoutProps> = ({
  currentView,
  currentViewTitle,
  isSidebarOpen,
  onToggleSidebar,
  onCloseSidebar,
  onOpenSidebar,
  onSelectView,
  onOpenNewTransaction,
  children,
}) => {
  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full bg-white dark:bg-[#07080D] text-slate-900 dark:text-slate-100 flex overflow-hidden">
      {/* Sidebar Navigation */}
      <Sidebar
        currentView={currentView}
        onSelectView={onSelectView}
        isOpen={isSidebarOpen}
        onClose={onCloseSidebar}
      />

      {/* Main App Canvas */}
      <div className="flex-1 flex flex-col min-w-0 h-[100dvh] max-h-[100dvh] overflow-hidden">
        {/* Top Header */}
        <Header
          onToggleSidebar={onToggleSidebar}
          onOpenNewTransaction={onOpenNewTransaction}
          currentViewTitle={currentViewTitle}
        />

        {/* Scrollable View Area */}
        <main
          id="main-scroll-container"
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8 bg-white dark:bg-[#07080D]/60 dark:bg-obsidian-gradient"
        >
          <div className="max-w-7xl mx-auto">{children}</div>
        </main>

        {/* Bottom Bar for Mobile Devices */}
        <MobileNav
          currentView={currentView}
          onSelectView={onSelectView}
          onOpenMoreMenu={onOpenSidebar}
        />
      </div>
    </div>
  );
};
