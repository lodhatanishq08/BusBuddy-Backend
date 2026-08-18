import type { RequestHandler } from 'express';
import { AppError } from '../domain/errors';
import { firebaseAuthVerifier } from './firebaseAuthVerifier';
import type { AuthenticatedPrincipal, AuthVerifier } from './principal';

declare module 'express-serve-static-core' {
  interface Request {
    principal?: AuthenticatedPrincipal;
  }
}

export function requireAuth(authVerifier: AuthVerifier = firebaseAuthVerifier): RequestHandler {
  return async (req, _res, next) => {
    try {
      const token = parseBearerToken(req.headers.authorization);
      req.principal = await authVerifier.verifyIdToken(token);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function parseBearerToken(header: string | undefined): string {
  if (!header) {
    throw new AppError(401, 'AUTH_REQUIRED', 'Authorization Bearer token is required.');
  }

  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    throw new AppError(401, 'AUTH_INVALID', 'Authorization header must use Bearer token format.');
  }

  return token;
}
