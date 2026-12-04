import Decimal from 'decimal.js';
import {
  FundNavQuote,
  HistoricalPricePoint,
  InstrumentSearchResult,
  MarketDataProvider,
  MarketQuote,
} from '../market-data-provider.interface.ts';
import { normalizeIsin } from '../../utils/instrument-utils.ts';

export interface AmfiSchemeRecord {
  schemeCode: string;
  isinGrowth?: string;
  isinReinv?: string;
  schemeName: string;
  nav: string;
  navDate: string; // YYYY-MM-DD
  timestamp: Date;
}

const MONTH_MAP: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

/**
 * Parse date in formats like "27-Aug-2026", "27-08-2026", "2026-08-27" to "YYYY-MM-DD" and Date
 */
export function parseAmfiDate(dateStr: string): { formattedDate: string; timestamp: Date } | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();

  // Format: DD-Mon-YYYY (e.g. 27-Aug-2026) or DD-MM-YYYY (e.g. 27-08-2026)
  const parts = trimmed.split('-');
  if (parts.length === 3) {
    const p0 = parts[0];
    const p1 = parts[1];
    const p2 = parts[2];

    if (p0.length <= 2 && p2.length === 4) {
      const monthUpper = p1.toUpperCase();
      const monthNum = MONTH_MAP[monthUpper] || (p1.length <= 2 ? p1 : null);
      if (monthNum) {
        const formatted = `${p2}-${monthNum.padStart(2, '0')}-${p0.padStart(2, '0')}`;
        const d = new Date(formatted + 'T00:00:00.000Z');
        if (!isNaN(d.getTime())) {
          return { formattedDate: formatted, timestamp: d };
        }
      }
    } else if (p0.length === 4 && p1.length <= 2 && p2.length <= 2) {
      // YYYY-MM-DD
      const formatted = `${p0}-${p1.padStart(2, '0')}-${p2.padStart(2, '0')}`;
      const d = new Date(formatted + 'T00:00:00.000Z');
      if (!isNaN(d.getTime())) {
        return { formattedDate: formatted, timestamp: d };
      }
    }
  }

  const fallback = new Date(trimmed);
  if (!isNaN(fallback.getTime())) {
    const y = fallback.getUTCFullYear();
    const m = String(fallback.getUTCMonth() + 1).padStart(2, '0');
    const d = String(fallback.getUTCDate()).padStart(2, '0');
    return { formattedDate: `${y}-${m}-${d}`, timestamp: fallback };
  }

  return null;
}

/**
 * Safely parse AMFI NAVAll.txt text content into structured records.
 * Format: Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date
 */
export function parseAmfiNavText(rawText: string): {
  byIsin: Map<string, AmfiSchemeRecord>;
  bySchemeCode: Map<string, AmfiSchemeRecord>;
  allSchemes: AmfiSchemeRecord[];
} {
  const byIsin = new Map<string, AmfiSchemeRecord>();
  const bySchemeCode = new Map<string, AmfiSchemeRecord>();
  const allSchemes: AmfiSchemeRecord[] = [];

  if (!rawText || typeof rawText !== 'string') {
    return { byIsin, bySchemeCode, allSchemes };
  }

  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes(';')) {
      continue;
    }

    const tokens = trimmed.split(';').map((t) => t.trim());
    if (tokens.length < 6) {
      continue;
    }

    const schemeCode = tokens[0];
    const isinGrowthRaw = tokens[1];
    const isinReinvRaw = tokens[2];
    
    // In AMFI NAVAll.txt:
    // Format A (8 columns): Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
    // Format B (6 columns): Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date
    let schemeName = tokens[3];
    let navRaw = '';
    let dateRaw = '';

    if (tokens.length >= 8) {
      const plan = tokens[4] ? tokens[4].trim() : '';
      const option = tokens[5] ? tokens[5].trim() : '';
      const nameParts = [tokens[3]];
      if (plan) nameParts.push(plan);
      if (option) nameParts.push(option);
      schemeName = nameParts.join(' - ');
      navRaw = tokens[tokens.length - 2];
      dateRaw = tokens[tokens.length - 1];
    } else {
      navRaw = tokens[tokens.length - 2];
      dateRaw = tokens[tokens.length - 1];
    }

    // Validate schemeCode is alphanumeric/numeric and not header
    if (!schemeCode || schemeCode.toLowerCase().includes('scheme code')) {
      continue;
    }

    // Validate NAV
    if (!navRaw || navRaw.toUpperCase() === 'N.A.' || navRaw.toUpperCase() === 'NA') {
      continue;
    }

    let navDecimal: Decimal;
    try {
      navDecimal = new Decimal(navRaw);
      if (!navDecimal.isFinite() || navDecimal.isNegative()) {
        continue;
      }
    } catch {
      continue;
    }

    const dateParsed = parseAmfiDate(dateRaw);
    if (!dateParsed) {
      continue;
    }

    const normalizedGrowth = normalizeIsin(isinGrowthRaw !== '-' ? isinGrowthRaw : null);
    const normalizedReinv = normalizeIsin(isinReinvRaw !== '-' ? isinReinvRaw : null);

    const record: AmfiSchemeRecord = {
      schemeCode,
      isinGrowth: normalizedGrowth || undefined,
      isinReinv: normalizedReinv || undefined,
      schemeName: schemeName || 'Mutual Fund Scheme',
      nav: navDecimal.toFixed(4),
      navDate: dateParsed.formattedDate,
      timestamp: dateParsed.timestamp,
    };

    allSchemes.push(record);
    bySchemeCode.set(schemeCode, record);

    if (normalizedGrowth) {
      byIsin.set(normalizedGrowth, record);
    }
    if (normalizedReinv) {
      byIsin.set(normalizedReinv, record);
    }
  }

  return { byIsin, bySchemeCode, allSchemes };
}

export class AMFIMarketDataProvider implements MarketDataProvider {
  readonly name = 'AMFI';
  private static amfiNavUrl = 'https://www.amfiindia.com/spages/NAVAll.txt';

  // Cache to prevent hammering AMFI server on every request
  private static cache: {
    byIsin: Map<string, AmfiSchemeRecord>;
    bySchemeCode: Map<string, AmfiSchemeRecord>;
    allSchemes: AmfiSchemeRecord[];
    fetchedAt: number;
  } | null = null;

  private static CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

  // Mock test registries
  private static mockQuotes: Map<string, FundNavQuote> = new Map();
  private static mockHistorical: Map<string, HistoricalPricePoint[]> = new Map();
  private static forceRateLimit = false;
  private static forceFailure = false;

  /**
   * Set custom data or mock response for testing
   */
  static setMockData(rawText: string) {
    const parsed = parseAmfiNavText(rawText);
    this.cache = {
      ...parsed,
      fetchedAt: Date.now(),
    };
  }

  /**
   * Test helper: inject mock fund quote
   */
  static setMockQuote(isinOrCode: string, quote: FundNavQuote) {
    this.mockQuotes.set(isinOrCode.toUpperCase(), quote);
  }

  /**
   * Test helper: inject mock historical data
   */
  static setMockHistorical(isinOrCode: string, history: HistoricalPricePoint[]) {
    this.mockHistorical.set(isinOrCode.toUpperCase(), history);
  }

  /**
   * Test helper: simulate rate limiting or failure
   */
  static setSimulatedState(state: { rateLimit?: boolean; failure?: boolean }) {
    this.forceRateLimit = !!state.rateLimit;
    this.forceFailure = !!state.failure;
  }

  /**
   * Clear cache and mock state
   */
  static clearCache() {
    this.cache = null;
  }

  /**
   * Reset mock state
   */
  static resetMockState() {
    this.cache = null;
    this.mockQuotes.clear();
    this.mockHistorical.clear();
    this.forceRateLimit = false;
    this.forceFailure = false;
  }

  /**
   * Load AMFI NAV dataset with in-memory caching and safe error handling
   */
  private async loadAmfiData(forceRefresh = false): Promise<{
    byIsin: Map<string, AmfiSchemeRecord>;
    bySchemeCode: Map<string, AmfiSchemeRecord>;
    allSchemes: AmfiSchemeRecord[];
  }> {
    const now = Date.now();
    if (
      !forceRefresh &&
      AMFIMarketDataProvider.cache &&
      now - AMFIMarketDataProvider.cache.fetchedAt < AMFIMarketDataProvider.CACHE_TTL_MS
    ) {
      return AMFIMarketDataProvider.cache;
    }

    try {
      const response = await fetch(AMFIMarketDataProvider.amfiNavUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'text/plain',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new Error('AMFI rate limit reached. Market data temporarily unavailable.');
        }
        throw new Error(`AMFI returned HTTP status ${response.status}`);
      }

      const text = await response.text();
      const parsed = parseAmfiNavText(text);

      AMFIMarketDataProvider.cache = {
        ...parsed,
        fetchedAt: now,
      };

      return AMFIMarketDataProvider.cache;
    } catch (err: any) {
      if (AMFIMarketDataProvider.cache) {
        return AMFIMarketDataProvider.cache;
      }
      throw err;
    }
  }

  /**
   * Get Mutual Fund NAV quote by ISIN or Scheme Code
   */
  async getFundNAV(identifier: { isin?: string; schemeCode?: string }): Promise<FundNavQuote | null> {
    if (AMFIMarketDataProvider.forceRateLimit) {
      throw new Error('Market data temporarily unavailable.');
    }
    if (AMFIMarketDataProvider.forceFailure) {
      throw new Error('AMFI service unavailable');
    }

    const normalizedIsin = normalizeIsin(identifier.isin);

    // Check mock test registry
    if (normalizedIsin && AMFIMarketDataProvider.mockQuotes.has(normalizedIsin)) {
      return AMFIMarketDataProvider.mockQuotes.get(normalizedIsin)!;
    }
    if (identifier.schemeCode && AMFIMarketDataProvider.mockQuotes.has(identifier.schemeCode.toUpperCase())) {
      return AMFIMarketDataProvider.mockQuotes.get(identifier.schemeCode.toUpperCase())!;
    }

    try {
      const data = await this.loadAmfiData();
      let record: AmfiSchemeRecord | undefined;

      if (normalizedIsin) {
        record = data.byIsin.get(normalizedIsin);
      }

      if (!record && identifier.schemeCode) {
        record = data.bySchemeCode.get(identifier.schemeCode.trim());
      }

      if (!record) {
        return null;
      }

      return {
        isin: record.isinGrowth || record.isinReinv || normalizedIsin || null,
        schemeCode: record.schemeCode,
        nav: record.nav,
        navDate: record.navDate,
        currency: 'INR',
        source: this.name,
      };
    } catch (err: any) {
      if (err.message?.includes('temporarily unavailable') || err.message?.includes('rate limit')) {
        throw new Error('Market data temporarily unavailable.');
      }
      return null;
    }
  }

  /**
   * General MarketQuote adapter for Mutual Funds
   */
  async getQuote(identifier: { symbol?: string; isin?: string; exchange?: string }): Promise<MarketQuote | null> {
    const fundNav = await this.getFundNAV({ isin: identifier.isin, schemeCode: identifier.symbol });
    if (!fundNav) return null;

    return {
      isin: fundNav.isin,
      symbol: fundNav.schemeCode,
      price: fundNav.nav,
      currency: fundNav.currency,
      timestamp: new Date(fundNav.navDate + 'T00:00:00.000Z'),
      source: this.name,
    };
  }

  /**
   * Retrieve real historical NAV data for mutual fund across a date range.
   * Uses mfapi.in historical endpoint backed by AMFI data.
   * Skips weekends/holidays where no NAV was published.
   * Does NOT fabricate or generate synthetic missing dates.
   */
  async getHistoricalPrices(
    identifier: { symbol?: string; isin?: string; exchange?: string },
    startDate: Date,
    endDate: Date
  ): Promise<HistoricalPricePoint[]> {
    if (AMFIMarketDataProvider.forceRateLimit) {
      throw new Error('Market data temporarily unavailable.');
    }
    if (AMFIMarketDataProvider.forceFailure) {
      throw new Error('AMFI service unavailable');
    }

    const normalizedIsin = normalizeIsin(identifier.isin);
    const mockKey = normalizedIsin || identifier.symbol?.toUpperCase();

    // Check mock test registry
    if (mockKey && AMFIMarketDataProvider.mockHistorical.has(mockKey)) {
      const mockHistory = AMFIMarketDataProvider.mockHistorical.get(mockKey)!;
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();
      return mockHistory.filter((pt) => {
        const t = pt.timestamp.getTime();
        return t >= startMs && t <= endMs;
      });
    }

    // Determine scheme code
    let schemeCode = identifier.symbol;
    if (!schemeCode || isNaN(Number(schemeCode))) {
      try {
        const data = await this.loadAmfiData();
        if (normalizedIsin && data.byIsin.has(normalizedIsin)) {
          schemeCode = data.byIsin.get(normalizedIsin)?.schemeCode;
        }
      } catch {
        // Fallback to latest quote if AMFI offline
      }
    }

    if (!schemeCode) {
      // Fallback: If latest quote is in date range, return single point
      const quote = await this.getQuote(identifier);
      if (quote) {
        const qTime = quote.timestamp.getTime();
        if (qTime >= startDate.getTime() && qTime <= endDate.getTime()) {
          return [
            {
              date: quote.timestamp.toISOString().split('T')[0],
              price: quote.price,
              timestamp: quote.timestamp,
              source: this.name,
            },
          ];
        }
      }
      return [];
    }

    try {
      const url = `https://api.mfapi.in/mf/${encodeURIComponent(schemeCode)}`;
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        return [];
      }

      const json = await response.json();
      const rawData = json?.data || [];
      const history: HistoricalPricePoint[] = [];

      const startMs = startDate.getTime();
      const endMs = endDate.getTime();

      for (const item of rawData) {
        if (!item.date || !item.nav) continue;

        const parsed = parseAmfiDate(item.date);
        if (!parsed) continue;

        const itemTime = parsed.timestamp.getTime();
        if (itemTime >= startMs && itemTime <= endMs) {
          try {
            const dec = new Decimal(item.nav);
            if (dec.isFinite() && dec.greaterThan(0)) {
              history.push({
                date: parsed.formattedDate,
                price: dec.toFixed(4),
                timestamp: parsed.timestamp,
                source: 'MFAPI',
              });
            }
          } catch {
            // Ignore invalid row
          }
        }
      }

      // Sort chronological ascending
      history.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      return history;
    } catch {
      return [];
    }
  }

  /**
   * Search Mutual Fund schemes in the AMFI dataset by scheme name or ISIN
   */
  async searchInstruments(query: string, type?: string, exchange?: string): Promise<InstrumentSearchResult[]> {
    if (!query || query.trim().length < 2) {
      return [];
    }

    try {
      const data = await this.loadAmfiData();
      const q = query.trim().toUpperCase();
      const matches: InstrumentSearchResult[] = [];

      for (const scheme of data.allSchemes) {
        const nameMatch = scheme.schemeName.toUpperCase().includes(q);
        const isinMatch =
          (scheme.isinGrowth && scheme.isinGrowth.toUpperCase().includes(q)) ||
          (scheme.isinReinv && scheme.isinReinv.toUpperCase().includes(q));
        const codeMatch = scheme.schemeCode.includes(q);

        if (nameMatch || isinMatch || codeMatch) {
          matches.push({
            name: scheme.schemeName,
            isin: scheme.isinGrowth || scheme.isinReinv || null,
            symbol: scheme.schemeCode,
            instrumentType: 'MUTUAL_FUND',
            exchange: 'AMFI',
            source: this.name,
          });

          if (matches.length >= 25) {
            break;
          }
        }
      }

      return matches;
    } catch {
      return [];
    }
  }
}
