import { Request, Response, NextFunction } from 'express';

/**
 * In-memory fixed-window rate limiter with eviction-resistant bounded storage
 * and multi-layer composition.
 *
 * EVICTION & HIGH-CARDINALITY FLOOD PROTECTION (Phase 11B.1.2):
 * Naive FIFO eviction allows an attacker to flood `maxEntries` unique junk keys
 * to push an active target account's bucket out of memory and reset its counter.
 * To prevent this while preserving strictly bounded memory:
 *  - `protect-active` (default for security-critical auth & account-level buckets):
 *    Purges expired entries first. If the store is still at `maxEntries`, NEVER
 *    evicts any unexpired active bucket. Uncached overflow keys fail closed with
 *    HTTP 429 and `Retry-After` until existing windows expire, while already-tracked
 *    buckets remain intact and continue enforcing their limits.
 *  - `protect-elevated`:
 *    Purges expired entries first, then evicts only the oldest low-risk single-hit
 *    entry (`count <= 1`, not limited). Never evicts elevated (`count >= 2`) or
 *    rate-limited buckets; fails closed with HTTP 429 if all slots hold elevated
 *    or rate-limited entries.
 *
 * SINGLE-INSTANCE LIMITATION:
 * Counters live in Node.js process memory. This protects single-instance deployments
 * (including local/container previews) while bounding memory growth via `maxEntries`.
 * Distributed multi-instance rate limiting is NOT implemented here; horizontally scaled
 * multi-instance production deployments require a shared external store (e.g., Redis).
 */

export type RateLimitEvictionPolicy = 'protect-active' | 'protect-elevated';

export interface RateLimitOptions {
  name: string;
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
  evictionPolicy?: RateLimitEvictionPolicy;
  message?: string;
  /**
   * Returns the bucket key for this request, or `null` to skip this layer for the request
   * (e.g. email-level layer when request body contains no email).
   */
  keyGenerator?: (req: Request) => string | null;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface BucketEvaluation {
  limited: boolean;
  saturated: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  message: string;
}

const DEFAULT_MAX_ENTRIES = 10_000;
const activeStores = new Map<string, Map<string, RateLimitEntry>>();

// Periodically purge expired rate-limit entries without keeping Node alive
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const store of activeStores.values()) {
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
  }
}, 60_000);

if (typeof cleanupInterval.unref === 'function') {
  cleanupInterval.unref();
}

export function getClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(ip).trim().slice(0, 128);
}

function getNormalizedEmailFromBody(req: Request): string {
  if (typeof req.body?.email !== 'string') return '';
  return req.body.email.toLowerCase().trim().slice(0, 255);
}

function purgeExpiredEntries(store: Map<string, RateLimitEntry>, now: number): void {
  for (const [existingKey, existingEntry] of store.entries()) {
    if (existingEntry.resetAt <= now) {
      store.delete(existingKey);
    }
  }
}

function getSoonestResetAt(store: Map<string, RateLimitEntry>, fallbackResetAt: number): number {
  let soonest = fallbackResetAt;
  for (const entry of store.values()) {
    if (entry.resetAt < soonest) {
      soonest = entry.resetAt;
    }
  }
  return soonest;
}

/**
 * Attempts to free capacity for a new key without weakening protection on active/elevated buckets.
 * Returns `true` if space is available to insert the new key, or `false` if the store is saturated
 * with protected active entries (caller must fail closed with HTTP 429).
 */
function ensureCapacityForNewKey(
  store: Map<string, RateLimitEntry>,
  maxEntries: number,
  maxRequests: number,
  evictionPolicy: RateLimitEvictionPolicy,
  now: number
): boolean {
  if (store.size < maxEntries) return true;

  // Step 1: Always purge expired windows first
  purgeExpiredEntries(store, now);
  if (store.size < maxEntries) return true;

  // Step 2: Under `protect-active`, NEVER evict any unexpired active bucket
  if (evictionPolicy === 'protect-active') {
    return false;
  }

  // Step 3: Under `protect-elevated`, only evict oldest single-hit non-limited noise entries
  for (const [existingKey, existingEntry] of store.entries()) {
    if (existingEntry.count <= 1 && existingEntry.count < maxRequests) {
      store.delete(existingKey);
      if (store.size < maxEntries) return true;
    }
  }

  // All remaining slots hold elevated or rate-limited active buckets; refuse eviction (fail closed)
  return false;
}

function evaluateBucket(
  store: Map<string, RateLimitEntry>,
  options: RateLimitOptions,
  req: Request,
  now: number
): BucketEvaluation | null {
  const key = options.keyGenerator ? options.keyGenerator(req) : getClientIp(req);
  if (key === null || key === '') {
    return null;
  }

  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const evictionPolicy: RateLimitEvictionPolicy = options.evictionPolicy ?? 'protect-active';
  let entry = store.get(key);

  if (!entry || entry.resetAt <= now) {
    if (entry) {
      store.delete(key);
    }

    const hasCapacity = ensureCapacityForNewKey(
      store,
      maxEntries,
      options.maxRequests,
      evictionPolicy,
      now
    );

    if (!hasCapacity) {
      const resetAt = getSoonestResetAt(store, now + options.windowMs);
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
      return {
        limited: true,
        saturated: true,
        limit: options.maxRequests,
        remaining: 0,
        resetAt,
        retryAfterSeconds,
        message:
          options.message ||
          `Too many requests. Please try again in ${retryAfterSeconds} seconds.`,
      };
    }

    entry = { count: 0, resetAt: now + options.windowMs };
    store.set(key, entry);
  } else {
    // Refresh recency order for active tracked keys
    store.delete(key);
    store.set(key, entry);
  }

  entry.count += 1;
  const remaining = Math.max(0, options.maxRequests - entry.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

  return {
    limited: entry.count > options.maxRequests,
    saturated: false,
    limit: options.maxRequests,
    remaining,
    resetAt: entry.resetAt,
    retryAfterSeconds,
    message:
      options.message ||
      `Too many requests. Please try again in ${retryAfterSeconds} seconds.`,
  };
}

export function createRateLimiter(options: RateLimitOptions) {
  const store = new Map<string, RateLimitEntry>();
  activeStores.set(options.name, store);

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    const now = Date.now();
    const evaluation = evaluateBucket(store, options, req, now);
    if (!evaluation) {
      return next();
    }

    res.setHeader('X-RateLimit-Limit', String(evaluation.limit));
    res.setHeader('X-RateLimit-Remaining', String(evaluation.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(evaluation.resetAt / 1000)));

    if (evaluation.limited) {
      res.setHeader('Retry-After', String(evaluation.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: evaluation.message,
        retryAfterSeconds: evaluation.retryAfterSeconds,
      });
    }

    return next();
  };
}

/**
 * Evaluates multiple independent rate-limit buckets (e.g., per-IP, per-email, and per-IP+email)
 * so attackers cannot bypass limits by spraying across emails from one IP OR rotating IPs against one account.
 */
export function createCompositeRateLimiter(layers: RateLimitOptions[]) {
  const layerEntries = layers.map((options) => {
    const store = new Map<string, RateLimitEntry>();
    activeStores.set(options.name, store);
    return { options, store };
  });

  return function compositeRateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    const now = Date.now();
    const evaluations: BucketEvaluation[] = [];

    for (const { options, store } of layerEntries) {
      const evaluation = evaluateBucket(store, options, req, now);
      if (evaluation) {
        evaluations.push(evaluation);
        // If an earlier coarse layer (e.g. per-IP) already tripped, stop before polluting finer keys
        if (evaluation.limited) {
          break;
        }
      }
    }

    if (evaluations.length === 0) {
      return next();
    }

    const tripped = evaluations.find((ev) => ev.limited);
    if (tripped) {
      res.setHeader('X-RateLimit-Limit', String(tripped.limit));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(tripped.resetAt / 1000)));
      res.setHeader('Retry-After', String(tripped.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: tripped.message,
        retryAfterSeconds: tripped.retryAfterSeconds,
      });
    }

    // Report the tightest remaining quota among active layers
    const tightest = evaluations.reduce((min, cur) =>
      cur.remaining < min.remaining ? cur : min
    );
    res.setHeader('X-RateLimit-Limit', String(tightest.limit));
    res.setHeader('X-RateLimit-Remaining', String(tightest.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(tightest.resetAt / 1000)));

    return next();
  };
}

/**
 * Resets all in-memory rate limit buckets (intended for automated security tests).
 */
export function resetAllRateLimiters(): void {
  for (const store of activeStores.values()) {
    store.clear();
  }
}

/**
 * Exposes current in-memory bucket entry counts for diagnostics and automated bound verification.
 */
export function getRateLimiterStoreSize(name: string): number {
  return activeStores.get(name)?.size ?? 0;
}

export interface LoginRateLimiterConfig {
  prefix?: string;
  windowMs?: number;
  ipMaxRequests?: number;
  emailMaxRequests?: number;
  ipEmailMaxRequests?: number;
  ipMaxEntries?: number;
  emailMaxEntries?: number;
  ipEmailMaxEntries?: number;
}

/**
 * Factory for the multi-layer login rate limiter:
 * 1. IP-level limit (blocks password spraying across many emails from a single IP)
 * 2. Account/email-level limit (blocks distributed brute-force rotating IPs against one email;
 *    uses `protect-active` so high-cardinality floods cannot evict active target account buckets)
 * 3. IP+email limit (tight per-source protection for a single target)
 */
export function createLoginRateLimiter(config: LoginRateLimiterConfig = {}) {
  const prefix = config.prefix ?? 'auth-login';
  const windowMs = config.windowMs ?? 15 * 60 * 1000;

  return createCompositeRateLimiter([
    {
      name: `${prefix}-ip`,
      windowMs,
      maxRequests: config.ipMaxRequests ?? 25,
      maxEntries: config.ipMaxEntries ?? 10_000,
      evictionPolicy: 'protect-active',
      message: 'Too many login attempts from this network. Please wait before trying again.',
      keyGenerator: (req) => getClientIp(req),
    },
    {
      name: `${prefix}-email`,
      windowMs,
      maxRequests: config.emailMaxRequests ?? 15,
      maxEntries: config.emailMaxEntries ?? 10_000,
      evictionPolicy: 'protect-active',
      message: 'Too many login attempts for this account. Please wait before trying again.',
      keyGenerator: (req) => {
        const email = getNormalizedEmailFromBody(req);
        return email ? `email:${email}` : null;
      },
    },
    {
      name: `${prefix}-ip-email`,
      windowMs,
      maxRequests: config.ipEmailMaxRequests ?? 10,
      maxEntries: config.ipEmailMaxEntries ?? 10_000,
      evictionPolicy: 'protect-active',
      message: 'Too many login attempts. Please wait before trying again.',
      keyGenerator: (req) => {
        const email = getNormalizedEmailFromBody(req);
        return `${getClientIp(req)}:${email}`;
      },
    },
  ]);
}

export const loginRateLimiter = createLoginRateLimiter();

export const registerRateLimiter = createRateLimiter({
  name: 'auth-register',
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  maxEntries: 10_000,
  evictionPolicy: 'protect-active',
  message: 'Too many registration attempts. Please try again later.',
});

export const otpRequestRateLimiter = createCompositeRateLimiter([
  {
    name: 'auth-otp-request-ip',
    windowMs: 15 * 60 * 1000,
    maxRequests: 15,
    maxEntries: 10_000,
    evictionPolicy: 'protect-active',
    message: 'Too many verification code requests. Please try again later.',
    keyGenerator: (req) => getClientIp(req),
  },
  {
    name: 'auth-otp-request-ip-email',
    windowMs: 15 * 60 * 1000,
    maxRequests: 5,
    maxEntries: 10_000,
    evictionPolicy: 'protect-active',
    message: 'Too many verification code requests. Please try again later.',
    keyGenerator: (req) => `${getClientIp(req)}:${getNormalizedEmailFromBody(req)}`,
  },
]);

export const otpVerifyRateLimiter = createCompositeRateLimiter([
  {
    name: 'auth-otp-verify-ip',
    windowMs: 15 * 60 * 1000,
    maxRequests: 30,
    maxEntries: 10_000,
    evictionPolicy: 'protect-active',
    message: 'Too many verification attempts. Please try again later.',
    keyGenerator: (req) => getClientIp(req),
  },
  {
    name: 'auth-otp-verify-ip-email',
    windowMs: 15 * 60 * 1000,
    maxRequests: 15,
    maxEntries: 10_000,
    evictionPolicy: 'protect-active',
    message: 'Too many verification attempts. Please try again later.',
    keyGenerator: (req) => `${getClientIp(req)}:${getNormalizedEmailFromBody(req)}`,
  },
]);

export const seedRateLimiter = createRateLimiter({
  name: 'seed-endpoints',
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  maxEntries: 5_000,
  evictionPolicy: 'protect-elevated',
  message: 'Too many demo seed requests. Please try again shortly.',
});
