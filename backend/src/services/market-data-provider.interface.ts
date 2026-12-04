/**
 * PHASE 2C: Abstract Market Data Provider Interface
 * 
 * Prepares the architectural foundation for future provider-based market data.
 * The Instrument Master remains provider-independent.
 * Providers (e.g. NSE, BSE, Yahoo Finance, AMFI) will implement this interface.
 * NO live provider API calls are made in Phase 2C.
 */

export interface MarketQuote {
  symbol?: string | null;
  isin?: string | null;
  exchange?: string | null;
  price: string; // Authoritative decimal string
  currency: string;
  timestamp: Date;
  source: string;
  change?: string | null;
  changePercent?: string | null;
}

export interface HistoricalPricePoint {
  date: string; // YYYY-MM-DD
  price: string; // Authoritative decimal string
  timestamp: Date;
  source: string;
}

export interface FundNavQuote {
  isin?: string | null;
  schemeCode?: string | null;
  nav: string; // Authoritative decimal string
  navDate: string; // YYYY-MM-DD
  currency: string;
  source: string;
}

export interface InstrumentSearchResult {
  name: string;
  symbol?: string | null;
  isin?: string | null;
  exchange?: string | null;
  instrumentType: string;
  source: string;
}

export interface MarketDataProvider {
  readonly name: string;
  getQuote(identifier: { symbol?: string; isin?: string; exchange?: string }): Promise<MarketQuote | null>;
  getHistoricalPrices(
    identifier: { symbol?: string; isin?: string; exchange?: string },
    startDate: Date,
    endDate: Date
  ): Promise<HistoricalPricePoint[]>;
  getFundNAV(identifier: { isin?: string; schemeCode?: string }): Promise<FundNavQuote | null>;
  searchInstruments(query: string, type?: string, exchange?: string): Promise<InstrumentSearchResult[]>;
}
