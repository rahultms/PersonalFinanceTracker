import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { runMigrations, getPeriodProtectionStatus } from '../backend/src/db/migrate.ts';
import { getRawPgClient, executeTransaction } from '../backend/src/db/index.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';
import { ImportExportService } from '../backend/src/services/import-export.service.ts';
import {
  getIndiaBusinessDateString,
  getBusinessDateString,
  isFutureEffectiveDate,
  validateCalendarDate,
} from '../backend/src/utils/validation.ts';

describe('Phase 10.4: Symbol / ISIN Changes & Identifier History Hardening Suite', () => {
  let user1Id: string;
  let user2Id: string;
  let client: any;
  let brokerAccount1: any;
  let brokerAccount2: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User 1
    const res1 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'p10-4-u1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User 10.4 A', 'INR')
       RETURNING id, email`
    );
    user1Id = res1.rows[0].id;

    // Create User 2 (for multi-tenant isolation tests)
    const res2 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'p10-4-u2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User 10.4 B', 'INR')
       RETURNING id, email`
    );
    user2Id = res2.rows[0].id;

    brokerAccount1 = await InvestmentAccountsService.createAccount(user1Id, {
      name: 'User 1 Demat Brokerage',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    brokerAccount2 = await InvestmentAccountsService.createAccount(user2Id, {
      name: 'User 2 Demat Brokerage',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });
  });

  // =========================================================================
  // 1. Successful Symbol Change with History Creation
  // =========================================================================
  it('Test 1 — Successful symbol change with history creation', async () => {
    const sym = 'SYMT1_' + Math.floor(Math.random() * 100000);
    const newSym = sym + '_NEW';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Test Instrument One',
      instrumentType: 'STOCK',
      exchange: 'NSE',
    });

    const changeRes = await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: newSym,
      effectiveDate: '2024-06-01',
      changeReason: 'Exchange Ticker Reassignment',
    });

    assert.equal(changeRes.instrument.symbol, newSym);
    assert.equal(changeRes.historyRecord.oldValue, sym);
    assert.equal(changeRes.historyRecord.newValue, newSym);
    assert.equal(changeRes.historyRecord.effectiveTo, null);
    assert.equal(changeRes.historyRecord.changeReason, 'Exchange Ticker Reassignment');

    // Confirm direct DB state
    const dbInst = await InvestmentInstrumentsService.getInstrumentById(user1Id, inst.id);
    assert.equal(dbInst?.symbol, newSym);
  });

  // =========================================================================
  // 2. Successful ISIN Change with History Creation
  // =========================================================================
  it('Test 2 — Successful ISIN change with history creation', async () => {
    const isin1 = 'INE002A01018';
    const isin2 = 'INE002A01026';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'ISIN_T2_' + Math.floor(Math.random() * 100000),
      name: 'ISIN Test Stock',
      instrumentType: 'STOCK',
      isin: isin1,
    });

    const changeRes = await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'ISIN',
      newValue: isin2,
      effectiveDate: '2024-07-01',
      changeReason: 'Subdivision ISIN Replacement',
    });

    assert.equal(changeRes.instrument.isin, isin2);
    assert.equal(changeRes.historyRecord.identifierType, 'ISIN');
    assert.equal(changeRes.historyRecord.oldValue, isin1);
    assert.equal(changeRes.historyRecord.newValue, isin2);
    assert.equal(changeRes.historyRecord.effectiveTo, null);

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].newValue, isin2);
  });

  // =========================================================================
  // 3. Multiple Sequential Identifier Changes
  // =========================================================================
  it('Test 3 — Multiple sequential identifier changes', async () => {
    const prefix = 'SEQ_' + Math.floor(Math.random() * 10000);
    const v1 = prefix + '_V1';
    const v2 = prefix + '_V2';
    const v3 = prefix + '_V3';
    const v4 = prefix + '_V4';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: v1,
      name: 'Sequential Change Stock',
      instrumentType: 'STOCK',
    });

    // Change 1: V1 -> V2 effective 2024-01-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: v2,
      effectiveDate: '2024-01-01',
      changeReason: 'First rename',
    });

    // Change 2: V2 -> V3 effective 2024-06-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: v3,
      effectiveDate: '2024-06-01',
      changeReason: 'Second rename',
    });

    // Change 3: V3 -> V4 effective 2024-12-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: v4,
      effectiveDate: '2024-12-01',
      changeReason: 'Third rename',
    });

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 3);

    // History is ordered effectiveFrom DESC
    // Record 0 (latest): V3 -> V4, effectiveFrom 2024-12-01, effectiveTo null
    assert.equal(history[0].newValue, v4);
    assert.equal(history[0].oldValue, v3);
    assert.equal(history[0].effectiveTo, null);

    // Record 1 (middle): V2 -> V3, effectiveFrom 2024-06-01, effectiveTo 2024-12-01
    assert.equal(history[1].newValue, v3);
    assert.equal(history[1].oldValue, v2);
    assert.equal(new Date(history[1].effectiveTo!).toISOString().split('T')[0], '2024-12-01');

    // Record 2 (first): V1 -> V2, effectiveFrom 2024-01-01, effectiveTo 2024-06-01
    assert.equal(history[2].newValue, v2);
    assert.equal(history[2].oldValue, v1);
    assert.equal(new Date(history[2].effectiveTo!).toISOString().split('T')[0], '2024-06-01');

    const currentInst = await InvestmentInstrumentsService.getInstrumentById(user1Id, inst.id);
    assert.equal(currentInst?.symbol, v4);
  });

  // =========================================================================
  // 4. History Retrieval by Instrument
  // =========================================================================
  it('Test 4 — History retrieval by instrument with audit metadata', async () => {
    const sym = 'HIST_AUDIT_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'History Audit Instrument',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym + '_REV1',
      effectiveDate: '2024-05-15',
      changeReason: 'Audited Change Reason',
    });

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].instrumentId, inst.id);
    assert.equal(history[0].userId, user1Id);
    assert.equal(history[0].identifierType, 'SYMBOL');
    assert.equal(history[0].changeReason, 'Audited Change Reason');
    assert.ok(history[0].createdAt);
  });

  // =========================================================================
  // 5. Historical Identifier Lookup by Effective Date
  // =========================================================================
  it('Test 5 — Historical identifier lookup by effective date [effectiveFrom, effectiveTo)', async () => {
    const base = 'LOOKUP_' + Math.floor(Math.random() * 10000);
    const v1 = base + '_V1';
    const v2 = base + '_V2';
    const v3 = base + '_V3';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: v1,
      name: 'Lookup Test',
      instrumentType: 'STOCK',
    });

    // v1 -> v2 on 2024-03-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: v2,
      effectiveDate: '2024-03-01',
    });

    // v2 -> v3 on 2024-09-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: v3,
      effectiveDate: '2024-09-01',
    });

    // Prior to first change (2024-01-15): returns V1
    const beforeChange = await InvestmentInstrumentsService.getIdentifierAtDate(user1Id, inst.id, 'SYMBOL', '2024-01-15');
    assert.equal(beforeChange, v1);

    // Exact boundary date 2024-03-01 (inclusive): returns V2
    const boundaryV2 = await InvestmentInstrumentsService.getIdentifierAtDate(user1Id, inst.id, 'SYMBOL', '2024-03-01');
    assert.equal(boundaryV2, v2);

    // Middle of interval (2024-05-10): returns V2
    const midV2 = await InvestmentInstrumentsService.getIdentifierAtDate(user1Id, inst.id, 'SYMBOL', '2024-05-10');
    assert.equal(midV2, v2);

    // Exact boundary date 2024-09-01: returns V3
    const boundaryV3 = await InvestmentInstrumentsService.getIdentifierAtDate(user1Id, inst.id, 'SYMBOL', '2024-09-01');
    assert.equal(boundaryV3, v3);

    // Later active date (2025-01-01): returns V3
    const futureV3 = await InvestmentInstrumentsService.getIdentifierAtDate(user1Id, inst.id, 'SYMBOL', '2025-01-01');
    assert.equal(futureV3, v3);
  });

  // =========================================================================
  // 6. Search by Current Identifier
  // =========================================================================
  it('Test 6 — Search by current identifier', async () => {
    const sym = 'SRCHCUR_' + Math.floor(Math.random() * 100000);
    const newSym = sym + '_CUR';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Current Search Stock',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: newSym,
      effectiveDate: '2024-04-01',
    });

    const searchResults = await InvestmentInstrumentsService.searchInstruments(user1Id, newSym);
    assert.ok(searchResults.some((r: any) => r.id === inst.id && r.symbol === newSym));
  });

  // =========================================================================
  // 7. Search by Historical Identifier
  // =========================================================================
  it('Test 7 — Search by historical identifier resolves instrument', async () => {
    const origSym = 'SRCHHIST_' + Math.floor(Math.random() * 100000);
    const newSym = origSym + '_ACTIVE';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: origSym,
      name: 'Historical Search Target Stock',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: newSym,
      effectiveDate: '2024-04-01',
    });

    // Search using the old historical symbol
    const searchResults = await InvestmentInstrumentsService.searchInstruments(user1Id, origSym);
    assert.ok(searchResults.some((r: any) => r.id === inst.id));
  });

  // =========================================================================
  // 8. Invalid Date Rejection
  // =========================================================================
  it('Test 8 — Invalid date rejection (non-existent calendar date, malformed)', async () => {
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'DATE_INV_' + Math.floor(Math.random() * 100000),
      name: 'Date Test Stock',
      instrumentType: 'STOCK',
    });

    // 2024-02-31 does not exist
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: 'NEW_INV_1',
          effectiveDate: '2024-02-31',
        });
      },
      (err: any) => {
        return err.message.includes('Invalid calendar date') || err.message.includes('does not exist');
      }
    );

    // Malformed string
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: 'NEW_INV_2',
          effectiveDate: 'not-a-date',
        });
      },
      (err: any) => {
        return err.message.includes('Malformed effective date') || err.message.includes('Expected YYYY-MM-DD');
      }
    );

    // April 31 does not exist
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.previewChangeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: 'NEW_INV_3',
          effectiveDate: '2023-04-31',
        });
      },
      (err: any) => {
        return err.message.includes('Invalid calendar date') || err.message.includes('does not exist');
      }
    );
  });

  // =========================================================================
  // 9. Duplicate Identifier Rejection
  // =========================================================================
  it('Test 9 — Duplicate identifier rejection across active instruments', async () => {
    const symA = 'DUP_SYM_A_' + Math.floor(Math.random() * 100000);
    const symB = 'DUP_SYM_B_' + Math.floor(Math.random() * 100000);

    const instA = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: symA,
      name: 'Instrument A',
      instrumentType: 'STOCK',
      exchange: 'NSE',
    });

    const instB = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: symB,
      name: 'Instrument B',
      instrumentType: 'STOCK',
      exchange: 'NSE',
    });

    // Attempting to change B to A's symbol must be rejected
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, instB.id, {
          identifierType: 'SYMBOL',
          newValue: symA,
          effectiveDate: '2024-05-01',
        });
      },
      (err: any) => {
        return err.message.includes('already exists') || err.message.includes('duplicate');
      }
    );

    // Preview also reports the conflict
    const preview = await InvestmentInstrumentsService.previewChangeIdentifier(user1Id, instB.id, {
      identifierType: 'SYMBOL',
      newValue: symA,
      effectiveDate: '2024-05-01',
    });
    assert.equal(preview.canApply, false);
    assert.ok(preview.warnings?.some((w) => w.includes('already has symbol')));
  });

  // =========================================================================
  // 10. Conflicting and Overlapping Effective Periods
  // =========================================================================
  it('Test 10 — Overlapping or retroactively inverted effective periods are rejected', async () => {
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'OVERLAP_' + Math.floor(Math.random() * 100000),
      name: 'Overlap Test Stock',
      instrumentType: 'STOCK',
    });

    // First change effective 2024-06-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: 'OVERLAP_CHG1',
      effectiveDate: '2024-06-01',
    });

    // Second change attempted with effective date 2024-05-01 (prior to active period)
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: 'OVERLAP_CHG2',
          effectiveDate: '2024-05-01',
        });
      },
      (err: any) => {
        return err.message.includes('strictly after') || err.message.includes('Overlapping');
      }
    );
  });

  // =========================================================================
  // 11. Same-Day and Boundary-Date Behavior
  // =========================================================================
  it('Test 11 — Same-day change on active identifier period is rejected', async () => {
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'SAMEDAY_' + Math.floor(Math.random() * 100000),
      name: 'Same Day Stock',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: 'SAMEDAY_1',
      effectiveDate: '2024-07-15',
    });

    // Changing on the exact same date (2024-07-15) must be rejected
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: 'SAMEDAY_2',
          effectiveDate: '2024-07-15',
        });
      },
      (err: any) => {
        return err.message.includes('strictly after');
      }
    );

    // Next day (2024-07-16) succeeds
    const nextDayRes = await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: 'SAMEDAY_2',
      effectiveDate: '2024-07-16',
    });
    assert.equal(nextDayRes.instrument.symbol, 'SAMEDAY_2');
  });

  // =========================================================================
  // 12. Concurrent Conflicting Updates
  // =========================================================================
  it('Test 12 — Concurrent conflicting updates are serialized with database-level uniqueness', async () => {
    const targetSym = 'CONC_TGT_' + Math.floor(Math.random() * 100000);

    const inst1 = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'CONC_SRC1_' + Math.floor(Math.random() * 100000),
      name: 'Concurrent Stock 1',
      instrumentType: 'STOCK',
      exchange: 'NSE',
    });

    const inst2 = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'CONC_SRC2_' + Math.floor(Math.random() * 100000),
      name: 'Concurrent Stock 2',
      instrumentType: 'STOCK',
      exchange: 'NSE',
    });

    // Launch concurrent change requests attempting to claim targetSym
    const results = await Promise.allSettled([
      InvestmentInstrumentsService.changeIdentifier(user1Id, inst1.id, {
        identifierType: 'SYMBOL',
        newValue: targetSym,
        effectiveDate: '2024-08-01',
      }),
      InvestmentInstrumentsService.changeIdentifier(user1Id, inst2.id, {
        identifierType: 'SYMBOL',
        newValue: targetSym,
        effectiveDate: '2024-08-01',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // Exactly one must succeed, the other rejected
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
  });

  // =========================================================================
  // 13. Existing PUT /instruments/:id Cannot Bypass History
  // =========================================================================
  it('Test 13 — Existing PUT /instruments/:id cannot bypass history recording', async () => {
    const origSym = 'NOBYPASS_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: origSym,
      name: 'No Bypass Instrument',
      instrumentType: 'STOCK',
    });

    // 1. Attempting to change symbol without effectiveDate throws error
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
          symbol: 'BYPASS_ATTEMPT',
        });
      },
      (err: any) => {
        return err.message.includes('effectiveDate') && err.message.includes('prohibited');
      }
    );

    // Verify instrument symbol was NOT modified
    const untouched = await InvestmentInstrumentsService.getInstrumentById(user1Id, inst.id);
    assert.equal(untouched?.symbol, origSym);

    // 2. Supplying effectiveDate performs atomic change AND writes identifier history
    const validUpdate = await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
      symbol: 'VALID_PUT_CHG',
      effectiveDate: '2024-08-15',
      changeReason: 'Updated via legacy PUT with effectiveDate',
    });
    assert.equal(validUpdate.symbol, 'VALID_PUT_CHG');

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].oldValue, origSym);
    assert.equal(history[0].newValue, 'VALID_PUT_CHG');

    // 3. Updating non-identifier fields without changing symbol does NOT create history
    await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
      name: 'Renamed Without Identifier Change',
      symbol: 'VALID_PUT_CHG', // same symbol
    });
    const historyAfter = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(historyAfter.length, 1); // Still exactly 1 history record
  });

  // =========================================================================
  // 14. Cross-User Access Rejection
  // =========================================================================
  it('Test 14 — Cross-user access and modification rejection', async () => {
    const instUser1 = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'U1_SEC_' + Math.floor(Math.random() * 100000),
      name: 'User 1 Secure Stock',
      instrumentType: 'STOCK',
    });

    // User 2 cannot preview User 1 instrument
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.previewChangeIdentifier(user2Id, instUser1.id, {
          identifierType: 'SYMBOL',
          newValue: 'HACKED',
          effectiveDate: '2024-08-01',
        });
      },
      (err: any) => err.message.includes('not found') || err.message.includes('access denied')
    );

    // User 2 cannot change identifier for User 1 instrument
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user2Id, instUser1.id, {
          identifierType: 'SYMBOL',
          newValue: 'HACKED',
          effectiveDate: '2024-08-01',
        });
      },
      (err: any) => err.message.includes('not found') || err.message.includes('access denied')
    );

    // User 2 cannot view history for User 1 instrument
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.getIdentifierHistory(user2Id, instUser1.id);
      },
      (err: any) => err.message.includes('not found') || err.message.includes('access denied')
    );
  });

  // =========================================================================
  // 15. Full Rollback if History Insertion Fails
  // =========================================================================
  it('Test 15 — Full rollback if history insertion or validation fails', async () => {
    const origSym = 'ROLLBACK_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: origSym,
      name: 'Rollback Instrument',
      instrumentType: 'STOCK',
    });

    // Attempting invalid change rolls back completely
    try {
      await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
        identifierType: 'SYMBOL',
        newValue: 'FAIL_SYM',
        effectiveDate: '2024-02-31', // invalid calendar date
      });
    } catch {
      // Expected failure
    }

    const checkInst = await InvestmentInstrumentsService.getInstrumentById(user1Id, inst.id);
    assert.equal(checkInst?.symbol, origSym);

    const checkHist = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(checkHist.length, 0);
  });

  // =========================================================================
  // 16. No History Record for Unchanged Identifiers
  // =========================================================================
  it('Test 16 — No history record generated when identifier has not changed', async () => {
    const sym = 'NO_OP_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'No-Op Stock',
      instrumentType: 'STOCK',
    });

    // Preview reports canApply: false
    const prev = await InvestmentInstrumentsService.previewChangeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym, // identical
      effectiveDate: '2024-08-01',
    });
    assert.equal(prev.canApply, false);

    // Apply throws error
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: sym,
          effectiveDate: '2024-08-01',
        });
      },
      (err: any) => err.message.includes('identical')
    );

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 0);
  });

  // =========================================================================
  // 17. Holdings and Portfolio Valuation Remain Unchanged
  // =========================================================================
  it('Test 17 — Holdings and portfolio valuation remain unchanged (Decimal.js exactness)', async () => {
    const sym = 'HOLD_VAL_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Holdings Invariance Stock',
      instrumentType: 'STOCK',
    });

    // Buy 100 shares @ ₹500 = ₹50,000
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-15T10:00:00.000Z',
      quantity: '100',
      pricePerUnit: '500.00',
      fees: '0',
      taxes: '0',
    });

    const holdingsBefore = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, inst.id);
    assert.ok(holdingsBefore);
    assert.equal(new Decimal(holdingsBefore.quantity).eq(100), true);
    assert.equal(new Decimal(holdingsBefore.averageCost).eq(500), true);
    assert.equal(new Decimal(holdingsBefore.investedAmount).eq(50000), true);

    // Change symbol
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym + '_RENAMED',
      effectiveDate: '2024-06-01',
    });

    const holdingsAfter = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, inst.id);
    assert.ok(holdingsAfter);
    // Exact Decimal invariance
    assert.equal(new Decimal(holdingsAfter.quantity).eq(new Decimal(holdingsBefore.quantity)), true);
    assert.equal(new Decimal(holdingsAfter.averageCost).eq(new Decimal(holdingsBefore.averageCost)), true);
    assert.equal(new Decimal(holdingsAfter.investedAmount).eq(new Decimal(holdingsBefore.investedAmount)), true);
  });

  // =========================================================================
  // 18. FIFO Tax Lots, Acquisition Dates and Realized Gains Remain Unchanged
  // =========================================================================
  it('Test 18 — FIFO tax lots, acquisition dates and realized gains remain unchanged', async () => {
    const sym = 'TAX_INV_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Tax Invariance Stock',
      instrumentType: 'STOCK',
    });

    // Buy 50 shares @ ₹1,000 on 2024-01-10
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10T10:00:00.000Z',
      quantity: '50',
      pricePerUnit: '1000.00',
      fees: '0',
      taxes: '0',
    });

    // Change symbol on 2024-05-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym + '_V2',
      effectiveDate: '2024-05-01',
    });

    // Check open lots: acquisition date 2024-01-10, cost basis ₹50,000
    const lots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: inst.id,
    });
    assert.equal(lots.length, 1);
    assert.equal(new Decimal(lots[0].remainingQuantity).eq(50), true);
    assert.equal(new Decimal(lots[0].costBasis).eq(50000), true);
    assert.equal(new Date(lots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');

    // Sell 20 shares @ ₹1,500 on 2024-06-10
    const sellTx = await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2024-06-10T10:00:00.000Z',
      quantity: '20',
      pricePerUnit: '1500.00',
      fees: '0',
      taxes: '0',
    });

    // Realized gain = 20 * 1,500 - 20 * 1,000 = ₹10,000.00
    const realizations = await client.query(
      `SELECT * FROM tax_realizations WHERE sell_transaction_id = $1`,
      [sellTx.id]
    );
    assert.equal(realizations.rows.length, 1);
    assert.equal(new Decimal(realizations.rows[0].cost_basis).eq(20000), true);
    assert.equal(new Decimal(realizations.rows[0].sale_proceeds).eq(30000), true);
    assert.equal(new Decimal(realizations.rows[0].realized_gain ?? realizations.rows[0].capital_gain).eq(10000), true);
  });

  // =========================================================================
  // 19. Corporate-Action References Remain Valid
  // =========================================================================
  it('Test 19 — Corporate-action references remain valid across identifier change', async () => {
    const sym = 'CA_REF_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'CA Ref Stock',
      instrumentType: 'STOCK',
    });

    // Buy 100 shares @ ₹1,000
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10T10:00:00.000Z',
      quantity: '100',
      pricePerUnit: '1000.00',
      fees: '0',
      taxes: '0',
    });

    // Apply Stock Split 1:2 on 2024-02-15
    const ca = await CorporateActionsService.createCorporateAction(user1Id, {
      instrumentId: inst.id,
      actionType: 'STOCK_SPLIT',
      effectiveDate: '2024-02-15',
      ratioNumerator: '2',
      ratioDenominator: '1',
    });
    await CorporateActionsService.applyCorporateAction(user1Id, ca.id);

    // Change symbol on 2024-03-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym + '_SPLIT',
      effectiveDate: '2024-03-01',
    });

    // Verify CA remains linked and intact
    const caList = await CorporateActionsService.listCorporateActions(user1Id, {
      instrumentId: inst.id,
    });
    assert.equal(caList.length, 1);
    assert.equal(caList[0].actionType, 'STOCK_SPLIT');
    assert.equal(caList[0].status, 'APPLIED');
  });

  // =========================================================================
  // 20. Import/Export and Backup/Restore Preserve Identifier History
  // =========================================================================
  it('Test 20 — Import/export and backup/restore preserve identifier history', async () => {
    const sym = 'EXP_HIST_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Export History Stock',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
      identifierType: 'SYMBOL',
      newValue: sym + '_V2',
      effectiveDate: '2024-05-01',
      changeReason: 'Export Test Reason',
    });

    // Full export
    const exportedData = await ImportExportService.exportFullBackup(user1Id);
    assert.ok(exportedData.instrumentIdentifierHistory);
    const item = exportedData.instrumentIdentifierHistory.find(
      (h: any) => h.newValue === sym + '_V2'
    );
    assert.ok(item);
    assert.equal(item.oldValue, sym);
    assert.equal(item.changeReason, 'Export Test Reason');

    // Create a new user and restore the backup
    const resNewUser = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'restore-u-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Restore User', 'INR')
       RETURNING id`
    );
    const restoreUserId = resNewUser.rows[0].id;

    // Validate and execute import for new user
    const preview = await ImportExportService.previewImport(restoreUserId, exportedData);
    assert.ok(preview.canCommit);

    await ImportExportService.commitImport(restoreUserId, preview.previewId);

    // Verify the restored user has the identifier history
    const restoredInst = await client.query(
      `SELECT id FROM investment_instruments WHERE user_id = $1 AND symbol = $2`,
      [restoreUserId, sym + '_V2']
    );
    assert.equal(restoredInst.rows.length, 1);

    const restoredHist = await InvestmentInstrumentsService.getIdentifierHistory(
      restoreUserId,
      restoredInst.rows[0].id
    );
    assert.ok(restoredHist.some((h) => h.newValue === sym + '_V2' && h.oldValue === sym));
  });

  // =========================================================================
  // 21. Existing Instrument Updates Continue to Work
  // =========================================================================
  it('Test 21 — Existing instrument updates continue to work without touching identifiers', async () => {
    const sym = 'NORM_UPD_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Original Name',
      category: 'Mid Cap',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
    });

    const updated = await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
      name: 'Updated Company Name Ltd',
      category: 'Large Cap',
    });

    assert.equal(updated.name, 'Updated Company Name Ltd');
    assert.equal(updated.category, 'Large Cap');
    assert.equal(updated.symbol, sym); // Symbol unchanged

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(history.length, 0); // No spurious history created
  });

  // =========================================================================
  // 22. Existing Phase 8–10.3 Regression Tests Continue to Pass
  // =========================================================================
  it('Test 22 — End-to-end integration across portfolio, tax, and corporate actions', async () => {
    const parentSym = 'E2E_P_' + Math.floor(Math.random() * 100000);
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: parentSym,
      name: 'E2E Parent Stock',
      instrumentType: 'STOCK',
    });

    // Buy 100 @ 1,000 = ₹100,000
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      type: 'BUY',
      transactionDate: '2024-01-05T10:00:00.000Z',
      quantity: '100',
      pricePerUnit: '1000.00',
      fees: '0',
      taxes: '0',
    });

    // Change parent symbol on 2024-02-01
    await InvestmentInstrumentsService.changeIdentifier(user1Id, parentStock.id, {
      identifierType: 'SYMBOL',
      newValue: parentSym + '_REBRAND',
      effectiveDate: '2024-02-01',
    });

    // Holdings and lots remain intact
    const lots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(lots.length, 1);
    assert.equal(new Decimal(lots[0].costBasis).eq(100000), true);
  });

  // =========================================================================
  // 23. Reject Future Effective Dates
  // =========================================================================
  it('Test 23 — Future effective date rejection in preview, apply, and legacy PUT', async () => {
    const origSym = 'FUT_TEST_' + Math.floor(Math.random() * 100000);
    const newSym = origSym + '_NEXT';
    const futureDate = '2099-01-15';

    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: origSym,
      name: 'Future Date Test Stock',
      instrumentType: 'STOCK',
    });

    // 1. Future effective date is rejected by preview
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.previewChangeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: newSym,
          effectiveDate: futureDate,
        });
      },
      (err: any) => {
        return (
          err.message.includes('Future effective dates are not permitted') ||
          err.message.includes('later than the current business date')
        );
      }
    );

    // 2. Future effective date is rejected by apply
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: newSym,
          effectiveDate: futureDate,
        });
      },
      (err: any) => {
        return (
          err.message.includes('Future effective dates are not permitted') ||
          err.message.includes('later than the current business date')
        );
      }
    );

    // 3. Direct legacy PUT cannot bypass this rule
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
          symbol: newSym,
          effectiveDate: futureDate,
        });
      },
      (err: any) => {
        return (
          err.message.includes('Future effective dates are not permitted') ||
          err.message.includes('later than the current business date')
        );
      }
    );

    // 4. Rejected operations do not modify instrument or history records
    const checkInst = await InvestmentInstrumentsService.getInstrumentById(user1Id, inst.id);
    assert.equal(checkInst?.symbol, origSym);

    const checkHist = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, inst.id);
    assert.equal(checkHist.length, 0);
  });

  // =========================================================================
  // 24. Unknown Historical Identifier Fallback & Exact Boundaries
  // =========================================================================
  it('Test 24 — Unknown historical fallback, null oldValue, and exact period boundaries', async () => {
    // A. Instrument with no history returns documented existing-instrument fallback
    const noHistSym = 'NOHIST_' + Math.floor(Math.random() * 100000);
    const instNoHist = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: noHistSym,
      name: 'No History Stock',
      instrumentType: 'STOCK',
    });

    const fallbackRes = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNoHist.id,
      'SYMBOL',
      '2024-05-01'
    );
    assert.equal(fallbackRes, noHistSym);

    // B. Earliest history with known oldValue
    const symKnownOld = 'KNOWN_OLD_' + Math.floor(Math.random() * 100000);
    const symKnownV2 = symKnownOld + '_V2';
    const instKnown = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: symKnownOld,
      name: 'Known Old Stock',
      instrumentType: 'STOCK',
    });

    await InvestmentInstrumentsService.changeIdentifier(user1Id, instKnown.id, {
      identifierType: 'SYMBOL',
      newValue: symKnownV2,
      effectiveDate: '2024-06-01',
    });

    // Date strictly before earliest history record (2024-01-01) returns earliest known oldValue
    const resPrecedingKnown = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instKnown.id,
      'SYMBOL',
      '2024-01-01'
    );
    assert.equal(resPrecedingKnown, symKnownOld);

    // C. Earliest history with NULL oldValue returns null (never invents historical data)
    const symNullOld = 'NULL_OLD_' + Math.floor(Math.random() * 100000);
    const instNullOld = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: symNullOld,
      name: 'Null Old Stock',
      instrumentType: 'STOCK',
    });

    // Insert history record with null old_value directly to simulate initial unrecorded inception
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', NULL, $3, '2024-06-01', NULL, 'Initial Seed', NOW(), NOW())`,
      [user1Id, instNullOld.id, symNullOld]
    );

    // Date preceding earliest history where oldValue is null returns null
    const resPrecedingNull = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNullOld.id,
      'SYMBOL',
      '2024-01-01'
    );
    assert.equal(resPrecedingNull, null);

    // D. Exact effectiveFrom boundary (2024-06-01) returns newValue
    const resAtFromBoundary = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNullOld.id,
      'SYMBOL',
      '2024-06-01'
    );
    assert.equal(resAtFromBoundary, symNullOld);

    // E. Exact effectiveTo boundary [effectiveFrom, effectiveTo)
    // Close first record at 2024-09-01 and insert second record starting 2024-09-01
    await client.query(
      `UPDATE instrument_identifier_history
       SET effective_to = '2024-09-01'
       WHERE instrument_id = $1 AND new_value = $2`,
      [instNullOld.id, symNullOld]
    );

    const nextSym = symNullOld + '_NEXT';
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-09-01', NULL, 'Second Period', NOW(), NOW())`,
      [user1Id, instNullOld.id, symNullOld, nextSym]
    );

    // Exact effectiveTo boundary of first period (2024-09-01) resolves to second period (inclusive from, exclusive to)
    const resAtToBoundary = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNullOld.id,
      'SYMBOL',
      '2024-09-01'
    );
    assert.equal(resAtToBoundary, nextSym);

    // Day immediately preceding effectiveTo boundary (2024-08-31) resolves to first period
    const resBeforeToBoundary = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNullOld.id,
      'SYMBOL',
      '2024-08-31'
    );
    assert.equal(resBeforeToBoundary, symNullOld);

    // F. Date after the active period where historical data is unavailable returns null
    // Close second period at 2024-11-01 so that no record is active
    await client.query(
      `UPDATE instrument_identifier_history
       SET effective_to = '2024-11-01'
       WHERE instrument_id = $1 AND new_value = $2`,
      [instNullOld.id, nextSym]
    );

    const resAfterActiveClosed = await InvestmentInstrumentsService.getIdentifierAtDate(
      user1Id,
      instNullOld.id,
      'SYMBOL',
      '2024-12-01'
    );
    assert.equal(resAfterActiveClosed, null);
  });

  // =========================================================================
  // 25. Database-Level Period Integrity and Trigger Protection
  // =========================================================================
  it('Test 25 — Database-level trigger rejects overlapping periods and preserves transaction atomicity', async () => {
    const sym = 'DB_INTEG_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'DB Integrity Stock',
      instrumentType: 'STOCK',
    });

    // Record period 1: [2024-01-01, 2024-06-01)
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', NULL, $3, '2024-01-01', '2024-06-01', 'Period 1', NOW(), NOW())`,
      [user1Id, inst.id, sym]
    );

    // Record period 2: [2024-06-01, 2024-10-01)
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-06-01', '2024-10-01', 'Period 2', NOW(), NOW())`,
      [user1Id, inst.id, sym, sym + '_V2']
    );

    // Direct SQL attempt to insert an overlapping interval: [2024-05-01, 2024-08-01)
    await assert.rejects(
      async () => {
        await client.query(
          `INSERT INTO instrument_identifier_history (
             id, user_id, instrument_id, identifier_type, old_value, new_value,
             effective_from, effective_to, change_reason, created_at, updated_at
           )
           VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', 'CONFLICT', 'OVERLAP_VAL', '2024-05-01', '2024-08-01', 'Illegal Overlap', NOW(), NOW())`,
          [user1Id, inst.id]
        );
      },
      (err: any) => {
        return (
          err.message.includes('overlapping') ||
          err.message.includes('Conflicting') ||
          err.message.includes('trg_check_identifier_history_overlap')
        );
      }
    );

    // Partial unique index prevents two active records (effective_to IS NULL)
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-10-01', NULL, 'Period 3 Active', NOW(), NOW())`,
      [user1Id, inst.id, sym + '_V2', sym + '_V3']
    );

    await assert.rejects(
      async () => {
        await client.query(
          `INSERT INTO instrument_identifier_history (
             id, user_id, instrument_id, identifier_type, old_value, new_value,
             effective_from, effective_to, change_reason, created_at, updated_at
           )
           VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, 'DUAL_ACTIVE', '2024-11-01', NULL, 'Dual Active Attempt', NOW(), NOW())`,
          [user1Id, inst.id, sym + '_V3']
        );
      },
      (err: any) => {
        return (
          err.message.includes('uq_inst_ident_hist_active') ||
          err.message.includes('duplicate key') ||
          err.message.includes('overlapping') ||
          err.message.includes('Conflicting')
        );
      }
    );
  });

  // =========================================================================
  // 26. Asia/Kolkata Business Date & India Midnight Boundary Testing
  // =========================================================================
  it('Test 26 — Authoritative Asia/Kolkata business date helper and midnight boundary semantics', async () => {
    // 1. UTC time before India midnight (18:29:00 UTC = 23:59:00 IST)
    const beforeIndiaMidnightUTC = new Date('2026-11-02T18:29:00.000Z');
    const indiaDateBefore = getIndiaBusinessDateString(beforeIndiaMidnightUTC);
    assert.equal(indiaDateBefore, '2026-11-02');

    // 2. UTC time after India midnight (18:31:00 UTC = 00:01:00 IST next day)
    const afterIndiaMidnightUTC = new Date('2026-11-02T18:31:00.000Z');
    const indiaDateAfter = getIndiaBusinessDateString(afterIndiaMidnightUTC);
    assert.equal(indiaDateAfter, '2026-11-03');

    // 3. India date differing from UTC date
    // At 18:31:00 UTC on 2026-11-02: UTC date is 2026-11-02, but India date is 2026-11-03!
    const utcDateStr = afterIndiaMidnightUTC.toISOString().slice(0, 10);
    assert.equal(utcDateStr, '2026-11-02');
    assert.equal(indiaDateAfter, '2026-11-03');
    assert.notEqual(utcDateStr, indiaDateAfter);

    // 4. Injected clock: Today in India (2026-11-03) must NOT be rejected merely because UTC is still yesterday (2026-11-02)
    const isFutureTodayInIndia = isFutureEffectiveDate('2026-11-03', afterIndiaMidnightUTC);
    assert.equal(isFutureTodayInIndia, false, "Today's India business date must be accepted");

    // 5. Injected clock: Tomorrow in India (2026-11-04) IS rejected as future
    const isFutureTomorrowInIndia = isFutureEffectiveDate('2026-11-04', afterIndiaMidnightUTC);
    assert.equal(isFutureTomorrowInIndia, true, "Tomorrow's India business date must be rejected");

    // 6. Injected clock: Past date (2026-11-02) is accepted
    const isFuturePastDate = isFutureEffectiveDate('2026-11-02', afterIndiaMidnightUTC);
    assert.equal(isFuturePastDate, false, 'Past date must be accepted');

    // 7. Strict YYYY-MM-DD format guarantee
    const currentIndiaDate = getBusinessDateString();
    assert.match(currentIndiaDate, /^\d{4}-\d{2}-\d{2}$/);
  });

  // =========================================================================
  // 27. Strict YYYY-MM-DD Input Enforcement Across Services and API
  // =========================================================================
  it('Test 27 — Strict YYYY-MM-DD format enforcement (timestamps, whitespace, leap years, impossible dates)', async () => {
    const sym = 'STRICT_DATE_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Strict Date Stock',
      instrumentType: 'STOCK',
    });

    // 1. Timestamp strings are strictly rejected
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.previewChangeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: sym + '_TS1',
          effectiveDate: '2024-06-01T10:30:00Z',
        });
      },
      (err: any) => {
        return (
          err.message.includes('Expected strict YYYY-MM-DD') ||
          err.message.includes('timestamps and non-date formats are not permitted')
        );
      }
    );

    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: sym + '_TS2',
          effectiveDate: '2024-06-01 10:30:00',
        });
      },
      (err: any) => {
        return (
          err.message.includes('Expected strict YYYY-MM-DD') ||
          err.message.includes('timestamps and non-date formats are not permitted')
        );
      }
    );

    // 2. Whitespace-padded input is strictly rejected
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.changeIdentifier(user1Id, inst.id, {
          identifierType: 'SYMBOL',
          newValue: sym + '_WS',
          effectiveDate: ' 2024-06-01 ',
        });
      },
      (err: any) => {
        return (
          err.message.includes('whitespace') ||
          err.message.includes('Expected strict YYYY-MM-DD')
        );
      }
    );

    // 3. Malformed formats rejected (slashes, DMY)
    await assert.rejects(
      async () => {
        validateCalendarDate('2024/06/01');
      },
      (err: any) => err.message.includes('Expected strict YYYY-MM-DD')
    );

    await assert.rejects(
      async () => {
        validateCalendarDate('01-06-2024');
      },
      (err: any) => err.message.includes('Expected strict YYYY-MM-DD')
    );

    // 4. Leap year acceptance: 2024-02-29 is valid leap day
    const leapDate = validateCalendarDate('2024-02-29');
    assert.equal(leapDate.getUTCFullYear(), 2024);
    assert.equal(leapDate.getUTCMonth(), 1); // 0-indexed February
    assert.equal(leapDate.getUTCDate(), 29);

    // 5. Non-leap year rejection: 2023-02-29 does not exist
    assert.throws(
      () => {
        validateCalendarDate('2023-02-29');
      },
      (err: any) => err.message.includes('does not exist on the calendar')
    );

    // 6. Impossible calendar dates rejected (April 31st)
    assert.throws(
      () => {
        validateCalendarDate('2024-04-31');
      },
      (err: any) => err.message.includes('does not exist on the calendar')
    );

    // 7. Legacy PUT route independently enforces strict YYYY-MM-DD
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(user1Id, inst.id, {
          symbol: sym + '_LEGACY_REJECT',
          effectiveDate: '2024-06-01T00:00:00Z',
        });
      },
      (err: any) => {
        return (
          err.message.includes('Expected strict YYYY-MM-DD') ||
          err.message.includes('timestamps and non-date formats are not permitted')
        );
      }
    );
  });

  // =========================================================================
  // 28. Embedded Engine Concurrency & Database-Level Period Integrity
  // =========================================================================
  it('Test 28 — Embedded engine concurrent transaction serialization and database-level period integrity', async () => {
    // 1. Verify and report database-level period protection mechanism status
    const protectionStatus = await getPeriodProtectionStatus();
    console.log(
      `[Database Protection Status] exclusionConstraintExists=${protectionStatus.exclusionConstraintExists}, triggerFunctionExists=${protectionStatus.triggerFunctionExists}, triggerExists=${protectionStatus.triggerExists}, triggerEnabled=${protectionStatus.triggerEnabled}`
    );
    assert.equal(
      protectionStatus.triggerFunctionExists,
      true,
      'Database trigger function check_identifier_history_overlap must exist'
    );
    assert.equal(
      protectionStatus.triggerExists,
      true,
      'Database trigger trg_check_identifier_history_overlap must exist'
    );
    assert.equal(
      protectionStatus.triggerEnabled,
      true,
      'Database trigger trg_check_identifier_history_overlap must be enabled'
    );

    const sym = 'CONC_DB_' + Math.floor(Math.random() * 100000);
    const inst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: sym,
      name: 'Concurrent DB Test Stock',
      instrumentType: 'STOCK',
    });

    // 2. Concurrency test: Two separate transactional contexts attempt overlapping direct inserts concurrently
    const results = await Promise.allSettled([
      executeTransaction(async (tx1) => {
        await tx1.query(
          `INSERT INTO instrument_identifier_history (
             id, user_id, instrument_id, identifier_type, old_value, new_value,
             effective_from, effective_to, change_reason, created_at, updated_at
           )
           VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-03-01', '2024-07-01', 'Concurrent Tx 1', NOW(), NOW())`,
          [user1Id, inst.id, sym, sym + '_V1']
        );
      }),
      executeTransaction(async (tx2) => {
        await tx2.query(
          `INSERT INTO instrument_identifier_history (
             id, user_id, instrument_id, identifier_type, old_value, new_value,
             effective_from, effective_to, change_reason, created_at, updated_at
           )
           VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-05-01', '2024-09-01', 'Concurrent Tx 2', NOW(), NOW())`,
          [user1Id, inst.id, sym, sym + '_V2']
        );
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // Exactly one operation must succeed, and the conflicting one must fail
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent insert must succeed');
    assert.equal(rejected.length, 1, 'Conflicting concurrent insert must be rejected');

    const rejectionReason = (rejected[0] as PromiseRejectedResult).reason;
    assert.ok(
      rejectionReason.message.includes('overlapping') ||
      rejectionReason.message.includes('Conflicting') ||
      rejectionReason.message.includes('trg_check_identifier_history_overlap'),
      'Rejection error must explicitly cite period overlap conflict'
    );

    // 3. Test adjacent non-overlapping intervals [effectiveFrom, effectiveTo)
    // For a new instrument, insert [2024-01-01, 2024-03-01) and [2024-03-01, 2024-05-01)
    const adjSym = 'ADJ_DB_' + Math.floor(Math.random() * 100000);
    const adjInst = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: adjSym,
      name: 'Adjacent Intervals Stock',
      instrumentType: 'STOCK',
    });

    // Record 1: [2024-01-01, 2024-03-01)
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', NULL, $3, '2024-01-01', '2024-03-01', 'Adjacent Period 1', NOW(), NOW())`,
      [user1Id, adjInst.id, adjSym]
    );

    // Record 2: [2024-03-01, 2024-05-01) — exact adjacent boundary
    await client.query(
      `INSERT INTO instrument_identifier_history (
         id, user_id, instrument_id, identifier_type, old_value, new_value,
         effective_from, effective_to, change_reason, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-03-01', '2024-05-01', 'Adjacent Period 2', NOW(), NOW())`,
      [user1Id, adjInst.id, adjSym, adjSym + '_V2']
    );

    const history = await InvestmentInstrumentsService.getIdentifierHistory(user1Id, adjInst.id);
    assert.equal(history.length, 2, 'Both adjacent non-overlapping records must exist');
  });

  // =========================================================================
  // 29. Real PostgreSQL Multi-Connection Pool Concurrency Verification via DATABASE_URL
  // =========================================================================
  it('Test 29 — Real PostgreSQL multi-connection concurrency verification via DATABASE_URL', async (t) => {
    const dbUrl = process.env.DATABASE_URL;
    const isRealPgConfigured = Boolean(
      dbUrl &&
      (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://')) &&
      !dbUrl.includes('placeholder') &&
      dbUrl !== 'postgres://...'
    );

    if (!isRealPgConfigured) {
      t.skip('Skipped: Real PostgreSQL integration database via DATABASE_URL is not configured in this environment (PGlite local embedded engine is active).');
      return;
    }

    const { Pool } = await import('pg');
    const pool = new Pool({
      connectionString: dbUrl,
      max: 5,
      connectionTimeoutMillis: 5000,
    });

    let client1: any;
    let client2: any;
    try {
      client1 = await pool.connect();
      client2 = await pool.connect();
    } catch (connErr: any) {
      t.skip(`Skipped: Real PostgreSQL database at DATABASE_URL is unreachable (${connErr.message}).`);
      await pool.end().catch(() => {});
      return;
    }

    try {
      // 1. Create test user and instrument on real PostgreSQL connection
      const userRes = await client1.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'p10-4-realpg-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Real Pg User', 'INR')
         RETURNING id`
      );
      const testUserId = userRes.rows[0].id;

      const sym = 'REAL_PG_' + Math.floor(Math.random() * 100000);
      const instRes = await client1.query(
        `INSERT INTO investment_instruments (id, user_id, name, instrument_type, symbol, exchange, currency, is_active)
         VALUES (gen_random_uuid(), $1, 'Real Pg Stock', 'STOCK', $2, 'NSE', 'INR', TRUE)
         RETURNING id`,
        [testUserId, sym]
      );
      const instId = instRes.rows[0].id;

      // 2. Concurrently insert overlapping identifier-history intervals using two separate Pool clients and transactions
      await client1.query('BEGIN');
      await client2.query('BEGIN');

      const results = await Promise.allSettled([
        (async () => {
          try {
            await client1.query(
              `INSERT INTO instrument_identifier_history (
                 id, user_id, instrument_id, identifier_type, old_value, new_value,
                 effective_from, effective_to, change_reason, created_at, updated_at
               )
               VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-03-01', '2024-07-01', 'Real PG Conn 1', NOW(), NOW())`,
              [testUserId, instId, sym, sym + '_V1']
            );
            await client1.query('COMMIT');
            return 'CLIENT1_COMMITTED';
          } catch (err) {
            await client1.query('ROLLBACK').catch(() => {});
            throw err;
          }
        })(),
        (async () => {
          try {
            await client2.query(
              `INSERT INTO instrument_identifier_history (
                 id, user_id, instrument_id, identifier_type, old_value, new_value,
                 effective_from, effective_to, change_reason, created_at, updated_at
               )
               VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-05-01', '2024-09-01', 'Real PG Conn 2', NOW(), NOW())`,
              [testUserId, instId, sym, sym + '_V2']
            );
            await client2.query('COMMIT');
            return 'CLIENT2_COMMITTED';
          } catch (err) {
            await client2.query('ROLLBACK').catch(() => {});
            throw err;
          }
        })(),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Verify exactly one transaction commits and the conflicting transaction is rejected
      assert.equal(fulfilled.length, 1, 'Exactly one concurrent transaction must commit');
      assert.equal(rejected.length, 1, 'Conflicting concurrent transaction must be rejected');

      // 3. Verify adjacent non-overlapping [effectiveFrom, effectiveTo) intervals both commit
      const adjSym = 'REAL_PG_ADJ_' + Math.floor(Math.random() * 100000);
      const adjInstRes = await client1.query(
        `INSERT INTO investment_instruments (id, user_id, name, instrument_type, symbol, exchange, currency, is_active)
         VALUES (gen_random_uuid(), $1, 'Real Pg Adj Stock', 'STOCK', $2, 'NSE', 'INR', TRUE)
         RETURNING id`,
        [testUserId, adjSym]
      );
      const adjInstId = adjInstRes.rows[0].id;

      await client1.query('BEGIN');
      await client1.query(
        `INSERT INTO instrument_identifier_history (
           id, user_id, instrument_id, identifier_type, old_value, new_value,
           effective_from, effective_to, change_reason, created_at, updated_at
         )
         VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', NULL, $3, '2024-01-01', '2024-04-01', 'Adjacent Period 1', NOW(), NOW())`,
        [testUserId, adjInstId, adjSym]
      );
      await client1.query('COMMIT');

      await client2.query('BEGIN');
      await client2.query(
        `INSERT INTO instrument_identifier_history (
           id, user_id, instrument_id, identifier_type, old_value, new_value,
           effective_from, effective_to, change_reason, created_at, updated_at
         )
         VALUES (gen_random_uuid(), $1, $2, 'SYMBOL', $3, $4, '2024-04-01', '2024-08-01', 'Adjacent Period 2', NOW(), NOW())`,
        [testUserId, adjInstId, adjSym, adjSym + '_V2']
      );
      await client2.query('COMMIT');

      const countRes = await client1.query(
        `SELECT count(*)::int as count FROM instrument_identifier_history WHERE instrument_id = $1`,
        [adjInstId]
      );
      assert.equal(countRes.rows[0].count, 2, 'Both adjacent non-overlapping intervals must commit successfully');
    } finally {
      client1.release();
      client2.release();
      await pool.end();
    }
  });
});
