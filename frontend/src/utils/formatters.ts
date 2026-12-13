import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  AED: 'AED ',
  CAD: 'CA$',
  AUD: 'AU$',
  SGD: 'SG$',
};

export function formatCurrency(amount: string | number, currencyCode = 'INR'): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(num)) return `${CURRENCY_SYMBOLS[currencyCode] || currencyCode + ' '}0.00`;

  const symbol = CURRENCY_SYMBOLS[currencyCode] || currencyCode + ' ';

  // If Indian Rupee, use Indian numbering formatting (e.g. 1,00,000.00)
  if (currencyCode === 'INR') {
    const isNegative = num < 0;
    const absNum = Math.abs(num);
    const parts = absNum.toFixed(2).split('.');
    let intPart = parts[0];
    const decPart = parts[1];

    if (intPart.length > 3) {
      const lastThree = intPart.substring(intPart.length - 3);
      const otherNumbers = intPart.substring(0, intPart.length - 3);
      const formattedOther = otherNumbers.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
      intPart = formattedOther + ',' + lastThree;
    }

    return `${isNegative ? '-' : ''}${symbol}${intPart}.${decPart}`;
  }

  // International standard formatting
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(num));

  return `${num < 0 ? '-' : ''}${symbol}${formatted}`;
}

/**
 * Formats an investment unit price / NAV with minimum 2 and up to 4 decimal places
 * (e.g. 1500 -> ₹1,500.00, 82.4510 -> ₹82.451, 82.4512 -> ₹82.4512).
 * Ordinary monetary totals should continue using formatCurrency (strictly 2 decimals).
 */
export function formatUnitPrice(
  price: string | number | null | undefined,
  currencyCode = 'INR'
): string {
  const symbol = CURRENCY_SYMBOLS[currencyCode] || currencyCode + ' ';
  const num = typeof price === 'string' ? parseFloat(price) : typeof price === 'number' ? price : NaN;
  if (!Number.isFinite(num)) return `${symbol}0.00`;

  const absNum = Math.abs(num);
  const isNegative = num < 0 && absNum >= 0.00005;
  const parts = absNum.toFixed(4).split('.');
  let intPart = parts[0];
  const decPart = parts[1].replace(/0+$/, '').padEnd(2, '0');

  if (currencyCode === 'INR') {
    if (intPart.length > 3) {
      const lastThree = intPart.substring(intPart.length - 3);
      const otherNumbers = intPart.substring(0, intPart.length - 3);
      const formattedOther = otherNumbers.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
      intPart = formattedOther + ',' + lastThree;
    }
    return `${isNegative ? '-' : ''}${symbol}${intPart}.${decPart}`;
  }

  const formattedInt = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 0,
  }).format(Number(intPart));

  return `${isNegative ? '-' : ''}${symbol}${formattedInt}.${decPart}`;
}

/**
 * Normalizes a numeric unit-price string for editable number inputs,
 * preserving up to 4 decimal places while trimming redundant trailing zeros beyond 2 decimals.
 */
export function formatUnitPriceInput(price: string | number | null | undefined): string {
  const num = typeof price === 'string' ? parseFloat(price) : typeof price === 'number' ? price : NaN;
  if (!Number.isFinite(num)) return '0.00';
  const [intPart, rawDec] = num.toFixed(4).split('.');
  const decPart = rawDec.replace(/0+$/, '').padEnd(2, '0');
  return `${intPart}.${decPart}`;
}

export function formatDate(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  try {
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return dateString;
    return new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch (err) {
    return dateString;
  }
}

export function formatDateTime(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  try {
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return dateString;
    return new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch (err) {
    return dateString;
  }
}

export function maskIdentifier(identifier: string | null | undefined): string {
  if (!identifier) return '';
  const trimmed = identifier.trim();
  if (trimmed.length <= 4) return '••••' + trimmed;
  if (trimmed.length <= 8) {
    const start = trimmed.substring(0, 2);
    const end = trimmed.substring(trimmed.length - 2);
    return `${start}••••${end}`;
  }
  const start = trimmed.substring(0, 3);
  const end = trimmed.substring(trimmed.length - 4);
  return `${start}••••${end}`;
}
