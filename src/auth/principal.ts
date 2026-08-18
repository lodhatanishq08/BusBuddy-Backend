import type { UserRole } from '../domain/models';

export type PrincipalProvider = 'firebase' | 'dev-bypass' | 'busbuddy';

export interface AuthenticatedPrincipal {
  subjectId: string;
  provider: PrincipalProvider;
  email: string | null;
  role?: UserRole;
  sessionId?: string;
}

export interface AuthVerifier {
  verifyIdToken(token: string): Promise<AuthenticatedPrincipal>;
}
