import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { CategoriesService } from '../backend/src/services/categories.service.ts';
import { TransactionsService } from '../backend/src/services/transactions.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { ImportExportService } from '../backend/src/services/import-export.service.ts';
import { parseCsv } from '../backend/src/utils/csv-utils.ts';

describe('Phase 8: Import / Export Production System', () => {
  let client: any;
  let userAId: string;
  let userBId: string;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const userARes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'import-user-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Alpha', 'INR')
       RETURNING id`
    );
    userAId = userARes.rows[0].id;

    // Create User B (for isolation testing)
    const userBRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'import-user-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Beta', 'INR')
       RETURNING id`
    );
    userBId = userBRes.rows[0].id;
  });

  describe('1. Export Capabilities & Integrity', () => {
    it('exports a complete structured JSON backup reflecting portfolio and ledger state', async () => {
      // Setup User A data
      const bankAcc = await AccountsService.createAccount(userAId, {
        name: 'HDFC Priority Bank',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '50000.00',
      });

      const cat = await CategoriesService.createCategory(userAId, {
        name: 'Consulting Income',
        type: 'INCOME',
        icon: 'Briefcase',
        color: '#10B981',
      });

      await TransactionsService.createTransaction(userAId, {
        accountId: bankAcc.id,
        categoryId: cat.id,
        type: 'INCOME',
        amount: '15000.00',
        transactionDate: '2026-03-01T10:00:00.000Z',
        description: 'Client Q1 Retainer',
      });

      const invAcc = await InvestmentAccountsService.createAccount(userAId, {
        name: 'Zerodha Alpha Demat',
        platform: 'Zerodha',
        accountType: 'BROKER',
        currency: 'INR',
      });

      const inst = await InvestmentInstrumentsService.createInstrument(userAId, {
        name: 'Tata Consultancy Services',
        instrumentType: 'STOCK',
        symbol: 'TCS',
        isin: 'INE467B01029',
        exchange: 'NSE',
        currency: 'INR',
      });

      await InvestmentTransactionsService.recordTransaction(userAId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bankAcc.id,
        transactionType: 'BUY',
        transactionDate: '2026-03-05T10:00:00.000Z',
        quantity: 10,
        price: 3500,
        grossAmount: 35000,
        netAmount: 35000,
      });

      // Export full backup
      const backup = await ImportExportService.exportFullBackup(userAId);

      assert.equal(backup.metadata.version, '1.0.0');
      assert.equal(backup.metadata.user.name, 'User Alpha');
      assert.ok(Array.isArray(backup.accounts));
      assert.ok(backup.accounts.some((a) => a.name === 'HDFC Priority Bank'));
      assert.ok(backup.categories?.some((c) => c.name === 'Consulting Income'));
      assert.ok(backup.transactions?.some((t) => t.description === 'Client Q1 Retainer'));
      assert.ok(backup.investmentAccounts?.some((ia) => ia.name === 'Zerodha Alpha Demat'));
      assert.ok(backup.investmentInstruments?.some((i) => i.symbol === 'TCS'));
      assert.ok(backup.investmentTransactions?.some((it) => it.instrumentSymbol === 'TCS'));
    });

    it('exports RFC 4180 compliant CSVs with properly quoted and escaped fields', async () => {
      const txCsv = await ImportExportService.exportTransactionsCsv(userAId);
      assert.ok(txCsv.includes('Date,Type,Amount,Account,Destination Account,Category,Description,Notes'));
      assert.ok(txCsv.includes('Client Q1 Retainer'));

      const parsed = parseCsv(txCsv);
      assert.ok(parsed.rows.length >= 1);
      assert.ok(parsed.rows.some((r) => r['Description'] === 'Client Q1 Retainer'));

      const invCsv = await ImportExportService.exportInvestmentsCsv(userAId);
      assert.ok(invCsv.includes('Date,Transaction Type,Investment Account,Instrument Symbol'));
      assert.ok(invCsv.includes('TCS'));
    });
  });

  describe('2. Multi-Tenancy & User Isolation', () => {
    it('ensures User B cannot export or view User A data', async () => {
      const backupB = await ImportExportService.exportFullBackup(userBId);
      assert.equal(backupB.metadata.user.name, 'User Beta');
      assert.equal(backupB.accounts?.length, 0);
      assert.equal(backupB.transactions?.length, 0);
      assert.equal(backupB.investmentAccounts?.length, 0);
    });

    it('strictly forces incoming records to belong to authenticated user, ignoring any malicious userId in payload', async () => {
      const stashName = `Beta Secret Stash ${userBId.slice(0, 8)}`;
      const maliciousPayload = {
        metadata: {
          version: '1.0',
          exportedAt: new Date().toISOString(),
        },
        accounts: [
          {
            exportId: 'spoofed-acc-1',
            userId: userAId, // Attempting to inject User A's ID
            name: stashName,
            type: 'BANK',
            openingBalance: '25000.00',
            currency: 'INR',
            isActive: true,
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userBId, {
        rawData: JSON.stringify(maliciousPayload),
        format: 'JSON',
      });

      assert.equal(preview.summary.errorCount, 0);
      assert.equal(preview.summary.toCreate, 1);

      const commitRes = await ImportExportService.commitImport(userBId, {
        previewId: preview.previewId,
      });

      assert.equal(commitRes.success, true);
      assert.equal(commitRes.summary.accounts, 1);

      // Verify the account belongs strictly to User B in the database
      const accInDb = await client.query(`SELECT user_id, name FROM accounts WHERE name = $1`, [
        stashName,
      ]);
      assert.equal(accInDb.rows.length, 1);
      assert.equal(accInDb.rows[0].user_id, userBId);
      assert.notEqual(accInDb.rows[0].user_id, userAId);
    });
  });

  describe('3. Validation Layers: Schema, Business, & Rejection Rules', () => {
    it('rejects invalid JSON syntax safely', async () => {
      await assert.rejects(
        async () => {
          await ImportExportService.previewImport(userAId, {
            rawData: '{ "corrupted": true, broken ',
            format: 'JSON',
          });
        },
        /Malformed JSON file/
      );
    });

    it('rejects negative opening balances with descriptive error', async () => {
      const badPayload = {
        accounts: [
          {
            name: 'Invalid Negative Account',
            type: 'BANK',
            openingBalance: '-500.00',
            currency: 'INR',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(badPayload),
        format: 'JSON',
      });

      assert.equal(preview.canCommit, false);
      assert.equal(preview.summary.errorCount, 1);
      assert.ok(preview.issues.some((i) => i.message.includes('Opening balance cannot be negative')));
    });

    it('rejects invalid transaction types and zero/negative amounts', async () => {
      const badTxPayload = {
        transactions: [
          {
            accountName: 'HDFC Priority Bank',
            type: 'BOGUS_TYPE' as any,
            amount: '100.00',
            transactionDate: '2026-03-01',
            description: 'Bad Type',
          },
          {
            accountName: 'HDFC Priority Bank',
            type: 'EXPENSE',
            amount: '-50.00',
            transactionDate: '2026-03-01',
            description: 'Negative Amount',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(badTxPayload),
        format: 'JSON',
      });

      assert.equal(preview.canCommit, false);
      assert.equal(preview.summary.errorCount, 2);
    });

    it('rejects transactions referencing non-existent accounts', async () => {
      const missingAccPayload = {
        transactions: [
          {
            accountName: 'NonExistent Bank XYZ',
            type: 'EXPENSE',
            amount: '500.00',
            transactionDate: '2026-03-01',
            description: 'Lunch',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(missingAccPayload),
        format: 'JSON',
      });

      assert.equal(preview.canCommit, false);
      assert.ok(preview.issues.some((i) => i.message.includes('does not exist and is not included')));
    });
  });

  describe('4. PreviewId Mandatory Lifecycle & Security', () => {
    it('rejects commit without previewId or with invalid previewId', async () => {
      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userAId, {
            previewId: '' as any,
          });
        },
        /A valid previewId is required before import can be committed/
      );

      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userAId, {
            previewId: 'non-existent-preview-uuid',
          });
        },
        /Import preview session has expired or is invalid/
      );
    });

    it('rejects commit with foreign previewId belonging to another user', async () => {
      // User A generates a preview session
      const samplePayload = {
        accounts: [
          {
            name: 'User A Private Vault',
            type: 'BANK',
            openingBalance: '10000.00',
            currency: 'INR',
          },
        ],
      };
      const previewA = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(samplePayload),
        format: 'JSON',
      });
      assert.ok(previewA.previewId);

      // User B attempts to commit User A's preview session
      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userBId, {
            previewId: previewA.previewId,
          });
        },
        /Unauthorized import session: preview belongs to a different user/
      );
    });

    it('rejects commit when preview session has expired', async () => {
      const samplePayload = {
        accounts: [
          {
            name: 'Expiring Bank Account',
            type: 'BANK',
            openingBalance: '5000.00',
            currency: 'INR',
          },
        ],
      };
      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(samplePayload),
        format: 'JSON',
      });

      // Simulate expiration (beyond 15 minutes TTL)
      ImportExportService._expirePreview(preview.previewId);

      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userAId, {
            previewId: preview.previewId,
          });
        },
        /Import preview session has expired/
      );
    });

    it('enforces one-time consumption: already-committed previewId cannot be committed again', async () => {
      const samplePayload = {
        accounts: [
          {
            name: 'One Time Consumption Vault',
            type: 'BANK',
            openingBalance: '8000.00',
            currency: 'INR',
          },
        ],
      };
      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(samplePayload),
        format: 'JSON',
      });

      // First commit must succeed
      const firstCommit = await ImportExportService.commitImport(userAId, {
        previewId: preview.previewId,
      });
      assert.equal(firstCommit.success, true);

      // Second commit using same previewId must be rejected
      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userAId, {
            previewId: preview.previewId,
          });
        },
        /This preview has already been committed/
      );
    });

    it('rejects commit when preview data integrity check fails (tampered payload)', async () => {
      const samplePayload = {
        accounts: [
          {
            name: 'Tamper Resistant Bank',
            type: 'BANK',
            openingBalance: '12000.00',
            currency: 'INR',
          },
        ],
      };
      const preview = await ImportExportService.previewImport(userAId, {
        rawData: JSON.stringify(samplePayload),
        format: 'JSON',
      });

      // Simulate tampering with cached payload hash
      ImportExportService._tamperPreview(preview.previewId);

      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userAId, {
            previewId: preview.previewId,
          });
        },
        /Import preview data integrity check failed: payload was tampered with/
      );
    });
  });

  describe('5. Primary externalId Deduplication & Fallback Identity', () => {
    let dedupUserId: string;

    before(async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-dedup-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Dedup', 'INR')
         RETURNING id`
      );
      dedupUserId = uRes.rows[0].id;

      await AccountsService.createAccount(dedupUserId, {
        name: 'Dedup Checking Account',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '100000.00',
      });
    });

    it('prioritizes externalId: identical externalId skips duplicate even on subsequent imports', async () => {
      const payload1 = {
        transactions: [
          {
            externalId: 'ext-tx-1001',
            accountName: 'Dedup Checking Account',
            type: 'EXPENSE' as const,
            amount: '250.00',
            transactionDate: '2026-03-10',
            description: 'Monthly Cloud Hosting',
          },
        ],
      };

      const preview1 = await ImportExportService.previewImport(dedupUserId, {
        rawData: JSON.stringify(payload1),
        format: 'JSON',
      });
      assert.equal(preview1.summary.toCreate, 1);
      assert.equal(preview1.summary.toSkip, 0);

      const commit1 = await ImportExportService.commitImport(dedupUserId, {
        previewId: preview1.previewId,
      });
      assert.equal(commit1.summary.transactions, 1);

      // Re-importing with the same externalId must be marked SKIP
      const payload2 = {
        transactions: [
          {
            externalId: 'ext-tx-1001',
            accountName: 'Dedup Checking Account',
            type: 'EXPENSE' as const,
            amount: '250.00',
            transactionDate: '2026-03-10',
            description: 'Monthly Cloud Hosting',
          },
        ],
      };

      const preview2 = await ImportExportService.previewImport(dedupUserId, {
        rawData: JSON.stringify(payload2),
        format: 'JSON',
      });
      assert.equal(preview2.summary.toCreate, 0);
      assert.equal(preview2.summary.toSkip, 1);
      assert.equal(preview2.items[0].action, 'SKIP');
      assert.ok(preview2.items[0].duplicateReason?.includes('ext-tx-1001'));
    });

    it('distinguishes legitimate duplicate transactions (same amount, date, description) having different externalIds', async () => {
      // E.g. two separate $5 coffees on the same day with unique external transaction IDs
      const dualTxPayload = {
        transactions: [
          {
            externalId: 'ext-tx-coffee-morning',
            accountName: 'Dedup Checking Account',
            type: 'EXPENSE' as const,
            amount: '350.00',
            transactionDate: '2026-03-11',
            description: 'Espresso Bar',
          },
          {
            externalId: 'ext-tx-coffee-afternoon',
            accountName: 'Dedup Checking Account',
            type: 'EXPENSE' as const,
            amount: '350.00',
            transactionDate: '2026-03-11',
            description: 'Espresso Bar',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(dedupUserId, {
        rawData: JSON.stringify(dualTxPayload),
        format: 'JSON',
      });
      assert.equal(preview.canCommit, true);
      assert.equal(preview.summary.toCreate, 2, 'Both distinct transactions with different externalIds must be created');
      assert.equal(preview.summary.toSkip, 0);

      const commit = await ImportExportService.commitImport(dedupUserId, {
        previewId: preview.previewId,
      });
      assert.equal(commit.summary.transactions, 2);

      // Verify both exist in DB
      const inDb = await client.query(
        `SELECT external_id, amount::text FROM transactions WHERE user_id = $1 AND external_id IN ('ext-tx-coffee-morning', 'ext-tx-coffee-afternoon')`,
        [dedupUserId]
      );
      assert.equal(inDb.rows.length, 2);
    });

    it('falls back to conservative fingerprint matching when externalId is absent', async () => {
      // First transaction without externalId
      const legacyTx1 = {
        transactions: [
          {
            accountName: 'Dedup Checking Account',
            type: 'EXPENSE' as const,
            amount: '899.00',
            transactionDate: '2026-03-12',
            description: 'Office Bookshelf',
          },
        ],
      };

      const prev1 = await ImportExportService.previewImport(dedupUserId, {
        rawData: JSON.stringify(legacyTx1),
        format: 'JSON',
      });
      assert.equal(prev1.summary.toCreate, 1);
      await ImportExportService.commitImport(dedupUserId, { previewId: prev1.previewId });

      // Second identical transaction without externalId must be recognized as duplicate via fingerprint
      const prev2 = await ImportExportService.previewImport(dedupUserId, {
        rawData: JSON.stringify(legacyTx1),
        format: 'JSON',
      });
      assert.equal(prev2.summary.toCreate, 0);
      assert.equal(prev2.summary.toSkip, 1);
      assert.ok(prev2.items[0].duplicateReason?.includes('Identical transaction already exists'));
    });

    it('ensures cross-user externalId isolation: User A externalId does not collide with User B', async () => {
      const uOtherRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-other-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Other', 'INR')
         RETURNING id`
      );
      const otherUserId = uOtherRes.rows[0].id;

      await AccountsService.createAccount(otherUserId, {
        name: 'Other Checking Account',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '50000.00',
      });

      // User Other imports transaction with same externalId that dedupUserId used earlier
      const otherPayload = {
        transactions: [
          {
            externalId: 'ext-tx-1001', // Re-used across different tenant
            accountName: 'Other Checking Account',
            type: 'EXPENSE' as const,
            amount: '250.00',
            transactionDate: '2026-03-10',
            description: 'Other User Cloud Hosting',
          },
        ],
      };

      const otherPreview = await ImportExportService.previewImport(otherUserId, {
        rawData: JSON.stringify(otherPayload),
        format: 'JSON',
      });
      assert.equal(otherPreview.summary.toCreate, 1, 'Other user must be able to use their own externalId without collision');
      assert.equal(otherPreview.summary.toSkip, 0);

      const otherCommit = await ImportExportService.commitImport(otherUserId, {
        previewId: otherPreview.previewId,
      });
      assert.equal(otherCommit.summary.transactions, 1);
    });
  });

  describe('6. Atomic Commit & Rollback Integrity', () => {
    it('rolls back completely if an error occurs during commit, leaving zero orphan records', async () => {
      // Create a fresh test user
      const userCRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-c-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Gamma', 'INR')
         RETURNING id`
      );
      const userCId = userCRes.rows[0].id;

      // Prepare a payload that has 1 valid account, but a transaction referencing a non-existent destination account
      const payloadWithFailure = {
        accounts: [
          {
            name: 'Temporary Bank Account',
            type: 'BANK',
            openingBalance: '1000.00',
            currency: 'INR',
          },
        ],
        transactions: [
          {
            accountName: 'Temporary Bank Account',
            destinationAccountName: 'Ghost Account', // Will fail validation in preview
            type: 'TRANSFER' as const,
            amount: '500.00',
            transactionDate: '2026-03-01',
            description: 'Bad Transfer',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userCId, {
        rawData: JSON.stringify(payloadWithFailure),
        format: 'JSON',
      });
      assert.equal(preview.canCommit, false);
      assert.ok(preview.summary.errorCount > 0);

      // Attempting commit must fail
      await assert.rejects(
        async () => {
          await ImportExportService.commitImport(userCId, {
            previewId: preview.previewId,
          });
        },
        /validation errors/
      );

      // Verify that 'Temporary Bank Account' was NOT saved to DB
      const checkAcc = await client.query(
        `SELECT id FROM accounts WHERE user_id = $1 AND name = $2`,
        [userCId, 'Temporary Bank Account']
      );
      assert.equal(checkAcc.rows.length, 0, 'Temporary Bank Account must have been rolled back!');
    });
  });

  describe('7. Full Round-Trip Integrity: Export -> Clean User -> Import -> Reconcile', () => {
    it('preserves full financial ledger, holdings, balances, and trades across export and import cycle', async () => {
      // 1. Create Source User D
      const userDRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-d-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Delta', 'INR')
         RETURNING id`
      );
      const userDId = userDRes.rows[0].id;

      // 2. Set up realistic portfolio on User D
      const dSalaryBank = await AccountsService.createAccount(userDId, {
        name: 'ICICI Wealth Savings',
        type: 'BANK',
        openingBalance: '200000.00',
        currency: 'INR',
      });

      const dCategorySalary = await CategoriesService.createCategory(userDId, {
        name: 'Monthly Salary',
        type: 'INCOME',
        icon: 'DollarSign',
        color: '#059669',
      });

      const dCategoryTech = await CategoriesService.createCategory(userDId, {
        name: 'Electronics & Software',
        type: 'EXPENSE',
        icon: 'Laptop',
        color: '#6366F1',
      });

      // Income transaction
      await TransactionsService.createTransaction(userDId, {
        accountId: dSalaryBank.id,
        categoryId: dCategorySalary.id,
        type: 'INCOME',
        amount: '80000.00',
        transactionDate: '2026-01-01T10:00:00.000Z',
        description: 'January Salary',
      });

      // Expense transaction
      await TransactionsService.createTransaction(userDId, {
        accountId: dSalaryBank.id,
        categoryId: dCategoryTech.id,
        type: 'EXPENSE',
        amount: '15000.00',
        transactionDate: '2026-01-15T10:00:00.000Z',
        description: 'New Mechanical Keyboard and Monitor',
      });

      // Investment Setup
      const dBrokerAcc = await InvestmentAccountsService.createAccount(userDId, {
        name: 'Groww Demat Account',
        platform: 'Groww',
        accountType: 'BROKER',
        currency: 'INR',
      });

      const dInstrument = await InvestmentInstrumentsService.createInstrument(userDId, {
        name: 'Infosys Limited',
        instrumentType: 'STOCK',
        symbol: 'INFY',
        isin: 'INE009A01021',
        exchange: 'NSE',
        currency: 'INR',
      });

      // Buy trade
      await InvestmentTransactionsService.recordTransaction(userDId, {
        investmentAccountId: dBrokerAcc.id,
        instrumentId: dInstrument.id,
        sourceAccountId: dSalaryBank.id,
        transactionType: 'BUY',
        transactionDate: '2026-02-01T10:00:00.000Z',
        quantity: 20,
        price: 1500,
        grossAmount: 30000,
        fees: 20,
        taxes: 5,
        netAmount: 30025,
      });

      // Verify User D's expected balances before export
      const dBankRefreshed = await client.query(`SELECT current_balance::text FROM accounts WHERE id = $1`, [dSalaryBank.id]);
      // Expected: 200,000 + 80,000 - 15,000 - 30,025 = 234,975.00
      const expectedBankBalance = '234975.00';
      assert.equal(new Decimal(dBankRefreshed.rows[0].current_balance).toFixed(2), expectedBankBalance);

      // 3. EXPORT USER D's DATA
      const exportedBackup = await ImportExportService.exportFullBackup(userDId);
      assert.ok(exportedBackup.accounts?.length! >= 1);
      assert.ok(exportedBackup.transactions?.length! >= 2);
      assert.ok(exportedBackup.investmentTransactions?.length! >= 1);

      // 4. Create Clean Target User E
      const userERes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-e-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Epsilon', 'INR')
         RETURNING id`
      );
      const userEId = userERes.rows[0].id;

      // 5. IMPORT BACKUP INTO USER E
      const previewE = await ImportExportService.previewImport(userEId, {
        rawData: JSON.stringify(exportedBackup),
        format: 'JSON',
      });

      assert.equal(previewE.canCommit, true);
      assert.equal(previewE.summary.errorCount, 0);
      assert.ok(previewE.summary.toCreate >= 4);

      const commitResE = await ImportExportService.commitImport(userEId, {
        previewId: previewE.previewId,
      });

      assert.equal(commitResE.success, true);
      assert.ok(commitResE.summary.accounts >= 1);
      assert.ok(commitResE.summary.transactions >= 2);
      assert.ok(commitResE.summary.investmentTransactions >= 1);

      // 6. VERIFY USER E's FINANCIAL STATE AND BALANCES
      const eBankRes = await client.query(
        `SELECT id, current_balance::text, opening_balance::text FROM accounts WHERE user_id = $1 AND name = $2`,
        [userEId, 'ICICI Wealth Savings']
      );
      assert.equal(eBankRes.rows.length, 1);
      assert.equal(new Decimal(eBankRes.rows[0].opening_balance).toFixed(2), '200000.00');
      assert.equal(new Decimal(eBankRes.rows[0].current_balance).toFixed(2), expectedBankBalance);

      // Verify Holding on User E
      const eHoldings = await client.query(
        `SELECT h.quantity::text, h.average_cost::text, i.symbol
         FROM investment_holdings h
         JOIN investment_instruments i ON i.id = h.instrument_id
         WHERE h.user_id = $1`,
        [userEId]
      );
      assert.equal(eHoldings.rows.length, 1);
      assert.equal(eHoldings.rows[0].symbol, 'INFY');
      assert.equal(new Decimal(eHoldings.rows[0].quantity).toFixed(4), '20.0000');
      assert.equal(new Decimal(eHoldings.rows[0].average_cost).toFixed(2), '1501.25');

      // Verify Cash Movement on User E
      const eCashMovements = await client.query(
        `SELECT amount::text, movement_type FROM investment_cash_movements WHERE user_id = $1`,
        [userEId]
      );
      assert.equal(eCashMovements.rows.length, 1);
      assert.equal(new Decimal(eCashMovements.rows[0].amount).toFixed(2), '30025.00');
    });
  });

  describe('8. CSV Import Flow & Unknown Account Protection', () => {
    it('strictly rejects CSV containing unknown accounts without auto-creating Default Bank', async () => {
      // Create User F
      const userFRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-f-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Foxtrot', 'INR')
         RETURNING id`
      );
      const userFId = userFRes.rows[0].id;

      const unknownCsv = `Date,Type,Amount,Account,Destination Account,Category,Description,Notes
2026-02-10,INCOME,45000.00,Unresolved Phantom Bank,,Salary,Bonus,Yearly
`;

      const previewUnknown = await ImportExportService.previewImport(userFId, {
        rawData: unknownCsv,
        format: 'CSV_TRANSACTIONS',
      });

      assert.equal(previewUnknown.canCommit, false);
      assert.ok(previewUnknown.summary.errorCount > 0);
      assert.ok(
        previewUnknown.issues.some(
          (i) => i.field === 'account' && i.message.includes('does not exist and is not included')
        )
      );

      // Verify no Default Bank or Unresolved Phantom Bank was auto-created in database
      const accsInDb = await client.query(
        `SELECT name FROM accounts WHERE user_id = $1 AND name IN ('Default Bank', 'Unresolved Phantom Bank')`,
        [userFId]
      );
      assert.equal(accsInDb.rows.length, 0, 'Must NOT auto-create default or unknown accounts!');
    });

    it('strictly rejects CSV containing unknown investment accounts without auto-creating Default Investment Account', async () => {
      const userGRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-g-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Golf', 'INR')
         RETURNING id`
      );
      const userGId = userGRes.rows[0].id;

      const unknownInvCsv = `Date,Transaction Type,Investment Account,Instrument Symbol,Instrument Type,Exchange,ISIN,Quantity,Price,Gross Amount,Fees,Taxes,Net Amount,Source Bank Account,Notes
2026-02-10,BUY,Unresolved Broker,TCS,STOCK,NSE,INE467B01029,10,3500,35000,0,0,35000,,
`;

      const previewUnknown = await ImportExportService.previewImport(userGId, {
        rawData: unknownInvCsv,
        format: 'CSV_INVESTMENTS',
      });

      assert.equal(previewUnknown.canCommit, false);
      assert.ok(previewUnknown.summary.errorCount > 0);
      assert.ok(
        previewUnknown.issues.some(
          (i) => i.field === 'investmentAccount' && i.message.includes('does not exist and is not included')
        )
      );

      // Verify no Default Investment Account was created
      const invAccsInDb = await client.query(
        `SELECT name FROM investment_accounts WHERE user_id = $1`,
        [userGId]
      );
      assert.equal(invAccsInDb.rows.length, 0, 'Must NOT auto-create default investment accounts!');
    });

    it('successfully parses, validates, and imports transactions from standard CSV when account exists', async () => {
      const userHRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'import-user-h-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User Hotel', 'INR')
         RETURNING id`
      );
      const userHId = userHRes.rows[0].id;

      // User creates their account beforehand
      await AccountsService.createAccount(userHId, {
        name: 'State Bank of India',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '0.00',
      });

      const sampleCsv = `Date,Type,Amount,Account,Destination Account,Category,Description,Notes
2026-02-10,INCOME,45000.00,State Bank of India,,Salary,Direct Deposit Bonus,Annual bonus
2026-02-14,EXPENSE,2400.00,State Bank of India,,Dining,Valentine Dinner,Restaurant bill
`;

      const preview = await ImportExportService.previewImport(userHId, {
        rawData: sampleCsv,
        format: 'CSV_TRANSACTIONS',
      });

      assert.equal(preview.canCommit, true);
      assert.equal(preview.summary.errorCount, 0);
      assert.equal(preview.summary.toCreate, 2);

      const commitRes = await ImportExportService.commitImport(userHId, {
        previewId: preview.previewId,
      });

      assert.equal(commitRes.success, true);
      assert.equal(commitRes.summary.transactions, 2);

      // Verify balance on State Bank of India: 0 (opening) + 45000 - 2400 = 42600.00
      const accRes = await client.query(
        `SELECT current_balance::text FROM accounts WHERE user_id = $1 AND name = $2`,
        [userHId, 'State Bank of India']
      );
      assert.equal(accRes.rows.length, 1);
      assert.equal(new Decimal(accRes.rows[0].current_balance).toFixed(2), '42600.00');
    });
  });
});
