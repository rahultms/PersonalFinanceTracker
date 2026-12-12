import crypto from 'crypto';
import Decimal from 'decimal.js';
import { getRawPgClient, executeTransaction } from '../db/index.ts';
import { serializeCsv, parseCsv } from '../utils/csv-utils.ts';
import {
  IMPORT_EXPORT_VERSION,
  FullBackupPayload,
  ExportAccount,
  ExportCategory,
  ExportAsset,
  ExportLiability,
  ExportInvestmentAccount,
  ExportInvestmentInstrument,
  ExportMarketPrice,
  ExportTransaction,
  ExportInvestmentTransaction,
  ExportSIPPlan,
  ExportInvestmentGoal,
  ImportPreviewResult,
  ImportPreviewItem,
  ImportValidationIssue,
  ImportCommitResult,
  ImportCommitSummary,
} from '../types/import-export.types.ts';
import { TransactionsService } from './transactions.service.ts';
import { InvestmentTransactionsService } from './investment-transactions.service.ts';
import { inferTaxAssetType } from '../utils/tax-rules.ts';
import { TaxEngineService } from './tax-engine.service.ts';
import { isValidPrice, normalizeAndValidatePriceSource } from '../utils/instrument-utils.ts';
import { MarketDataService } from './market-data.service.ts';

// In-memory preview cache with 15-minute TTL
interface CachedPreview {
  id: string;
  userId: string;
  payload: FullBackupPayload;
  payloadHash: string;
  previewResult: ImportPreviewResult;
  timestamp: number;
  committed: boolean;
}

const previewCache = new Map<string, CachedPreview>();

/**
 * Resolves a stable external ID.
 * Priority: explicit externalId > real exportId (UUID or prefixed).
 * Synthetic parser row numbers (e.g. 'csv-tx-1') are excluded so that legacy CSVs without external IDs
 * use conservative fingerprint matching.
 */
function getValidExternalId(externalId?: string | null, exportId?: string | null): string {
  if (externalId && typeof externalId === 'string' && externalId.trim()) {
    return externalId.trim();
  }
  if (exportId && typeof exportId === 'string' && exportId.trim()) {
    const trimmed = exportId.trim();
    if (!trimmed.startsWith('csv-tx-') && !trimmed.startsWith('csv-inv-')) {
      return trimmed;
    }
  }
  return '';
}

// Clean up stale previews every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of previewCache.entries()) {
    if (now - val.timestamp > 15 * 60 * 1000) {
      previewCache.delete(key);
    }
  }
}, 5 * 60 * 1000).unref();

export class ImportExportService {
  // Testing helpers for preview cache verification
  static _getCachedPreview(previewId: string): CachedPreview | undefined {
    return previewCache.get(previewId);
  }

  static _expirePreview(previewId: string): void {
    const cached = previewCache.get(previewId);
    if (cached) {
      cached.timestamp = Date.now() - 20 * 60 * 1000;
    }
  }

  static _tamperPreview(previewId: string): void {
    const cached = previewCache.get(previewId);
    if (cached) {
      cached.payloadHash = 'tampered-hash-000000000000';
    }
  }

  /**
   * Export complete financial data as a structured JSON backup
   */
  static async exportFullBackup(userId: string): Promise<FullBackupPayload> {
    const client = await getRawPgClient();

    // 1. User profile metadata
    const userRes = await client.query(
      `SELECT name, email, currency, timezone FROM users WHERE id = $1`,
      [userId]
    );
    const user = userRes.rows[0] || {
      name: 'User',
      email: '',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    };

    // 2. Core accounts
    const accRes = await client.query(
      `SELECT id as "exportId", name, type, institution,
              opening_balance::text as "openingBalance",
              currency, is_active as "isActive"
       FROM accounts
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );

    // 3. Custom Categories (exclude system categories from export payload, but retain user created)
    const catRes = await client.query(
      `SELECT id as "exportId", name, type, icon, color, is_system as "isSystem"
       FROM categories
       WHERE user_id = $1 AND is_system = FALSE
       ORDER BY created_at ASC`,
      [userId]
    );

    // 4. Assets
    const assetRes = await client.query(
      `SELECT id as "exportId", name, asset_type as "assetType",
              purchase_value::text as "purchaseValue",
              current_value::text as "currentValue",
              purchase_date as "purchaseDate", notes, is_active as "isActive"
       FROM assets
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );

    // 5. Liabilities
    const liabRes = await client.query(
      `SELECT id as "exportId", name, type,
              principal_amount::text as "principalAmount",
              outstanding_amount::text as "outstandingAmount",
              interest_rate::text as "interestRate",
              emi_amount::text as "emiAmount",
              start_date as "startDate", end_date as "endDate",
              notes, is_active as "isActive"
       FROM liabilities
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );

    // 6. Investment accounts
    const invAccRes = await client.query(
      `SELECT id as "exportId", name, platform, account_type as "accountType",
              account_identifier as "accountIdentifier", currency, is_active as "isActive"
       FROM investment_accounts
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );

    // 7. Investment instruments
    const instRes = await client.query(
      `SELECT id as "exportId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, asset_class as "assetClass",
              category, tax_asset_type as "taxAssetType", metadata, is_active as "isActive"
       FROM investment_instruments
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );

    // 8. Historical Market Prices
    const priceRes = await client.query(
      `SELECT mp.id as "exportId", i.symbol as "instrumentSymbol", i.instrument_type as "instrumentType",
              i.exchange, i.isin, mp.price::text as "price", mp.currency,
              mp.price_timestamp as "priceTimestamp", mp.source
       FROM market_prices mp
       JOIN investment_instruments i ON i.id = mp.instrument_id
       WHERE i.user_id = $1
       ORDER BY mp.price_timestamp ASC`,
      [userId]
    );

    // 9. Transactions (ledger)
    const txRes = await client.query(
      `SELECT t.id as "exportId",
              COALESCE(t.external_id, 'tx-ext-' || replace(t.id::text, '-', '')) as "externalId",
              a.name as "accountName",
              da.name as "destinationAccountName",
              c.name as "categoryName",
              t.type,
              t.amount::text as "amount",
              t.transaction_date as "transactionDate",
              t.description,
              t.notes
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts da ON da.id = t.destination_account_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.user_id = $1 AND t.investment_transaction_id IS NULL
       ORDER BY t.transaction_date ASC, t.created_at ASC`,
      [userId]
    );

    // 10. Investment transactions
    const invTxRes = await client.query(
      `SELECT it.id as "exportId",
              COALESCE(it.external_id, 'inv-ext-' || replace(it.id::text, '-', '')) as "externalId",
              ia.name as "investmentAccountName",
              i.symbol as "instrumentSymbol",
              i.instrument_type as "instrumentType",
              i.exchange,
              i.isin,
              src.name as "sourceBankName",
              it.transaction_type as "transactionType",
              it.transaction_date as "transactionDate",
              it.quantity::text as "quantity",
              it.price::text as "price",
              it.gross_amount::text as "grossAmount",
              it.fees::text as "fees",
              it.taxes::text as "taxes",
              it.net_amount::text as "netAmount",
              it.realized_pnl::text as "realizedPnl",
              it.notes
       FROM investment_transactions it
       JOIN investment_accounts ia ON ia.id = it.investment_account_id
       JOIN investment_instruments i ON i.id = it.instrument_id
       LEFT JOIN accounts src ON src.id = it.source_account_id
       WHERE it.user_id = $1
       ORDER BY it.transaction_date ASC, it.created_at ASC`,
      [userId]
    );

    // 11. SIP Plans
    const sipRes = await client.query(
      `SELECT sp.id as "exportId",
              ia.name as "investmentAccountName",
              i.symbol as "instrumentSymbol",
              i.instrument_type as "instrumentType",
              src.name as "sourceBankName",
              sp.amount::text as "amount",
              sp.frequency,
              sp.start_date as "startDate",
              sp.next_due_date as "nextDueDate",
              sp.end_date as "endDate",
              sp.day_of_month as "dayOfMonth",
              sp.status,
              sp.notes
       FROM sip_plans sp
       JOIN investment_accounts ia ON ia.id = sp.investment_account_id
       JOIN investment_instruments i ON i.id = sp.instrument_id
       JOIN accounts src ON src.id = sp.source_account_id
       WHERE sp.user_id = $1
       ORDER BY sp.created_at ASC`,
      [userId]
    );

    // 12. Investment Goals
    const goalRes = await client.query(
      `SELECT g.id as "exportId",
              g.name,
              g.goal_type as "goalType",
              g.target_amount::text as "targetAmount",
              g.target_date as "targetDate",
              g.current_amount::text as "currentAmount",
              g.initial_amount::text as "initialAmount",
              ia.name as "linkedInvestmentAccountName",
              g.description,
              g.status,
              g.priority
       FROM investment_goals g
       LEFT JOIN investment_accounts ia ON ia.id = g.linked_account_id
       WHERE g.user_id = $1
       ORDER BY g.created_at ASC`,
      [userId]
    );

    const corpRes = await client.query(
      `SELECT ca.id as "exportId",
              inst.symbol as "instrumentSymbol",
              ca.action_type as "actionType",
              ca.effective_date as "effectiveDate",
              ca.record_date as "recordDate",
              ca.ratio_numerator::text as "ratioNumerator",
              ca.ratio_denominator::text as "ratioDenominator",
              ca.status,
              ca.notes,
              ca.metadata,
              ca.applied_at as "appliedAt"
       FROM corporate_actions ca
       JOIN investment_instruments inst ON ca.instrument_id = inst.id
       WHERE ca.user_id = $1
       ORDER BY ca.effective_date ASC`,
      [userId]
    );

    const identHistRes = await client.query(
      `SELECT h.id as "exportId",
              inst.symbol as "instrumentSymbol",
              inst.instrument_type as "instrumentType",
              inst.exchange,
              h.identifier_type as "identifierType",
              h.old_value as "oldValue",
              h.new_value as "newValue",
              h.effective_from as "effectiveFrom",
              h.effective_to as "effectiveTo",
              h.change_reason as "changeReason",
              h.created_at as "createdAt"
       FROM instrument_identifier_history h
       JOIN investment_instruments inst ON h.instrument_id = inst.id
       WHERE h.user_id = $1
       ORDER BY h.effective_from ASC`,
      [userId]
    );

    return {
      metadata: {
        version: IMPORT_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'Personal Finance Tracker (Wealth OS)',
        user: {
          name: user.name,
          email: user.email,
          currency: user.currency || 'INR',
          timezone: user.timezone || 'Asia/Kolkata',
        },
      },
      accounts: accRes.rows,
      categories: catRes.rows,
      assets: assetRes.rows,
      liabilities: liabRes.rows,
      investmentAccounts: invAccRes.rows,
      investmentInstruments: instRes.rows,
      instrumentIdentifierHistory: identHistRes.rows,
      marketPrices: priceRes.rows,
      transactions: txRes.rows.map((r: any) => ({
        ...r,
        externalId: r.externalId || ('tx-ext-' + r.exportId.replace(/-/g, '')),
      })),
      investmentTransactions: invTxRes.rows.map((r: any) => ({
        ...r,
        externalId: r.externalId || ('inv-ext-' + r.exportId.replace(/-/g, '')),
      })),
      sipPlans: sipRes.rows,
      investmentGoals: goalRes.rows,
      corporateActions: corpRes.rows,
    };
  }

  /**
   * Export transactions as CSV
   */
  static async exportTransactionsCsv(userId: string): Promise<string> {
    const client = await getRawPgClient();
    const rows = await client.query(
      `SELECT t.id as "exportId",
              t.external_id as "externalId",
              t.transaction_date as "Date",
              t.type as "Type",
              t.amount::text as "Amount",
              a.name as "Account",
              COALESCE(da.name, '') as "Destination Account",
              COALESCE(c.name, '') as "Category",
              t.description as "Description",
              COALESCE(t.notes, '') as "Notes"
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts da ON da.id = t.destination_account_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.user_id = $1 AND t.investment_transaction_id IS NULL
       ORDER BY t.transaction_date ASC, t.created_at ASC`,
      [userId]
    );

    const headers = [
      'External ID',
      'Date',
      'Type',
      'Amount',
      'Account',
      'Destination Account',
      'Category',
      'Description',
      'Notes',
    ];

    const dataRows = rows.rows.map((r: any) => [
      r.externalId || ('tx-ext-' + r.exportId.replace(/-/g, '')),
      r.Date ? new Date(r.Date).toISOString().split('T')[0] : '',
      r.Type || '',
      r.Amount || '',
      r.Account || '',
      r['Destination Account'] || '',
      r.Category || '',
      r.Description || '',
      r.Notes || '',
    ]);

    return serializeCsv([headers, ...dataRows]);
  }

  /**
   * Export investment transactions as CSV
   */
  static async exportInvestmentsCsv(userId: string): Promise<string> {
    const client = await getRawPgClient();
    const rows = await client.query(
      `SELECT it.id as "exportId",
              it.external_id as "externalId",
              it.transaction_date as "Date",
              it.transaction_type as "Transaction Type",
              ia.name as "Investment Account",
              i.symbol as "Instrument Symbol",
              i.name as "Instrument Name",
              COALESCE(src.name, '') as "Source Bank Account",
              it.quantity::text as "Quantity",
              it.price::text as "Price",
              it.gross_amount::text as "Gross Amount",
              it.fees::text as "Fees",
              it.taxes::text as "Taxes",
              it.net_amount::text as "Net Amount",
              COALESCE(it.realized_pnl::text, '') as "Realized PnL",
              COALESCE(it.notes, '') as "Notes"
       FROM investment_transactions it
       JOIN investment_accounts ia ON ia.id = it.investment_account_id
       JOIN investment_instruments i ON i.id = it.instrument_id
       LEFT JOIN accounts src ON src.id = it.source_account_id
       WHERE it.user_id = $1
       ORDER BY it.transaction_date ASC, it.created_at ASC`,
      [userId]
    );

    const headers = [
      'External ID',
      'Date',
      'Transaction Type',
      'Investment Account',
      'Instrument Symbol',
      'Instrument Name',
      'Source Bank Account',
      'Quantity',
      'Price',
      'Gross Amount',
      'Fees',
      'Taxes',
      'Net Amount',
      'Realized PnL',
      'Notes',
    ];

    const dataRows = rows.rows.map((r: any) => [
      r.externalId || ('inv-ext-' + r.exportId.replace(/-/g, '')),
      r.Date ? new Date(r.Date).toISOString().split('T')[0] : '',
      r['Transaction Type'] || '',
      r['Investment Account'] || '',
      r['Instrument Symbol'] || '',
      r['Instrument Name'] || '',
      r['Source Bank Account'] || '',
      r.Quantity || '',
      r.Price || '',
      r['Gross Amount'] || '',
      r.Fees || '',
      r.Taxes || '',
      r['Net Amount'] || '',
      r['Realized PnL'] || '',
      r.Notes || '',
    ]);

    return serializeCsv([headers, ...dataRows]);
  }

  /**
   * Preview and validate an import payload without making changes to the database.
   */
  static async previewImport(
    userId: string,
    input:
      | {
          rawData?: string;
          format?: 'JSON' | 'CSV_TRANSACTIONS' | 'CSV_INVESTMENTS' | 'AUTO';
        }
      | string
      | FullBackupPayload
      | any
  ): Promise<ImportPreviewResult> {
    let raw = '';
    let parsedPayload: FullBackupPayload | null = null;
    let detectedFormat: 'JSON' | 'CSV_TRANSACTIONS' | 'CSV_INVESTMENTS' = 'JSON';

    if (typeof input === 'string') {
      raw = input.trim();
    } else if (input && typeof input === 'object') {
      if (typeof input.rawData === 'string') {
        raw = input.rawData.trim();
        if (input.format && input.format !== 'AUTO') {
          detectedFormat = input.format;
        }
      } else if (typeof input.rawData === 'object' && input.rawData !== null) {
        parsedPayload = input.rawData as FullBackupPayload;
        raw = JSON.stringify(input.rawData);
      } else if (
        input.accounts ||
        input.investmentInstruments ||
        input.marketPrices ||
        input.metadata ||
        input.transactions ||
        input.investmentTransactions ||
        input.instrumentIdentifierHistory
      ) {
        parsedPayload = input as FullBackupPayload;
        raw = JSON.stringify(input);
      }
    }

    if (!raw && !parsedPayload) {
      throw new Error('Import data is empty. Please upload a valid JSON or CSV file.');
    }

    if (!parsedPayload) {
      if (input && typeof input === 'object' && input.format && input.format !== 'AUTO') {
        detectedFormat = input.format;
      } else {
        if (raw.startsWith('{') || raw.startsWith('[')) {
          detectedFormat = 'JSON';
        } else {
          // Inspect CSV headers
          const firstLine = raw.split(/\r?\n/)[0].toLowerCase();
          if (
            firstLine.includes('instrument') ||
            firstLine.includes('investment account') ||
            firstLine.includes('quantity')
          ) {
            detectedFormat = 'CSV_INVESTMENTS';
          } else {
            detectedFormat = 'CSV_TRANSACTIONS';
          }
        }
      }

      if (detectedFormat === 'JSON') {
        try {
          const json = JSON.parse(raw);
          if (Array.isArray(json)) {
            // If user passed array of transactions
            parsedPayload = {
              metadata: {
                version: IMPORT_EXPORT_VERSION,
                exportedAt: new Date().toISOString(),
                source: 'Direct JSON Array',
                user: { name: '', email: '', currency: 'INR', timezone: '' },
              },
              transactions: json,
            };
          } else {
            parsedPayload = json;
          }
        } catch (err: any) {
          throw new Error(`Malformed JSON file: ${err.message}`);
        }
      } else if (detectedFormat === 'CSV_TRANSACTIONS') {
        parsedPayload = this.convertTransactionsCsvToPayload(raw);
      } else {
        parsedPayload = this.convertInvestmentsCsvToPayload(raw);
      }
    }

    // Now validate and build preview against the user's existing database state
    return await this.buildValidationPreview(userId, parsedPayload, detectedFormat);
  }

  /**
   * Helper to parse CSV transactions into FullBackupPayload
   */
  private static convertTransactionsCsvToPayload(csvText: string): FullBackupPayload {
    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      throw new Error('CSV file does not contain any transaction rows.');
    }

    const transactions: ExportTransaction[] = [];

    for (let i = 0; i < parsed.rows.length; i++) {
      const r = parsed.rows[i];
      const externalId = (
        r['External ID'] ||
        r['external_id'] ||
        r['externalId'] ||
        r['ExternalId'] ||
        r['ID'] ||
        r['Id'] ||
        ''
      ).trim() || undefined;
      const date = r['Date'] || r['date'] || r['Transaction Date'] || '';
      const type = (r['Type'] || r['type'] || 'EXPENSE').toUpperCase();
      const amount = r['Amount'] || r['amount'] || '0';
      // Do NOT default to 'Default Bank'. If missing/empty, validation will flag it.
      const account = (r['Account'] || r['account'] || r['Account Name'] || '').trim();
      const destAccount = (
        r['Destination Account'] || r['destination_account'] || r['To Account'] || ''
      ).trim() || null;
      const category = (r['Category'] || r['category'] || '').trim() || null;
      const description = (r['Description'] || r['description'] || 'Imported Transaction').trim();
      const notes = (r['Notes'] || r['notes'] || '').trim() || null;

      transactions.push({
        exportId: externalId || `csv-tx-${i + 1}`,
        externalId,
        accountName: account,
        destinationAccountName: destAccount,
        categoryName: category,
        type: type as any,
        amount,
        transactionDate: date,
        description,
        notes,
      });
    }

    // CSV transactions NEVER auto-create accounts
    return {
      metadata: {
        version: IMPORT_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'CSV Transactions Import',
        user: { name: '', email: '', currency: 'INR', timezone: '' },
      },
      accounts: [],
      transactions,
    };
  }

  /**
   * Helper to parse CSV investment transactions into FullBackupPayload
   */
  private static convertInvestmentsCsvToPayload(csvText: string): FullBackupPayload {
    const parsed = parseCsv(csvText);
    if (parsed.rows.length === 0) {
      throw new Error('CSV file does not contain any investment rows.');
    }

    const investmentTransactions: ExportInvestmentTransaction[] = [];
    const instrumentsMap = new Map<string, { name: string; type: string }>();

    for (let i = 0; i < parsed.rows.length; i++) {
      const r = parsed.rows[i];
      const externalId = (
        r['External ID'] ||
        r['external_id'] ||
        r['externalId'] ||
        r['ExternalId'] ||
        r['ID'] ||
        r['Id'] ||
        ''
      ).trim() || undefined;
      const date = r['Date'] || r['date'] || r['Transaction Date'] || '';
      const type = (
        r['Transaction Type'] ||
        r['Type'] ||
        r['type'] ||
        r['transaction_type'] ||
        'BUY'
      ).toUpperCase();
      // Do NOT default to 'Default Investment Account'.
      const invAcc = (
        r['Investment Account'] ||
        r['investment_account'] ||
        r['Account'] ||
        ''
      ).trim();
      const symbol = (r['Instrument Symbol'] || r['Symbol'] || r['symbol'] || '').trim().toUpperCase();
      const name = (r['Instrument Name'] || r['Name'] || r['name'] || symbol).trim();
      const srcBank = (
        r['Source Bank Account'] || r['Bank Account'] || r['source_account'] || ''
      ).trim() || null;
      const quantity = r['Quantity'] || r['quantity'] || '0';
      const price = r['Price'] || r['price'] || '0';
      const gross = r['Gross Amount'] || r['gross_amount'] || null;
      const fees = r['Fees'] || r['fees'] || '0';
      const taxes = r['Taxes'] || r['taxes'] || '0';
      const net = r['Net Amount'] || r['net_amount'] || null;
      const pnl = r['Realized PnL'] || r['realized_pnl'] || null;
      const notes = (r['Notes'] || r['notes'] || '').trim() || null;

      if (symbol && !instrumentsMap.has(symbol)) {
        instrumentsMap.set(symbol, { name: name || symbol, type: 'STOCK' });
      }

      investmentTransactions.push({
        exportId: externalId || `csv-inv-${i + 1}`,
        externalId,
        investmentAccountName: invAcc,
        instrumentSymbol: symbol,
        instrumentType: 'STOCK',
        sourceBankName: srcBank,
        transactionType: type as any,
        transactionDate: date,
        quantity,
        price,
        grossAmount: gross,
        fees,
        taxes,
        netAmount: net,
        realizedPnl: pnl,
        notes,
      });
    }

    const investmentInstruments: ExportInvestmentInstrument[] = Array.from(
      instrumentsMap.entries()
    ).map(([sym, meta], idx) => ({
      exportId: `csv-inst-${idx + 1}`,
      name: meta.name,
      instrumentType: meta.type,
      symbol: sym,
      currency: 'INR',
      assetClass: 'EQUITY',
      isActive: true,
    }));

    // CSV investments NEVER auto-create investment accounts or bank accounts
    return {
      metadata: {
        version: IMPORT_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'CSV Investments Import',
        user: { name: '', email: '', currency: 'INR', timezone: '' },
      },
      accounts: [],
      investmentAccounts: [],
      investmentInstruments,
      investmentTransactions,
    };
  }

  /**
   * Internal validator and preview generator
   */
  private static async buildValidationPreview(
    userId: string,
    payload: FullBackupPayload,
    format: 'JSON' | 'CSV_TRANSACTIONS' | 'CSV_INVESTMENTS'
  ): Promise<ImportPreviewResult> {
    const client = await getRawPgClient();

    // 1. Fetch user's current entities for duplicate detection and reference validation
    const existingAccountsRes = await client.query(
      `SELECT id, name, type FROM accounts WHERE user_id = $1`,
      [userId]
    );
    const existingCategoriesRes = await client.query(
      `SELECT id, name, type, is_system as "isSystem" FROM categories WHERE user_id = $1 OR is_system = TRUE`,
      [userId]
    );
    const existingAssetsRes = await client.query(
      `SELECT id, name, asset_type as "assetType" FROM assets WHERE user_id = $1`,
      [userId]
    );
    const existingLiabilitiesRes = await client.query(
      `SELECT id, name, type FROM liabilities WHERE user_id = $1`,
      [userId]
    );
    const existingInvAccountsRes = await client.query(
      `SELECT id, name, platform FROM investment_accounts WHERE user_id = $1`,
      [userId]
    );
    const existingInstrumentsRes = await client.query(
      `SELECT id, name, symbol, instrument_type as "instrumentType", isin FROM investment_instruments WHERE user_id = $1`,
      [userId]
    );
    const existingHistRes = await client.query(
      `SELECT h.instrument_id, h.old_value, h.new_value, inst.instrument_type as "instrumentType"
       FROM instrument_identifier_history h
       JOIN investment_instruments inst ON inst.id = h.instrument_id
       WHERE h.user_id = $1 AND h.identifier_type = 'SYMBOL'`,
      [userId]
    );
    const existingTransactionsRes = await client.query(
      `SELECT t.id, t.external_id as "externalId", a.name as "accountName", t.type, t.amount::text as "amount",
              t.transaction_date as "transactionDate", t.description
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       WHERE t.user_id = $1 AND t.investment_transaction_id IS NULL`,
      [userId]
    );
    const existingInvTransactionsRes = await client.query(
      `SELECT it.id, it.external_id as "externalId", ia.name as "investmentAccountName", i.symbol as "instrumentSymbol",
              it.transaction_type as "transactionType", it.transaction_date as "transactionDate",
              it.quantity::text as "quantity", it.net_amount::text as "netAmount"
       FROM investment_transactions it
       JOIN investment_accounts ia ON ia.id = it.investment_account_id
       JOIN investment_instruments i ON i.id = it.instrument_id
       WHERE it.user_id = $1`,
      [userId]
    );
    const existingSipsRes = await client.query(
      `SELECT sp.id, ia.name as "investmentAccountName", i.symbol as "instrumentSymbol",
              sp.amount::text as "amount", sp.frequency
       FROM sip_plans sp
       JOIN investment_accounts ia ON ia.id = sp.investment_account_id
       JOIN investment_instruments i ON i.id = sp.instrument_id
       WHERE sp.user_id = $1`,
      [userId]
    );
    const existingGoalsRes = await client.query(
      `SELECT id, name, target_amount::text as "targetAmount", target_date as "targetDate"
       FROM investment_goals
       WHERE user_id = $1`,
      [userId]
    );
    const existingMarketPricesRes = await client.query(
      `SELECT i.symbol, i.instrument_type as "instrumentType", mp.price_timestamp as "priceTimestamp"
       FROM market_prices mp
       JOIN investment_instruments i ON i.id = mp.instrument_id
       WHERE i.user_id = $1`,
      [userId]
    );

    // Build lookup maps for duplicate checking and account resolution
    const userAccountNames = new Set<string>(
      existingAccountsRes.rows.map((a: any) => a.name.trim().toLowerCase())
    );
    const userAccountIdToName = new Map<string, string>(
      existingAccountsRes.rows.map((a: any) => [a.id.trim().toLowerCase(), a.name.trim()])
    );

    const userInvAccountNames = new Set<string>(
      existingInvAccountsRes.rows.map((ia: any) => ia.name.trim().toLowerCase())
    );
    const userInvAccountIdToName = new Map<string, string>(
      existingInvAccountsRes.rows.map((ia: any) => [ia.id.trim().toLowerCase(), ia.name.trim()])
    );

    const existingAccountNames = new Set(userAccountNames);
    const existingCategoryMap = new Set(
      existingCategoriesRes.rows.map((c: any) => `${c.name.trim().toLowerCase()}::${c.type}`)
    );
    const existingAssetNames = new Set(
      existingAssetsRes.rows.map((a: any) => a.name.trim().toLowerCase())
    );
    const existingLiabilityNames = new Set(
      existingLiabilitiesRes.rows.map((l: any) => l.name.trim().toLowerCase())
    );
    const existingInvAccountNames = new Set(userInvAccountNames);
    const existingInstrumentSymbols = new Set(
      existingInstrumentsRes.rows.map((i: any) =>
        `${(i.symbol || '').trim().toUpperCase()}::${i.instrumentType}`
      )
    );
    for (const h of existingHistRes.rows) {
      if (h.old_value) {
        existingInstrumentSymbols.add(`${h.old_value.trim().toUpperCase()}::${h.instrumentType}`);
      }
      if (h.new_value) {
        existingInstrumentSymbols.add(`${h.new_value.trim().toUpperCase()}::${h.instrumentType}`);
      }
    }

    // External ID sets (stable duplicate tracking)
    const existingTxExternalIds = new Set<string>();
    for (const t of existingTransactionsRes.rows) {
      if (t.externalId) existingTxExternalIds.add(t.externalId.trim());
      existingTxExternalIds.add(t.id);
      existingTxExternalIds.add('tx-ext-' + t.id.replace(/-/g, ''));
    }

    const existingInvTxExternalIds = new Set<string>();
    for (const it of existingInvTransactionsRes.rows) {
      if (it.externalId) existingInvTxExternalIds.add(it.externalId.trim());
      existingInvTxExternalIds.add(it.id);
      existingInvTxExternalIds.add('inv-ext-' + it.id.replace(/-/g, ''));
    }

    const existingTxFingerprints = new Set(
      existingTransactionsRes.rows.map((t: any) =>
        `${t.accountName.toLowerCase()}::${t.type}::${new Decimal(t.amount).toFixed(2)}::${new Date(t.transactionDate).toISOString().split('T')[0]}::${(t.description || '').trim().toLowerCase()}`
      )
    );
    const existingInvTxFingerprints = new Set(
      existingInvTransactionsRes.rows.map((it: any) =>
        `${it.investmentAccountName.toLowerCase()}::${it.instrumentSymbol.toUpperCase()}::${it.transactionType}::${new Date(it.transactionDate).toISOString().split('T')[0]}::${new Decimal(it.quantity || '0').toFixed(4)}::${new Decimal(it.netAmount || '0').toFixed(2)}`
      )
    );
    const existingSipFingerprints = new Set(
      existingSipsRes.rows.map((sp: any) =>
        `${sp.investmentAccountName.toLowerCase()}::${sp.instrumentSymbol.toUpperCase()}::${new Decimal(sp.amount).toFixed(2)}::${sp.frequency}`
      )
    );
    const existingGoalFingerprints = new Set(
      existingGoalsRes.rows.map((g: any) =>
        `${g.name.trim().toLowerCase()}::${new Decimal(g.targetAmount).toFixed(2)}`
      )
    );

    const existingMarketPriceKeys = new Set(
      existingMarketPricesRes.rows.map(
        (mp: any) =>
          `${(mp.symbol || '').trim().toUpperCase()}::${mp.instrumentType}::${new Date(mp.priceTimestamp).toISOString()}`
      )
    );

    // Track newly planned entities to resolve forward references inside the same import bundle
    const plannedAccounts = new Set<string>(existingAccountNames);
    const plannedCategories = new Set<string>(existingCategoryMap);
    const plannedInvAccounts = new Set<string>(existingInvAccountNames);
    const plannedInstruments = new Set<string>(existingInstrumentSymbols);

    const issues: ImportValidationIssue[] = [];
    const items: ImportPreviewItem[] = [];

    const entityCounts: Record<
      string,
      { total: number; toCreate: number; toSkip: number; errors: number }
    > = {
      accounts: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      categories: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      assets: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      liabilities: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      investmentAccounts: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      investmentInstruments: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      marketPrices: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      transactions: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      investmentTransactions: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      sipPlans: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
      investmentGoals: { total: 0, toCreate: 0, toSkip: 0, errors: 0 },
    };

    // 1. Validate Accounts
    if (payload.accounts && Array.isArray(payload.accounts)) {
      entityCounts.accounts.total = payload.accounts.length;
      for (let idx = 0; idx < payload.accounts.length; idx++) {
        const acc = payload.accounts[idx];
        const accNameNorm = (acc.name || '').trim().toLowerCase();

        if (!acc.name || !acc.name.trim()) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Account',
            field: 'name',
            message: 'Account name is required',
          });
          entityCounts.accounts.errors++;
          continue;
        }

        try {
          const dec = new Decimal(acc.openingBalance || '0');
          if (dec.isNegative()) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Account',
              identifier: acc.name,
              field: 'openingBalance',
              message: 'Opening balance cannot be negative',
            });
            entityCounts.accounts.errors++;
            continue;
          }
        } catch {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Account',
            identifier: acc.name,
            field: 'openingBalance',
            message: 'Invalid numerical opening balance',
          });
          entityCounts.accounts.errors++;
          continue;
        }

        if (existingAccountNames.has(accNameNorm)) {
          items.push({
            entity: 'Account',
            identifier: acc.name,
            action: 'SKIP',
            summary: `Account "${acc.name}" already exists.`,
            duplicateReason: 'An account with this name already exists in your portfolio.',
            details: acc,
          });
          entityCounts.accounts.toSkip++;
        } else {
          plannedAccounts.add(accNameNorm);
          items.push({
            entity: 'Account',
            identifier: acc.name,
            action: 'CREATE',
            summary: `Create new account "${acc.name}" (${acc.type || 'BANK'})`,
            details: acc,
          });
          entityCounts.accounts.toCreate++;
        }
      }
    }

    // 2. Validate Categories
    if (payload.categories && Array.isArray(payload.categories)) {
      entityCounts.categories.total = payload.categories.length;
      for (let idx = 0; idx < payload.categories.length; idx++) {
        const cat = payload.categories[idx];
        const catNameNorm = (cat.name || '').trim().toLowerCase();
        const catType = (cat.type || 'EXPENSE').toUpperCase();

        if (!cat.name || !cat.name.trim()) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Category',
            field: 'name',
            message: 'Category name is required',
          });
          entityCounts.categories.errors++;
          continue;
        }

        const catKey = `${catNameNorm}::${catType}`;
        if (existingCategoryMap.has(catKey)) {
          items.push({
            entity: 'Category',
            identifier: cat.name,
            action: 'SKIP',
            summary: `Category "${cat.name}" (${catType}) already exists.`,
            duplicateReason: 'A category with this name and type already exists.',
            details: cat,
          });
          entityCounts.categories.toSkip++;
        } else {
          plannedCategories.add(catKey);
          items.push({
            entity: 'Category',
            identifier: cat.name,
            action: 'CREATE',
            summary: `Create custom category "${cat.name}" (${catType})`,
            details: cat,
          });
          entityCounts.categories.toCreate++;
        }
      }
    }

    // 3. Validate Investment Accounts
    if (payload.investmentAccounts && Array.isArray(payload.investmentAccounts)) {
      entityCounts.investmentAccounts.total = payload.investmentAccounts.length;
      for (let idx = 0; idx < payload.investmentAccounts.length; idx++) {
        const invAcc = payload.investmentAccounts[idx];
        const nameNorm = (invAcc.name || '').trim().toLowerCase();

        if (!invAcc.name || !invAcc.name.trim()) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Account',
            field: 'name',
            message: 'Investment account name is required',
          });
          entityCounts.investmentAccounts.errors++;
          continue;
        }

        if (existingInvAccountNames.has(nameNorm)) {
          items.push({
            entity: 'Investment Account',
            identifier: invAcc.name,
            action: 'SKIP',
            summary: `Investment account "${invAcc.name}" already exists.`,
            duplicateReason: 'An investment account with this name already exists.',
            details: invAcc,
          });
          entityCounts.investmentAccounts.toSkip++;
        } else {
          plannedInvAccounts.add(nameNorm);
          items.push({
            entity: 'Investment Account',
            identifier: invAcc.name,
            action: 'CREATE',
            summary: `Create investment account "${invAcc.name}" (${invAcc.platform || 'Broker'})`,
            details: invAcc,
          });
          entityCounts.investmentAccounts.toCreate++;
        }
      }
    }

    // 4. Validate Investment Instruments
    if (payload.investmentInstruments && Array.isArray(payload.investmentInstruments)) {
      entityCounts.investmentInstruments.total = payload.investmentInstruments.length;
      for (let idx = 0; idx < payload.investmentInstruments.length; idx++) {
        const inst = payload.investmentInstruments[idx];
        const sym = (inst.symbol || '').trim().toUpperCase();
        const type = (inst.instrumentType || 'STOCK').toUpperCase();
        const key = `${sym}::${type}`;

        if (!inst.symbol || !inst.name) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Instrument',
            field: 'symbol',
            message: 'Instrument symbol and name are required',
          });
          entityCounts.investmentInstruments.errors++;
          continue;
        }

        if (existingInstrumentSymbols.has(key)) {
          items.push({
            entity: 'Investment Instrument',
            identifier: inst.symbol,
            action: 'SKIP',
            summary: `Instrument ${inst.symbol} (${inst.name}) already exists.`,
            duplicateReason: 'An instrument with this symbol and type already exists.',
            details: inst,
          });
          entityCounts.investmentInstruments.toSkip++;
        } else {
          plannedInstruments.add(key);
          items.push({
            entity: 'Investment Instrument',
            identifier: inst.symbol,
            action: 'CREATE',
            summary: `Create instrument ${inst.symbol} - ${inst.name} (${type})`,
            details: inst,
          });
          entityCounts.investmentInstruments.toCreate++;
        }
      }
    }

    // 4b. Validate Market Prices
    if (payload.marketPrices && Array.isArray(payload.marketPrices)) {
      entityCounts.marketPrices.total = payload.marketPrices.length;
      for (let idx = 0; idx < payload.marketPrices.length; idx++) {
        const mp = payload.marketPrices[idx];
        const sym = (mp.instrumentSymbol || '').trim().toUpperCase();
        const type = (mp.instrumentType || 'STOCK').trim().toUpperCase();
        const instKey = `${sym}::${type}`;

        if (!sym) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Market Price',
            field: 'instrumentSymbol',
            message: 'Instrument symbol is required for market price import',
          });
          entityCounts.marketPrices.errors++;
          continue;
        }

        if (!plannedInstruments.has(instKey)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Market Price',
            identifier: sym,
            field: 'instrumentSymbol',
            message: `Referenced instrument "${sym}" (${type}) does not exist and is not included in this import`,
          });
          entityCounts.marketPrices.errors++;
          continue;
        }

        if (!isValidPrice(mp.price)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Market Price',
            identifier: sym,
            field: 'price',
            message: 'Market price must be a valid positive number greater than zero',
          });
          entityCounts.marketPrices.errors++;
          continue;
        }

        const parsedTs = new Date(mp.priceTimestamp);
        if (!mp.priceTimestamp || isNaN(parsedTs.getTime())) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Market Price',
            identifier: sym,
            field: 'priceTimestamp',
            message: 'Invalid market price timestamp',
          });
          entityCounts.marketPrices.errors++;
          continue;
        }

        let normalizedSource: string;
        try {
          normalizedSource = normalizeAndValidatePriceSource(mp.source, 'IMPORT');
        } catch (srcErr: any) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Market Price',
            identifier: sym,
            field: 'source',
            message: srcErr.message || 'Unsupported market price source',
          });
          entityCounts.marketPrices.errors++;
          continue;
        }

        const tsIso = parsedTs.toISOString();
        const mpKey = `${sym}::${type}::${tsIso}`;
        if (existingMarketPriceKeys.has(mpKey)) {
          items.push({
            entity: 'Market Price',
            identifier: `${sym} @ ${tsIso}`,
            action: 'SKIP',
            summary: `Market price for ${sym} at ${tsIso} already exists.`,
            duplicateReason: 'A market price observation with this instrument and timestamp already exists.',
            details: mp,
          });
          entityCounts.marketPrices.toSkip++;
        } else {
          existingMarketPriceKeys.add(mpKey);
          items.push({
            entity: 'Market Price',
            identifier: `${sym} @ ${tsIso}`,
            action: 'CREATE',
            summary: `Import market price ${mp.price} (${normalizedSource}) for ${sym} at ${tsIso}`,
            details: { ...mp, source: normalizedSource },
          });
          entityCounts.marketPrices.toCreate++;
        }
      }
    }

    // 5. Validate Assets
    if (payload.assets && Array.isArray(payload.assets)) {
      entityCounts.assets.total = payload.assets.length;
      for (let idx = 0; idx < payload.assets.length; idx++) {
        const asset = payload.assets[idx];
        const nameNorm = (asset.name || '').trim().toLowerCase();

        if (!asset.name || !asset.name.trim()) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Asset',
            field: 'name',
            message: 'Asset name is required',
          });
          entityCounts.assets.errors++;
          continue;
        }

        if (existingAssetNames.has(nameNorm)) {
          items.push({
            entity: 'Asset',
            identifier: asset.name,
            action: 'SKIP',
            summary: `Asset "${asset.name}" already exists.`,
            duplicateReason: 'An asset with this name already exists in your records.',
            details: asset,
          });
          entityCounts.assets.toSkip++;
        } else {
          items.push({
            entity: 'Asset',
            identifier: asset.name,
            action: 'CREATE',
            summary: `Create asset "${asset.name}" (${asset.assetType})`,
            details: asset,
          });
          entityCounts.assets.toCreate++;
        }
      }
    }

    // 6. Validate Liabilities
    if (payload.liabilities && Array.isArray(payload.liabilities)) {
      entityCounts.liabilities.total = payload.liabilities.length;
      for (let idx = 0; idx < payload.liabilities.length; idx++) {
        const liab = payload.liabilities[idx];
        const nameNorm = (liab.name || '').trim().toLowerCase();

        if (!liab.name || !liab.name.trim()) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Liability',
            field: 'name',
            message: 'Liability name is required',
          });
          entityCounts.liabilities.errors++;
          continue;
        }

        if (liab.type === 'CREDIT_CARD') {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Liability',
            identifier: liab.name,
            field: 'type',
            message: 'Credit cards must be tracked as accounts, not liabilities.',
          });
          entityCounts.liabilities.errors++;
          continue;
        }

        if (existingLiabilityNames.has(nameNorm)) {
          items.push({
            entity: 'Liability',
            identifier: liab.name,
            action: 'SKIP',
            summary: `Liability "${liab.name}" already exists.`,
            duplicateReason: 'A liability with this name already exists in your records.',
            details: liab,
          });
          entityCounts.liabilities.toSkip++;
        } else {
          items.push({
            entity: 'Liability',
            identifier: liab.name,
            action: 'CREATE',
            summary: `Create liability "${liab.name}" (${liab.type})`,
            details: liab,
          });
          entityCounts.liabilities.toCreate++;
        }
      }
    }

    // 7. Validate Transactions
    if (payload.transactions && Array.isArray(payload.transactions)) {
      entityCounts.transactions.total = payload.transactions.length;
      for (let idx = 0; idx < payload.transactions.length; idx++) {
        const tx = payload.transactions[idx];
        const accNameNorm = (tx.accountName || '').trim().toLowerCase();
        const destAccNameNorm = (tx.destinationAccountName || '').trim().toLowerCase();
        const type = (tx.type || 'EXPENSE').toUpperCase();

        if (!['INCOME', 'EXPENSE', 'TRANSFER'].includes(type)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Transaction',
            field: 'type',
            message: `Invalid transaction type "${tx.type}". Must be INCOME, EXPENSE, or TRANSFER.`,
          });
          entityCounts.transactions.errors++;
          continue;
        }

        let decAmount: Decimal;
        try {
          decAmount = new Decimal(tx.amount);
          if (decAmount.lte(0)) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Transaction',
              field: 'amount',
              message: 'Transaction amount must be strictly greater than 0',
            });
            entityCounts.transactions.errors++;
            continue;
          }
        } catch {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Transaction',
            field: 'amount',
            message: 'Invalid numerical amount',
          });
          entityCounts.transactions.errors++;
          continue;
        }

        const dateObj = new Date(tx.transactionDate);
        if (isNaN(dateObj.getTime())) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Transaction',
            field: 'transactionDate',
            message: `Invalid transaction date "${tx.transactionDate}"`,
          });
          entityCounts.transactions.errors++;
          continue;
        }

        const rawAccRef = (tx.accountName || '').trim();
        const accRefNorm = rawAccRef.toLowerCase();

        let resolvedAccountName: string | null = null;
        if (accRefNorm) {
          if (userAccountNames.has(accRefNorm)) {
            resolvedAccountName = rawAccRef;
          } else if (userAccountIdToName.has(accRefNorm)) {
            resolvedAccountName = userAccountIdToName.get(accRefNorm)!;
            tx.accountName = resolvedAccountName;
          } else if (format !== 'CSV_TRANSACTIONS' && plannedAccounts.has(accRefNorm)) {
            resolvedAccountName = rawAccRef;
          }
        }

        if (!resolvedAccountName) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Transaction',
            field: 'account',
            message: `Referenced account "${rawAccRef}" does not exist and is not included in import.`,
          });
          entityCounts.transactions.errors++;
          continue;
        }

        if (type === 'TRANSFER') {
          const rawDestRef = (tx.destinationAccountName || '').trim();
          const destRefNorm = rawDestRef.toLowerCase();

          if (!destRefNorm) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Transaction',
              field: 'destinationAccount',
              message: 'Transfers require a destination account.',
            });
            entityCounts.transactions.errors++;
            continue;
          }

          let resolvedDestName: string | null = null;
          if (userAccountNames.has(destRefNorm)) {
            resolvedDestName = rawDestRef;
          } else if (userAccountIdToName.has(destRefNorm)) {
            resolvedDestName = userAccountIdToName.get(destRefNorm)!;
            tx.destinationAccountName = resolvedDestName;
          } else if (format !== 'CSV_TRANSACTIONS' && plannedAccounts.has(destRefNorm)) {
            resolvedDestName = rawDestRef;
          }

          if (!resolvedDestName) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Transaction',
              field: 'destinationAccount',
              message: `Referenced destination account "${rawDestRef}" does not exist and is not included in import.`,
            });
            entityCounts.transactions.errors++;
            continue;
          }

          if (resolvedDestName.toLowerCase() === resolvedAccountName.toLowerCase()) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Transaction',
              field: 'destinationAccount',
              message: 'Transfer source and destination accounts must be distinct.',
            });
            entityCounts.transactions.errors++;
            continue;
          }
        }

        const dateIsoStr = dateObj.toISOString().split('T')[0];
        const incomingExtId = getValidExternalId(tx.externalId, tx.exportId);
        const fp = `${resolvedAccountName.toLowerCase()}::${type}::${decAmount.toFixed(2)}::${dateIsoStr}::${(tx.description || '').trim().toLowerCase()}`;

        if (incomingExtId) {
          // Primary Identity: externalId
          if (existingTxExternalIds.has(incomingExtId)) {
            items.push({
              entity: 'Transaction',
              identifier: incomingExtId,
              action: 'SKIP',
              summary: `Skip duplicate ${type} of ${tx.amount} on ${dateIsoStr} (${tx.description || 'No description'})`,
              duplicateReason: `Transaction with external ID "${incomingExtId}" already exists.`,
              details: tx,
            });
            entityCounts.transactions.toSkip++;
          } else {
            existingTxExternalIds.add(incomingExtId);
            items.push({
              entity: 'Transaction',
              identifier: incomingExtId,
              action: 'CREATE',
              summary: `Record ${type} of ${tx.amount} on ${dateIsoStr} (${resolvedAccountName})`,
              details: tx,
            });
            entityCounts.transactions.toCreate++;
          }
        } else {
          // Conservative Fallback: legacy fingerprint (only when no externalId exists)
          if (existingTxFingerprints.has(fp)) {
            items.push({
              entity: 'Transaction',
              identifier: `${tx.transactionDate} - ${tx.amount}`,
              action: 'SKIP',
              summary: `Skip duplicate ${type} of ${tx.amount} on ${dateIsoStr} (${tx.description || 'No description'})`,
              duplicateReason: 'Identical transaction already exists in the ledger.',
              details: tx,
            });
            entityCounts.transactions.toSkip++;
          } else {
            existingTxFingerprints.add(fp); // deduplicate within same import file
            items.push({
              entity: 'Transaction',
              identifier: `${tx.transactionDate} - ${tx.amount}`,
              action: 'CREATE',
              summary: `Record ${type} of ${tx.amount} on ${dateIsoStr} (${resolvedAccountName})`,
              details: tx,
            });
            entityCounts.transactions.toCreate++;
          }
        }
      }
    }

    // 8. Validate Investment Transactions
    if (payload.investmentTransactions && Array.isArray(payload.investmentTransactions)) {
      entityCounts.investmentTransactions.total = payload.investmentTransactions.length;
      for (let idx = 0; idx < payload.investmentTransactions.length; idx++) {
        const it = payload.investmentTransactions[idx];
        const sym = (it.instrumentSymbol || '').trim().toUpperCase();
        const instType = (it.instrumentType || 'STOCK').toUpperCase();
        const instKey = `${sym}::${instType}`;
        const type = (it.transactionType || 'BUY').toUpperCase();

        if (!['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION'].includes(type)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Transaction',
            field: 'transactionType',
            message: `Unsupported investment trade type "${it.transactionType}"`,
          });
          entityCounts.investmentTransactions.errors++;
          continue;
        }

        const rawInvAccRef = (it.investmentAccountName || '').trim();
        const invAccRefNorm = rawInvAccRef.toLowerCase();

        let resolvedInvAccName: string | null = null;
        if (invAccRefNorm) {
          if (userInvAccountNames.has(invAccRefNorm)) {
            resolvedInvAccName = rawInvAccRef;
          } else if (userInvAccountIdToName.has(invAccRefNorm)) {
            resolvedInvAccName = userInvAccountIdToName.get(invAccRefNorm)!;
            it.investmentAccountName = resolvedInvAccName;
          } else if (format !== 'CSV_INVESTMENTS' && plannedInvAccounts.has(invAccRefNorm)) {
            resolvedInvAccName = rawInvAccRef;
          }
        }

        if (!resolvedInvAccName) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Transaction',
            field: 'investmentAccount',
            message: `Referenced investment account "${rawInvAccRef}" does not exist and is not included in import.`,
          });
          entityCounts.investmentTransactions.errors++;
          continue;
        }

        if (!plannedInstruments.has(instKey)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Transaction',
            field: 'instrumentSymbol',
            message: `Instrument "${it.instrumentSymbol}" (${instType}) does not exist.`,
          });
          entityCounts.investmentTransactions.errors++;
          continue;
        }

        let resolvedSrcBankName: string | null = null;
        if (it.sourceBankName) {
          const rawSrcBank = (it.sourceBankName || '').trim();
          const srcBankNorm = rawSrcBank.toLowerCase();

          if (userAccountNames.has(srcBankNorm)) {
            resolvedSrcBankName = rawSrcBank;
          } else if (userAccountIdToName.has(srcBankNorm)) {
            resolvedSrcBankName = userAccountIdToName.get(srcBankNorm)!;
            it.sourceBankName = resolvedSrcBankName;
          } else if (format !== 'CSV_INVESTMENTS' && plannedAccounts.has(srcBankNorm)) {
            resolvedSrcBankName = rawSrcBank;
          }

          if (!resolvedSrcBankName) {
            issues.push({
              level: 'ERROR',
              row: idx + 1,
              entity: 'Investment Transaction',
              field: 'sourceAccount',
              message: `Referenced source bank account "${rawSrcBank}" does not exist and is not included in import.`,
            });
            entityCounts.investmentTransactions.errors++;
            continue;
          }
        }

        const dateObj = new Date(it.transactionDate);
        if (isNaN(dateObj.getTime())) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Transaction',
            field: 'transactionDate',
            message: `Invalid investment transaction date "${it.transactionDate}"`,
          });
          entityCounts.investmentTransactions.errors++;
          continue;
        }

        const dateIso = dateObj.toISOString().split('T')[0];
        const qtyStr = it.quantity ? new Decimal(it.quantity).toFixed(4) : '0.0000';
        const netStr = it.netAmount
          ? new Decimal(it.netAmount).toFixed(2)
          : it.grossAmount
            ? new Decimal(it.grossAmount).toFixed(2)
            : '0.00';
        const fp = `${resolvedInvAccName.toLowerCase()}::${sym}::${type}::${dateIso}::${qtyStr}::${netStr}`;
        const incomingExtId = getValidExternalId(it.externalId, it.exportId);

        if (incomingExtId) {
          // Primary Identity: externalId
          if (existingInvTxExternalIds.has(incomingExtId)) {
            items.push({
              entity: 'Investment Transaction',
              identifier: incomingExtId,
              action: 'SKIP',
              summary: `Skip duplicate ${type} of ${sym} on ${dateIso}`,
              duplicateReason: `Investment transaction with external ID "${incomingExtId}" already exists.`,
              details: it,
            });
            entityCounts.investmentTransactions.toSkip++;
          } else {
            existingInvTxExternalIds.add(incomingExtId);
            items.push({
              entity: 'Investment Transaction',
              identifier: incomingExtId,
              action: 'CREATE',
              summary: `Record ${type} of ${qtyStr} ${sym} on ${dateIso}`,
              details: it,
            });
            entityCounts.investmentTransactions.toCreate++;
          }
        } else {
          // Conservative Fallback: legacy fingerprint (only when no externalId exists)
          if (existingInvTxFingerprints.has(fp)) {
            items.push({
              entity: 'Investment Transaction',
              identifier: `${it.transactionDate} - ${it.transactionType} ${sym}`,
              action: 'SKIP',
              summary: `Skip duplicate ${type} of ${sym} on ${dateIso}`,
              duplicateReason: 'Identical investment trade already exists in portfolio records.',
              details: it,
            });
            entityCounts.investmentTransactions.toSkip++;
          } else {
            existingInvTxFingerprints.add(fp);
            items.push({
              entity: 'Investment Transaction',
              identifier: `${it.transactionDate} - ${it.transactionType} ${sym}`,
              action: 'CREATE',
              summary: `Record ${type} of ${qtyStr} ${sym} on ${dateIso}`,
              details: it,
            });
            entityCounts.investmentTransactions.toCreate++;
          }
        }
      }
    }

    // 9. Validate SIP Plans
    if (payload.sipPlans && Array.isArray(payload.sipPlans)) {
      entityCounts.sipPlans.total = payload.sipPlans.length;
      for (let idx = 0; idx < payload.sipPlans.length; idx++) {
        const sip = payload.sipPlans[idx];
        const invAccName = (sip.investmentAccountName || '').trim().toLowerCase();
        const sym = (sip.instrumentSymbol || '').trim().toUpperCase();
        const instType = (sip.instrumentType || 'STOCK').toUpperCase();
        const instKey = `${sym}::${instType}`;
        const srcBank = (sip.sourceBankName || '').trim().toLowerCase();

        if (!plannedInvAccounts.has(invAccName)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'SIP Plan',
            field: 'investmentAccountName',
            message: `SIP target investment account "${sip.investmentAccountName}" does not exist.`,
          });
          entityCounts.sipPlans.errors++;
          continue;
        }

        if (!plannedInstruments.has(instKey)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'SIP Plan',
            field: 'instrumentSymbol',
            message: `SIP target instrument "${sip.instrumentSymbol}" does not exist.`,
          });
          entityCounts.sipPlans.errors++;
          continue;
        }

        if (!plannedAccounts.has(srcBank)) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'SIP Plan',
            field: 'sourceBankName',
            message: `SIP funding source account "${sip.sourceBankName}" does not exist.`,
          });
          entityCounts.sipPlans.errors++;
          continue;
        }

        const fp = `${invAccName}::${sym}::${new Decimal(sip.amount || '0').toFixed(2)}::${sip.frequency || 'MONTHLY'}`;
        if (existingSipFingerprints.has(fp)) {
          items.push({
            entity: 'SIP Plan',
            identifier: `${sip.instrumentSymbol} SIP`,
            action: 'SKIP',
            summary: `SIP for ${sip.instrumentSymbol} (${sip.frequency}) already exists.`,
            duplicateReason: 'An identical recurring SIP instruction is already active.',
            details: sip,
          });
          entityCounts.sipPlans.toSkip++;
        } else {
          existingSipFingerprints.add(fp);
          items.push({
            entity: 'SIP Plan',
            identifier: `${sip.instrumentSymbol} SIP`,
            action: 'CREATE',
            summary: `Create ${sip.frequency} SIP of ${sip.amount} for ${sip.instrumentSymbol}`,
            details: sip,
          });
          entityCounts.sipPlans.toCreate++;
        }
      }
    }

    // 10. Validate Investment Goals
    if (payload.investmentGoals && Array.isArray(payload.investmentGoals)) {
      entityCounts.investmentGoals.total = payload.investmentGoals.length;
      for (let idx = 0; idx < payload.investmentGoals.length; idx++) {
        const goal = payload.investmentGoals[idx];
        const name = (goal.name || '').trim();
        if (!name) {
          issues.push({
            level: 'ERROR',
            row: idx + 1,
            entity: 'Investment Goal',
            field: 'name',
            message: 'Goal name is required',
          });
          entityCounts.investmentGoals.errors++;
          continue;
        }

        const fp = `${name.toLowerCase()}::${new Decimal(goal.targetAmount || '0').toFixed(2)}`;
        if (existingGoalFingerprints.has(fp)) {
          items.push({
            entity: 'Investment Goal',
            identifier: goal.name,
            action: 'SKIP',
            summary: `Goal "${goal.name}" already exists.`,
            duplicateReason: 'An identical investment goal already exists.',
            details: goal,
          });
          entityCounts.investmentGoals.toSkip++;
        } else {
          existingGoalFingerprints.add(fp);
          items.push({
            entity: 'Investment Goal',
            identifier: goal.name,
            action: 'CREATE',
            summary: `Create goal "${goal.name}" (Target: ${goal.targetAmount})`,
            details: goal,
          });
          entityCounts.investmentGoals.toCreate++;
        }
      }
    }

    // Summary calculations
    let totalToCreate = 0;
    let totalToSkip = 0;
    let totalErrors = 0;
    let totalRecords = 0;

    for (const counts of Object.values(entityCounts)) {
      totalToCreate += counts.toCreate;
      totalToSkip += counts.toSkip;
      totalErrors += counts.errors;
      totalRecords += counts.total;
    }

    const previewId = `preview-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

    const result: ImportPreviewResult = {
      previewId,
      format,
      summary: {
        totalRecords,
        toCreate: totalToCreate,
        toSkip: totalToSkip,
        errorCount: totalErrors,
        warningCount: issues.filter((i) => i.level === 'WARNING').length,
      },
      entityCounts,
      issues,
      items,
      canCommit: totalErrors === 0 && totalToCreate > 0,
    };

    // Save in cache
    const payloadHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');

    previewCache.set(previewId, {
      id: previewId,
      userId,
      payload,
      payloadHash,
      previewResult: result,
      timestamp: Date.now(),
      committed: false,
    });

    return result;
  }

  /**
   * Commit imported data atomically within a single database transaction.
   * A valid previewId is required before import can be committed.
   * Direct payload submissions are forbidden.
   * Zero partial writes. Rollback completely on any failure.
   */
  static async commitImport(
    userId: string,
    input:
      | {
          previewId: string;
          skipDuplicates?: boolean;
        }
      | string
  ): Promise<ImportCommitResult> {
    const rawPreviewId =
      typeof input === 'string'
        ? input
        : input && typeof input === 'object'
        ? input.previewId
        : '';

    if (!rawPreviewId || typeof rawPreviewId !== 'string' || !rawPreviewId.trim()) {
      throw new Error('A valid previewId is required before import can be committed.');
    }

    const previewId = rawPreviewId.trim();
    const cached = previewCache.get(previewId);
    if (!cached) {
      throw new Error('Import preview session has expired or is invalid. Please preview your file again.');
    }

    // Ownership: The preview belongs to the authenticated user.
    if (cached.userId !== userId) {
      throw new Error('Unauthorized import session: preview belongs to a different user.');
    }

    // Expiration: Expired previews cannot be committed (15 mins TTL)
    if (Date.now() - cached.timestamp > 15 * 60 * 1000) {
      previewCache.delete(previewId);
      throw new Error('Import preview session has expired. Please preview your file again.');
    }

    // Consumption: A successfully committed preview cannot be committed again.
    if (cached.committed) {
      throw new Error('This preview has already been committed.');
    }

    // Integrity: Server-side preview payload is authoritative.
    const currentHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(cached.payload))
      .digest('hex');
    if (cached.payloadHash && cached.payloadHash !== currentHash) {
      throw new Error('Import preview data integrity check failed: payload was tampered with.');
    }

    const payload = cached.payload;

    // Re-verify preview to establish strict action plans
    const preview = await this.buildValidationPreview(userId, payload, 'JSON');
    if (!preview.canCommit && preview.summary.errorCount > 0) {
      throw new Error(
        `Import cannot be committed due to ${preview.summary.errorCount} validation errors.`
      );
    }

    const summary: ImportCommitSummary = {
      accounts: 0,
      categories: 0,
      assets: 0,
      liabilities: 0,
      investmentAccounts: 0,
      investmentInstruments: 0,
      marketPrices: 0,
      transactions: 0,
      investmentTransactions: 0,
      sipPlans: 0,
      investmentGoals: 0,
    };

    // ATOMIC TRANSACTION COMMIT
    await executeTransaction(async (txClient) => {
      // Identity Maps: Map name and exportId to actual database UUIDs
      const accountIdByName = new Map<string, string>();
      const categoryIdByNameType = new Map<string, string>();
      const invAccountIdByName = new Map<string, string>();
      const instrumentIdBySymbol = new Map<string, string>();

      // Pre-fill with existing database entities
      const exAccs = await txClient.query(`SELECT id, name FROM accounts WHERE user_id = $1`, [
        userId,
      ]);
      for (const a of exAccs.rows) {
        accountIdByName.set(a.name.trim().toLowerCase(), a.id);
        accountIdByName.set(a.id.trim().toLowerCase(), a.id);
      }

      const exCats = await txClient.query(
        `SELECT id, name, type FROM categories WHERE user_id = $1 OR is_system = TRUE`,
        [userId]
      );
      for (const c of exCats.rows) {
        categoryIdByNameType.set(`${c.name.trim().toLowerCase()}::${c.type}`, c.id);
      }

      const exInvAccs = await txClient.query(
        `SELECT id, name FROM investment_accounts WHERE user_id = $1`,
        [userId]
      );
      for (const ia of exInvAccs.rows) {
        invAccountIdByName.set(ia.name.trim().toLowerCase(), ia.id);
        invAccountIdByName.set(ia.id.trim().toLowerCase(), ia.id);
      }

      const exInsts = await txClient.query(
        `SELECT id, symbol, instrument_type as "instrumentType" FROM investment_instruments WHERE user_id = $1`,
        [userId]
      );
      for (const inst of exInsts.rows) {
        if (inst.symbol) {
          instrumentIdBySymbol.set(`${inst.symbol.toUpperCase()}::${inst.instrumentType}`, inst.id);
        }
      }

      const histInsts = await txClient.query(
        `SELECT h.instrument_id as id, h.old_value, h.new_value, inst.instrument_type as "instrumentType"
         FROM instrument_identifier_history h
         JOIN investment_instruments inst ON inst.id = h.instrument_id
         WHERE h.user_id = $1 AND h.identifier_type = 'SYMBOL'`,
        [userId]
      );
      for (const h of histInsts.rows) {
        if (h.old_value) {
          const key = `${h.old_value.trim().toUpperCase()}::${h.instrumentType}`;
          if (!instrumentIdBySymbol.has(key)) {
            instrumentIdBySymbol.set(key, h.id);
          }
        }
        if (h.new_value) {
          const key = `${h.new_value.trim().toUpperCase()}::${h.instrumentType}`;
          if (!instrumentIdBySymbol.has(key)) {
            instrumentIdBySymbol.set(key, h.id);
          }
        }
      }

      // Step 1: Categories
      if (payload.categories && Array.isArray(payload.categories)) {
        for (const cat of payload.categories) {
          const key = `${cat.name.trim().toLowerCase()}::${cat.type}`;
          if (!categoryIdByNameType.has(key)) {
            const ins = await txClient.query(
              `INSERT INTO categories (id, user_id, name, type, icon, color, is_system, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, FALSE, TRUE)
               RETURNING id`,
              [userId, cat.name.trim(), cat.type, cat.icon || 'Tag', cat.color || '#6366F1']
            );
            categoryIdByNameType.set(key, ins.rows[0].id);
            summary.categories++;
          }
        }
      }

      // Step 2: Accounts (Opening Balance strictly initializes current balance)
      if (payload.accounts && Array.isArray(payload.accounts)) {
        for (const acc of payload.accounts) {
          const nameNorm = acc.name.trim().toLowerCase();
          if (!accountIdByName.has(nameNorm)) {
            const opBal = new Decimal(acc.openingBalance || '0').toFixed(2);
            const ins = await txClient.query(
              `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $5, $6, $7)
               RETURNING id`,
              [
                userId,
                acc.name.trim(),
                acc.type || 'BANK',
                acc.institution?.trim() || null,
                opBal,
                acc.currency || 'INR',
                acc.isActive !== undefined ? acc.isActive : true,
              ]
            );
            const newAccId = ins.rows[0].id;
            accountIdByName.set(nameNorm, newAccId);
            accountIdByName.set(newAccId.toLowerCase(), newAccId);
            summary.accounts++;
          }
        }
      }

      // Step 3: Assets
      if (payload.assets && Array.isArray(payload.assets)) {
        const exAssets = await txClient.query(`SELECT name FROM assets WHERE user_id = $1`, [
          userId,
        ]);
        const assetSet = new Set(exAssets.rows.map((r: any) => r.name.toLowerCase()));
        for (const asset of payload.assets) {
          if (!assetSet.has(asset.name.trim().toLowerCase())) {
            await txClient.query(
              `INSERT INTO assets (id, user_id, name, asset_type, purchase_value, current_value, purchase_date, notes, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)`,
              [
                userId,
                asset.name.trim(),
                asset.assetType || 'OTHER',
                new Decimal(asset.purchaseValue || '0').toFixed(2),
                new Decimal(asset.currentValue || '0').toFixed(2),
                asset.purchaseDate || new Date().toISOString(),
                asset.notes || null,
                asset.isActive !== undefined ? asset.isActive : true,
              ]
            );
            assetSet.add(asset.name.trim().toLowerCase());
            summary.assets++;
          }
        }
      }

      // Step 4: Liabilities
      if (payload.liabilities && Array.isArray(payload.liabilities)) {
        const exLiabs = await txClient.query(`SELECT name FROM liabilities WHERE user_id = $1`, [
          userId,
        ]);
        const liabSet = new Set(exLiabs.rows.map((r: any) => r.name.toLowerCase()));
        for (const liab of payload.liabilities) {
          if (!liabSet.has(liab.name.trim().toLowerCase())) {
            await txClient.query(
              `INSERT INTO liabilities (id, user_id, name, type, principal_amount, outstanding_amount, interest_rate, emi_amount, start_date, end_date, notes, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [
                userId,
                liab.name.trim(),
                liab.type || 'PERSONAL_LOAN',
                new Decimal(liab.principalAmount || '0').toFixed(2),
                new Decimal(liab.outstandingAmount || '0').toFixed(2),
                liab.interestRate ? new Decimal(liab.interestRate).toFixed(2) : '0.00',
                liab.emiAmount ? new Decimal(liab.emiAmount).toFixed(2) : null,
                liab.startDate || null,
                liab.endDate || null,
                liab.notes || null,
                liab.isActive !== undefined ? liab.isActive : true,
              ]
            );
            liabSet.add(liab.name.trim().toLowerCase());
            summary.liabilities++;
          }
        }
      }

      // Step 5: Investment Accounts
      if (payload.investmentAccounts && Array.isArray(payload.investmentAccounts)) {
        for (const invAcc of payload.investmentAccounts) {
          const nameNorm = invAcc.name.trim().toLowerCase();
          if (!invAccountIdByName.has(nameNorm)) {
            const ins = await txClient.query(
              `INSERT INTO investment_accounts (id, user_id, name, platform, account_type, account_identifier, currency, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)
               RETURNING id`,
              [
                userId,
                invAcc.name.trim(),
                invAcc.platform || 'Broker',
                invAcc.accountType || 'BROKER',
                invAcc.accountIdentifier || null,
                invAcc.currency || 'INR',
                invAcc.isActive !== undefined ? invAcc.isActive : true,
              ]
            );
            invAccountIdByName.set(nameNorm, ins.rows[0].id);
            summary.investmentAccounts++;
          }
        }
      }

      // Step 6: Investment Instruments
      if (payload.investmentInstruments && Array.isArray(payload.investmentInstruments)) {
        for (const inst of payload.investmentInstruments) {
          const sym = inst.symbol.trim().toUpperCase();
          const type = (inst.instrumentType || 'STOCK').toUpperCase();
          const key = `${sym}::${type}`;
          if (!instrumentIdBySymbol.has(key)) {
            const taxAssetType = inferTaxAssetType({
              instrumentType: type,
              symbol: sym,
              name: inst.name,
              assetClass: inst.assetClass,
              category: inst.category,
              taxAssetType: inst.taxAssetType,
            });
            const ins = await txClient.query(
              `INSERT INTO investment_instruments (id, user_id, name, instrument_type, symbol, isin, exchange, currency, asset_class, category, tax_asset_type, metadata, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               RETURNING id`,
              [
                userId,
                inst.name.trim(),
                type,
                sym,
                inst.isin?.trim() || null,
                inst.exchange?.trim().toUpperCase() || null,
                inst.currency || 'INR',
                inst.assetClass || 'EQUITY',
                inst.category || null,
                taxAssetType,
                inst.metadata || null,
                inst.isActive !== undefined ? inst.isActive : true,
              ]
            );
            instrumentIdBySymbol.set(key, ins.rows[0].id);
            summary.investmentInstruments++;
          }
        }
      }

      // Step 6b: Instrument Identifier History (PHASE 10.4)
      if (payload.instrumentIdentifierHistory && Array.isArray(payload.instrumentIdentifierHistory)) {
        for (const hist of payload.instrumentIdentifierHistory) {
          const sym = (hist.instrumentSymbol || '').trim().toUpperCase();
          const type = (hist.instrumentType || 'STOCK').toUpperCase();
          let instId = instrumentIdBySymbol.get(`${sym}::${type}`);
          if (!instId && hist.newValue) {
            instId = instrumentIdBySymbol.get(`${(hist.newValue || '').trim().toUpperCase()}::${type}`);
          }
          if (!instId && hist.oldValue) {
            instId = instrumentIdBySymbol.get(`${(hist.oldValue || '').trim().toUpperCase()}::${type}`);
          }
          if (!instId) {
            const row = await txClient.query(
              `SELECT id FROM investment_instruments WHERE user_id = $1 AND (symbol = $2 OR symbol = $3 OR symbol = $4) LIMIT 1`,
              [userId, sym, hist.newValue || '', hist.oldValue || '']
            );
            if (row.rows.length > 0) {
              instId = row.rows[0].id;
            }
          }
          if (instId && hist.effectiveFrom && hist.newValue) {
            const ex = await txClient.query(
              `SELECT id FROM instrument_identifier_history
               WHERE user_id = $1 AND instrument_id = $2 AND identifier_type = $3
                 AND effective_from = $4`,
              [userId, instId, hist.identifierType, new Date(hist.effectiveFrom).toISOString()]
            );
            if (ex.rows.length === 0) {
              await txClient.query(
                `INSERT INTO instrument_identifier_history (
                   id, user_id, instrument_id, identifier_type, old_value, new_value,
                   effective_from, effective_to, change_reason, created_at, updated_at
                 ) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())`,
                [
                  userId,
                  instId,
                  hist.identifierType,
                  hist.oldValue || null,
                  hist.newValue,
                  new Date(hist.effectiveFrom).toISOString(),
                  hist.effectiveTo ? new Date(hist.effectiveTo).toISOString() : null,
                  hist.changeReason || null,
                ]
              );
            }
          }
        }
      }

      // Step 7: Market Prices
      const affectedMarketPriceInstrumentIds = new Set<string>();
      if (payload.marketPrices && Array.isArray(payload.marketPrices)) {
        for (const mp of payload.marketPrices) {
          const sym = (mp.instrumentSymbol || '').trim().toUpperCase();
          const type = (mp.instrumentType || 'STOCK').trim().toUpperCase();
          const instId = instrumentIdBySymbol.get(`${sym}::${type}`);
          if (instId) {
            if (!isValidPrice(mp.price)) {
              throw new Error(
                `Market price for ${sym} must be a valid positive number greater than zero`
              );
            }
            const parsedTs = new Date(mp.priceTimestamp);
            if (!mp.priceTimestamp || isNaN(parsedTs.getTime())) {
              throw new Error(`Invalid market price timestamp for ${sym}`);
            }
            const normalizedSource = normalizeAndValidatePriceSource(mp.source, 'IMPORT');

            // Deduplicate by instrument_id and price_timestamp
            const ts = parsedTs.toISOString();
            const exPrice = await txClient.query(
              `SELECT id FROM market_prices WHERE instrument_id = $1 AND price_timestamp = $2`,
              [instId, ts]
            );
            if (exPrice.rows.length === 0) {
              await txClient.query(
                `INSERT INTO market_prices (id, instrument_id, price, currency, price_timestamp, source)
                 VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
                [
                  instId,
                  new Decimal(String(mp.price).trim()).toFixed(4),
                  (mp.currency || 'INR').trim().toUpperCase(),
                  ts,
                  normalizedSource,
                ]
              );
              summary.marketPrices++;
              affectedMarketPriceInstrumentIds.add(instId);
            }
          }
        }
      }

      // Canonical Pre-Lock Phase before ledger/investment mutations:
      // Acquire locks in strict global order:
      // (1) investment_accounts ASC -> (2) investment_instruments ASC -> (3) accounts ASC -> (5) investment_holdings (investment_account_id ASC, instrument_id ASC, id ASC)
      // so repeated TransactionsService / InvestmentTransactionsService / MarketDataService calls
      // never acquire lower-ranked locks after holdings or tax_realizations locks.
      const preLockInvAccountIds = new Set<string>();
      const preLockInstrumentIds = new Set<string>(affectedMarketPriceInstrumentIds);
      const preLockAccountIds = new Set<string>();
      const preLockTxInvAccountIds = new Set<string>();
      const preLockTxInstrumentIds = new Set<string>();

      if (payload.transactions && Array.isArray(payload.transactions)) {
        for (const tx of payload.transactions) {
          const accId = tx?.accountName ? accountIdByName.get(tx.accountName.trim().toLowerCase()) : null;
          if (accId) preLockAccountIds.add(accId);
          const destAccId = tx?.destinationAccountName
            ? accountIdByName.get(tx.destinationAccountName.trim().toLowerCase())
            : null;
          if (destAccId) preLockAccountIds.add(destAccId);
        }
      }

      if (payload.investmentTransactions && Array.isArray(payload.investmentTransactions)) {
        for (const it of payload.investmentTransactions) {
          const invAccId = it?.investmentAccountName
            ? invAccountIdByName.get(it.investmentAccountName.trim().toLowerCase())
            : null;
          const instKey = it?.instrumentSymbol
            ? `${it.instrumentSymbol.trim().toUpperCase()}::${(it.instrumentType || 'STOCK').toUpperCase()}`
            : null;
          const instId = instKey ? instrumentIdBySymbol.get(instKey) : null;
          const srcBankId = it?.sourceBankName
            ? accountIdByName.get(it.sourceBankName.trim().toLowerCase())
            : null;
          if (invAccId && instId) {
            preLockInvAccountIds.add(invAccId);
            preLockInstrumentIds.add(instId);
            preLockTxInvAccountIds.add(invAccId);
            preLockTxInstrumentIds.add(instId);
            if (srcBankId) preLockAccountIds.add(srcBankId);
          }
        }
      }

      if (payload.sipPlans && Array.isArray(payload.sipPlans)) {
        for (const sip of payload.sipPlans) {
          const invAccId = sip?.investmentAccountName
            ? invAccountIdByName.get(sip.investmentAccountName.trim().toLowerCase())
            : null;
          const instKey = sip?.instrumentSymbol
            ? `${sip.instrumentSymbol.trim().toUpperCase()}::${(sip.instrumentType || 'STOCK').toUpperCase()}`
            : null;
          const instId = instKey ? instrumentIdBySymbol.get(instKey) : null;
          const srcBankId = sip?.sourceBankName
            ? accountIdByName.get(sip.sourceBankName.trim().toLowerCase())
            : null;
          if (invAccId) preLockInvAccountIds.add(invAccId);
          if (instId) preLockInstrumentIds.add(instId);
          if (srcBankId) preLockAccountIds.add(srcBankId);
        }
      }

      const sortedPreLockInvAccountIds = Array.from(preLockInvAccountIds).sort();
      const sortedPreLockInstrumentIds = Array.from(preLockInstrumentIds).sort();
      const sortedPreLockAccountIds = Array.from(preLockAccountIds).sort();
      const sortedPreLockTxInvAccountIds = Array.from(preLockTxInvAccountIds).sort();
      const sortedPreLockTxInstrumentIds = Array.from(preLockTxInstrumentIds).sort();
      const sortedAffectedMpInstrumentIds = Array.from(affectedMarketPriceInstrumentIds).sort();

      // Lock (1): Investment Accounts ASC
      if (sortedPreLockInvAccountIds.length > 0) {
        await txClient.query(
          `SELECT id
           FROM investment_accounts
           WHERE user_id = $1 AND id = ANY($2::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [userId, sortedPreLockInvAccountIds]
        );
      }

      // Lock (2): Investment Instruments ASC
      if (sortedPreLockInstrumentIds.length > 0) {
        await txClient.query(
          `SELECT id
           FROM investment_instruments
           WHERE user_id = $1 AND id = ANY($2::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [userId, sortedPreLockInstrumentIds]
        );
      }

      // Lock (3): Bank / Cash Accounts ASC
      if (sortedPreLockAccountIds.length > 0) {
        await txClient.query(
          `SELECT id
           FROM accounts
           WHERE user_id = $1 AND id = ANY($2::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [userId, sortedPreLockAccountIds]
        );
      }

      // Lock (5): Existing Holdings in deterministic (investment_account_id ASC, instrument_id ASC, id ASC) order
      if (
        (sortedPreLockTxInvAccountIds.length > 0 && sortedPreLockTxInstrumentIds.length > 0) ||
        sortedAffectedMpInstrumentIds.length > 0
      ) {
        await txClient.query(
          `SELECT id
           FROM investment_holdings
           WHERE user_id = $1
             AND (
               (investment_account_id = ANY($2::uuid[]) AND instrument_id = ANY($3::uuid[]))
               OR (instrument_id = ANY($4::uuid[]) AND is_active = TRUE)
             )
           ORDER BY investment_account_id ASC, instrument_id ASC, id ASC
           FOR UPDATE`,
          [
            userId,
            sortedPreLockTxInvAccountIds,
            sortedPreLockTxInstrumentIds,
            sortedAffectedMpInstrumentIds,
          ]
        );
      }

      // Step 8: Standard Transactions (executed via TransactionsService to update account balances)
      if (payload.transactions && Array.isArray(payload.transactions)) {
        // Collect fingerprints and external IDs to avoid re-inserting skipped items
        const existingTxFingerprints = new Set<string>();
        const existingTxExtIds = new Set<string>();
        const exTxs = await txClient.query(
          `SELECT t.id, t.external_id as "externalId", a.name as "accountName", t.type, t.amount::text as "amount",
                  t.transaction_date as "transactionDate", t.description
           FROM transactions t
           JOIN accounts a ON a.id = t.account_id
           WHERE t.user_id = $1 AND t.investment_transaction_id IS NULL`,
          [userId]
        );
        for (const t of exTxs.rows) {
          if (t.externalId) existingTxExtIds.add(t.externalId.trim());
          existingTxExtIds.add(t.id);
          existingTxExtIds.add('tx-ext-' + t.id.replace(/-/g, ''));
          existingTxFingerprints.add(
            `${t.accountName.toLowerCase()}::${t.type}::${new Decimal(t.amount).toFixed(2)}::${new Date(t.transactionDate).toISOString().split('T')[0]}::${(t.description || '').trim().toLowerCase()}`
          );
        }

        // Sort chronologically so balances evolve in exact sequence
        const sortedTxs = [...payload.transactions].sort(
          (a, b) => new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
        );

        for (const tx of sortedTxs) {
          const accId = accountIdByName.get(tx.accountName.trim().toLowerCase());
          const destAccId = tx.destinationAccountName
            ? accountIdByName.get(tx.destinationAccountName.trim().toLowerCase())
            : null;
          const catKey = tx.categoryName
            ? `${tx.categoryName.trim().toLowerCase()}::${tx.type}`
            : null;
          const catId = catKey ? categoryIdByNameType.get(catKey) : null;

          const dateIso = new Date(tx.transactionDate).toISOString().split('T')[0];
          const decAmount = new Decimal(tx.amount);
          const fp = `${tx.accountName.trim().toLowerCase()}::${tx.type}::${decAmount.toFixed(2)}::${dateIso}::${(tx.description || '').trim().toLowerCase()}`;
          const incomingExtId = getValidExternalId(tx.externalId, tx.exportId);

          if (incomingExtId) {
            if (existingTxExtIds.has(incomingExtId)) {
              continue; // Skip duplicate by external ID
            }
          } else if (existingTxFingerprints.has(fp)) {
            continue; // Skip duplicate by fingerprint
          }

          if (accId) {
            await TransactionsService.createTransaction(
              userId,
              {
                accountId: accId,
                destinationAccountId: destAccId,
                categoryId: catId,
                type: tx.type,
                amount: decAmount.toFixed(2),
                transactionDate: new Date(tx.transactionDate).toISOString(),
                description: tx.description,
                notes: tx.notes || null,
                externalId: incomingExtId || undefined,
              },
              txClient
            );
            if (incomingExtId) {
              existingTxExtIds.add(incomingExtId);
            } else {
              existingTxFingerprints.add(fp);
            }
            summary.transactions++;
          }
        }
      }

      // Step 9: Investment Transactions (executed via InvestmentTransactionsService to update holdings and cash movements)
      if (payload.investmentTransactions && Array.isArray(payload.investmentTransactions)) {
        const existingInvTxFingerprints = new Set<string>();
        const existingInvTxExtIds = new Set<string>();
        const exInvTxs = await txClient.query(
          `SELECT it.id, it.external_id as "externalId", ia.name as "investmentAccountName", i.symbol as "instrumentSymbol",
                  it.transaction_type as "transactionType", it.transaction_date as "transactionDate",
                  it.quantity::text as "quantity", it.net_amount::text as "netAmount"
           FROM investment_transactions it
           JOIN investment_accounts ia ON ia.id = it.investment_account_id
           JOIN investment_instruments i ON i.id = it.instrument_id
           WHERE it.user_id = $1`,
          [userId]
        );
        for (const it of exInvTxs.rows) {
          if (it.externalId) existingInvTxExtIds.add(it.externalId.trim());
          existingInvTxExtIds.add(it.id);
          existingInvTxExtIds.add('inv-ext-' + it.id.replace(/-/g, ''));
          existingInvTxFingerprints.add(
            `${it.investmentAccountName.toLowerCase()}::${it.instrumentSymbol.toUpperCase()}::${it.transactionType}::${new Date(it.transactionDate).toISOString().split('T')[0]}::${new Decimal(it.quantity || '0').toFixed(4)}::${new Decimal(it.netAmount || '0').toFixed(2)}`
          );
        }

        // Sort chronologically for accurate holding cost basis evolution
        const sortedInvTxs = [...payload.investmentTransactions].sort(
          (a, b) => new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
        );

        for (const it of sortedInvTxs) {
          const invAccId = invAccountIdByName.get(it.investmentAccountName.trim().toLowerCase());
          const instKey = `${it.instrumentSymbol.trim().toUpperCase()}::${(it.instrumentType || 'STOCK').toUpperCase()}`;
          const instId = instrumentIdBySymbol.get(instKey);
          const srcBankId = it.sourceBankName
            ? accountIdByName.get(it.sourceBankName.trim().toLowerCase())
            : null;

          const dateIso = new Date(it.transactionDate).toISOString().split('T')[0];
          const qtyStr = it.quantity ? new Decimal(it.quantity).toFixed(4) : '0.0000';
          const netStr = it.netAmount
            ? new Decimal(it.netAmount).toFixed(2)
            : it.grossAmount
              ? new Decimal(it.grossAmount).toFixed(2)
              : '0.00';
          const fp = `${it.investmentAccountName.trim().toLowerCase()}::${it.instrumentSymbol.trim().toUpperCase()}::${it.transactionType}::${dateIso}::${qtyStr}::${netStr}`;
          const incomingExtId = getValidExternalId(it.externalId, it.exportId);

          if (incomingExtId) {
            if (existingInvTxExtIds.has(incomingExtId)) {
              continue;
            }
          } else if (existingInvTxFingerprints.has(fp)) {
            continue;
          }

          if (invAccId && instId) {
            await InvestmentTransactionsService.recordTransaction(
              userId,
              {
                investmentAccountId: invAccId,
                instrumentId: instId,
                sourceAccountId: srcBankId,
                transactionType: it.transactionType,
                transactionDate: new Date(it.transactionDate).toISOString(),
                quantity: it.quantity ? Number(it.quantity) : 0,
                price: it.price ? Number(it.price) : 0,
                grossAmount: it.grossAmount ? Number(it.grossAmount) : undefined,
                fees: it.fees ? Number(it.fees) : 0,
                taxes: it.taxes ? Number(it.taxes) : 0,
                netAmount: it.netAmount ? Number(it.netAmount) : undefined,
                notes: it.notes || null,
                externalId: incomingExtId || undefined,
              },
              txClient
            );
            if (incomingExtId) {
              existingInvTxExtIds.add(incomingExtId);
            } else {
              existingInvTxFingerprints.add(fp);
            }
            summary.investmentTransactions++;
          }
        }
      }

      // Step 9b: Synchronize holdings for all instruments whose market prices were imported
      // Ensures both pre-existing and newly imported holdings reflect the latest stored market price
      // without letting backdated imported prices overwrite newer market valuations.
      for (const instId of sortedAffectedMpInstrumentIds) {
        await MarketDataService.syncInstrumentHoldingsToLatestPrice(userId, instId, txClient);
      }

      // Step 10: SIP Plans
      if (payload.sipPlans && Array.isArray(payload.sipPlans)) {
        const exSips = await txClient.query(
          `SELECT sp.id, ia.name as "investmentAccountName", i.symbol as "instrumentSymbol",
                  sp.amount::text as "amount", sp.frequency
           FROM sip_plans sp
           JOIN investment_accounts ia ON ia.id = sp.investment_account_id
           JOIN investment_instruments i ON i.id = sp.instrument_id
           WHERE sp.user_id = $1`,
          [userId]
        );
        const sipSet = new Set(
          exSips.rows.map(
            (sp: any) =>
              `${sp.investmentAccountName.toLowerCase()}::${sp.instrumentSymbol.toUpperCase()}::${new Decimal(sp.amount).toFixed(2)}::${sp.frequency}`
          )
        );

        for (const sip of payload.sipPlans) {
          const invAccId = invAccountIdByName.get(sip.investmentAccountName.trim().toLowerCase());
          const instKey = `${sip.instrumentSymbol.trim().toUpperCase()}::${(sip.instrumentType || 'STOCK').toUpperCase()}`;
          const instId = instrumentIdBySymbol.get(instKey);
          const srcBankId = accountIdByName.get(sip.sourceBankName.trim().toLowerCase());

          const fp = `${sip.investmentAccountName.trim().toLowerCase()}::${sip.instrumentSymbol.trim().toUpperCase()}::${new Decimal(sip.amount).toFixed(2)}::${sip.frequency}`;
          if (sipSet.has(fp)) {
            continue;
          }

          if (invAccId && instId && srcBankId) {
            await txClient.query(
              `INSERT INTO sip_plans (
                 id, user_id, investment_account_id, instrument_id, source_account_id,
                 amount, frequency, start_date, next_due_date, end_date, day_of_month, status, notes
               )
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
              [
                userId,
                invAccId,
                instId,
                srcBankId,
                new Decimal(sip.amount).toFixed(2),
                sip.frequency || 'MONTHLY',
                sip.startDate ? new Date(sip.startDate).toISOString() : new Date().toISOString(),
                sip.nextDueDate ? new Date(sip.nextDueDate).toISOString() : null,
                sip.endDate ? new Date(sip.endDate).toISOString() : null,
                sip.dayOfMonth || 1,
                sip.status || 'ACTIVE',
                sip.notes || null,
              ]
            );
            sipSet.add(fp);
            summary.sipPlans++;
          }
        }
      }

      // Step 11: Investment Goals
      if (payload.investmentGoals && Array.isArray(payload.investmentGoals)) {
        const exGoals = await txClient.query(
          `SELECT name, target_amount::text as "targetAmount" FROM investment_goals WHERE user_id = $1`,
          [userId]
        );
        const goalSet = new Set(
          exGoals.rows.map(
            (g: any) => `${g.name.trim().toLowerCase()}::${new Decimal(g.targetAmount).toFixed(2)}`
          )
        );

        for (const goal of payload.investmentGoals) {
          const fp = `${goal.name.trim().toLowerCase()}::${new Decimal(goal.targetAmount).toFixed(2)}`;
          if (goalSet.has(fp)) {
            continue;
          }

          const linkedAccId = goal.linkedInvestmentAccountName
            ? invAccountIdByName.get(goal.linkedInvestmentAccountName.trim().toLowerCase())
            : null;

          await txClient.query(
            `INSERT INTO investment_goals (
               id, user_id, name, goal_type, target_amount, target_date, current_amount, initial_amount,
               linked_account_id, description, status, priority
             )
             VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              userId,
              goal.name.trim(),
              goal.goalType || 'CUSTOM',
              new Decimal(goal.targetAmount).toFixed(2),
              new Date(goal.targetDate).toISOString(),
              goal.currentAmount ? new Decimal(goal.currentAmount).toFixed(2) : '0.00',
              goal.initialAmount ? new Decimal(goal.initialAmount).toFixed(2) : '0.00',
              linkedAccId || null,
              goal.description || null,
              goal.status || 'ACTIVE',
              goal.priority || 'MEDIUM',
            ]
          );
          goalSet.add(fp);
          summary.investmentGoals++;
        }
      }

      // Replay tax realizations deterministically if any investment transactions were imported
      if (summary.investmentTransactions > 0) {
        await TaxEngineService.replayUserTaxRealizations(userId, txClient);
      }
    });

    // Mark preview as committed (one-time consumption protection)
    cached.committed = true;

    return {
      success: true,
      message: 'Financial data imported and reconciled successfully.',
      summary,
    };
  }
}
