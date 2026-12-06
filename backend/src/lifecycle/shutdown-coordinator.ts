import type { Server } from 'http';
import { parseProcessShutdownConfig } from '../config/env.ts';
import { sanitizeDatabaseErrorMessage } from '../db/index.ts';
import { sanitizeSensitiveText } from '../middleware/error.middleware.ts';

export type ShutdownReason =
  | 'SIGTERM'
  | 'SIGINT'
  | 'uncaughtException'
  | 'unhandledRejection'
  | 'manual';

export interface ShutdownResult {
  /** First reason that initiated shutdown (preserved across duplicate signals/errors). */
  reason: ShutdownReason;
  /** Final process exit code (0 for clean graceful signal shutdown; 1 for fatal errors, cleanup failure, or hard timeout). */
  exitCode: number;
  /** True if the global SHUTDOWN_TIMEOUT_MS hard deadline expired before graceful steps completed. */
  timedOut: boolean;
  /** True if HTTP server closed without error before the hard deadline. */
  httpClosed: boolean;
  /** True if active SIP scheduler work completed before the hard deadline. */
  schedulerDrained: boolean;
  /** True if database cleanup completed without error before the hard deadline. */
  dbClosed: boolean;
  /** Sanitized cleanup error descriptions, if any occurred. */
  errors: string[];
}

export interface ProcessEventTarget {
  on(event: string, listener: (...args: any[]) => void): any;
  removeListener?(event: string, listener: (...args: any[]) => void): any;
  off?(event: string, listener: (...args: any[]) => void): any;
}

export interface ClosableViteServer {
  close: () => Promise<void>;
}

export interface ShutdownLogger {
  info: (message: string) => void;
  error: (message: string) => void;
}

export interface ShutdownCoordinatorOptions {
  /** Bound Node HTTP server to stop accepting connections and drain cleanly. */
  server?: Pick<Server, 'close' | 'listening'> & {
    closeIdleConnections?: () => void;
    closeAllConnections?: () => void;
  };
  /** Optional Vite dev server created in non-production mode. */
  viteServer?: ClosableViteServer | null;
  /** Called immediately when shutdown begins so readiness probes return 503 right away. */
  onMarkNotReady?: () => void;
  /** Synchronously stop future SIP scheduler ticks/immediates before draining HTTP. */
  stopFutureSchedulerWork?: () => void;
  /** Wait for an already-running SIP cycle within the remaining global shutdown budget. */
  waitForActiveSchedulerWork?: (
    remainingMs: number
  ) => Promise<{ completed: boolean; timedOut: boolean } | void>;
  /** Idempotent database cleanup callback (runs strictly after HTTP and SIP draining). */
  closeDb?: () => Promise<void>;
  /** Global hard deadline in milliseconds covering the entire shutdown sequence. */
  shutdownTimeoutMs?: number;
  /** Exit hook (defaults to process.exit; injectable in tests). */
  onExit?: (code: number) => void;
  /** Sanitized logger hook (defaults to console.log / console.error). */
  logger?: ShutdownLogger;
}

/**
 * Sanitizes any thrown error or rejection reason before logging during shutdown or
 * fatal process errors so database URLs, passwords, JWTs, cookies, CSRF tokens,
 * PEM certificates, and SQL parameters are never exposed.
 */
export function sanitizeProcessError(err: unknown): string {
  const dbSanitized = sanitizeDatabaseErrorMessage(err);
  const fullySanitized = sanitizeSensitiveText(dbSanitized) || 'Unexpected process error';
  if (err instanceof Error && err.name && err.name !== 'Error' && !fullySanitized.startsWith(err.name)) {
    return `${err.name}: ${fullySanitized}`;
  }
  return fullySanitized;
}

function isFatalReason(reason: ShutdownReason): boolean {
  return reason === 'uncaughtException' || reason === 'unhandledRejection';
}

function detachListener(
  target: ProcessEventTarget,
  event: string,
  listener: (...args: any[]) => void
): void {
  if (typeof target.removeListener === 'function') {
    target.removeListener(event, listener);
  } else if (typeof target.off === 'function') {
    target.off(event, listener);
  }
}

async function runBoundedStep<T>(
  work: () => Promise<T>,
  remainingMs: number
): Promise<{ settled: true; value: T } | { settled: false }> {
  const boundedMs = Math.max(0, Math.floor(remainingMs));
  if (boundedMs === 0) {
    return { settled: false };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const workPromise = work();
  // Prevent unhandled rejection if work rejects after the global deadline wins the race
  workPromise.catch(() => {});

  try {
    return await Promise.race<
      { settled: true; value: T } | { settled: false }
    >([
      workPromise.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => {
        timer = setTimeout(() => resolve({ settled: false }), boundedMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Centralized, re-entrant graceful shutdown coordinator for the application process.
 *
 * Guarantees:
 * - Multiple SIGTERM/SIGINT signals or concurrent shutdown calls reuse the exact same
 *   in-flight Promise and execute cleanup at most once, preserving the first reason.
 * - Single global hard deadline (`SHUTDOWN_TIMEOUT_MS`) covers the entire shutdown sequence;
 *   if exceeded, logs a sanitized error, force-closes open HTTP sockets, and exits non-zero.
 * - Ordering:
 *     1. Flip application readiness to not-ready & stop future SIP cycles immediately.
 *     2. Stop accepting new HTTP connections, close idle keep-alive sockets, and drain
 *        active HTTP requests within the remaining shutdown budget (close Vite if active).
 *     3. Wait for any active SIP scheduler cycle to finish cleanly within remaining budget.
 *     4. Close database connections (`closeDb()`) strictly after HTTP and SIP cleanup,
 *        and still attempt DB cleanup even if earlier cleanup steps fail.
 *     5. Clear timeout handles, detach process listeners, and exit with appropriate status.
 * - Unhandled rejection policy: **fatal graceful shutdown** (logs sanitized error,
 *   initiates single bounded shutdown sequence, never swallows or resumes, exits with 1).
 */
export class ShutdownCoordinator {
  private readonly options: ShutdownCoordinatorOptions;
  private readonly logger: ShutdownLogger;
  private readonly onExit: (code: number) => void;
  private readonly shutdownTimeoutMs: number;

  private inFlightPromise: Promise<ShutdownResult> | null = null;
  private initialReason: ShutdownReason | null = null;
  private fatalErrorObserved = false;
  private exitInvoked = false;

  private registeredTarget: ProcessEventTarget | null = null;
  private sigtermListener: (() => void) | null = null;
  private sigintListener: (() => void) | null = null;
  private uncaughtExceptionListener: ((err: unknown) => void) | null = null;
  private unhandledRejectionListener: ((reason: unknown) => void) | null = null;

  constructor(options: ShutdownCoordinatorOptions = {}) {
    this.options = options;
    this.logger = options.logger ?? {
      info: (msg: string) => console.log(msg),
      error: (msg: string) => console.error(msg),
    };
    this.onExit = options.onExit ?? ((code: number) => process.exit(code));
    this.shutdownTimeoutMs =
      options.shutdownTimeoutMs !== undefined
        ? Math.max(50, Math.floor(options.shutdownTimeoutMs))
        : parseProcessShutdownConfig(process.env).timeoutMillis;
  }

  public isShuttingDown(): boolean {
    return this.inFlightPromise !== null;
  }

  public getInitialReason(): ShutdownReason | null {
    return this.initialReason;
  }

  /**
   * Registers SIGTERM, SIGINT, uncaughtException, and unhandledRejection handlers
   * against the given process event target (defaults to global `process`).
   */
  public registerProcessHandlers(
    target: ProcessEventTarget = process,
    options: { registerSignals?: boolean; registerProcessErrors?: boolean } = {}
  ): void {
    if (this.registeredTarget) {
      return;
    }

    const registerSignals = options.registerSignals ?? true;
    const registerProcessErrors = options.registerProcessErrors ?? true;
    this.registeredTarget = target;

    if (registerSignals) {
      this.sigtermListener = () => {
        void this.shutdown('SIGTERM');
      };
      this.sigintListener = () => {
        void this.shutdown('SIGINT');
      };
      target.on('SIGTERM', this.sigtermListener);
      target.on('SIGINT', this.sigintListener);
    }

    if (registerProcessErrors) {
      this.uncaughtExceptionListener = (err: unknown) => {
        this.logger.error(
          `[Process Fatal] Uncaught exception detected: ${sanitizeProcessError(err)}`
        );
        void this.shutdown('uncaughtException', err);
      };

      // Documented unhandledRejection policy: treat as fatal process error and initiate
      // bounded graceful shutdown (exit code 1) rather than silently swallowing broken state.
      this.unhandledRejectionListener = (reason: unknown) => {
        this.logger.error(
          `[Process Fatal] Unhandled promise rejection detected: ${sanitizeProcessError(reason)}`
        );
        void this.shutdown('unhandledRejection', reason);
      };

      target.on('uncaughtException', this.uncaughtExceptionListener);
      target.on('unhandledRejection', this.unhandledRejectionListener);
    }
  }

  /**
   * Detaches any process signal and error listeners owned by this coordinator.
   */
  public unregisterProcessHandlers(): void {
    if (!this.registeredTarget) {
      return;
    }
    const target = this.registeredTarget;
    this.registeredTarget = null;

    if (this.sigtermListener) {
      detachListener(target, 'SIGTERM', this.sigtermListener);
      this.sigtermListener = null;
    }
    if (this.sigintListener) {
      detachListener(target, 'SIGINT', this.sigintListener);
      this.sigintListener = null;
    }
    if (this.uncaughtExceptionListener) {
      detachListener(target, 'uncaughtException', this.uncaughtExceptionListener);
      this.uncaughtExceptionListener = null;
    }
    if (this.unhandledRejectionListener) {
      detachListener(target, 'unhandledRejection', this.unhandledRejectionListener);
      this.unhandledRejectionListener = null;
    }
  }

  private invokeExitOnce(code: number): void {
    if (this.exitInvoked) {
      return;
    }
    this.exitInvoked = true;
    try {
      this.onExit(code);
    } catch {
      // Never allow exit callback errors to throw recursively during shutdown
    }
  }

  /**
   * Re-entrant entry point for graceful or fatal shutdown.
   * Repeated calls reuse the exact same Promise and preserve the initial shutdown reason.
   */
  public shutdown(reason: ShutdownReason, triggerError?: unknown): Promise<ShutdownResult> {
    if (this.inFlightPromise) {
      if (isFatalReason(reason)) {
        this.fatalErrorObserved = true;
        this.logger.error(
          `[Shutdown] Secondary fatal error (${reason}) observed while shutdown is already in progress ` +
            `(initial reason=${this.initialReason}): ${sanitizeProcessError(triggerError)}`
        );
      } else {
        this.logger.info(
          `[Shutdown] Shutdown already in progress (initial reason=${this.initialReason}); ` +
            `ignoring duplicate ${reason} trigger.`
        );
      }
      return this.inFlightPromise;
    }

    this.initialReason = reason;
    if (isFatalReason(reason)) {
      this.fatalErrorObserved = true;
    }

    this.inFlightPromise = this.executeShutdown(reason, triggerError);
    return this.inFlightPromise;
  }

  private executeShutdown(reason: ShutdownReason, triggerError?: unknown): Promise<ShutdownResult> {
    const deadlineAt = Date.now() + this.shutdownTimeoutMs;
    const getRemainingMs = () => Math.max(0, deadlineAt - Date.now());
    const errors: string[] = [];

    let timedOut = false;
    let httpClosed = false;
    let schedulerDrained = false;
    let dbClosed = false;
    let hardDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
    let finalized = false;

    const clearHardDeadline = () => {
      if (hardDeadlineTimer) {
        clearTimeout(hardDeadlineTimer);
        hardDeadlineTimer = null;
      }
    };

    const forceCloseHttpSockets = () => {
      try {
        if (this.options.server && typeof this.options.server.closeAllConnections === 'function') {
          this.options.server.closeAllConnections();
        }
      } catch {
        // Ignore socket force-close errors during hard timeout
      }
    };

    return new Promise<ShutdownResult>((resolve) => {
      const finalize = (exitCode: number) => {
        if (finalized) {
          return;
        }
        finalized = true;
        clearHardDeadline();
        this.unregisterProcessHandlers();
        this.invokeExitOnce(exitCode);
        resolve({
          reason,
          exitCode,
          timedOut,
          httpClosed,
          schedulerDrained,
          dbClosed,
          errors,
        });
      };

      // Start ONE global hard deadline covering the complete shutdown sequence
      hardDeadlineTimer = setTimeout(() => {
        timedOut = true;
        const msg =
          `[Shutdown] Hard shutdown deadline (${this.shutdownTimeoutMs}ms) expired ` +
          `(reason=${reason}); forcing process termination with exit code 1.`;
        errors.push(msg);
        this.logger.error(msg);
        forceCloseHttpSockets();
        finalize(1);
      }, this.shutdownTimeoutMs);

      const runGracefulSequence = async () => {
        if (isFatalReason(reason)) {
          this.logger.error(
            `[Shutdown] Initiating fatal shutdown (reason=${reason}, deadline=${this.shutdownTimeoutMs}ms): ` +
              `${sanitizeProcessError(triggerError)}`
          );
        } else {
          this.logger.info(
            `[Shutdown] Initiating graceful shutdown (reason=${reason}, deadline=${this.shutdownTimeoutMs}ms)...`
          );
        }

        // Step 1: Immediately mark application not-ready & stop future SIP cycles synchronously
        try {
          this.options.onMarkNotReady?.();
        } catch (err) {
          const safe = sanitizeProcessError(err);
          errors.push(`readiness-reset: ${safe}`);
          this.logger.error(`[Shutdown] Failed to update readiness state: ${safe}`);
        }

        try {
          this.options.stopFutureSchedulerWork?.();
        } catch (err) {
          const safe = sanitizeProcessError(err);
          errors.push(`scheduler-stop: ${safe}`);
          this.logger.error(`[Shutdown] Failed to stop future SIP scheduler ticks: ${safe}`);
        }

        // Step 2: Stop accepting new HTTP connections, close idle keep-alive sockets, and drain active requests
        if (!timedOut) {
          if (this.options.server) {
            const srv = this.options.server;
            let idleSweepTimer: ReturnType<typeof setInterval> | null = null;
            const clearIdleSweep = () => {
              if (idleSweepTimer) {
                clearInterval(idleSweepTimer);
                idleSweepTimer = null;
              }
            };
            try {
              const closeStep = await runBoundedStep(
                () =>
                  new Promise<void>((resClose, rejClose) => {
                    try {
                      srv.close((closeErr?: Error) => {
                        clearIdleSweep();
                        if (closeErr) {
                          rejClose(closeErr);
                        } else {
                          resClose();
                        }
                      });
                      // Close idle keep-alive sockets immediately without terminating active requests,
                      // and sweep newly-idle keep-alive sockets as active responses finish.
                      if (typeof srv.closeIdleConnections === 'function') {
                        srv.closeIdleConnections();
                        idleSweepTimer = setInterval(() => {
                          if (timedOut || finalized) {
                            clearIdleSweep();
                            return;
                          }
                          try {
                            srv.closeIdleConnections?.();
                          } catch {
                            // Ignore transient socket close errors during idle sweep
                          }
                        }, 25);
                        if (typeof idleSweepTimer.unref === 'function') {
                          idleSweepTimer.unref();
                        }
                      }
                    } catch (syncCloseErr) {
                      clearIdleSweep();
                      rejClose(syncCloseErr);
                    }
                  }),
                getRemainingMs()
              );

              if (closeStep.settled) {
                httpClosed = true;
              }
            } catch (httpErr) {
              const safe = sanitizeProcessError(httpErr);
              errors.push(`http-close: ${safe}`);
              this.logger.error(
                `[Shutdown] HTTP server close encountered an error (continuing cleanup): ${safe}`
              );
            } finally {
              clearIdleSweep();
            }
          } else {
            httpClosed = true;
          }
        }

        // Optional Vite dev server cleanup (development mode only)
        if (!timedOut && this.options.viteServer) {
          try {
            await runBoundedStep(() => this.options.viteServer!.close(), getRemainingMs());
          } catch (viteErr) {
            const safe = sanitizeProcessError(viteErr);
            errors.push(`vite-close: ${safe}`);
            this.logger.error(`[Shutdown] Vite server close failed (continuing cleanup): ${safe}`);
          }
        }

        // Step 3: Wait for any already-running SIP scheduler cycle to complete cleanly
        if (!timedOut) {
          if (this.options.waitForActiveSchedulerWork) {
            try {
              const waitStep = await runBoundedStep(
                async () => await this.options.waitForActiveSchedulerWork!(getRemainingMs()),
                getRemainingMs()
              );
              if (waitStep.settled) {
                const outcome = waitStep.value;
                schedulerDrained = outcome ? outcome.completed && !outcome.timedOut : true;
              }
            } catch (schedErr) {
              const safe = sanitizeProcessError(schedErr);
              errors.push(`scheduler-drain: ${safe}`);
              this.logger.error(
                `[Shutdown] SIP scheduler drain failed (continuing to database cleanup): ${safe}`
              );
            }
          } else {
            schedulerDrained = true;
          }
        }

        // Step 4: Close database connections strictly AFTER HTTP and SIP cleanup
        // (and still attempt DB cleanup even if HTTP or scheduler cleanup failed)
        if (!timedOut) {
          if (this.options.closeDb) {
            try {
              const dbStep = await runBoundedStep(
                () => this.options.closeDb!(),
                getRemainingMs()
              );
              if (dbStep.settled) {
                dbClosed = true;
              }
            } catch (dbErr) {
              const safe = sanitizeProcessError(dbErr);
              errors.push(`db-close: ${safe}`);
              this.logger.error(`[Shutdown] Database close failed: ${safe}`);
            }
          } else {
            dbClosed = true;
          }
        }

        if (timedOut || finalized) {
          return;
        }

        const hasCleanupFailure = errors.length > 0 || !httpClosed || !schedulerDrained || !dbClosed;
        const exitCode = isFatalReason(reason) || this.fatalErrorObserved || hasCleanupFailure ? 1 : 0;

        if (exitCode === 0) {
          this.logger.info(
            `[Shutdown] Graceful shutdown complete (reason=${reason}). HTTP server, SIP scheduler, and database closed cleanly.`
          );
        } else {
          this.logger.error(
            `[Shutdown] Shutdown completed with non-zero exit code ${exitCode} (reason=${reason}).`
          );
        }

        finalize(exitCode);
      };

      void runGracefulSequence().catch((unexpectedErr) => {
        const safe = sanitizeProcessError(unexpectedErr);
        errors.push(`coordinator: ${safe}`);
        this.logger.error(`[Shutdown] Unexpected coordinator failure: ${safe}`);
        finalize(1);
      });
    });
  }
}

export function createShutdownCoordinator(
  options: ShutdownCoordinatorOptions = {}
): ShutdownCoordinator {
  return new ShutdownCoordinator(options);
}
