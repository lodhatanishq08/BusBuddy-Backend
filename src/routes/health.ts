import { Router } from 'express';
import { env } from '../config/env';
import packageJson from '../../package.json';
import { verifyPostgresConnection } from '../db/pool';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res, next) => {
  let database = {
    mode: env.repositoryMode,
    status: env.repositoryMode === 'postgres' ? 'unknown' : 'not-required',
  };

  try {
    if (env.repositoryMode === 'postgres') {
      await verifyPostgresConnection();
      database = { ...database, status: 'ok' };
    }
  } catch (error) {
    database = { ...database, status: 'error' };
    res.status(503).json({
      status: 'degraded',
      service: 'busbuddy-backend',
      environment: env.nodeEnv,
      version: packageJson.version,
      serverTime: new Date().toISOString(),
      database,
    });
    return;
  }

  try {
  res.status(200).json({
    status: 'ok',
    service: 'busbuddy-backend',
    environment: env.nodeEnv,
    version: packageJson.version,
    serverTime: new Date().toISOString(),
    database,
  });
  } catch (error) {
    next(error);
  }
});
