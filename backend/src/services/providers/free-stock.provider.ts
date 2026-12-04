import { YahooFinanceDailyProvider } from './yahoo-finance.provider.ts';
import { MarketDataProvider } from '../market-data-provider.interface.ts';

/**
 * FreeStockMarketDataProvider alias / wrapper for YahooFinanceDailyProvider
 */
export class FreeStockMarketDataProvider extends YahooFinanceDailyProvider implements MarketDataProvider {
  // Inherits all daily closing price extraction, historical retrieval, and mock management
}
