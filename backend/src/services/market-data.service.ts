import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import {
  isValidPrice,
  VALID_PRICE_SOURCES,
  ValidPriceSource,
} from '../utils/instrument-utils.ts';
import {
  isInternalOrSensitiveError,
  isProductionMode,
  logSafeServerError,
  sanitizeSensitiveText,
} from '../middleware/error.middleware.ts';

export interface MarketPriceRecord {
  id: string;
  instrumentId: string;
  price: string;
  currency: string;
  priceTimestamp: string;
  source: string;
  createdAt: string;
}

export class MarketDataService {
  /**
   * Record a new market price observation for an instrument.
   * Enforces user ownership of the target instrument, strict Decimal.js non-negative validation,
   * explicit source attribution, and timezone-aware timestamps.
   * Deduplication on (instrument_id, price_timestamp) prevents duplicates on repeated syncs.
   */
  static async recordPrice(
    userId: string,
    instrumentId: string,
    data: {
      price: string | number;
      currency?: string;
      priceTimestamp?: string | Date;
      source?: string;
    }
  ): Promise<MarketPriceRecord> {
    const client = await getRawPgClient();

    // 1. Verify instrument exists and belongs to the authenticated user
    const instCheck = await client.query(
      `SELECT id, currency, instrument_type as "instrumentType" FROM investment_instruments WHERE id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    if (instCheck.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const instrumentCurrency = instCheck.rows[0].currency || 'INR';
    const instrumentType = instCheck.rows[0].instrumentType || 'STOCK';

    // 2. Validate price with Decimal.js
    if (!isValidPrice(data.price)) {
      throw new Error('Market price must be a valid non-negative number');
    }

    const decPrice = new Decimal(String(data.price).trim());
    if (decPrice.isNegative() || !decPrice.isFinite()) {
      throw new Error('Market price cannot be negative');
    }

    // Mutual funds often have 4 decimal places (e.g. 82.4510)
    const formattedPrice = instrumentType === 'MUTUAL_FUND' ? decPrice.toFixed(4) : decPrice.toFixed(2);

    // 3. Validate source
    const rawSource = (data.source || 'MANUAL').trim().toUpperCase();
    const source: ValidPriceSource = VALID_PRICE_SOURCES.includes(rawSource as any)
      ? (rawSource as ValidPriceSource)
      : 'OTHER';

    // 4. Validate timestamp
    let tsDate: Date;
    if (data.priceTimestamp) {
      tsDate = new Date(data.priceTimestamp);
      if (isNaN(tsDate.getTime())) {
        throw new Error('Invalid price timestamp');
      }
    } else {
      tsDate = new Date();
    }

    const currency = (data.currency || instrumentCurrency || 'INR').trim().toUpperCase();

    // 5. Insert into market_prices with ON CONFLICT deduplication
    const res = await client.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (instrument_id, price_timestamp)
       DO UPDATE SET price = EXCLUDED.price, currency = EXCLUDED.currency, source = EXCLUDED.source
       RETURNING id, instrument_id as "instrumentId", price, currency,
                 price_timestamp as "priceTimestamp", source, created_at as "createdAt"`,
      [instrumentId, formattedPrice, currency, tsDate.toISOString(), source]
    );

    const priceRecord = res.rows[0];

    // 6. Automatically recalculate current_value on active holdings using Decimal.js precision
    try {
      const holdingsRes = await client.query(
        `SELECT id, quantity::text as quantity 
         FROM investment_holdings 
         WHERE instrument_id = $1 AND user_id = $2 AND is_active = TRUE`,
        [instrumentId, userId]
      );

      for (const h of holdingsRes.rows) {
        const qty = new Decimal(h.quantity || '0');
        const curVal = qty.times(decPrice).toFixed(2);
        await client.query(
          `UPDATE investment_holdings
           SET current_price = $1, current_value = $2, updated_at = NOW()
           WHERE id = $3 AND user_id = $4`,
          [formattedPrice, curVal, h.id, userId]
        );
      }
    } catch {
      // Non-blocking holdings update
    }

    return priceRecord;
  }

  /**
   * Refresh price for a single instrument from appropriate free provider (AMFI / Yahoo Finance)
   */
  static async refreshInstrumentPrice(
    userId: string,
    instrumentId: string
  ): Promise<{
    success: boolean;
    updated: boolean;
    status: 'SUCCESS' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'UNSUPPORTED';
    message: string;
    latestPrice?: MarketPriceRecord | null;
    source?: string;
  }> {
    const client = await getRawPgClient();

    // 1. Get instrument
    const instRes = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, metadata, is_active as "isActive"
       FROM investment_instruments
       WHERE id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    if (instRes.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const instrument = instRes.rows[0];
    const existingPrice = await this.getLatestPrice(userId, instrumentId);

    // 2. Fetch from MarketDataManager
    const { MarketDataManager } = await import('./providers/market-data.manager.ts');
    const result = await MarketDataManager.fetchLatestPrice(instrument);

    if (!result.success || !result.quote) {
      return {
        success: false,
        updated: false,
        status: result.status,
        message: result.message || 'Market data unavailable.',
        latestPrice: existingPrice,
        source: existingPrice?.source,
      };
    }

    // 3. Update metadata if provider discovered identifiers (e.g. providerSymbol, amfiSchemeCode)
    if (result.metadataUpdates && Object.keys(result.metadataUpdates).length > 0) {
      const mergedMeta = { ...(instrument.metadata || {}), ...result.metadataUpdates };
      await client.query(
        `UPDATE investment_instruments
         SET metadata = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [JSON.stringify(mergedMeta), instrumentId, userId]
      );
    }

    // 4. Record new market price observation
    const newPriceRecord = await this.recordPrice(userId, instrumentId, {
      price: result.quote.price,
      currency: result.quote.currency || instrument.currency || 'INR',
      priceTimestamp: result.quote.timestamp,
      source: result.quote.source,
    });

    return {
      success: true,
      updated: true,
      status: 'SUCCESS',
      message: `Price successfully refreshed from ${result.quote.source}`,
      latestPrice: newPriceRecord,
      source: result.quote.source,
    };
  }

  /**
   * Sync historical daily prices / NAVs for an instrument across a date range
   */
  static async syncHistoricalPrices(
    userId: string,
    instrumentId: string,
    startDate: Date | string,
    endDate: Date | string
  ): Promise<{
    count: number;
    syncedRecords: MarketPriceRecord[];
  }> {
    const client = await getRawPgClient();

    // 1. Verify instrument ownership
    const instRes = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, metadata, is_active as "isActive"
       FROM investment_instruments
       WHERE id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    if (instRes.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const instrument = instRes.rows[0];
    const sDate = typeof startDate === 'string' ? new Date(startDate) : startDate;
    const eDate = typeof endDate === 'string' ? new Date(endDate) : endDate;

    const { MarketDataManager } = await import('./providers/market-data.manager.ts');
    const pricePoints = await MarketDataManager.fetchHistoricalPrices(instrument, sDate, eDate);

    const syncedRecords: MarketPriceRecord[] = [];
    const instrumentCurrency = instrument.currency || 'INR';

    for (const pt of pricePoints) {
      try {
        const decPrice = new Decimal(pt.price);
        if (!decPrice.isFinite() || decPrice.isNegative()) continue;

        const formattedPrice =
          instrument.instrumentType === 'MUTUAL_FUND' ? decPrice.toFixed(4) : decPrice.toFixed(2);

        const res = await client.query(
          `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (instrument_id, price_timestamp)
           DO UPDATE SET price = EXCLUDED.price, currency = EXCLUDED.currency, source = EXCLUDED.source
           RETURNING id, instrument_id as "instrumentId", price, currency,
                     price_timestamp as "priceTimestamp", source, created_at as "createdAt"`,
          [
            instrumentId,
            formattedPrice,
            instrumentCurrency,
            pt.timestamp.toISOString(),
            pt.source || (instrument.instrumentType === 'MUTUAL_FUND' ? 'MFAPI' : 'YAHOO_FINANCE'),
          ]
        );

        if (res.rows.length > 0) {
          syncedRecords.push(res.rows[0]);
        }
      } catch {
        // Continue with other points
      }
    }

    return {
      count: syncedRecords.length,
      syncedRecords,
    };
  }

  /**
   * Manual refresh of all active holdings for user
   * Groups by distinct instrument IDs, updates prices once per instrument, and updates all holding accounts.
   */
  static async refreshUserHoldingsPrices(
    userId: string,
    investmentAccountId?: string
  ): Promise<{
    total: number;
    updated: number;
    failed: number;
    skipped: number;
    results: Array<{
      instrumentId: string;
      instrumentName: string;
      symbol?: string | null;
      isin?: string | null;
      status: string;
      message: string;
      price?: string | null;
      source?: string | null;
    }>;
  }> {
    const client = await getRawPgClient();

    let query = `
      SELECT DISTINCT ON (i.id)
        i.id, i.name, i.instrument_type as "instrumentType", i.symbol, i.isin,
        i.exchange, i.currency, i.metadata
      FROM investment_holdings h
      JOIN investment_instruments i ON i.id = h.instrument_id
      JOIN investment_accounts a ON a.id = h.investment_account_id
      WHERE h.user_id = $1 AND h.is_active = TRUE AND i.is_active = TRUE AND a.is_active = TRUE
    `;
    const params: any[] = [userId];

    if (investmentAccountId) {
      params.push(investmentAccountId);
      query += ` AND h.investment_account_id = $2`;
    }

    const res = await client.query(query, params);
    const instruments = res.rows;

    let updated = 0;
    let failed = 0;
    let skipped = 0;
    const results: any[] = [];

    for (const inst of instruments) {
      try {
        const refreshRes = await this.refreshInstrumentPrice(userId, inst.id);
        if (refreshRes.updated) {
          updated++;
          results.push({
            instrumentId: inst.id,
            instrumentName: inst.name,
            symbol: inst.symbol,
            isin: inst.isin,
            status: 'UPDATED',
            message: refreshRes.message,
            price: refreshRes.latestPrice?.price,
            source: refreshRes.source,
          });
        } else if (refreshRes.status === 'UNSUPPORTED') {
          skipped++;
          results.push({
            instrumentId: inst.id,
            instrumentName: inst.name,
            symbol: inst.symbol,
            isin: inst.isin,
            status: 'SKIPPED',
            message: refreshRes.message,
            price: refreshRes.latestPrice?.price,
            source: refreshRes.source,
          });
        } else {
          failed++;
          results.push({
            instrumentId: inst.id,
            instrumentName: inst.name,
            symbol: inst.symbol,
            isin: inst.isin,
            status: refreshRes.status,
            message: refreshRes.message,
            price: refreshRes.latestPrice?.price,
            source: refreshRes.source,
          });
        }
      } catch (err: unknown) {
        failed++;
        logSafeServerError('MarketDataService:RefreshInstrument', err);
        const safeMessage =
          isProductionMode() && isInternalOrSensitiveError(err)
            ? 'Price refresh temporarily unavailable.'
            : sanitizeSensitiveText(err) || 'Refresh error';
        results.push({
          instrumentId: inst.id,
          instrumentName: inst.name,
          symbol: inst.symbol,
          isin: inst.isin,
          status: 'ERROR',
          message: safeMessage,
        });
      }
    }

    return {
      total: instruments.length,
      updated,
      failed,
      skipped,
      results,
    };
  }

  /**
   * Search instruments across free external providers
   */
  static async searchMarketData(query: string, type?: string, exchange?: string) {
    const { MarketDataManager } = await import('./providers/market-data.manager.ts');
    return MarketDataManager.searchProviders(query, type, exchange);
  }

  /**
   * Get the latest market price observation for an instrument.
   * Returns null if no price observation exists (Price unavailable).
   */
  static async getLatestPrice(
    userId: string,
    instrumentId: string
  ): Promise<MarketPriceRecord | null> {
    const client = await getRawPgClient();

    // Verify instrument ownership
    const instCheck = await client.query(
      `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    if (instCheck.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const res = await client.query(
      `SELECT id, instrument_id as "instrumentId", price, currency,
              price_timestamp as "priceTimestamp", source, created_at as "createdAt"
       FROM market_prices
       WHERE instrument_id = $1
       ORDER BY price_timestamp DESC, created_at DESC
       LIMIT 1`,
      [instrumentId]
    );

    if (res.rows.length === 0) {
      return null;
    }

    return res.rows[0];
  }

  /**
   * Get price history for an instrument over time.
   * Does not overwrite historical observations.
   */
  static async getPriceHistory(
    userId: string,
    instrumentId: string,
    options?: {
      limit?: number;
      startDate?: string;
      endDate?: string;
    }
  ): Promise<MarketPriceRecord[]> {
    const client = await getRawPgClient();

    // Verify instrument ownership
    const instCheck = await client.query(
      `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    if (instCheck.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const conditions: string[] = ['instrument_id = $1'];
    const params: any[] = [instrumentId];

    if (options?.startDate) {
      params.push(options.startDate);
      conditions.push(`price_timestamp >= $${params.length}`);
    }

    if (options?.endDate) {
      params.push(options.endDate);
      conditions.push(`price_timestamp <= $${params.length}`);
    }

    const limit = options?.limit && options.limit > 0 ? Math.min(options.limit, 1000) : 100;
    params.push(limit);

    const query = `
      SELECT id, instrument_id as "instrumentId", price, currency,
             price_timestamp as "priceTimestamp", source, created_at as "createdAt"
      FROM market_prices
      WHERE ${conditions.join(' AND ')}
      ORDER BY price_timestamp DESC, created_at DESC
      LIMIT $${params.length}
    `;

    const res = await client.query(query, params);
    return res.rows;
  }

  /**
   * Batch get latest prices for multiple instrument IDs (e.g. for portfolio holdings).
   */
  static async getLatestPricesForInstruments(
    userId: string,
    instrumentIds: string[]
  ): Promise<Record<string, MarketPriceRecord>> {
    if (!instrumentIds || instrumentIds.length === 0) {
      return {};
    }

    const client = await getRawPgClient();

    // Query DISTINCT ON (instrument_id)
    const query = `
      SELECT DISTINCT ON (mp.instrument_id)
        mp.id, mp.instrument_id as "instrumentId", mp.price, mp.currency,
        mp.price_timestamp as "priceTimestamp", mp.source, mp.created_at as "createdAt"
      FROM market_prices mp
      JOIN investment_instruments ii ON ii.id = mp.instrument_id
      WHERE ii.user_id = $1 AND mp.instrument_id = ANY($2::uuid[])
      ORDER BY mp.instrument_id, mp.price_timestamp DESC, mp.created_at DESC
    `;

    const res = await client.query(query, [userId, instrumentIds]);
    const map: Record<string, MarketPriceRecord> = {};
    for (const row of res.rows) {
      map[row.instrumentId] = row;
    }
    return map;
  }
}
