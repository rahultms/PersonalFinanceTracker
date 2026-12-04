import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Calendar, AlertCircle, Clock } from 'lucide-react';
import { EmptyState } from '../frontend/src/components/common/EmptyState.tsx';

describe('EmptyState Component Compatibility & ForwardRef Rendering', () => {
  it('renders successfully with a Lucide forwardRef icon component (icon={Calendar}) without runtime error', () => {
    // This previously threw "Objects are not valid as a React child (found: object with keys {$$typeof, render})"
    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: Calendar,
        title: 'No investment activity in this period',
        description: 'No holdings or transactions found for year 2024 matching the current filters.',
      })
    );

    assert.ok(markup, 'Markup must be generated');
    assert.match(markup, /No investment activity in this period/);
    assert.match(markup, /No holdings or transactions found for year 2024/);
    // Lucide Calendar icon creates an SVG element
    assert.match(markup, /<svg[^>]*class="[^"]*w-6 h-6[^"]*"[^>]*>/);
    assert.match(markup, /lucide-calendar/);
  });

  it('renders successfully with an already-created React element (icon={<Calendar ... />})', () => {
    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: React.createElement(Calendar, { className: 'w-8 h-8 text-indigo-400' }),
        title: 'Custom Element Title',
        description: 'Custom Element Description',
      })
    );

    assert.ok(markup);
    assert.match(markup, /Custom Element Title/);
    assert.match(markup, /Custom Element Description/);
    assert.match(markup, /text-indigo-400/);
  });

  it('renders successfully with a standard functional component type', () => {
    const CustomIcon: React.FC<{ className?: string }> = ({ className }) =>
      React.createElement('span', { className, id: 'test-custom-icon' }, '★');

    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: CustomIcon,
        title: 'Function Component Title',
        description: 'Function Component Description',
      })
    );

    assert.ok(markup);
    assert.match(markup, /id="test-custom-icon"/);
    assert.match(markup, /★/);
  });

  it('renders successfully with a React.memo wrapped component', () => {
    const MemoIcon = React.memo(AlertCircle);

    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: MemoIcon,
        title: 'Memo Component Title',
        description: 'Memo Component Description',
      })
    );

    assert.ok(markup);
    assert.match(markup, /Memo Component Title/);
    assert.match(markup, /lucide-circle-alert/);
  });

  it('safely ignores arbitrary non-component objects without crashing React children rendering', () => {
    const arbitraryObj = { someRandomData: 123, label: 'not a component' } as any;

    const markup = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: arbitraryObj,
        title: 'Safe Object Title',
        description: 'Arbitrary objects are ignored and do not crash the view.',
      })
    );

    assert.ok(markup);
    assert.match(markup, /Safe Object Title/);
    assert.match(markup, /Arbitrary objects are ignored/);
  });

  it('renders action buttons and labels correctly when provided', () => {
    const markupWithButton = renderToStaticMarkup(
      React.createElement(EmptyState, {
        icon: Clock,
        title: 'Empty Ledger',
        description: 'Record your first transaction.',
        actionLabel: 'Record Transaction',
        onAction: () => {},
      })
    );

    assert.match(markupWithButton, /Record Transaction/);
    assert.match(markupWithButton, /<button/);
  });
});
