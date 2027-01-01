import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

/**
 * Resolves a filename or relative path inside baseDir and strictly verifies
 * it stays within baseDir using a trailing path.sep boundary check.
 */
export function resolveSafePath(baseDir: string, relativeTarget: string): string {
  const resolvedBase = path.resolve(baseDir);
  if (!relativeTarget || relativeTarget.includes('\0')) {
    throw new Error('Invalid file path');
  }
  const resolvedTarget = path.resolve(resolvedBase, relativeTarget);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolvedTarget;
}

/**
 * Returns true if an IPv4 or IPv6 address belongs to loopback, private, link-local,
 * cloud metadata, multicast, unspecified, or reserved ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().split('%')[0];
  const ipVersion = net.isIP(clean);
  if (ipVersion === 0) return true;

  if (ipVersion === 4) {
    const octets = clean.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && octets[2] === 2) return true; // TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6 checks
  if (clean === '::' || clean === '::1') return true;
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (net.isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }
  if (
    clean.startsWith('fc') ||
    clean.startsWith('fd') || // ULA fc00::/7
    clean.startsWith('fe8') ||
    clean.startsWith('fe9') ||
    clean.startsWith('fea') ||
    clean.startsWith('feb') || // link-local fe80::/10
    clean.startsWith('ff') // multicast ff00::/8
  ) {
    return true;
  }
  return false;
}

/**
 * Resolves the hostname of a validated public media URL and blocks any target
 * that resolves to private, loopback, link-local, metadata, or reserved IPs.
 */
export async function assertPublicResolvedHost(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<Array<{ address: string }>> = (host) =>
    dns.lookup(host, { all: true, verbatim: true })
): Promise<void> {
  const parsed = new URL(rawUrl);
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    throw new Error('Invalid destination host.');
  }
  if (net.isIP(hostname) !== 0) {
    throw new Error('Direct IP addresses are not allowed for media URLs.');
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new Error(`Could not resolve domain "${hostname}". Check the link and your internet connection.`);
  }
  if (!addresses || addresses.length === 0) {
    throw new Error(`Could not resolve domain "${hostname}".`);
  }
  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Destination resolves to a private or internal network address and was blocked.');
    }
  }
}

/**
 * Hashes a user password with a per-user random salt using Node scrypt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verifies a plaintext password against a stored salt:hash value using timingSafeEqual.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface SessionPayload {
  userId: string;
  email: string;
  displayName: string;
  exp: number;
}

/**
 * Creates a compact HMAC-SHA256 signed Bearer token valid for 7 days.
 */
export function createSessionToken(user: {
  id: string;
  email: string;
  displayName: string;
}): string {
  const payload: SessionPayload = {
    userId: user.id,
    email: user.email,
    displayName: user.displayName,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

/**
 * Verifies a Bearer token signature and expiration.
 */
export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.userId || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Returns true for read-only health, SSE stream, HEAD probes, and media/ZIP Range
 * download endpoints that may legitimately issue hundreds of sequential chunk requests.
 */
export function isRateLimitExemptRequest(req: { method: string; path: string }): boolean {
  if (req.path === '/jobs/stream' || req.path === '/health') {
    return true;
  }
  const method = req.method.toUpperCase();
  if (method === 'HEAD') {
    return true;
  }
  if (method === 'GET') {
    if (
      req.path.startsWith('/files/') ||
      /^\/jobs\/[^/]+\/download-all$/.test(req.path) ||
      req.path === '/desktop/bundle' ||
      req.path === '/mobile/bundle'
    ) {
      return true;
    }
  }
  if (method === 'POST' && req.path === '/media/upload/chunk') {
    return true;
  }
  return false;
}

/**
 * Sliding-window in-memory rate limiter for API endpoints.
 */
export function createRateLimiter(options: { windowMs: number; maxRequests: number }) {
  const buckets = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (isRateLimitExemptRequest(req)) {
      next();
      return;
    }
    const key = req.ip || req.socket.remoteAddress || 'local';
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (recent.length >= options.maxRequests) {
      res.setHeader('Retry-After', '2');
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before trying again.',
      });
      return;
    }

    recent.push(now);
    buckets.set(key, recent);

    if (buckets.size > 500) {
      for (const [bucketKey, timestamps] of buckets.entries()) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          buckets.delete(bucketKey);
        }
      }
    }

    next();
  };
}

const CAPACITOR_ORIGINS = new Set([
  'capacitor://localhost',
  'ionic://localhost',
  'https://localhost',
  'http://localhost',
]);

/**
 * Returns the exact allowed CORS origin for native Capacitor Android/iOS WebViews
 * and any explicitly configured CORS_ALLOWED_ORIGINS entries. Never reflects arbitrary origins.
 */
export function resolveAllowedCorsOrigin(
  origin: string | undefined,
  extraOriginsCsv = ''
): string | null {
  if (!origin) return null;
  const trimmed = origin.trim();
  if (!trimmed) return null;
  if (CAPACITOR_ORIGINS.has(trimmed.toLowerCase())) {
    return trimmed;
  }
  const extras = extraOriginsCsv
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extras.includes(trimmed.toLowerCase())) {
    return trimmed;
  }
  return null;
}
