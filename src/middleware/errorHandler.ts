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
  const databaseError = error as { code?: string; constraint?: string } | null;
  if (databaseError?.code === '23505') {
    const constraint = databaseError.constraint;
    const code = constraint === 'trips_one_active_bus' ? 'BUS_ALREADY_ACTIVE'
      : constraint === 'users_username_lower_unique' ? 'USERNAME_ALREADY_REGISTERED'
      : constraint === 'users_email_key' || constraint === 'users_email_lower_unique' ? 'EMAIL_ALREADY_REGISTERED' : 'CONFLICT';
    res.status(409).json({ error: { code, message: code === 'USERNAME_ALREADY_REGISTERED' ? 'This username is taken. Choose another one.' : code === 'EMAIL_ALREADY_REGISTERED' ? 'Email is already registered.' : 'Resource already exists or conflicts with an active operation.' } });
    return;
  }
  if (databaseError?.code === '23503') {
    res.status(400).json({ error: { code: 'INVALID_REFERENCE', message: 'A referenced resource does not exist or is still in use.' } });
    return;
  }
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

  if (error instanceof Error && error.message === 'Origin is not allowed by CORS.') {
    res.status(403).json({
      error: {
        code: 'CORS_FORBIDDEN',
        message: 'Origin is not allowed by CORS.',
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
