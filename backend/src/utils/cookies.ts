import type { AuthCookieSameSite } from '../config/env.ts';

export const SECURE_AUTH_COOKIE_NAME = '__Host-pft_session';
export const SECURE_CSRF_COOKIE_NAME = '__Host-pft_csrf';
export const DEV_AUTH_COOKIE_NAME = 'pft_session';
export const DEV_CSRF_COOKIE_NAME = 'pft_csrf';

const SECURITY_SENSITIVE_COOKIE_NAMES = new Set<string>([
  SECURE_AUTH_COOKIE_NAME,
  SECURE_CSRF_COOKIE_NAME,
  DEV_AUTH_COOKIE_NAME,
  DEV_CSRF_COOKIE_NAME,
]);

// RFC 6265 cookie-name token characters (no whitespace, control chars, or separators)
const COOKIE_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// RFC 6265 safe cookie-octet characters (forbids whitespace, control chars, quotes, commas, semicolons, backslashes)
const COOKIE_VALUE_SAFE_REGEX = /^[!#$%&'()*+\-./0-9:<=>?@A-Z[\]^_`a-z{|}~]+$/;

const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;

export interface CookieNames {
  auth: string;
  csrf: string;
}

export interface ParsedCookiesResult {
  cookies: Record<string, string>;
  duplicateSecurityCookies: string[];
  malformedSecurityCookies: string[];
}

export interface ValidatedCookieLookup {
  present: boolean;
  value: string | null;
  invalid: boolean;
  reason?: 'duplicate' | 'malformed';
}

export interface AuthCookieSerializeOptions {
  secure: boolean;
  sameSite: AuthCookieSameSite;
  /** Must be supplied from the validated JWT lifetime in positive integer seconds. */
  maxAgeSeconds: number;
}

export interface CsrfCookieSerializeOptions {
  secure: boolean;
  sameSite: AuthCookieSameSite;
  maxAgeSeconds?: number;
}

export interface CookieClearOptions {
  secure: boolean;
  sameSite: AuthCookieSameSite;
}

/**
 * Returns fixed host-only cookie names for the active transport security mode.
 * Secure mode uses the RFC 6265bis `__Host-` prefix; local HTTP dev uses unprefixed names.
 */
export function getCookieNames(secure: boolean): CookieNames {
  return secure
    ? { auth: SECURE_AUTH_COOKIE_NAME, csrf: SECURE_CSRF_COOKIE_NAME }
    : { auth: DEV_AUTH_COOKIE_NAME, csrf: DEV_CSRF_COOKIE_NAME };
}

function formatSameSiteAttribute(sameSite: AuthCookieSameSite, secure: boolean): string {
  if (sameSite === 'strict') return 'Strict';
  if (sameSite === 'lax') return 'Lax';
  if (sameSite === 'none') {
    if (!secure) {
      throw new Error('Cookie serialization rejected: SameSite=None strictly requires Secure=true.');
    }
    return 'None';
  }
  throw new Error(`Invalid cookie SameSite policy "${String(sameSite)}".`);
}

function assertSafeCookieNameAndValue(name: string, value: string, allowEmptyValue: boolean): void {
  if (typeof name !== 'string' || !COOKIE_NAME_REGEX.test(name) || CONTROL_CHAR_REGEX.test(name)) {
    throw new Error('Invalid cookie name: contains forbidden or header-injection characters.');
  }
  if (typeof value !== 'string') {
    throw new Error('Invalid cookie value: expected string.');
  }
  if (CONTROL_CHAR_REGEX.test(value)) {
    throw new Error('Invalid cookie value: control characters are forbidden.');
  }
  if (value.length === 0) {
    if (!allowEmptyValue) {
      throw new Error('Invalid cookie value: value must be non-empty.');
    }
    return;
  }
  if (!COOKIE_VALUE_SAFE_REGEX.test(value)) {
    throw new Error(
      'Invalid cookie value: contains forbidden delimiter, whitespace, or header-injection characters.'
    );
  }
}

function assertHostPrefixInvariants(name: string, secure: boolean): void {
  if (name.startsWith('__Host-') && !secure) {
    throw new Error(
      `Cookie serialization rejected: "${name}" uses the __Host- prefix and strictly requires Secure=true.`
    );
  }
}

function serializeCookieInternal(params: {
  name: string;
  value: string;
  allowEmptyValue: boolean;
  httpOnly: boolean;
  secure: boolean;
  sameSite: AuthCookieSameSite;
  maxAgeSeconds?: number;
  expiresEpoch?: boolean;
}): string {
  assertSafeCookieNameAndValue(params.name, params.value, params.allowEmptyValue);
  assertHostPrefixInvariants(params.name, params.secure);
  const sameSiteAttr = formatSameSiteAttribute(params.sameSite, params.secure);

  const parts: string[] = [`${params.name}=${params.value}`, 'Path=/'];

  if (params.maxAgeSeconds !== undefined) {
    if (!Number.isSafeInteger(params.maxAgeSeconds) || params.maxAgeSeconds < 0) {
      throw new Error('Invalid cookie Max-Age: expected a non-negative safe integer.');
    }
    parts.push(`Max-Age=${params.maxAgeSeconds}`);
  }

  if (params.expiresEpoch) {
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }

  if (params.httpOnly) {
    parts.push('HttpOnly');
  }

  if (params.secure) {
    parts.push('Secure');
  }

  parts.push(`SameSite=${sameSiteAttr}`);

  // Invariant: Never emit a Domain attribute (strictly host-only cookies)
  return parts.join('; ');
}

/**
 * Serializes the HttpOnly JWT session cookie with fixed host-only attributes (`Path=/`, no `Domain`).
 * Requires an explicit positive integer `maxAgeSeconds` derived from the validated JWT lifetime.
 */
export function serializeAuthCookie(token: string, options: AuthCookieSerializeOptions): string {
  if (!Number.isSafeInteger(options.maxAgeSeconds) || options.maxAgeSeconds < 1) {
    throw new Error(
      'Auth cookie serialization requires a positive safe integer maxAgeSeconds derived from the JWT lifetime.'
    );
  }
  const { auth: name } = getCookieNames(options.secure);
  return serializeCookieInternal({
    name,
    value: token,
    allowEmptyValue: false,
    httpOnly: true,
    secure: options.secure,
    sameSite: options.sameSite,
    maxAgeSeconds: options.maxAgeSeconds,
  });
}

/**
 * Serializes the readable CSRF double-submit cookie (`HttpOnly=false`, `Path=/`, no `Domain`).
 */
export function serializeCsrfCookie(
  csrfToken: string,
  options: CsrfCookieSerializeOptions
): string {
  if (
    options.maxAgeSeconds !== undefined &&
    (!Number.isSafeInteger(options.maxAgeSeconds) || options.maxAgeSeconds < 1)
  ) {
    throw new Error('CSRF cookie Max-Age must be a positive safe integer when provided.');
  }
  const { csrf: name } = getCookieNames(options.secure);
  return serializeCookieInternal({
    name,
    value: csrfToken,
    allowEmptyValue: false,
    httpOnly: false,
    secure: options.secure,
    sameSite: options.sameSite,
    maxAgeSeconds: options.maxAgeSeconds,
  });
}

/**
 * Serializes a Set-Cookie header that clears the auth cookie using exact matching attributes and Max-Age=0.
 */
export function serializeClearAuthCookie(options: CookieClearOptions): string {
  const { auth: name } = getCookieNames(options.secure);
  return serializeCookieInternal({
    name,
    value: '',
    allowEmptyValue: true,
    httpOnly: true,
    secure: options.secure,
    sameSite: options.sameSite,
    maxAgeSeconds: 0,
    expiresEpoch: true,
  });
}

/**
 * Serializes a Set-Cookie header that clears the CSRF cookie using exact matching attributes and Max-Age=0.
 */
export function serializeClearCsrfCookie(options: CookieClearOptions): string {
  const { csrf: name } = getCookieNames(options.secure);
  return serializeCookieInternal({
    name,
    value: '',
    allowEmptyValue: true,
    httpOnly: false,
    secure: options.secure,
    sameSite: options.sameSite,
    maxAgeSeconds: 0,
    expiresEpoch: true,
  });
}

/**
 * Strictly parses HTTP `Cookie` header(s).
 *
 * Security-sensitive cookie names (`__Host-pft_session`, `__Host-pft_csrf`, `pft_session`, `pft_csrf`)
 * fail closed on duplicates or malformed encodings/characters rather than selecting an ambiguous value.
 */
export function parseCookieHeader(
  cookieHeader: string | string[] | undefined
): ParsedCookiesResult {
  const cookies: Record<string, string> = Object.create(null);
  const seenSecurity = new Set<string>();
  const duplicateSecurity = new Set<string>();
  const malformedSecurity = new Set<string>();

  if (cookieHeader === undefined || cookieHeader === null) {
    return {
      cookies,
      duplicateSecurityCookies: [],
      malformedSecurityCookies: [],
    };
  }

  const headerStrings = Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader];

  for (const header of headerStrings) {
    if (typeof header !== 'string' || !header.trim()) continue;

    // If an entire header line contains control chars (CR/LF/NUL), mark any referenced security cookies malformed
    const headerHasControlChars = CONTROL_CHAR_REGEX.test(header);
    const segments = header.split(';');

    for (const rawSegment of segments) {
      const segment = rawSegment.trim();
      if (!segment) continue;

      const eqIndex = segment.indexOf('=');
      if (eqIndex === -1) {
        if (SECURITY_SENSITIVE_COOKIE_NAMES.has(segment)) {
          malformedSecurity.add(segment);
          delete cookies[segment];
        }
        continue;
      }

      const rawName = segment.slice(0, eqIndex).trim();
      let rawValue = segment.slice(eqIndex + 1).trim();

      if (!rawName) continue;

      const isSecurityCookie = SECURITY_SENSITIVE_COOKIE_NAMES.has(rawName);

      if (!COOKIE_NAME_REGEX.test(rawName)) {
        continue;
      }

      if (isSecurityCookie) {
        if (seenSecurity.has(rawName)) {
          duplicateSecurity.add(rawName);
          delete cookies[rawName];
          continue;
        }
        seenSecurity.add(rawName);

        if (headerHasControlChars || CONTROL_CHAR_REGEX.test(rawSegment)) {
          malformedSecurity.add(rawName);
          delete cookies[rawName];
          continue;
        }
      } else if (CONTROL_CHAR_REGEX.test(rawSegment)) {
        continue;
      }

      // Unwrap matching outer double-quotes per RFC 6265
      if (rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"')) {
        rawValue = rawValue.slice(1, -1);
      }

      if (isSecurityCookie) {
        if (!rawValue || !COOKIE_VALUE_SAFE_REGEX.test(rawValue)) {
          malformedSecurity.add(rawName);
          delete cookies[rawName];
          continue;
        }
      } else if (rawValue && !COOKIE_VALUE_SAFE_REGEX.test(rawValue)) {
        continue;
      }

      let decodedValue = rawValue;
      if (rawValue.includes('%')) {
        try {
          decodedValue = decodeURIComponent(rawValue);
        } catch {
          if (isSecurityCookie) {
            malformedSecurity.add(rawName);
            delete cookies[rawName];
          }
          continue;
        }
        if (isSecurityCookie && (!decodedValue || !COOKIE_VALUE_SAFE_REGEX.test(decodedValue))) {
          malformedSecurity.add(rawName);
          delete cookies[rawName];
          continue;
        }
      }

      if (!duplicateSecurity.has(rawName) && !malformedSecurity.has(rawName)) {
        cookies[rawName] = decodedValue;
      }
    }
  }

  return {
    cookies,
    duplicateSecurityCookies: Array.from(duplicateSecurity),
    malformedSecurityCookies: Array.from(malformedSecurity),
  };
}

/**
 * Looks up a single cookie by name with fail-closed duplicate and malformed reporting.
 */
export function getValidatedCookie(
  cookieHeader: string | string[] | undefined,
  name: string
): ValidatedCookieLookup {
  const parsed = parseCookieHeader(cookieHeader);

  if (parsed.duplicateSecurityCookies.includes(name)) {
    return { present: true, value: null, invalid: true, reason: 'duplicate' };
  }
  if (parsed.malformedSecurityCookies.includes(name)) {
    return { present: true, value: null, invalid: true, reason: 'malformed' };
  }
  if (Object.prototype.hasOwnProperty.call(parsed.cookies, name)) {
    return { present: true, value: parsed.cookies[name], invalid: false };
  }
  return { present: false, value: null, invalid: false };
}
