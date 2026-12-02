import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

const prefix = '$argon2id$v=19$m=19456,t=2,p=1';
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(32);

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', {
      message: password,
      nonce: salt,
      parallelism: 1,
      tagLength: 32,
      memory: 19456,
      passes: 2,
    }, (error, hash) => error ? reject(error) : resolve(hash));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return `${prefix}$${salt.toString('base64').replace(/=+$/, '')}$${hash.toString('base64').replace(/=+$/, '')}`;
}

export async function verifyPassword(password: string, encoded: string | undefined): Promise<boolean> {
  const parts = encoded?.split('$');
  const salt = parts?.length === 6 ? Buffer.from(parts[4], 'base64') : dummySalt;
  const hash = parts?.length === 6 ? Buffer.from(parts[5], 'base64') : dummyHash;
  const valid = encoded?.startsWith(prefix + '$') && parts?.length === 6
    && salt.length === 16 && hash.length === 32;
  const derived = await derive(password, valid ? salt : dummySalt);
  return timingSafeEqual(derived, valid ? hash : dummyHash) && valid === true;
}

export function normalizeUsername(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const username = value.trim().toLowerCase();
  if (/^[a-z0-9_.-]{1,64}$/.test(username)) return username;
}
