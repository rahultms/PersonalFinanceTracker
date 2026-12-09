import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ensureIdentifierHistoryExclusionConstraint,
  getPeriodProtectionStatus,
  runMigrations,
} from '../backend/src/db/migrate.ts';
import { executeTransaction, type RawSqlClient } from '../backend/src/db/index.ts';

function createPgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

const VALID_TRIGGER_CATALOG_ROW = {
  triggerName: 'trg_check_identifier_history_overlap',
  triggerEnabled: 'O',
  tableName: 'instrument_identifier_history',
  functionName: 'check_identifier_history_overlap',
};

class RollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_TEST_TRANSACTION');
  }
}

async function runInRolledBackTransaction(
  fn: (tx: RawSqlClient) => Promise<void>
): Promise<void> {
  try {
    await executeTransaction(async (tx) => {
      await fn(tx);
      throw new RollbackSentinel();
    });
  } catch (err) {
    if (!(err instanceof RollbackSentinel)) {
      throw err;
    }
  }
}

function createPermissionDeniedClientOverLiveTx(tx: RawSqlClient): RawSqlClient {
  return {
    query: async (sqlText: string, params?: any[]) => {
      if (sqlText.includes('FROM pg_extension')) {
        return { rows: [] };
      }
      if (sqlText.includes('CREATE EXTENSION IF NOT EXISTS btree_gist')) {
        throw createPgError('42501', 'permission denied to create extension "btree_gist"');
      }
      return await tx.query(sqlText, params);
    },
    exec: async (sqlText: string) => tx.exec(sqlText),
  };
}

describe('Phase 11B.1.9 — Step 1 & 1.1: btree_gist Startup Permission Remediation & Scoped Trigger Verification', () => {
  it('1. Safely skips optional exclusion constraint on SQLSTATE 42501 during CREATE EXTENSION when exact table/function trigger is verified enabled', async () => {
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
        if (sqlText.includes('FROM pg_trigger')) {
          assert.ok(
            sqlText.includes('JOIN pg_class') &&
              sqlText.includes('JOIN pg_namespace') &&
              sqlText.includes('JOIN pg_proc') &&
              sqlText.includes("c.relname = 'instrument_identifier_history'") &&
              sqlText.includes("p.proname = 'check_identifier_history_overlap'"),
            'Trigger verification query must join pg_trigger, pg_class, pg_namespace, and pg_proc for instrument_identifier_history and check_identifier_history_overlap'
          );
          return { rows: [VALID_TRIGGER_CATALOG_ROW] };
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

  it('2. Fails loudly on SQLSTATE 42501 if trigger is missing, disabled, on the wrong table, or attached to the wrong function (unit validation)', async () => {
    const scenarios: Array<{
      name: string;
      rows: Array<Record<string, unknown>>;
    }> = [
      {
        name: 'missing trigger/function match (empty catalog result)',
        rows: [],
      },
      {
        name: 'disabled trigger (tgenabled=D)',
        rows: [{ ...VALID_TRIGGER_CATALOG_ROW, triggerEnabled: 'D' }],
      },
      {
        name: 'same-named enabled trigger on a different table',
        rows: [{ ...VALID_TRIGGER_CATALOG_ROW, tableName: 'accounts' }],
      },
      {
        name: 'trigger attached to wrong function',
        rows: [{ ...VALID_TRIGGER_CATALOG_ROW, functionName: 'some_other_trigger_fn' }],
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
          if (sqlText.includes('FROM pg_trigger')) {
            return { rows: scenario.rows };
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
      createPgError(
        '58P01',
        'could not open extension control file "/usr/share/postgresql/extension/btree_gist.control"'
      ),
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
          if (sqlText.includes('FROM pg_trigger')) {
            return { rows: [{ ...VALID_TRIGGER_CATALOG_ROW, triggerEnabled: 'A' }] };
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

  it('7. Live DB catalog verification accepts exact enabled trigger on instrument_identifier_history', async () => {
    await runMigrations();

    const protection = await getPeriodProtectionStatus();
    assert.equal(protection.triggerFunctionExists, true);
    assert.equal(protection.triggerExists, true);
    assert.equal(protection.triggerEnabled, true);

    await runInRolledBackTransaction(async (tx) => {
      const client = createPermissionDeniedClientOverLiveTx(tx);
      const result = await ensureIdentifierHistoryExclusionConstraint(client, {
        logger: { log: () => {} },
      });

      assert.equal(result.status, 'skipped_insufficient_privilege');
      assert.equal(result.triggerVerified, true);
    });
  });

  it('8. Live DB catalog verification rejects a same-named enabled trigger placed on a different table', async () => {
    await runMigrations();

    await runInRolledBackTransaction(async (tx) => {
      // Remove the real trigger on instrument_identifier_history, then attach an enabled
      // trigger with the exact same name and function onto a different table.
      await tx.query(
        `DROP TRIGGER IF EXISTS trg_check_identifier_history_overlap ON instrument_identifier_history`
      );
      await tx.query(
        `CREATE TABLE tmp_wrong_trigger_target (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`
      );
      await tx.query(
        `CREATE TRIGGER trg_check_identifier_history_overlap
         BEFORE INSERT OR UPDATE ON tmp_wrong_trigger_target
         FOR EACH ROW
         EXECUTE FUNCTION check_identifier_history_overlap()`
      );

      const client = createPermissionDeniedClientOverLiveTx(tx);
      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(client, { logger: { log: () => {} } }),
        /Cannot skip optional btree_gist exclusion constraint.*trg_check_identifier_history_overlap/,
        'Same-named enabled trigger on a different table must be rejected by real catalog joins'
      );
    });
  });

  it('9. Live DB catalog verification rejects trg_check_identifier_history_overlap attached to the wrong function', async () => {
    await runMigrations();

    await runInRolledBackTransaction(async (tx) => {
      // Leave check_identifier_history_overlap() in pg_proc, but rebind the trigger on
      // instrument_identifier_history to an unrelated no-op trigger function.
      await tx.query(
        `CREATE OR REPLACE FUNCTION wrong_identifier_history_fn()
         RETURNS TRIGGER AS $$
         BEGIN
           RETURN NEW;
         END;
         $$ LANGUAGE plpgsql`
      );
      await tx.query(
        `DROP TRIGGER IF EXISTS trg_check_identifier_history_overlap ON instrument_identifier_history`
      );
      await tx.query(
        `CREATE TRIGGER trg_check_identifier_history_overlap
         BEFORE INSERT OR UPDATE ON instrument_identifier_history
         FOR EACH ROW
         EXECUTE FUNCTION wrong_identifier_history_fn()`
      );

      const client = createPermissionDeniedClientOverLiveTx(tx);
      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(client, { logger: { log: () => {} } }),
        /Cannot skip optional btree_gist exclusion constraint.*trg_check_identifier_history_overlap/,
        'Trigger attached to wrong function must be rejected even when check_identifier_history_overlap exists in pg_proc'
      );
    });
  });

  it('10. Live DB catalog verification rejects disabled trg_check_identifier_history_overlap on instrument_identifier_history', async () => {
    await runMigrations();

    await runInRolledBackTransaction(async (tx) => {
      await tx.query(
        `ALTER TABLE instrument_identifier_history DISABLE TRIGGER trg_check_identifier_history_overlap`
      );

      const client = createPermissionDeniedClientOverLiveTx(tx);
      await assert.rejects(
        () => ensureIdentifierHistoryExclusionConstraint(client, { logger: { log: () => {} } }),
        /Cannot skip optional btree_gist exclusion constraint.*trg_check_identifier_history_overlap/,
        'Disabled trigger on instrument_identifier_history must be rejected by real catalog joins'
      );
    });
  });
});
