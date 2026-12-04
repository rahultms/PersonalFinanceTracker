import {
  FundNavQuote,
  HistoricalPricePoint,
  InstrumentSearchResult,
  MarketDataProvider,
  MarketQuote,
} from '../market-data-provider.interface.ts';
import { AMFIMarketDataProvider } from './amfi.provider.ts';
import { YahooFinanceDailyProvider } from './yahoo-finance.provider.ts';
import { normalizeIsin, normalizeSymbol } from '../../utils/instrument-utils.ts';

export interface ProviderQuoteResult {
  success: boolean;
  quote?: MarketQuote | null;
  nav?: FundNavQuote | null;
  status: 'SUCCESS' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'UNSUPPORTED';
  message?: string;
  providerName?: string;
  metadataUpdates?: Record<string, any>;
}

export class MarketDataManager {
  private static amfiProvider = new AMFIMarketDataProvider();
  private static stockProvider = new YahooFinanceDailyProvider();

  /**
   * Get appropriate provider for instrument type
   */
  static getProviderForInstrumentType(instrumentType: string): MarketDataProvider | null {
    const type = (instrumentType || '').trim().toUpperCase();
    if (type === 'MUTUAL_FUND') {
      return this.amfiProvider;
    }
    if (type === 'STOCK' || type === 'ETF') {
      return this.stockProvider;
    }
    return null;
  }

  /**
   * Fetch latest price or NAV for an instrument from the matching free provider
   */
  static async fetchLatestPrice(instrument: {
    id: string;
    name: string;
    instrumentType: string;
    symbol?: string | null;
    isin?: string | null;
    exchange?: string | null;
    metadata?: any;
  }): Promise<ProviderQuoteResult> {
    const type = (instrument.instrumentType || '').trim().toUpperCase();

    // 1. MUTUAL FUNDS -> AMFI Provider (ISIN primary identity)
    if (type === 'MUTUAL_FUND') {
      const normalizedIsin = normalizeIsin(instrument.isin);
      const schemeCode = instrument.metadata?.amfiSchemeCode || instrument.symbol;

      if (!normalizedIsin && !schemeCode) {
        return {
          success: false,
          status: 'UNSUPPORTED',
          message: 'Mutual fund requires ISIN or scheme code for AMFI NAV lookup',
          providerName: this.amfiProvider.name,
        };
      }

      try {
        const navQuote = await this.amfiProvider.getFundNAV({
          isin: normalizedIsin || undefined,
          schemeCode: schemeCode || undefined,
        });

        if (!navQuote) {
          return {
            success: false,
            status: 'UNAVAILABLE',
            message: 'Mutual fund NAV not found in AMFI records',
            providerName: this.amfiProvider.name,
          };
        }

        const metadataUpdates: Record<string, any> = {};
        if (navQuote.schemeCode && !instrument.metadata?.amfiSchemeCode) {
          metadataUpdates.amfiSchemeCode = navQuote.schemeCode;
        }

        const quote: MarketQuote = {
          isin: navQuote.isin || normalizedIsin || null,
          price: navQuote.nav,
          currency: navQuote.currency || 'INR',
          timestamp: new Date(navQuote.navDate + 'T00:00:00.000Z'),
          source: 'AMFI',
        };

        return {
          success: true,
          status: 'SUCCESS',
          quote,
          nav: navQuote,
          providerName: this.amfiProvider.name,
          metadataUpdates: Object.keys(metadataUpdates).length > 0 ? metadataUpdates : undefined,
        };
      } catch (err: any) {
        if (err.message?.includes('temporarily unavailable') || err.message?.includes('rate limit')) {
          return {
            success: false,
            status: 'RATE_LIMITED',
            message: 'Market data temporarily unavailable.',
            providerName: this.amfiProvider.name,
          };
        }
        return {
          success: false,
          status: 'UNAVAILABLE',
          message: err.message || 'AMFI provider error',
          providerName: this.amfiProvider.name,
        };
      }
    }

    // 2. STOCKS & ETFs -> Yahoo Finance Daily Provider
    if (type === 'STOCK' || type === 'ETF') {
      const normalizedSym = normalizeSymbol(instrument.symbol);
      if (!normalizedSym) {
        return {
          success: false,
          status: 'UNSUPPORTED',
          message: 'Stock/ETF requires a valid ticker symbol',
          providerName: this.stockProvider.name,
        };
      }

      try {
        const quote = await this.stockProvider.getQuote({
          symbol: normalizedSym,
          isin: instrument.isin || undefined,
          exchange: instrument.exchange || undefined,
        });

        if (!quote) {
          return {
            success: false,
            status: 'UNAVAILABLE',
            message: 'Quote not found from Yahoo Finance daily provider',
            providerName: this.stockProvider.name,
          };
        }

        const providerSymbol = this.stockProvider.getProviderSymbol(normalizedSym, instrument.exchange);
        const metadataUpdates: Record<string, any> = {};
        if (providerSymbol && (!instrument.metadata || instrument.metadata.providerSymbol !== providerSymbol)) {
          metadataUpdates.providerSymbol = providerSymbol;
        }

        return {
          success: true,
          status: 'SUCCESS',
          quote,
          providerName: this.stockProvider.name,
          metadataUpdates: Object.keys(metadataUpdates).length > 0 ? metadataUpdates : undefined,
        };
      } catch (err: any) {
        if (err.message?.includes('temporarily unavailable') || err.message?.includes('rate limit')) {
          return {
            success: false,
            status: 'RATE_LIMITED',
            message: 'Market data temporarily unavailable.',
            providerName: this.stockProvider.name,
          };
        }
        return {
          success: false,
          status: 'UNAVAILABLE',
          message: err.message || 'Yahoo Finance provider error',
          providerName: this.stockProvider.name,
        };
      }
    }

    // 3. Other asset types (FD, RD, SGB, Gold, Bond)
    return {
      success: false,
      status: 'UNSUPPORTED',
      message: `Automatic market data is not supported for ${type} instruments. Please use manual price recording.`,
    };
  }

  /**
   * Fetch historical daily prices or NAVs for an instrument across a date range
   */
  static async fetchHistoricalPrices(
    instrument: {
      id: string;
      name: string;
      instrumentType: string;
      symbol?: string | null;
      isin?: string | null;
      exchange?: string | null;
      metadata?: any;
    },
    startDate: Date,
    endDate: Date
  ): Promise<HistoricalPricePoint[]> {
    const type = (instrument.instrumentType || '').trim().toUpperCase();

    if (type === 'MUTUAL_FUND') {
      const normalizedIsin = normalizeIsin(instrument.isin);
      const schemeCode = instrument.metadata?.amfiSchemeCode || instrument.symbol;
      return this.amfiProvider.getHistoricalPrices(
        {
          isin: normalizedIsin || undefined,
          symbol: schemeCode || undefined,
        },
        startDate,
        endDate
      );
    }

    if (type === 'STOCK' || type === 'ETF') {
      const normalizedSym = normalizeSymbol(instrument.symbol);
      if (!normalizedSym) return [];

      return this.stockProvider.getHistoricalPrices(
        {
          symbol: normalizedSym,
          isin: instrument.isin || undefined,
          exchange: instrument.exchange || undefined,
        },
        startDate,
        endDate
      );
    }

    return [];
  }

  /**
   * Search instruments across free providers
   */
  static async searchProviders(query: string, type?: string, exchange?: string): Promise<InstrumentSearchResult[]> {
    if (!query || query.trim().length < 2) return [];

    const results: InstrumentSearchResult[] = [];
    const normalizedType = type?.trim().toUpperCase();

    if (!normalizedType || normalizedType === 'MUTUAL_FUND') {
      try {
        const mfResults = await this.amfiProvider.searchInstruments(query, type, exchange);
        results.push(...mfResults);
      } catch {
        // Continue to stock provider on error
      }
    }

    if (!normalizedType || normalizedType === 'STOCK' || normalizedType === 'ETF') {
      try {
        const stockResults = await this.stockProvider.searchInstruments(query, type, exchange);
        results.push(...stockResults);
      } catch {
        // Ignore
      }
    }

    return results;
  }
}
