import cors from 'cors';
import express from 'express';
import type { AuthVerifier } from './auth/principal';
import { createCompositeAuthVerifier } from './auth/compositeAuthVerifier';
import type { NativeAuthService } from './auth/native/nativeAuthService';
import { createNativeAuthService } from './auth/native/nativeAuthService';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createRepositories } from './repositories/repositoryFactory';
import type { DomainRepositories } from './repositories/interfaces';
import { createApiV1Router } from './routes/apiV1';
import { healthRouter } from './routes/health';
import { createDomainServices, type DomainServices } from './services/domainServices';

export interface AppOptions {
  authVerifier?: AuthVerifier;
  nativeAuthService?: NativeAuthService;
  repositories?: DomainRepositories;
  services?: DomainServices;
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
    });
  const authVerifier = options.authVerifier ?? createCompositeAuthVerifier(nativeAuthService.createVerifier());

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

  app.use(healthRouter);
  app.use('/api/v1', createApiV1Router({ authVerifier, nativeAuthService, services }));
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
