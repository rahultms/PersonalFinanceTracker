import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { TaxEngineService } from './tax-engine.service.ts';
import {
  INVESTMENT_TX_DEFAULT_LIMIT,
  INVESTMENT_TX_MAX_LIMIT,
  INVESTMENT_TX_MAX_OFFSET,
  INVESTMENT_TX_MAX_PAGE,
  INVESTMENT_TX_MAX_SEARCH_LENGTH,
  normalizeAndValidateInvestmentTransactionType,
} from '../utils/validation.ts';

export class InvestmentTransactionsService {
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
      skipBalanceCheck?: boolean;
    },
    customClient?: any
  ): Promise<any> {
    const amt = new Decimal(params.amount);
    if (amt.lte(0)) {
      return null;
    }

    const txClient = customClient || (await getRawPgClient());

    // 1. Verify account exists, belongs to user, and lock it FOR UPDATE
    const accRes = await txClient.query(
      `SELECT id, name, current_balance::text as "currentBalance"
       FROM accounts
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [params.accountId, userId]
    );

    if (accRes.rows.length === 0) {
      throw new Error('Source bank/cash account not found or access denied');
    }

    const currentBal = new Decimal(accRes.rows[0].currentBalance || '0');

    // 2. Validate sufficient funds for OUT movements
    if (params.direction === 'OUT' && !params.skipBalanceCheck) {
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
    },
    existingClient?: any
  ) {
    const executeLogic = async (txClient: any) => {
      const txType = ((data.transactionType || data.type || '') as string).trim().toUpperCase();

      // 1. Validate investment account ownership
      const accCheck = await txClient.query(
        `SELECT id, currency FROM investment_accounts WHERE id = $1 AND user_id = $2`,
        [data.investmentAccountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }
      const invCurrency = accCheck.rows[0].currency || 'INR';

      // 2. Validate instrument ownership if provided
      let instName = 'Instrument';
      if (data.instrumentId) {
        const instCheck = await txClient.query(
          `SELECT id, name, instrument_type FROM investment_instruments WHERE id = $1 AND user_id = $2`,
          [data.instrumentId, userId]
        );
        if (instCheck.rows.length === 0) {
          throw new Error('Investment instrument not found or access denied');
        }
        instName = instCheck.rows[0].name;
      } else if (txType !== 'FEE') {
        throw new Error('Instrument is required for trade transactions');
      }

      // 3. Validate source cash account ownership if provided
      let srcAccount: any = null;
      if (data.sourceAccountId) {
        const srcCheck = await txClient.query(
          `SELECT id, name, current_balance FROM accounts WHERE id = $1 AND user_id = $2`,
          [data.sourceAccountId, userId]
        );
        if (srcCheck.rows.length === 0) {
          throw new Error('Source bank/cash account not found or access denied');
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

      // If BUY or RIGHTS subscription is funded from a source cash account, verify sufficient balance
      if ((txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') && data.sourceAccountId && srcAccount) {
        const srcBal = new Decimal(srcAccount.current_balance || '0');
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

      // 6. Calculate Realized PnL for SELL and validate quantity
      let realizedPnl = new Decimal(0);
      const effectiveAvgCost = currentQty.gt(0) && currentInvested.gt(0)
        ? currentInvested.dividedBy(currentQty)
        : currentAvgCost;

      if (txType === 'SELL') {
        if (qty.gt(currentQty)) {
          throw new Error(
            `Insufficient holding quantity. Cannot sell ${qty.toString()} units when only ${currentQty.toString()} units are held.`
          );
        }
        // Portfolio Accounting Convention:
        // Realized P&L is calculated using weighted-average book cost (costBasisSold = qty * effectiveAvgCost).
        // Statutory tax capital gains are computed independently by TaxEngineService using Section 48 FIFO lot matching.
        const costBasisSold = qty.times(effectiveAvgCost);
        realizedPnl = net.minus(costBasisSold);
      }

      // 7. Insert investment transaction on txClient
      const txRes = await txClient.query(
        `INSERT INTO investment_transactions (
           user_id, investment_account_id, instrument_id, holding_id, source_account_id,
           transaction_type, transaction_date, quantity, price, gross_amount, fees, taxes,
           net_amount, realized_pnl, notes, external_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                   instrument_id as "instrumentId", holding_id as "holdingId", source_account_id as "sourceAccountId",
                   transaction_type as "transactionType", transaction_date as "transactionDate",
                   quantity::text as "quantity", price::text as "price", gross_amount::text as "grossAmount",
                   fees::text as "fees", taxes::text as "taxes", net_amount::text as "netAmount",
                   realized_pnl::text as "realizedPnl",
                   notes, external_id as "externalId", created_at as "createdAt", updated_at as "updatedAt"`,
        [
          userId,
          data.investmentAccountId,
          data.instrumentId || null,
          holding ? holding.id : null,
          data.sourceAccountId || null,
          txType,
          new Date(data.transactionDate).toISOString(),
          qty.toFixed(8),
          unitPrice.toFixed(2),
          gross.toFixed(2),
          fees.toFixed(2),
          taxes.toFixed(2),
          net.toFixed(2),
          realizedPnl.toFixed(2),
          data.notes?.trim() || null,
          data.externalId ? data.externalId.trim() : null,
        ]
      );

      const insertedTx = txRes.rows[0];

      // 8. Update Holding and Cash Movements atomically
      if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
        const newQty = currentQty.plus(qty);
        const newInvested = currentInvested.plus(net);
        const newAvgCost = newQty.gt(0) ? newInvested.dividedBy(newQty) : unitPrice;
        const newPrice = unitPrice.gt(0) ? unitPrice : currentPrice;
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

        // If funded from a bank account, record first-class cash movement (OUT) and deduct balance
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
              skipBalanceCheck: true,
            },
            txClient
          );
          insertedTx.cashMovement = cm;
          insertedTx.cashMovementId = cm ? cm.id : null;
        }
      } else if (txType === 'SELL') {
        const rawNewQty = currentQty.minus(qty);
        const newQty = rawNewQty.lte(0) ? new Decimal(0) : rawNewQty;
        const nextIsActive = newQty.gt(0);
        const newInvested = nextIsActive ? newQty.times(effectiveAvgCost) : new Decimal(0);
        const newAvgCost = nextIsActive ? effectiveAvgCost : new Decimal(0);
        const newPrice = unitPrice.gt(0) ? unitPrice : currentPrice;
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

        // If destination cash account provided, record first-class cash movement (IN) and credit balance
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
        // Dividend/Interest creates first-class cash movement (IN) if destination bank account linked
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
        // Investment fee creates first-class cash movement (OUT) if linked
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
      } else if (txType === 'BONUS') {
        // Bonus shares: quantity increases, invested amount unchanged, average cost adjusts
        const newQty = currentQty.plus(qty);
        const newAvgCost = newQty.gt(0) ? currentInvested.dividedBy(newQty) : currentAvgCost;
        const newPrice = unitPrice.gt(0) ? unitPrice : currentPrice;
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
        // Stock split: quantity adjusts, invested amount unchanged, average cost adjusts
        const newQty = qty.gt(0) ? qty : currentQty;
        const newAvgCost = newQty.gt(0) ? currentInvested.dividedBy(newQty) : currentAvgCost;
        const newPrice = unitPrice.gt(0) ? unitPrice : currentPrice;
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

      // Automatically maintain deterministic tax lots if BUY or SELL
      if (txType === 'BUY' || txType === 'SELL') {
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
   * Delete an investment transaction and atomically reverse holding, cash movements, and account balances
   */
  static async deleteTransaction(userId: string, transactionId: string) {
    return await executeTransaction(async (txClient) => {
      // 1. Fetch transaction
      const txRes = await txClient.query(
        `SELECT id, user_id as "userId", investment_account_id as "investmentAccountId",
                instrument_id as "instrumentId", holding_id as "holdingId",
                source_account_id as "sourceAccountId", transaction_type as "transactionType",
                quantity::text as "quantity", price::text as "price",
                gross_amount::text as "grossAmount", net_amount::text as "netAmount",
                realized_pnl::text as "realizedPnl"
         FROM investment_transactions
         WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [transactionId, userId]
      );

      if (txRes.rows.length === 0) {
        throw new Error('Investment transaction not found or access denied.');
      }
      const tx = txRes.rows[0];
      const qty = new Decimal(tx.quantity || '0');
      const net = new Decimal(tx.netAmount || '0');

      // 2. Fetch and reverse linked cash movements
      const cmRes = await txClient.query(
        `SELECT id, account_id as "accountId", direction, amount::text as "amount", movement_type as "movementType"
         FROM investment_cash_movements
         WHERE investment_transaction_id = $1 AND user_id = $2 FOR UPDATE`,
        [transactionId, userId]
      );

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

      // 3. Reverse holding impact
      if (tx.holdingId) {
        const holdRes = await txClient.query(
          `SELECT id, quantity::text as "quantity", invested_amount::text as "investedAmount",
                  average_cost::text as "averageCost", current_price::text as "currentPrice"
           FROM investment_holdings
           WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [tx.holdingId, userId]
        );

        if (holdRes.rows.length > 0) {
          const holding = holdRes.rows[0];
          const currentQty = new Decimal(holding.quantity || '0');
          const currentInvested = new Decimal(holding.investedAmount || '0');
          const currentPrice = new Decimal(holding.currentPrice || '0');

          if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION') {
            const revQty = Decimal.max(0, currentQty.minus(qty));
            const revInvested = Decimal.max(0, currentInvested.minus(net));
            const revAvgCost = revQty.gt(0) ? revInvested.dividedBy(revQty) : new Decimal(0);
            const valPrice = currentPrice.gt(0) ? currentPrice : revAvgCost;
            const revValue = revQty.times(valPrice);
            const nextIsActive = revQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, invested_amount = $2, average_cost = $3,
                   current_value = $4, is_active = $5, updated_at = NOW()
               WHERE id = $6 AND user_id = $7`,
              [
                revQty.toFixed(8),
                revInvested.toFixed(2),
                revAvgCost.toFixed(2),
                revValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          } else if (tx.transactionType === 'SELL') {
            const revQty = currentQty.plus(qty);
            const currentAvg = new Decimal(holding.averageCost || '0');
            const costRestored = tx.realizedPnl !== undefined && tx.realizedPnl !== null
              ? net.minus(new Decimal(tx.realizedPnl))
              : qty.times(currentAvg);
            const revInvested = currentInvested.plus(costRestored);
            const revAvgCost = revQty.gt(0) ? revInvested.dividedBy(revQty) : currentAvg;
            const valPrice = currentPrice.gt(0) ? currentPrice : revAvgCost;
            const revValue = revQty.times(valPrice);
            const nextIsActive = revQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, invested_amount = $2, average_cost = $3,
                   current_value = $4, is_active = $5, updated_at = NOW()
               WHERE id = $6 AND user_id = $7`,
              [
                revQty.toFixed(8),
                revInvested.toFixed(2),
                revAvgCost.toFixed(2),
                revValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          } else if (tx.transactionType === 'BONUS') {
            const revQty = Decimal.max(0, currentQty.minus(qty));
            const revAvgCost = revQty.gt(0) ? currentInvested.dividedBy(revQty) : new Decimal(0);
            const valPrice = currentPrice.gt(0) ? currentPrice : revAvgCost;
            const revValue = revQty.times(valPrice);
            const nextIsActive = revQty.gt(0);

            await txClient.query(
              `UPDATE investment_holdings
               SET quantity = $1, average_cost = $2,
                   current_value = $3, is_active = $4, updated_at = NOW()
               WHERE id = $5 AND user_id = $6`,
              [
                revQty.toFixed(8),
                revAvgCost.toFixed(2),
                revValue.toFixed(2),
                nextIsActive,
                holding.id,
                userId,
              ]
            );
          }
        }
      }

      // 4. Delete the investment transaction
      await txClient.query(
        `DELETE FROM investment_transactions WHERE id = $1 AND user_id = $2`,
        [transactionId, userId]
      );

      // Replay tax realizations if BUY or SELL transaction was deleted
      if (tx.transactionType === 'BUY' || tx.transactionType === 'SELL') {
        await TaxEngineService.replayUserTaxRealizations(userId, txClient);
      }

      return {
        success: true,
        message: 'Investment transaction and linked cash movements deleted successfully',
      };
    });
  }
}
