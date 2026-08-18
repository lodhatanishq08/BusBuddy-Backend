import type { ErrorRequestHandler, RequestHandler } from 'express';
import { isProduction } from '../config/env';
import { AppError } from '../domain/errors';
import { logger } from '../utils/logger';

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'Route not found.',
    },
  });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    });
    return;
  }

  logger.error('Unhandled HTTP error', {
    message: error instanceof Error ? error.message : 'Unknown error',
  });

  res.status(500).json({
    error: {
      code: 'SERVER_ERROR',
      message: 'Internal server error.',
      ...(isProduction || !(error instanceof Error) ? {} : { detail: error.message }),
    },
  });
};
