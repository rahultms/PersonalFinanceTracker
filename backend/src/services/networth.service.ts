import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';
import { getIndiaBusinessDateString, validateCalendarDate } from '../utils/validation.ts';

export class NetWorthService {
  static parseTrendPeriod(rawPeriod: unknown): '6M' | '1Y' {
    if (rawPeriod === undefined) {
      return '6M';
    }
    if (typeof rawPeriod !== 'string') {
      throw new ApiError(400, "Invalid period: expected a single value of '6M' or '1Y'.");
    }
    if (rawPeriod !== '6M' && rawPeriod !== '1Y') {
      throw new ApiError(400, "Invalid period: expected '6M' or '1Y'.");
    }
    return rawPeriod;
  }

  static resolveSnapshotDate(rawDate?: unknown, referenceDate: Date = new Date()): string {
    if (rawDate === undefined) {
      return getIndiaBusinessDateString(referenceDate);
    }
    if (typeof rawDate !== 'string') {
      throw new ApiError(400, 'Invalid snapshot date: expected a valid YYYY-MM-DD date string.');
    }
    try {
      validateCalendarDate(rawDate);
    } catch {
      throw new ApiError(
        400,
        `Invalid snapshot date '${rawDate}': expected a valid calendar date in YYYY-MM-DD format.`
      );
    }
    return rawDate;
  }
  /**
   * Authoritative Net Worth calculation using Decimal-safe arithmetic:
   * 
   * TOTAL ASSETS = Positive Account Balances (accountAssets) + Active Physical Assets (physicalAssets) + Investment Assets (investmentAssets)
   * TOTAL LIABILITIES = Negative Account / Credit Card Debt (creditCardDebt + accountOverdrafts) + Active Loan Liabilities (loanLiabilities)
   * NET WORTH = TOTAL ASSETS - TOTAL LIABILITIES
   * 
   * Single Source of Truth Rule:
   * Credit Card accounts are the authoritative source for credit card debt.
   * Any separate liability record with type CREDIT_CARD is excluded from loanLiabilities to prevent double counting.
   */
  static async calculateNetWorth(userId: string) {
    const client = await getRawPgClient();

    // 1. Accounts Aggregation (Active accounts)
    const accRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN current_balance > 0 THEN current_balance ELSE 0 END), 0)::text as "accountAssets",
         COALESCE(SUM(CASE WHEN type = 'CREDIT_CARD' AND current_balance < 0 THEN ABS(current_balance) ELSE 0 END), 0)::text as "creditCardDebt",
         COALESCE(SUM(CASE WHEN type != 'CREDIT_CARD' AND current_balance < 0 THEN ABS(current_balance) ELSE 0 END), 0)::text as "accountOverdrafts",
         COALESCE(SUM(current_balance), 0)::text as "totalAccountValue",
         COUNT(id)::int as "accountsCount"
       FROM accounts
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );

    const accountAssets = new Decimal(accRes.rows[0]?.accountAssets || '0');
    const creditCardDebt = new Decimal(accRes.rows[0]?.creditCardDebt || '0');
    const accountOverdrafts = new Decimal(accRes.rows[0]?.accountOverdrafts || '0');
    const totalAccountValue = new Decimal(accRes.rows[0]?.totalAccountValue || '0');
    const accountsCount = Number(accRes.rows[0]?.accountsCount || 0);

    // 2. Physical & Tangible Assets (Active assets using current market value)
    const assetRes = await client.query(
      `SELECT
         COALESCE(SUM(current_value), 0)::text as "physicalAssets",
         COALESCE(SUM(purchase_value), 0)::text as "totalAssetPurchaseValue",
         COUNT(id)::int as "assetsCount"
       FROM assets
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );

    const physicalAssets = new Decimal(assetRes.rows[0]?.physicalAssets || '0');
    const totalAssetPurchaseValue = new Decimal(assetRes.rows[0]?.totalAssetPurchaseValue || '0');
    const assetsCount = Number(assetRes.rows[0]?.assetsCount || 0);

    const totalAssetGainLoss = physicalAssets.minus(totalAssetPurchaseValue);
    const totalAssetGainLossPercentage = totalAssetPurchaseValue.gt(0)
      ? Number(physicalAssets.minus(totalAssetPurchaseValue).dividedBy(totalAssetPurchaseValue).times(100).toFixed(1))
      : 0;

    // 3. Liabilities & Loans
    // Credit card accounts are the authoritative source for credit card debt.
    // Separate liability records with type = 'CREDIT_CARD' are excluded from loanLiabilities to prevent double counting.
    const liabRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type != 'CREDIT_CARD' THEN outstanding_amount ELSE 0 END), 0)::text as "loanLiabilities",
         COALESCE(SUM(CASE WHEN type != 'CREDIT_CARD' THEN principal_amount ELSE 0 END), 0)::text as "totalPrincipal",
         COALESCE(SUM(CASE WHEN type != 'CREDIT_CARD' THEN COALESCE(emi_amount, 0) ELSE 0 END), 0)::text as "totalMonthlyEmi",
         COUNT(CASE WHEN type != 'CREDIT_CARD' THEN 1 ELSE NULL END)::int as "liabilitiesCount"
       FROM liabilities
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );

    const loanLiabilities = new Decimal(liabRes.rows[0]?.loanLiabilities || '0');
    const totalPrincipal = new Decimal(liabRes.rows[0]?.totalPrincipal || '0');
    const totalMonthlyEmi = new Decimal(liabRes.rows[0]?.totalMonthlyEmi || '0');
    const liabilitiesCount = Number(liabRes.rows[0]?.liabilitiesCount || 0);

    // 4. Investment Holdings (Active holdings where account and instrument are active)
    const invRes = await client.query(
      `SELECT 
         COALESCE(SUM(h.current_value), 0)::text as "investmentAssets",
         COALESCE(SUM(h.invested_amount), 0)::text as "totalInvestedAmount",
         COUNT(h.id)::int as "investmentsCount"
       FROM investment_holdings h
       JOIN investment_accounts a ON a.id = h.investment_account_id
       JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE h.user_id = $1 AND h.is_active = TRUE AND a.is_active = TRUE AND i.is_active = TRUE`,
      [userId]
    );

    const investmentAssets = new Decimal(invRes.rows[0]?.investmentAssets || '0');
    const totalInvestedAmount = new Decimal(invRes.rows[0]?.totalInvestedAmount || '0');
    const investmentsCount = Number(invRes.rows[0]?.investmentsCount || 0);

    // 5. Total Calculations (Decimal Arithmetic)
    const totalAssets = accountAssets.plus(physicalAssets).plus(investmentAssets);
    const totalLiabilities = creditCardDebt.plus(accountOverdrafts).plus(loanLiabilities);
    const netWorth = totalAssets.minus(totalLiabilities);

    return {
      totalAssets: totalAssets.toFixed(2),
      totalLiabilities: totalLiabilities.toFixed(2),
      netWorth: netWorth.toFixed(2),
      accountAssets: accountAssets.toFixed(2),
      physicalAssets: physicalAssets.toFixed(2),
      investmentAssets: investmentAssets.toFixed(2),
      creditCardDebt: creditCardDebt.toFixed(2),
      loanLiabilities: loanLiabilities.toFixed(2),
      accountOverdrafts: accountOverdrafts.toFixed(2),
      liquidAssets: accountAssets.toFixed(2),
      totalAccountValue: totalAccountValue.toFixed(2),
      totalAssetValue: physicalAssets.toFixed(2),
      totalAssetPurchaseValue: totalAssetPurchaseValue.toFixed(2),
      totalAssetGainLoss: totalAssetGainLoss.toFixed(2),
      totalAssetGainLossPercentage,
      totalLiabilityValue: totalLiabilities.toFixed(2),
      totalPrincipal: totalPrincipal.toFixed(2),
      totalMonthlyEmi: totalMonthlyEmi.toFixed(2),
      investmentValue: investmentAssets.toFixed(2),
      totalInvestedAmount: totalInvestedAmount.toFixed(2),
      accountsCount,
      assetsCount,
      liabilitiesCount,
      investmentsCount,
    };
  }

  /**
   * Records or updates a daily net worth snapshot for auditability and history
   */
  static async recordSnapshot(
    userId: string,
    dateStr?: unknown,
    referenceDate: Date = new Date()
  ) {
    const client = await getRawPgClient();
    const today = this.resolveSnapshotDate(dateStr, referenceDate);

    const current = await this.calculateNetWorth(userId);

    const res = await client.query(
      `INSERT INTO net_worth_snapshots (id, user_id, snapshot_date, account_value, asset_value, liability_value, investment_value, net_worth)
       VALUES (gen_random_uuid(), $1, $2::date, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, snapshot_date)
       DO UPDATE SET
         account_value = EXCLUDED.account_value,
         asset_value = EXCLUDED.asset_value,
         liability_value = EXCLUDED.liability_value,
         investment_value = EXCLUDED.investment_value,
         net_worth = EXCLUDED.net_worth
       RETURNING id, user_id as "userId",
                 snapshot_date::text as "snapshotDate",
                 account_value::text as "accountValue",
                 asset_value::text as "assetValue",
                 liability_value::text as "liabilityValue",
                 investment_value::text as "investmentValue",
                 net_worth::text as "netWorth",
                 created_at as "createdAt"`,
      [
        userId,
        today,
        current.liquidAssets,
        current.totalAssetValue,
        current.totalLiabilityValue,
        current.investmentValue,
        current.netWorth,
      ]
    );

    return res.rows[0];
  }

  /**
   * Aggregates active assets grouped by type using Decimal.js
   */
  static async getAssetAllocation(userId: string) {
    const client = await getRawPgClient();

    const typeConfig: Record<string, { label: string; color: string }> = {
      PROPERTY: { label: 'Property & Real Estate', color: '#6366F1' },
      VEHICLE: { label: 'Vehicles & Automobiles', color: '#06B6D4' },
      GOLD: { label: 'Gold & Precious Metals', color: '#F59E0B' },
      ELECTRONICS: { label: 'Electronics & Tech', color: '#A855F7' },
      OTHER: { label: 'Other Assets', color: '#10B981' },
    };

    const res = await client.query(
      `SELECT
         asset_type as "assetType",
         COALESCE(SUM(current_value), 0)::text as "value",
         COALESCE(SUM(purchase_value), 0)::text as "purchaseValue",
         COUNT(id)::int as "count"
       FROM assets
       WHERE user_id = $1 AND is_active = TRUE
       GROUP BY asset_type
       ORDER BY SUM(current_value) DESC`,
      [userId]
    );

    const totalRes = await client.query(
      `SELECT
         COALESCE(SUM(current_value), 0)::text as "totalValue",
         COALESCE(SUM(purchase_value), 0)::text as "totalPurchaseValue",
         COUNT(id)::int as "activeCount"
       FROM assets
       WHERE user_id = $1 AND is_active = TRUE`,
      [userId]
    );

    const totalValueDec = new Decimal(totalRes.rows[0]?.totalValue || '0');
    const totalPurchaseValueDec = new Decimal(totalRes.rows[0]?.totalPurchaseValue || '0');
    const activeCount = Number(totalRes.rows[0]?.activeCount || 0);

    const totalGainLossDec = totalValueDec.minus(totalPurchaseValueDec);
    const totalGainLossPercentage = totalPurchaseValueDec.gt(0)
      ? Number(totalValueDec.minus(totalPurchaseValueDec).dividedBy(totalPurchaseValueDec).times(100).toFixed(1))
      : 0;

    const allocations = res.rows.map((r: any) => {
      const valDec = new Decimal(r.value || '0');
      const percentage = totalValueDec.gt(0)
        ? Number(valDec.dividedBy(totalValueDec).times(100).toFixed(1))
        : 0;
      const config = typeConfig[r.assetType] || {
        label: r.assetType.replace(/_/g, ' '),
        color: '#64748B',
      };

      return {
        assetType: r.assetType,
        label: config.label,
        value: valDec.toFixed(2),
        percentage,
        count: Number(r.count || 0),
        color: config.color,
      };
    });

    return {
      totalValue: totalValueDec.toFixed(2),
      totalPurchaseValue: totalPurchaseValueDec.toFixed(2),
      totalGainLoss: totalGainLossDec.toFixed(2),
      totalGainLossPercentage,
      activeCount,
      allocations,
    };
  }

  /**
   * Aggregates active liabilities grouped by type using Decimal.js
   * Excludes CREDIT_CARD because credit-card debt is authoritative in the accounts ledger.
   */
  static async getLiabilityBreakdown(userId: string) {
    const client = await getRawPgClient();

    const typeConfig: Record<string, { label: string; color: string }> = {
      HOME_LOAN: { label: 'Home Loan / Mortgage', color: '#6366F1' },
      CAR_LOAN: { label: 'Auto / Vehicle Loan', color: '#06B6D4' },
      PERSONAL_LOAN: { label: 'Personal Loan', color: '#EC4899' },
      OTHER: { label: 'Other Obligations', color: '#94A3B8' },
    };

    const res = await client.query(
      `SELECT
         type,
         COALESCE(SUM(outstanding_amount), 0)::text as "outstandingAmount",
         COALESCE(SUM(principal_amount), 0)::text as "principalAmount",
         COALESCE(SUM(COALESCE(emi_amount, 0)), 0)::text as "emiAmount",
         COUNT(id)::int as "count"
       FROM liabilities
       WHERE user_id = $1 AND is_active = TRUE AND type != 'CREDIT_CARD'
       GROUP BY type
       ORDER BY SUM(outstanding_amount) DESC`,
      [userId]
    );

    const totalRes = await client.query(
      `SELECT
         COALESCE(SUM(outstanding_amount), 0)::text as "totalOutstanding",
         COALESCE(SUM(principal_amount), 0)::text as "totalPrincipal",
         COALESCE(SUM(COALESCE(emi_amount, 0)), 0)::text as "totalMonthlyEmi",
         COUNT(id)::int as "activeCount"
       FROM liabilities
       WHERE user_id = $1 AND is_active = TRUE AND type != 'CREDIT_CARD'`,
      [userId]
    );

    const totalOutstandingDec = new Decimal(totalRes.rows[0]?.totalOutstanding || '0');
    const totalPrincipalDec = new Decimal(totalRes.rows[0]?.totalPrincipal || '0');
    const totalMonthlyEmiDec = new Decimal(totalRes.rows[0]?.totalMonthlyEmi || '0');
    const activeCount = Number(totalRes.rows[0]?.activeCount || 0);

    const breakdown = res.rows.map((r: any) => {
      const outDec = new Decimal(r.outstandingAmount || '0');
      const emiDec = new Decimal(r.emiAmount || '0');
      const percentage = totalOutstandingDec.gt(0)
        ? Number(outDec.dividedBy(totalOutstandingDec).times(100).toFixed(1))
        : 0;
      const config = typeConfig[r.type] || {
        label: r.type.replace(/_/g, ' '),
        color: '#64748B',
      };

      return {
        type: r.type,
        label: config.label,
        outstandingAmount: outDec.toFixed(2),
        emiAmount: emiDec.toFixed(2),
        percentage,
        count: Number(r.count || 0),
        color: config.color,
      };
    });

    return {
      totalOutstanding: totalOutstandingDec.toFixed(2),
      totalPrincipal: totalPrincipalDec.toFixed(2),
      totalMonthlyEmi: totalMonthlyEmiDec.toFixed(2),
      activeCount,
      breakdown,
    };
  }

  /**
   * Calendar-safe Asia/Kolkata (IST) month subtraction returning strict YYYY-MM-DD without JS month-overflow drift
   * (e.g. 2026-03-31 minus 1 month -> 2026-02-28, 2026-03-31 minus 6 months -> 2025-09-30).
   */
  static subtractCalendarMonthsDateOnly(referenceDate: Date, months: number): string {
    const istDateStr = getIndiaBusinessDateString(referenceDate);
    const [yearStr, monthStr, dayStr] = istDateStr.split('-');
    const year = parseInt(yearStr, 10);
    const monthIndex = parseInt(monthStr, 10) - 1;
    const day = parseInt(dayStr, 10);

    const totalMonths = year * 12 + monthIndex - months;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
    const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
    const clampedDay = Math.min(day, daysInTargetMonth);

    const yyyy = String(targetYear).padStart(4, '0');
    const mm = String(targetMonthIndex + 1).padStart(2, '0');
    const dd = String(clampedDay).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  /**
   * Formats a date-only YYYY-MM-DD snapshot date in UTC so display labels never shift by server timezone.
   */
  static formatSnapshotDateLabels(snapshotDate: string | Date): { month: string; fullDate: string } {
    let year: number;
    let month: number;
    let day: number;

    if (snapshotDate instanceof Date) {
      year = snapshotDate.getUTCFullYear();
      month = snapshotDate.getUTCMonth() + 1;
      day = snapshotDate.getUTCDate();
    } else {
      const raw = String(snapshotDate || '').trim();
      const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (match) {
        year = parseInt(match[1], 10);
        month = parseInt(match[2], 10);
        day = parseInt(match[3], 10);
      } else {
        const parsed = new Date(raw);
        year = parsed.getUTCFullYear();
        month = parsed.getUTCMonth() + 1;
        day = parsed.getUTCDate();
      }
    }

    const utcDate = new Date(Date.UTC(year, month - 1, day));
    const monthLabel = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    }).format(utcDate);
    const fullDateLabel = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(utcDate);

    return { month: monthLabel, fullDate: fullDateLabel };
  }

  private static toSafeDecimal(value: unknown): Decimal {
    if (value === null || value === undefined) return new Decimal(0);
    const trimmed = String(value).trim();
    if (!trimmed) return new Decimal(0);
    try {
      const dec = new Decimal(trimmed);
      return dec.isFinite() ? dec : new Decimal(0);
    } catch {
      return new Decimal(0);
    }
  }

  /**
   * Rule 5: Historical net worth trajectory strictly from verified snapshots.
   * Reverse-calculated / fabricated historical data is completely removed.
   * If insufficient snapshots (< 2) exist, returns hasSufficientHistory: false.
   */
  static async getNetWorthTrend(
    userId: string,
    period: '6M' | '1Y' = '6M',
    referenceDate: Date = new Date()
  ) {
    const validatedPeriod = this.parseTrendPeriod(period);
    const client = await getRawPgClient();
    const monthCount = validatedPeriod === '1Y' ? 12 : 6;

    // Current State (Decimal-safe)
    const current = await this.calculateNetWorth(userId);
    const currentNetWorth = Number(this.toSafeDecimal(current.netWorth).toFixed(2));
    const currentAssets = Number(this.toSafeDecimal(current.totalAssets).toFixed(2));
    const currentLiabilities = Number(this.toSafeDecimal(current.totalLiabilities).toFixed(2));

    // Calendar-safe cutoff date (avoids JS setMonth overflow on month-end dates like Mar 31)
    const cutoffDateStr = this.subtractCalendarMonthsDateOnly(referenceDate, monthCount);

    // Query ONLY actual, recorded snapshots in net_worth_snapshots
    const snapRes = await client.query(
      `SELECT snapshot_date::text as "snapshotDate",
              account_value::text as "accountValue",
              asset_value::text as "assetValue",
              liability_value::text as "liabilityValue",
              investment_value::text as "investmentValue",
              net_worth::text as "netWorth"
       FROM net_worth_snapshots
       WHERE user_id = $1 AND snapshot_date >= $2::date
       ORDER BY snapshot_date ASC`,
      [userId, cutoffDateStr]
    );

    const snapshots = snapRes.rows;

    const mappedSnapshots = snapshots.map((s: any) => {
      const { month, fullDate } = this.formatSnapshotDateLabels(s.snapshotDate);
      const accountDec = this.toSafeDecimal(s.accountValue);
      const assetDec = this.toSafeDecimal(s.assetValue);
      const investmentDec = this.toSafeDecimal(s.investmentValue);
      const liabilitiesDec = this.toSafeDecimal(s.liabilityValue);

      // Accounting identity: assets = accountValue + assetValue + investmentValue
      const assetsDec = accountDec.plus(assetDec).plus(investmentDec);
      const hasStoredNetWorth =
        s.netWorth !== null && s.netWorth !== undefined && String(s.netWorth).trim() !== '';
      const netWorthDec = hasStoredNetWorth
        ? this.toSafeDecimal(s.netWorth)
        : assetsDec.minus(liabilitiesDec);

      return {
        netWorthDec,
        point: {
          month,
          fullDate,
          netWorth: Number(netWorthDec.toFixed(2)),
          assets: Number(assetsDec.toFixed(2)),
          liabilities: Number(liabilitiesDec.toFixed(2)),
          savings: 0,
        },
      };
    });

    const history = mappedSnapshots.map((item) => item.point);

    // Rule 5: If fewer than 2 snapshots exist, report insufficient history (no fake lines)
    if (mappedSnapshots.length < 2) {
      return {
        period: validatedPeriod,
        hasSufficientHistory: false,
        percentageChange: 0,
        isPositive: true,
        currentNetWorth,
        currentAssets,
        currentLiabilities,
        history,
      };
    }

    const firstNwDec = mappedSnapshots[0].netWorthDec;
    const lastNwDec = mappedSnapshots[mappedSnapshots.length - 1].netWorthDec;
    const percentageChange = !firstNwDec.isZero()
      ? Number(
          lastNwDec
            .minus(firstNwDec)
            .dividedBy(firstNwDec.abs())
            .times(100)
            .toDecimalPlaces(1, Decimal.ROUND_HALF_UP)
            .toFixed(1)
        )
      : 0;

    return {
      period: validatedPeriod,
      hasSufficientHistory: true,
      percentageChange,
      isPositive: percentageChange >= 0,
      currentNetWorth,
      currentAssets,
      currentLiabilities,
      history,
    };
  }
}



