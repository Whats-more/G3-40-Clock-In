const PBKDF2_PREFIX = 'pbkdf2$';
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_HASH_BYTES = 32;

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const bytesA = hexToBytes(a);
  const bytesB = hexToBytes(b);
  if (!bytesA || !bytesB || bytesA.length !== bytesB.length || bytesA.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0;
}

async function derivePbkdf2Hex(password: string, saltHex: string): Promise<string> {
  const saltBytes = hexToBytes(saltHex);
  if (!saltBytes) {
    throw new Error('Invalid hex salt');
  }
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derivedBits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    PBKDF2_HASH_BYTES * 8,
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

export async function hashPassword(password: string, saltHex?: string): Promise<string> {
  const salt = saltHex ?? randomHex(16);
  const derived = await derivePbkdf2Hex(password, salt);
  return `${PBKDF2_PREFIX}${salt}:${derived}`;
}

export async function verifyPasswordHash(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith(PBKDF2_PREFIX)) {
    const body = storedHash.slice(PBKDF2_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex) return false;
    try {
      const actualHex = await derivePbkdf2Hex(password, salt);
      return timingSafeEqualHex(actualHex, expectedHex);
    } catch {
      return false;
    }
  }

  // Legacy Node scrypt hash compatibility for pre-existing local SQLite databases
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  const isCloudflareRuntime =
    typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  if (isCloudflareRuntime) {
    return false;
  }

  try {
    const modName = ['node', 'crypto'].join(':');
    const nodeCrypto = (await import(/* @vite-ignore */ modName)) as {
      scryptSync: (pwd: string, s: string, len: number) => Uint8Array;
    };
    const derived = bytesToHex(nodeCrypto.scryptSync(password, salt, 64));
    return timingSafeEqualHex(derived, keyHex);
  } catch {
    return false;
  }
}

export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const salt = randomHex(16);
  const [hashA, hashB] = await Promise.all([
    sha256Hex(`${salt}:${a}`),
    sha256Hex(`${salt}:${b}`),
  ]);
  return timingSafeEqualHex(hashA, hashB);
}
