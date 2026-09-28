import cors from 'cors';
import express from 'express';
import type { AuthVerifier } from './auth/principal';
import type { NativeAuthService } from './auth/native/nativeAuthService';
import { createNativeAuthService } from './auth/native/nativeAuthService';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createRepositories } from './repositories/repositoryFactory';
import type { DomainRepositories } from './repositories/interfaces';
import { createApiV1Router } from './routes/apiV1';
import { healthRouter } from './routes/health';
import { createDomainServices, type DomainServices } from './services/domainServices';
import { logger } from './utils/logger';
import { WebPushService } from './services/webPushService';

export interface AppOptions {
  authVerifier?: AuthVerifier;
  nativeAuthService?: NativeAuthService;
  repositories?: DomainRepositories;
  services?: DomainServices;
  webPushService?: WebPushService;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  const repositories = options.repositories ?? createRepositories();
  const services = options.services ?? createDomainServices(repositories);
  const nativeAuthService =
    options.nativeAuthService ??
    createNativeAuthService({
      users: repositories.users,
      credentials: repositories.authCredentials,
      sessions: repositories.authSessions,
      students: repositories.students,
      drivers: repositories.drivers,
      studentWhitelist: repositories.studentWhitelist,
    });
  const authVerifier = options.authVerifier ?? nativeAuthService.createVerifier();

  app.disable('x-powered-by');

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }

          callback(new Error('Origin is not allowed by CORS.'));
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      logger.info('HTTP request completed', {
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    next();
  });

  app.use(healthRouter);
  app.use('/api/v1/push', (options.webPushService ?? new WebPushService()).router(authVerifier));
  app.use('/api/v1', createApiV1Router({ authVerifier, nativeAuthService, services }));
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
