import { SIPService } from './sip.service.ts';
import { logSafeServerError, sanitizeSensitiveText } from '../middleware/error.middleware.ts';

export interface SIPSchedulerExecutionDetail {
  sipPlanId: string;
  userId: string;
  status: string;
  message?: string;
}

export interface SIPSchedulerCycleResult {
  cycleId: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  scanned: number;
  attempted: number;
  executed: number;
  skipped: number;
  failed: number;
  details: SIPSchedulerExecutionDetail[];
}

/**
 * Production-Safe Automatic SIP Scheduler Service
 * 
 * ARCHITECTURE PRINCIPLES:
 * 1. Delegation: Scheduler -> Due SIP discovery -> Canonical SIPService.executeSIP -> Investment transaction ledger.
 * 2. Concurrency Safety: Multi-process safety backed by row-level database locks (FOR UPDATE)
 *    and partial unique index uq_sip_exec_plan_due. In-process overlapping ticks prevented by an active flag.
 * 3. Idempotency: Duplicate executions for the same due date safely skipped.
 * 4. Error Isolation: Each SIP execution is isolated; an error on one SIP does not abort others.
 * 5. Lifecycle Safety: Timer started once on application boot and cleanly cleared on shutdown.
 */
export class SIPSchedulerService {
  private static timer: NodeJS.Timeout | null = null;
  private static startupImmediate: NodeJS.Immediate | null = null;
  private static isRunning: boolean = false;
  private static isStarted: boolean = false;
  private static shuttingDown: boolean = false;
  private static activeCyclePromise: Promise<SIPSchedulerCycleResult> | null = null;
  private static lastResult: SIPSchedulerCycleResult | null = null;

  /**
   * Check if the background scheduler polling loop is currently active
   */
  static isSchedulerRunning(): boolean {
    return this.isStarted;
  }

  /**
   * Check if a SIP execution cycle is currently in progress
   */
  static isCycleActive(): boolean {
    return this.isRunning || this.activeCyclePromise !== null;
  }

  /**
   * Check if the scheduler has entered graceful shutdown and is refusing new cycles
   */
  static isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /**
   * Reset shutdown flag (for isolated test teardown between lifecycles)
   */
  static resetShutdownState(): void {
    this.shuttingDown = false;
  }

  /**
   * Get the result of the most recent scheduler cycle (for observability and test inspection)
   */
  static getLastResult(): SIPSchedulerCycleResult | null {
    return this.lastResult;
  }

  /**
   * Determine scheduler polling interval from environment configuration (default: 15 minutes = 900,000 ms)
   */
  static getIntervalMs(): number {
    const raw = process.env.SIP_SCHEDULER_INTERVAL_MS;
    if (raw) {
      const parsed = parseInt(raw, 10);
      if (!isNaN(parsed) && parsed >= 1000) {
        return parsed;
      }
    }
    return 900000; // 15 minutes default
  }

  /**
   * Check if scheduler is enabled (default: true; can be disabled via SIP_SCHEDULER_ENABLED=false)
   */
  static isEnabled(): boolean {
    return process.env.SIP_SCHEDULER_ENABLED !== 'false';
  }

  /**
   * Initialize and start the background SIP scheduler polling loop
   */
  static start(): boolean {
    if (this.isStarted) {
      console.log('[SIPScheduler] Scheduler is already started. Ignoring duplicate start call.');
      return false;
    }

    if (!this.isEnabled()) {
      console.log('[SIPScheduler] Automatic SIP scheduler is disabled via SIP_SCHEDULER_ENABLED=false.');
      return false;
    }

    const intervalMs = this.getIntervalMs();
    this.shuttingDown = false;
    this.isStarted = true;
    console.log(`[SIPScheduler] Starting automatic SIP scheduler (interval: ${intervalMs}ms)...`);

    this.timer = setInterval(() => {
      if (!this.isStarted || this.shuttingDown) {
        return;
      }
      this.runCycle().catch((err) => {
        logSafeServerError('SIPScheduler:PeriodicTick', err);
      });
    }, intervalMs);

    // Unref timer so it does not hold the Node process open if shutdown is requested
    if (this.timer && typeof this.timer.unref === 'function') {
      this.timer.unref();
    }

    // Trigger an immediate initial check asynchronously after boot (tracked so stop() cancels it cleanly)
    this.startupImmediate = setImmediate(() => {
      this.startupImmediate = null;
      if (!this.isStarted || this.shuttingDown) {
        return;
      }
      this.runCycle().catch((err) => {
        logSafeServerError('SIPScheduler:StartupCheck', err);
      });
    });

    return true;
  }

  /**
   * Stop the background SIP scheduler polling loop and release timers
   */
  static stop(): boolean {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.startupImmediate) {
      clearImmediate(this.startupImmediate);
      this.startupImmediate = null;
    }
    this.isStarted = false;
    console.log('[SIPScheduler] Automatic SIP scheduler stopped.');
    return true;
  }

  /**
   * Enter graceful shutdown mode synchronously: clears future timers/immediates
   * and blocks any new SIP cycle from starting while allowing an active cycle to finish.
   */
  static beginShutdown(): void {
    this.shuttingDown = true;
    this.stop();
  }

  /**
   * Waits for any currently running SIP cycle to finish cleanly (optionally bounded by timeoutMs).
   * Never cancels or aborts an already-running financial transaction.
   */
  static async waitForActiveCycle(timeoutMs?: number): Promise<{ completed: boolean; timedOut: boolean }> {
    const activePromise = this.activeCyclePromise;
    if (!activePromise) {
      return { completed: true, timedOut: false };
    }

    if (timeoutMs === undefined) {
      await activePromise.catch(() => {});
      return { completed: true, timedOut: false };
    }

    const boundedMs = Math.max(0, Math.floor(timeoutMs));
    if (boundedMs === 0) {
      return { completed: false, timedOut: true };
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const outcome = await Promise.race<'completed' | 'timed_out'>([
        activePromise.then(
          () => 'completed' as const,
          () => 'completed' as const
        ),
        new Promise<'timed_out'>((resolve) => {
          timer = setTimeout(() => resolve('timed_out'), boundedMs);
        }),
      ]);
      return outcome === 'completed'
        ? { completed: true, timedOut: false }
        : { completed: false, timedOut: true };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Gracefully stops future scheduled SIP cycles and awaits completion of any active cycle
   * within an optional timeout bound.
   */
  static async stopGracefully(options?: {
    timeoutMs?: number;
  }): Promise<{ completed: boolean; timedOut: boolean }> {
    this.beginShutdown();
    return await this.waitForActiveCycle(options?.timeoutMs);
  }

  /**
   * Execute a single scheduler cycle:
   * 1. Discovers due SIP plans across all users
   * 2. Executes each eligible plan through the existing canonical SIPService.executeSIP
   * 3. Handles concurrency, idempotency, and isolated failures
   */
  static async runCycle(options?: {
    asOfDate?: string | Date;
    executionDate?: string;
  }): Promise<SIPSchedulerCycleResult> {
    // Refuse to start new cycles once graceful shutdown has begun
    if (this.shuttingDown) {
      console.log('[SIPScheduler] Shutdown in progress. Refusing to start new scheduler cycle.');
      return {
        cycleId: 'skipped',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 0,
        scanned: 0,
        attempted: 0,
        executed: 0,
        skipped: 0,
        failed: 0,
        details: [],
      };
    }

    // In-process lock: prevent overlapping cycles within this Node process
    if (this.isRunning) {
      console.log('[SIPScheduler] Previous scheduler cycle is still in progress. Skipping overlapping tick.');
      return {
        cycleId: 'skipped',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 0,
        scanned: 0,
        attempted: 0,
        executed: 0,
        skipped: 0,
        failed: 0,
        details: [],
      };
    }

    this.isRunning = true;
    const cyclePromise = this.executeCycleInternal(options);
    this.activeCyclePromise = cyclePromise;
    try {
      return await cyclePromise;
    } finally {
      if (this.activeCyclePromise === cyclePromise) {
        this.activeCyclePromise = null;
      }
      this.isRunning = false;
    }
  }

  private static async executeCycleInternal(options?: {
    asOfDate?: string | Date;
    executionDate?: string;
  }): Promise<SIPSchedulerCycleResult> {
    const cycleId = crypto.randomUUID();
    const startTime = Date.now();
    const startedAt = new Date().toISOString();

    const result: SIPSchedulerCycleResult = {
      cycleId,
      startedAt,
      completedAt: '',
      durationMs: 0,
      scanned: 0,
      attempted: 0,
      executed: 0,
      skipped: 0,
      failed: 0,
      details: [],
    };

    try {
      // 1. Discover due SIP plans using server/database authoritative state
      const dueSips = await SIPService.findDueSIPsForScheduler(options?.asOfDate);
      result.scanned = dueSips.length;

      if (dueSips.length > 0) {
        console.log(`[SIPScheduler] [Cycle ${cycleId}] Found ${dueSips.length} due SIP plan(s) to process.`);
      }

      // 2. Process each due plan with complete error isolation
      for (const sip of dueSips) {
        result.attempted++;
        try {
          // Execute using existing canonical SIPService
          const execRes = await SIPService.executeSIP(sip.userId, sip.id, {
            executionDate: options?.executionDate,
          });

          if (execRes.success && execRes.status === 'EXECUTED') {
            result.executed++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Executed SIP ${sip.id} (${sip.instrumentName}): ${execRes.message}`
            );
          } else if (
            execRes.status === 'ALREADY_EXECUTED' ||
            execRes.status === 'NOT_DUE' ||
            execRes.status === 'INVALID_SIP'
          ) {
            // Already executed by concurrent worker or previous run, or not due
            result.skipped++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Skipped SIP ${sip.id} (${sip.instrumentName}): ${execRes.status} - ${execRes.message}`
            );
          } else if (execRes.status === 'INSUFFICIENT_FUNDS') {
            // Insufficient source balance: recorded in history, balance untouched
            result.failed++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Insufficient balance for SIP ${sip.id} (${sip.instrumentName}): ${execRes.message}`
            );
          } else if (execRes.status === 'PRICE_UNAVAILABLE') {
            // Market price / NAV unavailable: recorded in history, schedule advanced
            result.failed++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Market price pending for SIP ${sip.id} (${sip.instrumentName}): ${execRes.message}`
            );
          } else {
            result.failed++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Unprocessed SIP ${sip.id} (${sip.instrumentName}): ${execRes.status} - ${execRes.message}`
            );
          }

          result.details.push({
            sipPlanId: sip.id,
            userId: sip.userId,
            status: execRes.status,
            message: execRes.message,
          });
        } catch (itemErr: any) {
          // Check for database unique constraint violation from concurrent worker race
          if (
            itemErr?.code === '23505' ||
            itemErr?.message?.includes('uq_sip_exec_plan_due') ||
            itemErr?.message?.includes('already been executed')
          ) {
            result.skipped++;
            console.log(
              `[SIPScheduler] [Cycle ${cycleId}] Concurrent execution detected for SIP ${sip.id}. Safely skipped.`
            );
            result.details.push({
              sipPlanId: sip.id,
              userId: sip.userId,
              status: 'ALREADY_EXECUTED',
              message: 'Duplicate execution prevented by database unique constraint',
            });
          } else {
            result.failed++;
            const errMsg = sanitizeSensitiveText(itemErr) || 'Unexpected SIP execution error.';
            logSafeServerError(`SIPScheduler:Cycle:${cycleId}:SIP:${sip.id}`, itemErr);
            result.details.push({
              sipPlanId: sip.id,
              userId: sip.userId,
              status: 'FAILED',
              message: errMsg,
            });
          }
        }
      }
    } catch (cycleErr: any) {
      logSafeServerError(`SIPScheduler:Cycle:${cycleId}:Discovery`, cycleErr);
    } finally {
      const endTime = Date.now();
      result.durationMs = endTime - startTime;
      result.completedAt = new Date().toISOString();
      this.isRunning = false;
      this.lastResult = result;

      if (result.scanned > 0) {
        console.log(
          `[SIPScheduler] [Cycle ${cycleId}] Completed in ${result.durationMs}ms: ` +
            `scanned=${result.scanned}, attempted=${result.attempted}, executed=${result.executed}, ` +
            `skipped=${result.skipped}, unfulfilled=${result.failed}`
        );
      }
    }

    return result;
  }
}
