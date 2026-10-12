import { randomUUID } from 'crypto';
import { AppError, badRequest, notFound } from '../../domain/errors';
import type { AuthSession, Driver, StudentProfile, User, UserRole } from '../../domain/models';
import { validateStudentReferences } from '../../domain/studentReferences';
import { parseCustomPin } from '../../domain/validation';
import { env } from '../../config/env';
import type {
  DomainRepositories,
  AuthCredentialRepository,
  AuthSessionRepository,
  DriverRepository,
  StudentRepository,
  StudentWhitelistRepository,
  UserRepository,
} from '../../repositories/interfaces';
import type { AuthenticatedPrincipal, AuthVerifier } from '../principal';
import { hashPassword, verifyPassword } from './password';
import { createAccessToken, createRefreshToken, hashRefreshToken, verifyAccessToken } from './tokens';

export interface NativeAuthRepositories {
  domain?: DomainRepositories;
  withTransaction?<T>(lockKey: string, work: (repositories: NativeAuthRepositories) => Promise<T>): Promise<T>;
  users: UserRepository;
  credentials: AuthCredentialRepository;
  sessions: AuthSessionRepository;
  students: StudentRepository;
  drivers: DriverRepository;
  studentWhitelist: StudentWhitelistRepository;
}

export interface AuthTokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresInSeconds: number;
  refreshTokenExpiresAt: string;
}

export interface AuthResult {
  user: User;
  student?: StudentProfile;
  driver?: Driver;
  tokens: AuthTokenPair;
}

function normalizeUsername(username: unknown): string {
  const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(normalized)) {
    throw badRequest('INVALID_USERNAME', 'Use 3-32 letters or numbers, with dots, underscores or hyphens. Start with a letter or number.');
  }
  return normalized;
}

function parsePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 8) {
    throw badRequest('INVALID_PASSWORD', 'Password must be at least 8 characters.');
  }
  return password;
}

function parseOptionalString(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest('INVALID_INPUT', 'Expected a string value.');
  return value.trim() || null;
}

export class NativeAuthService {
  private readonly pendingRegistrations = new Map<string, Promise<unknown>>();

  private serializeRegistration<T>(username: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pendingRegistrations.get(username) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.pendingRegistrations.set(username, next);
    return next.finally(() => {
      if (this.pendingRegistrations.get(username) === next) this.pendingRegistrations.delete(username);
    });
  }

  constructor(private readonly repositories: NativeAuthRepositories) {}

  async registerStudent(rawInput: unknown): Promise<AuthResult> {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) throw badRequest('INVALID_INPUT', 'Expected a JSON object.');
    const input = rawInput as Record<string, unknown>;
    const username = normalizeUsername(input.username);
    const password = parsePassword(input.password);
    const name = parseOptionalString(input.name) ?? username;
    // Parse every field before the first write, including optional fields.
    const profile = {
      name,
      studentCode: parseOptionalString(input.studentCode),
      busId: parseOptionalString(input.busId),
      routeId: parseOptionalString(input.routeId),
      pinnedStopId: parseOptionalString(input.pinnedStopId),
      stopAlias: parseOptionalString(input.stopAlias) ?? 'Home',
      customPin: parseCustomPin(input.customPin),
    };
    if (this.repositories.withTransaction) {
      return this.repositories.withTransaction(`register:username:${username}`, (repositories) => new NativeAuthService(repositories).registerStudent(input));
    }
    return this.serializeRegistration(username, async () => {
      if (await this.repositories.users.findByUsername(username)) {
        throw new AppError(409, 'USERNAME_ALREADY_REGISTERED', 'This username is taken. Choose another one.');
      }
      if (this.repositories.domain) await validateStudentReferences(profile, this.repositories.domain);
      const userId = `user_${randomUUID()}`;
      const credential = await hashPassword(userId, password);
      const user = await this.repositories.users.create({ userId, email: null, username, role: 'STUDENT' });
      await this.repositories.credentials.upsert(credential);
      const student = await this.repositories.students.create({ ...profile, userId, studentId: `student_${randomUUID()}` });
      return { user, student, tokens: await this.createSessionTokens(user) };
    });
  }

  async login(rawInput: unknown): Promise<AuthResult> {
    const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
    // The username field also accepts legacy student emails. Admin/Driver clients
    // continue sending email; the authenticated role always comes from the DB.
    const identity = input.username ?? input.email;
    if (typeof identity !== 'string' || !identity.trim() || identity.length > 254) {
      throw badRequest('INVALID_LOGIN', 'Enter your username or email and password.');
    }
    const normalized = identity.trim().toLowerCase();
    const password = typeof input.password === 'string' ? input.password : '';
    const user = normalized.includes('@')
      ? await this.repositories.users.findByEmail(normalized)
      : await this.repositories.users.findByUsername(normalized);

    if (!user || !isAccountEnabled(user)) {
      throw new AppError(401, 'AUTH_INVALID', 'Sign-in details are incorrect or this account is unavailable.');
    }

    // Serialize login session creation with password changes across processes.
    if (this.repositories.withTransaction) {
      return this.repositories.withTransaction(`auth:${user.userId}`, (repositories) => new NativeAuthService(repositories).login(input));
    }

    const credential = await this.repositories.credentials.findByUserId(user.userId);
    if (!credential || !(await verifyPassword(password, credential))) {
      throw new AppError(401, 'AUTH_INVALID', 'Sign-in details are incorrect or this account is unavailable.');
    }

    const student = user.role === 'STUDENT' ? await this.repositories.students.findByUserId(user.userId) : undefined;
    const driver = user.role === 'DRIVER' ? await this.repositories.drivers.findByUserId(user.userId) : undefined;

    return {
      user,
      student: student ?? undefined,
      driver: driver ?? undefined,
      tokens: await this.createSessionTokens(user),
    };
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    const session = await this.repositories.sessions.findByRefreshTokenHash(hashRefreshToken(refreshToken));

    if (!session || session.revokedAt || Date.parse(session.expiresAt) <= Date.now()) {
      throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
    }

    const user = await this.repositories.users.findById(session.userId);
    if (!user || !isAccountEnabled(user)) {
      throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
    }

    const student = user.role === 'STUDENT' ? await this.repositories.students.findByUserId(user.userId) : undefined;
    const driver = user.role === 'DRIVER' ? await this.repositories.drivers.findByUserId(user.userId) : undefined;

    return {
      user,
      student: student ?? undefined,
      driver: driver ?? undefined,
      // A fixed-expiry session is shared by browser tabs and the Android service.
      // Refresh must not revoke access tokens already in use by another client.
      tokens: {
        accessToken: createAccessToken({ userId: user.userId, role: user.role, email: user.email, sessionId: session.sessionId }),
        refreshToken,
        accessTokenExpiresInSeconds: env.accessTokenSeconds,
        refreshTokenExpiresAt: session.expiresAt,
      },
    };
  }

  async logout(refreshToken?: string, sessionId?: string): Promise<void> {
    if (sessionId) {
      await this.repositories.sessions.revoke(sessionId, new Date().toISOString());
      return;
    }
    if (refreshToken) {
      const session = await this.repositories.sessions.findByRefreshTokenHash(hashRefreshToken(refreshToken));
      if (session && !session.revokedAt) {
        await this.repositories.sessions.revoke(session.sessionId, new Date().toISOString());
      }
      return;
    }

  }

  async getPrincipal(token: string): Promise<AuthenticatedPrincipal> {
    const payload = verifyAccessToken(token);
    const [session, user] = await Promise.all([
      this.repositories.sessions.findById(payload.sid),
      this.repositories.users.findById(payload.sub),
    ]);

    if (!session || session.userId !== payload.sub || session.revokedAt || Date.parse(session.expiresAt) <= Date.now() || !user || !isAccountEnabled(user)) {
      throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
    }

    return {
      subjectId: user.userId,
      provider: 'busbuddy',
      email: user.email,
      role: user.role,
      sessionId: session.sessionId,
    };
  }

  async getUser(userId: string): Promise<User> {
    const user = await this.repositories.users.findById(userId);
    if (!user) throw notFound('USER_NOT_FOUND', 'User was not found.');
    return user;
  }

  async getSessionProfile(userId: string) {
    const user = await this.getUser(userId);
    const student = user.role === 'STUDENT' ? await this.repositories.students.findByUserId(userId) : undefined;
    return { user, student: student ?? undefined };
  }

  createVerifier(): AuthVerifier {
    return {
      verifyIdToken: (token) => this.getPrincipal(token),
    };
  }

  private async createSessionTokens(user: User): Promise<AuthTokenPair> {
    const refreshToken = createRefreshToken();
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + env.refreshTokenDays * 24 * 60 * 60 * 1000);
    const session: AuthSession = {
      sessionId: `session_${randomUUID()}`,
      userId: user.userId,
      refreshTokenHash: hashRefreshToken(refreshToken),
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
      createdAt: createdAt.toISOString(),
    };

    await this.repositories.sessions.create(session);

    return {
      accessToken: createAccessToken({
        userId: user.userId,
        role: user.role,
        email: user.email,
        sessionId: session.sessionId,
      }),
      refreshToken,
      accessTokenExpiresInSeconds: env.accessTokenSeconds,
      refreshTokenExpiresAt: session.expiresAt,
    };
  }
}

function nativeRepositories(repositories: DomainRepositories): NativeAuthRepositories {
  return {
    domain: repositories,
    users: repositories.users,
    credentials: repositories.authCredentials,
    sessions: repositories.authSessions,
    students: repositories.students,
    drivers: repositories.drivers,
    studentWhitelist: repositories.studentWhitelist,
    ...(repositories.withTransaction ? {
      withTransaction: <T>(key: string, work: (scoped: NativeAuthRepositories) => Promise<T>) => repositories.withTransaction!(key, (scoped) => work(nativeRepositories(scoped))),
    } : {}),
  };
}

export function createNativeAuthService(repositories: NativeAuthRepositories | DomainRepositories) {
  return new NativeAuthService('authCredentials' in repositories ? nativeRepositories(repositories) : repositories);
}

function isAccountEnabled(user: User): boolean {
  return user.active && user.status === 'ACTIVE';
}
