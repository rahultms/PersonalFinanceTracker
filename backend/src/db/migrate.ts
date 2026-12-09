import crypto from 'crypto';
import {
  getRawPgClient,
  withPostgresMigrationLock,
  type MigrationLockOptions,
  type RawSqlClient,
} from './index.ts';
import { logSafeServerError } from '../middleware/error.middleware.ts';

export interface RunMigrationsOptions extends MigrationLockOptions {
  /** Optional custom migration body override (strictly for isolated lock/concurrency tests). */
  migrationStepFn?: (client: RawSqlClient) => Promise<void>;
}

export async function runMigrations(options: RunMigrationsOptions = {}) {
  console.log('Running PostgreSQL database migrations...');

  await withPostgresMigrationLock(async (client) => {
    if (options.migrationStepFn) {
      await options.migrationStepFn(client);
      return;
    }

    // Create tables using pure standard PostgreSQL DDL
  const migrationSql = `
    -- Users Table
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      token_version INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;

    -- Revoked JWT Tokens Table (Phase 11B.1: Logout & token revocation)
    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_revoked_tokens_user_id ON revoked_tokens (user_id);
    CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens (expires_at);

    -- Password Reset OTPs Table (Phase 11B.1: Secure single-use hashed OTP verification)
    CREATE TABLE IF NOT EXISTS password_reset_otps (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      reset_token_hash TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      invalidated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_password_reset_otps_user_created ON password_reset_otps (user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_password_reset_otps_email_created ON password_reset_otps (email, created_at DESC);

    -- Password Reset Cooldowns Table (Phase 11B.1.1: Uniform anti-enumeration resend cooldown for existing and nonexistent emails)
    CREATE TABLE IF NOT EXISTS password_reset_cooldowns (
      email TEXT PRIMARY KEY,
      last_requested_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_password_reset_cooldowns_last_requested ON password_reset_cooldowns (last_requested_at);

    -- Applied Schema Migrations Table (Phase 11B.1.1: Tracks one-time idempotent security migrations)
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- One-time safe legacy session invalidation migration (Phase 11B.1.1):
    -- Bumps token_version once for pre-existing users so legacy pre-hardening tokens are invalidated
    -- without altering passwords or any user financial records. Idempotent across restarts.
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM schema_migrations WHERE name = 'phase_11b1_1_invalidate_legacy_sessions'
      ) THEN
        UPDATE users
        SET token_version = COALESCE(token_version, 1) + 1,
            updated_at = NOW()
        WHERE COALESCE(token_version, 1) <= 1;

        INSERT INTO schema_migrations (name)
        VALUES ('phase_11b1_1_invalidate_legacy_sessions')
        ON CONFLICT (name) DO NOTHING;
      END IF;
    END $$;

    -- Accounts Table
    CREATE TABLE IF NOT EXISTS accounts (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      institution TEXT,
      opening_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      current_balance NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      currency TEXT NOT NULL DEFAULT 'INR',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Categories Table
    CREATE TABLE IF NOT EXISTS categories (
      id UUID PRIMARY KEY,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'Tag',
      color TEXT NOT NULL DEFAULT '#6366F1',
      is_system BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE categories ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

    -- Transactions Table
    CREATE TABLE IF NOT EXISTS transactions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id UUID REFERENCES accounts(id) ON DELETE CASCADE,
      destination_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
      category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      amount NUMERIC(18, 2) NOT NULL,
      transaction_date TIMESTAMPTZ NOT NULL,
      description TEXT NOT NULL,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE transactions ALTER COLUMN account_id DROP NOT NULL;
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS external_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_transactions_user_external_id ON transactions (user_id, external_id);

    -- Assets Table
    CREATE TABLE IF NOT EXISTS assets (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      asset_type TEXT NOT NULL,
      purchase_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      current_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      purchase_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notes TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE assets ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE assets ADD COLUMN IF NOT EXISTS notes TEXT;
    ALTER TABLE assets ADD COLUMN IF NOT EXISTS asset_type TEXT;
    -- Backfill asset_type if type column was present
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'assets' AND column_name = 'type') THEN
        UPDATE assets SET asset_type = type WHERE asset_type IS NULL;
      END IF;
    END $$;

    -- Liabilities Table
    CREATE TABLE IF NOT EXISTS liabilities (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      principal_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      outstanding_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      interest_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
      emi_amount NUMERIC(18, 2),
      start_date TIMESTAMPTZ,
      end_date TIMESTAMPTZ,
      notes TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE liabilities ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE liabilities ADD COLUMN IF NOT EXISTS notes TEXT;

    -- Net Worth Snapshots Table
    CREATE TABLE IF NOT EXISTS net_worth_snapshots (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      snapshot_date DATE NOT NULL,
      account_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      asset_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      liability_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      investment_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      net_worth NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_user_snapshot_date UNIQUE (user_id, snapshot_date)
    );

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'net_worth_snapshots' AND column_name = 'snapshot_date' AND data_type != 'date'
      ) THEN
        ALTER TABLE net_worth_snapshots ALTER COLUMN snapshot_date TYPE DATE USING snapshot_date::DATE;
      END IF;
    END $$;

    -- Ensure DEFAULT gen_random_uuid() across all primary keys
    ALTER TABLE users ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE accounts ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE categories ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE transactions ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE assets ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE liabilities ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE net_worth_snapshots ALTER COLUMN id SET DEFAULT gen_random_uuid();

    -- =======================================================================
    -- PHASE 2A: INVESTMENT DATABASE ARCHITECTURE TABLES
    -- =======================================================================

    -- 1. Investment Accounts Table
    CREATE TABLE IF NOT EXISTS investment_accounts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      platform TEXT,
      account_type TEXT NOT NULL,
      account_identifier TEXT,
      currency TEXT NOT NULL DEFAULT 'INR',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- 2. Investment Instruments Table
    CREATE TABLE IF NOT EXISTS investment_instruments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      instrument_type TEXT NOT NULL,
      symbol TEXT,
      isin TEXT,
      exchange TEXT,
      currency TEXT NOT NULL DEFAULT 'INR',
      asset_class TEXT,
      category TEXT,
      metadata TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS asset_class TEXT;
    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS category TEXT;

    -- 3. Investment Holdings Table
    CREATE TABLE IF NOT EXISTS investment_holdings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_account_id UUID NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      quantity NUMERIC(24, 8) NOT NULL DEFAULT 0,
      average_cost NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      invested_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      current_price NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      current_value NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      currency TEXT NOT NULL DEFAULT 'INR',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_user_inv_acc_inst UNIQUE (user_id, investment_account_id, instrument_id)
    );

    -- 4. Investment Transactions Table
    CREATE TABLE IF NOT EXISTS investment_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_account_id UUID NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      holding_id UUID REFERENCES investment_holdings(id) ON DELETE SET NULL,
      source_account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
      transaction_type TEXT NOT NULL,
      transaction_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      quantity NUMERIC(24, 8) NOT NULL DEFAULT 0,
      price NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      gross_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      fees NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      taxes NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      net_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      realized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Ensure realized_pnl column exists on investment_transactions
    ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS realized_pnl NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS external_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_investment_transactions_user_external_id ON investment_transactions (user_id, external_id);

    -- Safe cleanup of legacy financial_transaction_id on existing databases:
    -- Only drop the column if it contains exclusively NULL values; if non-null data exists, preserve it.
    DO $$
    DECLARE
      v_non_null_count INTEGER;
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'investment_transactions' AND column_name = 'financial_transaction_id'
      ) THEN
        EXECUTE 'SELECT count(*) FROM investment_transactions WHERE financial_transaction_id IS NOT NULL' INTO v_non_null_count;
        IF v_non_null_count = 0 THEN
          ALTER TABLE investment_transactions DROP COLUMN financial_transaction_id;
          RAISE NOTICE 'Legacy financial_transaction_id column contained 0 non-null records and was safely removed.';
        ELSE
          RAISE NOTICE 'Legacy investment financial transaction references detected. Data preserved. No new transactions use this legacy field.';
        END IF;
      END IF;
    END $$;

    -- 5. Investment Cash Movements Table (Explicit first-class investment cash flow entity)
    CREATE TABLE IF NOT EXISTS investment_cash_movements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_transaction_id UUID NOT NULL REFERENCES investment_transactions(id) ON DELETE RESTRICT,
      account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      direction TEXT NOT NULL,
      amount NUMERIC(18, 2) NOT NULL,
      movement_type TEXT NOT NULL,
      transaction_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_inv_tx_cash_movement UNIQUE (investment_transaction_id, movement_type, direction)
    );

    -- 6. SIP Plans Table (MONTHLY, QUARTERLY)
    CREATE TABLE IF NOT EXISTS sip_plans (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_account_id UUID NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      source_account_id UUID REFERENCES accounts(id) ON DELETE RESTRICT,
      amount NUMERIC(18, 2) NOT NULL,
      frequency TEXT NOT NULL,
      start_date TIMESTAMPTZ NOT NULL,
      next_due_date TIMESTAMPTZ,
      end_date TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      day_of_month INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE sip_plans ADD COLUMN IF NOT EXISTS source_account_id UUID REFERENCES accounts(id) ON DELETE RESTRICT;

    -- Safe constraint enforcement for sip_plans.source_account_id NOT NULL
    DO $$
    DECLARE
      null_count INTEGER;
    BEGIN
      SELECT COUNT(*) INTO null_count FROM sip_plans WHERE source_account_id IS NULL;
      IF null_count = 0 THEN
        BEGIN
          ALTER TABLE sip_plans ALTER COLUMN source_account_id SET NOT NULL;
          RAISE NOTICE 'Enforced NOT NULL constraint on sip_plans.source_account_id (0 null records detected).';
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Could not set NOT NULL on sip_plans.source_account_id: %', SQLERRM;
        END;
      ELSE
        RAISE NOTICE 'Detected % legacy SIP plan(s) with NULL source_account_id. Preserving data integrity without guessing source accounts. Enforce at application layer.', null_count;
      END IF;
    END $$;

    -- 6b. SIP Executions Table (PHASE 2E.3: SIP Management & Execution)
    CREATE TABLE IF NOT EXISTS sip_executions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      sip_plan_id UUID NOT NULL REFERENCES sip_plans(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      due_date TIMESTAMPTZ NOT NULL,
      execution_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL,
      investment_transaction_id UUID REFERENCES investment_transactions(id) ON DELETE SET NULL,
      amount NUMERIC(18, 2) NOT NULL,
      quantity NUMERIC(24, 8) NOT NULL DEFAULT 0,
      price NUMERIC(24, 4) NOT NULL DEFAULT 0,
      failure_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- 7. Market Prices Table (PHASE 2C/2D: Instrument & Market Data Foundation)
    CREATE TABLE IF NOT EXISTS market_prices (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE CASCADE,
      price NUMERIC(24, 4) NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      price_timestamp TIMESTAMPTZ NOT NULL,
      source TEXT NOT NULL DEFAULT 'MANUAL',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Safe precision migration for market_prices (NUMERIC(18,2) -> NUMERIC(24,4))
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'market_prices' AND column_name = 'price' AND numeric_scale < 4
      ) THEN
        ALTER TABLE market_prices ALTER COLUMN price TYPE NUMERIC(24, 4);
      END IF;
    END $$;

    -- Ensure day_of_month is INTEGER on existing databases
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'sip_plans' AND column_name = 'day_of_month' AND data_type != 'integer'
      ) THEN
        ALTER TABLE sip_plans ALTER COLUMN day_of_month TYPE INTEGER USING day_of_month::INTEGER;
      END IF;
    END $$;

    -- 8. Notifications Table (SIP Notifications V1)
    CREATE TABLE IF NOT EXISTS notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      related_entity_type TEXT,
      related_entity_id UUID,
      sip_execution_id UUID REFERENCES sip_executions(id) ON DELETE CASCADE,
      metadata TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );

    -- 9. Investment Goals Table
    CREATE TABLE IF NOT EXISTS investment_goals (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      goal_type TEXT NOT NULL,
      target_amount NUMERIC(18, 2) NOT NULL CHECK (target_amount > 0),
      target_date TIMESTAMPTZ NOT NULL,
      current_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (current_amount >= 0),
      initial_amount NUMERIC(18, 2) NOT NULL DEFAULT 0.00 CHECK (initial_amount >= 0),
      linked_account_id UUID REFERENCES investment_accounts(id) ON DELETE SET NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      priority TEXT DEFAULT 'MEDIUM',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Step 10: ALTER transactions and add investment_transaction_id FK reference safely
    ALTER TABLE transactions ADD COLUMN IF NOT EXISTS investment_transaction_id UUID REFERENCES investment_transactions(id) ON DELETE SET NULL;

    -- Ensure defaults on new table IDs
    ALTER TABLE investment_accounts ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE investment_instruments ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE investment_holdings ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE investment_transactions ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE investment_cash_movements ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE sip_plans ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE sip_executions ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE market_prices ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE investment_goals ALTER COLUMN id SET DEFAULT gen_random_uuid();

    -- Indexes for high-performance querying and user isolation
    CREATE INDEX IF NOT EXISTS idx_accounts_user_id ON accounts(user_id);
    CREATE INDEX IF NOT EXISTS idx_accounts_active ON accounts(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_categories_user_id ON categories(user_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_account_id ON transactions(account_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_inv_tx ON transactions(investment_transaction_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(transaction_date);
    CREATE INDEX IF NOT EXISTS idx_assets_user_id ON assets(user_id);
    CREATE INDEX IF NOT EXISTS idx_assets_active ON assets(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_liabilities_user_id ON liabilities(user_id);
    CREATE INDEX IF NOT EXISTS idx_liabilities_active ON liabilities(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_nw_snapshots_user ON net_worth_snapshots(user_id, snapshot_date);

    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS asset_class TEXT;
    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS category TEXT;
    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS tax_asset_type TEXT;
    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS is_equity_eligible_112a BOOLEAN;
    ALTER TABLE investment_instruments ADD COLUMN IF NOT EXISTS stt_paid BOOLEAN;

    -- 10. Tax Realizations Table (PHASE 9: Tax & Capital Gains)
    CREATE TABLE IF NOT EXISTS tax_realizations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_account_id UUID NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      sell_transaction_id UUID NOT NULL REFERENCES investment_transactions(id) ON DELETE CASCADE,
      buy_transaction_id UUID REFERENCES investment_transactions(id) ON DELETE CASCADE,
      lot_index INTEGER NOT NULL DEFAULT 0,
      matched_quantity NUMERIC(24, 8) NOT NULL,
      acquisition_date TIMESTAMPTZ NOT NULL,
      disposal_date TIMESTAMPTZ NOT NULL,
      acquisition_price NUMERIC(18, 2) NOT NULL,
      disposal_price NUMERIC(18, 2) NOT NULL,
      cost_basis NUMERIC(18, 2) NOT NULL,
      sale_proceeds NUMERIC(18, 2) NOT NULL,
      applicable_fees NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      deductible_expenses NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      non_deductible_stt NUMERIC(18, 2) NOT NULL DEFAULT 0.00,
      realized_gain NUMERIC(18, 2) NOT NULL,
      holding_period_days INTEGER NOT NULL,
      classification TEXT NOT NULL,
      tax_asset_type TEXT NOT NULL,
      asset_class TEXT NOT NULL,
      tax_year TEXT NOT NULL,
      tax_rule_version TEXT NOT NULL,
      applicable_tax_rate TEXT NOT NULL,
      resolution_status TEXT NOT NULL DEFAULT 'RESOLVED',
      unresolved_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_tax_realization_sell_lot UNIQUE (user_id, sell_transaction_id, lot_index)
    );

    ALTER TABLE tax_realizations ALTER COLUMN buy_transaction_id DROP NOT NULL;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS resolution_status TEXT NOT NULL DEFAULT 'RESOLVED';
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS unresolved_reason TEXT;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS deductible_expenses NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS non_deductible_stt NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS acquisition_expenses NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS transfer_expenses NUMERIC(18, 2) NOT NULL DEFAULT 0.00;
    ALTER TABLE tax_realizations ADD COLUMN IF NOT EXISTS acquisition_cost NUMERIC(18, 2) NOT NULL DEFAULT 0.00;

    CREATE INDEX IF NOT EXISTS idx_tax_realizations_user ON tax_realizations(user_id);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_user_year ON tax_realizations(user_id, tax_year);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_user_disp ON tax_realizations(user_id, disposal_date);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_inst ON tax_realizations(instrument_id);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_class ON tax_realizations(user_id, classification);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_asset_class ON tax_realizations(user_id, asset_class);
    CREATE INDEX IF NOT EXISTS idx_tax_realizations_status ON tax_realizations(user_id, resolution_status);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_tax_type ON investment_instruments(user_id, tax_asset_type);

    -- Investment Module Indexes
    CREATE INDEX IF NOT EXISTS idx_inv_acc_user ON investment_accounts(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_user ON investment_instruments(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_type ON investment_instruments(user_id, instrument_type);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_symbol ON investment_instruments(user_id, symbol);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_isin ON investment_instruments(user_id, isin);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_asset_class ON investment_instruments(user_id, asset_class);
    CREATE INDEX IF NOT EXISTS idx_inv_inst_category ON investment_instruments(user_id, category);
    CREATE INDEX IF NOT EXISTS idx_inv_hold_user ON investment_holdings(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_inv_hold_acc ON investment_holdings(investment_account_id);
    CREATE INDEX IF NOT EXISTS idx_inv_hold_inst ON investment_holdings(instrument_id);
    CREATE INDEX IF NOT EXISTS idx_inv_tx_user ON investment_transactions(user_id, transaction_date);
    CREATE INDEX IF NOT EXISTS idx_inv_tx_acc ON investment_transactions(investment_account_id);
    CREATE INDEX IF NOT EXISTS idx_inv_tx_inst ON investment_transactions(instrument_id);
    CREATE INDEX IF NOT EXISTS idx_inv_tx_holding ON investment_transactions(holding_id);
    CREATE INDEX IF NOT EXISTS idx_icm_user ON investment_cash_movements(user_id, transaction_date);
    CREATE INDEX IF NOT EXISTS idx_icm_acc ON investment_cash_movements(account_id);
    CREATE INDEX IF NOT EXISTS idx_icm_inv_tx ON investment_cash_movements(investment_transaction_id);
    CREATE INDEX IF NOT EXISTS idx_sip_user ON sip_plans(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_sip_acc ON sip_plans(investment_account_id);
    CREATE INDEX IF NOT EXISTS idx_sip_due_search ON sip_plans(status, next_due_date) WHERE status = 'ACTIVE';
    CREATE INDEX IF NOT EXISTS idx_sip_exec_plan ON sip_executions(sip_plan_id, due_date DESC);
    CREATE INDEX IF NOT EXISTS idx_sip_exec_user ON sip_executions(user_id, execution_date DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sip_exec_plan_due ON sip_executions(sip_plan_id, due_date) WHERE status = 'EXECUTED';

    -- Market Prices Indexes & Deduplication Constraint (PHASE 2C/2D)
    CREATE INDEX IF NOT EXISTS idx_market_prices_inst ON market_prices(instrument_id);
    CREATE INDEX IF NOT EXISTS idx_market_prices_ts ON market_prices(price_timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_prices_inst_ts ON market_prices(instrument_id, price_timestamp DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_market_prices_inst_ts ON market_prices(instrument_id, price_timestamp);

    -- Phase 2C Duplicate Prevention Partial Unique Indexes
    CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_inst_user_isin 
      ON investment_instruments(user_id, isin) 
      WHERE isin IS NOT NULL AND is_active = TRUE;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_inst_user_sym 
      ON investment_instruments(user_id, instrument_type, COALESCE(exchange, ''), symbol) 
      WHERE symbol IS NOT NULL AND is_active = TRUE;

    -- Notification Indexes (SIP Notifications V1)
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_sip_exec ON notifications(sip_execution_id);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_sip_exec_type 
      ON notifications(sip_execution_id, type) 
      WHERE sip_execution_id IS NOT NULL;

    -- Investment Goals Indexes
    CREATE INDEX IF NOT EXISTS idx_investment_goals_user ON investment_goals(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_investment_goals_target_date ON investment_goals(user_id, target_date);
    CREATE INDEX IF NOT EXISTS idx_investment_goals_linked_acc ON investment_goals(linked_account_id);

    -- Corporate Actions Table (PHASE 10.1: Stock Split, Reverse Split, Bonus; PHASE 10.2: Rights Issue)
    CREATE TABLE IF NOT EXISTS corporate_actions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      action_type TEXT NOT NULL,
      effective_date TIMESTAMPTZ NOT NULL,
      record_date TIMESTAMPTZ,
      ratio_numerator NUMERIC(24, 8) NOT NULL,
      ratio_denominator NUMERIC(24, 8) NOT NULL,
      subscription_price NUMERIC(18, 2),
      new_instrument_id UUID REFERENCES investment_instruments(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      notes TEXT,
      metadata TEXT,
      applied_at TIMESTAMPTZ,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE corporate_actions ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS subscription_price NUMERIC(18, 2);
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS source_instrument_id UUID REFERENCES investment_instruments(id) ON DELETE SET NULL;
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS target_instrument_id UUID REFERENCES investment_instruments(id) ON DELETE SET NULL;
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS allocation_method TEXT;
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS allocation_percent NUMERIC(8, 4);
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS fractional_handling TEXT;
    ALTER TABLE corporate_actions ADD COLUMN IF NOT EXISTS cash_in_lieu_price NUMERIC(18, 2);

    CREATE INDEX IF NOT EXISTS idx_corp_act_user ON corporate_actions(user_id, effective_date);
    CREATE INDEX IF NOT EXISTS idx_corp_act_inst ON corporate_actions(instrument_id);
    CREATE INDEX IF NOT EXISTS idx_corp_act_status ON corporate_actions(user_id, status);

    -- Corporate Action Adjustments Audit Table (PHASE 10.1; updated for multi-instrument actions in PHASE 10.3)
    CREATE TABLE IF NOT EXISTS corporate_action_adjustments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      corporate_action_id UUID NOT NULL REFERENCES corporate_actions(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      investment_account_id UUID NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE RESTRICT,
      holding_id UUID REFERENCES investment_holdings(id) ON DELETE SET NULL,
      investment_transaction_id UUID REFERENCES investment_transactions(id) ON DELETE SET NULL,
      action_type TEXT NOT NULL,
      pre_quantity NUMERIC(24, 8) NOT NULL,
      post_quantity NUMERIC(24, 8) NOT NULL,
      quantity_change NUMERIC(24, 8) NOT NULL,
      pre_average_cost NUMERIC(18, 2) NOT NULL,
      post_average_cost NUMERIC(18, 2) NOT NULL,
      pre_invested_amount NUMERIC(18, 2) NOT NULL,
      post_invested_amount NUMERIC(18, 2) NOT NULL,
      details TEXT,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE corporate_action_adjustments ALTER COLUMN id SET DEFAULT gen_random_uuid();
    ALTER TABLE corporate_action_adjustments DROP CONSTRAINT IF EXISTS uq_corp_action_acc;
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'uq_corp_action_acc_inst'
      ) THEN
        ALTER TABLE corporate_action_adjustments ADD CONSTRAINT uq_corp_action_acc_inst UNIQUE (corporate_action_id, investment_account_id, instrument_id);
      END IF;
    END $$;

    CREATE INDEX IF NOT EXISTS idx_caa_corp_action ON corporate_action_adjustments(corporate_action_id);
    CREATE INDEX IF NOT EXISTS idx_caa_user ON corporate_action_adjustments(user_id);
    CREATE INDEX IF NOT EXISTS idx_caa_holding ON corporate_action_adjustments(holding_id);
    CREATE INDEX IF NOT EXISTS idx_caa_account ON corporate_action_adjustments(investment_account_id);

    -- Link corporate action to investment_transactions
    ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS corporate_action_id UUID REFERENCES corporate_actions(id) ON DELETE SET NULL;
    ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS metadata TEXT;
    CREATE INDEX IF NOT EXISTS idx_inv_tx_corp_action ON investment_transactions (corporate_action_id);

    -- =======================================================================
    -- PHASE 10.4: SYMBOL / ISIN IDENTIFIER HISTORY
    -- =======================================================================
    CREATE TABLE IF NOT EXISTS instrument_identifier_history (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      instrument_id UUID NOT NULL REFERENCES investment_instruments(id) ON DELETE CASCADE,
      identifier_type TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT NOT NULL,
      effective_from TIMESTAMPTZ NOT NULL,
      effective_to TIMESTAMPTZ,
      change_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT chk_ident_hist_dates CHECK (effective_to IS NULL OR effective_from <= effective_to)
    );

    CREATE INDEX IF NOT EXISTS idx_inst_ident_hist_inst ON instrument_identifier_history(instrument_id, identifier_type, effective_from DESC);
    CREATE INDEX IF NOT EXISTS idx_inst_ident_hist_user_val ON instrument_identifier_history(user_id, identifier_type, new_value);
    CREATE INDEX IF NOT EXISTS idx_inst_ident_hist_old_val ON instrument_identifier_history(user_id, identifier_type, old_value);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_inst_ident_hist_active 
      ON instrument_identifier_history(instrument_id, identifier_type) 
      WHERE effective_to IS NULL;

    -- Database-level protection against overlapping identifier periods
    CREATE OR REPLACE FUNCTION check_identifier_history_overlap()
    RETURNS TRIGGER AS $$
    DECLARE
      v_conflict RECORD;
      v_new_to TIMESTAMPTZ;
    BEGIN
      -- Validate period boundary semantics: effective_from must be strictly before effective_to
      IF NEW.effective_to IS NOT NULL AND NEW.effective_from >= NEW.effective_to THEN
        RAISE EXCEPTION 'Invalid effective period [%, %): effective_from must be strictly before effective_to.',
          NEW.effective_from, NEW.effective_to;
      END IF;

      -- DATABASE-LEVEL CONCURRENCY SERIALIZATION:
      -- Lock the parent instrument row in investment_instruments FOR UPDATE across connections.
      -- This ensures any concurrent operations for the same instrument are serialized at the database level.
      PERFORM 1 FROM investment_instruments WHERE id = NEW.instrument_id FOR UPDATE;

      -- Acquire advisory transaction lock for (instrument_id, identifier_type)
      PERFORM pg_advisory_xact_lock(
        ('x' || substr(md5(NEW.instrument_id::text || '_' || NEW.identifier_type), 1, 16))::bit(64)::bigint
      );

      v_new_to := COALESCE(NEW.effective_to, 'infinity'::TIMESTAMPTZ);

      SELECT id, effective_from, effective_to, new_value INTO v_conflict
      FROM instrument_identifier_history
      WHERE instrument_id = NEW.instrument_id
        AND identifier_type = NEW.identifier_type
        AND id != COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
        AND (
          NEW.effective_from < COALESCE(effective_to, 'infinity'::TIMESTAMPTZ)
          AND effective_from < v_new_to
        )
      LIMIT 1;

      IF FOUND THEN
        RAISE EXCEPTION 'Conflicting or overlapping identifier history period for instrument % and type %. Overlaps with existing period [%, %).',
          NEW.instrument_id, NEW.identifier_type, v_conflict.effective_from, COALESCE(v_conflict.effective_to::text, 'ACTIVE');
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_check_identifier_history_overlap ON instrument_identifier_history;

    CREATE TRIGGER trg_check_identifier_history_overlap
    BEFORE INSERT OR UPDATE ON instrument_identifier_history
    FOR EACH ROW
    EXECUTE FUNCTION check_identifier_history_overlap();
  `;

  // Pre-migration check: Inspect existing data for duplicate active instruments before applying unique constraints
  try {
    const isinDupes = await client.query(
      `SELECT user_id, isin, count(*) as count, array_agg(id::text) as ids
       FROM investment_instruments
       WHERE isin IS NOT NULL AND is_active = TRUE
       GROUP BY user_id, isin
       HAVING count(*) > 1`
    );

    const symbolDupes = await client.query(
      `SELECT user_id, instrument_type, COALESCE(exchange, '') as exchange, symbol, count(*) as count, array_agg(id::text) as ids
       FROM investment_instruments
       WHERE symbol IS NOT NULL AND is_active = TRUE
       GROUP BY user_id, instrument_type, COALESCE(exchange, ''), symbol
       HAVING count(*) > 1`
    );

    if (isinDupes.rows.length > 0 || symbolDupes.rows.length > 0) {
      console.warn('[Migration Report] Existing duplicate active instruments detected in database:');
      for (const row of isinDupes.rows) {
        console.warn(
          ` - ISIN duplicate group: user=${row.user_id}, ISIN=${row.isin}, count=${row.count}, instrument_ids=[${row.ids.join(', ')}]`
        );
      }
      for (const row of symbolDupes.rows) {
        console.warn(
          ` - Symbol duplicate group: user=${row.user_id}, type=${row.instrument_type}, exchange=${row.exchange || 'NONE'}, symbol=${row.symbol}, count=${row.count}, instrument_ids=[${row.ids.join(', ')}]`
        );
      }
    }

    const historyOverlapCheck = await client.query(
      `SELECT h1.instrument_id, h1.identifier_type, h1.id as id1, h2.id as id2,
              h1.effective_from as from1, h1.effective_to as to1,
              h2.effective_from as from2, h2.effective_to as to2
       FROM instrument_identifier_history h1
       JOIN instrument_identifier_history h2
         ON h1.instrument_id = h2.instrument_id
        AND h1.identifier_type = h2.identifier_type
        AND h1.id != h2.id
       WHERE h1.effective_from < COALESCE(h2.effective_to, 'infinity'::TIMESTAMPTZ)
         AND h2.effective_from < COALESCE(h1.effective_to, 'infinity'::TIMESTAMPTZ)`
    );

    if (historyOverlapCheck.rows.length > 0) {
      console.warn('[Migration Report] Existing overlapping history periods detected in database:');
      for (const row of historyOverlapCheck.rows) {
        console.warn(
          ` - Conflict: instrument=${row.instrument_id}, type=${row.identifier_type}, [${row.from1}, ${row.to1}) vs [${row.from2}, ${row.to2})`
        );
      }
    }
  } catch (diagErr) {
    // Non-blocking diagnostic inspection
  }

  await client.exec(migrationSql);

  // Attempt exclusion constraint installation via btree_gist and verify status
  await ensureIdentifierHistoryExclusionConstraint(client);

  // Check and log legacy investment financial transaction column status
  try {
    const legacyColCheck = await client.query(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_name = 'investment_transactions' AND column_name = 'financial_transaction_id'`
    );
    if (legacyColCheck.rows.length > 0) {
      const nonNullRes = await client.query(
        `SELECT count(*) as count FROM investment_transactions WHERE financial_transaction_id IS NOT NULL`
      );
      const nonNullCount = Number(nonNullRes.rows[0]?.count || 0);
      if (nonNullCount > 0) {
        console.log(
          `[Migration] Legacy investment financial transaction references detected (${nonNullCount} records). Data preserved. No new transactions use this legacy field.`
        );
      }
    }
  } catch (err) {
    // Non-blocking log check
  }

  // Insert default system categories if not present
  const defaultCategories = [
    // Income categories
    { name: 'Salary', type: 'INCOME', icon: 'Briefcase', color: '#10B981', isSystem: true },
    { name: 'Bonus', type: 'INCOME', icon: 'Gift', color: '#059669', isSystem: true },
    { name: 'Interest', type: 'INCOME', icon: 'Percent', color: '#34D399', isSystem: true },
    { name: 'Dividend', type: 'INCOME', icon: 'TrendingUp', color: '#6EE7B7', isSystem: true },
    { name: 'Other Income', type: 'INCOME', icon: 'PlusCircle', color: '#14B8A6', isSystem: true },

    // Expense categories
    { name: 'Food & Dining', type: 'EXPENSE', icon: 'Utensils', color: '#F59E0B', isSystem: true },
    { name: 'Groceries', type: 'EXPENSE', icon: 'ShoppingCart', color: '#EAB308', isSystem: true },
    { name: 'Shopping', type: 'EXPENSE', icon: 'ShoppingBag', color: '#EC4899', isSystem: true },
    { name: 'Travel & Transport', type: 'EXPENSE', icon: 'Car', color: '#3B82F6', isSystem: true },
    { name: 'Bills & Utilities', type: 'EXPENSE', icon: 'Zap', color: '#8B5CF6', isSystem: true },
    { name: 'Rent & Housing', type: 'EXPENSE', icon: 'Home', color: '#6366F1', isSystem: true },
    { name: 'EMI & Loan Payment', type: 'EXPENSE', icon: 'CreditCard', color: '#EF4444', isSystem: true },
    { name: 'Education', type: 'EXPENSE', icon: 'GraduationCap', color: '#06B6D4', isSystem: true },
    { name: 'Medical & Healthcare', type: 'EXPENSE', icon: 'HeartPulse', color: '#F43F5E', isSystem: true },
    { name: 'Entertainment', type: 'EXPENSE', icon: 'Film', color: '#A855F7', isSystem: true },
    { name: 'Other Expense', type: 'EXPENSE', icon: 'MoreHorizontal', color: '#64748B', isSystem: true },
  ];

    for (const cat of defaultCategories) {
      const check = await client.query(
        `SELECT id FROM categories WHERE name = $1 AND is_system = TRUE LIMIT 1`,
        [cat.name]
      );
      if (check.rows.length === 0) {
        const catId = crypto.randomUUID();
        await client.query(
          `INSERT INTO categories (id, name, type, icon, color, is_system) VALUES ($1, $2, $3, $4, $5, $6)`,
          [catId, cat.name, cat.type, cat.icon, cat.color, cat.isSystem]
        );
      }
    }

    console.log('Database migrations and system categories initialized successfully!');
  }, options);
}

export interface IdentifierHistoryExclusionResult {
  status: 'installed' | 'skipped_unavailable' | 'skipped_insufficient_privilege';
  extensionAlreadyInstalled: boolean;
  constraintCreated: boolean;
  triggerVerified: boolean;
}

export interface EnsureIdentifierHistoryExclusionOptions {
  logger?: {
    log: (message: string) => void;
  };
}

async function verifyIdentifierHistoryOverlapTrigger(client: RawSqlClient): Promise<boolean> {
  const trgRes = await client.query(
    `SELECT
       t.tgname AS "triggerName",
       t.tgenabled AS "triggerEnabled",
       c.relname AS "tableName",
       p.proname AS "functionName"
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace tn ON tn.oid = c.relnamespace
     JOIN pg_proc p ON p.oid = t.tgfoid
     JOIN pg_namespace pn ON pn.oid = p.pronamespace
     WHERE t.tgname = 'trg_check_identifier_history_overlap'
       AND NOT t.tgisinternal
       AND c.relname = 'instrument_identifier_history'
       AND tn.nspname = current_schema()
       AND p.proname = 'check_identifier_history_overlap'
       AND pn.nspname = current_schema()
       AND t.tgenabled IN ('O', 'A')
     LIMIT 1`
  );

  return trgRes.rows.some(
    (row: any) =>
      row?.triggerName === 'trg_check_identifier_history_overlap' &&
      row?.tableName === 'instrument_identifier_history' &&
      row?.functionName === 'check_identifier_history_overlap' &&
      (row?.triggerEnabled === 'O' || row?.triggerEnabled === 'A')
  );
}

/**
 * Installs and verifies the optional GiST exclusion constraint on
 * `instrument_identifier_history` when `btree_gist` is already present or creatable.
 *
 * - Checks `pg_extension` first so pre-installed `btree_gist` works even for non-superuser roles.
 * - Handles unavailable extension (`0A000`, `58P01`, unavailable message) and insufficient
 *   extension-creation privilege (`42501`) strictly around `CREATE EXTENSION IF NOT EXISTS btree_gist`.
 * - Verifies `check_identifier_history_overlap` and enabled `trg_check_identifier_history_overlap`
 *   before skipping the optional exclusion constraint; fails loudly if trigger protection is absent.
 * - Never catches or swallows `ALTER TABLE ... ADD CONSTRAINT` errors or unrelated DB errors.
 */
export async function ensureIdentifierHistoryExclusionConstraint(
  client: RawSqlClient,
  options: EnsureIdentifierHistoryExclusionOptions = {}
): Promise<IdentifierHistoryExclusionResult> {
  const logFn = options.logger?.log ?? ((msg: string) => console.log(msg));

  const extCheck = await client.query(
    `SELECT extname FROM pg_extension WHERE extname = 'btree_gist' LIMIT 1`
  );
  const extensionAlreadyInstalled = extCheck.rows.length > 0;

  if (!extensionAlreadyInstalled) {
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
    } catch (extErr: any) {
      const errCode = typeof extErr?.code === 'string' ? extErr.code : '';
      const errMessage = typeof extErr?.message === 'string' ? extErr.message : '';

      const isExpectedExtensionUnavailable =
        errCode === '0A000' || // feature_not_supported
        errCode === '58P01' || // undefined_file (e.g. extension control file not found)
        errMessage.includes('extension "btree_gist" is not available') ||
        errMessage.includes('could not open extension control file') ||
        (errMessage.includes('btree_gist') && errMessage.includes('not available'));

      const isInsufficientPrivilege = errCode === '42501';

      if (!isExpectedExtensionUnavailable && !isInsufficientPrivilege) {
        // Re-throw unexpected migration errors — DO NOT SWALLOW!
        throw extErr;
      }

      const triggerActive = await verifyIdentifierHistoryOverlapTrigger(client);
      if (!triggerActive) {
        throw new Error(
          'Cannot skip optional btree_gist exclusion constraint: required overlap protection trigger "trg_check_identifier_history_overlap" (function "check_identifier_history_overlap") is missing or disabled.'
        );
      }

      if (isInsufficientPrivilege) {
        logFn(
          '[Migration Note] Database role lacks privilege to create extension "btree_gist" (SQLSTATE 42501). Skipping optional exclusion constraint "excl_inst_ident_hist_period"; active database-level row-lock and advisory transaction serialization trigger "trg_check_identifier_history_overlap" is verified and enforced. To enable the optional GiST exclusion constraint, pre-install `CREATE EXTENSION IF NOT EXISTS btree_gist;` as a database administrator.'
        );
        return {
          status: 'skipped_insufficient_privilege',
          extensionAlreadyInstalled: false,
          constraintCreated: false,
          triggerVerified: true,
        };
      }

      logFn(
        '[Migration Note] btree_gist is not available in the current PostgreSQL engine (PGlite/embedded). Active database-level row-lock and advisory transaction serialization trigger "trg_check_identifier_history_overlap" is verified and enforced.'
      );
      return {
        status: 'skipped_unavailable',
        extensionAlreadyInstalled: false,
        constraintCreated: false,
        triggerVerified: true,
      };
    }
  }

  // Executed outside the CREATE EXTENSION catch block so ALTER TABLE / constraint errors
  // (including 42501 table ownership errors and 23P01 exclusion violations) always fail loudly.
  const checkConstraint = await client.query(
    `SELECT conname FROM pg_constraint WHERE conname = 'excl_inst_ident_hist_period'`
  );
  let constraintCreated = false;
  if (checkConstraint.rows.length === 0) {
    await client.query(
      `ALTER TABLE instrument_identifier_history
       ADD CONSTRAINT excl_inst_ident_hist_period
       EXCLUDE USING gist (
         instrument_id WITH =,
         identifier_type WITH =,
         tstzrange(effective_from, COALESCE(effective_to, 'infinity'::TIMESTAMPTZ), '[)') WITH &&
       )`
    );
    constraintCreated = true;
  }
  logFn('[Migration] PostgreSQL exclusion constraint excl_inst_ident_hist_period verified.');
  return {
    status: 'installed',
    extensionAlreadyInstalled,
    constraintCreated,
    triggerVerified: false,
  };
}

export async function getPeriodProtectionStatus(): Promise<{
  exclusionConstraintExists: boolean;
  triggerFunctionExists: boolean;
  triggerExists: boolean;
  triggerEnabled: boolean;
}> {
  const client = await getRawPgClient();
  const exclRes = await client.query(
    `SELECT conname FROM pg_constraint WHERE conname = 'excl_inst_ident_hist_period'`
  );
  const fnRes = await client.query(
    `SELECT proname FROM pg_proc WHERE proname = 'check_identifier_history_overlap'`
  );
  const trgRes = await client.query(
    `SELECT tgname, tgenabled FROM pg_trigger WHERE tgname = 'trg_check_identifier_history_overlap'`
  );

  const triggerExists = trgRes.rows.length > 0;
  const triggerEnabled = triggerExists && (trgRes.rows[0].tgenabled === 'O' || trgRes.rows[0].tgenabled === 'A');

  return {
    exclusionConstraintExists: exclRes.rows.length > 0,
    triggerFunctionExists: fnRes.rows.length > 0,
    triggerExists,
    triggerEnabled,
  };
}

// Allow direct execution via CLI
if (process.argv[1] && process.argv[1].endsWith('migrate.ts')) {
  runMigrations()
    .then(() => {
      console.log('Migration finished.');
      process.exit(0);
    })
    .catch((err) => {
      logSafeServerError('CLI:Migrate', err);
      process.exit(1);
    });
}
