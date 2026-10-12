import { createHmac, createHash, randomBytes, timingSafeEqual } from 'crypto';
import { AppError } from '../../domain/errors';
import type { UserRole } from '../../domain/models';
import { env } from '../../config/env';

interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  sid: string;
  email: string | null;
  iat: number;
  exp: number;
  iss: 'busbuddy';
  jti: string;
}

function requireJwtSecret(): string {
  if (!env.jwtSecret || env.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters for BusBuddy native authentication.');
  }

  return env.jwtSecret;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function sign(value: string): string {
  return createHmac('sha256', requireJwtSecret()).update(value).digest('base64url');
}

export function createAccessToken(input: { userId: string; role: UserRole; email: string | null; sessionId: string }): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload: AccessTokenPayload = {
    sub: input.userId,
    role: input.role,
    sid: input.sessionId,
    email: input.email,
    iat: nowSeconds,
    exp: nowSeconds + env.accessTokenSeconds,
    iss: 'busbuddy',
    jti: randomBytes(16).toString('base64url'),
  };
  const unsigned = `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson(payload)}`;
  return `${unsigned}.${sign(unsigned)}`;
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  const [encodedHeader, encodedPayload, signature] = parts;
  const expectedSignature = sign(`${encodedHeader}.${encodedPayload}`);

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSignature);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  let header: { alg?: string; typ?: string };
  try {
    header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as { alg?: string; typ?: string };
  } catch {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  if (!header || typeof header !== 'object' || header.alg !== 'HS256' || header.typ !== 'JWT') {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  let payload: AccessTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as AccessTokenPayload;
  } catch {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  if (!payload || typeof payload !== 'object' || payload.iss !== 'busbuddy' ||
      typeof payload.sub !== 'string' || !payload.sub || typeof payload.sid !== 'string' || !payload.sid ||
      !(typeof payload.email === 'string' && payload.email || payload.email === null && payload.role === 'STUDENT') ||
      !['STUDENT', 'DRIVER', 'ADMIN', 'SUPER_ADMIN', 'SUB_ADMIN'].includes(payload.role) ||
      !Number.isFinite(payload.exp) || !Number.isInteger(payload.exp) ||
      !Number.isFinite(payload.iat) || !Number.isInteger(payload.iat)) {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  }

  return payload;
}

export function createRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(refreshToken: string): string {
  return createHash('sha256').update(refreshToken).digest('base64url');
}
