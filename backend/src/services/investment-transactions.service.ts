import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';
import { InvestmentHoldingsService } from './investment-holdings.service.ts';
import { TaxEngineService } from './tax-engine.service.ts';
import {
  INVESTMENT_TX_DEFAULT_LIMIT,
  INVESTMENT_TX_MAX_LIMIT,
  INVESTMENT_TX_MAX_OFFSET,
  INVESTMENT_TX_MAX_PAGE,
  INVESTMENT_TX_MAX_SEARCH_LENGTH,
  normalizeAndValidateInvestmentTransactionType,
} from '../utils/validation.ts';

const HOLDING_IMPACTING_TX_TYPES = new Set([
  'BUY',
  'SELL',
  'BONUS',
  'SPLIT',
  'RIGHTS_ISSUE',
  'RIGHTS_SUBSCRIPTION',
  'MERGER',
  'DEMERGER',
  'SPIN_OFF',
]);

const TAX_IMPACTING_TX_TYPES = new Set([
  'BUY',
  'SELL',
  'BONUS',
  'SPLIT',
  'RIGHTS_ISSUE',
  'RIGHTS_SUBSCRIPTION',
]);

export class InvestmentTransactionsService {
  /**
   * Reject recording or deleting a historical holding-impacting transaction if an already-APPLIED
   * corporate action for the same instrument depends on positions at or after that transaction's date.
   */
  private static async assertNoAppliedCorporateActionConflict(
    txClient: any,
    userId: string,
    instrumentId: string | null | undefined,
    txType: string,
    txDateIso: string,
    operation: 'record' | 'delete'
  ): Promise<void> {
    if (!instrumentId || !HOLDING_IMPACTING_TX_TYPES.has(txType)) {
      return;
    }

    const conflictRes = await txClient.query(
      `SELECT id, action_type as "actionType", effective_date as "effectiveDate", record_date as "recordDate"
       FROM corporate_actions
       WHERE user_id = $1
         AND status = 'APPLIED'
         AND (instrument_id = $2 OR source_instrument_id = $2)
         AND (
           CASE
             WHEN $4 = 'SELL' THEN
               DATE($3::timestamptz) < (
                 CASE
                   WHEN action_type = 'RIGHTS_ISSUE' AND record_date IS NOT NULL
                     THEN GREATEST(DATE(effective_date), DATE(record_date))
                   ELSE DATE(effective_date)
                 END
               )
             ELSE
               DATE($3::timestamptz) <= (
                 CASE
                   WHEN action_type = 'RIGHTS_ISSUE' AND record_date IS NOT NULL
                     THEN GREATEST(DATE(effective_date), DATE(record_date))
                   ELSE DATE(effective_date)
                 END
               )
           END
         )
       ORDER BY effective_date ASC, id ASC
       LIMIT 1`,
      [userId, instrumentId, txDateIso, txType]
    );

    if (conflictRes.rows.length > 0) {
      const ca = conflictRes.rows[0];
      const txDateLabel = txDateIso.slice(0, 10);
      const effLabel = ca.effectiveDate
        ? new Date(ca.effectiveDate).toISOString().slice(0, 10)
        : 'unknown date';
      throw new ApiError(
        409,
        `Cannot ${operation} ${txType} transaction dated ${txDateLabel} because an applied ${ca.actionType} corporate action (effective ${effLabel}) depends on historical positions for this instrument.`,
        { code: 'CORPORATE_ACTION_CONFLICT', expose: true }
      );
    }
  }

  /**
   * Replay holding-impacting ledger transactions strictly prior to a manual SPLIT's effective slot
   * so the canonical multiplier (postQuantity / preQuantity) is derived deterministically.
   */
  private static async getChronologicalQuantityBeforeSplit(
    txClient: any,
    userId: string,
    investmentAccountId: string,
    instrumentId: string,
    txDateIso: string
  ): Promise<Decimal> {
    const histRes = await txClient.query(
      `SELECT id, transaction_type as "transactionType", transaction_date as "transactionDate",
              quantity::text as "quantity", metadata
       FROM investment_transactions
       WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
         AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
         AND (
           DATE(transaction_date) < DATE($4::timestamptz)
           OR (DATE(transaction_date) = DATE($4::timestamptz) AND transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION'))
         )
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
      [userId, investmentAccountId, instrumentId, txDateIso]
    );

    let preQty = new Decimal(0);
    for (const tx of histRes.rows) {
      const q = new Decimal(tx.quantity || '0');
      if (
        tx.transactionType === 'BUY' ||
        tx.transactionType === 'RIGHTS_ISSUE' ||
        tx.transactionType === 'RIGHTS_SUBSCRIPTION' ||
        tx.transactionType === 'BONUS'
      ) {
        preQty = preQty.plus(q);
      } else if (tx.transactionType === 'SPLIT') {
        const m = InvestmentHoldingsService.resolveSplitMultiplier(tx.metadata, q, preQty);
        if (m.gt(0) && !m.eq(1)) {
          preQty = preQty.times(m);
        }
      } else if (tx.transactionType === 'MERGER') {
        let meta: any = {};
        try {
          meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {});
        } catch {
          meta = {};
        }
        if (meta.direction === 'OUT') {
          if (q.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
            throw new Error(
              `Invalid holding history before SPLIT: MERGER surrender of ${q.toString()} units exceeds available ${preQty.toString()} units.`
            );
          }
          const next = preQty.minus(q);
          preQty = next.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : next;
        } else {
          preQty = preQty.plus(q);
        }
      } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
        let meta: any = {};
        try {
          meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {});
        } catch {
          meta = {};
        }
        if (meta.role !== 'PARENT') {
          preQty = preQty.plus(q);
        }
      } else if (tx.transactionType === 'SELL') {
        if (q.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
          throw new Error(
            `Invalid holding history before SPLIT: SELL of ${q.toString()} units exceeds available ${preQty.toString()} units.`
          );
        }
        const next = preQty.minus(q);
        preQty = next.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : next;
      }
    }

    return preQty;
  }

  /**
   * Fetch the authoritative latest market price for an instrument from market_prices.
   */
  private static async getLatestMarketPrice(
    txClient: any,
    instrumentId: string
  ): Promise<Decimal | null> {
    const mktRes = await txClient.query(
      `SELECT price::text as price
       FROM market_prices
       WHERE instrument_id = $1
       ORDER BY price_timestamp DESC, created_at DESC, id DESC
       LIMIT 1`,
      [instrumentId]
    );
    if (mktRes.rows[0]?.price) {
      const mktPrice = new Decimal(mktRes.rows[0].price);
      if (mktPrice.isFinite() && mktPrice.gt(0)) {
        return mktPrice;
      }
    }
    return null;
  }

  /**
   * List investment transactions for a user
   */
  static async listTransactions(
    userId: string,
    filters?: {
      investmentAccountId?: string;
      instrumentId?: string;
      transactionType?: string;
      search?: string;
      limit?: number;
      offset?: number;
      page?: number;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['tx.user_id = $1'];
    const params: any[] = [userId];

    if (filters?.investmentAccountId) {
      params.push(filters.investmentAccountId);
      conditions.push(`tx.investment_account_id = $${params.length}`);
    }

    if (filters?.instrumentId) {
      params.push(filters.instrumentId);
      conditions.push(`tx.instrument_id = $${params.length}`);
    }

    if (filters?.transactionType !== undefined) {
      const normalizedType = normalizeAndValidateInvestmentTransactionType(
        filters.transactionType
      );
      params.push(normalizedType);
      conditions.push(`tx.transaction_type = $${params.length}`);
    }

    if (filters?.search !== undefined) {
      if (typeof filters.search !== 'string') {
        throw new Error('Invalid search: expected a string value.');
      }
      const trimmedSearch = filters.search.trim();
      if (trimmedSearch.length > INVESTMENT_TX_MAX_SEARCH_LENGTH) {
        throw new Error(
          `Invalid search: must be at most ${INVESTMENT_TX_MAX_SEARCH_LENGTH} characters.`
        );
      }
      if (trimmedSearch.length > 0) {
        const escapedSearch = trimmedSearch.replace(/[\\%_]/g, '\\$&');
        params.push(`%${escapedSearch}%`);
        const searchIdx = params.length;
        conditions.push(
          `(i.name ILIKE $${searchIdx} ESCAPE '\\' OR COALESCE(i.symbol, '') ILIKE $${searchIdx} ESCAPE '\\' OR COALESCE(tx.notes, '') ILIKE $${searchIdx} ESCAPE '\\')`
        );
      }
    }

    let limit = INVESTMENT_TX_DEFAULT_LIMIT;
    if (filters?.limit !== undefined) {
      if (
        typeof filters.limit !== 'number' ||
        !Number.isSafeInteger(filters.limit) ||
        filters.limit < 1 ||
        filters.limit > INVESTMENT_TX_MAX_LIMIT
      ) {
        throw new Error(
          `Invalid limit: must be an integer between 1 and ${INVESTMENT_TX_MAX_LIMIT}.`
        );
      }
      limit = filters.limit;
    }

    if (filters?.page !== undefined) {
      if (
        typeof filters.page !== 'number' ||
        !Number.isSafeInteger(filters.page) ||
        filters.page < 1 ||
        filters.page > INVESTMENT_TX_MAX_PAGE
      ) {
        throw new Error(
          `Invalid page: must be an integer between 1 and ${INVESTMENT_TX_MAX_PAGE}.`
        );
      }
    }

    if (filters?.offset !== undefined) {
      if (
        typeof filters.offset !== 'number' ||
        !Number.isSafeInteger(filters.offset) ||
        filters.offset < 0 ||
        filters.offset > INVESTMENT_TX_MAX_OFFSET
      ) {
        throw new Error(
          `Invalid offset: must be an integer between 0 and ${INVESTMENT_TX_MAX_OFFSET}.`
        );
      }
    }

    // Deterministic precedence: when `page` is supplied, `offset = (page - 1) * limit`.
    // When `page` is omitted, preserve explicit `offset` (defaulting to 0).
    const offset =
      filters?.page !== undefined
        ? (filters.page - 1) * limit
        : (filters?.offset ?? 0);
    const page =
      filters?.page !== undefined
        ? filters.page
        : Math.floor(offset / limit) + 1;

    const countQuery = `
      SELECT COUNT(tx.id)::int as total
      FROM investment_transactions tx
      JOIN investment_accounts a ON a.id = tx.investment_account_id
      JOIN investment_instruments i ON i.id = tx.instrument_id
      WHERE ${conditions.join(' AND ')}
    `;
    const countRes = await client.query(countQuery, params);
    const total = countRes.rows[0]?.total || 0;

    const queryParams = [...params, limit, offset];
    const dataQuery = `
      SELECT 
        tx.id,
        tx.user_id as "userId",
        tx.investment_account_id as "investmentAccountId",
        tx.instrument_id as "instrumentId",
        tx.holding_id as "holdingId",
        tx.source_account_id as "sourceAccountId",
        tx.transaction_type as "transactionType",
        tx.transaction_date as "transactionDate",
        tx.quantity::text as "quantity",
        tx.price::text as "price",
        tx.gross_amount::text as "grossAmount",
        tx.fees::text as "fees",
        tx.taxes::text as "taxes",
        tx.net_amount::text as "netAmount",
        tx.realized_pnl::text as "realizedPnl",
        tx.notes,
        tx.created_at as "createdAt",
        tx.updated_at as "updatedAt",
        a.name as "accountName",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        src.name as "sourceAccountName",
        cm.id as "cashMovementId",
        cm.direction as "cashMovementDirection",
        cm.amount::text as "cashMovementAmount",
        cm.movement_type as "cashMovementType"
      FROM investment_transactions tx
      JOIN investment_accounts a ON a.id = tx.investment_account_id
      JOIN investment_instruments i ON i.id = tx.instrument_id
      LEFT JOIN accounts src ON src.id = tx.source_account_id
      LEFT JOIN investment_cash_movements cm ON cm.investment_transaction_id = tx.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY tx.transaction_date DESC, tx.created_at DESC, tx.id DESC
      LIMIT $${queryParams.length - 1} OFFSET $${queryParams.length}
    `;

    const dataRes = await client.query(dataQuery, queryParams);

    return {
      items: dataRes.rows,
      total,
      limit,
      offset,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Get single investment transaction by ID
   */
  static async getTransactionById(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT 
        tx.id,
        tx.user_id as "userId",
        tx.investment_account_id as "investmentAccountId",
        tx.instrument_id as "instrumentId",
        tx.holding_id as "holdingId",
        tx.source_account_id as "sourceAccountId",
        tx.transaction_type as "transactionType",
        tx.transaction_date as "transactionDate",
        tx.quantity::text as "quantity",
        tx.price::text as "price",
        tx.gross_amount::text as "grossAmount",
        tx.fees::text as "fees",
        tx.taxes::text as "taxes",
        tx.net_amount::text as "netAmount",
        tx.realized_pnl::text as "realizedPnl",
        tx.notes,
        tx.created_at as "createdAt",
        tx.updated_at as "updatedAt",
        a.name as "accountName",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        src.name as "sourceAccountName",
        cm.id as "cashMovementId",
        cm.direction as "cashMovementDirection",
        cm.amount::text as "cashMovementAmount",
        cm.movement_type as "cashMovementType"
      FROM investment_transactions tx
      JOIN investment_accounts a ON a.id = tx.investment_account_id
      JOIN investment_instruments i ON i.id = tx.instrument_id
      LEFT JOIN accounts src ON src.id = tx.source_account_id
      LEFT JOIN investment_cash_movements cm ON cm.investment_transaction_id = tx.id
      WHERE tx.id = $1 AND tx.user_id = $2`,
      [id, userId]
    );

    return res.rows[0] || null;
  }

  /**
   * Get cash movements for investment transactions
   */
  static async getCashMovements(
    userId: string,
    filters?: {
      investmentTransactionId?: string;
      accountId?: string;
      direction?: string;
      movementType?: string;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['cm.user_id = $1'];
    const params: any[] = [userId];

    if (filters?.investmentTransactionId) {
      params.push(filters.investmentTransactionId);
      conditions.push(`cm.investment_transaction_id = $${params.length}`);
    }
    if (filters?.accountId) {
      params.push(filters.accountId);
      conditions.push(`cm.account_id = $${params.length}`);
    }
    if (filters?.direction) {
      params.push(filters.direction);
      conditions.push(`cm.direction = $${params.length}`);
    }
    if (filters?.movementType) {
      params.push(filters.movementType);
      conditions.push(`cm.movement_type = $${params.length}`);
    }

    const sql = `
      SELECT cm.id, cm.user_id as "userId", cm.investment_transaction_id as "investmentTransactionId",
             cm.account_id as "accountId", cm.direction, cm.amount::text as "amount",
             cm.movement_type as "movementType", cm.transaction_date as "transactionDate",
             cm.notes, cm.created_at as "createdAt", cm.updated_at as "updatedAt",
             a.name as "accountName", a.type as "accountType"
      FROM investment_cash_movements cm
      JOIN accounts a ON a.id = cm.account_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY cm.transaction_date DESC, cm.created_at DESC
    `;

    const res = await client.query(sql, params);
    return res.rows;
  }

  /**
   * Record an investment transaction and update holdings / cash balances atomically
   * 
   * FINANCIAL INTEGRITY MANDATES:
   * 1. ALL mutations happen inside a single atomic database transaction (executeTransaction).
   * 2. If ANY step fails, everything is rolled back with ZERO partial records.
   * 3. No floating-point math: All monetary, quantity, basis, and valuation math is done via Decimal.js.
   * 4. Cash movement is represented exclusively through first-class `investment_cash_movements`.
   * 5. BUY creates an investment_cash_movements (direction='OUT', movement_type='INVESTMENT_BUY').
   *    It is NOT an Expense! Moving money from Bank to Investment preserves Net Worth.
   * 6. SELL creates an investment_cash_movements (direction='IN', movement_type='INVESTMENT_SELL').
   *    It is NOT an ordinary Income!
   * 7. DIVIDEND / INTEREST creates an investment_cash_movements (direction='IN'). Exactly ONE cash impact.
   * 8. FEE creates an investment_cash_movements (direction='OUT', movement_type='FEE').
   */
  /**
   * Authoritative Cash Movement Method.
   * Records a first-class cash movement (IN or OUT) and updates the linked account balance atomically.
   * Enforces account ownership and validates sufficient balance on OUT movements.
   */
  static async recordCashMovement(
    userId: string,
    params: {
      investmentTransactionId: string;
      accountId: string;
      direction: 'OUT' | 'IN';
      amount: string | number | Decimal;
      movementType: string;
      transactionDate: string | Date;
      notes?: string | null;
    },
    customClient?: any
  ): Promise<any> {
    const amt = new Decimal(params.amount);
    if (amt.lte(0)) {
      return null;
    }

    const txClient = customClient || (await getRawPgClient());

    // 1. Verify account exists, belongs to user, is active, and lock it FOR UPDATE
    const accRes = await txClient.query(
      `SELECT id, name, current_balance::text as "currentBalance", is_active as "isActive"
       FROM accounts
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [params.accountId, userId]
    );

    if (accRes.rows.length === 0) {
      throw new Error('Source bank/cash account not found or access denied');
    }

    if (!accRes.rows[0].isActive) {
      throw new ApiError(
        409,
        'Source bank/cash account is archived/inactive and cannot be used for cash movements.',
        { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
      );
    }

    const currentBal = new Decimal(accRes.rows[0].currentBalance || '0');

    // 2. Always validate sufficient funds for OUT movements under the held FOR UPDATE row lock
    if (params.direction === 'OUT') {
      if (currentBal.lt(amt)) {
        throw new Error(
          `Insufficient balance in source account. Available: ${currentBal.toFixed(2)}, Required: ${amt.toFixed(2)}`
        );
      }
    }

    // 3. Record investment_cash_movements
    const txDate = new Date(params.transactionDate).toISOString();
    const cmRes = await txClient.query(
      `INSERT INTO investment_cash_movements (
         id, user_id, investment_transaction_id, account_id, direction,
         amount, movement_type, transaction_date, notes
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, direction, amount::text as "amount", movement_type as "movementType",
                 account_id as "accountId", transaction_date as "transactionDate", notes`,
      [
        userId,
        params.investmentTransactionId,
        params.accountId,
        params.direction,
        amt.toFixed(2),
        params.movementType,
        txDate,
        params.notes || null,
      ]
    );

    // 4. Update account balance atomically: decrement for OUT, increment for IN
    if (params.direction === 'OUT') {
      await txClient.query(
        `UPDATE accounts
         SET current_balance = current_balance - $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [amt.toFixed(2), params.accountId, userId]
      );
    } else {
      await txClient.query(
        `UPDATE accounts
         SET current_balance = current_balance + $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [amt.toFixed(2), params.accountId, userId]
      );
    }

    return cmRes.rows[0];
  }

  static async createTransaction(
    userId: string,
    data: any,
    existingClient?: any
  ) {
    return this.recordTransaction(userId, data, existingClient);
  }

  static async recordTransaction(
    userId: string,
    data: {
      investmentAccountId: string;
      instrumentId: string;
      holdingId?: string | null;
      sourceAccountId?: string | null;
      transactionType?: string;
      type?: string;
      transactionDate: string;
      quantity?: string | number;
      price?: string | number;
      pricePerUnit?: string | number;
      grossAmount?: string | number;
      fees?: string | number;
      taxes?: string | number;
      netAmount?: string | number;
      notes?: string | null;
      externalId?: string | null;
      metadata?: Record<string, any> | string | null;
    },
    existingClient?: any
  ) {
    const executeLogic = async (txClient: any) => {
      const txType = ((data.transactionType || data.type || '') as string).trim().toUpperCase();

      // Canonical lock order (matches SIPService.executeSIP & deleteTransaction):
      // (1) investment_accounts -> (2) investment_instruments -> (3) accounts -> (5) investment_holdings

      // 1. Validate & lock investment account ownership and active status
      const accCheck = await txClient.query(
        `SELECT id, currency, is_active as "isActive"
         FROM investment_accounts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [data.investmentAccountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }
      if (!accCheck.rows[0].isActive) {
        throw new ApiError(
          409,
          'Investment account is archived/inactive and cannot be used for new transactions.',
          { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
        );
      }
      const invCurrency = accCheck.rows[0].currency || 'INR';

      // 2. Validate & lock instrument ownership and active status if provided
      let instName = 'Instrument';
      if (data.instrumentId) {
        const instCheck = await txClient.query(
          `SELECT id, name, instrument_type, is_active as "isActive"
           FROM investment_instruments
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [data.instrumentId, userId]
        );
        if (instCheck.rows.length === 0) {
          throw new Error('Investment instrument not found or access denied');
        }
        if (!instCheck.rows[0].isActive) {
          throw new ApiError(
            409,
            'Investment instrument is archived/inactive and cannot be used for new transactions.',
            { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
          );
        }
        instName = instCheck.rows[0].name;
      } else if (txType !== 'FEE') {
        throw new Error('Instrument is required for trade transactions');
      }

      // 3. Validate & lock source cash account ownership and active status if provided
      let srcAccount: any = null;
      if (data.sourceAccountId) {
        const srcCheck = await txClient.query(
          `SELECT id, name, current_balance::text as "currentBalance", is_active as "isActive"
           FROM accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [data.sourceAccountId, userId]
        );
        if (srcCheck.rows.length === 0) {
          throw new Error('Source bank/cash account not found or access denied');
        }
        if (!srcCheck.rows[0].isActive) {
          throw new ApiError(
            409,
            'Source bank/cash account is archived/inactive and cannot be used for new transactions.',
            { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
          );
        }
        srcAccount = srcCheck.rows[0];
      }

      // 4. Decimal-safe monetary and quantity calculations
      // AUTHORITATIVE BACKEND CALCULATION: Client-provided grossAmount/netAmount are strictly ignored
      const qtyStr = data.quantity !== undefined && data.quantity !== null && String(data.quantity).trim() !== ''
        ? String(data.quantity).trim()
        : '0';
      const rawPrice = data.price !== undefined && data.price !== null
        ? data.price
        : data.pricePerUnit;
      const priceStr = rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== ''
        ? String(rawPrice).trim()
        : '0';
      const feesStr = data.fees !== undefined && data.fees !== null && String(data.fees).trim() !== ''
        ? String(data.fees).trim()
        : '0';
      const taxesStr = data.taxes !== undefined && data.taxes !== null && String(data.taxes).trim() !== ''
        ? String(data.taxes).trim()
        : '0';

      let qty: Decimal;
      let unitPrice: Decimal;
      let fees: Decimal;
      let taxes: Decimal;

      try {
        qty = new Decimal(qtyStr);
        unitPrice = new Decimal(priceStr);
        fees = new Decimal(feesStr);
        taxes = new Decimal(taxesStr);
      } catch {
        throw new Error('Transaction parameters contain invalid non-numeric values');
      }

      if (!qty.isFinite() || !unitPrice.isFinite() || !fees.isFinite() || !taxes.isFinite()) {
        throw new Error('Transaction parameters must be valid finite numbers');
      }

      if (qty.lt(0) || unitPrice.lt(0) || fees.lt(0) || taxes.lt(0)) {
        throw new Error('Transaction quantity, price, fees, and taxes must be non-negative');
      }

      let gross: Decimal;
      let net: Decimal;

      const directGross = data.grossAmount !== undefined && data.grossAmount !== null && String(data.grossAmount).trim() !== ''
        ? new Decimal(String(data.grossAmount).trim())
        : null;
      const directNet = data.netAmount !== undefined && data.netAmount !== null && String(data.netAmount).trim() !== ''
        ? new Decimal(String(data.netAmount).trim())
        : null;

      if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
        if (qty.lte(0)) {
          throw new Error('Transaction requires quantity greater than 0');
        }
        gross = qty.times(unitPrice);
        net = gross.plus(fees).plus(taxes);
      } else if (txType === 'SELL') {
        if (qty.lte(0)) {
          throw new Error('SELL transaction requires quantity greater than 0');
        }
        gross = qty.times(unitPrice);
        net = gross.minus(fees).minus(taxes);
        if (net.lt(0)) {
          net = new Decimal(0);
        }
      } else if (txType === 'DIVIDEND' || txType === 'INTEREST') {
        gross = directGross !== null && directGross.gt(0)
          ? directGross
          : (qty.gt(0) && unitPrice.gt(0) ? qty.times(unitPrice) : (unitPrice.gt(0) ? unitPrice : (directNet !== null ? directNet : new Decimal(0))));
        net = directNet !== null && directGross === null && fees.eq(0) && taxes.eq(0)
          ? directNet
          : gross.minus(fees).minus(taxes);
        if (net.lt(0)) {
          net = new Decimal(0);
        }
      } else if (txType === 'FEE') {
        gross = new Decimal(0);
        net = directNet !== null && directNet.gt(0)
          ? directNet
          : (fees.gt(0) || taxes.gt(0) ? fees.plus(taxes) : (unitPrice.gt(0) ? unitPrice : (directGross !== null ? directGross : new Decimal(0))));
      } else if (txType === 'BONUS' || txType === 'SPLIT') {
        gross = new Decimal(0);
        net = fees.plus(taxes);
      } else {
        gross = directGross !== null ? directGross : (qty.gt(0) && unitPrice.gt(0) ? qty.times(unitPrice) : unitPrice);
        net = gross.minus(fees).minus(taxes);
      }

      // If an outflow transaction (BUY, RIGHTS, or FEE) is funded from a source cash account,
      // verify sufficient balance against the locked FOR UPDATE account row before mutating state.
      if (
        (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION' || txType === 'FEE') &&
        data.sourceAccountId &&
        srcAccount &&
        net.gt(0)
      ) {
        const srcBal = new Decimal(srcAccount.currentBalance || '0');
        if (srcBal.lt(net)) {
          throw new Error(
            `Insufficient balance in source account. Available: ${srcBal.toFixed(2)}, Required: ${net.toFixed(2)}`
          );
        }
      }

      // 5. Get or create holding atomically on txClient (if instrumentId is provided)
      let holding: any = null;
      let currentQty = new Decimal('0');
      let currentInvested = new Decimal('0');
      let currentAvgCost = new Decimal('0');
      let currentPrice = new Decimal('0');

      if (data.instrumentId) {
        let existingHolding = await txClient.query(
          `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                  instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                  invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                  current_value::text as "currentValue", currency, is_active as "isActive"
           FROM investment_holdings
           WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
           FOR UPDATE`,
          [userId, data.investmentAccountId, data.instrumentId]
        );

        if (existingHolding.rows.length > 0) {
          holding = existingHolding.rows[0];
        } else {
          const insertedHolding = await txClient.query(
            `INSERT INTO investment_holdings (
               user_id, investment_account_id, instrument_id, quantity, average_cost,
               invested_amount, current_price, current_value, currency, is_active
             )
             VALUES ($1, $2, $3, 0, 0.00, 0.00, 0.00, 0.00, $4, FALSE)
             ON CONFLICT (user_id, investment_account_id, instrument_id) DO NOTHING
             RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                       instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                       invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                       current_value::text as "currentValue", currency, is_active as "isActive"`,
            [userId, data.investmentAccountId, data.instrumentId, invCurrency]
          );
          if (insertedHolding.rows.length > 0) {
            holding = insertedHolding.rows[0];
          } else {
            existingHolding = await txClient.query(
              `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                      instrument_id as "instrumentId", quantity::text as "quantity", average_cost::text as "averageCost",
                      invested_amount::text as "investedAmount", current_price::text as "currentPrice",
                      current_value::text as "currentValue", currency, is_active as "isActive"
               FROM investment_holdings
               WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
               FOR UPDATE`,
              [userId, data.investmentAccountId, data.instrumentId]
            );
            holding = existingHolding.rows[0];
          }
        }

        currentQty = new Decimal(holding.quantity || '0');
        currentInvested = new Decimal(holding.investedAmount || '0');
        currentAvgCost = new Decimal(holding.averageCost || '0');
        currentPrice = new Decimal(holding.currentPrice || '0');
      }

      // 6. Validate applied corporate-action conflicts, prepare manual SPLIT metadata,
      //    and detect whether this holding is ledger-backed or a legacy manually-seeded opening holding.
      const txDateIso = new Date(data.transactionDate).toISOString();
      await InvestmentTransactionsService.assertNoAppliedCorporateActionConflict(
        txClient,
        userId,
        data.instrumentId,
        txType,
        txDateIso,
        'record'
      );

      let priorLedgerTxCount = 0;
      if (data.instrumentId && HOLDING_IMPACTING_TX_TYPES.has(txType)) {
        const priorCountRes = await txClient.query(
          `SELECT COUNT(id)::int as count
           FROM investment_transactions
           WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
             AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')`,
          [userId, data.investmentAccountId, data.instrumentId]
        );
        priorLedgerTxCount = Number(priorCountRes.rows[0]?.count || 0);
      }
      const isLegacyManualHolding = priorLedgerTxCount === 0 && currentQty.gt(0);

      // Prepare canonical metadata (especially for manual SPLIT transactions)
      let parsedMetadata: Record<string, any> | null = null;
      if (data.metadata !== undefined && data.metadata !== null) {
        if (typeof data.metadata === 'string') {
          try {
            const parsed = JSON.parse(data.metadata);
            if (parsed && typeof parsed === 'object') {
              parsedMetadata = parsed;
            }
          } catch {
            parsedMetadata = null;
          }
        } else if (typeof data.metadata === 'object') {
          parsedMetadata = { ...data.metadata };
        }
      }

      let txMetadataJson: string | null = parsedMetadata ? JSON.stringify(parsedMetadata) : null;
      if (txType === 'SPLIT') {
        const hasExplicitRatio =
          parsedMetadata &&
          parsedMetadata.ratioNumerator !== undefined &&
          parsedMetadata.ratioNumerator !== null &&
          parsedMetadata.ratioDenominator !== undefined &&
          parsedMetadata.ratioDenominator !== null &&
          new Decimal(String(parsedMetadata.ratioNumerator)).gt(0) &&
          new Decimal(String(parsedMetadata.ratioDenominator)).gt(0);
        const hasExplicitMultiplier =
          parsedMetadata &&
          parsedMetadata.multiplier !== undefined &&
          parsedMetadata.multiplier !== null &&
          String(parsedMetadata.multiplier).trim() !== '' &&
          new Decimal(String(parsedMetadata.multiplier)).gt(0);

        if (!hasExplicitRatio && !hasExplicitMultiplier) {
          const preSplitQty = isLegacyManualHolding
            ? currentQty
            : await InvestmentTransactionsService.getChronologicalQuantityBeforeSplit(
                txClient,
                userId,
                data.investmentAccountId,
                data.instrumentId,
                txDateIso
              );

          if (qty.lte(0)) {
            throw new Error('SPLIT transaction requires post-split quantity greater than 0.');
          }
          if (preSplitQty.lte(0)) {
            throw new Error('Cannot record SPLIT transaction when holding quantity at the effective date is 0.');
          }
          const splitMultiplier = qty.dividedBy(preSplitQty);
          txMetadataJson = JSON.stringify({
            ...(parsedMetadata || {}),
            manualSplit: true,
            multiplier: splitMultiplier.toString(),
            preQuantity: preSplitQty.toFixed(8),
            postQuantity: qty.toFixed(8),
          });
        }
      }

      // Calculate Realized PnL for legacy manually-seeded SELLs; ledger-backed SELLs are validated and
      // computed chronologically by InvestmentHoldingsService.rebuildHolding right after insert.
      let realizedPnl = new Decimal(0);
      const effectiveAvgCost = currentQty.gt(0) && currentInvested.gt(0)
        ? currentInvested.dividedBy(currentQty)
        : currentAvgCost;

      if (txType === 'SELL' && isLegacyManualHolding) {
        if (qty.gt(currentQty)) {
          throw new Error(
            `Insufficient holding quantity. Cannot sell ${qty.toString()} units when only ${currentQty.toString()} units are held.`
          );
        }
        const costBasisSold = qty.times(effectiveAvgCost);
        realizedPnl = net.minus(costBasisSold);
      }

      // 7. Insert investment transaction on txClient
      const txRes = await txClient.query(
        `INSERT INTO investment_transactions (
           user_id, investment_account_id, instrument_id, holding_id, source_account_id,
           transaction_type, transaction_date, quantity, price, gross_amount, fees, taxes,
           net_amount, realized_pnl, notes, external_id, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                   instrument_id as "instrumentId", holding_id as "holdingId", source_account_id as "sourceAccountId",
                   transaction_type as "transactionType", transaction_date as "transactionDate",
                   quantity::text as "quantity", price::text as "price", gross_amount::text as "grossAmount",
                   fees::text as "fees", taxes::text as "taxes", net_amount::text as "netAmount",
                   realized_pnl::text as "realizedPnl", metadata,
                   notes, external_id as "externalId", created_at as "createdAt", updated_at as "updatedAt"`,
        [
          userId,
          data.investmentAccountId,
          data.instrumentId || null,
          holding ? holding.id : null,
          data.sourceAccountId || null,
          txType,
          txDateIso,
          qty.toFixed(8),
          unitPrice.toFixed(2),
          gross.toFixed(2),
          fees.toFixed(2),
          taxes.toFixed(2),
          net.toFixed(2),
          realizedPnl.toFixed(2),
          data.notes?.trim() || null,
          data.externalId ? data.externalId.trim() : null,
          txMetadataJson,
        ]
      );

      const insertedTx = txRes.rows[0];

      // 8. Update Holding authoritatively and record Cash Movements atomically
      if (holding && HOLDING_IMPACTING_TX_TYPES.has(txType)) {
        if (!isLegacyManualHolding) {
          // Standard ledger-backed path: rebuild ONLY this single affected holding chronologically.
          // Validates effective-date SELL quantities (rolling back on violation), recalculates
          // realized_pnl on affected SELLs, and preserves authoritative latest market_prices.
          await InvestmentHoldingsService.rebuildHolding(
            userId,
            data.investmentAccountId,
            data.instrumentId,
            txClient,
            holding
          );

          if (txType === 'SELL') {
            const refreshedPnlRes = await txClient.query(
              `SELECT realized_pnl::text as "realizedPnl"
               FROM investment_transactions
               WHERE id = $1 AND user_id = $2`,
              [insertedTx.id, userId]
            );
            if (refreshedPnlRes.rows[0]) {
              insertedTx.realizedPnl = refreshedPnlRes.rows[0].realizedPnl;
            }
          }
        } else {
          // Legacy manually-seeded opening holding (pre-existing holding row with 0 prior ledger transactions).
          // Protect authoritative latest market price from market_prices in this path as well.
          const latestMarketPrice = await InvestmentTransactionsService.getLatestMarketPrice(
            txClient,
            data.instrumentId
          );

          if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
            const newQty = currentQty.plus(qty);
            const newInvested = currentInvested.plus(net);
            const newAvgCost = newQty.gt(0) ? newInvested.dividedBy(newQty) : unitPrice;
            const newPrice = latestMarketPrice ?? (unitPrice.gt(0) ? unitPrice : currentPrice);
            const valuationPrice = newPrice.gt(0) ? newPrice : newAvgCost;
            const newValue = newQty.times(valuationPrice);
            const nextIsActive = newQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, invested_amount = $2, average_cost = $3,
                   current_price = $4, current_value = $5, is_active = $6, updated_at = NOW()
               WHERE id = $7 AND user_id = $8`,
              [
                newQty.toFixed(8),
                newInvested.toFixed(2),
                newAvgCost.toFixed(2),
                newPrice.toFixed(2),
                newValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          } else if (txType === 'SELL') {
            const rawNewQty = currentQty.minus(qty);
            const newQty = rawNewQty.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNewQty;
            const nextIsActive = newQty.gt(0);
            const newInvested = nextIsActive ? newQty.times(effectiveAvgCost) : new Decimal(0);
            const newAvgCost = nextIsActive ? effectiveAvgCost : new Decimal(0);
            const newPrice = latestMarketPrice ?? (unitPrice.gt(0) ? unitPrice : currentPrice);
            const valuationPrice = newPrice.gt(0) ? newPrice : (newAvgCost.gt(0) ? newAvgCost : currentPrice);
            const newValue = nextIsActive ? newQty.times(valuationPrice) : new Decimal(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, invested_amount = $2, average_cost = $3,
                   current_price = $4, current_value = $5, is_active = $6, updated_at = NOW()
               WHERE id = $7 AND user_id = $8`,
              [
                newQty.toFixed(8),
                newInvested.toFixed(2),
                newAvgCost.toFixed(2),
                newPrice.toFixed(2),
                newValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          } else if (txType === 'BONUS') {
            const newQty = currentQty.plus(qty);
            const newAvgCost = newQty.gt(0) ? currentInvested.dividedBy(newQty) : currentAvgCost;
            const newPrice = latestMarketPrice ?? (unitPrice.gt(0) ? unitPrice : currentPrice);
            const valuationPrice = newPrice.gt(0) ? newPrice : newAvgCost;
            const newValue = newQty.times(valuationPrice);
            const nextIsActive = newQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, average_cost = $2, current_price = $3, current_value = $4,
                   is_active = $5, updated_at = NOW()
               WHERE id = $6 AND user_id = $7`,
              [
                newQty.toFixed(8),
                newAvgCost.toFixed(2),
                newPrice.toFixed(2),
                newValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          } else if (txType === 'SPLIT') {
            const multiplier = InvestmentHoldingsService.resolveSplitMultiplier(
              txMetadataJson,
              qty,
              currentQty
            );
            const newQty = currentQty.times(multiplier);
            const newAvgCost = newQty.gt(0) ? currentInvested.dividedBy(newQty) : currentAvgCost;
            const splitFallbackPrice = currentPrice.gt(0) && multiplier.gt(0)
              ? currentPrice.dividedBy(multiplier)
              : (unitPrice.gt(0) ? unitPrice : currentPrice);
            const newPrice = latestMarketPrice ?? splitFallbackPrice;
            const valuationPrice = newPrice.gt(0) ? newPrice : newAvgCost;
            const newValue = newQty.times(valuationPrice);
            const nextIsActive = newQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, average_cost = $2, current_price = $3, current_value = $4,
                   is_active = $5, updated_at = NOW()
               WHERE id = $6 AND user_id = $7`,
              [
                newQty.toFixed(8),
                newAvgCost.toFixed(2),
                newPrice.toFixed(2),
                newValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          }
        }
      }

      // Cash movements (independent of whether holding used rebuildHolding or legacy opening path)
      if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
        if (data.sourceAccountId) {
          const desc = data.notes?.trim() || `Investment Purchase: ${qty.toString()} units of ${instName}`;
          const cm = await InvestmentTransactionsService.recordCashMovement(
            userId,
            {
              investmentTransactionId: insertedTx.id,
              accountId: data.sourceAccountId,
              direction: 'OUT',
              amount: net,
              movementType: 'INVESTMENT_BUY',
              transactionDate: data.transactionDate,
              notes: desc,
            },
            txClient
          );
          insertedTx.cashMovement = cm;
          insertedTx.cashMovementId = cm ? cm.id : null;
        }
      } else if (txType === 'SELL') {
        if (data.sourceAccountId) {
          const desc = data.notes?.trim() || `Investment Sale: ${qty.toString()} units of ${instName}`;
          const cm = await InvestmentTransactionsService.recordCashMovement(
            userId,
            {
              investmentTransactionId: insertedTx.id,
              accountId: data.sourceAccountId,
              direction: 'IN',
              amount: net,
              movementType: 'INVESTMENT_SELL',
              transactionDate: data.transactionDate,
              notes: desc,
            },
            txClient
          );
          insertedTx.cashMovement = cm;
          insertedTx.cashMovementId = cm ? cm.id : null;
        }
      } else if (txType === 'DIVIDEND' || txType === 'INTEREST') {
        if (data.sourceAccountId) {
          const mType = txType === 'DIVIDEND' ? 'DIVIDEND' : 'INTEREST';
          const desc = data.notes?.trim() || `Investment ${mType}: ${instName}`;
          const cm = await InvestmentTransactionsService.recordCashMovement(
            userId,
            {
              investmentTransactionId: insertedTx.id,
              accountId: data.sourceAccountId,
              direction: 'IN',
              amount: net,
              movementType: mType,
              transactionDate: data.transactionDate,
              notes: desc,
            },
            txClient
          );
          insertedTx.cashMovement = cm;
          insertedTx.cashMovementId = cm ? cm.id : null;
        }
      } else if (txType === 'FEE') {
        if (data.sourceAccountId) {
          const desc = data.notes?.trim() || `Investment Fee: ${instName}`;
          const cm = await InvestmentTransactionsService.recordCashMovement(
            userId,
            {
              investmentTransactionId: insertedTx.id,
              accountId: data.sourceAccountId,
              direction: 'OUT',
              amount: net,
              movementType: 'FEE',
              transactionDate: data.transactionDate,
              notes: desc,
            },
            txClient
          );
          insertedTx.cashMovement = cm;
          insertedTx.cashMovementId = cm ? cm.id : null;
        }
      }

      // Automatically maintain deterministic FIFO tax lots for all tax-impacting transaction types
      if (TAX_IMPACTING_TX_TYPES.has(txType)) {
        await TaxEngineService.replayUserTaxRealizations(userId, txClient);
      }

      return insertedTx;
    };

    if (existingClient) {
      return await executeLogic(existingClient);
    }
    return await executeTransaction(executeLogic);
  }

  /**
   * Delete an investment transaction and atomically reverse holding, cash movements, and account balances.
   * Canonical lock order: (3) accounts ASC -> (5) investment_holdings -> (6) investment_transactions -> (7) investment_cash_movements
   */
  static async deleteTransaction(
    userId: string,
    transactionId: string,
    options?: {
      _testHookBeforeTransactionLock?: (txClient: any, attempt: number) => Promise<void>;
    }
  ) {
    const MAX_LOCK_ORDER_RETRIES = 3;
    class DeleteLockOrderRetryError extends Error {
      constructor() {
        super('Transaction linked holding or cash movement accounts changed before lock acquisition');
        this.name = 'DeleteLockOrderRetryError';
      }
    }

    for (let attempt = 1; attempt <= MAX_LOCK_ORDER_RETRIES; attempt++) {
      try {
        return await executeTransaction(async (txClient) => {
          // 0. Unlocked pre-read to identify target accounts and holding for canonical lock ordering
          const preTxRes = await txClient.query(
            `SELECT id, holding_id as "holdingId",
                    investment_account_id as "investmentAccountId",
                    instrument_id as "instrumentId"
             FROM investment_transactions
             WHERE id = $1 AND user_id = $2`,
            [transactionId, userId]
          );
          if (preTxRes.rows.length === 0) {
            throw new Error('Investment transaction not found or access denied.');
          }
          let preHoldingId: string | null = preTxRes.rows[0].holdingId || null;
          if (
            !preHoldingId &&
            preTxRes.rows[0].investmentAccountId &&
            preTxRes.rows[0].instrumentId
          ) {
            const lookupHoldRes = await txClient.query(
              `SELECT id
               FROM investment_holdings
               WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3`,
              [userId, preTxRes.rows[0].investmentAccountId, preTxRes.rows[0].instrumentId]
            );
            preHoldingId = lookupHoldRes.rows[0]?.id || null;
          }

          const preCmRes = await txClient.query(
            `SELECT DISTINCT account_id as "accountId"
             FROM investment_cash_movements
             WHERE investment_transaction_id = $1 AND user_id = $2
             ORDER BY account_id ASC`,
            [transactionId, userId]
          );
          const preAccountIds: string[] = preCmRes.rows
            .map((r: any) => r.accountId)
            .filter((id: any): id is string => typeof id === 'string' && id.length > 0);
          const lockedAccountIds = new Set<string>();

          // Lock (3): Affected bank/cash accounts in deterministic ascending UUID order
          if (preAccountIds.length > 0) {
            const lockedAccRes = await txClient.query(
              `SELECT id FROM accounts
               WHERE user_id = $1 AND id = ANY($2::uuid[])
               ORDER BY id ASC
               FOR UPDATE`,
              [userId, preAccountIds]
            );
            for (const row of lockedAccRes.rows) {
              lockedAccountIds.add(row.id);
            }
          }

          // Lock (5): Affected holding row (if present)
          let lockedHolding: any = null;
          if (preHoldingId) {
            const holdRes = await txClient.query(
              `SELECT id, investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                      quantity::text as "quantity", invested_amount::text as "investedAmount",
                      average_cost::text as "averageCost", current_price::text as "currentPrice"
               FROM investment_holdings
               WHERE id = $1 AND user_id = $2
               FOR UPDATE`,
              [preHoldingId, userId]
            );
            lockedHolding = holdRes.rows[0] || null;
          }

          if (options?._testHookBeforeTransactionLock) {
            await options._testHookBeforeTransactionLock(txClient, attempt);
          }

          // Lock (6): Target investment transaction row
          const txRes = await txClient.query(
            `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                    instrument_id as "instrumentId", holding_id as "holdingId",
                    source_account_id as "sourceAccountId", transaction_type as "transactionType",
                    transaction_date as "transactionDate", corporate_action_id as "corporateActionId",
                    quantity::text as "quantity", price::text as "price",
                    gross_amount::text as "grossAmount", net_amount::text as "netAmount",
                    realized_pnl::text as "realizedPnl"
             FROM investment_transactions
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [transactionId, userId]
          );

          if (txRes.rows.length === 0) {
            throw new Error('Investment transaction not found or access denied.');
          }
          const tx = txRes.rows[0];

          // H9-06 Guard: Block deletion while legacy linked financial ledger transactions reference this row
          const legacyLinkRes = await txClient.query(
            `SELECT COUNT(id)::int as count
             FROM transactions
             WHERE user_id = $1 AND investment_transaction_id = $2`,
            [userId, transactionId]
          );
          if (Number(legacyLinkRes.rows[0]?.count || 0) > 0) {
            throw new ApiError(
              409,
              'Cannot delete investment transaction because legacy linked financial ledger transaction(s) still reference it.',
              { code: 'LEGACY_LINKED_TRANSACTIONS_EXIST', expose: true }
            );
          }

          // H10-02 Guard: Block direct deletion of corporate-action-generated transactions
          const caAdjRes = await txClient.query(
            `SELECT COUNT(id)::int as count
             FROM corporate_action_adjustments
             WHERE user_id = $1 AND investment_transaction_id = $2`,
            [userId, transactionId]
          );
          if (tx.corporateActionId || Number(caAdjRes.rows[0]?.count || 0) > 0) {
            throw new ApiError(
              409,
              'Cannot directly delete a corporate-action-generated transaction.',
              { code: 'CORPORATE_ACTION_TRANSACTION_PROTECTED', expose: true }
            );
          }

          // H10-01/H10-02/H10-05 Guard: Block deletion of historical transactions depended on by an applied corporate action
          if (tx.instrumentId && HOLDING_IMPACTING_TX_TYPES.has(tx.transactionType)) {
            await InvestmentTransactionsService.assertNoAppliedCorporateActionConflict(
              txClient,
              userId,
              tx.instrumentId,
              tx.transactionType,
              new Date(tx.transactionDate).toISOString(),
              'delete'
            );
          }

          // Lock (7): Linked cash movements in deterministic order
          const cmRes = await txClient.query(
            `SELECT id, account_id as "accountId", direction, amount::text as "amount", movement_type as "movementType"
             FROM investment_cash_movements
             WHERE investment_transaction_id = $1 AND user_id = $2
             ORDER BY account_id ASC, id ASC
             FOR UPDATE`,
            [transactionId, userId]
          );

          // Never acquire lower-ranked locks (accounts Rank 3 or investment_holdings Rank 5)
          // while holding Rank 6/7 locks. Roll back and restart to lock cleanly in canonical order.
          const hasMissingAccountIds = cmRes.rows.some(
            (cm: any) =>
              typeof cm.accountId === 'string' &&
              cm.accountId.length > 0 &&
              !lockedAccountIds.has(cm.accountId)
          );
          const holdingChanged =
            Boolean(tx.holdingId) && (!lockedHolding || lockedHolding.id !== tx.holdingId);

          if (hasMissingAccountIds || holdingChanged) {
            throw new DeleteLockOrderRetryError();
          }

          // 2. Reverse linked cash movements and delete them
          for (const cm of cmRes.rows) {
            const cmAmt = new Decimal(cm.amount);
            if (cm.direction === 'OUT') {
              // Reverse OUT movement -> Credit account back
              await txClient.query(
                `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW()
                 WHERE id = $2 AND user_id = $3`,
                [cmAmt.toFixed(2), cm.accountId, userId]
              );
            } else if (cm.direction === 'IN') {
              // Reverse IN movement -> Debit account
              await txClient.query(
                `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW()
                 WHERE id = $2 AND user_id = $3`,
                [cmAmt.toFixed(2), cm.accountId, userId]
              );
            }
            await txClient.query(
              `DELETE FROM investment_cash_movements WHERE id = $1 AND user_id = $2`,
              [cm.id, userId]
            );
          }

          // 3. Delete the investment transaction and verify deletion succeeded before rebuilding holding
          const deletedRes = await txClient.query(
            `DELETE FROM investment_transactions WHERE id = $1 AND user_id = $2 RETURNING id`,
            [transactionId, userId]
          );
          if (deletedRes.rows.length === 0) {
            throw new Error('Investment transaction not found or access denied.');
          }

          // 4. Authoritatively rebuild the affected holding from the remaining chronological ledger.
          // If deleting an earlier BUY leaves a later SELL invalid, rebuildHolding throws and rolls back cleanly.
          if (
            HOLDING_IMPACTING_TX_TYPES.has(tx.transactionType) &&
            tx.investmentAccountId &&
            tx.instrumentId
          ) {
            const reusableLockedHolding =
              lockedHolding &&
              lockedHolding.investmentAccountId === tx.investmentAccountId &&
              lockedHolding.instrumentId === tx.instrumentId
                ? lockedHolding
                : null;

            await InvestmentHoldingsService.rebuildHolding(
              userId,
              tx.investmentAccountId,
              tx.instrumentId,
              txClient,
              reusableLockedHolding
            );
          }

          // 5. Replay FIFO tax realizations for all tax-impacting deletions
          if (TAX_IMPACTING_TX_TYPES.has(tx.transactionType)) {
            await TaxEngineService.replayUserTaxRealizations(userId, txClient);
          }

          return {
            success: true,
            message: 'Investment transaction and linked cash movements deleted successfully',
          };
        });
      } catch (err) {
        if (err instanceof DeleteLockOrderRetryError) {
          if (attempt < MAX_LOCK_ORDER_RETRIES) {
            continue;
          }
          throw new ApiError(
            409,
            'Transaction linked records changed concurrently during deletion. Please retry.',
            { code: 'CONCURRENT_LOCK_ORDER_CONFLICT', expose: true }
          );
        }
        throw err;
      }
    }

    throw new ApiError(
      409,
      'Transaction linked records changed concurrently during deletion. Please retry.',
      { code: 'CONCURRENT_LOCK_ORDER_CONFLICT', expose: true }
    );
  }
}
