import { env } from '../config/env';
import { getPostgresPool } from '../db/pool';
import { createInMemoryRepositories } from './inMemoryRepositories';
import type { DomainRepositories } from './interfaces';
import { createPostgresRepositories } from './postgres/postgresRepositories';

export function createRepositories(): DomainRepositories {
  if (env.repositoryMode === 'postgres') {
    return createPostgresRepositories(getPostgresPool());
  }

  return createInMemoryRepositories();
}
