import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

let pgliteInstance: PGlite | null = null;
let pgPoolInstance: Pool | null = null;
let dbInstance: any = null;

function isValidPostgresUrl(url?: string): boolean {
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
  return trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://');
}

export async function getDb() {
  if (dbInstance) {
    return dbInstance;
  }

  const databaseUrl = process.env.DATABASE_URL;

  if (isValidPostgresUrl(databaseUrl)) {
    try {
      console.log('Attempting connection to PostgreSQL via DATABASE_URL...');
      const pool = new Pool({
        connectionString: databaseUrl,
        max: 10,
        connectionTimeoutMillis: 3000,
      });

      // Probe connection to ensure database is reachable
      const testClient = await pool.connect();
      testClient.release();
      console.log('Successfully connected to remote PostgreSQL via DATABASE_URL.');
      pgPoolInstance = pool;
      dbInstance = drizzleNodePg(pgPoolInstance, { schema });
      return dbInstance;
    } catch (err) {
      console.warn('Failed to connect to remote DATABASE_URL, falling back to Local PGlite:', err);
      if (pgPoolInstance) {
        await pgPoolInstance.end().catch(() => {});
        pgPoolInstance = null;
      }
    }
  }

  // Local embedded PostgreSQL (PGlite)
  if (!pgliteInstance) {
    const dataDir = path.resolve(process.cwd(), 'data', 'pgdata');
    try {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      } else {
        const pidFile = path.join(dataDir, 'postmaster.pid');
        if (fs.existsSync(pidFile)) {
          try {
            fs.unlinkSync(pidFile);
          } catch {
            // ignore
          }
        }
      }
      console.log(`Initializing Local PostgreSQL (PGlite) at ${dataDir}...`);
      pgliteInstance = new PGlite(dataDir);
      await pgliteInstance.waitReady;
      dbInstance = drizzlePglite(pgliteInstance, { schema });
    } catch (fsErr) {
      console.warn('Failed to initialize PGlite with existing dataDir, attempting auto-repair by recreating dataDir:', fsErr);
      if (pgliteInstance) {
        await pgliteInstance.close().catch(() => {});
        pgliteInstance = null;
      }
      try {
        if (fs.existsSync(dataDir)) {
          fs.rmSync(dataDir, { recursive: true, force: true });
        }
        fs.mkdirSync(dataDir, { recursive: true });
        console.log(`Re-initializing clean Local PostgreSQL (PGlite) at ${dataDir}...`);
        pgliteInstance = new PGlite(dataDir);
        await pgliteInstance.waitReady;
        dbInstance = drizzlePglite(pgliteInstance, { schema });
      } catch (recoveryErr) {
        console.warn('Failed to auto-repair PGlite with clean dataDir, falling back to in-memory:', recoveryErr);
        if (pgliteInstance) {
          await pgliteInstance.close().catch(() => {});
          pgliteInstance = null;
        }
        pgliteInstance = new PGlite();
        await pgliteInstance.waitReady;
        dbInstance = drizzlePglite(pgliteInstance, { schema });
      }
    }
  } else {
    await pgliteInstance.waitReady;
  }

  return dbInstance;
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
  throw new Error('Database not initialized');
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
  throw new Error('Database not initialized');
}

