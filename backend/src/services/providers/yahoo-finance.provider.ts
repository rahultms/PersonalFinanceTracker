import Decimal from 'decimal.js';
import {
  FundNavQuote,
  HistoricalPricePoint,
  InstrumentSearchResult,
  MarketDataProvider,
  MarketQuote,
} from '../market-data-provider.interface.ts';
import { normalizeExchange, normalizeSymbol } from '../../utils/instrument-utils.ts';

export class YahooFinanceDailyProvider implements MarketDataProvider {
  readonly name = 'YAHOO_FINANCE';

  // Mock test registry for automated testing
  private static mockQuotes: Map<string, MarketQuote> = new Map();
  private static mockHistorical: Map<string, HistoricalPricePoint[]> = new Map();
  private static forceRateLimit = false;
  private static forceFailure = false;

  /**
   * Test helper: inject mock daily quotes
   */
  static setMockQuote(key: string, quote: MarketQuote) {
    this.mockQuotes.set(key.toUpperCase(), quote);
  }

  /**
   * Test helper: inject mock historical data
   */
  static setMockHistorical(key: string, history: HistoricalPricePoint[]) {
    this.mockHistorical.set(key.toUpperCase(), history);
  }

  /**
   * Test helper: simulate rate limiting or failure
   */
  static setSimulatedState(state: { rateLimit?: boolean; failure?: boolean }) {
    this.forceRateLimit = !!state.rateLimit;
    this.forceFailure = !!state.failure;
  }

  /**
   * Test helper: reset mock state
   */
  static resetMockState() {
    this.mockQuotes.clear();
    this.mockHistorical.clear();
    this.forceRateLimit = false;
    this.forceFailure = false;
  }

  /**
   * Derive the provider-specific ticker symbol for the exchange (e.g. TCS -> TCS.NS for NSE, RELIANCE -> RELIANCE.NS)
   */
  getProviderSymbol(symbol: string, exchange?: string | null): string {
    const sym = symbol.trim().toUpperCase();
    if (sym.includes('.')) {
      return sym;
    }

    const ex = normalizeExchange(exchange);
    if (ex === 'BSE') {
      return `${sym}.BO`;
    }
    // Default to NSE (.NS) for Indian equities & ETFs
    return `${sym}.NS`;
  }

  /**
   * Parse daily chart payload safely using Decimal.js.
   * STRICT DAILY REQUIREMENT:
   * Selects the latest valid COMPLETED daily candle close from timestamp[] and quote.close[].
   * - If current Indian market session is still open (< 15:30 IST on a weekday), ignores today's partial candle and selects previous completed trading day's close.
   * - If market is closed (>= 15:30 IST or weekend/holiday), today's completed candle is accepted.
   * - Ignores null close values (weekends, holidays, or incomplete bars).
   * - Does NOT use regularMarketPrice or intraday live quotes as authoritative daily price.
   */
  parseQuotePayload(
    payload: any,
    canonicalSymbol: string,
    exchange?: string | null,
    asOfDate: Date = new Date()
  ): MarketQuote | null {
    if (!payload) return null;

    try {
      // Calculate IST (UTC+5:30) date & session status
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const istNow = new Date(asOfDate.getTime() + istOffsetMs);
      const nowYear = istNow.getUTCFullYear();
      const nowMonth = String(istNow.getUTCMonth() + 1).padStart(2, '0');
      const nowDay = String(istNow.getUTCDate()).padStart(2, '0');
      const nowDateStr = `${nowYear}-${nowMonth}-${nowDay}`;
      const nowDayOfWeek = istNow.getUTCDay(); // 0 = Sun, 6 = Sat
      const totalMinutesIST = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
      // Indian market is open / unfinalized on weekdays before 15:30 IST
      const isMarketOpenNow = nowDayOfWeek >= 1 && nowDayOfWeek <= 5 && totalMinutesIST < 15 * 60 + 30;

      // Structure 1: Yahoo Finance Chart API response
      const result = payload?.chart?.result?.[0];
      if (result) {
        const meta = result.meta;
        const currency = (meta?.currency || 'INR').toUpperCase();
        const timestamps: number[] = result.timestamp || [];
        const closes: (number | null)[] = result.indicators?.quote?.[0]?.close || [];
        const adjCloses: (number | null)[] = result.indicators?.adjclose?.[0]?.adjclose || [];

        let validClose: number | null = null;
        let validTimestampSec: number | null = null;

        // Scan backwards from most recent candle to find the latest valid completed daily candle
        for (let i = timestamps.length - 1; i >= 0; i--) {
          const ts = timestamps[i];
          const c = closes[i];
          const ac = adjCloses[i];
          const chosen =
            c !== null && c !== undefined && !isNaN(c) && c > 0
              ? c
              : ac !== null && ac !== undefined && !isNaN(ac) && ac > 0
              ? ac
              : null;

          if (chosen === null) {
            // Null or missing candle (e.g. market holiday / non-trading date)
            continue;
          }

          // Check candle date in IST
          const candleIst = new Date(ts * 1000 + istOffsetMs);
          const candleDateStr = `${candleIst.getUTCFullYear()}-${String(candleIst.getUTCMonth() + 1).padStart(
            2,
            '0'
          )}-${String(candleIst.getUTCDate()).padStart(2, '0')}`;

          // If candle is from today and market session is still open, DO NOT use today's partial candle
          if (candleDateStr === nowDateStr && isMarketOpenNow) {
            continue;
          }

          // If candle is in the future relative to asOfDate in IST, skip
          if (candleDateStr > nowDateStr) {
            continue;
          }

          validClose = chosen;
          validTimestampSec = ts;
          break;
        }

        // STRICT DAILY REQUIREMENT:
        // Do NOT use regularMarketTime or asOfDate/now as timestamp for previous close.
        // If a valid completed candle was not found in the chart timestamps/closes series,
        // return null (Price unavailable) rather than creating a fake or inaccurate timestamp.
        if (validClose === null || validTimestampSec === null) {
          return null;
        }

        const decPrice = new Decimal(String(validClose));
        if (!decPrice.isFinite() || decPrice.isNegative()) {
          return null;
        }

        const timestamp = new Date(validTimestampSec * 1000);

        let change: string | undefined;
        let changePercent: string | undefined;
        if (meta?.previousClose && validClose) {
          const prev = new Decimal(String(meta.previousClose));
          if (prev.gt(0)) {
            const diff = decPrice.minus(prev);
            change = diff.toFixed(2);
            changePercent = diff.dividedBy(prev).times(100).toFixed(2);
          }
        }

        return {
          symbol: canonicalSymbol,
          exchange: normalizeExchange(exchange) || 'NSE',
          price: decPrice.toFixed(2),
          currency,
          timestamp,
          source: this.name,
          change: change || null,
          changePercent: changePercent || null,
        };
      }

      // Structure 2: Simple structured test/daily JSON ({ price, symbol, currency, timestamp })
      if (payload.price !== undefined && payload.price !== null) {
        const decPrice = new Decimal(String(payload.price));
        if (!decPrice.isFinite() || decPrice.isNegative()) {
          return null;
        }

        return {
          symbol: canonicalSymbol,
          exchange: normalizeExchange(exchange) || 'NSE',
          price: decPrice.toFixed(2),
          currency: (payload.currency || 'INR').toUpperCase(),
          timestamp: payload.timestamp ? new Date(payload.timestamp) : asOfDate,
          source: this.name,
          change: payload.change ? String(payload.change) : null,
          changePercent: payload.changePercent ? String(payload.changePercent) : null,
        };
      }

      return null;
    } catch {
      return null;
    }
  }

  /**
   * Fetch daily closing price for a stock / ETF from Yahoo Finance
   */
  async getQuote(identifier: {
    symbol?: string;
    isin?: string;
    exchange?: string;
  }): Promise<MarketQuote | null> {
    if (YahooFinanceDailyProvider.forceRateLimit) {
      throw new Error('Market data temporarily unavailable.');
    }
    if (YahooFinanceDailyProvider.forceFailure) {
      throw new Error('External stock provider service unavailable');
    }

    const rawSymbol = normalizeSymbol(identifier.symbol);
    if (!rawSymbol) {
      return null;
    }

    // Check mock test registry
    const mockKey = `${rawSymbol}:${normalizeExchange(identifier.exchange) || 'NSE'}`;
    const mockQuote =
      YahooFinanceDailyProvider.mockQuotes.get(mockKey) ||
      YahooFinanceDailyProvider.mockQuotes.get(rawSymbol);
    if (mockQuote) {
      return mockQuote;
    }

    const providerSymbol = this.getProviderSymbol(rawSymbol, identifier.exchange);

    try {
      // Request 10d interval=1d to safely capture recent completed daily candles across weekends & holidays
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        providerSymbol
      )}?interval=1d&range=10d`;

      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json',
      };

      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new Error('Market data temporarily unavailable.');
        }
        return null;
      }

      const json = await response.json();
      return this.parseQuotePayload(json, rawSymbol, identifier.exchange);
    } catch (err: any) {
      if (
        err.message?.includes('temporarily unavailable') ||
        err.message?.includes('rate limit') ||
        err.message?.includes('429')
      ) {
        throw new Error('Market data temporarily unavailable.');
      }
      return null;
    }
  }

  /**
   * Fetch historical daily prices for stock or ETF
   */
  async getHistoricalPrices(
    identifier: { symbol?: string; isin?: string; exchange?: string },
    startDate: Date,
    endDate: Date
  ): Promise<HistoricalPricePoint[]> {
    if (YahooFinanceDailyProvider.forceRateLimit) {
      throw new Error('Market data temporarily unavailable.');
    }
    if (YahooFinanceDailyProvider.forceFailure) {
      throw new Error('External stock provider service unavailable');
    }

    const rawSymbol = normalizeSymbol(identifier.symbol);
    if (!rawSymbol) return [];

    // Check mock test registry
    const mockHistory = YahooFinanceDailyProvider.mockHistorical.get(rawSymbol);
    if (mockHistory) {
      // Filter by date range
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();
      return mockHistory.filter((pt) => {
        const t = pt.timestamp.getTime();
        return t >= startMs && t <= endMs;
      });
    }

    const providerSymbol = this.getProviderSymbol(rawSymbol, identifier.exchange);
    const period1 = Math.floor(startDate.getTime() / 1000);
    const period2 = Math.floor(endDate.getTime() / 1000);

    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        providerSymbol
      )}?period1=${period1}&period2=${period2}&interval=1d`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) return [];

      const json = await response.json();
      const result = json?.chart?.result?.[0];
      if (!result) return [];

      const timestamps: number[] = result.timestamp || [];
      const closes: (number | null)[] = result.indicators?.quote?.[0]?.close || [];
      const history: HistoricalPricePoint[] = [];

      for (let i = 0; i < timestamps.length; i++) {
        const ts = timestamps[i];
        const close = closes[i];
        // Skip null/undefined/NaN closes (holidays, weekends, incomplete bars)
        if (close !== null && close !== undefined && !isNaN(close)) {
          const d = new Decimal(close);
          if (d.isFinite() && d.greaterThan(0)) {
            const dateObj = new Date(ts * 1000);
            history.push({
              date: dateObj.toISOString().split('T')[0],
              price: d.toFixed(2),
              timestamp: dateObj,
              source: this.name,
            });
          }
        }
      }

      return history;
    } catch {
      return [];
    }
  }

  async getFundNAV(identifier: { isin?: string; schemeCode?: string }): Promise<FundNavQuote | null> {
    return null;
  }

  /**
   * Search stock & ETF symbols on Yahoo Finance
   */
  async searchInstruments(query: string, type?: string, exchange?: string): Promise<InstrumentSearchResult[]> {
    if (!query || query.trim().length < 1) return [];

    try {
      const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
        query.trim()
      )}&quotesCount=10&newsCount=0`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      });

      if (!response.ok) return [];

      const json = await response.json();
      const quotes = json?.quotes || [];
      const results: InstrumentSearchResult[] = [];

      for (const q of quotes) {
        if (q.quoteType === 'EQUITY' || q.quoteType === 'ETF') {
          let canonicalSymbol = q.symbol;
          let inferredExchange = 'NSE';
          if (q.symbol.endsWith('.NS')) {
            canonicalSymbol = q.symbol.replace('.NS', '');
            inferredExchange = 'NSE';
          } else if (q.symbol.endsWith('.BO')) {
            canonicalSymbol = q.symbol.replace('.BO', '');
            inferredExchange = 'BSE';
          }

          results.push({
            name: q.shortname || q.longname || canonicalSymbol,
            symbol: canonicalSymbol,
            exchange: inferredExchange,
            instrumentType: q.quoteType === 'ETF' ? 'ETF' : 'STOCK',
            source: this.name,
          });
        }
      }

      return results;
    } catch {
      return [];
    }
  }
}
