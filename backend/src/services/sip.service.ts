import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { calculateNextDueDate } from '../utils/sip-utils.ts';
import { InvestmentTransactionsService } from './investment-transactions.service.ts';
import { NotificationService } from './notification.service.ts';
import { ApiError } from '../middleware/error.middleware.ts';

export interface SIPExecutionResult {
  success: boolean;
  status:
    | 'EXECUTED'
    | 'PRICE_UNAVAILABLE'
    | 'INSUFFICIENT_FUNDS'
    | 'ALREADY_EXECUTED'
    | 'INVALID_SIP'
    | 'ACCOUNT_UNAVAILABLE'
    | 'NOT_DUE'
    | 'FAILED';
  message: string;
  execution?: any;
  transaction?: any;
  nextDueDate?: string;
  planStatus?: string;
}

export class SIPService {
  /**
   * List all SIP plans for a user
   */
  static async listSIPPlans(
    userId: string,
    filters?: {
      investmentAccountId?: string;
      status?: string;
      includeInactive?: boolean;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['s.user_id = $1'];
    const params: any[] = [userId];

    if (!filters?.includeInactive) {
      conditions.push(`s.status = 'ACTIVE'`);
    }

    if (filters?.investmentAccountId) {
      params.push(filters.investmentAccountId);
      conditions.push(`s.investment_account_id = $${params.length}`);
    }

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`s.status = $${params.length}`);
    }

    const query = `
      SELECT 
        s.id,
        s.user_id as "userId",
        s.investment_account_id as "investmentAccountId",
        s.instrument_id as "instrumentId",
        s.source_account_id as "sourceAccountId",
        s.amount::text as "amount",
        s.frequency,
        s.start_date as "startDate",
        s.next_due_date as "nextDueDate",
        s.end_date as "endDate",
        s.status,
        s.day_of_month as "dayOfMonth",
        s.notes,
        s.created_at as "createdAt",
        s.updated_at as "updatedAt",
        a.name as "accountName",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        src.name as "sourceAccountName"
      FROM sip_plans s
      JOIN investment_accounts a ON a.id = s.investment_account_id
      JOIN investment_instruments i ON i.id = s.instrument_id
      LEFT JOIN accounts src ON src.id = s.source_account_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY s.created_at DESC
    `;

    const res = await client.query(query, params);
    return res.rows;
  }

  /**
   * Get single SIP plan by ID
   */
  static async getSIPPlanById(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT 
        s.id,
        s.user_id as "userId",
        s.investment_account_id as "investmentAccountId",
        s.instrument_id as "instrumentId",
        s.source_account_id as "sourceAccountId",
        s.amount::text as "amount",
        s.frequency,
        s.start_date as "startDate",
        s.next_due_date as "nextDueDate",
        s.end_date as "endDate",
        s.status,
        s.day_of_month as "dayOfMonth",
        s.notes,
        s.created_at as "createdAt",
        s.updated_at as "updatedAt",
        a.name as "accountName",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        src.name as "sourceAccountName"
      FROM sip_plans s
      JOIN investment_accounts a ON a.id = s.investment_account_id
      JOIN investment_instruments i ON i.id = s.instrument_id
      LEFT JOIN accounts src ON src.id = s.source_account_id
      WHERE s.id = $1 AND s.user_id = $2`,
      [id, userId]
    );

    return res.rows[0] || null;
  }

  private static readonly VALID_SIP_STATUSES = ['ACTIVE', 'PAUSED', 'CANCELLED', 'COMPLETED'] as const;

  private static assertValidSIPStatusTransition(currentStatus: string, nextStatus: string) {
    const curr = (currentStatus || '').trim().toUpperCase();
    const next = (nextStatus || '').trim().toUpperCase();
    if (!SIPService.VALID_SIP_STATUSES.includes(next as any)) {
      throw new Error(`Invalid SIP status '${nextStatus}'. Must be one of: ${SIPService.VALID_SIP_STATUSES.join(', ')}`);
    }
    if (curr === next) {
      return;
    }
    if (curr === 'CANCELLED') {
      throw new Error(`Cannot transition SIP plan from CANCELLED to ${next}. Cancelled SIP plans cannot be reactivated.`);
    }
    if (curr === 'COMPLETED') {
      throw new Error(`Cannot transition SIP plan from COMPLETED to ${next}. Completed SIP plans cannot be reactivated.`);
    }
  }

  /**
   * Create a new SIP plan (recurring instruction only - does NOT affect ledger or net worth)
   * Canonical lock order: (1) investment_accounts -> (2) investment_instruments -> (3) accounts
   */
  static async createSIPPlan(
    userId: string,
    data: {
      investmentAccountId: string;
      instrumentId: string;
      sourceAccountId: string;
      amount: string;
      frequency: string;
      startDate: string;
      nextDueDate?: string | null;
      endDate?: string | null;
      status?: string;
      dayOfMonth?: number | null;
      notes?: string | null;
    }
  ) {
    // 1. Mandatory source bank account
    if (!data.sourceAccountId) {
      throw new Error('Source bank account is required for SIP plan');
    }

    // 2. Frequency restriction (only MONTHLY and QUARTERLY supported)
    const freq = (data.frequency || '').trim().toUpperCase();
    if (freq !== 'MONTHLY' && freq !== 'QUARTERLY') {
      throw new Error('Unsupported SIP frequency. Only MONTHLY and QUARTERLY are supported.');
    }

    // 3. Amount validation with Decimal.js
    const amt = new Decimal(data.amount || '0');
    if (!amt.isFinite() || amt.lte(0)) {
      throw new Error('SIP amount must be greater than zero');
    }

    // 4. Initial status validation
    const initialStatus = (data.status || 'ACTIVE').trim().toUpperCase();
    if (initialStatus !== 'ACTIVE' && initialStatus !== 'PAUSED') {
      throw new Error('Invalid initial SIP status. New SIP plans must start as ACTIVE or PAUSED.');
    }

    // 5. Validate day_of_month if provided: must be an integer between 1 and 31
    let dayOfMonth = data.dayOfMonth ?? null;
    if (dayOfMonth !== undefined && dayOfMonth !== null) {
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
        throw new Error('day_of_month must be an integer between 1 and 31');
      }
    } else {
      // Default dayOfMonth from startDate
      const parsedStart = new Date(data.startDate);
      if (!isNaN(parsedStart.getTime())) {
        dayOfMonth = parsedStart.getUTCDate();
      }
    }

    const startDateIso = new Date(data.startDate).toISOString();
    const nextDue = data.nextDueDate ? new Date(data.nextDueDate).toISOString() : startDateIso;
    const endDate = data.endDate ? new Date(data.endDate).toISOString() : null;
    if (endDate && new Date(endDate) < new Date(startDateIso)) {
      throw new Error('SIP End date must not be before start date');
    }

    // Execute inside transaction locking linked entities in canonical order so concurrent
    // archive/deactivation (Option A) and SIP creation serialize safely without race bypass.
    return await executeTransaction(async (txClient) => {
      // Lock (1): Investment Account
      const accCheck = await txClient.query(
        `SELECT id, is_active as "isActive"
         FROM investment_accounts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [data.investmentAccountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }
      if (!accCheck.rows[0].isActive) {
        throw new Error('Cannot create SIP plan for an inactive or archived investment account');
      }

      // Lock (2): Investment Instrument
      const instCheck = await txClient.query(
        `SELECT id, is_active as "isActive"
         FROM investment_instruments
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [data.instrumentId, userId]
      );
      if (instCheck.rows.length === 0) {
        throw new Error('Investment instrument not found or access denied');
      }
      if (!instCheck.rows[0].isActive) {
        throw new Error('Cannot create SIP plan for an inactive or archived instrument');
      }

      // Lock (3): Source Bank Account
      const srcCheck = await txClient.query(
        `SELECT id, is_active as "isActive"
         FROM accounts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [data.sourceAccountId, userId]
      );
      if (srcCheck.rows.length === 0) {
        throw new Error('Source bank account not found or access denied');
      }
      if (!srcCheck.rows[0].isActive) {
        throw new Error('Cannot create SIP plan with an inactive or archived source bank account');
      }

      const res = await txClient.query(
        `INSERT INTO sip_plans (
           user_id, investment_account_id, instrument_id, source_account_id, amount, frequency,
           start_date, next_due_date, end_date, status, day_of_month, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                   instrument_id as "instrumentId", source_account_id as "sourceAccountId",
                   amount::text as "amount", frequency,
                   start_date as "startDate", next_due_date as "nextDueDate", end_date as "endDate",
                   status, day_of_month as "dayOfMonth", notes, created_at as "createdAt", updated_at as "updatedAt"`,
        [
          userId,
          data.investmentAccountId,
          data.instrumentId,
          data.sourceAccountId,
          amt.toFixed(2),
          freq,
          startDateIso,
          nextDue,
          endDate,
          initialStatus,
          dayOfMonth,
          data.notes?.trim() || null,
        ]
      );

      return res.rows[0];
    });
  }

  /**
   * Update SIP plan
   * - Validates newly assigned entity references against active state.
   * - Preserves unchanged historical references when not activating.
   * - Enforces lifecycle transitions and prevents silent reactivation on unrelated updates.
   * - Uses canonical lock order: (1) investment_accounts -> (2) investment_instruments -> (3) accounts -> (4) sip_plans
   */
  static async updateSIPPlan(
    userId: string,
    id: string,
    data: {
      investmentAccountId?: string;
      instrumentId?: string;
      sourceAccountId?: string | null;
      amount?: string;
      frequency?: string;
      startDate?: string;
      nextDueDate?: string | null;
      endDate?: string | null;
      status?: string;
      dayOfMonth?: number | null;
      notes?: string | null;
    }
  ) {
    // Validate frequency if provided
    let freq = data.frequency;
    if (freq !== undefined) {
      freq = freq.trim().toUpperCase();
      if (freq !== 'MONTHLY' && freq !== 'QUARTERLY') {
        throw new Error('Unsupported SIP frequency. Only MONTHLY and QUARTERLY are supported.');
      }
    }

    // Validate amount if provided
    let amtStr: string | null = null;
    if (data.amount !== undefined) {
      const amt = new Decimal(data.amount);
      if (!amt.isFinite() || amt.lte(0)) {
        throw new Error('SIP amount must be greater than zero');
      }
      amtStr = amt.toFixed(2);
    }

    // Validate day_of_month if provided: must be an integer between 1 and 31
    if (data.dayOfMonth !== undefined && data.dayOfMonth !== null) {
      if (!Number.isInteger(data.dayOfMonth) || data.dayOfMonth < 1 || data.dayOfMonth > 31) {
        throw new Error('day_of_month must be an integer between 1 and 31');
      }
    }

    if (data.sourceAccountId !== undefined && !data.sourceAccountId) {
      throw new Error('Source bank account is required for SIP plan');
    }

    const normalizedNextStatus = data.status !== undefined ? data.status.trim().toUpperCase() : undefined;
    if (
      normalizedNextStatus !== undefined &&
      !SIPService.VALID_SIP_STATUSES.includes(normalizedNextStatus as any)
    ) {
      throw new Error(`Invalid SIP status '${data.status}'`);
    }

    // Quick pre-read for canonical lock targets
    const preRead = await this.getSIPPlanById(userId, id);
    if (!preRead) {
      throw new Error('SIP plan not found or access denied');
    }

    return await executeTransaction(async (txClient) => {
      const targetInvAccountId = data.investmentAccountId ?? preRead.investmentAccountId;
      const targetInstrumentId = data.instrumentId ?? preRead.instrumentId;
      const targetSourceAccountId = data.sourceAccountId ?? preRead.sourceAccountId;

      const isChangingInvAccount =
        data.investmentAccountId !== undefined && data.investmentAccountId !== preRead.investmentAccountId;
      const isChangingInstrument =
        data.instrumentId !== undefined && data.instrumentId !== preRead.instrumentId;
      const isChangingSourceAccount =
        data.sourceAccountId !== undefined && data.sourceAccountId !== preRead.sourceAccountId;
      const isActivating = normalizedNextStatus === 'ACTIVE' && preRead.status !== 'ACTIVE';

      // Lock (1): Investment Account (if newly assigned or reactivating to ACTIVE)
      if ((isChangingInvAccount || isActivating) && targetInvAccountId) {
        const accCheck = await txClient.query(
          `SELECT id, is_active as "isActive"
           FROM investment_accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [targetInvAccountId, userId]
        );
        if (accCheck.rows.length === 0) {
          throw new Error('Investment account not found or access denied');
        }
        if (!accCheck.rows[0].isActive) {
          throw new Error('Cannot update SIP plan to an inactive or archived investment account');
        }
      }

      // Lock (2): Investment Instrument (if newly assigned or reactivating to ACTIVE)
      if ((isChangingInstrument || isActivating) && targetInstrumentId) {
        const instCheck = await txClient.query(
          `SELECT id, is_active as "isActive"
           FROM investment_instruments
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [targetInstrumentId, userId]
        );
        if (instCheck.rows.length === 0) {
          throw new Error('Investment instrument not found or access denied');
        }
        if (!instCheck.rows[0].isActive) {
          throw new Error('Cannot update SIP plan to an inactive or archived instrument');
        }
      }

      // Lock (3): Source Bank Account (if newly assigned or reactivating to ACTIVE)
      if ((isChangingSourceAccount || isActivating) && targetSourceAccountId) {
        const srcCheck = await txClient.query(
          `SELECT id, is_active as "isActive"
           FROM accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [targetSourceAccountId, userId]
        );
        if (srcCheck.rows.length === 0) {
          throw new Error('Source bank account not found or access denied');
        }
        if (!srcCheck.rows[0].isActive) {
          throw new Error('Cannot update SIP plan to an inactive or archived source bank account');
        }
      }

      // Lock (4): SIP Plan row
      const lockedRes = await txClient.query(
        `SELECT id, investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                source_account_id as "sourceAccountId", status, start_date as "startDate", end_date as "endDate"
         FROM sip_plans
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [id, userId]
      );
      if (lockedRes.rows.length === 0) {
        throw new Error('SIP plan not found or access denied');
      }
      const lockedSip = lockedRes.rows[0];

      // Enforce valid lifecycle status transition when status is explicitly provided
      if (normalizedNextStatus !== undefined) {
        SIPService.assertValidSIPStatusTransition(lockedSip.status, normalizedNextStatus);
      }

      // Validate effective start/end date order
      const effectiveStart = data.startDate ? new Date(data.startDate) : new Date(lockedSip.startDate);
      const effectiveEnd =
        data.endDate !== undefined
          ? data.endDate
            ? new Date(data.endDate)
            : null
          : lockedSip.endDate
            ? new Date(lockedSip.endDate)
            : null;
      if (effectiveEnd && effectiveEnd < effectiveStart) {
        throw new Error('SIP End date must not be before start date');
      }

      const res = await txClient.query(
        `UPDATE sip_plans
         SET investment_account_id = CASE WHEN $1::uuid IS NOT NULL THEN $1::uuid ELSE investment_account_id END,
             instrument_id = CASE WHEN $2::uuid IS NOT NULL THEN $2::uuid ELSE instrument_id END,
             source_account_id = CASE WHEN $3::uuid IS NOT NULL THEN $3::uuid ELSE source_account_id END,
             amount = COALESCE($4, amount),
             frequency = COALESCE($5, frequency),
             start_date = CASE WHEN $6::timestamptz IS NOT NULL THEN $6::timestamptz ELSE start_date END,
             next_due_date = CASE WHEN $7::timestamptz IS NOT NULL THEN $7::timestamptz ELSE next_due_date END,
             end_date = CASE WHEN $8::boolean THEN $9::timestamptz ELSE end_date END,
             status = COALESCE($10, status),
             day_of_month = CASE WHEN $11::integer IS NOT NULL THEN $11::integer ELSE day_of_month END,
             notes = CASE WHEN $12::boolean THEN $13 ELSE notes END,
             updated_at = NOW()
         WHERE id = $14 AND user_id = $15
         RETURNING id, user_id as "userId", investment_account_id as "investmentAccountId",
                   instrument_id as "instrumentId", source_account_id as "sourceAccountId",
                   amount::text as "amount", frequency,
                   start_date as "startDate", next_due_date as "nextDueDate", end_date as "endDate",
                   status, day_of_month as "dayOfMonth", notes, created_at as "createdAt", updated_at as "updatedAt"`,
        [
          isChangingInvAccount ? data.investmentAccountId : null,
          isChangingInstrument ? data.instrumentId : null,
          isChangingSourceAccount ? data.sourceAccountId : null,
          amtStr,
          freq ?? null,
          data.startDate ? new Date(data.startDate).toISOString() : null,
          data.nextDueDate !== undefined ? (data.nextDueDate ? new Date(data.nextDueDate).toISOString() : null) : null,
          data.endDate !== undefined,
          data.endDate ? new Date(data.endDate).toISOString() : null,
          normalizedNextStatus ?? null,
          data.dayOfMonth ?? null,
          data.notes !== undefined,
          data.notes !== undefined ? (data.notes?.trim() || null) : null,
          id,
          userId,
        ]
      );

      return res.rows[0];
    });
  }

  /**
   * Pause, Resume, Complete, or Cancel a SIP plan with strict lifecycle validation
   * Canonical lock order when reactivating: (1) investment_accounts -> (2) investment_instruments -> (3) accounts -> (4) sip_plans
   */
  static async setStatus(userId: string, id: string, status: 'ACTIVE' | 'PAUSED' | 'CANCELLED' | 'COMPLETED') {
    const normalizedNext = (status || '').trim().toUpperCase() as 'ACTIVE' | 'PAUSED' | 'CANCELLED' | 'COMPLETED';
    if (!SIPService.VALID_SIP_STATUSES.includes(normalizedNext)) {
      throw new Error(`Invalid SIP status '${status}'`);
    }

    const preRead = await this.getSIPPlanById(userId, id);
    if (!preRead) {
      throw new Error('SIP plan not found or access denied');
    }

    return await executeTransaction(async (txClient) => {
      if (normalizedNext === 'ACTIVE' && preRead.status !== 'ACTIVE') {
        // Lock (1): Investment Account
        const accCheck = await txClient.query(
          `SELECT id, is_active as "isActive" FROM investment_accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [preRead.investmentAccountId, userId]
        );
        if (accCheck.rows.length === 0 || !accCheck.rows[0].isActive) {
          throw new Error('Cannot reactivate SIP plan because the linked investment account is inactive or archived');
        }

        // Lock (2): Investment Instrument
        const instCheck = await txClient.query(
          `SELECT id, is_active as "isActive" FROM investment_instruments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [preRead.instrumentId, userId]
        );
        if (instCheck.rows.length === 0 || !instCheck.rows[0].isActive) {
          throw new Error('Cannot reactivate SIP plan because the linked instrument is inactive or archived');
        }

        // Lock (3): Source Bank Account
        if (!preRead.sourceAccountId) {
          throw new Error('Cannot reactivate SIP plan without an active source bank account');
        }
        const srcCheck = await txClient.query(
          `SELECT id, is_active as "isActive" FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [preRead.sourceAccountId, userId]
        );
        if (srcCheck.rows.length === 0 || !srcCheck.rows[0].isActive) {
          throw new Error('Cannot reactivate SIP plan because the linked source bank account is inactive or archived');
        }
      }

      // Lock (4): SIP Plan row
      const lockedRes = await txClient.query(
        `SELECT id, status FROM sip_plans WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [id, userId]
      );
      if (lockedRes.rows.length === 0) {
        throw new Error('SIP plan not found or access denied');
      }

      SIPService.assertValidSIPStatusTransition(lockedRes.rows[0].status, normalizedNext);

      await txClient.query(
        `UPDATE sip_plans
         SET status = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3`,
        [normalizedNext, id, userId]
      );

      return { success: true, id, status: normalizedNext };
    });
  }

  /**
   * List all SIP plans currently due as of a specific date (defaults to now).
   * Enforces exact lifecycle parity with scheduler discovery:
   * - SIP status must be ACTIVE (excludes PAUSED, CANCELLED, COMPLETED)
   * - Linked investment account, instrument, and source bank account must all be active
   * - Excludes SIPs already executed for the current due period
   */
  static async listDueSIPs(userId: string, asOfDate?: string | Date) {
    const client = await getRawPgClient();
    const asOf = asOfDate ? new Date(asOfDate).toISOString() : new Date().toISOString();

    const query = `
      SELECT 
        s.id,
        s.user_id as "userId",
        s.investment_account_id as "investmentAccountId",
        s.instrument_id as "instrumentId",
        s.source_account_id as "sourceAccountId",
        s.amount::text as "amount",
        s.frequency,
        s.start_date as "startDate",
        s.next_due_date as "nextDueDate",
        s.end_date as "endDate",
        s.status,
        s.day_of_month as "dayOfMonth",
        s.notes,
        s.created_at as "createdAt",
        s.updated_at as "updatedAt",
        a.name as "accountName",
        a.platform,
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        src.name as "sourceAccountName",
        mp.price::text as "latestPrice",
        mp.price_timestamp as "priceTimestamp"
      FROM sip_plans s
      JOIN investment_accounts a ON a.id = s.investment_account_id
      JOIN investment_instruments i ON i.id = s.instrument_id
      JOIN accounts src ON src.id = s.source_account_id
      LEFT JOIN LATERAL (
        SELECT price, price_timestamp
        FROM market_prices
        WHERE instrument_id = s.instrument_id
        ORDER BY price_timestamp DESC, created_at DESC, id DESC
        LIMIT 1
      ) mp ON true
      WHERE s.user_id = $1 
        AND s.status = 'ACTIVE'
        AND a.is_active = TRUE
        AND i.is_active = TRUE
        AND src.is_active = TRUE
        AND COALESCE(s.next_due_date, s.start_date) <= $2::timestamptz
        AND (s.end_date IS NULL OR COALESCE(s.next_due_date, s.start_date) <= s.end_date)
        AND NOT EXISTS (
          SELECT 1 FROM sip_executions e
          WHERE e.sip_plan_id = s.id
            AND e.due_date = COALESCE(s.next_due_date, s.start_date)
            AND e.status = 'EXECUTED'
        )
      ORDER BY COALESCE(s.next_due_date, s.start_date) ASC, s.created_at ASC
    `;

    const res = await client.query(query, [userId, asOf]);
    return res.rows;
  }

  /**
   * Find all due active SIP plans across all users for the scheduler.
   * 
   * Criteria for eligibility:
   * 1. Status is ACTIVE
   * 2. Next due date (or start date if next due date is not yet set) is <= asOfDate
   * 3. End date is either NULL or >= the due date
   * 4. User, investment account, instrument, and source bank account are active and exist
   */
  static async findDueSIPsForScheduler(asOfDate?: string | Date) {
    const client = await getRawPgClient();
    const asOf = asOfDate ? new Date(asOfDate).toISOString() : new Date().toISOString();

    const query = `
      SELECT 
        s.id,
        s.user_id as "userId",
        s.investment_account_id as "investmentAccountId",
        s.instrument_id as "instrumentId",
        s.source_account_id as "sourceAccountId",
        s.amount::text as "amount",
        s.frequency,
        s.start_date as "startDate",
        s.next_due_date as "nextDueDate",
        s.end_date as "endDate",
        s.status,
        s.day_of_month as "dayOfMonth",
        s.notes,
        s.created_at as "createdAt",
        s.updated_at as "updatedAt",
        a.name as "accountName",
        i.name as "instrumentName",
        i.symbol,
        src.name as "sourceAccountName"
      FROM sip_plans s
      JOIN users u ON u.id = s.user_id
      JOIN investment_accounts a ON a.id = s.investment_account_id
      JOIN investment_instruments i ON i.id = s.instrument_id
      JOIN accounts src ON src.id = s.source_account_id
      WHERE s.status = 'ACTIVE'
        AND a.is_active = TRUE
        AND i.is_active = TRUE
        AND src.is_active = TRUE
        AND (COALESCE(s.next_due_date, s.start_date) <= $1::timestamptz)
        AND (s.end_date IS NULL OR COALESCE(s.next_due_date, s.start_date) <= s.end_date)
        AND NOT EXISTS (
          SELECT 1 FROM sip_executions e
          WHERE e.sip_plan_id = s.id
            AND e.due_date = COALESCE(s.next_due_date, s.start_date)
        )
      ORDER BY COALESCE(s.next_due_date, s.start_date) ASC, s.created_at ASC
    `;

    const res = await client.query(query, [asOf]);
    return res.rows;
  }

  /**
   * List SIP Executions history for a user / SIP plan
   */
  static async listSIPExecutions(
    userId: string,
    filters?: {
      sipPlanId?: string;
      status?: string;
      limit?: number;
      offset?: number;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = ['e.user_id = $1'];
    const params: any[] = [userId];

    if (filters?.sipPlanId) {
      params.push(filters.sipPlanId);
      conditions.push(`e.sip_plan_id = $${params.length}`);
    }

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`e.status = $${params.length}`);
    }

    const limit = Math.min(filters?.limit || 50, 100);
    const offset = filters?.offset || 0;

    const countQuery = `
      SELECT COUNT(e.id)::int as total
      FROM sip_executions e
      WHERE ${conditions.join(' AND ')}
    `;
    const countRes = await client.query(countQuery, params);
    const total = countRes.rows[0]?.total || 0;

    const queryParams = [...params, limit, offset];
    const dataQuery = `
      SELECT 
        e.id,
        e.sip_plan_id as "sipPlanId",
        e.user_id as "userId",
        e.due_date as "dueDate",
        e.execution_date as "executionDate",
        e.status,
        e.investment_transaction_id as "investmentTransactionId",
        e.amount::text as "amount",
        e.quantity::text as "quantity",
        e.price::text as "price",
        e.failure_reason as "failureReason",
        e.created_at as "createdAt",
        s.frequency,
        s.day_of_month as "dayOfMonth",
        i.name as "instrumentName",
        i.instrument_type as "instrumentType",
        i.symbol,
        a.name as "accountName"
      FROM sip_executions e
      JOIN sip_plans s ON s.id = e.sip_plan_id
      JOIN investment_instruments i ON i.id = s.instrument_id
      JOIN investment_accounts a ON a.id = s.investment_account_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY e.execution_date DESC, e.created_at DESC
      LIMIT $${queryParams.length - 1} OFFSET $${queryParams.length}
    `;

    const dataRes = await client.query(dataQuery, queryParams);

    return {
      items: dataRes.rows,
      total,
      limit,
      offset,
      page: Math.floor(offset / limit) + 1,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Execute an SIP Plan for a due period
   * 
   * CANONICAL ARCHITECTURE:
   * 1. Fully Atomic: Enclosed in a database transaction with table row locks.
   * 2. Idempotent: Protects against double execution for the same due date.
   * 3. Authoritative Decimal.js arithmetic for quantity & amounts.
   * 4. Due Date Security: targetDueDate is determined strictly by the persisted sipPlan.nextDueDate.
   * 5. Funding Source Security: sourceAccountId is determined strictly by persisted sipPlan.sourceAccountId.
   * 6. Delegates investment, holding, and cash accounting exclusively to
   *    InvestmentTransactionsService.recordTransaction().
   * 7. Advances schedule with calendar-month arithmetic preserving dayOfMonth.
   */
  static async executeSIP(
    userId: string,
    sipPlanId: string,
    options?: {
      executionDate?: string;
      _testHookBeforeSipLock?: (txClient: any, attempt: number) => Promise<void>;
      _testHookAfterRecordTransaction?: (txClient: any) => Promise<void>;
    }
  ): Promise<SIPExecutionResult> {
    const MAX_LOCK_ORDER_RETRIES = 3;
    class SIPLockOrderRetryError extends Error {
      constructor() {
        super('SIP linked entities changed before sip_plans lock acquisition');
        this.name = 'SIPLockOrderRetryError';
      }
    }

    for (let attempt = 1; attempt <= MAX_LOCK_ORDER_RETRIES; attempt++) {
      try {
        return await executeTransaction(async (txClient) => {
          // 1. Pre-read SIP entity references for canonical deadlock-free lock ordering:
          //    (1) investment_accounts -> (2) investment_instruments -> (3) accounts -> (4) sip_plans
          const preRes = await txClient.query(
            `SELECT id, investment_account_id as "investmentAccountId",
                    instrument_id as "instrumentId", source_account_id as "sourceAccountId"
             FROM sip_plans
             WHERE id = $1 AND user_id = $2`,
            [sipPlanId, userId]
          );
          if (preRes.rows.length === 0) {
            throw new Error('SIP plan not found or access denied');
          }
          const preSip = preRes.rows[0];

          // Lock (1): Investment Account
          const invAccRes = await txClient.query(
            `SELECT id, currency, is_active as "isActive"
             FROM investment_accounts
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [preSip.investmentAccountId, userId]
          );

          // Lock (2): Investment Instrument
          const instRes = await txClient.query(
            `SELECT id, name, instrument_type as "instrumentType", symbol, is_active as "isActive"
             FROM investment_instruments
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [preSip.instrumentId, userId]
          );

          // Lock (3): Source Bank Account (if linked)
          let lockedSrcAccount: any = null;
          if (preSip.sourceAccountId) {
            const srcPreLock = await txClient.query(
              `SELECT id, name, current_balance::text as "currentBalance", is_active as "isActive"
               FROM accounts
               WHERE id = $1 AND user_id = $2
               FOR UPDATE`,
              [preSip.sourceAccountId, userId]
            );
            lockedSrcAccount = srcPreLock.rows[0] || null;
          }

          if (options?._testHookBeforeSipLock) {
            await options._testHookBeforeSipLock(txClient, attempt);
          }

          // Lock (4): SIP Plan row
          const sipRes = await txClient.query(
            `SELECT 
              s.id,
              s.user_id as "userId",
              s.investment_account_id as "investmentAccountId",
              s.instrument_id as "instrumentId",
              s.source_account_id as "sourceAccountId",
              s.amount::text as "amount",
              s.frequency,
              s.start_date as "startDate",
              s.next_due_date as "nextDueDate",
              s.end_date as "endDate",
              s.status,
              s.day_of_month as "dayOfMonth",
              s.notes
            FROM sip_plans s
            WHERE s.id = $1 AND s.user_id = $2
            FOR UPDATE`,
            [sipPlanId, userId]
          );

          if (sipRes.rows.length === 0) {
            throw new Error('SIP plan not found or access denied');
          }

          const sipRow = sipRes.rows[0];

          // Do not acquire new lower-ranked locks while holding sip_plans (Rank 4).
          // Roll back and restart the transaction to re-acquire fresh locks in canonical order.
          if (
            sipRow.investmentAccountId !== preSip.investmentAccountId ||
            sipRow.instrumentId !== preSip.instrumentId ||
            (sipRow.sourceAccountId || null) !== (preSip.sourceAccountId || null)
          ) {
            throw new SIPLockOrderRetryError();
          }

          const invAccount = invAccRes.rows[0] || null;
          const instrument = instRes.rows[0] || null;

          const sip = {
            ...sipRow,
            accountCurrency: invAccount?.currency || 'INR',
            instrumentName: instrument?.name || 'Instrument',
            instrumentType: instrument?.instrumentType || 'OTHER',
            symbol: instrument?.symbol || null,
          };

      // 2. Validate SIP lifecycle status first (manual & scheduler shared rule)
      if (sip.status !== 'ACTIVE') {
        return {
          success: false,
          status: 'INVALID_SIP',
          message: `Cannot execute SIP plan with status ${sip.status}`,
          planStatus: sip.status,
        };
      }

      // 2b. Validate linked investment account, instrument, and source bank account are active (M6-05)
      if (!invAccount || !invAccount.isActive) {
        return {
          success: false,
          status: 'ACCOUNT_UNAVAILABLE',
          message: 'Cannot execute SIP plan because the linked investment account is inactive or archived.',
          planStatus: sip.status,
        };
      }

      if (!instrument || !instrument.isActive) {
        return {
          success: false,
          status: 'ACCOUNT_UNAVAILABLE',
          message: 'Cannot execute SIP plan because the linked instrument is inactive or archived.',
          planStatus: sip.status,
        };
      }

      if (sip.sourceAccountId && (!lockedSrcAccount || !lockedSrcAccount.isActive)) {
        return {
          success: false,
          status: 'ACCOUNT_UNAVAILABLE',
          message: 'Cannot execute SIP plan because the linked source bank account is inactive or archived.',
          planStatus: sip.status,
        };
      }

      // 3. Determine Due Date & Authoritative Execution Date
      // SECURITY LOCK: targetDueDate is strictly derived from persisted sipPlan.nextDueDate.
      // Callers CANNOT choose or manipulate an arbitrary due date.
      const targetDueDate = sip.nextDueDate ? new Date(sip.nextDueDate) : new Date(sip.startDate);
      if (isNaN(targetDueDate.getTime())) {
        throw new Error('Invalid target due date in SIP plan');
      }

      const serverNow = new Date();
      const serverDateStr = serverNow.toISOString().split('T')[0];
      const targetDueDateStr = targetDueDate.toISOString().split('T')[0];

      // 4. Enforce NOT_DUE validation:
      // A. SERVER-AUTHORITATIVE ELIGIBILITY:
      // In production, execution eligibility is determined strictly by the server's current date.
      // If current server date < nextDueDate, the installment is NOT DUE yet.
      // Callers CANNOT supply a future executionDate to bypass this check.
      if (serverDateStr < targetDueDateStr) {
        return {
          success: false,
          status: 'NOT_DUE',
          message: `SIP installment is not due yet. Next due date is ${targetDueDateStr}.`,
          nextDueDate: sip.nextDueDate,
          planStatus: sip.status,
        };
      }

      // B. RESOLVE EFFECTIVE EXECUTION DATE:
      // In normal production, execution date is authoritatively set to serverNow.
      // If options.executionDate is provided for audit or back-dated test simulation:
      //   - It must not be prior to targetDueDate (cannot execute for past periods without due date arrival).
      //   - It cannot be in the future beyond serverNow (callers cannot record future market transactions).
      let execDate = serverNow;
      if (options?.executionDate) {
        const parsedReqDate = new Date(options.executionDate);
        if (isNaN(parsedReqDate.getTime())) {
          throw new Error('Invalid execution date');
        }
        const reqDateStr = parsedReqDate.toISOString().split('T')[0];

        if (reqDateStr < targetDueDateStr) {
          return {
            success: false,
            status: 'NOT_DUE',
            message: `SIP installment is not due yet. Next due date is ${targetDueDateStr}.`,
            nextDueDate: sip.nextDueDate,
            planStatus: sip.status,
          };
        }

        if (reqDateStr > serverDateStr) {
          return {
            success: false,
            status: 'NOT_DUE',
            message: `Execution date cannot be in the future. Current server date is ${serverDateStr}.`,
            nextDueDate: sip.nextDueDate,
            planStatus: sip.status,
          };
        }

        execDate = parsedReqDate;
      }

      // 5. Duplicate Execution Protection (Idempotency)
      const dupCheck = await txClient.query(
        `SELECT id, status, investment_transaction_id as "investmentTransactionId", execution_date as "executionDate"
         FROM sip_executions
         WHERE sip_plan_id = $1 AND due_date = $2 AND status = 'EXECUTED'`,
        [sip.id, targetDueDate.toISOString()]
      );

      if (dupCheck.rows.length > 0) {
        const existingExec = dupCheck.rows[0];
        return {
          success: false,
          status: 'ALREADY_EXECUTED',
          message: `SIP plan has already been executed for due date ${targetDueDateStr}`,
          execution: existingExec,
          transaction: { id: existingExec.investmentTransactionId },
          nextDueDate: sip.nextDueDate,
          planStatus: sip.status,
        };
      }

      // 6. Mandatory Source Bank Account Resolution & Ownership
      // SECURITY LOCK: sourceAccountId is strictly derived from persisted sipPlan.sourceAccountId.
      // Callers CANNOT override or swap the funding bank account during execution.
      const sourceAccId = sip.sourceAccountId;

      // Advance SIP schedule monotonically (Calendar-Month Arithmetic)
      // Executed for both successful executions and failed installment attempts,
      // ensuring that failed installments do not cause infinite repeat attempts on every scheduler cycle.
      const advanceSchedule = async () => {
        const nextDue = calculateNextDueDate(targetDueDate, sip.frequency, sip.dayOfMonth);
        let newPlanStatus = sip.status;

        if (!nextDue || (sip.endDate && nextDue > new Date(sip.endDate))) {
          newPlanStatus = 'COMPLETED';
        }

        await txClient.query(
          `UPDATE sip_plans
           SET next_due_date = $1, status = $2, updated_at = NOW()
           WHERE id = $3 AND user_id = $4`,
          [nextDue ? nextDue.toISOString() : null, newPlanStatus, sip.id, userId]
        );

        return { nextDue, newPlanStatus };
      };

      if (!sourceAccId) {
        const { nextDue, newPlanStatus } = await advanceSchedule();
        const failedExecRes = await txClient.query(
          `INSERT INTO sip_executions (
             sip_plan_id, user_id, due_date, execution_date, status,
             amount, quantity, price, failure_reason
           )
           VALUES ($1, $2, $3, $4, 'ACCOUNT_UNAVAILABLE', $5, 0, 0, 'Source bank account is required for SIP execution')
           RETURNING id, status, failure_reason as "failureReason"`,
          [sip.id, userId, targetDueDate.toISOString(), execDate.toISOString(), sip.amount]
        );

        await NotificationService.createSIPFailureNotification(
          {
            userId,
            sipExecutionId: failedExecRes.rows[0].id,
            instrumentName: sip.instrumentName,
            symbol: sip.symbol,
            amount: sip.amount,
            failureReason: 'ACCOUNT_UNAVAILABLE',
            failureMessage: 'Source bank account is required for SIP execution',
            currency: sip.accountCurrency,
          },
          txClient
        );

        return {
          success: false,
          status: 'ACCOUNT_UNAVAILABLE',
          message: 'Source bank account is required for SIP execution',
          execution: failedExecRes.rows[0],
          nextDueDate: nextDue ? nextDue.toISOString() : undefined,
          planStatus: newPlanStatus,
        };
      }

      // 7. Price / NAV Resolution
      const priceRes = await txClient.query(
        `SELECT price::text as price, currency, price_timestamp as "priceTimestamp", source
         FROM market_prices
         WHERE instrument_id = $1
         ORDER BY price_timestamp DESC, created_at DESC
         LIMIT 1`,
        [sip.instrumentId]
      );

      if (priceRes.rows.length === 0) {
        // Record failed attempt and advance schedule to prevent repeating failure in scheduler
        const { nextDue, newPlanStatus } = await advanceSchedule();
        const failedExecRes = await txClient.query(
          `INSERT INTO sip_executions (
             sip_plan_id, user_id, due_date, execution_date, status,
             amount, quantity, price, failure_reason
           )
           VALUES ($1, $2, $3, $4, 'PRICE_UNAVAILABLE', $5, 0, 0, 'No market price/NAV available for instrument')
           RETURNING id, status, failure_reason as "failureReason"`,
          [sip.id, userId, targetDueDate.toISOString(), execDate.toISOString(), sip.amount]
        );

        await NotificationService.createSIPFailureNotification(
          {
            userId,
            sipExecutionId: failedExecRes.rows[0].id,
            instrumentName: sip.instrumentName,
            symbol: sip.symbol,
            amount: sip.amount,
            failureReason: 'PRICE_UNAVAILABLE',
            failureMessage: `Market price/NAV is unavailable for instrument "${sip.instrumentName}".`,
            currency: sip.accountCurrency,
          },
          txClient
        );

        return {
          success: false,
          status: 'PRICE_UNAVAILABLE',
          message: `Market price/NAV is unavailable for instrument "${sip.instrumentName}". Please update market price before executing SIP.`,
          execution: failedExecRes.rows[0],
          nextDueDate: nextDue ? nextDue.toISOString() : undefined,
          planStatus: newPlanStatus,
        };
      }

      const latestPriceRow = priceRes.rows[0];
      const unitPrice = new Decimal(latestPriceRow.price || '0');

      if (!unitPrice.isFinite() || unitPrice.lte(0)) {
        const { nextDue, newPlanStatus } = await advanceSchedule();
        const failedExecRes = await txClient.query(
          `INSERT INTO sip_executions (
             sip_plan_id, user_id, due_date, execution_date, status,
             amount, quantity, price, failure_reason
           )
           VALUES ($1, $2, $3, $4, 'PRICE_UNAVAILABLE', $5, 0, $6, 'Market price/NAV must be a positive number')
           RETURNING id, status, failure_reason as "failureReason"`,
          [sip.id, userId, targetDueDate.toISOString(), execDate.toISOString(), sip.amount, unitPrice.toString()]
        );

        await NotificationService.createSIPFailureNotification(
          {
            userId,
            sipExecutionId: failedExecRes.rows[0].id,
            instrumentName: sip.instrumentName,
            symbol: sip.symbol,
            amount: sip.amount,
            failureReason: 'PRICE_UNAVAILABLE',
            failureMessage: 'Market price/NAV must be greater than zero for SIP execution',
            currency: sip.accountCurrency,
          },
          txClient
        );

        return {
          success: false,
          status: 'PRICE_UNAVAILABLE',
          message: 'Market price/NAV must be greater than zero for SIP execution',
          execution: failedExecRes.rows[0],
          nextDueDate: nextDue ? nextDue.toISOString() : undefined,
          planStatus: newPlanStatus,
        };
      }

      // 8. Source Bank Account & Funds Availability Verification (already locked in canonical order above)
      const sipAmount = new Decimal(sip.amount);
      const srcAccount = lockedSrcAccount;

      if (!srcAccount || !srcAccount.isActive) {
        return {
          success: false,
          status: 'ACCOUNT_UNAVAILABLE',
          message: 'Cannot execute SIP plan because the linked source bank account is inactive or archived.',
          planStatus: sip.status,
        };
      }

      const srcBalance = new Decimal(srcAccount.currentBalance || '0');

      if (srcBalance.lt(sipAmount)) {
        const { nextDue, newPlanStatus } = await advanceSchedule();
        const failedExecRes = await txClient.query(
          `INSERT INTO sip_executions (
             sip_plan_id, user_id, due_date, execution_date, status,
             amount, quantity, price, failure_reason
           )
           VALUES ($1, $2, $3, $4, 'INSUFFICIENT_FUNDS', $5, 0, $6, $7)
           RETURNING id, status, failure_reason as "failureReason"`,
          [
            sip.id,
            userId,
            targetDueDate.toISOString(),
            execDate.toISOString(),
            sip.amount,
            unitPrice.toFixed(4),
            `Insufficient balance in account "${srcAccount.name}". Available: ${srcBalance.toFixed(2)}, Required: ${sipAmount.toFixed(2)}`,
          ]
        );

        await NotificationService.createSIPFailureNotification(
          {
            userId,
            sipExecutionId: failedExecRes.rows[0].id,
            instrumentName: sip.instrumentName,
            symbol: sip.symbol,
            amount: sip.amount,
            failureReason: 'INSUFFICIENT_FUNDS',
            failureMessage: `Insufficient balance in source account "${srcAccount.name}". Available: ₹${srcBalance.toFixed(2)}, Required: ₹${sipAmount.toFixed(2)}`,
            currency: sip.accountCurrency,
          },
          txClient
        );

        return {
          success: false,
          status: 'INSUFFICIENT_FUNDS',
          message: `Insufficient balance in source account "${srcAccount.name}". Available: ₹${srcBalance.toFixed(2)}, Required: ₹${sipAmount.toFixed(2)}`,
          execution: failedExecRes.rows[0],
          nextDueDate: nextDue ? nextDue.toISOString() : undefined,
          planStatus: newPlanStatus,
        };
      }

      // 9. Unit / Quantity Allocation (Decimal.js precision)
      const qty = sipAmount.dividedBy(unitPrice);
      const qtyStr = qty.toFixed(8);
      const formattedPrice = sip.instrumentType === 'MUTUAL_FUND' ? unitPrice.toFixed(4) : unitPrice.toFixed(2);

      // 10. CANONICAL INVESTMENT TRANSACTION RECORDING
      // Delegates transaction, holding balance, cash movement, and bank balance updates directly
      // to InvestmentTransactionsService.recordTransaction() inside this atomic transaction.
      const txNote = sip.notes
        ? `SIP Execution: ${sip.frequency} installment (${sip.notes})`
        : `SIP Execution: ${sip.frequency} installment for ${sip.instrumentName}`;

      const investmentTx = await InvestmentTransactionsService.recordTransaction(
        userId,
        {
          investmentAccountId: sip.investmentAccountId,
          instrumentId: sip.instrumentId,
          sourceAccountId: sourceAccId,
          transactionType: 'BUY',
          transactionDate: execDate.toISOString(),
          quantity: qtyStr,
          price: formattedPrice,
          grossAmount: sipAmount.toFixed(2),
          fees: '0.00',
          taxes: '0.00',
          netAmount: sipAmount.toFixed(2),
          notes: txNote,
        },
        txClient
      );

      // Downstream failure simulation hook for atomic rollback integration tests
      if (options?._testHookAfterRecordTransaction) {
        await options._testHookAfterRecordTransaction(txClient);
      }

      // 11. Record Successful SIP Execution Log
      const execRes = await txClient.query(
        `INSERT INTO sip_executions (
           sip_plan_id, user_id, due_date, execution_date, status,
           investment_transaction_id, amount, quantity, price, failure_reason
         )
         VALUES ($1, $2, $3, $4, 'EXECUTED', $5, $6, $7, $8, NULL)
         RETURNING id, sip_plan_id as "sipPlanId", user_id as "userId",
                   due_date as "dueDate", execution_date as "executionDate", status,
                   investment_transaction_id as "investmentTransactionId",
                   amount::text as "amount", quantity::text as "quantity", price::text as "price",
                   failure_reason as "failureReason", created_at as "createdAt"`,
        [
          sip.id,
          userId,
          targetDueDate.toISOString(),
          execDate.toISOString(),
          investmentTx.id,
          sipAmount.toFixed(2),
          qtyStr,
          formattedPrice,
        ]
      );

      const executionRecord = execRes.rows[0];

      await NotificationService.createSIPSuccessNotification(
        {
          userId,
          sipExecutionId: executionRecord.id,
          instrumentName: sip.instrumentName,
          symbol: sip.symbol,
          amount: sipAmount.toFixed(2),
          quantity: qtyStr,
          price: formattedPrice,
          frequency: sip.frequency,
          currency: sip.accountCurrency,
          executionDate: execDate.toISOString(),
        },
        txClient
      );

      // 12. Advance SIP Schedule (Calendar-Month Arithmetic)
      const { nextDue, newPlanStatus } = await advanceSchedule();

      return {
        success: true,
        status: 'EXECUTED',
        message: `Successfully executed SIP for ${sip.instrumentName}. Allocated ${qtyStr} units @ ₹${formattedPrice}.`,
        execution: executionRecord,
        transaction: investmentTx,
        nextDueDate: nextDue ? nextDue.toISOString() : undefined,
        planStatus: newPlanStatus,
      };
        });
      } catch (err) {
        if (err instanceof SIPLockOrderRetryError) {
          if (attempt < MAX_LOCK_ORDER_RETRIES) {
            continue;
          }
          throw new ApiError(
            409,
            'SIP plan configuration changed concurrently during execution. Please retry.',
            { code: 'CONCURRENT_LOCK_ORDER_CONFLICT', expose: true }
          );
        }
        throw err;
      }
    }

    throw new ApiError(
      409,
      'SIP plan configuration changed concurrently during execution. Please retry.',
      { code: 'CONCURRENT_LOCK_ORDER_CONFLICT', expose: true }
    );
  }
}

