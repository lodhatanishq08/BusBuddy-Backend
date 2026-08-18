import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import type { AuthCredential } from '../../domain/models';

const scryptN = 16384;
const scryptR = 8;
const scryptP = 1;
const keyLength = 64;

function scrypt(password: string, salt: string, length: number, options: { N: number; r: number; p: number }) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, length, options, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(derivedKey);
    });
  });
}

export async function hashPassword(userId: string, password: string): Promise<AuthCredential> {
  const passwordSalt = randomBytes(16).toString('base64url');
  const passwordHash = await scrypt(password, passwordSalt, keyLength, {
    N: scryptN,
    r: scryptR,
    p: scryptP,
  });

  return {
    userId,
    passwordHash: passwordHash.toString('base64url'),
    passwordSalt,
    scryptN,
    scryptR,
    scryptP,
    keyLength,
  };
}

export async function verifyPassword(password: string, credential: AuthCredential): Promise<boolean> {
  const candidate = await scrypt(password, credential.passwordSalt, credential.keyLength, {
    N: credential.scryptN,
    r: credential.scryptR,
    p: credential.scryptP,
  });
  const stored = Buffer.from(credential.passwordHash, 'base64url');

  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}
