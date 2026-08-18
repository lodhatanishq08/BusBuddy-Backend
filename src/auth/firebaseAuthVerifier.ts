import { readFileSync } from 'node:fs';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { env } from '../config/env';
import { AppError } from '../domain/errors';
import type { AuthenticatedPrincipal, AuthVerifier } from './principal';

export class FirebaseAuthVerifier implements AuthVerifier {
  async verifyIdToken(token: string): Promise<AuthenticatedPrincipal> {
    if (env.allowDevAuthBypass && token.startsWith('dev:')) {
      return {
        subjectId: token.slice('dev:'.length) || 'dev_user',
        provider: 'dev-bypass',
        email: null,
      };
    }

    if (!token) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Authentication token is required.');
    }

    try {
      ensureFirebaseAdminInitialized();
      const decoded = await getAuth().verifyIdToken(token);
      return {
        subjectId: decoded.uid,
        provider: 'firebase',
        email: typeof decoded.email === 'string' ? decoded.email : null,
      };
    } catch {
      throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
    }
  }
}

export const firebaseAuthVerifier = new FirebaseAuthVerifier();

function ensureFirebaseAdminInitialized(): void {
  if (getApps().length > 0) return;

  if (env.firebaseServiceAccountJson) {
    initializeApp({
      credential: cert(JSON.parse(env.firebaseServiceAccountJson)),
      projectId: env.firebaseProjectId,
    });
    return;
  }

  if (env.firebaseServiceAccountPath) {
    initializeApp({
      credential: cert(JSON.parse(readFileSync(env.firebaseServiceAccountPath, 'utf8'))),
      projectId: env.firebaseProjectId,
    });
    return;
  }

  initializeApp({
    credential: applicationDefault(),
    projectId: env.firebaseProjectId,
  });
}
