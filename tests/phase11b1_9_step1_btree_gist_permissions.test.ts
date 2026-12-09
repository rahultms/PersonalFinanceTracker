import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ensureIdentifierHistoryExclusionConstraint,
  getPeriodProtectionStatus,
  runMigrations,
} from '../backend/src/db/migrate.ts';
import type { RawSqlClient } from '../backend/src/db/index.ts';

function createPgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe('Phase 11B.1.9 — Step 1: btree_gist Startup Permission Remediation', () => {
  it('1. Safely skips optional exclusion constraint on SQLSTATE 42501 during CREATE EXTENSION when overlap trigger is verified enabled', async () => {
    const executedSql: string[] = [];
    const logs: string[] = [];

    const mockClient: RawSqlClient = {
      query: async (sqlText: string) => {
        executedSql.push(sqlText.trim());
        if (sqlText.includes('FROM pg_extension')) {
          return { rows: [] };
        }
        if (sqlText.includes('CREATE EXTENSION IF NOT EXISTS btree_gist')) {
          throw createPgError('42501', 'permission denied to create extension "btree_gist"');
        }
        if (sqlText.includes('FROM pg_proc')) {
          return { rows: [{ proname: 'check_identifier_history_overlap' }] };
        }
        if (sqlText.includes('FROM pg_trigger')) {
          return { rows: [{ tgname: 'trg_check_identifier_history_overlap', tgenabled: 'O' }] };
        }
        throw new Error(`Unexpected query: ${sqlText}`);
      },
      exec: async () => {},
    };

    const result = await ensureIdentifierHistoryExclusionConstraint(mockClient, {
      logger: { log: (msg) => logs.push(msg) },
    });

    assert.equal(result.status, 'skipped_insufficient_privilege');
    assert.equal(result.extensionAlreadyInstalled, false);
    assert.equal(result.constraintCreated, false);
    assert.equal(result.triggerVerified, true);

    assert.equal(
      executedSql.some((sql) => sql.includes('ALTER TABLE instrument_identifier_history')),
      false,
      'Must not attempt ALTER TABLE ... ADD CONSTRAINT when CREATE EXTENSION failed with 42501'
    );
    assert.ok(
      logs.some(
        (line) =>
          line.includes('42501') &&
          line.includes('trg_check_identifier_history_overlap') &&
          line.includes('btree_gist')
      ),
      'Must emit clear operational notice citing SQLSTATE 42501 and active trigger protection'
    );
  });

  it('2. Fails loudly on SQLSTATE 42501 if overlap trigger function is missing, trigger is missing, or trigger is disabled', async () => {
    const scenarios: Array<{
      name: string;
      procRows: Array<Record<string, unknown>>;
      triggerRows: Array<Record<string, unknown>>;
    }> = [
      {
        name: 'missing trigger function',
        procRows: [],
        triggerRows: [{ tgname: 'trg_check_identifier_history_overlap', tgenabled: 'O' }],
      },
      {
        name: 'missing trigger',
        procRows: [{ proname: 'check_identifier_history_overlap' }],
        triggerRows: [],
      },
      {
        name: 'disabled trigger (tgenabled=D)',
        procRows: [{ proname: 'check_identifier_history_overlap' }],
        triggerRows: [{ tgname: 'trg_check_identifier_history_overlap', tgenabled: 'D' }],
      },
    ];

    for (const scenario of scenarios) {
      const mockClient: RawSqlClient = {
        query: async (sqlText: string) => {
          if (sqlText.includes('FROM pg_extension')) {
            return { rows: [] };
          }
          if (sqlText.includes('CREATE EXTENSION IF NOT EXISTS btree_gist')) {
            throw createPgError('42501', 'permission denied to create extension "btree_gist"');
          }
          if (sqlText.includes('FROM pg_proc')) {
            return { rows: scenario.procRows };
          }
          if (sqlText.includes('FROM pg_trigger')) {
            return { rows: scenario.triggerRows };
          }
          throw new Error(`Unexpected query: ${sqlText}`);
        },
        exec: async () => {},
      };

      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(mockClient, { logger: { log: () => {} } }),
        /Cannot skip optional btree_gist exclusion constraint.*trg_check_identifier_history_overlap/,
        `Must fail loudly when overlap protection is compromised (${scenario.name})`
      );
    }
  });

  it('3. Uses pre-installed btree_gist without running CREATE EXTENSION and installs/verifies exclusion constraint', async () => {
    const executedSql: string[] = [];
    const logs: string[] = [];

    const mockClient: RawSqlClient = {
      query: async (sqlText: string) => {
        executedSql.push(sqlText.trim());
        if (sqlText.includes('FROM pg_extension')) {
          return { rows: [{ extname: 'btree_gist' }] };
        }
        if (sqlText.includes('CREATE EXTENSION')) {
          throw new Error('CREATE EXTENSION must not be called when btree_gist is already installed');
        }
        if (sqlText.includes('FROM pg_constraint')) {
          return { rows: [] };
        }
        if (sqlText.includes('ADD CONSTRAINT excl_inst_ident_hist_period')) {
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sqlText}`);
      },
      exec: async () => {},
    };

    const result = await ensureIdentifierHistoryExclusionConstraint(mockClient, {
      logger: { log: (msg) => logs.push(msg) },
    });

    assert.equal(result.status, 'installed');
    assert.equal(result.extensionAlreadyInstalled, true);
    assert.equal(result.constraintCreated, true);
    assert.equal(
      executedSql.some((sql) => sql.includes('CREATE EXTENSION')),
      false,
      'Must skip CREATE EXTENSION when pg_extension reports btree_gist is already installed'
    );
    assert.equal(
      executedSql.some((sql) => sql.includes('ADD CONSTRAINT excl_inst_ident_hist_period')),
      true,
      'Must install excl_inst_ident_hist_period when btree_gist is pre-installed'
    );
    assert.ok(
      logs.some((line) => line.includes('excl_inst_ident_hist_period verified')),
      'Must log constraint verification'
    );

    // Also verify idempotency when constraint already exists
    const idempotentSql: string[] = [];
    const existingConstraintClient: RawSqlClient = {
      query: async (sqlText: string) => {
        idempotentSql.push(sqlText.trim());
        if (sqlText.includes('FROM pg_extension')) {
          return { rows: [{ extname: 'btree_gist' }] };
        }
        if (sqlText.includes('FROM pg_constraint')) {
          return { rows: [{ conname: 'excl_inst_ident_hist_period' }] };
        }
        throw new Error(`Unexpected query: ${sqlText}`);
      },
      exec: async () => {},
    };

    const existingResult = await ensureIdentifierHistoryExclusionConstraint(
      existingConstraintClient,
      { logger: { log: () => {} } }
    );
    assert.equal(existingResult.status, 'installed');
    assert.equal(existingResult.extensionAlreadyInstalled, true);
    assert.equal(existingResult.constraintCreated, false);
    assert.equal(
      idempotentSql.some((sql) => sql.includes('ALTER TABLE')),
      false
    );
  });

  it('4. Never swallows SQLSTATE 42501 or 23P01 errors from ALTER TABLE ... ADD CONSTRAINT', async () => {
    const alterErrors = [
      createPgError('42501', 'must be owner of table instrument_identifier_history'),
      createPgError(
        '23P01',
        'could not create exclusion constraint "excl_inst_ident_hist_period"'
      ),
    ];

    for (const alterErr of alterErrors) {
      const mockClient: RawSqlClient = {
        query: async (sqlText: string) => {
          if (sqlText.includes('FROM pg_extension')) {
            return { rows: [{ extname: 'btree_gist' }] };
          }
          if (sqlText.includes('FROM pg_constraint')) {
            return { rows: [] };
          }
          if (sqlText.includes('ALTER TABLE instrument_identifier_history')) {
            throw alterErr;
          }
          throw new Error(`Unexpected query: ${sqlText}`);
        },
        exec: async () => {},
      };

      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(mockClient, { logger: { log: () => {} } }),
        (err: any) => err === alterErr && err.code === alterErr.code,
        `ALTER TABLE error (${alterErr.code}) must propagate without being swallowed`
      );
    }
  });

  it('5. Never swallows unrelated errors during CREATE EXTENSION (e.g. 08006, 42601, generic error)', async () => {
    const unrelatedErrors: Array<Error & { code?: string }> = [
      createPgError('08006', 'connection failure'),
      createPgError('42601', 'syntax error at or near "EXTENSION"'),
      new Error('Unexpected database transport failure'),
    ];

    for (const unexpectedErr of unrelatedErrors) {
      const mockClient: RawSqlClient = {
        query: async (sqlText: string) => {
          if (sqlText.includes('FROM pg_extension')) {
            return { rows: [] };
          }
          if (sqlText.includes('CREATE EXTENSION IF NOT EXISTS btree_gist')) {
            throw unexpectedErr;
          }
          throw new Error(`Unexpected query: ${sqlText}`);
        },
        exec: async () => {},
      };

      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(mockClient, { logger: { log: () => {} } }),
        (err: any) => err === unexpectedErr,
        `Unrelated CREATE EXTENSION error (${unexpectedErr.code ?? 'no-code'}) must be re-thrown`
      );
    }
  });

  it('6. Preserves existing 0A000 / 58P01 unavailable-extension fallback with active trigger verification', async () => {
    const unavailableErrors = [
      createPgError('0A000', 'extension "btree_gist" is not supported'),
      createPgError('58P01', 'could not open extension control file "/usr/share/postgresql/extension/btree_gist.control"'),
      new Error('extension "btree_gist" is not available'),
    ];

    for (const unavailErr of unavailableErrors) {
      const logs: string[] = [];
      const mockClient: RawSqlClient = {
        query: async (sqlText: string) => {
          if (sqlText.includes('FROM pg_extension')) {
            return { rows: [] };
          }
          if (sqlText.includes('CREATE EXTENSION IF NOT EXISTS btree_gist')) {
            throw unavailErr;
          }
          if (sqlText.includes('FROM pg_proc')) {
            return { rows: [{ proname: 'check_identifier_history_overlap' }] };
          }
          if (sqlText.includes('FROM pg_trigger')) {
            return { rows: [{ tgname: 'trg_check_identifier_history_overlap', tgenabled: 'A' }] };
          }
          throw new Error(`Unexpected query: ${sqlText}`);
        },
        exec: async () => {},
      };

      const result = await ensureIdentifierHistoryExclusionConstraint(mockClient, {
        logger: { log: (msg) => logs.push(msg) },
      });

      assert.equal(result.status, 'skipped_unavailable');
      assert.equal(result.extensionAlreadyInstalled, false);
      assert.equal(result.constraintCreated, false);
      assert.equal(result.triggerVerified, true);
      assert.ok(
        logs.some((line) => line.includes('trg_check_identifier_history_overlap')),
        'Must log active trigger notice on unavailable extension fallback'
      );
    }
  });

  it('7. Live database runMigrations() succeeds and verifies active overlap trigger protection', async () => {
    await runMigrations();

    const protection = await getPeriodProtectionStatus();
    assert.equal(
      protection.triggerFunctionExists,
      true,
      'check_identifier_history_overlap function must exist after live runMigrations()'
    );
    assert.equal(
      protection.triggerExists,
      true,
      'trg_check_identifier_history_overlap trigger must exist after live runMigrations()'
    );
    assert.equal(
      protection.triggerEnabled,
      true,
      'trg_check_identifier_history_overlap trigger must be enabled after live runMigrations()'
    );
  });
});
