import { and, eq, gt, lte } from 'drizzle-orm';
import type { AppDb } from '../db';
import { adminSessions, appMeta } from '../db/schema';
import {
  randomHex,
  sha256Hex,
  timingSafeEqualStrings,
  verifyPasswordHash,
} from './crypto';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 20;

const loginAttempts = new Map<string, number[]>();

export async function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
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

export async function verifyAdminPasscode(
  db: AppDb,
  candidate: string,
  runtimeAdminPassword?: string,
): Promise<boolean> {
  const envPasscode = (
    runtimeAdminPassword ??
    (typeof process !== 'undefined' ? process.env?.ADMIN_PASSWORD : undefined)
  )?.trim();

  if (envPasscode) {
    return timingSafeEqualStrings(envPasscode, candidate);
  }

  const row = await db
    .select({ value: appMeta.value })
    .from(appMeta)
    .where(eq(appMeta.key, 'admin_password_hash'))
    .get();

  if (!row) return false;
  return verifyPasswordHash(candidate, row.value);
}

export async function createAdminSession(
  db: AppDb,
): Promise<{ token: string; expiresAt: number }> {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const rawToken = randomHex(32);
  const tokenHash = await hashToken(rawToken);

  await db.batch([
    db.delete(adminSessions).where(lte(adminSessions.expiresAt, now)),
    db.insert(adminSessions).values({
      tokenHash,
      createdAt: now,
      expiresAt,
    }),
  ]);

  return { token: rawToken, expiresAt };
}

export async function validateAdminSession(db: AppDb, token: string | null): Promise<boolean> {
  if (!token) return false;
  const now = Date.now();
  const tokenHash = await hashToken(token);

  await db.delete(adminSessions).where(lte(adminSessions.expiresAt, now)).run();

  const row = await db
    .select({ tokenHash: adminSessions.tokenHash })
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, tokenHash), gt(adminSessions.expiresAt, now)))
    .get();

  return Boolean(row);
}

export async function revokeAdminSession(db: AppDb, token: string | null): Promise<void> {
  if (!token) return;
  const tokenHash = await hashToken(token);
  await db.delete(adminSessions).where(eq(adminSessions.tokenHash, tokenHash)).run();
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
  return randomHex(32);
}

export function buildDeviceTokenCookie(token: string): string {
  return `${DEVICE_COOKIE_NAME}=${token}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`;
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
