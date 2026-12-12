import Decimal from 'decimal.js';
import { getRawPgClient, executeTransaction } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_WITH_OFFSET_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Application business-date timezone policy: Asia/Kolkata (IST, fixed UTC+05:30, no DST).
 * Aligns with `getIndiaBusinessDateString` in `backend/src/utils/validation.ts`.
 */
const IST_OFFSET_MS = 330 * 60 * 1000;

interface ParsedDateBound {
  raw: string;
  isDateOnly: boolean;
  /** SQL parameter ISO UTC timestamp */
  sqlParam: string;
  /** Operator for endDate ('<' for date-only exclusive next-day IST midnight, '<=' for full ISO) */
  endOperator: '<' | '<=';
  /** Epoch ms representing the inclusive lower instant of this bound (for ordering comparison) */
  startMs: number;
  /** Epoch ms representing the inclusive upper instant of this bound (for ordering comparison) */
  inclusiveEndMs: number;
}

function assertValidCalendarDateParts(year: number, month: number, day: number, fieldName: string, raw: string): void {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new ApiError(400, `Invalid ${fieldName} '${raw}'. Expected a valid calendar date.`);
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ApiError(400, `Invalid ${fieldName} '${raw}'. Calendar date does not exist.`);
  }
}

export function parseTransactionDateFilter(rawInput: unknown, fieldName: 'startDate' | 'endDate'): ParsedDateBound {
  if (typeof rawInput !== 'string') {
    throw new ApiError(400, `Invalid ${fieldName}: expected a single date string.`);
  }

  const raw = rawInput.trim();
  if (!raw) {
    throw new ApiError(400, `Invalid ${fieldName}: date value cannot be empty.`);
  }

  const dateOnlyMatch = raw.match(DATE_ONLY_REGEX);
  if (dateOnlyMatch) {
    const year = parseInt(dateOnlyMatch[1], 10);
    const month = parseInt(dateOnlyMatch[2], 10);
    const day = parseInt(dateOnlyMatch[3], 10);
    assertValidCalendarDateParts(year, month, day, fieldName, raw);

    // Date-only values represent full Asia/Kolkata (IST, UTC+05:30) business calendar days:
    // startDate -> inclusive YYYY-MM-DD 00:00:00.000+05:30
    // endDate   -> exclusive (YYYY-MM-DD + 1 day) 00:00:00.000+05:30
    const dayStartIstMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - IST_OFFSET_MS;
    const nextDayStartIstMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) - IST_OFFSET_MS;

    return {
      raw,
      isDateOnly: true,
      sqlParam: new Date(fieldName === 'endDate' ? nextDayStartIstMs : dayStartIstMs).toISOString(),
      endOperator: '<',
      startMs: dayStartIstMs,
      inclusiveEndMs: nextDayStartIstMs - 1,
    };
  }

  // Require explicit timezone offset ('Z' or '±HH:MM') for ISO-8601 timestamps so server-local timezone can never skew parsing
  const isoMatch = raw.match(ISO_TIMESTAMP_WITH_OFFSET_REGEX);
  if (!isoMatch) {
    throw new ApiError(
      400,
      `Invalid ${fieldName} '${raw}'. Expected YYYY-MM-DD or ISO 8601 timestamp with explicit timezone offset (Z or ±HH:MM).`
    );
  }

  const year = parseInt(isoMatch[1], 10);
  const month = parseInt(isoMatch[2], 10);
  const day = parseInt(isoMatch[3], 10);
  const hour = parseInt(isoMatch[4], 10);
  const minute = parseInt(isoMatch[5], 10);
  const second = isoMatch[6] !== undefined ? parseInt(isoMatch[6], 10) : 0;
  assertValidCalendarDateParts(year, month, day, fieldName, raw);

  if (hour > 23 || minute > 59 || second > 59) {
    throw new ApiError(400, `Invalid ${fieldName} '${raw}'. Time component is out of range.`);
  }
  if (isoMatch[8] !== undefined) {
    const offsetHours = parseInt(isoMatch[9], 10);
    const offsetMinutes = parseInt(isoMatch[10], 10);
    if (offsetHours > 23 || offsetMinutes > 59) {
      throw new ApiError(400, `Invalid ${fieldName} '${raw}'. Timezone offset is out of range.`);
    }
  }

  const parsedMs = Date.parse(raw);
  if (Number.isNaN(parsedMs)) {
    throw new ApiError(
      400,
      `Invalid ${fieldName} '${raw}'. Expected YYYY-MM-DD or ISO 8601 timestamp with explicit timezone offset (Z or ±HH:MM).`
    );
  }

  const iso = new Date(parsedMs).toISOString();
  return {
    raw,
    isDateOnly: false,
    sqlParam: iso,
    endOperator: '<=',
    startMs: parsedMs,
    inclusiveEndMs: parsedMs,
  };
}

const MONETARY_AMOUNT_REGEX = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

function parsePositiveAmount(rawAmount: string): Decimal {
  if (typeof rawAmount !== 'string' || !rawAmount.trim()) {
    throw new ApiError(400, 'Amount must be a valid number greater than zero.');
  }
  const trimmed = rawAmount.trim();
  let amountDec: Decimal;
  try {
    amountDec = new Decimal(trimmed);
  } catch {
    throw new ApiError(400, 'Amount must be a valid number greater than zero.');
  }
  if (!amountDec.isFinite() || amountDec.lte(0)) {
    throw new ApiError(400, 'Amount must be greater than zero.');
  }
  if (!MONETARY_AMOUNT_REGEX.test(trimmed) || amountDec.decimalPlaces() > 2) {
    throw new ApiError(400, 'Amount must have at most 2 decimal places (minimum 0.01).');
  }
  const quantized = new Decimal(amountDec.toFixed(2));
  if (quantized.lte(0)) {
    throw new ApiError(400, 'Amount must be at least 0.01.');
  }
  return quantized;
}

function parseValidTransactionDate(rawDate: string): string {
  if (typeof rawDate !== 'string' || !rawDate.trim()) {
    throw new ApiError(400, 'Transaction date must be a valid date.');
  }
  const trimmed = rawDate.trim();
  const dateOnlyMatch = trimmed.match(DATE_ONLY_REGEX);
  if (dateOnlyMatch) {
    const year = parseInt(dateOnlyMatch[1], 10);
    const month = parseInt(dateOnlyMatch[2], 10);
    const day = parseInt(dateOnlyMatch[3], 10);
    assertValidCalendarDateParts(year, month, day, 'transactionDate', trimmed);
    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0)).toISOString();
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    throw new ApiError(400, 'Transaction date must be a valid date.');
  }
  return trimmed;
}

interface LockedAccountRow {
  id: string;
  is_active: boolean;
  current_balance: string;
}

/**
 * Locks all referenced user accounts in deterministic ascending UUID order (`ORDER BY id ASC FOR UPDATE`)
 * to prevent lock-order deadlocks across concurrent multi-account operations (such as transfers and account reassignments).
 */
async function lockUserAccountsInOrder(
  client: any,
  userId: string,
  accountIds: Array<string | null | undefined>
): Promise<Map<string, LockedAccountRow>> {
  const uniqueSortedIds = Array.from(
    new Set(accountIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
  ).sort();

  const locked = new Map<string, LockedAccountRow>();
  if (uniqueSortedIds.length === 0) {
    return locked;
  }

  const res = await client.query(
    `SELECT id, is_active, current_balance::text as current_balance
     FROM accounts
     WHERE user_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [userId, uniqueSortedIds]
  );

  for (const row of res.rows) {
    locked.set(row.id, row);
  }
  return locked;
}

export class TransactionsService {
  static async getTransactions(
    userId: string,
    filters?: {
      type?: string;
      accountId?: string;
      categoryId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      sortBy?: 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
      limit?: number;
      offset?: number;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = [`t.user_id = $1`];
    const values: any[] = [userId];
    let idx = 2;

    if (filters?.type && filters.type !== 'ALL') {
      conditions.push(`t.type = $${idx++}`);
      values.push(filters.type);
    }
    if (filters?.accountId && filters.accountId !== 'ALL') {
      conditions.push(`(t.account_id = $${idx} OR t.destination_account_id = $${idx})`);
      values.push(filters.accountId);
      idx++;
    }
    if (filters?.categoryId && filters.categoryId !== 'ALL') {
      conditions.push(`t.category_id = $${idx++}`);
      values.push(filters.categoryId);
    }

    const parsedStart =
      filters?.startDate !== undefined && filters.startDate !== ''
        ? parseTransactionDateFilter(filters.startDate, 'startDate')
        : null;
    const parsedEnd =
      filters?.endDate !== undefined && filters.endDate !== ''
        ? parseTransactionDateFilter(filters.endDate, 'endDate')
        : null;

    if (parsedStart && parsedEnd) {
      if (parsedStart.startMs > parsedEnd.inclusiveEndMs) {
        throw new ApiError(400, 'startDate cannot be later than endDate.');
      }
    }

    if (parsedStart) {
      conditions.push(`t.transaction_date >= $${idx++}::timestamptz`);
      values.push(parsedStart.sqlParam);
    }
    if (parsedEnd) {
      conditions.push(`t.transaction_date ${parsedEnd.endOperator} $${idx++}::timestamptz`);
      values.push(parsedEnd.sqlParam);
    }

    if (filters?.search && filters.search.trim()) {
      conditions.push(
        `(t.description ILIKE $${idx} OR COALESCE(t.notes, '') ILIKE $${idx} OR COALESCE(a.name, '') ILIKE $${idx} OR COALESCE(c.name, '') ILIKE $${idx})`
      );
      values.push(`%${filters.search.trim()}%`);
      idx++;
    }

    let orderClause = 'ORDER BY t.transaction_date DESC, t.created_at DESC';
    if (filters?.sortBy === 'date_asc') {
      orderClause = 'ORDER BY t.transaction_date ASC, t.created_at ASC';
    } else if (filters?.sortBy === 'amount_desc') {
      orderClause = 'ORDER BY t.amount DESC, t.transaction_date DESC';
    } else if (filters?.sortBy === 'amount_asc') {
      orderClause = 'ORDER BY t.amount ASC, t.transaction_date DESC';
    }

    const rawLimit = typeof filters?.limit === 'number' && Number.isFinite(filters.limit) ? Math.floor(filters.limit) : 50;
    const rawOffset = typeof filters?.offset === 'number' && Number.isFinite(filters.offset) ? Math.floor(filters.offset) : 0;
    const limitVal = Math.max(1, Math.min(rawLimit, 200));
    const offsetVal = Math.max(0, rawOffset);

    const countSql = `
      SELECT COUNT(t.id)::int as total
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE ${conditions.join(' AND ')}
    `;

    const countResult = await client.query(countSql, values);
    const total = countResult.rows[0]?.total || 0;

    const queryValues = [...values, limitVal, offsetVal];
    const limitParam = idx++;
    const offsetParam = idx++;

    const sql = `
      SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
             t.destination_account_id as "destinationAccountId",
             t.category_id as "categoryId",
             t.investment_transaction_id as "investmentTransactionId",
             t.type,
             t.amount::text as "amount",
             t.transaction_date as "transactionDate",
             t.description, t.notes,
             t.created_at as "createdAt", t.updated_at as "updatedAt",
             a.name as "accountName", a.type as "accountType",
             da.name as "destinationAccountName",
             c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE ${conditions.join(' AND ')}
      ${orderClause}
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `;

    const result = await client.query(sql, queryValues);
    return {
      items: result.rows,
      total,
      limit: limitVal,
      offset: offsetVal,
    };
  }

  static async getTransactionById(userId: string, transactionId: string) {
    const client = await getRawPgClient();
    const sql = `
      SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
             t.destination_account_id as "destinationAccountId",
             t.category_id as "categoryId",
             t.investment_transaction_id as "investmentTransactionId",
             t.type,
             t.amount::text as "amount",
             t.transaction_date as "transactionDate",
             t.description, t.notes,
             t.created_at as "createdAt", t.updated_at as "updatedAt",
             a.name as "accountName", a.type as "accountType",
             da.name as "destinationAccountName",
             c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.id = $1 AND t.user_id = $2
    `;
    const result = await client.query(sql, [transactionId, userId]);
    if (result.rows.length === 0) {
      throw new Error('Transaction not found or access denied.');
    }
    return result.rows[0];
  }

  static async createTransaction(
    userId: string,
    data: {
      accountId: string;
      destinationAccountId?: string | null;
      categoryId?: string | null;
      type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
      amount: string;
      transactionDate: string;
      description: string;
      notes?: string | null;
      externalId?: string | null;
    },
    existingClient?: any
  ) {
    const amountDec = parsePositiveAmount(data.amount);
    const normalizedAmount = amountDec.toFixed(2);
    const normalizedDate = parseValidTransactionDate(data.transactionDate);
    const normalizedDescription = typeof data.description === 'string' ? data.description.trim() : '';
    if (!normalizedDescription) {
      throw new ApiError(400, 'Description is required.');
    }

    if (data.type === 'TRANSFER') {
      if (!data.destinationAccountId) {
        throw new ApiError(400, 'Destination account is required for transfers.');
      }
      if (data.destinationAccountId === data.accountId) {
        throw new ApiError(400, 'Source and destination accounts must be different.');
      }
      if (data.categoryId) {
        throw new ApiError(400, 'Transfer transactions cannot be assigned a category.');
      }
    }

    const executeLogic = async (client: any) => {
      // Lock all affected accounts in deterministic UUID order (ASC)
      const accountsToLock =
        data.type === 'TRANSFER' ? [data.accountId, data.destinationAccountId] : [data.accountId];
      const lockedAccounts = await lockUserAccountsInOrder(client, userId, accountsToLock);

      const sourceAcc = lockedAccounts.get(data.accountId);
      if (!sourceAcc) {
        throw new ApiError(400, 'Selected account not found or access denied.');
      }
      if (!sourceAcc.is_active) {
        throw new ApiError(400, 'Selected account is archived/inactive and cannot be used for new transactions.');
      }

      if (data.type === 'TRANSFER') {
        const destAcc = lockedAccounts.get(data.destinationAccountId!);
        if (!destAcc) {
          throw new ApiError(400, 'Selected destination account not found or access denied.');
        }
        if (!destAcc.is_active) {
          throw new ApiError(400, 'Selected destination account is archived/inactive and cannot be used for new transactions.');
        }
      }

      if (data.categoryId) {
        const catCheck = await client.query(
          `SELECT id, type, is_active FROM categories WHERE id = $1 AND (user_id = $2 OR is_system = TRUE)`,
          [data.categoryId, userId]
        );
        if (catCheck.rows.length === 0) {
          throw new ApiError(400, 'Selected category not found or access denied.');
        }
        const cat = catCheck.rows[0];
        if (!cat.is_active) {
          throw new ApiError(400, 'Selected category is archived/inactive and cannot be used for new transactions.');
        }
        if (cat.type !== data.type) {
          throw new ApiError(
            400,
            `Selected category type (${cat.type}) does not match transaction type (${data.type}).`
          );
        }
      }

      // Insert transaction
      const insertRes = await client.query(
        `INSERT INTO transactions (id, user_id, account_id, destination_account_id, category_id, type, amount, transaction_date, description, notes, external_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          userId,
          data.accountId,
          data.type === 'TRANSFER' ? data.destinationAccountId || null : null,
          data.type === 'TRANSFER' ? null : data.categoryId || null,
          data.type,
          normalizedAmount,
          normalizedDate,
          normalizedDescription,
          data.notes ? data.notes.trim() : null,
          data.externalId ? data.externalId.trim() : null,
        ]
      );
      const txId = insertRes.rows[0].id;

      // Adjust balances atomically on locked account rows
      if (data.type === 'INCOME') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [normalizedAmount, data.accountId, userId]
        );
      } else if (data.type === 'EXPENSE') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [normalizedAmount, data.accountId, userId]
        );
      } else if (data.type === 'TRANSFER') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [normalizedAmount, data.accountId, userId]
        );
        await client.query(
          `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [normalizedAmount, data.destinationAccountId!, userId]
        );
      }

      const fetchRes = await client.query(
        `SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
                t.destination_account_id as "destinationAccountId",
                t.category_id as "categoryId",
                t.investment_transaction_id as "investmentTransactionId",
                t.type,
                t.amount::text as "amount",
                t.transaction_date as "transactionDate",
                t.description, t.notes,
                t.created_at as "createdAt", t.updated_at as "updatedAt",
                a.name as "accountName", a.type as "accountType",
                da.name as "destinationAccountName",
                c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
         FROM transactions t
         LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN accounts da ON da.id = t.destination_account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = $1 AND t.user_id = $2`,
        [txId, userId]
      );
      return fetchRes.rows[0];
    };

    if (existingClient) {
      return await executeLogic(existingClient);
    }
    return await executeTransaction(executeLogic);
  }

  static async updateTransaction(
    userId: string,
    transactionId: string,
    data: {
      accountId?: string;
      destinationAccountId?: string | null;
      categoryId?: string | null;
      type?: 'INCOME' | 'EXPENSE' | 'TRANSFER';
      amount?: string;
      transactionDate?: string;
      description?: string;
      notes?: string | null;
    }
  ) {
    return await executeTransaction(async (client) => {
      // Lock the target transaction row first (consistent lock order: transactions -> accounts ASC)
      const existingRes = await client.query(
        `SELECT id, user_id, account_id, destination_account_id, category_id, investment_transaction_id,
                type, amount::text, transaction_date, description, notes
         FROM transactions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [transactionId, userId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error('Transaction not found or access denied.');
      }
      const existing = existingRes.rows[0];

      // Block direct mutations on legacy investment-linked transaction rows
      if (existing.investment_transaction_id !== null && existing.investment_transaction_id !== undefined) {
        throw new ApiError(
          409,
          'Investment-linked transactions cannot be modified directly. Manage them from the Investments module.'
        );
      }

      // Resolve and validate new field values before mutating any account balances
      const newAccountId = data.accountId !== undefined ? data.accountId : existing.account_id;
      const newType = data.type !== undefined ? data.type : existing.type;
      const newAmountDec =
        data.amount !== undefined ? parsePositiveAmount(data.amount) : parsePositiveAmount(existing.amount);
      const newAmount = newAmountDec.toFixed(2);
      const newDate =
        data.transactionDate !== undefined ? parseValidTransactionDate(data.transactionDate) : existing.transaction_date;
      const newDesc =
        data.description !== undefined ? data.description.trim() : existing.description;
      if (!newDesc) {
        throw new ApiError(400, 'Description is required.');
      }
      const newNotes =
        data.notes !== undefined ? (data.notes === null ? null : data.notes.trim()) : existing.notes;

      const newDestinationAccountId =
        newType === 'TRANSFER'
          ? data.destinationAccountId !== undefined
            ? data.destinationAccountId
            : existing.destination_account_id
          : null;

      let newCategoryId: string | null;
      if (newType === 'TRANSFER') {
        if (data.categoryId) {
          throw new ApiError(400, 'Transfer transactions cannot be assigned a category.');
        }
        newCategoryId = null;
      } else {
        newCategoryId = data.categoryId !== undefined ? data.categoryId : existing.category_id;
      }

      if (newType === 'TRANSFER') {
        if (!newDestinationAccountId) {
          throw new ApiError(400, 'Destination account is required for transfers.');
        }
        if (newDestinationAccountId === newAccountId) {
          throw new ApiError(400, 'Source and destination accounts must be different.');
        }
      }

      // Lock all involved accounts (previous + target) in deterministic ascending UUID order
      const lockedAccounts = await lockUserAccountsInOrder(client, userId, [
        existing.account_id,
        existing.destination_account_id,
        newAccountId,
        newDestinationAccountId,
      ]);

      // Validate target source account (allow unchanged archived account for historical edits)
      const targetSourceAcc = lockedAccounts.get(newAccountId);
      if (!targetSourceAcc) {
        throw new ApiError(400, 'Selected account not found or access denied.');
      }
      if (newAccountId !== existing.account_id && !targetSourceAcc.is_active) {
        throw new ApiError(400, 'Selected account is archived/inactive and cannot be assigned.');
      }

      // Validate target destination account for transfers (allow unchanged archived destination for historical edits)
      if (newType === 'TRANSFER') {
        const targetDestAcc = lockedAccounts.get(newDestinationAccountId!);
        if (!targetDestAcc) {
          throw new ApiError(400, 'Selected destination account not found or access denied.');
        }
        const isUnchangedDest =
          existing.type === 'TRANSFER' && newDestinationAccountId === existing.destination_account_id;
        if (!isUnchangedDest && !targetDestAcc.is_active) {
          throw new ApiError(400, 'Selected destination account is archived/inactive and cannot be assigned.');
        }
      }

      // Validate category ownership, active status (preserving unchanged archived category), and type match
      if (newCategoryId) {
        const catCheck = await client.query(
          `SELECT id, type, is_active FROM categories WHERE id = $1 AND (user_id = $2 OR is_system = TRUE)`,
          [newCategoryId, userId]
        );
        if (catCheck.rows.length === 0) {
          throw new ApiError(400, 'Selected category not found or access denied.');
        }
        const cat = catCheck.rows[0];
        if (newCategoryId !== existing.category_id && !cat.is_active) {
          throw new ApiError(400, 'Selected category is archived/inactive and cannot be assigned.');
        }
        if (cat.type !== newType) {
          throw new ApiError(
            400,
            `Selected category type (${cat.type}) does not match transaction type (${newType}).`
          );
        }
      }

      // Compute net balance deltas per account using Decimal.js so each locked account is updated cleanly once
      const deltas = new Map<string, Decimal>();
      const addDelta = (accId: string | null | undefined, delta: Decimal) => {
        if (!accId) return;
        const current = deltas.get(accId) || new Decimal(0);
        deltas.set(accId, current.plus(delta));
      };

      const existingAmountDec = new Decimal(new Decimal(existing.amount).toFixed(2));
      const persistedNewAmountDec = new Decimal(newAmount);

      // 1. Revert previous balance impact
      if (existing.type === 'INCOME') {
        addDelta(existing.account_id, existingAmountDec.negated());
      } else if (existing.type === 'EXPENSE') {
        addDelta(existing.account_id, existingAmountDec);
      } else if (existing.type === 'TRANSFER') {
        addDelta(existing.account_id, existingAmountDec);
        addDelta(existing.destination_account_id, existingAmountDec.negated());
      }

      // 2. Apply new balance impact using the exact quantized 2-decimal amount persisted in transactions
      if (newType === 'INCOME') {
        addDelta(newAccountId, persistedNewAmountDec);
      } else if (newType === 'EXPENSE') {
        addDelta(newAccountId, persistedNewAmountDec.negated());
      } else if (newType === 'TRANSFER') {
        addDelta(newAccountId, persistedNewAmountDec.negated());
        addDelta(newDestinationAccountId, persistedNewAmountDec);
      }

      // Update transaction record
      const updateRes = await client.query(
        `UPDATE transactions
         SET account_id = $1, destination_account_id = $2, category_id = $3,
             type = $4, amount = $5, transaction_date = $6, description = $7,
             notes = $8, updated_at = NOW()
         WHERE id = $9 AND user_id = $10
         RETURNING id`,
        [
          newAccountId,
          newDestinationAccountId || null,
          newCategoryId || null,
          newType,
          newAmount,
          newDate,
          newDesc,
          newNotes,
          transactionId,
          userId,
        ]
      );
      if (updateRes.rows.length !== 1) {
        throw new Error('Transaction not found or access denied.');
      }

      // Apply account balance deltas in deterministic UUID order
      const sortedDeltaAccountIds = Array.from(deltas.keys()).sort();
      for (const accId of sortedDeltaAccountIds) {
        const delta = deltas.get(accId)!;
        if (!delta.isZero()) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [delta.toFixed(2), accId, userId]
          );
        }
      }

      const fetchRes = await client.query(
        `SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
                t.destination_account_id as "destinationAccountId",
                t.category_id as "categoryId",
                t.investment_transaction_id as "investmentTransactionId",
                t.type,
                t.amount::text as "amount",
                t.transaction_date as "transactionDate",
                t.description, t.notes,
                t.created_at as "createdAt", t.updated_at as "updatedAt",
                a.name as "accountName", a.type as "accountType",
                da.name as "destinationAccountName",
                c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
         FROM transactions t
         LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN accounts da ON da.id = t.destination_account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = $1 AND t.user_id = $2`,
        [transactionId, userId]
      );
      return fetchRes.rows[0];
    });
  }

  static async deleteTransaction(userId: string, transactionId: string) {
    return await executeTransaction(async (client) => {
      // Lock transaction row first (consistent lock order: transactions -> accounts ASC)
      const existingRes = await client.query(
        `SELECT id, user_id, account_id, destination_account_id, investment_transaction_id, type, amount::text
         FROM transactions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [transactionId, userId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error('Transaction not found or access denied.');
      }
      const existing = existingRes.rows[0];

      // Block direct deletion of legacy investment-linked transaction rows
      if (existing.investment_transaction_id !== null && existing.investment_transaction_id !== undefined) {
        throw new ApiError(
          409,
          'Investment-linked transactions cannot be deleted directly. Reverse them from the Investments module.'
        );
      }

      // Lock affected accounts in deterministic ascending UUID order
      await lockUserAccountsInOrder(client, userId, [
        existing.account_id,
        existing.destination_account_id,
      ]);

      // Delete with RETURNING id guard before reverting balances so double-reversal is impossible
      const deleteRes = await client.query(
        `DELETE FROM transactions WHERE id = $1 AND user_id = $2 RETURNING id`,
        [transactionId, userId]
      );
      if (deleteRes.rows.length !== 1) {
        throw new Error('Transaction not found or access denied.');
      }

      // Revert balance impact in deterministic UUID order
      const deltas = new Map<string, Decimal>();
      const addDelta = (accId: string | null | undefined, delta: Decimal) => {
        if (!accId) return;
        const current = deltas.get(accId) || new Decimal(0);
        deltas.set(accId, current.plus(delta));
      };

      const existingAmountDec = new Decimal(existing.amount);
      if (existing.type === 'INCOME') {
        addDelta(existing.account_id, existingAmountDec.negated());
      } else if (existing.type === 'EXPENSE') {
        addDelta(existing.account_id, existingAmountDec);
      } else if (existing.type === 'TRANSFER') {
        addDelta(existing.account_id, existingAmountDec);
        addDelta(existing.destination_account_id, existingAmountDec.negated());
      }

      const sortedDeltaAccountIds = Array.from(deltas.keys()).sort();
      for (const accId of sortedDeltaAccountIds) {
        const delta = deltas.get(accId)!;
        if (!delta.isZero()) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [delta.toFixed(2), accId, userId]
          );
        }
      }

      return { success: true, message: 'Transaction deleted successfully' };
    });
  }
}

