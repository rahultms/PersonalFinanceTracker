import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { closeDb, getRawPgClient } from './index.ts';
import { runMigrations } from './migrate.ts';
import { env } from '../config/env.ts';
import { logSafeServerError } from '../middleware/error.middleware.ts';
import {
  PRIMARY_DEMO_EMAIL,
  assertAllowedDemoEmail,
  assertCliDemoAllowed,
  assertDemoOperationAllowed,
  isDirectScriptExecution,
  resolveRuntimeDemoPassword,
} from '../utils/demo-seed-guard.ts';

export function getDemoCredentials(): { email: string; password: string } {
  const email = assertAllowedDemoEmail(PRIMARY_DEMO_EMAIL);
  const password = resolveRuntimeDemoPassword(process.env);
  return { email, password };
}

export async function seedDemoData() {
  assertDemoOperationAllowed(process.env);
  const { email: demoEmail, password: demoPassword } = getDemoCredentials();
  assertAllowedDemoEmail(demoEmail);

  console.log('Seeding Demo Financial Data...');
  await runMigrations();
  const client = await getRawPgClient();

  const passwordHash = await bcrypt.hash(demoPassword, env.bcryptRounds);

  // Check if demo user already exists, or create
  let userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [demoEmail]);
  let userId: string;

  if (userRes.rows.length === 0) {
    userId = crypto.randomUUID();
    await client.query(
      `INSERT INTO users (id, name, email, password_hash, currency, timezone)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, 'Rahul Sharma', demoEmail, passwordHash, 'INR', 'Asia/Kolkata']
    );
  } else {
    userId = userRes.rows[0].id;
    await client.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [passwordHash, userId]
    );
    // Clear existing data for clean seed
    await client.query(`DELETE FROM transactions WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM accounts WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM assets WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM liabilities WHERE user_id = $1`, [userId]);
  }

  // 1. Create Accounts
  const hdfcId = crypto.randomUUID();
  await client.query(
    `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [hdfcId, userId, 'HDFC Salary Account', 'BANK', 'HDFC Bank', '120000.00', '185000.00', 'INR', true]
  );

  const sbiId = crypto.randomUUID();
  await client.query(
    `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [sbiId, userId, 'SBI Emergency Savings', 'BANK', 'State Bank of India', '30000.00', '45000.00', 'INR', true]
  );

  const cashId = crypto.randomUUID();
  await client.query(
    `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [cashId, userId, 'Cash in Hand', 'CASH', 'Physical Wallet', '10000.00', '12500.00', 'INR', true]
  );

  const cardId = crypto.randomUUID();
  await client.query(
    `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [cardId, userId, 'Amazon Pay ICICI Card', 'CREDIT_CARD', 'ICICI Bank', '0.00', '-18200.00', 'INR', true]
  );

  const walletId = crypto.randomUUID();
  await client.query(
    `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [walletId, userId, 'UPI / PayTM Wallet', 'WALLET', 'PayTM Payments', '2000.00', '4200.00', 'INR', true]
  );

  // 2. Fetch categories for referencing
  const catRes = await client.query(`SELECT id, name, type FROM categories WHERE is_system = TRUE`);
  const catMap: Record<string, string> = {};
  catRes.rows.forEach((c: any) => {
    catMap[c.name] = c.id;
  });

  // 3. Create Transactions (Current Month & Recent)
  const now = new Date();
  const getIsoDate = (daysAgo: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    return d.toISOString();
  };

  const demoTransactions = [
    {
      accountId: hdfcId,
      categoryId: catMap['Salary'],
      type: 'INCOME',
      amount: '125000.00',
      date: getIsoDate(1),
      description: 'Monthly Tech Lead Salary Credit',
      notes: 'Direct deposit from employer'
    },
    {
      accountId: hdfcId,
      categoryId: catMap['Bonus'],
      type: 'INCOME',
      amount: '35000.00',
      date: getIsoDate(10),
      description: 'Quarterly Performance Bonus',
      notes: 'Q2 excellence recognition'
    },
    {
      accountId: hdfcId,
      categoryId: catMap['EMI & Loan Payment'],
      type: 'EXPENSE',
      amount: '44500.00',
      date: getIsoDate(3),
      description: 'HDFC Home Loan Auto-Debit EMI',
      notes: 'Monthly loan installment'
    },
    {
      accountId: hdfcId,
      categoryId: catMap['Rent & Housing'],
      type: 'EXPENSE',
      amount: '8500.00',
      date: getIsoDate(5),
      description: 'Society Maintenance & Water Charges',
      notes: 'Apartment monthly dues'
    },
    {
      accountId: cardId,
      categoryId: catMap['Groceries'],
      type: 'EXPENSE',
      amount: '6850.00',
      date: getIsoDate(4),
      description: 'Blinkit & Nature Basket Organic Groceries',
      notes: 'Weekly kitchen restock'
    },
    {
      accountId: cardId,
      categoryId: catMap['Food & Dining'],
      type: 'EXPENSE',
      amount: '3420.00',
      date: getIsoDate(6),
      description: 'Family Weekend Dinner at Spice Terrace',
      notes: 'Celebration dinner'
    },
    {
      accountId: hdfcId,
      categoryId: catMap['Bills & Utilities'],
      type: 'EXPENSE',
      amount: '4200.00',
      date: getIsoDate(7),
      description: 'Electricity & High-speed Fiber Broadband',
      notes: 'Airtel Xstream & BESCOM'
    },
    {
      accountId: hdfcId,
      destinationAccountId: sbiId,
      type: 'TRANSFER',
      amount: '20000.00',
      date: getIsoDate(8),
      description: 'Monthly Transfer to Emergency Reserve',
      notes: 'Disciplined savings transfer'
    },
    {
      accountId: walletId,
      categoryId: catMap['Travel & Transport'],
      type: 'EXPENSE',
      amount: '1250.00',
      date: getIsoDate(2),
      description: 'Uber & Metro Commute to Work',
      notes: 'Weekly transit passes'
    },
    {
      accountId: cashId,
      categoryId: catMap['Other Expense'],
      type: 'EXPENSE',
      amount: '800.00',
      date: getIsoDate(9),
      description: 'Local Artisan Market & Fresh Produce',
      notes: 'Cash payment'
    },
  ];

  for (const tx of demoTransactions) {
    const txId = crypto.randomUUID();
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, destination_account_id, category_id, type, amount, transaction_date, description, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        txId,
        userId,
        tx.accountId,
        tx.destinationAccountId || null,
        tx.categoryId || null,
        tx.type,
        tx.amount,
        tx.date,
        tx.description,
        tx.notes
      ]
    );
  }

  // 4. Create Physical Assets
  const demoAssets = [
    {
      name: '2BHK Luxury High-Rise Apartment',
      assetType: 'PROPERTY',
      purchaseValue: '6500000.00',
      currentValue: '8250000.00',
      purchaseDate: '2021-04-15T00:00:00Z',
      notes: 'Prime location, Whitefield Bangalore. Recent valuation report.',
      isActive: true,
    },
    {
      name: 'Hyundai Creta SX Turbo 1.5L',
      assetType: 'VEHICLE',
      purchaseValue: '1650000.00',
      currentValue: '1180000.00',
      purchaseDate: '2022-09-20T00:00:00Z',
      notes: 'Comprehensive insurance, 28,000 km driven.',
      isActive: true,
    },
    {
      name: 'Physical 24K Gold Bullion Bars (50g)',
      assetType: 'GOLD',
      purchaseValue: '280000.00',
      currentValue: '395000.00',
      purchaseDate: '2020-11-12T00:00:00Z',
      notes: 'Bank locker custody with hallmark certification.',
      isActive: true,
    },
    {
      name: 'MacBook Pro M3 Max & 4K Setup',
      assetType: 'ELECTRONICS',
      purchaseValue: '310000.00',
      currentValue: '240000.00',
      purchaseDate: '2023-12-05T00:00:00Z',
      notes: 'Professional engineering workstation.',
      isActive: true,
    },
  ];

  for (const ast of demoAssets) {
    const astId = crypto.randomUUID();
    await client.query(
      `INSERT INTO assets (id, user_id, name, asset_type, purchase_value, current_value, purchase_date, notes, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [astId, userId, ast.name, ast.assetType, ast.purchaseValue, ast.currentValue, ast.purchaseDate, ast.notes, ast.isActive]
    );
  }

  // 5. Create Liabilities
  const demoLiabilities = [
    {
      name: 'HDFC Home Loan (Apartment)',
      type: 'HOME_LOAN',
      principalAmount: '5000000.00',
      outstandingAmount: '3850000.00',
      interestRate: '8.40',
      emiAmount: '44500.00',
      startDate: '2021-05-01T00:00:00Z',
      endDate: '2041-04-30T00:00:00Z',
      notes: 'Floating rate mortgage, auto-debit linked to salary account.',
      isActive: true,
    },
    {
      name: 'ICICI Auto Loan (Creta)',
      type: 'CAR_LOAN',
      principalAmount: '1000000.00',
      outstandingAmount: '420000.00',
      interestRate: '8.90',
      emiAmount: '18200.00',
      startDate: '2022-10-01T00:00:00Z',
      endDate: '2027-09-30T00:00:00Z',
      notes: 'Fixed interest vehicle finance.',
      isActive: true,
    },
  ];

  for (const lia of demoLiabilities) {
    const liaId = crypto.randomUUID();
    await client.query(
      `INSERT INTO liabilities (id, user_id, name, type, principal_amount, outstanding_amount, interest_rate, emi_amount, start_date, end_date, notes, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        liaId,
        userId,
        lia.name,
        lia.type,
        lia.principalAmount,
        lia.outstandingAmount,
        lia.interestRate,
        lia.emiAmount,
        lia.startDate,
        lia.endDate,
        lia.notes,
        lia.isActive,
      ]
    );
  }

  // 6. Record Historical Snapshots for Net Worth History
  const todayStr = new Date().toISOString().split('T')[0];
  const snapId = crypto.randomUUID();
  await client.query(
    `INSERT INTO net_worth_snapshots (id, user_id, snapshot_date, account_value, asset_value, liability_value, investment_value, net_worth)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id, snapshot_date) DO NOTHING`,
    [snapId, userId, todayStr, '228500.00', '10065000.00', '4270000.00', '0.00', '6023500.00']
  );

  console.log(`Demo financial data seeded successfully for ${demoEmail}!`);
  return { userId, email: demoEmail };
}

export interface SeedDemoDataCliOptions {
  envMap?: NodeJS.ProcessEnv;
  closeDatabase?: boolean;
  seedFn?: () => Promise<{ userId: string; email: string }>;
}

export async function runSeedDemoDataCli(options: SeedDemoDataCliOptions = {}) {
  const envMap = options.envMap ?? process.env;
  assertCliDemoAllowed('db:seed', envMap);

  const shouldCloseDb = options.closeDatabase ?? true;
  const doSeed = options.seedFn ?? seedDemoData;
  try {
    return await doSeed();
  } finally {
    if (shouldCloseDb) {
      await closeDb().catch(() => {});
    }
  }
}

// Allow direct execution
if (isDirectScriptExecution('backend/src/db/seed.ts')) {
  runSeedDemoDataCli()
    .then(() => {
      console.log('Seed finished successfully.');
      process.exit(0);
    })
    .catch((err) => {
      logSafeServerError('CLI:Seed', err);
      process.exit(1);
    });
}
