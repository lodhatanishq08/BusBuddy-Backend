import type { RequestHandler } from 'express';
import { AppError } from '../domain/errors';
import type { AuthenticatedPrincipal, AuthVerifier } from './principal';

declare module 'express-serve-static-core' {
  interface Request {
    principal?: AuthenticatedPrincipal;
  }
}

export function requireAuth(authVerifier: AuthVerifier): RequestHandler {
  return async (req, _res, next) => {
    try {
      const token = parseBearerToken(req.headers.authorization);
      req.principal = await authVerifier.verifyIdToken(token);
      next();
    } catch (error) {
      if (error instanceof AppError) {
        next(error);
        return;
      }
      // Only explicit authentication failures are 401s. Database/configuration
      // failures must reach the sanitized server-error handler.
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'AUTH_INVALID' || code === 'AUTH_EXPIRED' || code === 'AUTH_REQUIRED') {
        next(new AppError(401, code, 'Authentication token is invalid or expired.'));
        return;
      }
      next(error);
    }
  };
}

export function parseBearerToken(header: string | undefined): string {
  if (!header) {
    throw new AppError(401, 'AUTH_REQUIRED', 'Authorization Bearer token is required.');
  }

  const match = header.trim().match(/^Bearer\s+(\S+)$/i);

  if (!match || !match[1]) {
    throw new AppError(401, 'AUTH_INVALID', 'Authorization header must use Bearer token format.');
  }

  return match[1];
}
