import { getRawPgClient, executeTransaction } from '../db/index.ts';
import Decimal from 'decimal.js';
import {
  normalizeSymbol,
  normalizeIsin,
  normalizeExchange,
  isValidIsin,
  VALID_INSTRUMENT_TYPES,
} from '../utils/instrument-utils.ts';
import { MarketDataService } from './market-data.service.ts';
import { inferTaxAssetType } from '../utils/tax-rules.ts';
import {
  validateCalendarDate,
  getBusinessDateString,
  getCalendarDateString,
  isFutureEffectiveDate,
} from '../utils/validation.ts';
import { assertNoActiveSIPsForEntity } from '../utils/sip-utils.ts';

export class InvestmentInstrumentsService {
  /**
   * List instruments for an authenticated user
   */
  static async listInstruments(
    userId: string,
    filters?: {
      instrumentType?: string;
      includeInactive?: boolean;
      search?: string;
      exchange?: string;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['user_id = $1'];
    const params: any[] = [userId];

    if (!filters?.includeInactive) {
      conditions.push('is_active = TRUE');
    }

    if (filters?.instrumentType) {
      params.push(filters.instrumentType);
      conditions.push(`instrument_type = $${params.length}`);
    }

    if (filters?.exchange) {
      params.push(filters.exchange.toUpperCase());
      conditions.push(`exchange = $${params.length}`);
    }

    if (filters?.search) {
      params.push(`%${filters.search.trim()}%`);
      conditions.push(
        `(name ILIKE $${params.length} OR symbol ILIKE $${params.length} OR isin ILIKE $${params.length})`
      );
    }

    const query = `
      SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
             symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
             tax_asset_type as "taxAssetType",
             metadata, is_active as "isActive",
             created_at as "createdAt", updated_at as "updatedAt"
      FROM investment_instruments
      WHERE ${conditions.join(' AND ')}
      ORDER BY name ASC
    `;

    const res = await client.query(query, params);
    const instruments = res.rows;

    if (instruments.length > 0) {
      const ids = instruments.map((i: any) => i.id);
      const latestPrices = await MarketDataService.getLatestPricesForInstruments(userId, ids);
      return instruments.map((inst: any) => ({
        ...inst,
        latestPrice: latestPrices[inst.id] || null,
      }));
    }

    return instruments;
  }

  /**
   * Find an active instrument by ISIN, optionally excluding a specific ID
   */
  static async findActiveByIsin(userId: string, isin: string, excludeId?: string | null) {
    const normalizedIsin = normalizeIsin(isin);
    if (!normalizedIsin) return null;
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
              tax_asset_type as "taxAssetType",
              metadata, is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM investment_instruments
       WHERE user_id = $1 AND isin = $2 AND is_active = TRUE AND ($3::uuid IS NULL OR id != $3::uuid)
       LIMIT 1`,
      [userId, normalizedIsin, excludeId || null]
    );
    return res.rows.length > 0 ? res.rows[0] : null;
  }

  /**
   * Find an active instrument by symbol, instrument_type, and exchange, optionally excluding a specific ID
   */
  static async findActiveBySymbol(
    userId: string,
    symbol: string,
    instrumentType: string,
    exchange?: string | null,
    excludeId?: string | null
  ) {
    const normalizedSymbol = normalizeSymbol(symbol);
    const normalizedType = instrumentType?.trim().toUpperCase();
    const normalizedExchange = normalizeExchange(exchange);

    if (!normalizedSymbol || !normalizedType) return null;

    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
              tax_asset_type as "taxAssetType",
              metadata, is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM investment_instruments
       WHERE user_id = $1 
         AND instrument_type = $2 
         AND COALESCE(exchange, '') = COALESCE($3, '') 
         AND symbol = $4 
         AND is_active = TRUE
         AND ($5::uuid IS NULL OR id != $5::uuid)
       LIMIT 1`,
      [userId, normalizedType, normalizedExchange, normalizedSymbol, excludeId || null]
    );
    return res.rows.length > 0 ? res.rows[0] : null;
  }

  /**
   * Find an active instrument by ISIN or (symbol + type + exchange) identity, optionally excluding a specific ID
   */
  static async findActiveInstrument(
    userId: string,
    criteria: {
      isin?: string | null;
      symbol?: string | null;
      instrumentType?: string | null;
      exchange?: string | null;
      excludeId?: string | null;
    }
  ) {
    if (criteria.isin) {
      const isinMatch = await this.findActiveByIsin(userId, criteria.isin, criteria.excludeId);
      if (isinMatch) return isinMatch;
    }
    if (criteria.symbol && criteria.instrumentType) {
      const symbolMatch = await this.findActiveBySymbol(
        userId,
        criteria.symbol,
        criteria.instrumentType,
        criteria.exchange,
        criteria.excludeId
      );
      if (symbolMatch) return symbolMatch;
    }
    return null;
  }

  /**
   * Search instruments in the local Instrument Master
   */
  static async searchInstruments(
    userId: string,
    query?: string,
    type?: string,
    exchange?: string
  ) {
    const client = await getRawPgClient();
    const trimmed = query?.trim() || '';

    const conditions: string[] = ['user_id = $1', 'is_active = TRUE'];
    const params: any[] = [userId];

    if (type) {
      params.push(type.toUpperCase());
      conditions.push(`instrument_type = $${params.length}`);
    }

    if (exchange) {
      params.push(exchange.toUpperCase());
      conditions.push(`exchange = $${params.length}`);
    }

    let sqlQuery = '';
    if (trimmed) {
      // Query exists: search name, symbol, isin and prioritize matching
      params.push(`%${trimmed}%`);
      const searchParamIndex = params.length;
      conditions.push(
        `(name ILIKE $${searchParamIndex} OR symbol ILIKE $${searchParamIndex} OR isin ILIKE $${searchParamIndex} OR EXISTS (
           SELECT 1 FROM instrument_identifier_history h
           WHERE h.instrument_id = investment_instruments.id
             AND (h.old_value ILIKE $${searchParamIndex} OR h.new_value ILIKE $${searchParamIndex})
         ))`
      );

      sqlQuery = `
        SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
               symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
               tax_asset_type as "taxAssetType",
               metadata, is_active as "isActive",
               created_at as "createdAt", updated_at as "updatedAt"
        FROM investment_instruments
        WHERE ${conditions.join(' AND ')}
        ORDER BY 
          CASE 
            WHEN symbol ILIKE $${searchParamIndex} THEN 1
            WHEN name ILIKE $${searchParamIndex} THEN 2
            WHEN isin ILIKE $${searchParamIndex} THEN 3
            ELSE 4
          END,
          name ASC
        LIMIT 50
      `;
    } else {
      // Empty query: return the user's active instruments ordered by name ASC
      // Do NOT use $2 or any unbound SQL parameter
      sqlQuery = `
        SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
               symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
               tax_asset_type as "taxAssetType",
               metadata, is_active as "isActive",
               created_at as "createdAt", updated_at as "updatedAt"
        FROM investment_instruments
        WHERE ${conditions.join(' AND ')}
        ORDER BY name ASC
        LIMIT 50
      `;
    }

    const res = await client.query(sqlQuery, params);
    const instruments = res.rows;

    if (instruments.length > 0) {
      const ids = instruments.map((i: any) => i.id);
      const latestPrices = await MarketDataService.getLatestPricesForInstruments(userId, ids);
      return instruments.map((inst: any) => ({
        ...inst,
        latestPrice: latestPrices[inst.id] || null,
      }));
    }

    return instruments;
  }

  /**
   * Get single instrument by ID with latest price if available
   */
  static async getInstrumentById(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
              tax_asset_type as "taxAssetType",
              metadata, is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM investment_instruments
       WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (res.rows.length === 0) {
      return null;
    }

    const instrument = res.rows[0];
    const latestPrice = await MarketDataService.getLatestPrice(userId, id);

    return {
      ...instrument,
      latestPrice,
    };
  }

  /**
   * Create a new investment instrument with duplicate prevention & race condition safety
   */
  static async createInstrument(
    userId: string,
    data: {
      name: string;
      instrumentType: string;
      symbol?: string | null;
      isin?: string | null;
      exchange?: string | null;
      currency?: string;
      assetClass?: string | null;
      category?: string | null;
      metadata?: any;
      isActive?: boolean;
    }
  ) {
    // 1. Validate instrument type
    const normalizedType = data.instrumentType?.trim().toUpperCase();
    if (!VALID_INSTRUMENT_TYPES.includes(normalizedType as any)) {
      throw new Error(
        `Invalid instrument type '${data.instrumentType}'. Allowed types: ${VALID_INSTRUMENT_TYPES.join(', ')}`
      );
    }

    // 2. Normalize and validate symbol
    const normalizedSymbol = normalizeSymbol(data.symbol);

    // 3. Normalize and validate exchange
    const normalizedExchange = normalizeExchange(data.exchange);

    // 4. Normalize and validate ISIN (optional, but if provided, must be valid 12-char format)
    const normalizedIsin = normalizeIsin(data.isin);
    if (normalizedIsin) {
      if (!isValidIsin(normalizedIsin)) {
        throw new Error(
          `Invalid ISIN format '${data.isin}'. ISIN must be a 12-character alphanumeric code starting with a 2-letter country code (e.g. INE002A01018).`
        );
      }
    }

    // 5. Independent duplicate identity checks before inserting
    let isinMatch: any = null;
    if (normalizedIsin) {
      isinMatch = await this.findActiveByIsin(userId, normalizedIsin);
    }

    let symbolMatch: any = null;
    if (normalizedSymbol && normalizedType) {
      symbolMatch = await this.findActiveBySymbol(
        userId,
        normalizedSymbol,
        normalizedType,
        normalizedExchange
      );
    }

    // Check for identity conflict: ISIN matches one existing instrument, symbol matches a DIFFERENT existing instrument
    if (isinMatch && symbolMatch) {
      if (isinMatch.id !== symbolMatch.id) {
        throw new Error(
          'Instrument identity conflict: the supplied ISIN and symbol refer to different existing instruments.'
        );
      }
      // Both match the same canonical instrument
      const latestPrice = await MarketDataService.getLatestPrice(userId, isinMatch.id);
      return {
        ...isinMatch,
        latestPrice,
      };
    }

    if (isinMatch) {
      const latestPrice = await MarketDataService.getLatestPrice(userId, isinMatch.id);
      return {
        ...isinMatch,
        latestPrice,
      };
    }

    if (symbolMatch) {
      const latestPrice = await MarketDataService.getLatestPrice(userId, symbolMatch.id);
      return {
        ...symbolMatch,
        latestPrice,
      };
    }

    const client = await getRawPgClient();
    const metadataStr =
      data.metadata && typeof data.metadata === 'object'
        ? JSON.stringify(data.metadata)
        : data.metadata || null;

    const inferredTaxType = inferTaxAssetType({
      instrumentType: normalizedType,
      symbol: normalizedSymbol,
      name: data.name,
      assetClass: data.assetClass,
      category: data.category,
      taxAssetType: (data as any).taxAssetType,
    });

    try {
      const res = await client.query(
        `INSERT INTO investment_instruments (user_id, name, instrument_type, symbol, isin, exchange, currency, asset_class, category, tax_asset_type, metadata, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, user_id as "userId", name, instrument_type as "instrumentType",
                   symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
                   tax_asset_type as "taxAssetType",
                   metadata, is_active as "isActive",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [
          userId,
          data.name.trim(),
          normalizedType,
          normalizedSymbol,
          normalizedIsin,
          normalizedExchange,
          data.currency || 'INR',
          data.assetClass?.trim() || null,
          data.category?.trim() || null,
          inferredTaxType,
          metadataStr,
          data.isActive ?? true,
        ]
      );

      return {
        ...res.rows[0],
        latestPrice: null,
      };
    } catch (err: any) {
      // 6. Handle race-condition conflict gracefully (unique constraint violation)
      if (
        err.code === '23505' ||
        err.message?.includes('duplicate key') ||
        err.message?.includes('unique constraint') ||
        err.message?.includes('uq_inv_inst')
      ) {
        if (err.message?.includes('uq_inv_inst_user_isin') || err.constraint === 'uq_inv_inst_user_isin') {
          if (normalizedIsin) {
            const canonical = await this.findActiveByIsin(userId, normalizedIsin);
            if (canonical) {
              const latestPrice = await MarketDataService.getLatestPrice(userId, canonical.id);
              return {
                ...canonical,
                latestPrice,
              };
            }
          }
          throw new Error('An active instrument with this ISIN already exists.');
        }

        if (err.message?.includes('uq_inv_inst_user_sym') || err.constraint === 'uq_inv_inst_user_sym') {
          if (normalizedSymbol && normalizedType) {
            const canonical = await this.findActiveBySymbol(
              userId,
              normalizedSymbol,
              normalizedType,
              normalizedExchange
            );
            if (canonical) {
              const latestPrice = await MarketDataService.getLatestPrice(userId, canonical.id);
              return {
                ...canonical,
                latestPrice,
              };
            }
          }
          throw new Error('An active instrument with this symbol, type and exchange already exists.');
        }

        // General fallback lookup
        const canonical = await this.findActiveInstrument(userId, {
          isin: normalizedIsin,
          symbol: normalizedSymbol,
          instrumentType: normalizedType,
          exchange: normalizedExchange,
        });
        if (canonical) {
          const latestPrice = await MarketDataService.getLatestPrice(userId, canonical.id);
          return {
            ...canonical,
            latestPrice,
          };
        }
      }
      throw err;
    }
  }

  /**
   * Update investment instrument with duplicate protection and graceful conflict handling
   */
  static async updateInstrument(
    userId: string,
    id: string,
    data: {
      name?: string;
      instrumentType?: string;
      symbol?: string | null;
      isin?: string | null;
      exchange?: string | null;
      currency?: string;
      assetClass?: string | null;
      category?: string | null;
      taxAssetType?: string | null;
      metadata?: any;
      isActive?: boolean;
      effectiveDate?: string | null;
      changeReason?: string | null;
    }
  ) {
    const existing = await this.getInstrumentById(userId, id);
    if (!existing) {
      throw new Error('Investment instrument not found or access denied');
    }

    let normalizedType: string | null = null;
    if (data.instrumentType !== undefined) {
      normalizedType = data.instrumentType.trim().toUpperCase();
      if (!VALID_INSTRUMENT_TYPES.includes(normalizedType as any)) {
        throw new Error(
          `Invalid instrument type '${data.instrumentType}'. Allowed types: ${VALID_INSTRUMENT_TYPES.join(', ')}`
        );
      }
    }

    let normalizedSymbol: string | null = null;
    if (data.symbol !== undefined) {
      normalizedSymbol = normalizeSymbol(data.symbol);
    }

    let normalizedExchange: string | null = null;
    if (data.exchange !== undefined) {
      normalizedExchange = normalizeExchange(data.exchange);
    }

    let normalizedIsin: string | null = null;
    if (data.isin !== undefined) {
      normalizedIsin = normalizeIsin(data.isin);
      if (normalizedIsin && !isValidIsin(normalizedIsin)) {
        throw new Error(
          `Invalid ISIN format '${data.isin}'. ISIN must be a 12-character alphanumeric code starting with a 2-letter country code (e.g. INE002A01018).`
        );
      }
    }

    // Conflict & duplicate checks before updating
    const targetType = normalizedType || existing.instrumentType;
    const targetExchange =
      data.exchange !== undefined
        ? normalizedExchange
        : existing.exchange;

    let isinMatch: any = null;
    if (normalizedIsin) {
      isinMatch = await this.findActiveByIsin(userId, normalizedIsin);
    }

    let symbolMatch: any = null;
    if (normalizedSymbol && targetType) {
      symbolMatch = await this.findActiveBySymbol(
        userId,
        normalizedSymbol,
        targetType,
        targetExchange
      );
    }

    // Check for identity conflict: ISIN matches one existing instrument and symbol matches a different existing instrument
    if (
      isinMatch &&
      symbolMatch &&
      isinMatch.id !== id &&
      symbolMatch.id !== id &&
      isinMatch.id !== symbolMatch.id
    ) {
      throw new Error(
        'Instrument identity conflict: the supplied ISIN and symbol refer to different existing instruments.'
      );
    }

    if (symbolMatch && symbolMatch.id !== id) {
      throw new Error('An active instrument with this symbol, type and exchange already exists.');
    }

    if (isinMatch && isinMatch.id !== id) {
      throw new Error('An active instrument with this ISIN already exists.');
    }

    // Detect if symbol or isin actually changed
    const symbolWillChange =
      data.symbol !== undefined && normalizedSymbol !== normalizeSymbol(existing.symbol);
    const isinWillChange =
      data.isin !== undefined && normalizedIsin !== normalizeIsin(existing.isin);

    // BLOCKER ENFORCEMENT: Cannot bypass identifier history!
    if (symbolWillChange || isinWillChange) {
      if (!data.effectiveDate || !data.effectiveDate.trim()) {
        throw new Error(
          'Changing symbol or ISIN requires a valid effectiveDate. Updating identifiers directly without recording identifier history is prohibited.'
        );
      }
      if (isFutureEffectiveDate(data.effectiveDate)) {
        const effectiveDateStr = getCalendarDateString(data.effectiveDate);
        const todayBusinessDate = getBusinessDateString();
        throw new Error(
          `Effective date (${effectiveDateStr}) cannot be later than the current business date (${todayBusinessDate}). Future effective dates are not permitted.`
        );
      }
    }

    const updatedRow = await executeTransaction(async (txClient) => {
      // 1. Lock instrument row
      const lockedInst = await txClient.query(
        `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [id, userId]
      );
      if (lockedInst.rows.length === 0) {
        throw new Error('Investment instrument not found or access denied');
      }

      // Option A (M6-06): Block deactivation when one or more active SIP plans are linked
      if (data.isActive === false) {
        await assertNoActiveSIPsForEntity(txClient, userId, 'INSTRUMENT', id);
      }

      // 2. If symbol changed, execute identifier change and record history
      if (symbolWillChange && normalizedSymbol) {
        await this.changeIdentifierInternal(txClient, userId, id, {
          identifierType: 'SYMBOL',
          newValue: normalizedSymbol,
          effectiveDate: data.effectiveDate!,
          changeReason: data.changeReason,
        });
      }

      // 3. If ISIN changed, execute identifier change and record history
      if (isinWillChange && normalizedIsin) {
        await this.changeIdentifierInternal(txClient, userId, id, {
          identifierType: 'ISIN',
          newValue: normalizedIsin,
          effectiveDate: data.effectiveDate!,
          changeReason: data.changeReason,
        });
      }

      // 4. Update other instrument fields
      const metadataStr =
        data.metadata !== undefined
          ? typeof data.metadata === 'object' && data.metadata !== null
            ? JSON.stringify(data.metadata)
            : data.metadata || null
          : null;

      const res = await txClient.query(
        `UPDATE investment_instruments
         SET name = COALESCE($1, name),
             instrument_type = COALESCE($2, instrument_type),
             exchange = CASE WHEN $3::boolean THEN $4 ELSE exchange END,
             currency = COALESCE($5, currency),
             asset_class = CASE WHEN $6::boolean THEN $7 ELSE asset_class END,
             category = CASE WHEN $8::boolean THEN $9 ELSE category END,
             metadata = CASE WHEN $10::boolean THEN $11 ELSE metadata END,
             is_active = COALESCE($12, is_active),
             tax_asset_type = CASE WHEN $13::boolean THEN $14 ELSE tax_asset_type END,
             updated_at = NOW()
         WHERE id = $15 AND user_id = $16
         RETURNING id, user_id as "userId", name, instrument_type as "instrumentType",
                   symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
                   tax_asset_type as "taxAssetType",
                   metadata, is_active as "isActive",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [
          data.name ? data.name.trim() : null,
          normalizedType,
          data.exchange !== undefined, // $3 boolean flag
          normalizedExchange, // $4
          data.currency ?? null,
          data.assetClass !== undefined, // $6 boolean flag
          data.assetClass !== undefined ? (data.assetClass?.trim() || null) : null, // $7
          data.category !== undefined, // $8 boolean flag
          data.category !== undefined ? (data.category?.trim() || null) : null, // $9
          data.metadata !== undefined, // $10 boolean flag
          metadataStr, // $11
          data.isActive ?? null, // $12
          data.taxAssetType !== undefined, // $13 boolean flag
          data.taxAssetType !== undefined ? (data.taxAssetType?.trim().toUpperCase() || null) : null, // $14
          id, // $15
          userId, // $16
        ]
      );

      return res.rows[0];
    });

    const latestPrice = await MarketDataService.getLatestPrice(userId, id);

    return {
      ...updatedRow,
      latestPrice,
    };
  }

  /**
   * Preview proposed symbol or ISIN change without mutating database
   */
  static async previewChangeIdentifier(
    userId: string,
    instrumentId: string,
    data: {
      identifierType: 'SYMBOL' | 'ISIN';
      newValue: string;
      effectiveDate: string;
      changeReason?: string | null;
    }
  ) {
    const existing = await this.getInstrumentById(userId, instrumentId);
    if (!existing) {
      throw new Error('Investment instrument not found or access denied');
    }

    const effectiveDateObj = validateCalendarDate(data.effectiveDate);
    const effectiveDateStr = getCalendarDateString(effectiveDateObj);
    const todayBusinessDate = getBusinessDateString();
    if (effectiveDateStr > todayBusinessDate) {
      throw new Error(
        `Effective date (${effectiveDateStr}) cannot be later than the current business date (${todayBusinessDate}). Future effective dates are not permitted.`
      );
    }
    const idType = data.identifierType.toUpperCase() as 'SYMBOL' | 'ISIN';
    if (idType !== 'SYMBOL' && idType !== 'ISIN') {
      throw new Error("Invalid identifier type. Allowed types: 'SYMBOL' | 'ISIN'");
    }

    let normalizedNewValue: string;
    let currentValue: string | null;
    if (idType === 'ISIN') {
      normalizedNewValue = normalizeIsin(data.newValue) || '';
      if (!normalizedNewValue || !isValidIsin(normalizedNewValue)) {
        throw new Error(
          `Invalid ISIN format '${data.newValue}'. ISIN must be a 12-character alphanumeric code starting with a 2-letter country code (e.g. INE002A01018).`
        );
      }
      currentValue = normalizeIsin(existing.isin);
    } else {
      normalizedNewValue = normalizeSymbol(data.newValue) || '';
      if (!normalizedNewValue) {
        throw new Error('New symbol is required and cannot be empty.');
      }
      currentValue = normalizeSymbol(existing.symbol);
    }

    const warnings: string[] = [];
    let canApply = true;

    if (normalizedNewValue === currentValue) {
      warnings.push(`The proposed ${idType} '${normalizedNewValue}' is identical to the current active ${idType}.`);
      canApply = false;
    }

    const client = await getRawPgClient();
    if (idType === 'ISIN') {
      const dup = await client.query(
        `SELECT id, name FROM investment_instruments
         WHERE user_id = $1 AND is_active = TRUE AND isin = $2 AND id != $3`,
        [userId, normalizedNewValue, instrumentId]
      );
      if (dup.rows.length > 0) {
        warnings.push(`Another active instrument ('${dup.rows[0].name}') already has ISIN '${normalizedNewValue}'.`);
        canApply = false;
      }
    } else {
      const dup = await client.query(
        `SELECT id, name FROM investment_instruments
         WHERE user_id = $1 AND is_active = TRUE AND symbol = $2
           AND instrument_type = $3 AND COALESCE(exchange, '') = COALESCE($4, '') AND id != $5`,
        [userId, normalizedNewValue, existing.instrumentType, existing.exchange, instrumentId]
      );
      if (dup.rows.length > 0) {
        warnings.push(
          `Another active instrument ('${dup.rows[0].name}') with the same type and exchange already has symbol '${normalizedNewValue}'.`
        );
        canApply = false;
      }
    }

    // Check interval / history chronology
    const histRes = await client.query(
      `SELECT id, effective_from, effective_to, new_value, old_value
       FROM instrument_identifier_history
       WHERE instrument_id = $1 AND identifier_type = $2
       ORDER BY effective_from DESC`,
      [instrumentId, idType]
    );

    if (histRes.rows.length > 0) {
      const latestHist = histRes.rows[0];
      const latestEffectiveFrom = new Date(latestHist.effective_from);
      if (effectiveDateObj.getTime() <= latestEffectiveFrom.getTime()) {
        const fromStr = latestEffectiveFrom.toISOString().split('T')[0];
        warnings.push(
          `Effective date (${data.effectiveDate.trim()}) must be strictly after the start date of the existing active identifier period (${fromStr}).`
        );
        canApply = false;
      }
    }

    // Impact aggregation
    const holdRes = await client.query(
      `SELECT COALESCE(SUM(quantity), 0)::text as "totalQty",
              COALESCE(SUM(invested_amount), 0)::text as "totalInvested",
              COALESCE(SUM(current_value), 0)::text as "totalValue"
       FROM investment_holdings
       WHERE instrument_id = $1 AND user_id = $2 AND is_active = TRUE`,
      [instrumentId, userId]
    );

    const txRes = await client.query(
      `SELECT count(*)::int as count,
              MIN(transaction_date)::text as "earliestDate",
              MAX(transaction_date)::text as "latestDate"
       FROM investment_transactions
       WHERE instrument_id = $1 AND user_id = $2`,
      [instrumentId, userId]
    );

    const caRes = await client.query(
      `SELECT count(*)::int as count FROM corporate_actions
       WHERE (instrument_id = $1 OR source_instrument_id = $1) AND user_id = $2`,
      [instrumentId, userId]
    );

    const lotRes = await client.query(
      `SELECT count(*)::int as count FROM investment_transactions
       WHERE instrument_id = $1 AND user_id = $2 AND transaction_type IN ('BUY', 'CORPORATE_ACTION')`,
      [instrumentId, userId]
    );

    return {
      instrumentId,
      identifierType: idType,
      currentValue,
      proposedValue: normalizedNewValue,
      effectiveDate: data.effectiveDate.trim(),
      changeReason: data.changeReason?.trim() || null,
      impact: {
        holdingQuantity: holdRes.rows[0]?.totalQty || '0',
        investedAmount: holdRes.rows[0]?.totalInvested || '0.00',
        currentValue: holdRes.rows[0]?.totalValue || '0.00',
        transactionCount: txRes.rows[0]?.count || 0,
        earliestTransactionDate: txRes.rows[0]?.earliestDate || null,
        latestTransactionDate: txRes.rows[0]?.latestDate || null,
        openFifoLotsCount: lotRes.rows[0]?.count || 0,
        corporateActionCount: caRes.rows[0]?.count || 0,
      },
      canApply,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  /**
   * Internal transaction-bound identifier change implementation
   */
  static async changeIdentifierInternal(
    txClient: any,
    userId: string,
    instrumentId: string,
    data: {
      identifierType: 'SYMBOL' | 'ISIN';
      newValue: string;
      effectiveDate: string;
      changeReason?: string | null;
    }
  ) {
    // 1. Lock instrument row
    const instRes = await txClient.query(
      `SELECT * FROM investment_instruments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [instrumentId, userId]
    );
    if (instRes.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }
    const existing = instRes.rows[0];

    // 2. Calendar date validation
    const effectiveDateObj = validateCalendarDate(data.effectiveDate);
    const effectiveDateStr = getCalendarDateString(effectiveDateObj);
    const todayBusinessDate = getBusinessDateString();
    if (effectiveDateStr > todayBusinessDate) {
      throw new Error(
        `Effective date (${effectiveDateStr}) cannot be later than the current business date (${todayBusinessDate}). Future effective dates are not permitted.`
      );
    }
    const effectiveDateIso = effectiveDateObj.toISOString();

    const idType = data.identifierType.toUpperCase() as 'SYMBOL' | 'ISIN';
    if (idType !== 'SYMBOL' && idType !== 'ISIN') {
      throw new Error("Invalid identifier type. Allowed types: 'SYMBOL' | 'ISIN'");
    }

    let normalizedNewValue: string;
    let currentValue: string | null;
    if (idType === 'ISIN') {
      normalizedNewValue = normalizeIsin(data.newValue) || '';
      if (!normalizedNewValue || !isValidIsin(normalizedNewValue)) {
        throw new Error(
          `Invalid ISIN format '${data.newValue}'. ISIN must be a 12-character alphanumeric code starting with a 2-letter country code (e.g. INE002A01018).`
        );
      }
      currentValue = normalizeIsin(existing.isin);
    } else {
      normalizedNewValue = normalizeSymbol(data.newValue) || '';
      if (!normalizedNewValue) {
        throw new Error('New symbol is required and cannot be empty.');
      }
      currentValue = normalizeSymbol(existing.symbol);
    }

    // 3. No-op check
    if (normalizedNewValue === currentValue) {
      throw new Error(
        `The proposed ${idType} '${normalizedNewValue}' is identical to the current active ${idType}. No change to apply.`
      );
    }

    // 4. Duplicate checks across active instruments
    if (idType === 'ISIN') {
      const dup = await txClient.query(
        `SELECT id, name FROM investment_instruments
         WHERE user_id = $1 AND is_active = TRUE AND isin = $2 AND id != $3`,
        [userId, normalizedNewValue, instrumentId]
      );
      if (dup.rows.length > 0) {
        throw new Error('An active instrument with this ISIN already exists.');
      }
    } else {
      const dup = await txClient.query(
        `SELECT id, name FROM investment_instruments
         WHERE user_id = $1 AND is_active = TRUE AND symbol = $2
           AND instrument_type = $3 AND COALESCE(exchange, '') = COALESCE($4, '') AND id != $5`,
        [userId, normalizedNewValue, existing.instrument_type, existing.exchange, instrumentId]
      );
      if (dup.rows.length > 0) {
        throw new Error('An active instrument with this symbol, type and exchange already exists.');
      }
    }

    // 5. Query history with lock
    const activeHistRes = await txClient.query(
      `SELECT id, effective_from, effective_to, new_value, old_value
       FROM instrument_identifier_history
       WHERE instrument_id = $1 AND identifier_type = $2 AND user_id = $3
       ORDER BY effective_from DESC
       FOR UPDATE`,
      [instrumentId, idType, userId]
    );

    if (activeHistRes.rows.length > 0) {
      const latestHist = activeHistRes.rows[0];
      const latestEffectiveFrom = new Date(latestHist.effective_from);
      if (effectiveDateObj.getTime() <= latestEffectiveFrom.getTime()) {
        const fromStr = latestEffectiveFrom.toISOString().split('T')[0];
        throw new Error(
          `Effective date (${data.effectiveDate.trim()}) must be strictly after the start date of the active identifier period (${fromStr}). Overlapping or retroactively inverted intervals are not allowed.`
        );
      }

      // Close previous active record
      await txClient.query(
        `UPDATE instrument_identifier_history
         SET effective_to = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [effectiveDateIso, latestHist.id, userId]
      );
    }

    // 6. Insert new history record
    const historyInsertRes = await txClient.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, NULL, $7, NOW(), NOW())
       RETURNING id, user_id as "userId", instrument_id as "instrumentId",
                 identifier_type as "identifierType", old_value as "oldValue",
                 new_value as "newValue", effective_from as "effectiveFrom",
                 effective_to as "effectiveTo", change_reason as "changeReason",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        instrumentId,
        idType,
        currentValue,
        normalizedNewValue,
        effectiveDateIso,
        data.changeReason?.trim() || null,
      ]
    );

    // 7. Update investment_instruments table
    let updateSql: string;
    if (idType === 'ISIN') {
      updateSql = `UPDATE investment_instruments SET isin = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3 RETURNING *`;
    } else {
      updateSql = `UPDATE investment_instruments SET symbol = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3 RETURNING *`;
    }

    let updatedInstRes: any;
    try {
      updatedInstRes = await txClient.query(updateSql, [normalizedNewValue, instrumentId, userId]);
    } catch (err: any) {
      if (
        err.code === '23505' ||
        err.message?.includes('duplicate key') ||
        err.message?.includes('unique constraint') ||
        err.message?.includes('uq_inv_inst')
      ) {
        if (err.message?.includes('uq_inv_inst_user_isin') || err.constraint === 'uq_inv_inst_user_isin') {
          throw new Error('An active instrument with this ISIN already exists.');
        }
        if (err.message?.includes('uq_inv_inst_user_sym') || err.constraint === 'uq_inv_inst_user_sym') {
          throw new Error('An active instrument with this symbol, type and exchange already exists.');
        }
        throw new Error('An active instrument with this identifier already exists.');
      }
      throw err;
    }

    const instRow = updatedInstRes.rows[0];
    const instrument = {
      id: instRow.id,
      userId: instRow.user_id,
      name: instRow.name,
      instrumentType: instRow.instrument_type,
      symbol: instRow.symbol,
      isin: instRow.isin,
      exchange: instRow.exchange,
      currency: instRow.currency,
      assetClass: instRow.asset_class,
      category: instRow.category,
      taxAssetType: instRow.tax_asset_type,
      metadata: instRow.metadata,
      isActive: instRow.is_active,
      createdAt: instRow.created_at,
      updatedAt: instRow.updated_at,
    };

    return {
      instrument,
      historyRecord: historyInsertRes.rows[0],
    };
  }

  /**
   * Apply symbol or ISIN change atomically with full history recording
   */
  static async changeIdentifier(
    userId: string,
    instrumentId: string,
    data: {
      identifierType: 'SYMBOL' | 'ISIN';
      newValue: string;
      effectiveDate: string;
      changeReason?: string | null;
    }
  ) {
    return await executeTransaction(async (txClient) => {
      return await this.changeIdentifierInternal(txClient, userId, instrumentId, data);
    });
  }

  /**
   * Get all identifier history for an instrument
   */
  static async getIdentifierHistory(userId: string, instrumentId: string) {
    const existing = await this.getInstrumentById(userId, instrumentId);
    if (!existing) {
      throw new Error('Investment instrument not found or access denied');
    }
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, user_id as "userId", instrument_id as "instrumentId",
              identifier_type as "identifierType", old_value as "oldValue",
              new_value as "newValue", effective_from as "effectiveFrom",
              effective_to as "effectiveTo", change_reason as "changeReason",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM instrument_identifier_history
       WHERE instrument_id = $1 AND user_id = $2
       ORDER BY effective_from DESC, created_at DESC`,
      [instrumentId, userId]
    );
    return res.rows;
  }

  /**
   * Get the active identifier of an instrument as of a specific historical date
   */
  static async getIdentifierAtDate(
    userId: string,
    instrumentId: string,
    identifierType: 'SYMBOL' | 'ISIN',
    asOfDate: string | Date
  ): Promise<string | null> {
    const existing = await this.getInstrumentById(userId, instrumentId);
    if (!existing) {
      throw new Error('Investment instrument not found or access denied');
    }

    const targetDateStr = getCalendarDateString(asOfDate);
    const idType = identifierType.toUpperCase() as 'SYMBOL' | 'ISIN';

    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, identifier_type as "identifierType", old_value as "oldValue",
              new_value as "newValue", effective_from as "effectiveFrom",
              effective_to as "effectiveTo"
       FROM instrument_identifier_history
       WHERE instrument_id = $1 AND user_id = $2 AND identifier_type = $3
       ORDER BY effective_from ASC`,
      [instrumentId, userId, idType]
    );

    // 1. If no history exists, preserve documented existing-instrument fallback only where historically valid
    if (res.rows.length === 0) {
      const currentVal = idType === 'ISIN' ? existing.isin : existing.symbol;
      return currentVal ? currentVal.trim() || null : null;
    }

    // 2. Interval check [effectiveFrom, effectiveTo)
    // inclusive on effectiveFrom, exclusive on effectiveTo
    for (const record of res.rows) {
      const fromStr = getCalendarDateString(record.effectiveFrom);
      const toStr = record.effectiveTo ? getCalendarDateString(record.effectiveTo) : null;

      if (targetDateStr >= fromStr && (toStr === null || targetDateStr < toStr)) {
        return record.newValue;
      }
    }

    // 3. If history exists and requested date precedes the earliest history record:
    const earliest = res.rows[0];
    const earliestFromStr = getCalendarDateString(earliest.effectiveFrom);
    if (targetDateStr < earliestFromStr) {
      // return earliest.oldValue only when it is known; if null or unavailable, return null
      if (earliest.oldValue && earliest.oldValue.trim()) {
        return earliest.oldValue.trim();
      }
      return null;
    }

    // 4. Date after the active period or gap where historical data is unavailable:
    // Never return the current identifier as an invented historical value.
    return null;
  }

  /**
   * Archive / Soft delete instrument (historical transactions and holdings are preserved)
   * Option A (M6-06): Blocked with HTTP 409 if any ACTIVE SIP plan references this instrument.
   */
  static async archiveInstrument(userId: string, id: string) {
    return await executeTransaction(async (txClient) => {
      const locked = await txClient.query(
        `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [id, userId]
      );
      if (locked.rows.length === 0) {
        throw new Error('Investment instrument not found or access denied');
      }

      await assertNoActiveSIPsForEntity(txClient, userId, 'INSTRUMENT', id);

      await txClient.query(
        `UPDATE investment_instruments
         SET is_active = FALSE, updated_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [id, userId]
      );

      return { success: true, message: 'Instrument archived successfully' };
    });
  }
}
