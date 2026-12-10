import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  closeDb,
  executeTransaction,
  getRawPgClient,
  initDb,
  type RawSqlClient,
} from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';

class RollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

function getSqlState(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const anyErr = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof anyErr.code === 'string') return anyErr.code;
  if (anyErr.cause && typeof anyErr.cause.code === 'string') return anyErr.cause.code;
  return undefined;
}

async function assertPgRejects(
  fn: () => Promise<unknown>,
  options: {
    sqlState?: string | string[];
    messagePattern?: RegExp;
    description: string;
  }
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }

  assert.ok(caught, `Expected failure: ${options.description}`);

  const code = getSqlState(caught);
  const message = caught instanceof Error ? caught.message : String(caught);

  if (options.sqlState) {
    const allowedCodes = Array.isArray(options.sqlState)
      ? options.sqlState
      : [options.sqlState];
    assert.ok(
      code !== undefined && allowedCodes.includes(code),
      `${options.description}: expected SQLSTATE ${allowedCodes.join(' or ')}, got ${code ?? 'undefined'} (${message})`
    );
  }

  if (options.messagePattern) {
    assert.match(
      message,
      options.messagePattern,
      `${options.description}: error message "${message}" did not match ${options.messagePattern}`
    );
  }
}

async function createTestUser(client: RawSqlClient, label: string): Promise<string> {
  const id = crypto.randomUUID();
  const email = `phase12a_${label}_${id.slice(0, 8)}@example.test`;
  await client.query(
    `INSERT INTO users (id, name, email, password_hash)
     VALUES ($1, $2, $3, $4)`,
    [id, `Test User ${label}`, email, 'hashed_password_placeholder']
  );
  return id;
}

interface CreatedPolicyGraph {
  policyId: string;
  termId: string;
}

async function createPolicyWithInitialTerm(
  client: RawSqlClient,
  userId: string,
  overrides: Partial<{
    policyName: string;
    provider: string;
    policyNumber: string;
    policyType: string;
    sumInsured: string;
    premiumAmount: string;
    premiumFrequency: string;
    startDate: string;
    endDate: string;
    renewalDate: string;
    status: string;
    isActive: boolean;
  }> = {}
): Promise<CreatedPolicyGraph> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const policyName = overrides.policyName ?? `Health Shield ${suffix}`;
  const provider = overrides.provider ?? 'HDFC ERGO';
  const policyNumber = overrides.policyNumber ?? `POL-${suffix.toUpperCase()}`;
  const policyType = overrides.policyType ?? 'HEALTH';
  const sumInsured = overrides.sumInsured ?? '1000000.00';
  const premiumAmount = overrides.premiumAmount ?? '18500.00';
  const premiumFrequency = overrides.premiumFrequency ?? 'ANNUAL';
  const startDate = overrides.startDate ?? '2025-04-01';
  const endDate = overrides.endDate ?? '2026-03-31';
  const renewalDate = overrides.renewalDate ?? '2026-03-15';
  const status = overrides.status ?? 'ACTIVE';
  const isActive = overrides.isActive ?? status !== 'ARCHIVED';

  const polRes = await client.query(
    `INSERT INTO insurance_policies (
       user_id, policy_name, provider, policy_number, policy_type,
       sum_insured, premium_amount, premium_frequency,
       start_date, end_date, renewal_date, status, is_active
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      userId,
      policyName,
      provider,
      policyNumber,
      policyType,
      sumInsured,
      premiumAmount,
      premiumFrequency,
      startDate,
      endDate,
      renewalDate,
      status,
      isActive,
    ]
  );
  const policyId = polRes.rows[0].id as string;

  const termRes = await client.query(
    `INSERT INTO insurance_policy_terms (
       user_id, policy_id, term_number,
       start_date, end_date, renewal_date,
       sum_insured, premium_amount, premium_frequency, term_status
     ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, 'ACTIVE')
     RETURNING id`,
    [
      userId,
      policyId,
      startDate,
      endDate,
      renewalDate,
      sumInsured,
      premiumAmount,
      premiumFrequency,
    ]
  );
  const termId = termRes.rows[0].id as string;

  await client.query(
    `UPDATE insurance_policies
     SET current_term_id = $1
     WHERE id = $2 AND user_id = $3`,
    [termId, policyId, userId]
  );

  return { policyId, termId };
}

describe('Phase 12A — Step 2: Insurance Database Schema, Constraints, Triggers & Migration Verification', () => {
  let tmpDataDir: string;

  before(async () => {
    await closeDb();
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase12a-db-test-'));
    await initDb({ dataDir: tmpDataDir });
    await runMigrations();
  });

  after(async () => {
    await closeDb();
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // A. MIGRATION AND SCHEMA
  // ==========================================================================
  describe('A. Migration and Schema Verification', () => {
    it('A1. Fresh database migration creates all four insurance tables with expected column types', async () => {
      const client = await getRawPgClient();

      const tablesRes = await client.query(
        `SELECT tablename
         FROM pg_tables
         WHERE schemaname = current_schema()
           AND tablename LIKE 'insurance_%'
         ORDER BY tablename`
      );
      assert.deepEqual(
        tablesRes.rows.map((r: { tablename: string }) => r.tablename),
        [
          'insurance_policies',
          'insurance_policy_term_amendments',
          'insurance_policy_terms',
          'insurance_premium_payments',
        ]
      );

      // Verify monetary numeric(18,2) and calendar DATE column types
      const colsRes = await client.query(
        `SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name IN (
             'insurance_policies',
             'insurance_policy_terms',
             'insurance_premium_payments',
             'insurance_policy_term_amendments'
           )`
      );
      const colMap = new Map<string, any>();
      for (const row of colsRes.rows) {
        colMap.set(`${row.table_name}.${row.column_name}`, row);
      }

      for (const moneyCol of [
        'insurance_policies.sum_insured',
        'insurance_policies.premium_amount',
        'insurance_policy_terms.sum_insured',
        'insurance_policy_terms.premium_amount',
        'insurance_premium_payments.amount_paid',
      ]) {
        const col = colMap.get(moneyCol);
        assert.ok(col, `Expected column ${moneyCol}`);
        assert.equal(col.data_type, 'numeric', `${moneyCol} must be numeric`);
        assert.equal(Number(col.numeric_precision), 18, `${moneyCol} precision must be 18`);
        assert.equal(Number(col.numeric_scale), 2, `${moneyCol} scale must be 2`);
      }

      for (const dateCol of [
        'insurance_policies.start_date',
        'insurance_policies.end_date',
        'insurance_policies.renewal_date',
        'insurance_policy_terms.start_date',
        'insurance_policy_terms.end_date',
        'insurance_policy_terms.renewal_date',
        'insurance_premium_payments.payment_date',
        'insurance_premium_payments.billing_period_start',
        'insurance_premium_payments.billing_period_end',
      ]) {
        const col = colMap.get(dateCol);
        assert.ok(col, `Expected column ${dateCol}`);
        assert.equal(col.data_type, 'date', `${dateCol} must be PostgreSQL DATE`);
      }

      assert.equal(colMap.get('insurance_policies.current_term_id')?.data_type, 'uuid');
      assert.equal(colMap.get('insurance_policies.archived_from_status')?.data_type, 'text');
    });

    it('A2. Running migrations twice succeeds idempotently without duplicate objects or errors', async () => {
      const client = await getRawPgClient();

      const snapshotObjects = async () => {
        const constraints = await client.query(
          `SELECT t.relname AS tbl, con.conname
           FROM pg_constraint con
           JOIN pg_class t ON t.oid = con.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = current_schema()
             AND t.relname LIKE 'insurance_%'
           ORDER BY t.relname, con.conname`
        );
        const indexes = await client.query(
          `SELECT tablename, indexname
           FROM pg_indexes
           WHERE schemaname = current_schema()
             AND tablename LIKE 'insurance_%'
           ORDER BY tablename, indexname`
        );
        const triggers = await client.query(
          `SELECT t.relname AS tbl, trg.tgname
           FROM pg_trigger trg
           JOIN pg_class t ON t.oid = trg.tgrelid
           WHERE NOT trg.tgisinternal
             AND trg.tgname IN (
               'trg_check_insurance_policy_term_overlap',
               'trg_cleanup_user_insurance_before_delete'
             )
           ORDER BY trg.tgname`
        );
        return {
          constraints: constraints.rows,
          indexes: indexes.rows,
          triggers: triggers.rows,
        };
      };

      const beforeSecondRun = await snapshotObjects();
      await runMigrations();
      const afterSecondRun = await snapshotObjects();

      assert.deepEqual(afterSecondRun, beforeSecondRun);
    });

    it('A3. Verifies all expected foreign keys and their exact ON DELETE behaviors', async () => {
      const client = await getRawPgClient();

      const fkRes = await client.query(
        `SELECT
           src.relname AS table_name,
           con.conname AS constraint_name,
           ref.relname AS referenced_table,
           con.confdeltype AS delete_action
         FROM pg_constraint con
         JOIN pg_class src ON src.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = src.relnamespace
         JOIN pg_class ref ON ref.oid = con.confrelid
         WHERE con.contype = 'f'
           AND n.nspname = current_schema()
           AND src.relname LIKE 'insurance_%'
         ORDER BY src.relname, con.conname`
      );

      // PostgreSQL confdeltype: 'c' = CASCADE, 'r' = RESTRICT
      const expected = [
        {
          table_name: 'insurance_policies',
          constraint_name: 'fk_ins_policies_current_term',
          referenced_table: 'insurance_policy_terms',
          delete_action: 'r',
        },
        {
          table_name: 'insurance_policies',
          constraint_name: 'insurance_policies_user_id_fkey',
          referenced_table: 'users',
          delete_action: 'c',
        },
        {
          table_name: 'insurance_policy_term_amendments',
          constraint_name: 'fk_ins_amendments_term_policy_user',
          referenced_table: 'insurance_policy_terms',
          delete_action: 'r',
        },
        {
          table_name: 'insurance_policy_terms',
          constraint_name: 'fk_ins_terms_policy_user',
          referenced_table: 'insurance_policies',
          delete_action: 'r',
        },
        {
          table_name: 'insurance_premium_payments',
          constraint_name: 'fk_ins_payments_policy_user',
          referenced_table: 'insurance_policies',
          delete_action: 'r',
        },
        {
          table_name: 'insurance_premium_payments',
          constraint_name: 'fk_ins_payments_term_policy_user',
          referenced_table: 'insurance_policy_terms',
          delete_action: 'r',
        },
      ];

      assert.deepEqual(fkRes.rows, expected);
    });

    it('A4. Verifies composite unique constraints, CHECK constraints, and required indexes', async () => {
      const client = await getRawPgClient();

      const uniqueRes = await client.query(
        `SELECT t.relname AS table_name, con.conname
         FROM pg_constraint con
         JOIN pg_class t ON t.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE con.contype = 'u'
           AND n.nspname = current_schema()
           AND t.relname LIKE 'insurance_%'
         ORDER BY t.relname, con.conname`
      );
      assert.deepEqual(uniqueRes.rows, [
        { table_name: 'insurance_policies', conname: 'uq_ins_policies_id_user' },
        { table_name: 'insurance_policy_terms', conname: 'uq_ins_policy_terms_policy_num' },
        { table_name: 'insurance_policy_terms', conname: 'uq_ins_terms_id_policy_user' },
      ]);

      const checkRes = await client.query(
        `SELECT con.conname
         FROM pg_constraint con
         JOIN pg_class t ON t.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE con.contype = 'c'
           AND n.nspname = current_schema()
           AND t.relname LIKE 'insurance_%'
         ORDER BY con.conname`
      );
      const checkNames = new Set(checkRes.rows.map((r: { conname: string }) => r.conname));
      for (const expectedCheck of [
        'chk_ins_policies_name_nonempty',
        'chk_ins_policies_provider_nonempty',
        'chk_ins_policies_number_nonempty',
        'chk_ins_policies_type',
        'chk_ins_policies_sum_insured',
        'chk_ins_policies_premium_amount',
        'chk_ins_policies_frequency',
        'chk_ins_policies_dates',
        'chk_ins_policies_status',
        'chk_ins_policies_archived_from',
        'chk_ins_policies_active_status_sync',
        'chk_ins_terms_number',
        'chk_ins_terms_sum_insured',
        'chk_ins_terms_premium_amount',
        'chk_ins_terms_frequency',
        'chk_ins_terms_status',
        'chk_ins_terms_dates',
        'chk_ins_terms_idem_nonempty',
        'chk_ins_amendments_reason',
        'chk_ins_payments_amount',
        'chk_ins_payments_method',
        'chk_ins_payments_billing_dates',
        'chk_ins_payments_idem_nonempty',
      ]) {
        assert.ok(checkNames.has(expectedCheck), `Missing CHECK constraint: ${expectedCheck}`);
      }

      const idxRes = await client.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = current_schema()
           AND tablename LIKE 'insurance_%'`
      );
      const idxMap = new Map<string, string>(
        idxRes.rows.map((r: { indexname: string; indexdef: string }) => [r.indexname, r.indexdef])
      );
      for (const expectedIdx of [
        'uq_ins_policies_user_active_number',
        'idx_ins_policies_user_status',
        'idx_ins_policies_user_type',
        'idx_ins_policies_user_renewal',
        'idx_ins_policies_user_end',
        'uq_ins_policy_terms_active',
        'uq_ins_policy_terms_user_idem',
        'idx_ins_policy_terms_policy',
        'idx_ins_policy_terms_user',
        'idx_ins_amendments_policy',
        'idx_ins_amendments_term',
        'idx_ins_amendments_user',
        'uq_ins_payments_user_idempotency',
        'uq_ins_payments_user_policy_ref',
        'idx_ins_payments_user_date',
        'idx_ins_payments_policy_date',
        'idx_ins_payments_term',
      ]) {
        assert.ok(idxMap.has(expectedIdx), `Missing index: ${expectedIdx}`);
      }

      // Ensure NO unique index exists on (payment_date, amount_paid)
      for (const [name, def] of idxMap.entries()) {
        if (def.toUpperCase().includes('UNIQUE INDEX') && def.includes('insurance_premium_payments')) {
          assert.equal(
            def.includes('payment_date') && def.includes('amount_paid'),
            false,
            `Unexpected unique index on payment_date + amount_paid: ${name}`
          );
        }
      }
    });

    it('A5. Verifies both insurance triggers exist, are enabled, and bind to exact tables/functions', async () => {
      const client = await getRawPgClient();

      const trgRes = await client.query(
        `SELECT
           t.tgname AS trigger_name,
           t.tgenabled AS trigger_enabled,
           c.relname AS table_name,
           p.proname AS function_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace tn ON tn.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid
         JOIN pg_namespace pn ON pn.oid = p.pronamespace
         WHERE NOT t.tgisinternal
           AND tn.nspname = current_schema()
           AND pn.nspname = current_schema()
           AND t.tgname IN (
             'trg_check_insurance_policy_term_overlap',
             'trg_cleanup_user_insurance_before_delete'
           )
         ORDER BY t.tgname`
      );

      assert.equal(trgRes.rows.length, 2);

      const overlapTrg = trgRes.rows[0];
      assert.equal(overlapTrg.trigger_name, 'trg_check_insurance_policy_term_overlap');
      assert.equal(overlapTrg.table_name, 'insurance_policy_terms');
      assert.equal(overlapTrg.function_name, 'check_insurance_policy_term_overlap');
      assert.ok(['O', 'A'].includes(overlapTrg.trigger_enabled));

      const cleanupTrg = trgRes.rows[1];
      assert.equal(cleanupTrg.trigger_name, 'trg_cleanup_user_insurance_before_delete');
      assert.equal(cleanupTrg.table_name, 'users');
      assert.equal(cleanupTrg.function_name, 'cleanup_user_insurance_on_user_delete');
      assert.ok(['O', 'A'].includes(cleanupTrg.trigger_enabled));
    });

    it('A6. Verifies current_term_id composite FK enforces exact policy + user match', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'a6');
      const polA = await createPolicyWithInitialTerm(client, userId);
      const polB = await createPolicyWithInitialTerm(client, userId);

      // Valid: setting Policy A's current_term_id to Policy A's own term succeeds
      await client.query(
        `UPDATE insurance_policies SET current_term_id = $1 WHERE id = $2`,
        [polA.termId, polA.policyId]
      );

      // Invalid: setting Policy A's current_term_id to Policy B's term fails with 23503
      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policies SET current_term_id = $1 WHERE id = $2`,
            [polB.termId, polA.policyId]
          ),
        {
          sqlState: '23503',
          description: 'Policy A must not reference Policy B term as current_term_id',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });
  });

  // ==========================================================================
  // B. NON-OVERLAP TRIGGER
  // ==========================================================================
  describe('B. Non-Overlap Trigger (trg_check_insurance_policy_term_overlap)', () => {
    it('B1. Allows two non-overlapping contiguous terms for the same policy', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b1');
      const { policyId, termId: term1Id } = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED', renewed_at = NOW() WHERE id = $1`,
        [term1Id]
      );

      const term2Res = await client.query(
        `INSERT INTO insurance_policy_terms (
           user_id, policy_id, term_number,
           start_date, end_date, renewal_date,
           sum_insured, premium_amount, premium_frequency, term_status
         ) VALUES ($1, $2, 2, '2026-04-01', '2027-03-31', '2027-03-15', '1200000.00', '19500.00', 'ANNUAL', 'ACTIVE')
         RETURNING id`,
        [userId, policyId]
      );
      assert.ok(term2Res.rows[0].id);

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('B2. Rejects inserting overlapping terms for the same policy', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b2');
      const { policyId, termId: term1Id } = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED' WHERE id = $1`,
        [term1Id]
      );

      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_terms (
               user_id, policy_id, term_number,
               start_date, end_date, renewal_date,
               sum_insured, premium_amount, premium_frequency, term_status
             ) VALUES ($1, $2, 2, '2026-01-01', '2026-12-31', '2026-12-15', '1000000.00', '18500.00', 'ANNUAL', 'ACTIVE')`,
            [userId, policyId]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Overlapping insurance policy term period/i,
          description: 'Overlapping INSERT into insurance_policy_terms must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('B3. Rejects terms touching the exact same boundary date (inclusive overlap)', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b3');
      const { policyId, termId: term1Id } = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED' WHERE id = $1`,
        [term1Id]
      );

      // Term 2 starts on exact same day Term 1 ends ('2026-03-31') -> must fail
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_terms (
               user_id, policy_id, term_number,
               start_date, end_date, renewal_date,
               sum_insured, premium_amount, premium_frequency, term_status
             ) VALUES ($1, $2, 2, '2026-03-31', '2027-03-30', '2027-03-15', '1000000.00', '18500.00', 'ANNUAL', 'ACTIVE')`,
            [userId, policyId]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Overlapping insurance policy term period/i,
          description: 'Inclusive boundary-touching term INSERT must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('B4. Allows updating an existing term without self-conflict (unchanged or non-overlapping dates)', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b4');
      const { policyId, termId: term1Id } = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED' WHERE id = $1`,
        [term1Id]
      );

      const term2Res = await client.query(
        `INSERT INTO insurance_policy_terms (
           user_id, policy_id, term_number,
           start_date, end_date, renewal_date,
           sum_insured, premium_amount, premium_frequency, term_status
         ) VALUES ($1, $2, 2, '2026-04-01', '2027-03-31', '2027-03-15', '1000000.00', '18500.00', 'ANNUAL', 'ACTIVE')
         RETURNING id`,
        [userId, policyId]
      );
      const term2Id = term2Res.rows[0].id as string;

      // Update Term 2 metadata/amounts with identical dates -> must NOT self-conflict
      await client.query(
        `UPDATE insurance_policy_terms
         SET sum_insured = '1500000.00', premium_amount = '21000.00', notes = 'Endorsement'
         WHERE id = $1`,
        [term2Id]
      );

      // Update Term 2 end_date within a valid non-overlapping range -> must NOT self-conflict
      await client.query(
        `UPDATE insurance_policy_terms
         SET end_date = '2027-06-30', renewal_date = '2027-06-15'
         WHERE id = $1`,
        [term2Id]
      );

      const checkRes = await client.query(
        `SELECT sum_insured::text, end_date::text FROM insurance_policy_terms WHERE id = $1`,
        [term2Id]
      );
      assert.equal(checkRes.rows[0].sum_insured, '1500000.00');
      assert.equal(checkRes.rows[0].end_date, '2027-06-30');

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('B5. Rejects updating an existing term so that it overlaps another term', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b5');
      const { policyId, termId: term1Id } = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED' WHERE id = $1`,
        [term1Id]
      );

      const term2Res = await client.query(
        `INSERT INTO insurance_policy_terms (
           user_id, policy_id, term_number,
           start_date, end_date, renewal_date,
           sum_insured, premium_amount, premium_frequency, term_status
         ) VALUES ($1, $2, 2, '2026-04-01', '2027-03-31', '2027-03-15', '1000000.00', '18500.00', 'ANNUAL', 'ACTIVE')
         RETURNING id`,
        [userId, policyId]
      );
      const term2Id = term2Res.rows[0].id as string;

      // Overlapping boundary UPDATE: move Term 2 start_date back onto Term 1's end_date
      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET start_date = '2026-03-31' WHERE id = $1`,
            [term2Id]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Overlapping insurance policy term period/i,
          description: 'UPDATE overlapping another term boundary must be rejected',
        }
      );

      // Deep overlap UPDATE: move Term 2 start_date into Term 1
      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET start_date = '2026-02-01' WHERE id = $1`,
            [term2Id]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Overlapping insurance policy term period/i,
          description: 'UPDATE overlapping another term must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('B6. Rejects reassigning policy_id or user_id on an existing term via UPDATE', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'b6a');
      const userB = await createTestUser(client, 'b6b');
      const pol1 = await createPolicyWithInitialTerm(client, userA);
      const pol2 = await createPolicyWithInitialTerm(client, userA, {
        startDate: '2028-01-01',
        endDate: '2028-12-31',
        renewalDate: '2028-12-15',
      });

      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET policy_id = $1 WHERE id = $2`,
            [pol2.policyId, pol1.termId]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Cannot reassign policy_id or user_id/i,
          description: 'Reassigning policy_id on an existing term must be rejected',
        }
      );

      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET user_id = $1 WHERE id = $2`,
            [userB, pol1.termId]
          ),
        {
          sqlState: 'P0001',
          messagePattern: /Cannot reassign policy_id or user_id/i,
          description: 'Reassigning user_id on an existing term must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });

    it('B7. Allows different policies to have identical or overlapping date ranges', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'b7');

      const pol1 = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });
      const pol2 = await createPolicyWithInitialTerm(client, userId, {
        startDate: '2025-04-01',
        endDate: '2026-03-31',
        renewalDate: '2026-03-15',
      });

      assert.notEqual(pol1.policyId, pol2.policyId);
      assert.notEqual(pol1.termId, pol2.termId);

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });
  });

  // ==========================================================================
  // C. USER DELETION CLEANUP
  // ==========================================================================
  describe('C. User Deletion Cleanup (trg_cleanup_user_insurance_before_delete)', () => {
    it('C1. Atomically removes full User A insurance graph on DELETE FROM users, preserves User B, and rolls back cleanly', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'c1_userA');
      const userB = await createTestUser(client, 'c1_userB');

      // User A — Policy 1 with 2 terms (renewed Term #1 + active Term #2), payments on both terms, amendment on Term #2
      const aPol1 = await createPolicyWithInitialTerm(client, userA, {
        policyName: 'User A Health',
        startDate: '2024-04-01',
        endDate: '2025-03-31',
        renewalDate: '2025-03-15',
      });
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
         ) VALUES ($1, $2, $3, '2024-04-02', '18500.00', 'UPI', 'UTR-A-P1-T1')`,
        [userA, aPol1.policyId, aPol1.termId]
      );
      await client.query(
        `UPDATE insurance_policy_terms SET term_status = 'RENEWED', renewed_at = NOW() WHERE id = $1`,
        [aPol1.termId]
      );
      const aPol1Term2Res = await client.query(
        `INSERT INTO insurance_policy_terms (
           user_id, policy_id, term_number,
           start_date, end_date, renewal_date,
           sum_insured, premium_amount, premium_frequency, term_status
         ) VALUES ($1, $2, 2, '2025-04-01', '2026-03-31', '2026-03-15', '1200000.00', '19800.00', 'ANNUAL', 'ACTIVE')
         RETURNING id`,
        [userA, aPol1.policyId]
      );
      const aPol1Term2Id = aPol1Term2Res.rows[0].id as string;
      await client.query(
        `UPDATE insurance_policies
         SET current_term_id = $1, start_date = '2025-04-01', end_date = '2026-03-31', renewal_date = '2026-03-15'
         WHERE id = $2`,
        [aPol1Term2Id, aPol1.policyId]
      );
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
         ) VALUES ($1, $2, $3, '2025-04-01', '19800.00', 'NET_BANKING', 'UTR-A-P1-T2')`,
        [userA, aPol1.policyId, aPol1Term2Id]
      );
      await client.query(
        `INSERT INTO insurance_policy_term_amendments (
           user_id, policy_id, policy_term_id, reason, previous_values, new_values
         ) VALUES ($1, $2, $3, 'Sum insured endorsement update', '{"sumInsured":"1200000.00"}', '{"sumInsured":"1500000.00"}')`,
        [userA, aPol1.policyId, aPol1Term2Id]
      );

      // User A — Policy 2 with Term #1 and payment
      const aPol2 = await createPolicyWithInitialTerm(client, userA, {
        policyName: 'User A Term Life',
        policyType: 'TERM',
        startDate: '2025-01-01',
        endDate: '2045-01-01',
        renewalDate: '2026-01-01',
      });
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
         ) VALUES ($1, $2, $3, '2025-01-05', '12000.00', 'AUTO_DEBIT')`,
        [userA, aPol2.policyId, aPol2.termId]
      );

      // User B — Separate policy, term, payment, and amendment
      const bPol = await createPolicyWithInitialTerm(client, userB, {
        policyName: 'User B Vehicle',
        policyType: 'VEHICLE',
      });
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
         ) VALUES ($1, $2, $3, '2025-04-10', '9500.00', 'CREDIT_CARD', 'UTR-B-1')`,
        [userB, bPol.policyId, bPol.termId]
      );
      await client.query(
        `INSERT INTO insurance_policy_term_amendments (
           user_id, policy_id, policy_term_id, reason, previous_values, new_values
         ) VALUES ($1, $2, $3, 'Vehicle IDV correction', '{"sumInsured":"500000.00"}', '{"sumInsured":"550000.00"}')`,
        [userB, bPol.policyId, bPol.termId]
      );

      const countUserGraph = async (uid: string) => {
        const [p, t, a, pay] = await Promise.all([
          client.query(`SELECT COUNT(*)::int AS c FROM insurance_policies WHERE user_id = $1`, [uid]),
          client.query(`SELECT COUNT(*)::int AS c FROM insurance_policy_terms WHERE user_id = $1`, [uid]),
          client.query(
            `SELECT COUNT(*)::int AS c FROM insurance_policy_term_amendments WHERE user_id = $1`,
            [uid]
          ),
          client.query(
            `SELECT COUNT(*)::int AS c FROM insurance_premium_payments WHERE user_id = $1`,
            [uid]
          ),
        ]);
        return {
          policies: p.rows[0].c,
          terms: t.rows[0].c,
          amendments: a.rows[0].c,
          payments: pay.rows[0].c,
        };
      };

      assert.deepEqual(await countUserGraph(userA), {
        policies: 2,
        terms: 3,
        amendments: 1,
        payments: 3,
      });
      assert.deepEqual(await countUserGraph(userB), {
        policies: 1,
        terms: 1,
        amendments: 1,
        payments: 1,
      });

      // 1. Verify atomicity when user deletion transaction rolls back
      try {
        await executeTransaction(async (tx) => {
          await tx.query(`DELETE FROM users WHERE id = $1`, [userA]);
          const insideTxCount = await tx.query(
            `SELECT COUNT(*)::int AS c FROM insurance_policies WHERE user_id = $1`,
            [userA]
          );
          assert.equal(insideTxCount.rows[0].c, 0);
          throw new RollbackSentinel();
        });
      } catch (err) {
        if (!(err instanceof RollbackSentinel)) throw err;
      }

      // After rollback, all User A records must still exist untouched
      assert.deepEqual(await countUserGraph(userA), {
        policies: 2,
        terms: 3,
        amendments: 1,
        payments: 3,
      });

      // 2. Execute actual user deletion for User A
      const delRes = await client.query(`DELETE FROM users WHERE id = $1 RETURNING id`, [userA]);
      assert.equal(delRes.rows.length, 1);

      // All User A insurance records must be completely removed
      assert.deepEqual(await countUserGraph(userA), {
        policies: 0,
        terms: 0,
        amendments: 0,
        payments: 0,
      });

      // User B records must remain completely unchanged
      assert.deepEqual(await countUserGraph(userB), {
        policies: 1,
        terms: 1,
        amendments: 1,
        payments: 1,
      });

      // Verify zero orphaned records exist referencing deleted policies/terms/users
      const orphans = await client.query(
        `SELECT
           (SELECT COUNT(*)::int FROM insurance_policies p WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id)) AS orphan_policies,
           (SELECT COUNT(*)::int FROM insurance_policy_terms t WHERE NOT EXISTS (SELECT 1 FROM insurance_policies p WHERE p.id = t.policy_id)) AS orphan_terms,
           (SELECT COUNT(*)::int FROM insurance_premium_payments pay WHERE NOT EXISTS (SELECT 1 FROM insurance_policy_terms t WHERE t.id = pay.policy_term_id)) AS orphan_payments,
           (SELECT COUNT(*)::int FROM insurance_policy_term_amendments a WHERE NOT EXISTS (SELECT 1 FROM insurance_policy_terms t WHERE t.id = a.policy_term_id)) AS orphan_amendments`
      );
      assert.deepEqual(orphans.rows[0], {
        orphan_policies: 0,
        orphan_terms: 0,
        orphan_payments: 0,
        orphan_amendments: 0,
      });

      // Cleanup User B
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });
  });

  // ==========================================================================
  // D. ORDINARY DELETION PROTECTION
  // ==========================================================================
  describe('D. Ordinary Deletion Protection & Unused-Policy Deletion Sequence', () => {
    it('D1. Rejects direct deletion of a policy with history (terms/payments) with RESTRICT violation 23001', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'd1');
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);

      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
         ) VALUES ($1, $2, $3, '2025-04-05', '18500.00', 'UPI')`,
        [userId, policyId, termId]
      );

      await assertPgRejects(
        () => client.query(`DELETE FROM insurance_policies WHERE id = $1`, [policyId]),
        {
          sqlState: '23001',
          messagePattern: /violates RESTRICT setting of foreign key constraint/i,
          description: 'Direct DELETE of a policy with history must fail with ON DELETE RESTRICT (23001)',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('D2. Rejects direct deletion of a term referenced by payments', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'd2');
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);

      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
         ) VALUES ($1, $2, $3, '2025-04-05', '18500.00', 'UPI')`,
        [userId, policyId, termId]
      );

      // Even after clearing current_term_id, term referenced by payments must be blocked
      await client.query(`UPDATE insurance_policies SET current_term_id = NULL WHERE id = $1`, [
        policyId,
      ]);

      await assertPgRejects(
        () => client.query(`DELETE FROM insurance_policy_terms WHERE id = $1`, [termId]),
        {
          sqlState: '23001',
          messagePattern: /fk_ins_payments_term_policy_user/i,
          description: 'Direct DELETE of a term referenced by payments must fail with 23001',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('D3. Rejects direct deletion of a term referenced by amendments', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'd3');
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);

      await client.query(
        `INSERT INTO insurance_policy_term_amendments (
           user_id, policy_id, policy_term_id, reason, previous_values, new_values
         ) VALUES ($1, $2, $3, 'Correct typo in sum insured', '{"sumInsured":"1000000.00"}', '{"sumInsured":"1100000.00"}')`,
        [userId, policyId, termId]
      );

      // Even after clearing current_term_id, term referenced by amendments must be blocked
      await client.query(`UPDATE insurance_policies SET current_term_id = NULL WHERE id = $1`, [
        policyId,
      ]);

      await assertPgRejects(
        () => client.query(`DELETE FROM insurance_policy_terms WHERE id = $1`, [termId]),
        {
          sqlState: '23001',
          messagePattern: /fk_ins_amendments_term_policy_user/i,
          description: 'Direct DELETE of a term referenced by amendments must fail with 23001',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('D4. Executes approved transactional unused-policy deletion sequence cleanly', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'd4');
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);

      // Attempting to delete term while current_term_id still points to it must fail
      await assertPgRejects(
        () => client.query(`DELETE FROM insurance_policy_terms WHERE id = $1`, [termId]),
        {
          sqlState: '23001',
          messagePattern: /fk_ins_policies_current_term/i,
          description: 'Deleting term still referenced by current_term_id must fail with 23001',
        }
      );

      // Execute approved 3-step unused-policy deletion transaction
      await executeTransaction(async (tx) => {
        await tx.query(
          `UPDATE insurance_policies SET current_term_id = NULL WHERE id = $1 AND user_id = $2`,
          [policyId, userId]
        );
        await tx.query(
          `DELETE FROM insurance_policy_terms WHERE policy_id = $1 AND user_id = $2`,
          [policyId, userId]
        );
        await tx.query(
          `DELETE FROM insurance_policies WHERE id = $1 AND user_id = $2`,
          [policyId, userId]
        );
      });

      const remainingPol = await client.query(
        `SELECT COUNT(*)::int AS c FROM insurance_policies WHERE id = $1`,
        [policyId]
      );
      const remainingTerms = await client.query(
        `SELECT COUNT(*)::int AS c FROM insurance_policy_terms WHERE policy_id = $1`,
        [policyId]
      );
      assert.equal(remainingPol.rows[0].c, 0);
      assert.equal(remainingTerms.rows[0].c, 0);

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });
  });

  // ==========================================================================
  // E. OWNERSHIP AND REFERENTIAL INTEGRITY
  // ==========================================================================
  describe('E. Cross-User and Cross-Policy Ownership Integrity (Composite FKs)', () => {
    it('E1. Term cannot reference another user policy', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'e1_a');
      const userB = await createTestUser(client, 'e1_b');
      const polA = await createPolicyWithInitialTerm(client, userA);

      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_terms (
               user_id, policy_id, term_number,
               start_date, end_date, renewal_date,
               sum_insured, premium_amount, premium_frequency, term_status
             ) VALUES ($1, $2, 2, '2026-04-01', '2027-03-31', '2027-03-15', '1000000.00', '18500.00', 'ANNUAL', 'RENEWED')`,
            [userB, polA.policyId]
          ),
        {
          sqlState: '23503',
          description: 'Term with User B user_id referencing User A policy must fail with 23503',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });

    it('E2. Payment cannot reference a term belonging to another policy or another user', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'e2_a');
      const userB = await createTestUser(client, 'e2_b');
      const polA1 = await createPolicyWithInitialTerm(client, userA);
      const polA2 = await createPolicyWithInitialTerm(client, userA);
      const polB1 = await createPolicyWithInitialTerm(client, userB);

      // Same user, mismatched policy_id vs policy_term_id
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
             ) VALUES ($1, $2, $3, '2025-04-05', '5000.00', 'UPI')`,
            [userA, polA1.policyId, polA2.termId]
          ),
        {
          sqlState: '23503',
          description: 'Payment referencing Policy A2 term under Policy A1 must fail with 23503',
        }
      );

      // Cross-user: User B attempting to log payment against User A's policy & term
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
             ) VALUES ($1, $2, $3, '2025-04-05', '5000.00', 'UPI')`,
            [userB, polA1.policyId, polA1.termId]
          ),
        {
          sqlState: '23503',
          description: 'Payment with User B user_id referencing User A policy/term must fail with 23503',
        }
      );

      // Cross-user term under User A's policy
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
             ) VALUES ($1, $2, $3, '2025-04-05', '5000.00', 'UPI')`,
            [userA, polA1.policyId, polB1.termId]
          ),
        {
          sqlState: '23503',
          description: 'Payment referencing User B term under User A policy must fail with 23503',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });

    it('E3. Amendment cannot reference a term belonging to another policy or another user', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'e3_a');
      const userB = await createTestUser(client, 'e3_b');
      const polA1 = await createPolicyWithInitialTerm(client, userA);
      const polA2 = await createPolicyWithInitialTerm(client, userA);

      // Same user, wrong policy for term
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_term_amendments (
               user_id, policy_id, policy_term_id, reason, previous_values, new_values
             ) VALUES ($1, $2, $3, 'Cross-policy mismatch test', '{}', '{}')`,
            [userA, polA1.policyId, polA2.termId]
          ),
        {
          sqlState: '23503',
          description: 'Amendment referencing Policy A2 term under Policy A1 must fail with 23503',
        }
      );

      // Cross-user mismatch
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_term_amendments (
               user_id, policy_id, policy_term_id, reason, previous_values, new_values
             ) VALUES ($1, $2, $3, 'Cross-user mismatch test', '{}', '{}')`,
            [userB, polA1.policyId, polA1.termId]
          ),
        {
          sqlState: '23503',
          description: 'Amendment with User B user_id referencing User A term must fail with 23503',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });

    it('E4. Policy cannot point to another user term as its current_term_id', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'e4_a');
      const userB = await createTestUser(client, 'e4_b');
      const polA = await createPolicyWithInitialTerm(client, userA);
      const polB = await createPolicyWithInitialTerm(client, userB);

      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policies SET current_term_id = $1 WHERE id = $2`,
            [polB.termId, polA.policyId]
          ),
        {
          sqlState: '23503',
          description: 'User A policy must not point to User B term as current_term_id',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });
  });

  // ==========================================================================
  // F. ADDITIONAL CONSTRAINTS
  // ==========================================================================
  describe('F. Validation Checks, Idempotency, Reference Uniqueness & Same-Day Payments', () => {
    it('F1. Rejects empty or whitespace-only policy_name, provider, policy_number, and short amendment reason', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'f1');

      for (const [field, badValues] of [
        ['policy_name', ['', '   ']],
        ['provider', ['', ' \t ']],
        ['policy_number', ['', '   ']],
      ] as const) {
        for (const badVal of badValues) {
          const vals = {
            policy_name: 'Valid Policy',
            provider: 'Valid Insurer',
            policy_number: `POL-${crypto.randomUUID().slice(0, 8)}`,
            [field]: badVal,
          };
          await assertPgRejects(
            () =>
              client.query(
                `INSERT INTO insurance_policies (
                   user_id, policy_name, provider, policy_number, policy_type,
                   sum_insured, premium_amount, premium_frequency,
                   start_date, end_date, renewal_date
                 ) VALUES ($1, $2, $3, $4, 'HEALTH', '500000.00', '10000.00', 'ANNUAL', '2025-04-01', '2026-03-31', '2026-03-15')`,
                [userId, vals.policy_name, vals.provider, vals.policy_number]
              ),
            {
              sqlState: '23514',
              description: `Blank/whitespace ${field} ("${badVal}") must be rejected`,
            }
          );
        }
      }

      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policy_term_amendments (
               user_id, policy_id, policy_term_id, reason, previous_values, new_values
             ) VALUES ($1, $2, $3, '  abc  ', '{}', '{}')`,
            [userId, policyId, termId]
          ),
        {
          sqlState: '23514',
          description: 'Amendment reason shorter than 5 trimmed chars must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('F2. Rejects invalid date ranges, invalid stored statuses, and zero or negative monetary amounts', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'f2');

      // end_date < start_date on policy
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policies (
               user_id, policy_name, provider, policy_number, policy_type,
               sum_insured, premium_amount, premium_frequency,
               start_date, end_date, renewal_date
             ) VALUES ($1, 'Bad End Date', 'LIC', 'POL-BAD-END', 'LIFE', '500000.00', '10000.00', 'ANNUAL', '2026-04-01', '2026-03-31', '2026-04-15')`,
            [userId]
          ),
        { sqlState: '23514', description: 'end_date < start_date must be rejected on policy' }
      );

      // renewal_date < start_date on policy
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policies (
               user_id, policy_name, provider, policy_number, policy_type,
               sum_insured, premium_amount, premium_frequency,
               start_date, end_date, renewal_date
             ) VALUES ($1, 'Bad Renewal Date', 'LIC', 'POL-BAD-REN', 'LIFE', '500000.00', '10000.00', 'ANNUAL', '2026-04-01', '2027-03-31', '2026-03-31')`,
            [userId]
          ),
        { sqlState: '23514', description: 'renewal_date < start_date must be rejected on policy' }
      );

      // Stored status cannot be 'EXPIRED' and ARCHIVED must sync with is_active = FALSE
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policies (
               user_id, policy_name, provider, policy_number, policy_type,
               sum_insured, premium_amount, premium_frequency,
               start_date, end_date, renewal_date, status, is_active
             ) VALUES ($1, 'Bad Status', 'LIC', 'POL-BAD-ST', 'LIFE', '500000.00', '10000.00', 'ANNUAL', '2025-04-01', '2026-03-31', '2026-03-15', 'EXPIRED', TRUE)`,
            [userId]
          ),
        { sqlState: '23514', description: 'Stored status EXPIRED must be rejected by CHECK' }
      );

      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_policies (
               user_id, policy_name, provider, policy_number, policy_type,
               sum_insured, premium_amount, premium_frequency,
               start_date, end_date, renewal_date, status, is_active
             ) VALUES ($1, 'Desynced Archive', 'LIC', 'POL-BAD-ARC', 'LIFE', '500000.00', '10000.00', 'ANNUAL', '2025-04-01', '2026-03-31', '2026-03-15', 'ARCHIVED', TRUE)`,
            [userId]
          ),
        { sqlState: '23514', description: 'ARCHIVED with is_active=TRUE must be rejected by CHECK' }
      );

      // Zero and negative payment amounts + inverted billing period
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId);

      for (const badAmount of ['0.00', '-150.00']) {
        await assertPgRejects(
          () =>
            client.query(
              `INSERT INTO insurance_premium_payments (
                 user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method
               ) VALUES ($1, $2, $3, '2025-04-05', $4, 'UPI')`,
              [userId, policyId, termId, badAmount]
            ),
          {
            sqlState: '23514',
            description: `Payment amount ${badAmount} must be rejected`,
          }
        );
      }

      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method,
               billing_period_start, billing_period_end
             ) VALUES ($1, $2, $3, '2025-04-05', '1500.00', 'UPI', '2025-05-01', '2025-04-01')`,
            [userId, policyId, termId]
          ),
        {
          sqlState: '23514',
          description: 'billing_period_end < billing_period_start must be rejected',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('F3. Rejects empty/whitespace idempotency keys and duplicate non-empty idempotency keys per user', async () => {
      const client = await getRawPgClient();
      const userA = await createTestUser(client, 'f3_a');
      const userB = await createTestUser(client, 'f3_b');
      const polA = await createPolicyWithInitialTerm(client, userA);
      const polB = await createPolicyWithInitialTerm(client, userB);

      // Blank/whitespace idempotency key on payment -> rejected by CHECK
      for (const badKey of ['', '   ']) {
        await assertPgRejects(
          () =>
            client.query(
              `INSERT INTO insurance_premium_payments (
                 user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, idempotency_key
               ) VALUES ($1, $2, $3, '2025-04-05', '1000.00', 'UPI', $4)`,
              [userA, polA.policyId, polA.termId, badKey]
            ),
          {
            sqlState: '23514',
            description: `Blank payment idempotency_key ("${badKey}") must be rejected`,
          }
        );
      }

      // Blank/whitespace idempotency key on term -> rejected by CHECK
      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET idempotency_key = '   ' WHERE id = $1`,
            [polA.termId]
          ),
        {
          sqlState: '23514',
          description: 'Whitespace term idempotency_key must be rejected',
        }
      );

      // Duplicate non-empty payment idempotency key for same user -> rejected by UNIQUE index (23505)
      const sharedKey = `idem-${crypto.randomUUID()}`;
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, idempotency_key
         ) VALUES ($1, $2, $3, '2025-04-05', '1000.00', 'UPI', $4)`,
        [userA, polA.policyId, polA.termId, sharedKey]
      );

      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, idempotency_key
             ) VALUES ($1, $2, $3, '2025-04-06', '2000.00', 'UPI', $4)`,
            [userA, polA.policyId, polA.termId, sharedKey]
          ),
        {
          sqlState: '23505',
          description: 'Duplicate payment idempotency_key for same user must fail with 23505',
        }
      );

      // Another user using the same idempotency_key succeeds (scoped per user_id)
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, idempotency_key
         ) VALUES ($1, $2, $3, '2025-04-05', '1000.00', 'UPI', $4)`,
        [userB, polB.policyId, polB.termId, sharedKey]
      );

      // Duplicate non-empty term idempotency key for same user -> rejected (23505)
      const termKey = `term-idem-${crypto.randomUUID()}`;
      const polA2 = await createPolicyWithInitialTerm(client, userA);
      await client.query(
        `UPDATE insurance_policy_terms SET idempotency_key = $1 WHERE id = $2`,
        [termKey, polA.termId]
      );
      await assertPgRejects(
        () =>
          client.query(
            `UPDATE insurance_policy_terms SET idempotency_key = $1 WHERE id = $2`,
            [termKey, polA2.termId]
          ),
        {
          sqlState: '23505',
          description: 'Duplicate term idempotency_key for same user must fail with 23505',
        }
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userA]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userB]);
    });

    it('F4. Rejects duplicate non-empty reference_number per policy ignoring case and surrounding whitespace', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'f4');
      const pol1 = await createPolicyWithInitialTerm(client, userId);
      const pol2 = await createPolicyWithInitialTerm(client, userId);

      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
         ) VALUES ($1, $2, $3, '2025-04-05', '5000.00', 'UPI', 'UTR-ABC-123')`,
        [userId, pol1.policyId, pol1.termId]
      );

      // Same policy, different case and surrounding whitespace -> rejected (23505)
      await assertPgRejects(
        () =>
          client.query(
            `INSERT INTO insurance_premium_payments (
               user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
             ) VALUES ($1, $2, $3, '2025-04-06', '6000.00', 'UPI', '  utr-abc-123  ')`,
            [userId, pol1.policyId, pol1.termId]
          ),
        {
          sqlState: '23505',
          description: 'Duplicate reference_number (case/whitespace-insensitive) on same policy must fail with 23505',
        }
      );

      // Different policy may reuse the same reference number (e.g. bundled insurer receipt)
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number
         ) VALUES ($1, $2, $3, '2025-04-05', '5000.00', 'UPI', 'UTR-ABC-123')`,
        [userId, pol2.policyId, pol2.termId]
      );

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    it('F5. Allows two legitimate payments with the exact same date and amount on the same policy', async () => {
      const client = await getRawPgClient();
      const userId = await createTestUser(client, 'f5');
      const { policyId, termId } = await createPolicyWithInitialTerm(client, userId, {
        premiumFrequency: 'MONTHLY',
        premiumAmount: '2500.00',
      });

      const key1 = `pay-${crypto.randomUUID()}`;
      const key2 = `pay-${crypto.randomUUID()}`;

      // Payment 1: no reference number
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number, idempotency_key
         ) VALUES ($1, $2, $3, '2025-05-10', '2500.00', 'UPI', NULL, $4)`,
        [userId, policyId, termId, key1]
      );

      // Payment 2: exact same policy, exact same payment_date, exact same amount_paid, empty/null ref, distinct idempotency_key
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number, idempotency_key
         ) VALUES ($1, $2, $3, '2025-05-10', '2500.00', 'UPI', NULL, $4)`,
        [userId, policyId, termId, key2]
      );

      // Payment 3: exact same date and amount again with empty-string reference and null idempotency_key
      await client.query(
        `INSERT INTO insurance_premium_payments (
           user_id, policy_id, policy_term_id, payment_date, amount_paid, payment_method, reference_number, idempotency_key
         ) VALUES ($1, $2, $3, '2025-05-10', '2500.00', 'UPI', '   ', NULL)`,
        [userId, policyId, termId]
      );

      const res = await client.query(
        `SELECT COUNT(*)::int AS c, SUM(amount_paid)::text AS total
         FROM insurance_premium_payments
         WHERE policy_id = $1 AND payment_date = '2025-05-10'`,
        [policyId]
      );
      assert.equal(res.rows[0].c, 3);
      assert.equal(res.rows[0].total, '7500.00');

      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });
  });
});
