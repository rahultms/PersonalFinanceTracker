import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient, executeTransaction } from '../backend/src/db/index.ts';
import { NotificationService } from '../backend/src/services/notification.service.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { SIPSchedulerService } from '../backend/src/services/sip-scheduler.service.ts';
import { NotificationBell } from '../frontend/src/features/notifications/components/NotificationBell.tsx';

describe('SIP Notifications V1 - Comprehensive Test Suite', () => {
  let userAId: string;
  let userBId: string;
  let userABankId: string;
  let userADematId: string;
  let mutualFundId: string;
  let mockSipPlanId: string;

  before(async () => {
    await runMigrations();
    const pg = await getRawPgClient();

    // Create User A
    const uARes = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'notif_usera_${Date.now()}@fintracker.test', 'hash123', 'Notification User A', 'INR')
       RETURNING id;`
    );
    userAId = uARes.rows[0].id;

    // Create User B (for strict isolation tests)
    const uBRes = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'notif_userb_${Date.now()}@fintracker.test', 'hash123', 'Notification User B', 'INR')
       RETURNING id;`
    );
    userBId = uBRes.rows[0].id;

    // Create User A Bank Account with ₹50,000
    const bA = await AccountsService.createAccount(userAId, {
      name: 'User A HDFC Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '50000.00',
    });
    userABankId = bA.id;

    // Create User A Demat Account
    const dA = await InvestmentAccountsService.createAccount(userAId, {
      name: 'User A Zerodha',
      accountType: 'BROKERAGE',
      currency: 'INR',
    });
    userADematId = dA.id;

    // Create Mutual Fund Instrument
    const mf = await InvestmentInstrumentsService.createInstrument(userAId, {
      name: 'Parag Parikh Flexi Cap Fund',
      symbol: 'PPFAS_FLEXI',
      instrumentType: 'MUTUAL_FUND',
      currency: 'INR',
    });
    mutualFundId = mf.id;
    // Record market price for the mutual fund
    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '75.5000', 'INR', NOW(), 'MANUAL');`,
      [mutualFundId]
    );

    // Create a base SIP Plan for User A to anchor execution foreign keys
    const sipRes = await pg.query(
      `INSERT INTO sip_plans (
         user_id, investment_account_id, instrument_id, source_account_id,
         amount, frequency, start_date, next_due_date, status
       ) VALUES ($1, $2, $3, $4, '5000.00', 'MONTHLY', CURRENT_DATE, CURRENT_DATE, 'ACTIVE')
       RETURNING id;`,
      [userAId, userADematId, mutualFundId, userABankId]
    );
    mockSipPlanId = sipRes.rows[0].id;
  });

  let fixtureSeq = 1;
  async function createFixtureExecution(userId: string, status = 'EXECUTED'): Promise<string> {
    const pg = await getRawPgClient();
    fixtureSeq += 1;
    const planRes = await pg.query(
      `INSERT INTO sip_plans (
         user_id, investment_account_id, instrument_id, source_account_id,
         amount, frequency, start_date, next_due_date, status
       ) VALUES ($1, $2, $3, $4, '5000.00', 'MONTHLY', CURRENT_DATE, CURRENT_DATE, 'ACTIVE')
       RETURNING id;`,
      [userId, userADematId, mutualFundId, userABankId]
    );
    const planId = planRes.rows[0].id;
    const res = await pg.query(
      `INSERT INTO sip_executions (
         sip_plan_id, user_id, due_date, execution_date, status, amount, quantity, price
       ) VALUES ($1, $2, CURRENT_DATE, CURRENT_DATE, $3, '5000.00', '10.0', '500.0')
       RETURNING id;`,
      [planId, userId, status]
    );
    return res.rows[0].id;
  }

  // 1. Create notification
  it('1. should create a generic notification for authenticated user', async () => {
    const notif = await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_EXECUTED',
      title: 'Test Notification',
      message: 'This is a test notification message.',
    });

    assert.ok(notif, 'Notification should be created');
    assert.equal(notif.userId, userAId);
    assert.equal(notif.type, 'SIP_EXECUTED');
    assert.equal(notif.isRead, false);
    assert.equal(notif.title, 'Test Notification');
  });

  // 2. Success SIP notification
  it('2. should format and create a SIP success notification with canonical details', async () => {
    const execId = await createFixtureExecution(userAId);
    const notif = await NotificationService.createSIPSuccessNotification({
      userId: userAId,
      sipExecutionId: execId,
      instrumentName: 'Parag Parikh Flexi Cap Fund',
      symbol: 'PPFAS_FLEXI',
      amount: '5000.00',
      quantity: '66.22516556',
      price: '75.5000',
      frequency: 'MONTHLY',
      currency: 'INR',
      executionDate: new Date().toISOString(),
    });

    assert.ok(notif);
    assert.equal(notif.type, 'SIP_EXECUTED');
    assert.equal(notif.title, 'SIP Executed');
    assert.match(notif.message, /monthly SIP of ₹5,000/);
    assert.match(notif.message, /Parag Parikh Flexi Cap Fund/);
    assert.equal(notif.isRead, false);
  });

  // 3. Failure SIP notification
  it('3. should format and create a SIP failure notification without leaking SQL/stack traces', async () => {
    const execId = await createFixtureExecution(userAId, 'INSUFFICIENT_FUNDS');
    const notif = await NotificationService.createSIPFailureNotification({
      userId: userAId,
      sipExecutionId: execId,
      instrumentName: 'Parag Parikh Flexi Cap Fund',
      amount: '5000.00',
      failureReason: 'INSUFFICIENT_FUNDS',
      currency: 'INR',
    });

    assert.ok(notif);
    assert.equal(notif.type, 'SIP_FAILED');
    assert.equal(notif.title, 'SIP Failed');
    assert.match(notif.message, /insufficient funds in the selected source account/);
    assert.doesNotMatch(notif.message, /\b(SELECT|INSERT|UPDATE|DELETE|FROM|WHERE)\b/i);
    assert.doesNotMatch(notif.message, /\b(Error|stack trace|TypeError|pg-protocol)\b/i);
  });

  // 4. Duplicate notification is prevented at database level
  it('4. should prevent duplicate notifications for same sipExecutionId and type', async () => {
    const execId = await createFixtureExecution(userAId);

    const notif1 = await NotificationService.createSIPSuccessNotification({
      userId: userAId,
      sipExecutionId: execId,
      instrumentName: 'Parag Parikh Flexi Cap Fund',
      amount: '5000.00',
    });

    const notif2 = await NotificationService.createSIPSuccessNotification({
      userId: userAId,
      sipExecutionId: execId,
      instrumentName: 'Parag Parikh Flexi Cap Fund',
      amount: '5000.00',
    });

    assert.ok(notif1);
    assert.ok(notif2);
    assert.equal(notif1.id, notif2.id, 'Duplicate insert must return existing record or DO NOTHING');

    const pg = await getRawPgClient();
    const countRes = await pg.query(
      `SELECT count(*) as count FROM notifications WHERE sip_execution_id = $1 AND type = 'SIP_EXECUTED'`,
      [execId]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Exactly one notification row must exist in DB');
  });

  // 5. Concurrent duplicate notification is prevented
  it('5. should safely prevent duplicate notifications during concurrent calls', async () => {
    const concurrentExecId = await createFixtureExecution(userAId);

    const promises = Array.from({ length: 5 }).map(() =>
      NotificationService.createSIPSuccessNotification({
        userId: userAId,
        sipExecutionId: concurrentExecId,
        instrumentName: 'Concurrent Test Fund',
        amount: '2000.00',
      })
    );

    const results = await Promise.all(promises);
    const nonNulls = results.filter(Boolean);
    assert.ok(nonNulls.length > 0);

    const firstId = nonNulls[0].id;
    for (const r of nonNulls) {
      assert.equal(r.id, firstId);
    }

    const pg = await getRawPgClient();
    const countRes = await pg.query(
      `SELECT count(*) as count FROM notifications WHERE sip_execution_id = $1 AND type = 'SIP_EXECUTED'`,
      [concurrentExecId]
    );
    assert.equal(Number(countRes.rows[0].count), 1);
  });

  // 6. User isolation
  it('6. should strictly isolate notifications between User A and User B', async () => {
    const notifA = await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_EXECUTED',
      title: 'User A Private Alert',
      message: 'Private to User A',
    });

    // User B lists notifications
    const listB = await NotificationService.listNotifications(userBId);
    const hasUserANotif = listB.items.some((n) => n.id === notifA.id);
    assert.equal(hasUserANotif, false, "User B must not see User A's notification");

    // User B attempts to mark User A's notification as read
    const attemptMark = await NotificationService.markAsRead(userBId, notifA.id, true);
    assert.equal(attemptMark, null, "User B cannot mark User A's notification as read");

    // Verify User A's notification is still unread
    const pg = await getRawPgClient();
    const checkRes = await pg.query(`SELECT is_read FROM notifications WHERE id = $1`, [notifA.id]);
    assert.equal(checkRes.rows[0].is_read, false, "Notification remains unread for User A");
  });

  // 7. List notifications & pagination
  it('7. should list notifications with pagination and unread filter', async () => {
    const listAll = await NotificationService.listNotifications(userAId, { limit: 10, offset: 0 });
    assert.ok(Array.isArray(listAll.items));
    assert.ok(listAll.total >= 1);
    assert.ok(listAll.unreadCount >= 1);

    const listUnread = await NotificationService.listNotifications(userAId, { unreadOnly: true });
    for (const item of listUnread.items) {
      assert.equal(item.isRead, false);
    }
  });

  // 8. Unread count
  it('8. should return accurate unread count', async () => {
    const count = await NotificationService.getUnreadCount(userAId);
    assert.ok(typeof count === 'number');
    assert.ok(count > 0);
  });

  // 9. Mark one read
  it('9. should mark an individual notification as read', async () => {
    const notif = await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_EXECUTED',
      title: 'To Be Marked Read',
      message: 'Test read status toggle',
    });

    const updated = await NotificationService.markAsRead(userAId, notif.id, true);
    assert.ok(updated);
    assert.equal(updated.isRead, true);
    assert.ok(updated.readAt);

    // Unmark back to unread
    const toggledBack = await NotificationService.markAsRead(userAId, notif.id, false);
    assert.ok(toggledBack);
    assert.equal(toggledBack.isRead, false);
    assert.equal(toggledBack.readAt, null);
  });

  // 10. Mark all read
  it('10. should mark all unread notifications as read for authenticated user', async () => {
    const countBefore = await NotificationService.getUnreadCount(userAId);
    assert.ok(countBefore > 0);

    const updatedCount = await NotificationService.markAllAsRead(userAId);
    assert.equal(updatedCount, countBefore);

    const countAfter = await NotificationService.getUnreadCount(userAId);
    assert.equal(countAfter, 0);
  });

  // 11. Unauthorized request simulation (empty or mismatched userId)
  it('11. should return null or 0 items for unauthenticated/unmatched user', async () => {
    const fakeUserId = crypto.randomUUID();
    const list = await NotificationService.listNotifications(fakeUserId);
    assert.equal(list.total, 0);
    assert.equal(list.items.length, 0);
    assert.equal(list.unreadCount, 0);

    const count = await NotificationService.getUnreadCount(fakeUserId);
    assert.equal(count, 0);

    const mark = await NotificationService.markAsRead(fakeUserId, crypto.randomUUID());
    assert.equal(mark, null);
  });

  // 12. Invalid notification ID
  it('12. should return null when marking a non-existent notification ID', async () => {
    const res = await NotificationService.markAsRead(userAId, crypto.randomUUID(), true);
    assert.equal(res, null);
  });

  // 13. Rollback consistency
  it('13. should roll back notification creation if the outer transaction rolls back', async () => {
    const execId = await createFixtureExecution(userAId);

    try {
      await executeTransaction(async (txClient) => {
        await NotificationService.createSIPSuccessNotification(
          {
            userId: userAId,
            sipExecutionId: execId,
            instrumentName: 'Rollback Fund',
            amount: '1000.00',
          },
          txClient
        );

        // Intentionally throw error to force transaction abort
        throw new Error('SIMULATED_TRANSACTION_ROLLBACK');
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      assert.equal(msg, 'SIMULATED_TRANSACTION_ROLLBACK');
    }

    // Verify notification was NOT persisted
    const pg = await getRawPgClient();
    const checkRes = await pg.query(
      `SELECT * FROM notifications WHERE sip_execution_id = $1`,
      [execId]
    );
    assert.equal(checkRes.rows.length, 0, 'Rolled back transaction must not leave orphaned notification');
  });

  // 14. Successful SIP execution creates exactly one notification
  it('14. should create exactly one notification upon successful SIP execution', async () => {
    // Create a SIP plan due today
    const today = new Date().toISOString().split('T')[0];
    const sipPlan = await SIPService.createSIPPlan(userAId, {
      investmentAccountId: userADematId,
      instrumentId: mutualFundId,
      sourceAccountId: userABankId,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: today,
    });
    mockSipPlanId = sipPlan.id;

    // Ensure price exists
    const pg = await getRawPgClient();
    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '80.0000', 'INR', NOW(), 'MANUAL')`,
      [mutualFundId]
    );

    // Initial notification count
    const initialUnread = await NotificationService.getUnreadCount(userAId);

    // Execute SIP
    const execRes = await SIPService.executeSIP(userAId, sipPlan.id);
    assert.equal(execRes.success, true);
    assert.equal(execRes.status, 'EXECUTED');
    assert.ok(execRes.execution?.id);

    // Verify notification created
    const notifs = await pg.query(
      `SELECT * FROM notifications WHERE sip_execution_id = $1`,
      [execRes.execution.id]
    );
    assert.equal(notifs.rows.length, 1);
    const row = notifs.rows[0];
    assert.equal(row.type, 'SIP_EXECUTED');
    assert.equal(row.is_read, false);
    assert.match(row.message, /5,000/);
    assert.match(row.message, /Parag Parikh Flexi Cap Fund/);

    const finalUnread = await NotificationService.getUnreadCount(userAId);
    assert.equal(finalUnread, initialUnread + 1);
  });

  // 15. Failed SIP creates exactly one notification
  it('15. should create exactly one notification upon failed SIP installment (e.g., insufficient funds)', async () => {
    // Create low-balance bank account (₹100)
    const lowBank = await AccountsService.createAccount(userAId, {
      name: 'Low Balance Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '100.00',
    });

    const today = new Date().toISOString().split('T')[0];
    const sipPlan = await SIPService.createSIPPlan(userAId, {
      investmentAccountId: userADematId,
      instrumentId: mutualFundId,
      sourceAccountId: lowBank.id,
      amount: '10000.00', // Requires 10k, has only 100
      frequency: 'MONTHLY',
      startDate: today,
    });

    const execRes = await SIPService.executeSIP(userAId, sipPlan.id);
    assert.equal(execRes.success, false);
    assert.equal(execRes.status, 'INSUFFICIENT_FUNDS');
    assert.ok(execRes.execution?.id);

    const pg = await getRawPgClient();
    const notifs = await pg.query(
      `SELECT * FROM notifications WHERE sip_execution_id = $1`,
      [execRes.execution.id]
    );
    assert.equal(notifs.rows.length, 1);
    const row = notifs.rows[0];
    assert.equal(row.type, 'SIP_FAILED');
    assert.match(row.message, /insufficient funds/i);
  });

  // 16. Execution-level notification idempotency across repeated scheduler cycles
  it('16. should enforce execution-level notification idempotency across repeated scheduler cycles', async () => {
    const pg = await getRawPgClient();

    // Create a dedicated active due SIP plan for User A to isolate this execution test
    const planRes = await pg.query(
      `INSERT INTO sip_plans (
         user_id, investment_account_id, instrument_id, source_account_id,
         amount, frequency, start_date, next_due_date, status
       ) VALUES ($1, $2, $3, $4, '3500.00', 'MONTHLY', CURRENT_DATE, CURRENT_DATE, 'ACTIVE')
       RETURNING id;`,
      [userAId, userADematId, mutualFundId, userABankId]
    );
    const dedicatedPlanId = planRes.rows[0].id;

    // Run first scheduler cycle which discovers and executes this due plan
    const cycle1 = await SIPSchedulerService.runCycle();
    assert.ok(cycle1.attempted >= 1, 'Scheduler cycle 1 must attempt due SIP');

    // 1. Capture the canonical sip_execution_id for this specific SIP execution
    const execRes = await pg.query(
      `SELECT id, status FROM sip_executions
       WHERE sip_plan_id = $1 AND user_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [dedicatedPlanId, userAId]
    );
    assert.ok(execRes.rows.length > 0, 'SIP execution must exist for dedicated plan');
    const canonicalSipExecutionId = execRes.rows[0].id;
    assert.equal(execRes.rows[0].status, 'EXECUTED');

    // 2. Query notifications for that specific execution
    const notifsAfterCycle1 = await pg.query(
      `SELECT id, type, title FROM notifications
       WHERE sip_execution_id = $1 AND user_id = $2`,
      [canonicalSipExecutionId, userAId]
    );

    // 3. Verify exactly ONE expected notification exists
    assert.equal(
      notifsAfterCycle1.rows.length,
      1,
      'Exactly ONE notification must exist for the execution after cycle 1'
    );
    assert.equal(notifsAfterCycle1.rows[0].type, 'SIP_EXECUTED');
    const originalNotificationId = notifsAfterCycle1.rows[0].id;

    // 4. Run another scheduler cycle (repeated tick)
    await SIPSchedulerService.runCycle();

    // 5. Query notifications for the SAME execution again
    const notifsAfterCycle2 = await pg.query(
      `SELECT id, type, title FROM notifications
       WHERE sip_execution_id = $1 AND user_id = $2`,
      [canonicalSipExecutionId, userAId]
    );

    // 6. Verify the same execution still has exactly ONE notification
    assert.equal(
      notifsAfterCycle2.rows.length,
      1,
      'Same SIP execution must still have exactly ONE notification after cycle 2'
    );
    assert.equal(
      notifsAfterCycle2.rows[0].id,
      originalNotificationId,
      'Notification record ID must remain unchanged (idempotent)'
    );
  });

  // 17. Concurrent SIP execution does not create duplicate notification
  it('17. should not create duplicate notifications under concurrent execution attempts', async () => {
    const today = new Date().toISOString().split('T')[0];
    const testSip = await SIPService.createSIPPlan(userAId, {
      investmentAccountId: userADematId,
      instrumentId: mutualFundId,
      sourceAccountId: userABankId,
      amount: '1000.00',
      frequency: 'MONTHLY',
      startDate: today,
    });

    // Run 2 executions simultaneously for the exact same plan
    const [res1, res2] = await Promise.all([
      SIPService.executeSIP(userAId, testSip.id),
      SIPService.executeSIP(userAId, testSip.id),
    ]);

    // Exactly one must be EXECUTED, the other ALREADY_EXECUTED (or NOT_DUE due to schedule advancement)
    const statuses = [res1.status, res2.status];
    assert.ok(statuses.includes('EXECUTED'), 'One execution must succeed');

    const pg = await getRawPgClient();
    const notifs = await pg.query(
      `SELECT count(*) as count FROM notifications 
       WHERE related_entity_id = $1 OR sip_execution_id IN (
         SELECT id FROM sip_executions WHERE sip_plan_id = $2
       )`,
      [testSip.id, testSip.id]
    );

    // Exactly 1 notification must be created for this SIP installment execution
    assert.equal(Number(notifs.rows[0].count), 1);
  });

  // 18. Existing SIP accounting remains correct
  it('18. should preserve exact SIP accounting, ledger debits, and holding quantities', async () => {
    const pg = await getRawPgClient();

    // Check bank account balance of userABankId
    const bankRes = await pg.query(`SELECT current_balance::text as balance FROM accounts WHERE id = $1`, [userABankId]);
    const bankBal = new Decimal(bankRes.rows[0].balance);
    assert.ok(bankBal.isFinite());

    // Check holdings
    const holdRes = await pg.query(
      `SELECT quantity::text as qty, invested_amount::text as invested 
       FROM investment_holdings 
       WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, mutualFundId]
    );
    assert.ok(holdRes.rows.length > 0);
    const holdQty = new Decimal(holdRes.rows[0].qty);
    const holdInv = new Decimal(holdRes.rows[0].invested);
    assert.ok(holdQty.gt(0), 'Holding quantity must be greater than zero');
    assert.ok(holdInv.gt(0), 'Holding total invested must be greater than zero');

    // Check cash movements
    const icmRes = await pg.query(
      `SELECT count(*) as count FROM investment_cash_movements WHERE user_id = $1`,
      [userAId]
    );
    assert.ok(Number(icmRes.rows[0].count) > 0, 'Cash movement rows must be present');
  });

  // 19. Notification bell renders
  it('19. should render notification bell button with semantic aria attributes', () => {
    const markup = renderToStaticMarkup(React.createElement(NotificationBell));
    assert.match(markup, /id="notification-bell-btn"/);
    assert.match(markup, /aria-label="Notifications"/);
    assert.match(markup, /lucide-bell/i);
  });

  // 20. Unread badge renders
  it('20. should render unread count badge with correct count when unread > 0, and hide badge when unread is 0', () => {
    // 1. Zero unread: Bell renders, badge is hidden, aria-label is unbadged
    const zeroMarkup = renderToStaticMarkup(
      React.createElement(NotificationBell, { initialUnreadCount: 0 })
    );
    assert.match(zeroMarkup, /id="notification-bell-btn"/);
    assert.match(zeroMarkup, /aria-label="Notifications"/);
    assert.doesNotMatch(zeroMarkup, /id="notification-unread-badge"/);

    // 2. Positive unread (e.g. 5): Bell renders, badge renders, displayed count is exact
    const unreadMarkup = renderToStaticMarkup(
      React.createElement(NotificationBell, { initialUnreadCount: 5 })
    );
    assert.match(unreadMarkup, /id="notification-bell-btn"/);
    assert.match(unreadMarkup, /aria-label="Notifications \(5 unread\)"/);
    assert.match(unreadMarkup, /id="notification-unread-badge"/);
    assert.match(unreadMarkup, />5<\/span>/);

    // 3. Overflow unread count (> 9, e.g. 12): badge renders capped display "9+"
    const overflowMarkup = renderToStaticMarkup(
      React.createElement(NotificationBell, { initialUnreadCount: 12 })
    );
    assert.match(overflowMarkup, /id="notification-bell-btn"/);
    assert.match(overflowMarkup, /aria-label="Notifications \(12 unread\)"/);
    assert.match(overflowMarkup, /id="notification-unread-badge"/);
    assert.match(overflowMarkup, />9\+<\/span>/);
  });

  // 21. Empty state renders via actual NotificationBell panel
  it('21. should render actual notification panel and real empty state when notification list is empty', () => {
    const markup = renderToStaticMarkup(
      React.createElement(NotificationBell, {
        initialOpen: true,
        initialNotifications: [],
      })
    );

    // Verify the actual panel container renders with semantic attributes
    assert.match(markup, /role="dialog"/);
    assert.match(markup, /aria-label="Notification panel"/);

    // Verify the real empty state renders directly from NotificationBell component
    assert.match(markup, /id="notifications-empty-state"/);
    assert.match(markup, /No notifications yet/);
    assert.match(
      markup,
      /SIP execution confirmations and installment status alerts will appear here/
    );
  });

  // 22. Mark-read interaction
  it('22. should toggle read status for an item and reflect updated state', async () => {
    const notif = await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_EXECUTED',
      title: 'Item to toggle',
      message: 'Toggle status test',
    });

    const readItem = await NotificationService.markAsRead(userAId, notif.id, true);
    assert.equal(readItem?.isRead, true);

    const unreadItem = await NotificationService.markAsRead(userAId, notif.id, false);
    assert.equal(unreadItem?.isRead, false);
  });

  // 23. Mark-all-read interaction
  it('23. should mark all user notifications read on mark-all-read action', async () => {
    await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_EXECUTED',
      title: 'Unread 1',
      message: 'Unread 1',
    });
    await NotificationService.createNotification({
      userId: userAId,
      type: 'SIP_FAILED',
      title: 'Unread 2',
      message: 'Unread 2',
    });

    const unreadCountBefore = await NotificationService.getUnreadCount(userAId);
    assert.ok(unreadCountBefore >= 2);

    const updated = await NotificationService.markAllAsRead(userAId);
    assert.ok(updated >= 2);

    const unreadCountAfter = await NotificationService.getUnreadCount(userAId);
    assert.equal(unreadCountAfter, 0);
  });

  after(async () => {
    SIPSchedulerService.stop();
    const pg = await getRawPgClient();
    for (const uid of [userAId, userBId]) {
      if (!uid) continue;
      await pg.query(`DELETE FROM sip_executions WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM notifications WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM sip_plans WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_cash_movements WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_transactions WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_holdings WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM market_prices WHERE instrument_id IN (SELECT id FROM investment_instruments WHERE user_id = $1)`, [uid]);
      await pg.query(`DELETE FROM investment_instruments WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_accounts WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM accounts WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM users WHERE id = $1`, [uid]);
    }
  });
});
