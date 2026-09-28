import { createServer } from 'node:http';
import { createApp } from './app';
import { createNativeAuthService } from './auth/native/nativeAuthService';
import { env } from './config/env';
import { createRepositories } from './repositories/repositoryFactory';
import { createDomainServices } from './services/domainServices';
import { logger } from './utils/logger';
import { attachWebSocketServer } from './websocket/server';
import { WebPushService } from './services/webPushService';

const repositories = createRepositories();
const services = createDomainServices(repositories);
const nativeAuthService = createNativeAuthService({
  users: repositories.users,
  credentials: repositories.authCredentials,
  sessions: repositories.authSessions,
  students: repositories.students,
  drivers: repositories.drivers,
  studentWhitelist: repositories.studentWhitelist,
});
const authVerifier = nativeAuthService.createVerifier();
const webPushService = new WebPushService(undefined, (busId) => services.liveStates.getForBus(busId));
const app = createApp({ repositories, services, nativeAuthService, authVerifier, webPushService });
const httpServer = createServer(app);
const websocketRuntime = attachWebSocketServer(httpServer, { authVerifier, services });
let shuttingDown = false;

httpServer.listen(env.port, env.host, () => {
  webPushService.start();
  logger.info('Backend started', {
    service: 'busbuddy-backend',
    environment: env.nodeEnv,
  });
  logger.info('HTTP server listening', {
    host: env.host,
    port: env.port,
    healthUrl: `http://localhost:${env.port}/health`,
    webSocketUrl: `ws://localhost:${env.port}/ws`,
  });
});

httpServer.on('error', (error) => {
  logger.error('Unhandled server error', {
    message: error.message,
  });
  process.exitCode = 1;
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info('Graceful shutdown started', { signal });

  try {
    await webPushService.stop();
    await websocketRuntime.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
    logger.info('Graceful shutdown complete');
  } catch (error) {
    logger.error('Graceful shutdown failed', {
      message: error instanceof Error ? error.message : 'Unknown shutdown error',
    });
    process.exitCode = 1;
  }
}

process.on('SIGINT', (signal) => {
  void shutdown(signal);
});

process.on('SIGTERM', (signal) => {
  void shutdown(signal);
});
