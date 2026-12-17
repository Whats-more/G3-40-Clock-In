import crypto from 'crypto';
import { and, eq, gt, lte } from 'drizzle-orm';
import { db } from '../db';
import { adminSessions, appMeta } from '../db/schema';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 20;

const loginAttempts = new Map<string, number[]>();

export function hashPassword(password: string, saltHex?: string): string {
  const salt = saltHex ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function isRateLimited(clientKey: string): boolean {
  const now = Date.now();
  const recent = (loginAttempts.get(clientKey) ?? []).filter(
    (timestamp) => now - timestamp < LOGIN_WINDOW_MS,
  );
  loginAttempts.set(clientKey, recent);
  return recent.length >= MAX_LOGIN_ATTEMPTS;
}

export function recordFailedAttempt(clientKey: string): void {
  const now = Date.now();
  const recent = (loginAttempts.get(clientKey) ?? []).filter(
    (timestamp) => now - timestamp < LOGIN_WINDOW_MS,
  );
  recent.push(now);
  loginAttempts.set(clientKey, recent);
}

const HASH_LOOKUP_WINDOW_MS = 60 * 1000;
const MAX_HASH_LOOKUPS_PER_WINDOW = 60;
const hashLookupHits = new Map<string, number[]>();

export function isHashLookupRateLimited(clientKey: string): boolean {
  const now = Date.now();
  const recent = (hashLookupHits.get(clientKey) ?? []).filter(
    (timestamp) => now - timestamp < HASH_LOOKUP_WINDOW_MS,
  );
  if (recent.length >= MAX_HASH_LOOKUPS_PER_WINDOW) {
    hashLookupHits.set(clientKey, recent);
    return true;
  }
  recent.push(now);
  hashLookupHits.set(clientKey, recent);
  return false;
}

export function clearAttempts(clientKey: string): void {
  loginAttempts.delete(clientKey);
}

export function verifyAdminPasscode(candidate: string): boolean {
  const envPasscode = process.env.ADMIN_PASSWORD?.trim();
  if (envPasscode) {
    const salt = crypto.randomBytes(16).toString('hex');
    const expected = crypto.scryptSync(envPasscode, salt, 64);
    const actual = crypto.scryptSync(candidate, salt, 64);
    return crypto.timingSafeEqual(expected, actual);
  }

  const row = db
    .select({ value: appMeta.value })
    .from(appMeta)
    .where(eq(appMeta.key, 'admin_password_hash'))
    .get();

  if (!row) return false;
  return verifyPasswordHash(candidate, row.value);
}

export function createAdminSession(): { token: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const rawToken = crypto.randomBytes(32).toString('hex');

  db.delete(adminSessions).where(lte(adminSessions.expiresAt, now)).run();
  db.insert(adminSessions)
    .values({
      tokenHash: hashToken(rawToken),
      createdAt: now,
      expiresAt,
    })
    .run();

  return { token: rawToken, expiresAt };
}

export function validateAdminSession(token: string | null): boolean {
  if (!token) return false;
  const now = Date.now();
  db.delete(adminSessions).where(lte(adminSessions.expiresAt, now)).run();

  const row = db
    .select({ tokenHash: adminSessions.tokenHash })
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, hashToken(token)), gt(adminSessions.expiresAt, now)))
    .get();

  return Boolean(row);
}

export function revokeAdminSession(token: string | null): void {
  if (!token) return;
  db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(token))).run();
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

const DEVICE_COOKIE_NAME = 'attendance_device_token';
const DEVICE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const DEVICE_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export function extractDeviceToken(req: Request): string | null {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key !== DEVICE_COOKIE_NAME) continue;
    const value = part.slice(eqIndex + 1).trim();
    if (DEVICE_TOKEN_PATTERN.test(value)) {
      return value;
    }
  }
  return null;
}

export function generateDeviceToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function buildDeviceTokenCookie(token: string): string {
  return `${DEVICE_COOKIE_NAME}=${token}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`;
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function verifyCsrfRequest(req: Request): boolean {
  const requestedWith = req.headers.get('x-requested-with');
  if (requestedWith === 'XMLHttpRequest') {
    return true;
  }

  const origin = req.headers.get('origin');
  const host = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '')
    .split(',')[0]
    ?.trim();

  if (!origin || !host) return false;

  try {
    const originHost = new URL(origin).host;
    return originHost === host;
  } catch {
    return false;
  }
}

