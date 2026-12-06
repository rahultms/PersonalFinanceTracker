import crypto from 'crypto';
import path from 'path';
import {
  isStrongDemoSeedSecret,
  isStrongDemoUserPassword,
  isUnsetEnvPlaceholder,
} from '../config/env.ts';
import { constantTimeEqualSecret } from './auth.ts';

export const PRIMARY_DEMO_EMAIL = 'demo@financetracker.dev';
export const INVESTMENT_DEMO_EMAIL = 'demo@example.local';

export const ALLOWED_DEMO_EMAILS: ReadonlySet<string> = new Set([
  PRIMARY_DEMO_EMAIL,
  INVESTMENT_DEMO_EMAIL,
]);

export type DemoEnvironmentMode = 'development' | 'test' | 'production' | 'invalid';

export type DemoSeedGuardErrorCode =
  | 'PROD_BLOCKED'
  | 'INVALID_ENV'
  | 'UNAUTHORIZED'
  | 'CONFIRMATION_REQUIRED'
  | 'INVALID_DEMO_EMAIL'
  | 'HTTP_FAILED'
  | 'INVALID_SERVER_URL';

export class DemoSeedGuardError extends Error {
  public readonly code: DemoSeedGuardErrorCode;
  public readonly statusCode: number;

  constructor(code: DemoSeedGuardErrorCode, message: string, statusCode = 403) {
    super(message);
    this.name = 'DemoSeedGuardError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface DemoEnvironmentClassification {
  mode: DemoEnvironmentMode;
  normalizedNodeEnv: string;
  reason?: string;
}

/**
 * Process-scoped ephemeral demo password generated strictly at runtime for
 * local development/test convenience when DEMO_USER_PASSWORD is not explicitly set.
 * Never hardcoded, never persisted to disk, and never used in production.
 */
let ephemeralDevDemoPassword: string | null = null;

export function resetEphemeralDemoPasswordForTests(): void {
  ephemeralDevDemoPassword = null;
}

/**
 * Classifies NODE_ENV with strict fail-closed semantics for demo seed/reset operations.
 * Only explicit "development" or "test" are treated as non-production.
 * "production" / "prod" are classified as production.
 * Missing, empty, placeholder, or unrecognized values (e.g. "staging", "preview", "qa")
 * are classified as "invalid" and fail closed.
 */
export function classifyDemoEnvironment(
  envMap: NodeJS.ProcessEnv = process.env
): DemoEnvironmentClassification {
  const raw = envMap.NODE_ENV;
  if (isUnsetEnvPlaceholder(raw, 'NODE_ENV')) {
    return {
      mode: 'invalid',
      normalizedNodeEnv: '',
      reason:
        'NODE_ENV is missing or unset. Demo seed/reset operations fail closed unless NODE_ENV is explicitly configured.',
    };
  }

  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'development') {
    return { mode: 'development', normalizedNodeEnv: 'development' };
  }
  if (normalized === 'test') {
    return { mode: 'test', normalizedNodeEnv: 'test' };
  }
  if (normalized === 'production' || normalized === 'prod') {
    return { mode: 'production', normalizedNodeEnv: normalized };
  }

  return {
    mode: 'invalid',
    normalizedNodeEnv: normalized,
    reason: `Unrecognized NODE_ENV "${normalized}". Demo seed/reset operations fail closed for unknown environments.`,
  };
}

/**
 * Ensures demo seed/reset operations can only ever target explicitly allowlisted
 * demo accounts and can never touch real/non-demo user records.
 */
export function assertAllowedDemoEmail(email: string): string {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized || !ALLOWED_DEMO_EMAILS.has(normalized)) {
    throw new DemoSeedGuardError(
      'INVALID_DEMO_EMAIL',
      'Refusing demo seed/reset operation: target account is not an allowlisted demo account.',
      403
    );
  }
  return normalized;
}

/**
 * Strict CLI production guard:
 * CLI seed/reset entry points are unconditionally blocked in production (even if
 * ENABLE_DEMO_SEED=true) and fail closed whenever NODE_ENV is missing or unrecognized.
 */
export function assertCliDemoAllowed(
  operation: string,
  envMap: NodeJS.ProcessEnv = process.env
): 'development' | 'test' {
  const classification = classifyDemoEnvironment(envMap);

  if (classification.mode === 'production') {
    throw new DemoSeedGuardError(
      'PROD_BLOCKED',
      `Refusing to execute CLI "${operation}" in production. Demo seed/reset CLI scripts are strictly restricted to development and test environments.`,
      403
    );
  }

  if (classification.mode !== 'development' && classification.mode !== 'test') {
    throw new DemoSeedGuardError(
      'INVALID_ENV',
      `Refusing to execute CLI "${operation}": ${classification.reason || 'NODE_ENV must be explicitly set to "development" or "test".'}`,
      403
    );
  }

  return classification.mode;
}

/**
 * Requires explicit operator confirmation before executing destructive CLI demo reset.
 * Accepts either `--confirm-reset` / `--confirm` CLI flag or strict `CONFIRM_DEMO_RESET=true`.
 */
export function assertCliResetConfirmed(
  argv: readonly string[] = process.argv,
  envMap: NodeJS.ProcessEnv = process.env
): void {
  const hasConfirmFlag = argv.some((arg) => arg === '--confirm-reset' || arg === '--confirm');
  const hasConfirmEnv = envMap.CONFIRM_DEMO_RESET === 'true';

  if (!hasConfirmFlag && !hasConfirmEnv) {
    throw new DemoSeedGuardError(
      'CONFIRMATION_REQUIRED',
      'Refusing destructive demo reset without explicit confirmation. Pass --confirm-reset (or --confirm) or set CONFIRM_DEMO_RESET=true.',
      400
    );
  }
}

/**
 * Validates whether programmatic or API demo seed/reset operations are permitted
 * under the current environment configuration. Fails closed on missing/invalid
 * NODE_ENV, missing ENABLE_DEMO_SEED=true in production, or missing/weak
 * production demo credentials/secrets.
 */
export function assertDemoOperationAllowed(
  envMap: NodeJS.ProcessEnv = process.env
): { mode: 'development' | 'test' | 'production' } {
  const classification = classifyDemoEnvironment(envMap);

  if (classification.mode === 'development' || classification.mode === 'test') {
    return { mode: classification.mode };
  }

  if (classification.mode === 'invalid') {
    throw new DemoSeedGuardError(
      'INVALID_ENV',
      'Demo seeding endpoints are disabled unless NODE_ENV is explicitly configured.',
      403
    );
  }

  // Production mode: require explicit opt-in + strong password + strong header secret
  if (envMap.ENABLE_DEMO_SEED !== 'true') {
    throw new DemoSeedGuardError(
      'PROD_BLOCKED',
      'Demo seeding endpoints are disabled in production.',
      403
    );
  }

  const demoPassword = isUnsetEnvPlaceholder(envMap.DEMO_USER_PASSWORD, 'DEMO_USER_PASSWORD')
    ? ''
    : String(envMap.DEMO_USER_PASSWORD).trim();
  if (!isStrongDemoUserPassword(demoPassword)) {
    throw new DemoSeedGuardError(
      'UNAUTHORIZED',
      'Production demo seeding requires a strong, non-default DEMO_USER_PASSWORD (minimum 12 characters).',
      403
    );
  }

  const demoSeedSecret = isUnsetEnvPlaceholder(envMap.DEMO_SEED_SECRET, 'DEMO_SEED_SECRET')
    ? ''
    : String(envMap.DEMO_SEED_SECRET).trim();
  if (!isStrongDemoSeedSecret(demoSeedSecret)) {
    throw new DemoSeedGuardError(
      'UNAUTHORIZED',
      'Production demo seeding requires a strong DEMO_SEED_SECRET (minimum 24 characters) to be configured.',
      403
    );
  }

  return { mode: 'production' };
}

/**
 * Validates the X-Demo-Seed-Secret request header in production using constant-time comparison.
 * Fails closed whenever NODE_ENV is invalid or production secret configuration is missing/weak.
 */
export function assertProductionDemoSeedSecretHeader(
  rawHeader: string | string[] | undefined,
  envMap: NodeJS.ProcessEnv = process.env
): void {
  const classification = classifyDemoEnvironment(envMap);
  if (classification.mode === 'development' || classification.mode === 'test') {
    return;
  }

  if (classification.mode !== 'production') {
    throw new DemoSeedGuardError(
      'INVALID_ENV',
      'Demo seeding endpoints are disabled unless NODE_ENV is explicitly configured.',
      403
    );
  }

  const configuredSecret = isUnsetEnvPlaceholder(envMap.DEMO_SEED_SECRET, 'DEMO_SEED_SECRET')
    ? ''
    : String(envMap.DEMO_SEED_SECRET).trim();
  if (!isStrongDemoSeedSecret(configuredSecret)) {
    throw new DemoSeedGuardError(
      'UNAUTHORIZED',
      'Production demo seeding requires a strong DEMO_SEED_SECRET (minimum 24 characters) to be configured.',
      403
    );
  }

  const providedSecret = typeof rawHeader === 'string' ? rawHeader.trim() : '';
  if (!providedSecret || !constantTimeEqualSecret(providedSecret, configuredSecret)) {
    throw new DemoSeedGuardError('UNAUTHORIZED', 'Unauthorized demo seed request.', 403);
  }
}

/**
 * Resolves the demo account password without any hardcoded credential fallback.
 * - Production: strictly requires ENABLE_DEMO_SEED=true and a strong DEMO_USER_PASSWORD.
 * - Invalid/missing NODE_ENV: fails closed.
 * - Development/test: uses configured DEMO_USER_PASSWORD when set, or lazily generates
 *   a process-scoped high-entropy random password in memory.
 */
export function resolveRuntimeDemoPassword(envMap: NodeJS.ProcessEnv = process.env): string {
  const classification = classifyDemoEnvironment(envMap);
  const envPassword = isUnsetEnvPlaceholder(envMap.DEMO_USER_PASSWORD, 'DEMO_USER_PASSWORD')
    ? ''
    : String(envMap.DEMO_USER_PASSWORD).trim();

  if (classification.mode === 'production') {
    if (envMap.ENABLE_DEMO_SEED !== 'true') {
      throw new DemoSeedGuardError(
        'PROD_BLOCKED',
        'Demo credentials are disabled in production.',
        403
      );
    }
    if (!isStrongDemoUserPassword(envPassword)) {
      throw new DemoSeedGuardError(
        'UNAUTHORIZED',
        'DEMO_USER_PASSWORD must be configured with a strong, non-default password (at least 12 characters) when ENABLE_DEMO_SEED=true in production.',
        403
      );
    }
    return envPassword;
  }

  if (classification.mode !== 'development' && classification.mode !== 'test') {
    throw new DemoSeedGuardError(
      'INVALID_ENV',
      'Demo credentials are unavailable unless NODE_ENV is explicitly configured.',
      403
    );
  }

  if (envPassword) {
    return envPassword;
  }

  if (!ephemeralDevDemoPassword) {
    ephemeralDevDemoPassword = `dev-${crypto.randomBytes(24).toString('base64url')}`;
  }
  return ephemeralDevDemoPassword;
}

const ALLOWED_LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Restricts optional CLI HTTP server targets strictly to local loopback http(s) origins
 * without credentials, preventing SSRF or accidental targeting of remote/production hosts.
 */
export function validateLocalDemoServerUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DemoSeedGuardError(
      'INVALID_SERVER_URL',
      'Invalid demo CLI server URL. Only local loopback http(s) URLs are permitted.',
      400
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DemoSeedGuardError(
      'INVALID_SERVER_URL',
      'Invalid demo CLI server URL scheme. Only http:// or https:// loopback URLs are permitted.',
      400
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new DemoSeedGuardError(
      'INVALID_SERVER_URL',
      'Demo CLI server URL must not contain embedded credentials.',
      400
    );
  }

  if (!ALLOWED_LOCAL_HTTP_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new DemoSeedGuardError(
      'INVALID_SERVER_URL',
      'Demo CLI HTTP mode only permits local loopback hosts (localhost, 127.0.0.1, ::1).',
      400
    );
  }

  return parsed.origin;
}

/**
 * Extracts optional `--server-url=<url>` CLI argument or `DEMO_CLI_SERVER_URL` env var.
 */
export function resolveCliServerUrl(
  argv: readonly string[] = process.argv,
  envMap: NodeJS.ProcessEnv = process.env
): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--server-url=')) {
      const value = arg.slice('--server-url='.length).trim();
      if (value) return value;
    } else if (arg === '--server-url' && i + 1 < argv.length) {
      const nextVal = argv[i + 1].trim();
      if (nextVal) return nextVal;
    }
  }

  if (!isUnsetEnvPlaceholder(envMap.DEMO_CLI_SERVER_URL, 'DEMO_CLI_SERVER_URL')) {
    return String(envMap.DEMO_CLI_SERVER_URL).trim();
  }

  return undefined;
}

/**
 * Checks whether the current Node process was launched directly against a specific
 * relative script path (safe under both tsx/ESM and esbuild CJS bundles).
 */
export function isDirectScriptExecution(
  expectedRelativePath: string,
  argv: readonly string[] = process.argv
): boolean {
  const entry = argv[1];
  if (!entry) return false;
  const resolvedEntry = path.resolve(entry);
  const normalizedSuffix = path.sep + expectedRelativePath.split('/').join(path.sep);
  return resolvedEntry.endsWith(normalizedSuffix);
}
