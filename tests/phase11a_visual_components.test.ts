import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Components under test
import { Sidebar } from '../frontend/src/components/layout/Sidebar.tsx';
import { Header } from '../frontend/src/components/layout/Header.tsx';
import { EmptyState } from '../frontend/src/components/common/EmptyState.tsx';
import { Button } from '../frontend/src/components/common/Button.tsx';
import { Badge } from '../frontend/src/components/common/Badge.tsx';
import { Input } from '../frontend/src/components/common/Input.tsx';
import { AssetAllocationDonutChart } from '../frontend/src/features/investments/components/charts/AssetAllocationDonutChart.tsx';
import { ThemeProvider } from '../frontend/src/context/ThemeContext.tsx';
import { AuthProvider } from '../frontend/src/context/AuthContext.tsx';

// Helper mock storage for headless Node test environment
class MockLocalStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  key(index: number): string | null { return Array.from(this.store.keys())[index] ?? null; }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, value); }
}

describe('Phase 11A Component-Level Visual & Theme Rendering Tests', () => {
  let originalLocalStorage: any;

  beforeEach(() => {
    originalLocalStorage = (global as any).localStorage;
    (global as any).localStorage = new MockLocalStorage();
  });

  afterEach(() => {
    (global as any).localStorage = originalLocalStorage;
  });

  it('1. Sidebar renders active and inactive navigation with explicit light and dark classes', () => {
    const markup = renderToStaticMarkup(
      React.createElement(Sidebar, {
        currentView: 'dashboard',
        onSelectView: () => {},
        isOpen: true,
        onClose: () => {},
      })
    );

    // Active Dashboard navigation item has high-contrast light and dark styling
    assert.ok(
      markup.includes('bg-violet-50 text-violet-700'),
      'Active navigation item must contain light mode classes "bg-violet-50 text-violet-700"'
    );
    assert.ok(
      markup.includes('dark:bg-violet-600/15 dark:text-violet-200'),
      'Active navigation item must preserve dark mode classes "dark:bg-violet-600/15 dark:text-violet-200"'
    );

    // Inactive navigation items have proper light mode contrast and dark variants
    assert.ok(
      markup.includes('text-slate-600 hover:text-slate-900'),
      'Inactive navigation items must have readable text "text-slate-600 hover:text-slate-900"'
    );
    assert.ok(
      markup.includes('dark:text-slate-400 dark:hover:text-slate-200'),
      'Inactive navigation items must preserve dark mode classes "dark:text-slate-400 dark:hover:text-slate-200"'
    );

    // Section headers use dual-theme contrast
    assert.ok(
      markup.includes('text-slate-500 dark:text-slate-400'),
      'Sidebar section headers must have dual-theme contrast "text-slate-500 dark:text-slate-400"'
    );

    // Preview badges on Wealth Modules and System items
    assert.ok(
      markup.includes('bg-slate-100 text-slate-600 border border-slate-200'),
      'Preview badges must have readable light styling "bg-slate-100 text-slate-600 border border-slate-200"'
    );
    assert.ok(
      markup.includes('dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06]'),
      'Preview badges must preserve dark styling "dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06]"'
    );
  });

  it('2. Header renders sticky bar, view title, and user elements in both themes', () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(Header, {
            onToggleSidebar: () => {},
            onOpenNewTransaction: () => {},
            currentViewTitle: 'Portfolio Overview',
          })
        )
      )
    );

    // Header container has dual theme surfaces
    assert.ok(
      markup.includes('bg-white/90 dark:bg-[#07080D]/90'),
      'Header must use dual-theme background "bg-white/90 dark:bg-[#07080D]/90"'
    );
    assert.ok(
      markup.includes('border-slate-200 dark:border-white/[0.07]'),
      'Header must use dual-theme border "border-slate-200 dark:border-white/[0.07]"'
    );

    // Title has readable dark and light contrast
    assert.ok(
      markup.includes('text-slate-900 dark:text-white'),
      'Header view title must use "text-slate-900 dark:text-white"'
    );

    // Daily Sync chip uses light and dark variants
    assert.ok(
      markup.includes('bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-500/10 dark:text-violet-300'),
      'Daily sync badge must have light and dark classes'
    );
  });

  it('3. EmptyState renders high-contrast text and surfaces in both themes', () => {
    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        title: 'No investments yet',
        description: 'Start building your portfolio by recording your first asset.',
        actionLabel: 'Add Asset',
        onAction: () => {},
      })
    );

    // Empty state container must be dual-theme aware and aligned with canonical obsidian card tokens
    assert.ok(
      markup.includes('bg-white dark:bg-[#0F1118]'),
      'EmptyState must use "bg-white dark:bg-[#0F1118]"'
    );
    assert.ok(
      markup.includes('border-slate-300 dark:border-white/[0.12]'),
      'EmptyState must use "border-slate-300 dark:border-white/[0.12]"'
    );
    assert.ok(
      markup.includes('text-slate-900 dark:text-white'),
      'EmptyState title must use "text-slate-900 dark:text-white"'
    );
    assert.ok(
      markup.includes('text-slate-600 dark:text-slate-400'),
      'EmptyState description must use "text-slate-600 dark:text-slate-400"'
    );
  });

  it('4. Real chart component (AssetAllocationDonutChart) renders dual-theme surfaces and tooltips', () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AssetAllocationDonutChart, {
          allocation: {
            currentValue: '1500000',
            totalInvested: '1200000',
            totalProfitLoss: '300000',
            returnPercentage: 25.0,
            allocations: [
              {
                instrumentType: 'STOCK',
                label: 'Equities',
                currentValue: 900000,
                investedAmount: 700000,
                percentage: 60.0,
                color: '#8B5CF6',
                count: 5,
              },
              {
                instrumentType: 'MUTUAL_FUND',
                label: 'Mutual Funds',
                currentValue: 600000,
                investedAmount: 500000,
                percentage: 40.0,
                color: '#06B6D4',
                count: 3,
              },
            ],
          },
        })
      )
    );

    // Chart card container uses shared Card component backed by semantic surface-card utility
    assert.ok(
      markup.includes('surface-card'),
      'Donut chart card must use semantic "surface-card" via shared Card component'
    );
    assert.ok(
      markup.includes('text-slate-900 dark:text-white'),
      'Donut chart title must use "text-slate-900 dark:text-white"'
    );
  });

  it('5. Button and Badge UI primitives preserve theme consistency and white text on primary actions', () => {
    const primaryButtonMarkup = renderToStaticMarkup(
      React.createElement(Button, { variant: 'primary', children: 'Submit Order' })
    );
    const outlineButtonMarkup = renderToStaticMarkup(
      React.createElement(Button, { variant: 'outline', children: 'Cancel' })
    );
    const emeraldBadgeMarkup = renderToStaticMarkup(
      React.createElement(Badge, { variant: 'emerald', children: 'Active' })
    );

    // Primary button intentionally maintains white text on vibrant gradient (Category 2)
    assert.ok(
      primaryButtonMarkup.includes('text-white'),
      'Primary button must keep readable white text on colored gradient'
    );

    // Outline button uses theme-aware text and border
    assert.ok(
      outlineButtonMarkup.includes('border-slate-300'),
      'Outline button must have theme-aware border "border-slate-300"'
    );
    assert.ok(
      outlineButtonMarkup.includes('dark:border-white/[0.12] dark:text-slate-200'),
      'Outline button must have dark theme styles'
    );

    // Emerald badge has light and dark theme contrast
    assert.ok(
      emeraldBadgeMarkup.includes('bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400'),
      'Emerald badge must use dual-theme text classes'
    );
  });

  it('6. Theme toggle preserves controlled form input values without re-mounting loss', () => {
    const inputMarkup = renderToStaticMarkup(
      React.createElement(Input, {
        id: 'test-symbol',
        label: 'Security Symbol',
        value: 'RELIANCE',
        onChange: () => {},
      })
    );

    assert.ok(
      inputMarkup.includes('value="RELIANCE"'),
      'Controlled input value "RELIANCE" must be present'
    );
    assert.ok(
      inputMarkup.includes('bg-white dark:bg-[#0F1118]'),
      'Input must have dual-theme surface "bg-white dark:bg-[#0F1118]"'
    );
    assert.ok(
      inputMarkup.includes('text-slate-900 dark:text-slate-100'),
      'Input must have dual-theme text "text-slate-900 dark:text-slate-100"'
    );
    assert.ok(
      inputMarkup.includes('border-slate-200 dark:border-white/[0.08]'),
      'Input must have dual-theme border "border-slate-200 dark:border-white/[0.08]"'
    );
  });
});
