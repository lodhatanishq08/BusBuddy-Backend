import dotenv from 'dotenv';

dotenv.config();

const defaultPort = 3000;
const defaultStaleAfterSeconds = 15;
const defaultOfflineAfterSeconds = 60;
const defaultAccessTokenSeconds = 15 * 60;
const defaultRefreshTokenDays = 30;
const defaultLastLocationVisibleMinutes = 180;
const defaultArrivingSoonMinutes = 5;
const defaultNearStopMeters = 400;

function parsePort(value: string | undefined): number {
  if (!value) return defaultPort;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : defaultPort;
}

function parseOrigins(value: string | undefined): string[] {
  return (value ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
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
  lastLocationVisibleMinutes: parsePositiveInteger(process.env.LAST_LOCATION_VISIBLE_MINUTES, defaultLastLocationVisibleMinutes),
  notificationArrivingSoonMinutes: parsePositiveInteger(process.env.NOTIFICATION_ARRIVING_SOON_MINUTES, defaultArrivingSoonMinutes),
  notificationNearStopMeters: parsePositiveInteger(process.env.NOTIFICATION_NEAR_STOP_METERS, defaultNearStopMeters),
  busScheduleTimeZone: process.env.BUS_SCHEDULE_TIME_ZONE ?? 'Asia/Kolkata',
  jwtSecret:
    process.env.JWT_SECRET ??
    (process.env.NODE_ENV === 'production' ? '' : 'development-only-busbuddy-jwt-secret-change-before-production'),
  accessTokenSeconds: parsePositiveInteger(process.env.ACCESS_TOKEN_SECONDS, defaultAccessTokenSeconds),
  refreshTokenDays: parsePositiveInteger(process.env.REFRESH_TOKEN_DAYS, defaultRefreshTokenDays),
  authCookieSecure: parseBoolean(process.env.AUTH_COOKIE_SECURE, process.env.NODE_ENV === 'production'),
  webPushPublicKey: process.env.WEB_PUSH_PUBLIC_KEY ?? '',
  webPushPrivateKey: process.env.WEB_PUSH_PRIVATE_KEY ?? '',
  webPushSubject: process.env.WEB_PUSH_SUBJECT ?? '',
  authProvider: process.env.AUTH_PROVIDER ?? 'busbuddy',
  allowDevAuthBypass: parseBoolean(process.env.ALLOW_DEV_AUTH_BYPASS, false),
};

export const isProduction = env.nodeEnv === 'production';
