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
  parseDatabasePoolConfig,
  parseDatabaseSslConfig,
} from '../config/env.ts';

let pgliteInstance: PGlite | null = null;
let pgPoolInstance: Pool | null = null;
let dbInstance: any = null;
let activeBackend: 'postgres' | 'pglite' | null = null;

export type DatabaseErrorCode =
  | 'INVALID_DATABASE_URL'
  | 'PRODUCTION_DATABASE_REQUIRED'
  | 'PRODUCTION_POSTGRES_CONNECTION_FAILED'
  | 'PGLITE_INIT_FAILED'
  | 'DATABASE_NOT_INITIALIZED';

export class DatabaseInitializationError extends Error {
  public readonly code: DatabaseErrorCode;
  public readonly recoveryGuidance?: string;

  constructor(code: DatabaseErrorCode, message: string, recoveryGuidance?: string) {
    super(message);
    this.name = 'DatabaseInitializationError';
    this.code = code;
    this.recoveryGuidance = recoveryGuidance;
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
        if (pool) {
          await pool.end().catch(() => {});
        }
        pgPoolInstance = null;
        dbInstance = null;
        activeBackend = null;
        const safeErr = sanitizeDatabaseErrorMessage(err);
        throw new DatabaseInitializationError(
          'PRODUCTION_POSTGRES_CONNECTION_FAILED',
          `Failed to connect to PostgreSQL in production (${safeErr}). Refusing to fall back to embedded PGlite.`,
          'Verify PostgreSQL availability, network connectivity, SSL settings, and DATABASE_URL credentials before restarting.'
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
      if (pool) {
        await pool.end().catch(() => {});
      }
      pgPoolInstance = null;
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
      const instance = pgliteFactory(dataDir);
      await instance.waitReady;
      pgliteInstance = instance;
      activeBackend = 'pglite';
      dbInstance = drizzlePglite(pgliteInstance, { schema });
    } catch (fsErr) {
      if (pgliteInstance) {
        await pgliteInstance.close().catch(() => {});
        pgliteInstance = null;
      }
      dbInstance = null;
      activeBackend = null;

      const safeErr = sanitizeDatabaseErrorMessage(fsErr);
      const guidance =
        `Existing database files at "${dataDir}" were preserved untouched and were NOT deleted. ` +
        `Recovery steps: (1) Create a full backup copy of "${dataDir}" immediately. ` +
        `(2) Ensure no other server process is using the directory and verify filesystem permissions/disk space. ` +
        `(3) If the directory is confirmed corrupted, restore from your backup or explicitly move/replace "${dataDir}" manually before restarting.`;

      throw new DatabaseInitializationError(
        'PGLITE_INIT_FAILED',
        `Failed to initialize local PGlite database at "${dataDir}": ${safeErr}. ${guidance}`,
        guidance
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

export async function closeDb() {
  if (pgPoolInstance) {
    await pgPoolInstance.end().catch(() => {});
    pgPoolInstance = null;
  }
  if (pgliteInstance) {
    await pgliteInstance.close().catch(() => {});
    pgliteInstance = null;
  }
  dbInstance = null;
  activeBackend = null;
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
