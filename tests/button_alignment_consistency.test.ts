import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Plus, RefreshCw, ArrowRight, Edit2 } from 'lucide-react';
import { Button } from '../frontend/src/components/common/Button.tsx';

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

function findJsxElements(src: string, tagName: string): Array<{ line: number; openTag: string; body: string }> {
  const results: Array<{ line: number; openTag: string; body: string }> = [];
  const openRe = new RegExp(`<${tagName}(?=[\\s>/])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(src)) !== null) {
    let i = m.index + tagName.length + 1;
    let brace = 0;
    let inStr: string | null = null;
    while (i < src.length) {
      const ch = src[i];
      if (inStr) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === inStr) inStr = null;
      } else {
        if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
        else if (ch === '{') brace++;
        else if (ch === '}') brace--;
        else if (brace === 0 && ch === '>') break;
      }
      i++;
    }
    const openTag = src.slice(m.index, i + 1);
    const line = src.slice(0, m.index).split('\n').length;
    if (openTag.endsWith('/>')) {
      results.push({ line, openTag, body: '' });
      continue;
    }
    const closeIdx = src.indexOf(`</${tagName}>`, i + 1);
    if (closeIdx === -1) continue;
    results.push({ line, openTag, body: src.slice(i + 1, closeIdx) });
  }
  return results;
}

describe('UI Consistency: Button/Icon Alignment & Disclaimer Dark Mode', () => {
  it('1. Button renders horizontal inline-flex layout with leftIcon before label and rightIcon after label', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        {
          leftIcon: React.createElement(Plus, { className: 'w-4 h-4', id: 'left-icon' }),
          rightIcon: React.createElement(ArrowRight, { className: 'w-4 h-4', id: 'right-icon' }),
        },
        'Add Transaction'
      )
    );

    assert.ok(html.includes('inline-flex'), 'Button must use inline-flex');
    assert.ok(html.includes('flex-row'), 'Button must use flex-row');
    assert.ok(html.includes('items-center'), 'Button must vertically center icon and text');
    assert.ok(html.includes('justify-center'), 'Button must horizontally center content');
    assert.ok(html.includes('whitespace-nowrap'), 'Button must prevent wrapping onto separate lines');

    const leftIdx = html.indexOf('id="left-icon"');
    const textIdx = html.indexOf('Add Transaction');
    const rightIdx = html.indexOf('id="right-icon"');
    assert.ok(leftIdx > -1 && textIdx > -1 && rightIdx > -1, 'All button parts must render');
    assert.ok(leftIdx < textIdx, 'leftIcon must appear before label text');
    assert.ok(textIdx < rightIdx, 'rightIcon must appear after label text');
  });

  it('2. Button children wrapper keeps inline icons horizontally aligned even if passed in children', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        null,
        React.createElement(RefreshCw, { className: 'w-4 h-4' }),
        'Refresh'
      )
    );

    assert.ok(
      html.includes('inline-flex flex-row items-center justify-center gap-1.5 leading-none'),
      'Children wrapper must enforce horizontal flex alignment'
    );
  });

  it('3. Button supports icon-only square sizing and accessibility attributes', () => {
    const iconSizeHtml = renderToStaticMarkup(
      React.createElement(
        Button,
        {
          size: 'icon',
          variant: 'ghost',
          'aria-label': 'Edit item',
          title: 'Edit item',
        },
        React.createElement(Edit2, { className: 'w-4 h-4' })
      )
    );
    assert.ok(iconSizeHtml.includes('h-9 w-9 p-0'), 'size="icon" must render square dimensions');
    assert.ok(iconSizeHtml.includes('aria-label="Edit item"'));
    assert.ok(iconSizeHtml.includes('title="Edit item"'));

    const smIconOnlyHtml = renderToStaticMarkup(
      React.createElement(
        Button,
        {
          size: 'sm',
          iconOnly: true,
          variant: 'ghost',
          'aria-label': 'Refresh data',
        },
        React.createElement(RefreshCw, { className: 'w-3.5 h-3.5' })
      )
    );
    assert.ok(smIconOnlyHtml.includes('h-8 w-8 p-0'), 'size="sm" iconOnly must render 32px square');
  });

  it('4. Button loading state disables button, renders spinner, and replaces leftIcon/rightIcon', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Button,
        {
          isLoading: true,
          leftIcon: React.createElement(Plus, { id: 'left-icon' }),
          rightIcon: React.createElement(ArrowRight, { id: 'right-icon' }),
        },
        'Saving...'
      )
    );

    assert.ok(html.includes('disabled=""') || html.includes('disabled'), 'Loading button must be disabled');
    assert.ok(html.includes('animate-spin'), 'Loading button must render spinner');
    assert.ok(!html.includes('id="left-icon"'), 'leftIcon must be replaced by loading spinner');
    assert.ok(!html.includes('id="right-icon"'), 'rightIcon must be hidden while loading');
    assert.ok(html.includes('Saving...'));
  });

  it('5. Button variants preserve Light and Dark mode styling', () => {
    const variants: Array<'primary' | 'secondary' | 'outline' | 'danger' | 'ghost' | 'glass'> = [
      'primary',
      'secondary',
      'outline',
      'danger',
      'ghost',
      'glass',
    ];
    for (const variant of variants) {
      const html = renderToStaticMarkup(React.createElement(Button, { variant }, variant));
      assert.ok(html.includes('focus:ring-2'), `${variant} must include focus ring`);
      assert.ok(html.includes('disabled:opacity-40'), `${variant} must include disabled opacity`);
      assert.ok(html.includes('dark:focus:ring-offset-[#07080d]'), `${variant} must include dark focus ring offset`);
    }
  });

  it('6. Mandatory Statutory Disclaimer card and alert banners have explicit Dark Mode background color', () => {
    const taxReportSrc = fs.readFileSync(
      path.join(process.cwd(), 'frontend/src/features/investments/pages/TaxReportView.tsx'),
      'utf8'
    );
    const disclaimerLine = taxReportSrc
      .split('\n')
      .find((line) => line.includes('bg-amber-50') && line.includes('from-amber-500/15'));
    assert.ok(disclaimerLine, 'Mandatory Statutory Disclaimer banner line must exist');
    assert.ok(
      disclaimerLine!.includes('dark:bg-[#0F1118]'),
      'Mandatory Statutory Disclaimer card must declare an explicit dark:bg-[#0F1118] base color so bg-amber-50 does not bleed through in Dark Mode'
    );

    // Codebase-wide guardrail: no bg-*-50 + dark:bg-gradient without explicit dark:bg-* base color
    const files = walkTsxFiles(path.join(process.cwd(), 'frontend/src'));
    const offenders: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/bg-[a-z]+-50\b/.test(line) && /dark:bg-gradient/.test(line)) {
          const hasDarkBgColor = /dark:bg-(?!gradient)(\[|[a-z]+-)/.test(line);
          if (!hasDarkBgColor) {
            offenders.push(`${path.relative(process.cwd(), file)}:${idx + 1}`);
          }
        }
      });
    }
    assert.deepEqual(
      offenders,
      [],
      `Found banners with bg-*-50 and dark:bg-gradient missing explicit dark:bg-* background color: ${offenders.join(', ')}`
    );
  });

  it('7. Codebase guardrail: non-iconOnly <Button> components do not embed raw icons in children', () => {
    const files = walkTsxFiles(path.join(process.cwd(), 'frontend/src'));
    const offenders: string[] = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const el of findJsxElements(src, 'Button')) {
        if (/<[A-Z][A-Za-z0-9]*/.test(el.body) && !/\biconOnly\b|size="icon"/.test(el.openTag)) {
          offenders.push(`${path.relative(process.cwd(), file)}:${el.line}`);
        }
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Found <Button> calls passing JSX icons in children instead of leftIcon/rightIcon: ${offenders.join(', ')}`
    );
  });

  it('8. Codebase guardrail: raw <button> elements containing icons use flex alignment and vertical centering', () => {
    const files = walkTsxFiles(path.join(process.cwd(), 'frontend/src'));
    const offenders: string[] = [];
    for (const file of files) {
      if (file.endsWith('Button.tsx')) continue;
      const src = fs.readFileSync(file, 'utf8');
      for (const el of findJsxElements(src, 'button')) {
        if (/<[A-Z][A-Za-z0-9]*/.test(el.body)) {
          const hasFlex = /\b(inline-)?flex\b/.test(el.openTag);
          const hasItemsCenter = /\bitems-center\b/.test(el.openTag);
          if (!hasFlex || !hasItemsCenter) {
            offenders.push(`${path.relative(process.cwd(), file)}:${el.line}`);
          }
        }
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Found raw <button> elements with icons missing flex/items-center: ${offenders.join(', ')}`
    );
  });

  it('9. Codebase guardrail: no button with a Plus icon also contains a duplicate literal "+" character in its label', () => {
    const files = walkTsxFiles(path.join(process.cwd(), 'frontend/src'));
    const offenders: string[] = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const tag of ['Button', 'button'] as const) {
        for (const el of findJsxElements(src, tag)) {
          const hasPlusIcon = /<(Plus|PlusCircle|CirclePlus|PlusSquare)\b/.test(
            `${el.openTag} ${el.body}`
          );
          if (!hasPlusIcon) continue;
          const visibleText = el.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          if (/(^|[\s'"`>])\+\s*[A-Za-z]/.test(visibleText) || /^\+$/.test(visibleText)) {
            offenders.push(`${path.relative(process.cwd(), file)}:${el.line} (${visibleText})`);
          }
        }
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Found buttons with both a Plus icon and a duplicate "+" character: ${offenders.join(', ')}`
    );
  });
});
