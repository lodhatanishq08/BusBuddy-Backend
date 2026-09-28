import { randomUUID } from 'crypto';
import { AppError, badRequest, notFound } from '../../domain/errors';
import type { AuthSession, Driver, StudentProfile, User, UserRole } from '../../domain/models';
import { env } from '../../config/env';
import type {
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

function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string') throw badRequest('INVALID_EMAIL', 'A valid email is required.');
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw badRequest('INVALID_EMAIL', 'A valid email is required.');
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

function parseCustomPin(value: unknown): { lat: number; lng: number } | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') throw badRequest('INVALID_CUSTOM_PIN', 'Custom pin must include latitude and longitude.');
  const raw = value as { lat?: unknown; lng?: unknown; latitude?: unknown; longitude?: unknown };
  const lat = Number(raw.lat ?? raw.latitude);
  const lng = Number(raw.lng ?? raw.longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw badRequest('INVALID_CUSTOM_PIN', 'Custom pin must include valid latitude and longitude.');
  }
  return { lat, lng };
}

export class NativeAuthService {
  constructor(private readonly repositories: NativeAuthRepositories) {}

  async registerStudent(rawInput: unknown): Promise<AuthResult> {
    const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
    const email = normalizeEmail(input.email);
    const password = parsePassword(input.password);
    const name = parseOptionalString(input.name);

    if (!name) {
      throw badRequest('INVALID_NAME', 'Student name is required.');
    }

    const allowedEmail = await this.repositories.studentWhitelist.findByEmail(email);
    if (!allowedEmail) {
      throw new AppError(403, 'STUDENT_NOT_WHITELISTED', 'This email is not approved for student registration.');
    }

    const existing = await this.repositories.users.findByEmail(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email is already registered.');
    }

    const userId = `user_${randomUUID()}`;
    const studentId = `student_${randomUUID()}`;
    const user = await this.repositories.users.create({
      userId,
      email,
      role: 'STUDENT',
    });
    await this.repositories.credentials.upsert(await hashPassword(userId, password));
    const student = await this.repositories.students.create({
      studentId,
      userId,
      name,
      studentCode: parseOptionalString(input.studentCode),
      busId: parseOptionalString(input.busId),
      routeId: parseOptionalString(input.routeId),
      pinnedStopId: parseOptionalString(input.pinnedStopId),
      stopAlias: parseOptionalString(input.stopAlias) ?? 'Home',
      customPin: parseCustomPin(input.customPin),
    });

    return {
      user,
      student,
      tokens: await this.createSessionTokens(user),
    };
  }

  async login(rawInput: unknown): Promise<AuthResult> {
    const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';
    const user = await this.repositories.users.findByEmail(email);

    if (!user || !isAccountEnabled(user)) {
      throw new AppError(401, 'AUTH_INVALID', 'Email or password is incorrect.');
    }

    const credential = await this.repositories.credentials.findByUserId(user.userId);
    if (!credential || !(await verifyPassword(password, credential))) {
      throw new AppError(401, 'AUTH_INVALID', 'Email or password is incorrect.');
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

    if (!session || session.revokedAt || Date.parse(session.expiresAt) <= Date.now() || !user || !isAccountEnabled(user)) {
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

export function createNativeAuthService(repositories: NativeAuthRepositories) {
  return new NativeAuthService(repositories);
}

function isAccountEnabled(user: User): boolean {
  return user.active && user.status === 'ACTIVE';
}
