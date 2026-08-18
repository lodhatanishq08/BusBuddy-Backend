import dotenv from 'dotenv';

dotenv.config();

const defaultPort = 3000;
const defaultStaleAfterSeconds = 15;
const defaultOfflineAfterSeconds = 60;
const defaultAccessTokenSeconds = 15 * 60;
const defaultRefreshTokenDays = 30;

function parsePort(value: string | undefined): number {
  if (!value) return defaultPort;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : defaultPort;
}

function parseOrigins(value: string | undefined): string[] {
  return (value ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolean(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parsePort(process.env.PORT),
  host: process.env.HOST ?? '0.0.0.0',
  corsOrigins: parseOrigins(process.env.CORS_ORIGINS),
  databaseUrl: process.env.DATABASE_URL,
  dbPoolMax: parsePositiveInteger(process.env.DB_POOL_MAX, 10),
  dbConnectionTimeoutMs: parsePositiveInteger(process.env.DB_CONNECTION_TIMEOUT_MS, 5000),
  repositoryMode: process.env.REPOSITORY_MODE ?? (process.env.DATABASE_URL ? 'postgres' : 'memory'),
  busStaleAfterSeconds: parsePositiveInteger(process.env.BUS_STALE_AFTER_SECONDS, defaultStaleAfterSeconds),
  busOfflineAfterSeconds: parsePositiveInteger(process.env.BUS_OFFLINE_AFTER_SECONDS, defaultOfflineAfterSeconds),
  busStatusSweepSeconds: parsePositiveInteger(process.env.BUS_STATUS_SWEEP_SECONDS, 5),
  locationHistorySampleSeconds: parsePositiveInteger(process.env.LOCATION_HISTORY_SAMPLE_SECONDS, 15),
  jwtSecret:
    process.env.JWT_SECRET ??
    (process.env.NODE_ENV === 'production' ? '' : 'development-only-busbuddy-jwt-secret-change-before-production'),
  accessTokenSeconds: parsePositiveInteger(process.env.ACCESS_TOKEN_SECONDS, defaultAccessTokenSeconds),
  refreshTokenDays: parsePositiveInteger(process.env.REFRESH_TOKEN_DAYS, defaultRefreshTokenDays),
  authProvider: process.env.AUTH_PROVIDER ?? 'busbuddy',
  legacyFirebaseAuthEnabled: parseBoolean(process.env.LEGACY_FIREBASE_AUTH_ENABLED, true),
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID,
  firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
  allowDevAuthBypass: parseBoolean(process.env.ALLOW_DEV_AUTH_BYPASS, false),
};

export const isProduction = env.nodeEnv === 'production';
