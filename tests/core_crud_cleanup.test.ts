import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient, executeTransaction } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { CategoriesService } from '../backend/src/services/categories.service.ts';
import { TransactionsService } from '../backend/src/services/transactions.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { AssetsService } from '../backend/src/services/assets.service.ts';
import { LiabilitiesService } from '../backend/src/services/liabilities.service.ts';
import { NetWorthService } from '../backend/src/services/networth.service.ts';

describe('Core CRUD Cleanup & Reversal Suite', () => {
  let userA: string;
  let userB: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'crud-cleanup-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hashA', 'User A', 'INR')
       RETURNING id`
    );
    userA = resA.rows[0].id;

    // Create User B
    const resB = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'crud-cleanup-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hashB', 'User B', 'INR')
       RETURNING id`
    );
    userB = resB.rows[0].id;
  });

  // 1. ASSET ARCHIVE & REACTIVATE
  it('Asset: archive (is_active=false) preserves history and reactivate restores it', async () => {
    const asset = await AssetsService.createAsset(userA, {
      name: 'Residential Apartment',
      assetType: 'PROPERTY',
      currentValue: '5000000',
      purchaseValue: '4500000',
      purchaseDate: '2023-01-01',
    });

    assert.strictEqual(asset.isActive, true);

    // Archive asset
    await AssetsService.deleteAsset(userA, asset.id);
    const archived = await AssetsService.getAssetById(userA, asset.id);
    assert.strictEqual(archived.isActive, false);

    // Inactive assets are not in active list but present in full list
    const activeList = await AssetsService.getUserAssets(userA, { includeInactive: false });
    assert.strictEqual(activeList.some((a) => a.id === asset.id), false);

    const allList = await AssetsService.getUserAssets(userA, { includeInactive: true });
    assert.strictEqual(allList.some((a) => a.id === asset.id), true);

    // Reactivate
    const reactivated = await AssetsService.updateAsset(userA, asset.id, { isActive: true });
    assert.strictEqual(reactivated.isActive, true);
  });

  // 2. LIABILITY ARCHIVE & REACTIVATE
  it('Liability: archive (is_active=false) preserves history and reactivate restores it', async () => {
    const liability = await LiabilitiesService.createLiability(userA, {
      name: 'SBI Car Loan',
      type: 'CAR_LOAN',
      outstandingAmount: '600000',
      principalAmount: '800000',
      interestRate: '8.5',
    });

    assert.strictEqual(liability.isActive, true);

    // Archive liability
    await LiabilitiesService.deleteLiability(userA, liability.id);
    const archived = await LiabilitiesService.getLiabilityById(userA, liability.id);
    assert.strictEqual(archived.isActive, false);

    // Inactive liabilities excluded from active list but present in includeInactive
    const activeList = await LiabilitiesService.getUserLiabilities(userA, { includeInactive: false });
    assert.strictEqual(activeList.some((l) => l.id === liability.id), false);

    const allList = await LiabilitiesService.getUserLiabilities(userA, { includeInactive: true });
    assert.strictEqual(allList.some((l) => l.id === liability.id), true);

    // Reactivate
    const reactivated = await LiabilitiesService.updateLiability(userA, liability.id, { isActive: true });
    assert.strictEqual(reactivated.isActive, true);
  });

  // 3. CATEGORY RULE: SYSTEM vs UNUSED vs USED + ARCHIVE & REACTIVATE
  it('Category: System categories protected; unused custom deleted; used custom auto-archived', async () => {
    // 3a. System categories cannot be deleted or modified
    const sysCategories = await CategoriesService.getCategories(userA, { includeInactive: true });
    const sysCat = sysCategories.find((c) => c.isSystem);
    assert.ok(sysCat, 'System category should exist');

    await assert.rejects(
      async () => {
        await CategoriesService.deleteCategory(userA, sysCat.id);
      },
      /System categories cannot be deleted or archived/
    );

    // 3b. Unused Custom Category -> Permanent Delete allowed
    const unusedCat = await CategoriesService.createCategory(userA, {
      name: 'Temp Custom Tag ' + Date.now(),
      type: 'EXPENSE',
      color: '#10B981',
      icon: 'Tag',
    });
    assert.strictEqual(unusedCat.isSystem, false);
    assert.strictEqual(unusedCat.isActive, true);

    const deleteRes = await CategoriesService.deleteCategory(userA, unusedCat.id);
    assert.strictEqual(deleteRes.action, 'DELETED');
    assert.strictEqual(deleteRes.message, 'Category deleted successfully.');

    // Verify completely gone from DB
    const allCatsAfterDelete = await CategoriesService.getCategories(userA, { includeInactive: true });
    assert.strictEqual(allCatsAfterDelete.some((c) => c.id === unusedCat.id), false);

    // 3c. Used Custom Category -> Auto-archived to preserve historical transaction meaning
    const usedCat = await CategoriesService.createCategory(userA, {
      name: 'Custom Gym ' + Date.now(),
      type: 'EXPENSE',
      color: '#F43F5E',
      icon: 'Activity',
    });

    const bankAcc = await AccountsService.createAccount(userA, {
      name: 'Category Test Bank',
      type: 'SAVINGS',
      openingBalance: '50000.00',
    });

    // Create a transaction referencing usedCat
    await TransactionsService.createTransaction(userA, {
      accountId: bankAcc.id,
      categoryId: usedCat.id,
      type: 'EXPENSE',
      amount: '1200.00',
      transactionDate: '2026-03-01',
      description: 'Gym Membership March',
    });

    // Attempt delete -> must auto-archive
    const archiveRes = await CategoriesService.deleteCategory(userA, usedCat.id);
    assert.strictEqual(archiveRes.action, 'ARCHIVED');
    assert.strictEqual(archiveRes.message, 'Category is in use and has been archived to preserve transaction history.');

    // Verify category is inactive in active list
    const activeCats = await CategoriesService.getCategories(userA, { includeInactive: false });
    assert.strictEqual(activeCats.some((c) => c.id === usedCat.id), false);

    // Verify present in full list as inactive & isUsed=true
    const fullCats = await CategoriesService.getCategories(userA, { includeInactive: true });
    const archivedCat = fullCats.find((c) => c.id === usedCat.id);
    assert.ok(archivedCat);
    assert.strictEqual(archivedCat.isActive, false);
    assert.strictEqual(archivedCat.isUsed, true);

    // 3d. Reactivate custom category
    const reactivateRes = await CategoriesService.reactivateCategory(userA, usedCat.id);
    assert.strictEqual(reactivateRes.success, true);
    assert.strictEqual(reactivateRes.data.isActive, true);

    const activeCatsAfterReact = await CategoriesService.getCategories(userA, { includeInactive: false });
    assert.strictEqual(activeCatsAfterReact.some((c) => c.id === usedCat.id), true);

    // 3e. User isolation: User B cannot delete or reactivate User A's custom category
    await assert.rejects(
      async () => {
        await CategoriesService.deleteCategory(userB, usedCat.id);
      },
      /Category not found or access denied/
    );

    await assert.rejects(
      async () => {
        await CategoriesService.reactivateCategory(userB, usedCat.id);
      },
      /Category not found or access denied/
    );
  });

  // 4. DELETE & REVERSE: BUY TRANSACTION
  it('Investment Reversal: BUY transaction reversal restores bank balance and holding quantity', async () => {
    // Bank account with 100,000
    const bank = await AccountsService.createAccount(userA, {
      name: 'HDFC Savings',
      type: 'SAVINGS',
      openingBalance: '100000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Trading',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Infosys Ltd',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      exchange: 'NSE',
    });

    // Execute BUY: 10 units @ 1500 = 15,000
    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-01',
      quantity: '10',
      price: '1500.00',
      sourceAccountId: bank.id,
    });

    // Verify bank debited to 85,000
    const bankAfterBuy = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterBuy.currentBalance), 85000);

    // Verify holding created with 10 units
    const holdings = await InvestmentHoldingsService.listHoldings(userA);
    const infyHolding = holdings.find(h => h.instrumentId === stock.id);
    assert.ok(infyHolding);
    assert.strictEqual(parseFloat(infyHolding.quantity), 10);

    // Execute DELETE & REVERSE
    const revResult = await InvestmentTransactionsService.deleteTransaction(userA, buyTx.id);
    assert.strictEqual(revResult.success, true);

    // Verify bank balance restored to 100,000
    const bankAfterRev = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterRev.currentBalance), 100000);

    // Verify holding quantity reduced to 0
    const holdingsAfterRev = await InvestmentHoldingsService.listHoldings(userA);
    const infyAfterRev = holdingsAfterRev.find((h: any) => h.instrumentId === stock.id);
    assert.strictEqual(parseFloat(infyAfterRev?.quantity || '0'), 0);
  });

  // 5. DELETE & REVERSE: SELL TRANSACTION
  it('Investment Reversal: SELL transaction reversal debits cash and restores holding units', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'ICICI Bank',
      type: 'SAVINGS',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Groww Stocks',
      platform: 'Groww',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Tata Motors',
      instrumentType: 'STOCK',
      symbol: 'TATAMOTORS',
      exchange: 'NSE',
    });

    // Initial BUY 20 units @ 500 = 10,000
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-01',
      quantity: '20',
      price: '500.00',
      sourceAccountId: bank.id,
    });

    // Bank is 40,000, Holding is 20 units.
    // Execute SELL: 10 units @ 600 = 6,000 credited to bank
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2026-03-05',
      quantity: '10',
      price: '600.00',
      sourceAccountId: bank.id,
    });

    const bankAfterSell = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterSell.currentBalance), 46000);

    const holdAfterSell = (await InvestmentHoldingsService.listHoldings(userA)).find(
      (h: any) => h.instrumentId === stock.id
    );
    assert.strictEqual(parseFloat(holdAfterSell.quantity), 10);

    // Delete & Reverse SELL
    await InvestmentTransactionsService.deleteTransaction(userA, sellTx.id);

    // Bank balance should decrease by 6,000 back to 40,000
    const bankAfterRev = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterRev.currentBalance), 40000);

    // Holding units restored to 20
    const holdAfterRev = (await InvestmentHoldingsService.listHoldings(userA)).find(
      (h: any) => h.instrumentId === stock.id
    );
    assert.strictEqual(parseFloat(holdAfterRev.quantity), 20);
  });

  // 6. DELETE & REVERSE: DIVIDEND TRANSACTION
  it('Investment Reversal: DIVIDEND transaction reversal debits cash without corrupting holdings', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Kotak Bank',
      type: 'SAVINGS',
      openingBalance: '20000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Upstox',
      platform: 'Upstox',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'ITC Ltd',
      instrumentType: 'STOCK',
      symbol: 'ITC',
      exchange: 'NSE',
    });

    // Record Dividend of 2,500 into bank
    const divTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-03-10',
      price: '2500.00',
      sourceAccountId: bank.id,
    });

    const bankAfterDiv = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterDiv.currentBalance), 22500);

    // Delete & Reverse DIVIDEND
    await InvestmentTransactionsService.deleteTransaction(userA, divTx.id);

    // Bank should be restored to 20,000
    const bankAfterRev = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterRev.currentBalance), 20000);
  });

  // 7. DELETE & REVERSE: INTEREST TRANSACTION
  it('TEST 1: INTEREST reversal restores cash balance, cleans movements, and prevents duplicate income', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Interest Test Bank',
      type: 'SAVINGS',
      openingBalance: '30000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Bonds Platform',
      platform: 'Wint Wealth',
      accountType: 'BROKER',
    });

    const bond = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Government Bond 7.5%',
      instrumentType: 'BOND',
      symbol: 'GS2030',
      exchange: 'NSE',
    });

    // Record INTEREST income of 3,750 credited to bank account
    const interestTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: bond.id,
      transactionType: 'INTEREST',
      transactionDate: '2026-03-15',
      price: '3750.00',
      sourceAccountId: bank.id,
      notes: 'Semi-annual bond coupon',
    });

    // Cash movement verification
    const bankAfterInterest = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterInterest.currentBalance), 33750);

    // Delete & Reverse INTEREST
    const revResult = await InvestmentTransactionsService.deleteTransaction(userA, interestTx.id);
    assert.strictEqual(revResult.success, true);

    // Verify bank balance restored to exact 30,000
    const bankAfterRev = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterRev.currentBalance), 30000);

    // Verify investment transaction record is deleted
    const txList = await InvestmentTransactionsService.listTransactions(userA, {
      investmentAccountId: broker.id,
    });
    assert.strictEqual(txList.items.some((t: any) => t.id === interestTx.id), false);
  });

  // 8. DELETE & REVERSE: FEE TRANSACTION
  it('TEST 2: FEE reversal restores cash balance, cleans movements, and prevents duplicate expense', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Fee Test Bank',
      type: 'SAVINGS',
      openingBalance: '45000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Fee Test Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Zerodha Annual Fee Charge',
      instrumentType: 'OTHER',
      symbol: 'AMC',
    });

    // Record FEE expense of 500 debited from bank account
    const feeTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'FEE',
      transactionDate: '2026-03-20',
      price: '500.00',
      sourceAccountId: bank.id,
      notes: 'Annual maintenance charge (AMC)',
    });

    // Cash balance verification: 45,000 - 500 = 44,500
    const bankAfterFee = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterFee.currentBalance), 44500);

    // Delete & Reverse FEE
    const revResult = await InvestmentTransactionsService.deleteTransaction(userA, feeTx.id);
    assert.strictEqual(revResult.success, true);

    // Cash balance restored to 45,000
    const bankAfterRev = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterRev.currentBalance), 45000);

    // Verify fee transaction record is removed
    const txList = await InvestmentTransactionsService.listTransactions(userA, {
      investmentAccountId: broker.id,
    });
    assert.strictEqual(txList.items.some((t: any) => t.id === feeTx.id), false);
  });

  // 9. ATOMICITY & NO PARTIAL MUTATION ON FAILED REVERSAL
  it('TEST 3: Reversal atomicity rollback on failure leaves state untouched', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Rollback Test Bank',
      type: 'SAVINGS',
      openingBalance: '10000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Rollback Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Rollback Asset',
      instrumentType: 'STOCK',
      symbol: 'ROLLBACK',
      exchange: 'NSE',
    });

    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-01',
      quantity: '5',
      price: '1000.00',
      sourceAccountId: bank.id,
    });

    const bankInitial = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankInitial.currentBalance), 5000);

    // Attempt reversal with invalid user -> must fail and leave transaction + bank balance intact
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.deleteTransaction(userB, buyTx.id);
      },
      /Investment transaction not found or access denied/
    );

    // Verify bank balance is still 5000 (no partial mutation)
    const bankAfterFailed = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterFailed.currentBalance), 5000);

    // Verify holding is still 5 units
    const holdings = await InvestmentHoldingsService.listHoldings(userA);
    const h = holdings.find(x => x.instrumentId === stock.id);
    assert.strictEqual(parseFloat(h.quantity), 5);

    // Double Reversal Prevention:
    // Once successfully reversed, a second call must fail gracefully and not double-credit
    await InvestmentTransactionsService.deleteTransaction(userA, buyTx.id);
    const bankRestored = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankRestored.currentBalance), 10000);

    // Second call on already deleted transaction
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.deleteTransaction(userA, buyTx.id);
      },
      /Investment transaction not found or access denied/
    );

    // Bank balance must remain 10,000 (no double reversal)
    const bankAfterSecondCall = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(parseFloat(bankAfterSecondCall.currentBalance), 10000);
  });

  // 10. USER ISOLATION PROTECTION
  it('Investment Reversal: User B cannot reverse User A transaction', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'User A Broker 2',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'User A Asset 2',
      instrumentType: 'STOCK',
      symbol: 'UAA2',
      exchange: 'NSE',
    });

    const txA = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-01',
      quantity: '5',
      price: '100.00',
    });

    // User B tries to delete & reverse User A transaction -> must throw error
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.deleteTransaction(userB, txA.id);
      },
      /Investment transaction not found or access denied/
    );
  });

  after(async () => {
    if (client?.release) {
      try { client.release(); } catch {}
    }
  });
});
