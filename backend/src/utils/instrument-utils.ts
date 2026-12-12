import Decimal from 'decimal.js';

export const VALID_INSTRUMENT_TYPES = [
  'STOCK',
  'MUTUAL_FUND',
  'ETF',
  'GOLD',
  'SGB',
  'FD',
  'RD',
  'BOND',
  'OTHER',
] as const;

export type ValidInstrumentType = (typeof VALID_INSTRUMENT_TYPES)[number];

export const VALID_EXCHANGES = ['NSE', 'BSE', 'OTHER'] as const;
export type ValidExchange = (typeof VALID_EXCHANGES)[number];

export const VALID_PRICE_SOURCES = [
  'MANUAL',
  'NSE',
  'BSE',
  'MUTUAL_FUND_PROVIDER',
  'AMFI',
  'MFAPI',
  'YAHOO_FINANCE',
  'FREE_STOCK_PROVIDER',
  'BROKER',
  'IMPORT',
  'DEMO',
  'OTHER',
] as const;
export type ValidPriceSource = (typeof VALID_PRICE_SOURCES)[number];

/**
 * Normalizes and strictly validates a market price source against the canonical allowlist.
 * Rejects unsupported sources explicitly instead of coercing them to OTHER.
 */
export function normalizeAndValidatePriceSource(
  source?: string | null,
  defaultSource: ValidPriceSource = 'MANUAL'
): ValidPriceSource {
  if (source === undefined || source === null) {
    return defaultSource;
  }
  const normalized = String(source).trim().toUpperCase();
  if (!normalized) {
    throw new Error(
      `Unsupported market price source "". Allowed sources: ${VALID_PRICE_SOURCES.join(', ')}`
    );
  }
  if (!VALID_PRICE_SOURCES.includes(normalized as ValidPriceSource)) {
    throw new Error(
      `Unsupported market price source "${source}". Allowed sources: ${VALID_PRICE_SOURCES.join(', ')}`
    );
  }
  return normalized as ValidPriceSource;
}

/**
 * Normalizes an instrument symbol:
 * - Trims leading/trailing whitespace
 * - Converts to uppercase
 * - Returns null if string is empty or undefined
 */
export function normalizeSymbol(symbol?: string | null): string | null {
  if (!symbol) return null;
  const trimmed = symbol.trim();
  if (!trimmed) return null;
  return trimmed.toUpperCase();
}

/**
 * Normalizes an exchange:
 * - Trims whitespace
 * - Converts to uppercase
 * - Returns null if empty
 */
export function normalizeExchange(exchange?: string | null): string | null {
  if (!exchange) return null;
  const trimmed = exchange.trim().toUpperCase();
  if (!trimmed) return null;
  return trimmed;
}

/**
 * Normalizes an ISIN:
 * - Trims whitespace
 * - Converts to uppercase
 * - Returns null if empty
 */
export function normalizeIsin(isin?: string | null): string | null {
  if (!isin) return null;
  const trimmed = isin.trim().toUpperCase();
  if (!trimmed) return null;
  return trimmed;
}

/**
 * Validates standard 12-character alphanumeric ISIN structure:
 * 2-letter country code + 9 alphanumeric characters + 1 check digit
 */
export function isValidIsin(isin: string): boolean {
  if (!isin || typeof isin !== 'string') return false;
  const normalized = isin.trim().toUpperCase();
  // Standard ISIN is exactly 12 alphanumeric characters, starting with 2 uppercase letters
  const isinRegex = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
  return isinRegex.test(normalized);
}

/**
 * Validates a financial market price string/number using Decimal.js:
 * Must be a finite decimal strictly greater than zero.
 */
export function isValidPrice(price: unknown): boolean {
  if (price === null || price === undefined) return false;
  const trimmed = String(price).trim();
  if (!trimmed) return false;
  try {
    const d = new Decimal(trimmed);
    return d.isFinite() && d.greaterThan(0);
  } catch {
    return false;
  }
}
