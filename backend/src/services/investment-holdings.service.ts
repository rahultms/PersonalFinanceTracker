import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { isValidPrice } from '../utils/instrument-utils.ts';
import { MarketDataService } from './market-data.service.ts';

export class InvestmentHoldingsService {
  /**
   * List all active holdings for user with joined account and instrument details
   */
  static async listHoldings(
    userId: string,
    filters?: {
      investmentAccountId?: string;
      instrumentType?: string;
      includeInactive?: boolean;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['h.user_id = $1'];
    const params: any[] = [userId];

    if (!filters?.includeInactive) {
      conditions.push('h.is_active = TRUE');
      conditions.push('a.is_active = TRUE');
      conditions.push('i.is_active = TRUE');
    }

    if (filters?.investmentAccountId) {
      params.push(filters.investmentAccountId);
      conditions.push(`h.investment_account_id = $${params.length}`);
    }

    if (filters?.instrumentType) {
      params.push(filters.instrumentType);
      conditions.push(`i.instrument_type = $${params.length}`);
    }

    const query = `
      SELECT 
        h.id,
        h.user_id as "userId",
        h.investment_account_id as "investmentAccountId",
        h.instrument_id as "instrumentId",
        h.quantity::text as "quantity",
        h.average_cost::text as "averageCost",
        h.invested_amount::text as "investedAmount",
        h.current_price::text as "currentPrice",
        h.current_value::text as "currentValue",
        h.currency,
        h.is_active as "isActive",
        h.created_at as "createdAt",
        h.updated_at as "updatedAt",
        a.name as "accountName",
        a.account_type as "accountType",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        i.isin,
        i.exchange,
        mp.source as "priceSource",
        mp.price_timestamp as "priceTimestamp",
        (h.current_value - h.invested_amount)::text as "unrealizedPnl",
        (h.current_value - h.invested_amount)::text as "unrealizedGainLoss",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedGainLossPercentage",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedReturnPercentage",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedReturnPct",
        COALESCE(sell_tx.realized_pnl_sum, 0)::text as "realizedPnl",
        COALESCE(div_tx.dividend_income_sum, 0)::text as "totalDividendIncome",
        COALESCE(div_tx.dividend_income_sum, 0)::text as "dividendIncome",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0))::text as "capitalPnl",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0))::text as "totalPnl",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0) + COALESCE(div_tx.dividend_income_sum, 0))::text as "totalGain",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND((((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0)) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "totalReturnPercentage"
      FROM investment_holdings h
      JOIN investment_accounts a ON a.id = h.investment_account_id
      JOIN investment_instruments i ON i.id = h.instrument_id
      LEFT JOIN LATERAL (
        SELECT source, price_timestamp
        FROM market_prices
        WHERE instrument_id = h.instrument_id
        ORDER BY price_timestamp DESC, created_at DESC, id DESC
        LIMIT 1
      ) mp ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(realized_pnl) as realized_pnl_sum
        FROM investment_transactions
        WHERE user_id = h.user_id 
          AND investment_account_id = h.investment_account_id 
          AND instrument_id = h.instrument_id
          AND transaction_type = 'SELL'
      ) sell_tx ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(net_amount) as dividend_income_sum
        FROM investment_transactions
        WHERE user_id = h.user_id 
          AND investment_account_id = h.investment_account_id 
          AND instrument_id = h.instrument_id
          AND transaction_type = 'DIVIDEND'
      ) div_tx ON TRUE
      WHERE ${conditions.join(' AND ')}
      ORDER BY h.current_value DESC
    `;

    const res = await client.query(query, params);
    return res.rows.map((row) => InvestmentHoldingsService.formatHolding(row));
  }

  /**
   * Format holding row ensuring percentage fields are numbers while monetary values remain string-safe
   */
  static formatHolding(row: any): any {
    if (!row) return null;
    return {
      ...row,
      unrealizedGainLossPercentage:
        row.unrealizedGainLossPercentage !== null && row.unrealizedGainLossPercentage !== undefined
          ? Number(row.unrealizedGainLossPercentage)
          : 0,
      unrealizedReturnPercentage:
        row.unrealizedReturnPercentage !== null && row.unrealizedReturnPercentage !== undefined
          ? Number(row.unrealizedReturnPercentage)
          : 0,
      unrealizedReturnPct:
        row.unrealizedReturnPct !== null && row.unrealizedReturnPct !== undefined
          ? Number(row.unrealizedReturnPct)
          : 0,
      totalReturnPercentage:
        row.totalReturnPercentage !== null && row.totalReturnPercentage !== undefined
          ? Number(row.totalReturnPercentage)
          : 0,
    };
  }

  /**
   * Get holding by ID
   */
  static async getHoldingById(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT 
        h.id,
        h.user_id as "userId",
        h.investment_account_id as "investmentAccountId",
        h.instrument_id as "instrumentId",
        h.quantity::text as "quantity",
        h.average_cost::text as "averageCost",
        h.invested_amount::text as "investedAmount",
        h.current_price::text as "currentPrice",
        h.current_value::text as "currentValue",
        h.currency,
        h.is_active as "isActive",
        h.created_at as "createdAt",
        h.updated_at as "updatedAt",
        a.name as "accountName",
        a.account_type as "accountType",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        i.isin,
        i.exchange,
        mp.source as "priceSource",
        mp.price_timestamp as "priceTimestamp",
        (h.current_value - h.invested_amount)::text as "unrealizedPnl",
        (h.current_value - h.invested_amount)::text as "unrealizedGainLoss",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedGainLossPercentage",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedReturnPercentage",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND(((h.current_value - h.invested_amount) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "unrealizedReturnPct",
        COALESCE(sell_tx.realized_pnl_sum, 0)::text as "realizedPnl",
        COALESCE(div_tx.dividend_income_sum, 0)::text as "totalDividendIncome",
        COALESCE(div_tx.dividend_income_sum, 0)::text as "dividendIncome",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0))::text as "capitalPnl",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0))::text as "totalPnl",
        ((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0) + COALESCE(div_tx.dividend_income_sum, 0))::text as "totalGain",
        (CASE 
          WHEN h.invested_amount > 0 
          THEN ROUND((((h.current_value - h.invested_amount) + COALESCE(sell_tx.realized_pnl_sum, 0)) / h.invested_amount) * 100, 2)
          ELSE 0 
        END)::double precision as "totalReturnPercentage"
      FROM investment_holdings h
      JOIN investment_accounts a ON a.id = h.investment_account_id
      JOIN investment_instruments i ON i.id = h.instrument_id
      LEFT JOIN LATERAL (
        SELECT source, price_timestamp
        FROM market_prices
        WHERE instrument_id = h.instrument_id
        ORDER BY price_timestamp DESC, created_at DESC, id DESC
        LIMIT 1
      ) mp ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(realized_pnl) as realized_pnl_sum
        FROM investment_transactions
        WHERE user_id = h.user_id 
          AND investment_account_id = h.investment_account_id 
          AND instrument_id = h.instrument_id
          AND transaction_type = 'SELL'
      ) sell_tx ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(net_amount) as dividend_income_sum
        FROM investment_transactions
        WHERE user_id = h.user_id 
          AND investment_account_id = h.investment_account_id 
          AND instrument_id = h.instrument_id
          AND transaction_type = 'DIVIDEND'
      ) div_tx ON TRUE
      WHERE h.id = $1 AND h.user_id = $2`,
      [id, userId]
    );

    return res.rows[0] ? InvestmentHoldingsService.formatHolding(res.rows[0]) : null;
  }

  /**
   * Get holding by account and instrument ID
   */
  static async getHolding(userId: string, investmentAccountId: string, instrumentId: string) {
    const list = await InvestmentHoldingsService.listHoldings(userId, {
      investmentAccountId,
      includeInactive: true,
    });
    return list.find((h) => h.instrumentId === instrumentId) || null;
  }

  /**
   * Get or initialize holding for an account & instrument pair atomically (race-safe)
   */
  static async getOrCreateHolding(
    userId: string,
    investmentAccountId: string,
    instrumentId: string,
    currency = 'INR',
    customClient?: any
  ) {
    const executeLogic = async (client: any) => {
      // Verify account and instrument ownership
      const accCheck = await client.query(
        `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2`,
        [investmentAccountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }

      const instCheck = await client.query(
        `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2`,
        [instrumentId, userId]
      );
      if (instCheck.rows.length === 0) {
        throw new Error('Investment instrument not found or access denied');
      }

      // Try to find & lock existing holding row FOR UPDATE
      let existing = await client.query(
        `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                current_value::text as "currentValue", currency, is_active as "isActive"
         FROM investment_holdings
         WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
         FOR UPDATE`,
        [userId, investmentAccountId, instrumentId]
      );

      if (existing.rows.length > 0) {
        return existing.rows[0];
      }

      // Race-safe insert reusing the Sub-Batch 2B.2 ON CONFLICT DO NOTHING + fallback FOR UPDATE pattern
      const inserted = await client.query(
        `INSERT INTO investment_holdings (
           user_id, investment_account_id, instrument_id, quantity, average_cost,
           invested_amount, current_price, current_value, currency, is_active
         )
         VALUES ($1, $2, $3, 0, 0.00, 0.00, 0.00, 0.00, $4, TRUE)
         ON CONFLICT (user_id, investment_account_id, instrument_id) DO NOTHING
         RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                   instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                   invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                   current_value::text as "currentValue", currency, is_active as "isActive"`,
        [userId, investmentAccountId, instrumentId, currency]
      );

      if (inserted.rows.length > 0) {
        return inserted.rows[0];
      }

      // Concurrent transaction inserted the holding first — re-select and lock FOR UPDATE
      existing = await client.query(
        `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                current_value::text as "currentValue", currency, is_active as "isActive"
         FROM investment_holdings
         WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
         FOR UPDATE`,
        [userId, investmentAccountId, instrumentId]
      );

      return existing.rows[0];
    };

    if (customClient) {
      return await executeLogic(customClient);
    }
    return await executeTransaction(executeLogic);
  }

  /**
   * Create or manually upsert a holding using Decimal.js precision
   */
  static async upsertHolding(
    userId: string,
    data: {
      investmentAccountId: string;
      instrumentId: string;
      quantity: string | number;
      averageCost: string | number;
      investedAmount: string | number;
      currentPrice: string | number;
      currentValue: string | number;
      currency?: string;
      isActive?: boolean;
    }
  ) {
    const client = await getRawPgClient();

    // Verify ownership
    const accCheck = await client.query(
      `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2`,
      [data.investmentAccountId, userId]
    );
    if (accCheck.rows.length === 0) {
      throw new Error('Investment account not found or access denied');
    }

    const instCheck = await client.query(
      `SELECT id FROM investment_instruments WHERE id = $1 AND user_id = $2`,
      [data.instrumentId, userId]
    );
    if (instCheck.rows.length === 0) {
      throw new Error('Investment instrument not found or access denied');
    }

    const qty = new Decimal(String(data.quantity || '0')).toFixed(8);
    const avgCost = new Decimal(String(data.averageCost || '0')).toFixed(2);
    const invAmount = new Decimal(String(data.investedAmount || '0')).toFixed(2);
    const curPrice = new Decimal(String(data.currentPrice || '0')).toFixed(2);
    const curVal = new Decimal(String(data.currentValue || '0')).toFixed(2);

    const res = await client.query(
      `INSERT INTO investment_holdings (
         user_id, investment_account_id, instrument_id, quantity, average_cost,
         invested_amount, current_price, current_value, currency, is_active, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
       ON CONFLICT (user_id, investment_account_id, instrument_id)
       DO UPDATE SET
         quantity = EXCLUDED.quantity,
         average_cost = EXCLUDED.average_cost,
         invested_amount = EXCLUDED.invested_amount,
         current_price = EXCLUDED.current_price,
         current_value = EXCLUDED.current_value,
         currency = EXCLUDED.currency,
         is_active = EXCLUDED.is_active,
         updated_at = NOW()
       RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                 instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                 invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                 current_value::text as "currentValue", currency, is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.investmentAccountId,
        data.instrumentId,
        qty,
        avgCost,
        invAmount,
        curPrice,
        curVal,
        data.currency || 'INR',
        data.isActive ?? true,
      ]
    );

    return res.rows[0];
  }

  /**
   * Update holding valuation (e.g. manual price update or unit valuation).
   * Manual price updates delegate atomically to MarketDataService.recordPrice so that
   * market_prices is persisted, timestamp semantics are respected, inactive instruments
   * are rejected, and all active holdings for the same user/instrument stay synchronized.
   */
  static async updateHoldingValuation(
    userId: string,
    id: string,
    data:
      | string
      | number
      | {
          currentPrice?: string | number;
          currentValue?: string | number;
          quantity?: string | number;
          averageCost?: string | number;
          investedAmount?: string | number;
          isActive?: boolean;
          priceTimestamp?: string | Date | null;
          source?: string;
        }
  ) {
    const existing = await this.getHoldingById(userId, id);
    if (!existing) {
      throw new Error('Holding not found or access denied');
    }

    const payload =
      typeof data === 'string' || typeof data === 'number'
        ? { currentPrice: data }
        : data || {};

    if (payload.currentPrice !== undefined && !isValidPrice(payload.currentPrice)) {
      throw new Error('Market price must be a valid positive number greater than zero');
    }

    const hasOtherHoldingFields =
      payload.quantity !== undefined ||
      payload.averageCost !== undefined ||
      payload.investedAmount !== undefined ||
      payload.currentValue !== undefined ||
      payload.isActive !== undefined;

    // Authoritative market-price path for manual price updates
    if (payload.currentPrice !== undefined && !hasOtherHoldingFields) {
      return executeTransaction(async (txClient) => {
        await MarketDataService.recordPrice(
          userId,
          existing.instrumentId,
          {
            price: payload.currentPrice!,
            currency: existing.currency,
            priceTimestamp: payload.priceTimestamp,
            source: payload.source !== undefined ? payload.source : 'MANUAL',
          },
          txClient
        );

        const refreshed = await txClient.query(
          `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                  instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                  invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                  current_value::text as "currentValue", currency, is_active as "isActive",
                  created_at as "createdAt", updated_at as "updatedAt"
           FROM investment_holdings
           WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );

        return refreshed.rows[0];
      });
    }

    const qty = payload.quantity !== undefined ? new Decimal(String(payload.quantity)) : new Decimal(existing.quantity || '0');
    const price = payload.currentPrice !== undefined ? new Decimal(String(payload.currentPrice)) : (existing.currentPrice ? new Decimal(existing.currentPrice) : null);

    let valStr: string | null = null;
    if (payload.currentValue !== undefined) {
      valStr = new Decimal(String(payload.currentValue)).toFixed(2);
    } else if (price !== null) {
      valStr = qty.times(price).toFixed(2);
    }

    // If currentPrice is supplied alongside other holding edits (without an explicit currentValue override),
    // update the holding fields and atomically record + sync the market price in the same transaction.
    if (payload.currentPrice !== undefined && payload.currentValue === undefined) {
      return executeTransaction(async (txClient) => {
        // Lock all affected holdings for this instrument in canonical deterministic order
        // before mutating the target holding or syncing sibling holdings in MarketDataService.recordPrice.
        await txClient.query(
          `SELECT id
           FROM investment_holdings
           WHERE user_id = $1 AND instrument_id = $2 AND (is_active = TRUE OR id = $3)
           ORDER BY investment_account_id ASC, instrument_id ASC, id ASC
           FOR UPDATE`,
          [userId, existing.instrumentId, id]
        );

        await txClient.query(
          `UPDATE investment_holdings
           SET quantity = COALESCE($1, quantity),
               average_cost = COALESCE($2, average_cost),
               invested_amount = COALESCE($3, invested_amount),
               is_active = COALESCE($4, is_active),
               updated_at = NOW()
           WHERE id = $5 AND user_id = $6`,
          [
            payload.quantity !== undefined ? qty.toFixed(8) : null,
            payload.averageCost !== undefined ? new Decimal(String(payload.averageCost)).toFixed(2) : null,
            payload.investedAmount !== undefined ? new Decimal(String(payload.investedAmount)).toFixed(2) : null,
            payload.isActive ?? null,
            id,
            userId,
          ]
        );

        await MarketDataService.recordPrice(
          userId,
          existing.instrumentId,
          {
            price: payload.currentPrice!,
            currency: existing.currency,
            priceTimestamp: payload.priceTimestamp,
            source: payload.source !== undefined ? payload.source : 'MANUAL',
          },
          txClient
        );

        const refreshed = await txClient.query(
          `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                  instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                  invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                  current_value::text as "currentValue", currency, is_active as "isActive",
                  created_at as "createdAt", updated_at as "updatedAt"
           FROM investment_holdings
           WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );

        return refreshed.rows[0];
      });
    }

    const client = await getRawPgClient();
    const res = await client.query(
      `UPDATE investment_holdings
       SET current_price = COALESCE($1, current_price),
           current_value = COALESCE($2, current_value),
           quantity = COALESCE($3, quantity),
           average_cost = COALESCE($4, average_cost),
           invested_amount = COALESCE($5, invested_amount),
           is_active = COALESCE($6, is_active),
           updated_at = NOW()
       WHERE id = $7 AND user_id = $8
       RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                 instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                 invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                 current_value::text as "currentValue", currency, is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        price !== null ? price.toFixed(2) : null,
        valStr,
        payload.quantity !== undefined ? qty.toFixed(8) : null,
        payload.averageCost !== undefined ? new Decimal(String(payload.averageCost)).toFixed(2) : null,
        payload.investedAmount !== undefined ? new Decimal(String(payload.investedAmount)).toFixed(2) : null,
        payload.isActive ?? null,
        id,
        userId,
      ]
    );

    return res.rows[0];
  }

  static readonly QUANTITY_EPSILON = new Decimal('0.00000001');

  /**
   * Resolve a deterministic stock-split multiplier from transaction metadata,
   * with a safe fallback for legacy manual SPLIT rows that stored post-split quantity
   * without explicit metadata.
   */
  static resolveSplitMultiplier(
    metadata: unknown,
    txQuantity: Decimal | string | number,
    preSplitQuantity: Decimal | string | number
  ): Decimal {
    if (metadata) {
      try {
        const meta = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
        if (meta && typeof meta === 'object') {
          if (
            meta.ratioNumerator !== undefined &&
            meta.ratioNumerator !== null &&
            meta.ratioDenominator !== undefined &&
            meta.ratioDenominator !== null
          ) {
            const num = new Decimal(String(meta.ratioNumerator));
            const den = new Decimal(String(meta.ratioDenominator));
            if (num.isFinite() && den.isFinite() && num.gt(0) && den.gt(0)) {
              return num.dividedBy(den);
            }
          }
          if (meta.multiplier !== undefined && meta.multiplier !== null && String(meta.multiplier).trim() !== '') {
            const mult = new Decimal(String(meta.multiplier));
            if (mult.isFinite() && mult.gt(0)) {
              return mult;
            }
          }
        }
      } catch {
        // Fall through to legacy quantity fallback if metadata cannot be parsed
      }
    }

    const postQty = new Decimal(txQuantity || '0');
    const preQty = new Decimal(preSplitQuantity || '0');
    if (postQty.isFinite() && preQty.isFinite() && postQty.gt(0) && preQty.gt(0)) {
      return postQty.dividedBy(preQty);
    }

    return new Decimal(1);
  }

  /**
   * Compute parent remaining invested cost basis after a DEMERGER / SPIN_OFF.
   * Dynamically derives carved-out basis from allocationPercent when present so
   * stale hardcoded remainingBasis cannot drift if earlier history changes.
   */
  static computeDemergerParentBasis(
    metadata: unknown,
    currentInvested: Decimal,
    txNetAmount: Decimal
  ): Decimal {
    let meta: any = {};
    if (metadata) {
      try {
        meta = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
      } catch {
        meta = {};
      }
    }

    if (
      meta &&
      meta.allocationPercent !== undefined &&
      meta.allocationPercent !== null &&
      String(meta.allocationPercent).trim() !== ''
    ) {
      const allocPct = new Decimal(String(meta.allocationPercent));
      if (!allocPct.isFinite() || allocPct.lt(0) || allocPct.gt(100)) {
        throw new Error(`Invalid corporate action allocationPercent: ${meta.allocationPercent}`);
      }
      const carvedBasis = currentInvested
        .times(allocPct)
        .dividedBy(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const remaining = currentInvested.minus(carvedBasis);
      if (remaining.lt(0)) {
        throw new Error(
          `Invalid corporate action basis carve-out: remaining parent basis (${remaining.toFixed(2)}) would be negative.`
        );
      }
      return remaining;
    }

    if (
      meta &&
      meta.remainingBasis !== undefined &&
      meta.remainingBasis !== null &&
      String(meta.remainingBasis).trim() !== ''
    ) {
      const remaining = new Decimal(String(meta.remainingBasis));
      if (!remaining.isFinite() || remaining.lt(0)) {
        throw new Error(`Invalid corporate action remainingBasis: ${meta.remainingBasis}`);
      }
      return remaining;
    }

    const remaining = currentInvested.minus(txNetAmount);
    if (remaining.lt(new Decimal('-0.01'))) {
      throw new Error(
        `Invalid corporate action basis carve-out: carved basis (${txNetAmount.toFixed(2)}) exceeds invested amount (${currentInvested.toFixed(2)}).`
      );
    }
    return remaining.lt(0) ? new Decimal(0) : remaining;
  }

  /**
   * Rebuild a holding authoritatively from the user's chronological investment_transactions ledger.
   * Ensures holding quantity, invested amount, average cost, and realized PnL on SELLs are 100% consistent with ledger.
   */
  static async rebuildHolding(
    userId: string,
    investmentAccountId: string,
    instrumentId: string,
    customClient?: any,
    preLockedHolding?: { id: string; currentPrice?: string | null } | null
  ) {
    const client = customClient || (await getRawPgClient());

    // 1. Ensure holding record exists (reuse already-locked holding when provided to preserve caller lock ordering)
    const holding =
      preLockedHolding ||
      (await this.getOrCreateHolding(
        userId,
        investmentAccountId,
        instrumentId,
        'INR',
        client
      ));

    // 2. Fetch all transactions for this account & instrument in deterministic chronological order
    const txRes = await client.query(
      `SELECT id, transaction_type as "transactionType", transaction_date as "transactionDate",
              quantity::text as "quantity", price::text as "price",
              gross_amount::text as "grossAmount", fees::text as "fees", taxes::text as "taxes",
              net_amount::text as "netAmount", realized_pnl::text as "realizedPnl",
              metadata, corporate_action_id as "corporateActionId"
       FROM investment_transactions
       WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
         AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
       ORDER BY DATE(transaction_date) ASC,
         CASE transaction_type 
           WHEN 'BUY' THEN 1 
           WHEN 'RIGHTS_ISSUE' THEN 1
           WHEN 'RIGHTS_SUBSCRIPTION' THEN 1
           WHEN 'BONUS' THEN 2 
           WHEN 'SPLIT' THEN 2 
           WHEN 'MERGER' THEN 2
           WHEN 'DEMERGER' THEN 2
           WHEN 'SPIN_OFF' THEN 2
           WHEN 'SELL' THEN 3 
           ELSE 4 
         END ASC,
         transaction_date ASC, created_at ASC, id ASC`,
      [userId, investmentAccountId, instrumentId]
    );

    let currentQty = new Decimal(0);
    let currentInvested = new Decimal(0);
    let currentAvgCost = new Decimal(0);
    let lastPrice = new Decimal(holding.currentPrice || '0');

    for (const tx of txRes.rows) {
      const qty = new Decimal(tx.quantity || '0');
      const unitPrice = new Decimal(tx.price || '0');
      const net = new Decimal(tx.netAmount || '0');
      const txDateLabel = tx.transactionDate
        ? new Date(tx.transactionDate).toISOString().slice(0, 10)
        : 'unknown date';

      if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION') {
        currentQty = currentQty.plus(qty);
        currentInvested = currentInvested.plus(net);
        currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : unitPrice;
        if (unitPrice.gt(0)) {
          lastPrice = unitPrice;
        }
      } else if (tx.transactionType === 'BONUS') {
        // Bonus shares have nil cost of acquisition under Section 55(2)(aa)
        currentQty = currentQty.plus(qty);
        currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : new Decimal(0);
      } else if (tx.transactionType === 'SPLIT') {
        const multiplier = this.resolveSplitMultiplier(tx.metadata, qty, currentQty);
        if (multiplier.gt(0) && !multiplier.eq(1)) {
          currentQty = currentQty.times(multiplier);
          currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : new Decimal(0);
          if (lastPrice.gt(0)) {
            lastPrice = lastPrice.dividedBy(multiplier);
          }
        }
      } else if (tx.transactionType === 'MERGER') {
        let meta: any = {};
        if (tx.metadata) {
          try {
            meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : tx.metadata;
          } catch {
            meta = {};
          }
        }
        if (meta.direction === 'OUT') {
          // Old shares surrendered / merged out — reject invalid negative history instead of clamping
          if (qty.minus(currentQty).gt(this.QUANTITY_EPSILON)) {
            throw new Error(
              `Invalid holding history on ${txDateLabel}: MERGER surrender of ${qty.toString()} units exceeds available ${currentQty.toString()} units.`
            );
          }
          const rawNextQty = currentQty.minus(qty);
          currentQty = rawNextQty.lte(this.QUANTITY_EPSILON) ? new Decimal(0) : rawNextQty;
          currentInvested = currentQty.gt(0) ? currentQty.times(currentAvgCost) : new Decimal(0);
          if (currentQty.eq(0)) {
            currentAvgCost = new Decimal(0);
          }
        } else {
          // New merged shares received with transferred cost basis
          currentQty = currentQty.plus(qty);
          currentInvested = currentInvested.plus(net);
          currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : unitPrice;
          if (unitPrice.gt(0)) {
            lastPrice = unitPrice;
          }
        }
      } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
        let meta: any = {};
        if (tx.metadata) {
          try {
            meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : tx.metadata;
          } catch {
            meta = {};
          }
        }
        if (meta.role === 'PARENT') {
          // Parent security retains holding shares, while cost basis is carved out dynamically via allocationPercent
          currentInvested = this.computeDemergerParentBasis(meta, currentInvested, net);
          currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : new Decimal(0);
        } else {
          // Resulting / spin-off security receives allocated shares and basis
          currentQty = currentQty.plus(qty);
          currentInvested = currentInvested.plus(net);
          currentAvgCost = currentQty.gt(0) ? currentInvested.dividedBy(currentQty) : unitPrice;
          if (unitPrice.gt(0)) {
            lastPrice = unitPrice;
          }
        }
      } else if (tx.transactionType === 'SELL') {
        // Strict chronological quantity validation — never silently clamp negative quantities to 0
        if (qty.minus(currentQty).gt(this.QUANTITY_EPSILON)) {
          throw new Error(
            `Insufficient holding quantity on ${txDateLabel}. Cannot sell ${qty.toString()} units when only ${currentQty.toString()} units are held.`
          );
        }

        // Portfolio Accounting Convention:
        // Realized P&L is calculated using weighted-average book cost (costBasisSold = qty * currentAvgCost).
        // Note: Capital gains for tax purposes are calculated independently by TaxEngineService using statutory FIFO lot matching.
        const effectiveSellQty = qty.gt(currentQty) ? currentQty : qty;
        const costBasisSold = effectiveSellQty.times(currentAvgCost);
        const realizedPnl = net.minus(costBasisSold);
        const realizedPnlStr = realizedPnl.toFixed(2);

        // Synchronize transaction realized_pnl if it differed
        if (tx.realizedPnl === null || new Decimal(tx.realizedPnl).toFixed(2) !== realizedPnlStr) {
          await client.query(
            `UPDATE investment_transactions
             SET realized_pnl = $1, updated_at = NOW()
             WHERE id = $2 AND user_id = $3`,
            [realizedPnlStr, tx.id, userId]
          );
        }

        const rawNextQty = currentQty.minus(effectiveSellQty);
        currentQty = rawNextQty.lte(this.QUANTITY_EPSILON) ? new Decimal(0) : rawNextQty;
        currentInvested = currentQty.gt(0) ? currentQty.times(currentAvgCost) : new Decimal(0);
        if (currentQty.eq(0)) {
          currentAvgCost = new Decimal(0);
        }
        if (unitPrice.gt(0)) {
          lastPrice = unitPrice;
        }
      }
    }

    // Check latest authoritative market price or fallback to lastPrice / currentAvgCost
    const mktRes = await client.query(
      `SELECT price::text as price FROM market_prices WHERE instrument_id = $1 ORDER BY price_timestamp DESC, created_at DESC, id DESC LIMIT 1`,
      [instrumentId]
    );
    const mktPrice = mktRes.rows[0]?.price ? new Decimal(mktRes.rows[0].price) : null;
    const finalPrice = mktPrice && mktPrice.gt(0) ? mktPrice : (lastPrice.gt(0) ? lastPrice : currentAvgCost);
    const currentValue = currentQty.times(finalPrice);

    // Update holding in database
    const updateRes = await client.query(
      `UPDATE investment_holdings
       SET quantity = $1, average_cost = $2, invested_amount = $3,
           current_price = $4, current_value = $5, is_active = $6, updated_at = NOW()
       WHERE id = $7 AND user_id = $8
       RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                 instrument_id as "instrumentId", quantity::text as "quantity",
                 average_cost::text as "averageCost", invested_amount::text as "investedAmount",
                 current_price::text as "currentPrice", current_value::text as "currentValue",
                 currency, is_active as "isActive", created_at as "createdAt", updated_at as "updatedAt"`,
      [
        currentQty.toFixed(8),
        currentAvgCost.toFixed(2),
        currentInvested.toFixed(2),
        finalPrice.toFixed(2),
        currentValue.toFixed(2),
        currentQty.gt(0),
        holding.id,
        userId,
      ]
    );

    return updateRes.rows[0];
  }
}
