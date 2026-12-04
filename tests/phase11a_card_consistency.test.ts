import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '../frontend/src/components/common/Card.tsx';
import { Button } from '../frontend/src/components/common/Button.tsx';
import { Badge } from '../frontend/src/components/common/Badge.tsx';
import { Tooltip } from '../frontend/src/components/common/Tooltip.tsx';
import { EmptyState } from '../frontend/src/components/common/EmptyState.tsx';
import { Input } from '../frontend/src/components/common/Input.tsx';
import { Select } from '../frontend/src/components/common/Select.tsx';
import { Modal } from '../frontend/src/components/common/Modal.tsx';
import { ConfirmationModal } from '../frontend/src/components/common/ConfirmationModal.tsx';
import { AssetAllocationDonutChart } from '../frontend/src/features/investments/components/charts/AssetAllocationDonutChart.tsx';
import { AuthScreen } from '../frontend/src/features/auth/pages/AuthScreen.tsx';
import { FutureModulePlaceholder } from '../frontend/src/features/future/pages/FutureModulePlaceholder.tsx';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import { AuthProvider } from '../frontend/src/context/AuthContext.tsx';
import { ThemeProvider } from '../frontend/src/context/ThemeContext.tsx';

class MockLocalStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function walkTsxFiles(dir: string): string[] {
  let results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walkTsxFiles(fullPath));
    } else if (fullPath.endsWith('.tsx')) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Phase 11A: Final Card UI & Theme Consistency Suite', () => {
  let originalLocalStorage: any;

  beforeEach(() => {
    originalLocalStorage = (global as any).localStorage;
    (global as any).localStorage = new MockLocalStorage();
  });

  afterEach(() => {
    (global as any).localStorage = originalLocalStorage;
  });

  it('1. Card primitive renders consistent Light & Dark surfaces across all variants and disabled state', () => {
    const defaultCard = renderToStaticMarkup(
      React.createElement(
        Card,
        null,
        React.createElement(
          CardHeader,
          null,
          React.createElement(CardTitle, null, 'Portfolio Value'),
          React.createElement(CardDescription, null, 'Updated daily')
        ),
        React.createElement(CardContent, null, '₹12,50,000'),
        React.createElement(CardFooter, null, 'Synced')
      )
    );
    assert.ok(defaultCard.includes('surface-card'));
    assert.ok(defaultCard.includes('text-slate-900 dark:text-white'));
    assert.ok(defaultCard.includes('text-slate-500 dark:text-slate-400'));

    const elevatedCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'elevated' }, 'Elevated')
    );
    assert.ok(elevatedCard.includes('surface-card-elevated'));

    const subtleCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'subtle' }, 'Subtle')
    );
    assert.ok(subtleCard.includes('surface-card-subtle'));

    const interactiveCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'interactive' }, 'Interactive')
    );
    assert.ok(interactiveCard.includes('surface-card-interactive'));

    const errorCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'error' }, 'Error')
    );
    assert.ok(errorCard.includes('bg-rose-50 dark:bg-rose-950/25'));
    assert.ok(errorCard.includes('border-rose-200 dark:border-rose-500/25'));

    const warningCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'warning' }, 'Warning')
    );
    assert.ok(warningCard.includes('bg-amber-50 dark:bg-amber-950/20'));

    const disabledCard = renderToStaticMarkup(
      React.createElement(Card, { disabled: true }, 'Archived Account')
    );
    assert.ok(disabledCard.includes('aria-disabled="true"'));
    assert.ok(disabledCard.includes('bg-slate-50/95 dark:bg-[#0B0D14]'));
    assert.ok(disabledCard.includes('opacity-80'));

    const skeletonCard = renderToStaticMarkup(
      React.createElement(Card, { variant: 'skeleton', padding: 'none', className: 'h-28' })
    );
    assert.ok(skeletonCard.includes('surface-card'));
    assert.ok(skeletonCard.includes('animate-pulse'));
  });

  it('2. Tooltip renders dual-theme flyout, readable trigger, and matching Light/Dark arrow', () => {
    const topTooltip = renderToStaticMarkup(
      React.createElement(Tooltip, {
        content: 'Realized + Unrealized P&L',
        label: 'Capital P&L info',
        position: 'top',
      })
    );

    assert.ok(
      topTooltip.includes('bg-white border border-slate-200') &&
        topTooltip.includes('dark:bg-[#151824] dark:border-white/[0.12]'),
      'Tooltip flyout must have clean Light white surface and Dark elevated surface'
    );
    assert.ok(
      topTooltip.includes('border-t-white dark:border-t-[#151824]'),
      'Top tooltip arrow must adapt to both Light and Dark surfaces'
    );
    assert.ok(
      !/(?<!dark:)border-t-\[#151824\]/.test(topTooltip) && !topTooltip.includes('bg-slate-900'),
      'Tooltip must not contain hardcoded dark-only arrow or bg-slate-900'
    );

    const bottomTooltip = renderToStaticMarkup(
      React.createElement(Tooltip, {
        content: 'Bottom tip',
        position: 'bottom',
      })
    );
    assert.ok(bottomTooltip.includes('border-b-white dark:border-b-[#151824]'));
  });

  it('3. Input, Select, Badge, Button, Modal, and ConfirmationModal handle error, disabled, and theme states', () => {
    const inputMarkup = renderToStaticMarkup(
      React.createElement(Input, {
        label: 'Amount',
        error: 'Amount is required',
        disabled: true,
      })
    );
    assert.ok(inputMarkup.includes('aria-invalid="true"'));
    assert.ok(inputMarkup.includes('text-rose-600 dark:text-rose-400'));
    assert.ok(inputMarkup.includes('disabled:bg-slate-100'));
    assert.ok(inputMarkup.includes('dark:disabled:bg-[#141724]'));

    const selectMarkup = renderToStaticMarkup(
      React.createElement(Select, {
        label: 'Currency',
        error: 'Invalid selection',
        disabled: true,
        options: [{ value: 'INR', label: 'INR' }],
      })
    );
    assert.ok(selectMarkup.includes('aria-invalid="true"'));
    assert.ok(selectMarkup.includes('text-rose-600 dark:text-rose-400'));
    assert.ok(selectMarkup.includes('disabled:bg-slate-100'));

    const badgeMarkup = renderToStaticMarkup(
      React.createElement(Badge, { variant: 'violet', title: 'Synced daily', children: 'Daily Sync' })
    );
    assert.ok(badgeMarkup.includes('title="Synced daily"'), 'Badge must forward title attribute');

    const secondaryBtn = renderToStaticMarkup(
      React.createElement(Button, { variant: 'secondary', disabled: true, children: 'Save' })
    );
    assert.ok(secondaryBtn.includes('bg-slate-100'));
    assert.ok(secondaryBtn.includes('dark:bg-[#141724]'));
    assert.ok(secondaryBtn.includes('disabled:opacity-40'));

    const modalMarkup = renderToStaticMarkup(
      React.createElement(Modal, {
        isOpen: true,
        onClose: () => {},
        title: 'Edit Account',
        description: 'Update account details',
        children: React.createElement('div', null, 'Body'),
      })
    );
    assert.ok(modalMarkup.includes('bg-slate-900/45 dark:bg-black/75'));
    assert.ok(modalMarkup.includes('bg-white dark:bg-[#0F1118]'));

    const confirmMarkup = renderToStaticMarkup(
      React.createElement(ConfirmationModal, {
        isOpen: true,
        onClose: () => {},
        onConfirm: () => {},
        title: 'Archive Asset?',
        message: 'Confirm archival',
        actionType: 'ARCHIVE',
      })
    );
    assert.ok(confirmMarkup.includes('text-amber-600 dark:text-amber-400'));
  });

  it('4. AssetAllocationDonutChart renders loading, error, empty, and populated states with theme consistency', () => {
    const loadingMarkup = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AssetAllocationDonutChart, {
          allocation: null,
          isLoading: true,
        })
      )
    );
    assert.ok(loadingMarkup.includes('surface-card'));
    assert.ok(loadingMarkup.includes('Calculating allocation distribution...'));

    const errorMarkup = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AssetAllocationDonutChart, {
          allocation: null,
          error: 'Market valuation service unavailable',
          onRetry: () => {},
        })
      )
    );
    assert.ok(errorMarkup.includes('bg-rose-50 dark:bg-rose-950/25'));
    assert.ok(errorMarkup.includes('text-rose-700 dark:text-rose-300'));

    const emptyMarkup = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AssetAllocationDonutChart, {
          allocation: {
            currentValue: '0',
            totalInvested: '0',
            totalProfitLoss: '0',
            returnPercentage: 0,
            allocations: [],
          },
        })
      )
    );
    assert.ok(emptyMarkup.includes('No investment allocation yet'));
    assert.ok(emptyMarkup.includes('bg-slate-50 dark:bg-white/[0.01]'));
  });

  it('5. AuthScreen, EmptyState, and FutureModulePlaceholder render canonical Light & Dark card surfaces', () => {
    const authMarkup = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(AuthProvider, null, React.createElement(AuthScreen))
      )
    );
    assert.ok(authMarkup.includes('bg-slate-50 dark:bg-[#07080D]'));
    assert.ok(authMarkup.includes('bg-white dark:bg-[#0F1118]'));
    assert.ok(!authMarkup.includes('dark:bg-slate-900'));
    assert.ok(!authMarkup.includes('dark:bg-slate-950'));

    const emptyMarkup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        title: 'Nothing here',
        description: 'Add a record to begin.',
      })
    );
    assert.ok(emptyMarkup.includes('bg-white dark:bg-[#0F1118]'));
    assert.ok(emptyMarkup.includes('border-slate-300 dark:border-white/[0.12]'));

    const futureMarkup = renderToStaticMarkup(
      React.createElement(FutureModulePlaceholder, {
        view: 'insurance',
        onNavigateToDashboard: () => {},
      })
    );
    assert.ok(futureMarkup.includes('text-cyan-600 dark:text-cyan-400'));
    assert.ok(futureMarkup.includes('bg-white dark:bg-[#0F1118]'));
  });

  it('6. Global stylesheet defines complete semantic tokens and removes brittle Tailwind class override patches', () => {
    const cssPath = path.resolve(process.cwd(), 'frontend/src/styles/index.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    const requiredTokens = [
      '--bg-app:',
      '--bg-card:',
      '--bg-card-elevated:',
      '--bg-card-subtle:',
      '--bg-card-hover:',
      '--bg-input:',
      '--bg-tooltip:',
      '--text-primary:',
      '--text-secondary:',
      '--text-muted:',
      '--border-default:',
      '--border-subtle:',
      '--border-input:',
      '--shadow-card:',
      '--chart-tooltip-bg:',
      '--chart-tooltip-border:',
    ];

    for (const token of requiredTokens) {
      const occurrences = css.split(token).length - 1;
      assert.ok(
        occurrences >= 2,
        `Semantic token ${token} must be defined in both Dark and Light theme blocks (found ${occurrences})`
      );
    }

    // Verify brittle class-hijacking overrides were removed
    assert.ok(
      !css.includes('[data-theme="light"] .bg-slate-900'),
      'index.css must not rely on brittle [data-theme="light"] .bg-slate-900 override patches'
    );
    assert.ok(
      !css.includes('[data-theme="light"] .text-slate-100'),
      'index.css must not rely on brittle [data-theme="light"] .text-slate-100 override patches'
    );
    assert.ok(
      !css.includes('.border-slate-850'),
      'index.css must not contain invalid border-slate-850 override patches'
    );

    // Verify semantic surface classes are layered in @layer components so utility overrides win cleanly
    assert.ok(
      css.includes('@layer components'),
      'index.css must wrap semantic surface classes in @layer components'
    );
    for (const surfaceClass of [
      '.surface-card',
      '.surface-card-elevated',
      '.surface-card-subtle',
      '.surface-card-interactive',
      '.surface-tooltip',
    ]) {
      assert.ok(
        css.includes(surfaceClass),
        `index.css must define semantic utility class ${surfaceClass}`
      );
    }
  });

  it('7. Codebase-wide guardrail: zero fragmented dark card hexes, invalid classes, or unqualified dark-only surfaces', () => {
    const componentsDir = path.resolve(process.cwd(), 'frontend/src');
    const files = walkTsxFiles(componentsDir);
    assert.ok(files.length >= 25, `Expected at least 25 TSX component files, found ${files.length}`);

    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file);
      const content = fs.readFileSync(file, 'utf8');

      if (/dark:bg-\[#(0D1017|0D0F17|0E121B|0E121E|0B0E14|0E1017)/.test(content)) {
        violations.push(`${rel}: fragmented dark card hex`);
      }
      if (/border-slate-850/.test(content)) {
        violations.push(`${rel}: invalid Tailwind class border-slate-850`);
      }
      if (/dark:bg-slate-(900|950)/.test(content)) {
        violations.push(`${rel}: non-canonical dark:bg-slate-900/950 instead of obsidian #0F1118/#07080D`);
      }
      if (/(?<![a-z]:)\b(border-white\/\[0\.|divide-white\/\[0\.)/.test(content)) {
        violations.push(`${rel}: unqualified dark-only white border/divider`);
      }
      if (/(?<!dark:)hover:bg-white\/\[/.test(content)) {
        violations.push(`${rel}: unqualified dark-only hover:bg-white/[`);
      }
      if (/(?<![a-z]:)\b(text-rose-300|text-amber-300|text-violet-300|text-emerald-300)\b/.test(content)) {
        violations.push(`${rel}: low-contrast unqualified -300 text in Light Mode`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Card & theme consistency violations found:\n${violations.join('\n')}`
    );
  });

  it('8. Step 2 Card Design Consistency: zero semi-transparent dark cards, heavy shadow drift, muddy skeletons, or archived card conflicts', () => {
    const componentsDir = path.resolve(process.cwd(), 'frontend/src');
    const files = walkTsxFiles(componentsDir);
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file);
      const content = fs.readFileSync(file, 'utf8');

      // Toast overlay is intentionally translucent; all view cards must be opaque canonical obsidian
      if (!rel.endsWith('Toast.tsx') && /dark:bg-\[#0F1118\]\/(40|95)/.test(content)) {
        violations.push(`${rel}: semi-transparent dark card surface dark:bg-[#0F1118]/40 or /95`);
      }
      if (/bg-slate-200 dark:bg-\[#0F1118\]/.test(content)) {
        violations.push(`${rel}: muddy Light Mode skeleton card using bg-slate-200`);
      }
      if (/dark:shadow-xl\b/.test(content)) {
        violations.push(`${rel}: inconsistent heavy dark:shadow-xl instead of canonical dark card elevation`);
      }
      if (/bg-slate-100\/50 dark:bg-black\/20/.test(content)) {
        violations.push(`${rel}: conflicting archived card background classes`);
      }
    }

    // Modal summary cards must use canonical subtle surface instead of dark:bg-black/40
    const modalSummaryFiles = [
      'frontend/src/features/investments/components/HoldingDetailsModal.tsx',
      'frontend/src/features/investments/components/ChangeIdentifierModal.tsx',
      'frontend/src/features/investments/components/InvestmentTransactionModal.tsx',
    ];
    for (const rel of modalSummaryFiles) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      if (/bg-slate-50 dark:bg-black\/40/.test(content)) {
        violations.push(`${rel}: modal summary card still uses dark:bg-black/40 instead of canonical subtle token`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Step 2 card consistency violations found:\n${violations.join('\n')}`
    );
  });

  it('9. Step 2.1 Populated Card Integration: shared Card component is used for populated cards and error states across all target modules', () => {
    const sharedErrorViews = [
      'frontend/src/features/dashboard/pages/DashboardView.tsx',
      'frontend/src/features/investments/pages/InvestmentsOverview.tsx',
      'frontend/src/features/investments/pages/HoldingsView.tsx',
      'frontend/src/features/investments/pages/InvestmentAccountsView.tsx',
      'frontend/src/features/investments/pages/InvestmentAnalyticsView.tsx',
      'frontend/src/features/investments/pages/InvestmentTransactionsView.tsx',
      'frontend/src/components/common/ErrorBoundary.tsx',
    ];

    for (const rel of sharedErrorViews) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(
        content.includes('<Card variant="error"') || content.includes('variant="error"'),
        `${rel} must reuse shared <Card variant="error"> for its error state`
      );
    }

    const populatedCardViews = [
      'frontend/src/features/dashboard/pages/DashboardView.tsx',
      'frontend/src/features/dashboard/components/charts/NetWorthChart.tsx',
      'frontend/src/features/dashboard/components/charts/CashflowTrendChart.tsx',
      'frontend/src/features/dashboard/components/charts/ExpenseAllocationChart.tsx',
      'frontend/src/features/accounts/pages/AccountsView.tsx',
      'frontend/src/features/transactions/pages/TransactionsView.tsx',
      'frontend/src/features/assets/pages/AssetsView.tsx',
      'frontend/src/features/liabilities/pages/LiabilitiesView.tsx',
      'frontend/src/features/categories/pages/CategoriesView.tsx',
      'frontend/src/features/investments/pages/InvestmentsOverview.tsx',
      'frontend/src/features/investments/pages/HoldingsView.tsx',
      'frontend/src/features/investments/pages/InvestmentTransactionsView.tsx',
      'frontend/src/features/investments/pages/InvestmentAccountsView.tsx',
      'frontend/src/features/investments/pages/SIPManagementView.tsx',
      'frontend/src/features/investments/pages/InvestmentGoalsView.tsx',
      'frontend/src/features/investments/pages/InvestmentAnalyticsView.tsx',
      'frontend/src/features/investments/components/YearlyPerformanceSection.tsx',
      'frontend/src/features/investments/components/charts/AssetAllocationDonutChart.tsx',
      'frontend/src/features/investments/pages/TaxReportView.tsx',
      'frontend/src/features/notifications/components/NotificationBell.tsx',
      'frontend/src/features/settings/pages/SettingsView.tsx',
      'frontend/src/features/settings/pages/ImportExportView.tsx',
      'frontend/src/components/layout/Sidebar.tsx',
    ];

    for (const rel of populatedCardViews) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(
        /from ['"][^'"]*Card\.tsx['"]/.test(content),
        `${rel} must import shared Card component`
      );
      assert.ok(
        /<Card[\s\n]+[^>]*variant=/.test(content),
        `${rel} must render populated surfaces using shared <Card variant=...>`
      );
    }
  });
});
