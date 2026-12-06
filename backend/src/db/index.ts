import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';
import {
  normalizePgConnectionString,
  parseDatabaseOperationalConfig,
  parseDatabasePoolConfig,
  parseDatabaseSslConfig,
} from '../config/env.ts';

let pgliteInstance: PGlite | null = null;
let pgPoolInstance: Pool | null = null;
let dbInstance: any = null;
let activeBackend: 'postgres' | 'pglite' | null = null;

interface InFlightHealthProbe {
  backend: Pool | PGlite;
  timedOut: boolean;
  /** Resolves to true only if the underlying DB probe succeeds cleanly before timeout. */
  probePromise: Promise<boolean>;
}

let inFlightHealthProbe: InFlightHealthProbe | null = null;
let closeDbPromise: Promise<void> | null = null;

export type DatabaseErrorCode =
  | 'INVALID_DATABASE_URL'
  | 'PRODUCTION_DATABASE_REQUIRED'
  | 'PRODUCTION_POSTGRES_CONNECTION_FAILED'
  | 'PGLITE_INIT_FAILED'
  | 'DATABASE_NOT_INITIALIZED'
  | 'MIGRATION_LOCK_TIMEOUT'
  | 'MIGRATION_LOCK_CONNECTION_FAILED';

/**
 * Stable, documented PostgreSQL session-level advisory lock key pair for startup migrations:
 * - Class ID: 0x5046544D (1346786381, ASCII "PFTM" = Personal Finance Tracker Migrations)
 * - Object ID: 1
 * Using two signed 32-bit integers avoids JS 53-bit precision ambiguity and namespaces
 * the lock safely away from per-email/per-instrument advisory locks used elsewhere.
 */
export const POSTGRES_MIGRATION_ADVISORY_LOCK_KEY = {
  classId: 0x5046544d,
  objId: 1,
} as const;

export interface RawSqlClient {
  query: (sqlText: string, params?: any[]) => Promise<{ rows: any[] }>;
  exec: (sqlText: string) => Promise<void>;
}

export interface MigrationLockOptions {
  /** Bounded timeout in ms to wait for the PostgreSQL migration advisory lock. */
  lockTimeoutMs?: number;
  /** Polling interval in ms between pg_try_advisory_lock attempts. */
  pollIntervalMs?: number;
  /** Optional sanitized logger callback (primarily for isolated tests). */
  onLockLog?: (message: string) => void;
}

export interface DatabaseInitializationErrorMetadata {
  /** Original underlying initialization error preserved as primary cause. */
  cause?: unknown;
  /** Sanitized cleanup error description if releasing partially initialized resources also failed. */
  cleanupError?: string;
}

export class DatabaseInitializationError extends Error {
  public readonly code: DatabaseErrorCode;
  public readonly recoveryGuidance?: string;
  public readonly cleanupError?: string;

  constructor(
    code: DatabaseErrorCode,
    message: string,
    recoveryGuidance?: string,
    metadata?: DatabaseInitializationErrorMetadata
  ) {
    super(message, metadata?.cause !== undefined ? { cause: metadata.cause } : undefined);
    this.name = 'DatabaseInitializationError';
    this.code = code;
    this.recoveryGuidance = recoveryGuidance;
    this.cleanupError = metadata?.cleanupError;
  }
}

export interface DatabaseInitOptions {
  /** Override environment variables (primarily for isolated automated testing). */
  envMap?: NodeJS.ProcessEnv;
  /** Override PGlite storage directory (primarily for isolated automated testing). */
  dataDir?: string;
  /** Override pg.Pool constructor (primarily for isolated automated testing). */
  createPgPool?: (config: PoolConfig) => Pool;
  /** Override PGlite constructor (primarily for isolated automated testing). */
  createPglite?: (dataDir: string) => PGlite;
  /** Optional sanitized logger callback for idle pg.Pool errors (primarily for testing). */
  onPoolErrorLog?: (message: string) => void;
  /** Optional sanitized logger callback for partial-initialization cleanup failures (primarily for testing). */
  onInitCleanupErrorLog?: (message: string) => void;
}

function reportInitCleanupError(
  sanitizedMessage: string,
  logger?: (message: string) => void
): void {
  const logFn = logger ?? ((msg: string) => console.error(msg));
  try {
    logFn(sanitizedMessage);
  } catch {
    // Never allow cleanup logger failure to mask primary initialization errors
  }
}

/**
 * Strips credentials, tokens, PEM certificates, SQL parameter values, and connection
 * URLs from database errors before logging so logs remain actionable without leaking secrets.
 */
export function sanitizeDatabaseErrorMessage(err: unknown): string {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unexpected database error';

  const redacted = rawMessage
    // Redact postgres:// or postgresql:// credentials (user:pass@host)
    .replace(/(postgres(?:ql)?:\/\/)([^/\s@]+@)/gi, '$1***:***@')
    // Redact key=value password/secret/token parameters
    .replace(/\b(password|passwd|pwd|secret|token|apikey|api_key)\s*[:=]\s*[^\s;,)'"]+/gi, '$1=***')
    // Redact Bearer tokens
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    // Redact PEM certificate or private key blocks
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '[REDACTED_PEM]')
    // Redact PostgreSQL constraint/parameter detail payloads
    .replace(/\bparameters\s*:\s*\[[^\]]*\]/gi, 'parameters: [REDACTED]')
    .replace(/\bKey\s*\([^)]+\)\s*=\s*\([^)]+\)/gi, 'Key ([REDACTED])=([REDACTED])');

  const pgCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as any).code === 'string'
      ? (err as any).code
      : null;

  if (pgCode && !redacted.includes(pgCode)) {
    return `[${pgCode}] ${redacted}`;
  }
  return redacted;
}

/**
 * Builds a validated node-postgres PoolConfig from environment settings and connection URL.
 * Normalizes the connectionString to strip SSL query parameters so `pg` / `pg-connection-string`
 * cannot override the authoritative `PoolConfig.ssl` object (which enforces strict certificate
 * verification and preserves custom CA certificates).
 */
export function buildPgPoolConfig(
  connectionString: string,
  envMap: NodeJS.ProcessEnv = process.env
): PoolConfig {
  const poolSettings = parseDatabasePoolConfig(envMap);
  const sslSettings = parseDatabaseSslConfig(envMap, connectionString);
  const normalizedConnectionString = normalizePgConnectionString(connectionString);

  return {
    connectionString: normalizedConnectionString,
    max: poolSettings.max,
    connectionTimeoutMillis: poolSettings.connectionTimeoutMillis,
    idleTimeoutMillis: poolSettings.idleTimeoutMillis,
    statement_timeout: poolSettings.statementTimeoutMillis,
    ssl: sslSettings.enabled
      ? {
          rejectUnauthorized: true,
          ...(sslSettings.ca ? { ca: sslSettings.ca } : {}),
        }
      : false,
    ...(sslSettings.sslnegotiation ? { sslnegotiation: sslSettings.sslnegotiation } : {}),
  };
}

/**
 * Registers a non-throwing `error` listener immediately on a newly created pg.Pool
 * so unexpected idle-client disconnects log sanitized diagnostics instead of crashing Node.js.
 */
export function registerPoolErrorListener(
  pool: Pick<Pool, 'on'> | null | undefined,
  logFn: (message: string) => void = (msg) => console.error(msg)
): void {
  if (!pool || typeof pool.on !== 'function') {
    return;
  }

  pool.on('error', (err: unknown) => {
    try {
      const safeMessage = sanitizeDatabaseErrorMessage(err);
      logFn(`[PostgreSQL Pool] Unexpected error on idle client: ${safeMessage}`);
    } catch {
      // Never allow an error event listener to throw another uncaught exception
    }
  });
}

export function isValidPostgresUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (
    trimmed === '' ||
    trimmed === 'DATABASE_URL' ||
    trimmed === 'undefined' ||
    trimmed === 'null' ||
    trimmed === 'postgres://...'
  ) {
    return false;
  }
  if (!trimmed.startsWith('postgres://') && !trimmed.startsWith('postgresql://')) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isPlaceholderDatabaseUrl(url?: string): boolean {
  if (!url) return true;
  const trimmed = url.trim();
  return (
    trimmed === '' ||
    trimmed === 'DATABASE_URL' ||
    trimmed === 'undefined' ||
    trimmed === 'null' ||
    trimmed === 'postgres://...'
  );
}

export function getActiveDatabaseBackend(): 'postgres' | 'pglite' | null {
  return activeBackend;
}

export function isDatabaseConnected(): boolean {
  return dbInstance !== null && (pgPoolInstance !== null || pgliteInstance !== null);
}

/**
 * Initializes the database connection with strict production safety and
 * non-destructive local storage protection:
 *
 * 1. Production (`NODE_ENV=production`):
 *    - When `DATABASE_URL` is configured, PostgreSQL is mandatory. Connection
 *      failure throws a fatal error and NEVER falls back to PGlite.
 *    - When `DATABASE_URL` is absent, startup fails closed unless
 *      `ALLOW_EMBEDDED_DB_IN_PRODUCTION=true` is explicitly set.
 * 2. Local development (`NODE_ENV !== 'production'`):
 *    - Uses PostgreSQL when a valid reachable `DATABASE_URL` is configured.
 *    - Falls back to persistent local PGlite when `DATABASE_URL` is unset or
 *      unreachable in local development.
 * 3. Data protection (all environments):
 *    - Existing PGlite data directories are NEVER deleted, wiped, or recreated
 *      automatically after an initialization failure, and initialization NEVER
 *      silently falls back to an ephemeral in-memory database.
 */
export async function getDb(options: DatabaseInitOptions = {}) {
  if (dbInstance) {
    return dbInstance;
  }

  const envMap = options.envMap ?? process.env;
  const isProduction = envMap.NODE_ENV === 'production';
  const rawDatabaseUrl = (envMap.DATABASE_URL || '').trim();
  const hasConfiguredDatabaseUrl = !isPlaceholderDatabaseUrl(rawDatabaseUrl);
  const poolFactory = options.createPgPool ?? ((cfg: PoolConfig) => new Pool(cfg));
  const pgliteFactory = options.createPglite ?? ((dir: string) => new PGlite(dir));

  if (isProduction) {
    if (hasConfiguredDatabaseUrl) {
      if (!isValidPostgresUrl(rawDatabaseUrl)) {
        throw new DatabaseInitializationError(
          'INVALID_DATABASE_URL',
          'Invalid DATABASE_URL configured in production. Expected a valid postgres:// or postgresql:// connection URL.',
          'Set DATABASE_URL to a valid PostgreSQL connection string and restart the server.'
        );
      }

      const poolConfig = buildPgPoolConfig(rawDatabaseUrl, envMap);

      let pool: Pool | null = null;
      try {
        console.log('Connecting to PostgreSQL via DATABASE_URL (production mode)...');
        pool = poolFactory(poolConfig);
        registerPoolErrorListener(pool, options.onPoolErrorLog);

        const testClient = await pool.connect();
        try {
          await testClient.query('SELECT 1');
        } finally {
          testClient.release();
        }

        console.log('Successfully connected to PostgreSQL via DATABASE_URL.');
        pgPoolInstance = pool;
        activeBackend = 'postgres';
        dbInstance = drizzleNodePg(pgPoolInstance, { schema });
        return dbInstance;
      } catch (err) {
        const poolToClose = pool;
        pool = null;
        pgPoolInstance = null;
        dbInstance = null;
        activeBackend = null;

        let safeCleanupErr: string | undefined;
        if (poolToClose) {
          try {
            await poolToClose.end();
          } catch (cleanupErr) {
            safeCleanupErr = sanitizeDatabaseErrorMessage(cleanupErr);
            reportInitCleanupError(
              `[Database Init Cleanup] Failed to close partially initialized PostgreSQL pool: ${safeCleanupErr}`,
              options.onInitCleanupErrorLog
            );
          }
        }

        const safeErr = sanitizeDatabaseErrorMessage(err);
        const cleanupSuffix = safeCleanupErr
          ? ` Cleanup of the partially initialized PostgreSQL pool also failed (${safeCleanupErr}).`
          : '';
        throw new DatabaseInitializationError(
          'PRODUCTION_POSTGRES_CONNECTION_FAILED',
          `Failed to connect to PostgreSQL in production (${safeErr}). Refusing to fall back to embedded PGlite.${cleanupSuffix}`,
          'Verify PostgreSQL availability, network connectivity, SSL settings, and DATABASE_URL credentials before restarting.',
          { cause: err, cleanupError: safeCleanupErr }
        );
      }
    }

    if (envMap.ALLOW_EMBEDDED_DB_IN_PRODUCTION !== 'true') {
      throw new DatabaseInitializationError(
        'PRODUCTION_DATABASE_REQUIRED',
        'DATABASE_URL is required when NODE_ENV=production. Silent fallback to embedded PGlite is disabled in production.',
        'Configure DATABASE_URL with a PostgreSQL connection string (or explicitly set ALLOW_EMBEDDED_DB_IN_PRODUCTION=true only for single-node embedded deployments).'
      );
    }
  } else if (isValidPostgresUrl(rawDatabaseUrl)) {
    const poolConfig = buildPgPoolConfig(rawDatabaseUrl, envMap);

    let pool: Pool | null = null;
    try {
      console.log('Attempting connection to PostgreSQL via DATABASE_URL...');
      pool = poolFactory(poolConfig);
      registerPoolErrorListener(pool, options.onPoolErrorLog);

      const testClient = await pool.connect();
      try {
        await testClient.query('SELECT 1');
      } finally {
        testClient.release();
      }

      console.log('Successfully connected to remote PostgreSQL via DATABASE_URL.');
      pgPoolInstance = pool;
      activeBackend = 'postgres';
      dbInstance = drizzleNodePg(pgPoolInstance, { schema });
      return dbInstance;
    } catch (err) {
      const poolToClose = pool;
      pool = null;
      pgPoolInstance = null;
      dbInstance = null;
      activeBackend = null;

      if (poolToClose) {
        try {
          await poolToClose.end();
        } catch (cleanupErr) {
          const safeCleanupErr = sanitizeDatabaseErrorMessage(cleanupErr);
          reportInitCleanupError(
            `[Database Init Cleanup] Failed to close partially initialized development PostgreSQL pool: ${safeCleanupErr}`,
            options.onInitCleanupErrorLog
          );
        }
      }
      console.warn(
        `Failed to connect to PostgreSQL in development (${sanitizeDatabaseErrorMessage(err)}). Falling back to persistent local PGlite.`
      );
    }
  }

  // Local embedded PostgreSQL (PGlite) with strict non-destructive data protection
  if (!pgliteInstance) {
    const dataDir = path.resolve(
      options.dataDir || envMap.PGLITE_DATA_DIR || path.join(process.cwd(), 'data', 'pgdata')
    );

    let localPglite: PGlite | null = null;
    try {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      } else {
        // Remove only a stale PostgreSQL PID lock file if present; never delete data files.
        const pidFile = path.join(dataDir, 'postmaster.pid');
        if (fs.existsSync(pidFile)) {
          try {
            fs.unlinkSync(pidFile);
          } catch {
            // Non-fatal: let PGlite report any lock/permission failure clearly.
          }
        }
      }

      console.log(`Initializing Local PostgreSQL (PGlite) at ${dataDir}...`);
      localPglite = pgliteFactory(dataDir);
      await localPglite.waitReady;
      pgliteInstance = localPglite;
      activeBackend = 'pglite';
      dbInstance = drizzlePglite(pgliteInstance, { schema });
    } catch (fsErr) {
      const pgliteToClose = localPglite ?? pgliteInstance;
      localPglite = null;
      pgliteInstance = null;
      dbInstance = null;
      activeBackend = null;

      let safeCleanupErr: string | undefined;
      if (pgliteToClose) {
        try {
          await pgliteToClose.close();
        } catch (cleanupErr) {
          safeCleanupErr = sanitizeDatabaseErrorMessage(cleanupErr);
          reportInitCleanupError(
            `[Database Init Cleanup] Failed to close partially initialized PGlite instance: ${safeCleanupErr}`,
            options.onInitCleanupErrorLog
          );
        }
      }

      const safeErr = sanitizeDatabaseErrorMessage(fsErr);
      const cleanupSuffix = safeCleanupErr
        ? ` Cleanup of the partially initialized PGlite instance also failed (${safeCleanupErr}).`
        : '';
      const guidance =
        `Existing database files at "${dataDir}" were preserved untouched and were NOT deleted. ` +
        `Recovery steps: (1) Create a full backup copy of "${dataDir}" immediately. ` +
        `(2) Ensure no other server process is using the directory and verify filesystem permissions/disk space. ` +
        `(3) If the directory is confirmed corrupted, restore from your backup or explicitly move/replace "${dataDir}" manually before restarting.`;

      throw new DatabaseInitializationError(
        'PGLITE_INIT_FAILED',
        `Failed to initialize local PGlite database at "${dataDir}": ${safeErr}.${cleanupSuffix} ${guidance}`,
        guidance,
        { cause: fsErr, cleanupError: safeCleanupErr }
      );
    }
  } else {
    await pgliteInstance.waitReady;
  }

  return dbInstance;
}

/**
 * Explicit startup database initializer that ensures the database connection
 * is established and responds to a live probe query (`SELECT 1`).
 */
export async function initDb(options: DatabaseInitOptions = {}): Promise<void> {
  await getDb(options);
  const client = await getRawPgClient();
  await client.query('SELECT 1');
}

/**
 * Closes all supplied database handles, continuing through every resource even if an
 * earlier close fails. Propagates the original error if one cleanup fails, or a
 * sanitized AggregateError if multiple cleanups fail.
 */
export async function closeDatabaseResources(resources: {
  pool?: Pick<Pool, 'end'> | null;
  pglite?: Pick<PGlite, 'close'> | null;
}): Promise<void> {
  const closeErrors: unknown[] = [];

  if (resources.pool) {
    try {
      await resources.pool.end();
    } catch (poolErr) {
      closeErrors.push(poolErr);
    }
  }

  if (resources.pglite) {
    try {
      await resources.pglite.close();
    } catch (pgliteErr) {
      closeErrors.push(pgliteErr);
    }
  }

  if (closeErrors.length === 1) {
    throw closeErrors[0];
  }

  if (closeErrors.length > 1) {
    const sanitizedSummary = closeErrors
      .map((err) => sanitizeDatabaseErrorMessage(err))
      .join('; ');
    throw new AggregateError(
      closeErrors,
      `Multiple database cleanup failures occurred: ${sanitizedSummary}`
    );
  }
}

export async function closeDb(): Promise<void> {
  if (closeDbPromise) {
    return await closeDbPromise;
  }

  if (inFlightHealthProbe) {
    inFlightHealthProbe.timedOut = true;
    inFlightHealthProbe = null;
  }

  if (!pgPoolInstance && !pgliteInstance && !dbInstance && !activeBackend) {
    return;
  }

  const poolToClose = pgPoolInstance;
  const pgliteToClose = pgliteInstance;
  pgPoolInstance = null;
  pgliteInstance = null;
  dbInstance = null;
  activeBackend = null;

  closeDbPromise = (async () => {
    try {
      await closeDatabaseResources({
        pool: poolToClose,
        pglite: pgliteToClose,
      });
    } finally {
      closeDbPromise = null;
    }
  })();

  return await closeDbPromise;
}

function detachClientErrorListener(client: any, listener: (err: unknown) => void): void {
  if (!client) {
    return;
  }
  if (typeof client.removeListener === 'function') {
    client.removeListener('error', listener);
  } else if (typeof client.off === 'function') {
    client.off('error', listener);
  }
}

/**
 * Executes a lightweight live database connectivity check (`SELECT 1`) with a strictly
 * bounded timeout and single-flight concurrency protection.
 *
 * Resource safety guarantees:
 * - At most one health probe query is in-flight per active database backend at any time;
 *   repeated or concurrent timed-out probes never pile up unbounded pool queries.
 * - On PostgreSQL, checks out a single PoolClient, releases it cleanly when healthy
 *   (never destroying healthy shared pool connections), and destroys ONLY a hung/broken
 *   client (`release(true)`) if the active `SELECT 1` query times out or errors.
 * - A timed-out or failed probe can never resolve `true`.
 * - Preserves PGlite behavior cleanly.
 * - Never throws and never exposes credentials or raw internal database error details.
 */
export async function pingDatabase(
  timeoutMs: number = parseDatabaseOperationalConfig(process.env).healthCheckTimeoutMillis
): Promise<boolean> {
  if (!isDatabaseConnected()) {
    return false;
  }

  const currentBackend = pgPoolInstance ?? pgliteInstance;
  if (!currentBackend) {
    return false;
  }

  const effectiveTimeoutMs = Math.max(50, Math.floor(timeoutMs));

  // Single-flight protection: coalesce concurrent health checks onto the active probe and
  // prevent repeated timed-out probes from queueing unbounded queries on the pool.
  if (inFlightHealthProbe && inFlightHealthProbe.backend === currentBackend) {
    const existing = inFlightHealthProbe;
    if (existing.timedOut) {
      return false;
    }

    let callerTimer: ReturnType<typeof setTimeout> | null = null;
    const callerTimeoutPromise = new Promise<boolean>((resolve) => {
      callerTimer = setTimeout(() => resolve(false), effectiveTimeoutMs);
    });

    try {
      const ok = await Promise.race([existing.probePromise, callerTimeoutPromise]);
      return Boolean(ok && !existing.timedOut);
    } finally {
      if (callerTimer) {
        clearTimeout(callerTimer);
      }
    }
  }

  const isPgPool = Boolean(pgPoolInstance && currentBackend === pgPoolInstance);
  let dedicatedClient: any = null;
  let clientReleased = false;
  let clientBroken = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onClientError = () => {
    clientBroken = true;
  };

  const releaseClient = (destroy: boolean) => {
    if (!dedicatedClient || clientReleased) {
      return;
    }
    clientReleased = true;
    detachClientErrorListener(dedicatedClient, onClientError);
    try {
      dedicatedClient.release(destroy ? true : undefined);
    } catch {
      // Never throw during health-probe cleanup
    }
  };

  let resolveProbe!: (ok: boolean) => void;
  let probeResolved = false;
  const finishProbe = (ok: boolean) => {
    if (probeResolved) {
      return;
    }
    probeResolved = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    resolveProbe(Boolean(ok && !entry.timedOut));
  };

  const entry: InFlightHealthProbe = {
    backend: currentBackend,
    timedOut: false,
    probePromise: new Promise<boolean>((resolve) => {
      resolveProbe = resolve;
    }),
  };

  inFlightHealthProbe = entry;

  timer = setTimeout(() => {
    entry.timedOut = true;
    // If a PostgreSQL client is currently checked out running a hung SELECT 1,
    // destroy ONLY that hung client so the pool slot is reclaimed and the query stops.
    if (dedicatedClient && !clientReleased) {
      releaseClient(true);
    }
    finishProbe(false);
  }, effectiveTimeoutMs);

  const settlePromise: Promise<boolean> = (async () => {
    try {
      if (isPgPool && typeof (currentBackend as Pool).connect === 'function') {
        const pool = currentBackend as Pool;
        dedicatedClient = await pool.connect();

        // If the timeout already fired while waiting on pool.connect(), return this late
        // client cleanly without running SELECT 1 and without destroying a healthy connection.
        if (entry.timedOut) {
          releaseClient(false);
          return false;
        }

        if (typeof dedicatedClient.on === 'function') {
          dedicatedClient.on('error', onClientError);
        }

        await dedicatedClient.query('SELECT 1');

        if (entry.timedOut || clientBroken) {
          releaseClient(true);
          return false;
        }

        // Healthy query completed within timeout: return healthy connection cleanly to pool.
        releaseClient(false);
        return true;
      }

      // PGlite path (or fallback pool without explicit connect)
      await (currentBackend as any).query('SELECT 1');
      return !entry.timedOut;
    } catch {
      releaseClient(true);
      return false;
    } finally {
      if (inFlightHealthProbe === entry) {
        inFlightHealthProbe = null;
      }
    }
  })();

  // Settle caller promise if underlying probe finishes before timeout; swallow late rejections
  settlePromise.then(
    (ok) => finishProbe(ok),
    () => finishProbe(false)
  );

  return await entry.probePromise;
}

/**
 * Executes a migration callback under a PostgreSQL session-level advisory lock using a
 * single dedicated checked-out PoolClient for lock acquisition, all migration SQL, and
 * guaranteed lock release in `finally`.
 *
 * - PostgreSQL path: acquires `pg_try_advisory_lock(classId, objId)` within a bounded
 *   timeout, runs `callback(dedicatedClient)`, re-checks connection health after callback
 *   completion, validates `pg_advisory_unlock` returns `true` on the same connection, and
 *   destroys the client (`release(true)`) if connection loss or unlock failure occurs so
 *   no poisoned or still-locked session can ever return to the pool.
 * - PGlite path: bypasses PostgreSQL advisory-lock SQL completely and runs `callback`
 *   against the PGlite client directly.
 */
export async function withPostgresMigrationLock<T>(
  callback: (client: RawSqlClient) => Promise<T>,
  options: MigrationLockOptions = {}
): Promise<T> {
  await getDb();

  // PGlite path: never execute PostgreSQL multi-instance advisory-lock SQL against PGlite
  if (!pgPoolInstance) {
    if (!pgliteInstance) {
      throw new DatabaseInitializationError('DATABASE_NOT_INITIALIZED', 'Database not initialized');
    }
    const pgliteClient: RawSqlClient = {
      query: async (sqlText: string, params: any[] = []) => {
        const res = await pgliteInstance!.query(sqlText, params);
        return { rows: res.rows };
      },
      exec: async (sqlText: string) => {
        await pgliteInstance!.exec(sqlText);
      },
    };
    return await callback(pgliteClient);
  }

  const configuredLockTimeout = parseDatabaseOperationalConfig(process.env).migrationLockTimeoutMillis;
  const lockTimeoutMs = Math.max(50, Math.floor(options.lockTimeoutMs ?? configuredLockTimeout));
  const pollIntervalMs = Math.max(10, Math.floor(options.pollIntervalMs ?? 100));
  const logFn = options.onLockLog ?? ((msg: string) => console.error(msg));
  const { classId, objId } = POSTGRES_MIGRATION_ADVISORY_LOCK_KEY;

  let dedicatedClient: any;
  try {
    dedicatedClient = await pgPoolInstance.connect();
  } catch (connectErr) {
    throw new DatabaseInitializationError(
      'MIGRATION_LOCK_CONNECTION_FAILED',
      `Failed to acquire dedicated PostgreSQL connection for migration lock (${sanitizeDatabaseErrorMessage(connectErr)}).`
    );
  }

  let lockAcquired = false;
  let clientBroken = false;
  let unlockUnsuccessful = false;
  let callbackFailed = false;
  let callbackResult!: T;

  const onClientError = (err: unknown) => {
    clientBroken = true;
    try {
      logFn(
        `[PostgreSQL Migration Lock] Connection error on dedicated migration client: ${sanitizeDatabaseErrorMessage(err)}`
      );
    } catch {
      // Never throw from client error listener
    }
  };

  if (typeof dedicatedClient.on === 'function') {
    dedicatedClient.on('error', onClientError);
  }

  try {
    const deadline = Date.now() + lockTimeoutMs;

    while (!lockAcquired) {
      if (clientBroken) {
        throw new DatabaseInitializationError(
          'MIGRATION_LOCK_CONNECTION_FAILED',
          'Dedicated PostgreSQL connection was lost while acquiring the migration advisory lock.'
        );
      }

      let lockRes: { rows?: Array<{ locked?: boolean }> };
      try {
        lockRes = await dedicatedClient.query(
          'SELECT pg_try_advisory_lock($1::integer, $2::integer) AS locked',
          [classId, objId]
        );
      } catch (lockErr) {
        clientBroken = true;
        throw new DatabaseInitializationError(
          'MIGRATION_LOCK_CONNECTION_FAILED',
          `Failed while acquiring PostgreSQL migration advisory lock (${sanitizeDatabaseErrorMessage(lockErr)}).`
        );
      }

      if (Boolean(lockRes?.rows?.[0]?.locked)) {
        lockAcquired = true;
        break;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new DatabaseInitializationError(
          'MIGRATION_LOCK_TIMEOUT',
          `Timed out after ${lockTimeoutMs}ms waiting to acquire PostgreSQL migration advisory lock (${classId}, ${objId}). Another instance may still be running migrations.`
        );
      }

      await new Promise((resolve) => {
        setTimeout(resolve, Math.min(pollIntervalMs, remainingMs));
      });
    }

    const lockedClient: RawSqlClient = {
      query: async (sqlText: string, params: any[] = []) => {
        if (clientBroken) {
          throw new DatabaseInitializationError(
            'MIGRATION_LOCK_CONNECTION_FAILED',
            'Dedicated PostgreSQL connection was lost while holding the migration advisory lock.'
          );
        }
        const res = await dedicatedClient.query(sqlText, params);
        return { rows: res.rows };
      },
      exec: async (sqlText: string) => {
        if (clientBroken) {
          throw new DatabaseInitializationError(
            'MIGRATION_LOCK_CONNECTION_FAILED',
            'Dedicated PostgreSQL connection was lost while holding the migration advisory lock.'
          );
        }
        await dedicatedClient.query(sqlText);
      },
    };

    try {
      callbackResult = await callback(lockedClient);
    } catch (callbackErr) {
      callbackFailed = true;
      throw callbackErr;
    }

    // Re-check connection state after callback completion so async connection errors
    // emitted after the callback's final SQL can never return a successful result.
    if (clientBroken) {
      throw new DatabaseInitializationError(
        'MIGRATION_LOCK_CONNECTION_FAILED',
        'Dedicated PostgreSQL connection was lost before migration advisory lock cleanup completed.'
      );
    }
  } finally {
    if (lockAcquired && !clientBroken) {
      try {
        const unlockRes = await dedicatedClient.query(
          'SELECT pg_advisory_unlock($1::integer, $2::integer) AS unlocked',
          [classId, objId]
        );
        const unlocked = Boolean(unlockRes?.rows?.[0]?.unlocked);
        if (!unlocked) {
          unlockUnsuccessful = true;
          try {
            logFn(
              `[PostgreSQL Migration Lock] pg_advisory_unlock(${classId}, ${objId}) returned false; treating cleanup as unsuccessful and destroying dedicated client.`
            );
          } catch {
            // ignore
          }
        }
      } catch (unlockErr) {
        unlockUnsuccessful = true;
        try {
          logFn(
            `[PostgreSQL Migration Lock] Failed to unlock advisory lock cleanly; destroying dedicated client (${sanitizeDatabaseErrorMessage(unlockErr)}).`
          );
        } catch {
          // ignore
        }
      }
    }

    detachClientErrorListener(dedicatedClient, onClientError);

    const mustDestroyClient = clientBroken || unlockUnsuccessful;
    try {
      // Passing `true` destroys a broken or potentially-locked connection instead of returning it to the pool
      dedicatedClient.release(mustDestroyClient ? true : undefined);
    } catch {
      // ignore release errors during cleanup
    }
  }

  // Re-check after cleanup: if an async connection error fired during unlock before cleanup completed,
  // never return a successful migration result.
  if (!callbackFailed && clientBroken) {
    throw new DatabaseInitializationError(
      'MIGRATION_LOCK_CONNECTION_FAILED',
      'Dedicated PostgreSQL connection was lost before migration advisory lock cleanup completed.'
    );
  }

  return callbackResult;
}

export async function getRawPgClient() {
  await getDb();
  if (pgPoolInstance) {
    return {
      query: async (sqlText: string, params: any[] = []) => {
        const res = await pgPoolInstance!.query(sqlText, params);
        return { rows: res.rows };
      },
      exec: async (sqlText: string) => {
        await pgPoolInstance!.query(sqlText);
      },
    };
  } else if (pgliteInstance) {
    return {
      query: async (sqlText: string, params: any[] = []) => {
        const res = await pgliteInstance!.query(sqlText, params);
        return { rows: res.rows };
      },
      exec: async (sqlText: string) => {
        await pgliteInstance!.exec(sqlText);
      },
    };
  }
  throw new DatabaseInitializationError('DATABASE_NOT_INITIALIZED', 'Database not initialized');
}

export async function executeTransaction<T>(
  callback: (client: { query: (sqlText: string, params?: any[]) => Promise<{ rows: any[] }>; exec: (sqlText: string) => Promise<void> }) => Promise<T>
): Promise<T> {
  await getDb();
  if (pgPoolInstance) {
    const client = await pgPoolInstance.connect();
    try {
      await client.query('BEGIN');
      const txClient = {
        query: async (sqlText: string, params: any[] = []) => {
          const res = await client.query(sqlText, params);
          return { rows: res.rows };
        },
        exec: async (sqlText: string) => {
          await client.query(sqlText);
        },
      };
      const result = await callback(txClient);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } else if (pgliteInstance) {
    if (typeof (pgliteInstance as any).transaction === 'function') {
      return await (pgliteInstance as any).transaction(async (tx: any) => {
        const txClient = {
          query: async (sqlText: string, params: any[] = []) => {
            const res = await tx.query(sqlText, params);
            return { rows: res.rows };
          },
          exec: async (sqlText: string) => {
            await tx.exec(sqlText);
          },
        };
        return await callback(txClient);
      });
    } else {
      try {
        await pgliteInstance.exec('BEGIN');
        const txClient = {
          query: async (sqlText: string, params: any[] = []) => {
            const res = await pgliteInstance!.query(sqlText, params);
            return { rows: res.rows };
          },
          exec: async (sqlText: string) => {
            await pgliteInstance!.exec(sqlText);
          },
        };
        const result = await callback(txClient);
        await pgliteInstance.exec('COMMIT');
        return result;
      } catch (error) {
        await pgliteInstance.exec('ROLLBACK').catch(() => {});
        throw error;
      }
    }
  }
  throw new DatabaseInitializationError('DATABASE_NOT_INITIALIZED', 'Database not initialized');
}
