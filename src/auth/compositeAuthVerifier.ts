import { env } from '../config/env';
import { firebaseAuthVerifier } from './firebaseAuthVerifier';
import type { AuthVerifier } from './principal';

export function createCompositeAuthVerifier(nativeAuthVerifier: AuthVerifier): AuthVerifier {
  return {
    async verifyIdToken(token) {
      if (env.authProvider === 'busbuddy') {
        try {
          return await nativeAuthVerifier.verifyIdToken(token);
        } catch (error) {
          if (!env.legacyFirebaseAuthEnabled) throw error;
        }
      }

      if (env.legacyFirebaseAuthEnabled) {
        try {
          return await firebaseAuthVerifier.verifyIdToken(token);
        } catch (firebaseError) {
          if (env.authProvider !== 'busbuddy') throw firebaseError;
        }
      }

      return nativeAuthVerifier.verifyIdToken(token);
    },
  };
}
