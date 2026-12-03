import type { Auth } from './auth/auth';
import type { DbAdapter, NoteyDb } from './db/types';
import type { NoteyEnv } from './env';
import type { Actor } from './services/context';
import type { AiRunner } from './services/ai/runner';
import type { StorageAdapter } from './storage';

/** `ai` replaces the model runner (tests record prompts instead of calling a provider). */
export type Adapters = { db: DbAdapter; storage: StorageAdapter; env: NoteyEnv; ai?: AiRunner };

export type Deps = {
  adapter: DbAdapter;
  db: NoteyDb;
  storage: StorageAdapter;
  env: NoteyEnv;
  auth: Auth;
  ai: AiRunner;
};

export type AppEnv = {
  Variables: {
    actor: Actor;
    userEmail: string;
  };
};
