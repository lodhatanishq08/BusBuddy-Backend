import { rateLimit, ipKeyGenerator, type Store } from 'express-rate-limit';
import type { Request } from 'express';
import type { RateLimitRepository } from '../repositories/interfaces';

class SharedStore implements Store {
  localKeys = false;
  constructor(readonly prefix: string, private readonly repository: RateLimitRepository) {}
  increment(key: string) { return this.repository.increment(`${this.prefix}:${key}`, 60_000); }
  decrement(key: string) { return this.repository.decrement(`${this.prefix}:${key}`); }
  resetKey(key: string) { return this.repository.reset(`${this.prefix}:${key}`); }
}

export function createRateLimits(repository?: RateLimitRepository) {
  const create = (prefix: string, limit: number, keyGenerator?: (request: Request) => string) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
    ...(repository ? { store: new SharedStore(prefix, repository) } : {}),
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests. Please retry after the indicated delay.' } },
  });
  return {
    general: create('general', 3000),
    authIp: create('auth-ip', 60),
    authAccount: create('auth-account', 10, (req) => {
      const identity = req.body?.username ?? req.body?.email;
      return typeof identity === 'string' && identity.trim()
        ? identity.trim().toLowerCase().slice(0, 254) : ipKeyGenerator(req.ip ?? 'unknown');
    }),
    telemetry: create('telemetry', 300, (req) => req.principal?.subjectId ?? ipKeyGenerator(req.ip ?? 'unknown')),
    password: create('password', 10, (req) => req.principal?.subjectId ?? ipKeyGenerator(req.ip ?? 'unknown')),
  };
}
