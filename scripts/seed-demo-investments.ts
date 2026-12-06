import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { closeDb, getRawPgClient } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { env } from '../backend/src/config/env.ts';
import { logSafeServerError } from '../backend/src/middleware/error.middleware.ts';
import {
  DemoSeedGuardError,
  INVESTMENT_DEMO_EMAIL,
  assertAllowedDemoEmail,
  assertCliDemoAllowed,
  assertDemoOperationAllowed,
  isDirectScriptExecution,
  resolveCliServerUrl,
  resolveRuntimeDemoPassword,
  validateLocalDemoServerUrl,
} from '../backend/src/utils/demo-seed-guard.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';
import { resetDemoInvestments } from './reset-demo-investments.ts';

export const DEMO_USER_EMAIL = INVESTMENT_DEMO_EMAIL;

export async function seedDemoInvestments(demoEmail = DEMO_USER_EMAIL) {
  assertDemoOperationAllowed(process.env);
  const normalizedDemoEmail = assertAllowedDemoEmail(demoEmail);

  console.log(`[SEED DEMO] Seeding isolated demo investment dataset for ${normalizedDemoEmail}...`);
  await runMigrations();
  const client = await getRawPgClient();

  // 1. Check or create demo user (never use hardcoded credentials)
  let userRes = await client.query(`SELECT id, name, email FROM users WHERE email = $1`, [
    normalizedDemoEmail,
  ]);
  let userId: string;

  if (userRes.rows.length === 0) {
    const demoPassword = resolveRuntimeDemoPassword(process.env);
    const passwordHash = await bcrypt.hash(demoPassword, env.bcryptRounds);
    userId = crypto.randomUUID();
    await client.query(
      `INSERT INTO users (id, name, email, password_hash, currency, timezone)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, 'Demo Investor', normalizedDemoEmail, passwordHash, 'INR', 'Asia/Kolkata']
    );
    console.log(`[SEED DEMO] Created demo user: ${normalizedDemoEmail} (${userId})`);
  } else {
    userId = userRes.rows[0].id;
    console.log(`[SEED DEMO] Found existing demo user: ${normalizedDemoEmail} (${userId})`);
    // Idempotent: Purge previous demo investment data for this user
    await resetDemoInvestments(normalizedDemoEmail);
  }

  // 2. Ensure a linked Bank Account exists for double-entry cash movements
  const bankAccRes = await client.query(
    `SELECT id FROM accounts WHERE user_id = $1 AND name = $2 LIMIT 1`,
    [userId, 'Demo Bank Account']
  );
  let bankAccountId: string;
  if (bankAccRes.rows.length === 0) {
    bankAccountId = crypto.randomUUID();
    await client.query(
      `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [bankAccountId, userId, 'Demo Bank Account', 'BANK', 'Demo Bank', '500000.00', '500000.00', 'INR', true]
    );
  } else {
    bankAccountId = bankAccRes.rows[0].id;
    // Reset balance to opening baseline
    await client.query(
      `UPDATE accounts SET current_balance = '500000.00', opening_balance = '500000.00' WHERE id = $1`,
      [bankAccountId]
    );
  }

  // 3. Create Demo Investment Account
  const investAcc = await InvestmentAccountsService.createAccount(userId, {
    name: 'Demo Investment Account',
    platform: 'Demo Broker',
    accountType: 'BROKER',
    currency: 'INR',
  });
  const investmentAccountId = investAcc.id;
  console.log(`[SEED DEMO] Created Demo Investment Account: ${investmentAccountId}`);

  // 4. Create Demo Instruments spanning Asset Classes and Equity Categories
  // (1) TCS - Equity: Large Cap (Stock)
  let tcs = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: 'TCS',
    instrumentType: 'STOCK',
    exchange: 'NSE',
    isin: 'INE467B01029',
  });
  if (!tcs) {
    tcs = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Tata Consultancy Services Ltd',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      isin: 'INE467B01029',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'Equity',
      category: 'Large Cap',
    });
  }

  // (2) NIFTYBEES - Equity: Index (ETF)
  let niftybees = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: 'NIFTYBEES',
    instrumentType: 'ETF',
    exchange: 'NSE',
    isin: 'INF732E01015',
  });
  if (!niftybees) {
    niftybees = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Nippon India Nifty 50 BeES ETF',
      instrumentType: 'ETF',
      symbol: 'NIFTYBEES',
      isin: 'INF732E01015',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'Equity',
      category: 'Index',
    });
  }

  // (3) Parag Parikh Flexi Cap Fund - Equity: Flexi Cap (Mutual Fund)
  let mutualFund = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: '122639',
    instrumentType: 'MUTUAL_FUND',
    isin: 'INF879O01019',
  });
  if (!mutualFund) {
    mutualFund = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
      instrumentType: 'MUTUAL_FUND',
      symbol: '122639',
      isin: 'INF879O01019',
      currency: 'INR',
      assetClass: 'Equity',
      category: 'Flexi Cap',
    });
  }

  // (4) Nippon India Small Cap Fund - Equity: Small Cap (Mutual Fund)
  let smallCapFund = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: '118778',
    instrumentType: 'MUTUAL_FUND',
    isin: 'INF204K01W08',
  });
  if (!smallCapFund) {
    smallCapFund = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Nippon India Small Cap Fund - Direct Plan - Growth',
      instrumentType: 'MUTUAL_FUND',
      symbol: '118778',
      isin: 'INF204K01W08',
      currency: 'INR',
      assetClass: 'Equity',
      category: 'Small Cap',
    });
  }

  // (5) GOLDBEES - Gold: Commodity ETF (Gold)
  let goldBees = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: 'GOLDBEES',
    instrumentType: 'ETF',
    exchange: 'NSE',
    isin: 'INF732E01031',
  });
  if (!goldBees) {
    goldBees = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Nippon India ETF Gold BeES',
      instrumentType: 'ETF',
      symbol: 'GOLDBEES',
      isin: 'INF732E01031',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'Gold',
      category: 'Gold ETF',
    });
  }

  // (6) SILVERBEES - Silver: Commodity ETF (Silver)
  let silverBees = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: 'SILVERBEES',
    instrumentType: 'ETF',
    exchange: 'NSE',
    isin: 'INF732E01080',
  });
  if (!silverBees) {
    silverBees = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Nippon India Silver ETF',
      instrumentType: 'ETF',
      symbol: 'SILVERBEES',
      isin: 'INF732E01080',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'Silver',
      category: 'Silver ETF',
    });
  }

  // (7) HDFC Short Term Debt Fund - Debt (Mutual Fund)
  let debtFund = await InvestmentInstrumentsService.findActiveInstrument(userId, {
    symbol: '119062',
    instrumentType: 'MUTUAL_FUND',
    isin: 'INF179K01BF4',
  });
  if (!debtFund) {
    debtFund = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'HDFC Short Term Debt Fund - Direct Plan - Growth',
      instrumentType: 'MUTUAL_FUND',
      symbol: '119062',
      isin: 'INF179K01BF4',
      currency: 'INR',
      assetClass: 'Debt',
      category: 'Short Term Debt',
    });
  }

  // 5. Record Dated Investment Transactions in Chronological Order (2024, 2025, 2026)

  // --- YEAR 2024 TRANSACTIONS ---
  // (1) 2024-02-15: TCS BUY (10 shares @ ₹3,000, fee ₹100, gross ₹30,000, net ₹30,100)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-02-15T10:00:00.000Z',
    quantity: '10',
    price: '3000.00',
    grossAmount: '30000.00',
    fees: '100.00',
    taxes: '0.00',
    netAmount: '30100.00',
    notes: 'Demo 2024 BUY: 10 TCS shares @ ₹3,000 + ₹100 fee',
  });

  // (2) 2024-03-10: NIFTYBEES BUY (50 units @ ₹220, gross ₹11,000, net ₹11,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: niftybees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-03-10T10:00:00.000Z',
    quantity: '50',
    price: '220.00',
    grossAmount: '11000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '11000.00',
    notes: 'Demo 2024 BUY: 50 NIFTYBEES units @ ₹220',
  });

  // (3) 2024-04-15: Parag Parikh Flexi Cap Fund BUY (100 units @ NAV ₹480, gross ₹48,000, net ₹48,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: mutualFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-04-15T10:00:00.000Z',
    quantity: '100',
    price: '480.00',
    grossAmount: '48000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '48000.00',
    notes: 'Demo 2024 BUY: 100 Flexi Cap units @ NAV ₹480',
  });

  // (4) 2024-05-20: GOLDBEES BUY (300 units @ ₹55, gross ₹16,500, net ₹16,500)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: goldBees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-05-20T10:00:00.000Z',
    quantity: '300',
    price: '55.00',
    grossAmount: '16500.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '16500.00',
    notes: 'Demo 2024 BUY: 300 Gold ETF units @ ₹55',
  });

  // (5) 2024-06-15: SILVERBEES BUY (200 units @ ₹75, gross ₹15,000, net ₹15,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: silverBees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-06-15T10:00:00.000Z',
    quantity: '200',
    price: '75.00',
    grossAmount: '15000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '15000.00',
    notes: 'Demo 2024 BUY: 200 Silver ETF units @ ₹75',
  });

  // (6) 2024-07-10: TCS DIVIDEND (₹500 net income)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'DIVIDEND',
    transactionDate: '2024-07-10T10:00:00.000Z',
    quantity: '0',
    price: '0.00',
    grossAmount: '500.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '500.00',
    notes: 'Demo 2024 DIVIDEND: TCS interim dividend ₹500',
  });

  // (7) 2024-08-20: HDFC Short Term Debt Fund BUY (500 units @ NAV ₹30, gross ₹15,000, net ₹15,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: debtFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-08-20T10:00:00.000Z',
    quantity: '500',
    price: '30.00',
    grossAmount: '15000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '15000.00',
    notes: 'Demo 2024 BUY: 500 Debt Fund units @ NAV ₹30',
  });

  // (8) 2024-09-15: Nippon India Small Cap Fund BUY (200 units @ NAV ₹120, gross ₹24,000, net ₹24,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: smallCapFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2024-09-15T10:00:00.000Z',
    quantity: '200',
    price: '120.00',
    grossAmount: '24000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '24000.00',
    notes: 'Demo 2024 BUY: 200 Small Cap Fund units @ NAV ₹120',
  });

  // (9) 2024-11-10: NIFTYBEES PARTIAL PROFITABLE SELL (20 units @ ₹245, fee ₹20, gross ₹4,900, net ₹4,880)
  // Realized gain: 4,880 - (20 * 220) = +₹480 profit; remaining 30 units held
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: niftybees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'SELL',
    transactionDate: '2024-11-10T10:00:00.000Z',
    quantity: '20',
    price: '245.00',
    grossAmount: '4900.00',
    fees: '20.00',
    taxes: '0.00',
    netAmount: '4880.00',
    notes: 'Demo 2024 PARTIAL SELL (PROFIT): 20 NIFTYBEES units @ ₹245 - ₹20 fee',
  });

  // --- YEAR 2025 TRANSACTIONS ---
  // (10) 2025-01-20: TCS BUY (5 shares @ ₹3,400, fee ₹50, gross ₹17,000, net ₹17,050)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2025-01-20T10:00:00.000Z',
    quantity: '5',
    price: '3400.00',
    grossAmount: '17000.00',
    fees: '50.00',
    taxes: '0.00',
    netAmount: '17050.00',
    notes: 'Demo 2025 BUY: 5 TCS shares @ ₹3,400 + ₹50 fee',
  });

  // (11) 2025-03-15: NIFTYBEES BUY (20 units @ ₹260, gross ₹5,200, net ₹5,200)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: niftybees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2025-03-15T10:00:00.000Z',
    quantity: '20',
    price: '260.00',
    grossAmount: '5200.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '5200.00',
    notes: 'Demo 2025 BUY: 20 NIFTYBEES units @ ₹260',
  });

  // (12) 2025-04-10: SILVERBEES PARTIAL LOSS SELL (100 units @ ₹68, fee ₹20, gross ₹6,800, net ₹6,780)
  // Cost: 100 @ ₹75 = ₹7,500; Net = ₹6,780; Realized loss = -₹720; remaining 100 units held
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: silverBees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'SELL',
    transactionDate: '2025-04-10T10:00:00.000Z',
    quantity: '100',
    price: '68.00',
    grossAmount: '6800.00',
    fees: '20.00',
    taxes: '0.00',
    netAmount: '6780.00',
    notes: 'Demo 2025 PARTIAL SELL (LOSS): 100 Silver ETF units @ ₹68 - ₹20 fee',
  });

  // (13) 2025-06-15: GOLDBEES BUY (100 units @ ₹62, gross ₹6,200, net ₹6,200)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: goldBees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2025-06-15T10:00:00.000Z',
    quantity: '100',
    price: '62.00',
    grossAmount: '6200.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '6200.00',
    notes: 'Demo 2025 BUY: 100 Gold ETF units @ ₹62',
  });

  // (14) 2025-07-25: TCS DIVIDEND (₹750 net income)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'DIVIDEND',
    transactionDate: '2025-07-25T10:00:00.000Z',
    quantity: '0',
    price: '0.00',
    grossAmount: '750.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '750.00',
    notes: 'Demo 2025 DIVIDEND: TCS final dividend ₹750',
  });

  // (15) 2025-09-10: Small Cap Fund BUY (100 units @ NAV ₹140, gross ₹14,000, net ₹14,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: smallCapFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2025-09-10T10:00:00.000Z',
    quantity: '100',
    price: '140.00',
    grossAmount: '14000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '14000.00',
    notes: 'Demo 2025 BUY: 100 Small Cap Fund units @ NAV ₹140',
  });

  // (16) 2025-10-15: TCS PARTIAL PROFIT SELL (5 shares @ ₹3,600, fee ₹50, gross ₹18,000, net ₹17,950)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'SELL',
    transactionDate: '2025-10-15T10:00:00.000Z',
    quantity: '5',
    price: '3600.00',
    grossAmount: '18000.00',
    fees: '50.00',
    taxes: '0.00',
    netAmount: '17950.00',
    notes: 'Demo 2025 PARTIAL SELL (PROFIT): 5 TCS shares @ ₹3,600 - ₹50 fee',
  });

  // (17) 2025-11-20: HDFC Short Term Debt Fund DIVIDEND (₹450 net income)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: debtFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'DIVIDEND',
    transactionDate: '2025-11-20T10:00:00.000Z',
    quantity: '0',
    price: '0.00',
    grossAmount: '450.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '450.00',
    notes: 'Demo 2025 DIVIDEND: HDFC Short Term Debt payout ₹450',
  });

  // --- YEAR 2026 TRANSACTIONS ---
  // (18) 2026-01-15: Parag Parikh Flexi Cap Fund BUY (20 units @ NAV ₹550, gross ₹11,000, net ₹11,000)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: mutualFund.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2026-01-15T10:00:00.000Z',
    quantity: '20',
    price: '550.00',
    grossAmount: '11000.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '11000.00',
    notes: 'Demo 2026 BUY: 20 Flexi Cap units @ NAV ₹550',
  });

  // (19) 2026-02-10: NIFTYBEES BUY (10 units @ ₹280, gross ₹2,800, net ₹2,800)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: niftybees.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2026-02-10T10:00:00.000Z',
    quantity: '10',
    price: '280.00',
    grossAmount: '2800.00',
    fees: '0.00',
    taxes: '0.00',
    netAmount: '2800.00',
    notes: 'Demo 2026 BUY: 10 NIFTYBEES units @ ₹280',
  });

  // (20) 2026-03-01: TCS BUY (2 shares @ ₹3,800, fee ₹20, gross ₹7,600, net ₹7,620)
  await InvestmentTransactionsService.recordTransaction(userId, {
    investmentAccountId,
    instrumentId: tcs.id,
    sourceAccountId: bankAccountId,
    transactionType: 'BUY',
    transactionDate: '2026-03-01T10:00:00.000Z',
    quantity: '2',
    price: '3800.00',
    grossAmount: '7600.00',
    fees: '20.00',
    taxes: '0.00',
    netAmount: '7620.00',
    notes: 'Demo 2026 BUY: 2 TCS shares @ ₹3,800 + ₹20 fee',
  });

  // 6. Record Multi-Year Demo Market Prices (source: DEMO)
  // Providing historical points at 2024 Year-End, 2025 Year-End, and Current Period

  // --- 2024 Year-End Prices (2024-12-31) ---
  const priceDate2024 = '2024-12-31T20:00:00.000Z';
  await MarketDataService.recordPrice(userId, tcs.id, {
    price: '3350.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, niftybees.id, {
    price: '248.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, mutualFund.id, {
    price: '530.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, smallCapFund.id, {
    price: '142.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, goldBees.id, {
    price: '61.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, silverBees.id, {
    price: '72.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });
  await MarketDataService.recordPrice(userId, debtFund.id, {
    price: '31.2000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2024,
  });

  // --- 2025 Year-End Prices (2025-12-31) ---
  const priceDate2025 = '2025-12-31T20:00:00.000Z';
  await MarketDataService.recordPrice(userId, tcs.id, {
    price: '3750.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, niftybees.id, {
    price: '278.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, mutualFund.id, {
    price: '590.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, smallCapFund.id, {
    price: '168.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, goldBees.id, {
    price: '70.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, silverBees.id, {
    price: '69.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });
  await MarketDataService.recordPrice(userId, debtFund.id, {
    price: '32.8000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDate2025,
  });

  // --- Current / 2026 Period Prices ---
  const priceDateCurrent = new Date().toISOString();
  await MarketDataService.recordPrice(userId, tcs.id, {
    price: '3920.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, niftybees.id, {
    price: '295.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, mutualFund.id, {
    price: '615.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, smallCapFund.id, {
    price: '175.0000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, goldBees.id, {
    price: '74.50',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, silverBees.id, {
    price: '76.00',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });
  await MarketDataService.recordPrice(userId, debtFund.id, {
    price: '33.6000',
    currency: 'INR',
    source: 'DEMO',
    priceTimestamp: priceDateCurrent,
  });

  // 7. Verify portfolio calculation output
  const summary = await PortfolioService.getPortfolioSummary(userId);
  console.log('[SEED DEMO] Seeded Portfolio Summary:');
  console.log(` - Total Invested: ₹${summary.totalInvested}`);
  console.log(` - Current Value: ₹${summary.currentValue}`);
  console.log(` - Realized P&L: ₹${summary.realizedPnl}`);
  console.log(` - Unrealized P&L: ₹${summary.unrealizedPnl}`);
  console.log(` - Capital P&L: ₹${summary.capitalPnl}`);
  console.log(` - Dividend Income: ₹${summary.dividendIncome}`);
  console.log(` - Total Gain: ₹${summary.totalGain}`);
  console.log(` - Absolute Return: ${summary.absoluteReturnPct}%`);
  console.log(` - XIRR: ${summary.xirrPct}% (${summary.xirrStatus})`);

  return {
    userId,
    email: normalizedDemoEmail,
    investmentAccountId,
    instruments: {
      tcsId: tcs.id,
      niftybeesId: niftybees.id,
      mutualFundId: mutualFund.id,
      smallCapFundId: smallCapFund.id,
      goldBeesId: goldBees.id,
      silverBeesId: silverBees.id,
      debtFundId: debtFund.id,
    },
    summary,
  };
}

export interface SeedDemoInvestmentsCliOptions {
  argv?: readonly string[];
  envMap?: NodeJS.ProcessEnv;
  demoEmail?: string;
  serverUrl?: string;
  httpHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
  seedFn?: (demoEmail?: string) => Promise<any>;
  closeDatabase?: boolean;
}

/**
 * Production-safe CLI entry point for seeding demo investments.
 * - Unconditionally rejects production and missing/unrecognized NODE_ENV.
 * - If an explicit local serverUrl is provided, calls the HTTP endpoint only and
 *   NEVER falls back to direct database execution if the HTTP call fails or is rejected.
 */
export async function runSeedDemoInvestmentsCli(options: SeedDemoInvestmentsCliOptions = {}) {
  const argv = options.argv ?? process.argv;
  const envMap = options.envMap ?? process.env;
  assertCliDemoAllowed('seed:demo', envMap);

  const targetEmail = assertAllowedDemoEmail(options.demoEmail ?? DEMO_USER_EMAIL);
  const rawServerUrl = options.serverUrl ?? resolveCliServerUrl(argv, envMap);

  if (rawServerUrl) {
    const safeOrigin = validateLocalDemoServerUrl(rawServerUrl);
    const fetchFn = options.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await fetchFn(`${safeOrigin}/api/seed/demo-investments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.httpHeaders ?? {}),
        },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new DemoSeedGuardError(
        'HTTP_FAILED',
        'HTTP demo investment seed request failed. Aborting without direct database fallback.',
        502
      );
    }

    if (!res.ok) {
      throw new DemoSeedGuardError(
        'HTTP_FAILED',
        `HTTP demo investment seed request was rejected with status ${res.status}. Aborting without direct database fallback.`,
        res.status
      );
    }

    const body = (await res.json()) as any;
    console.log(
      '[SEED DEMO] Successfully seeded demo investments via server:',
      body.data?.email || targetEmail
    );
    return { mode: 'http' as const, response: body };
  }

  const shouldCloseDb = options.closeDatabase ?? true;
  const doSeed = options.seedFn ?? seedDemoInvestments;
  try {
    const result = await doSeed(targetEmail);
    console.log('[SEED DEMO] Successfully completed demo investments seed for', result.email);
    return { mode: 'direct' as const, result };
  } finally {
    if (shouldCloseDb) {
      await closeDb().catch(() => {});
    }
  }
}

// Allow direct CLI execution
if (isDirectScriptExecution('scripts/seed-demo-investments.ts')) {
  runSeedDemoInvestmentsCli()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      logSafeServerError('CLI:SeedDemoInvestments', err);
      process.exit(1);
    });
}
