import type { AiRunner, ModelRef, RunRequest } from '../src/server/services/ai/runner';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { d1GatewayAdapter } from '../src/adapters/db/d1-gateway';
import { libsqlAdapter } from '../src/adapters/db/libsql';
import { handleGateway } from '../src/server/db/gateway';
import { d1Shim } from './d1-shim';
import { createApp } from '../src/server/app';
import { migrate } from '../src/server/db/migrate';
import type { DbAdapter } from '../src/server/db/types';
import type { Actor } from '../src/server/services/context';
import type { StorageAdapter } from '../src/server/storage';

export const ORIGIN = 'http://localhost';

/**
 * A fresh SQLite file per test (in-memory libSQL loses tables across transactions).
 * With NOTEY_TEST_DB=gateway (the "gateway" Vitest project), the same tests run
 * through the Vercel D1 adapter → gateway handler → D1 stand-in, JSON and all.
 */
export async function makeDb(): Promise<DbAdapter> {
  const dir = mkdtempSync(join(tmpdir(), 'notey-test-'));
  const client = createClient({ url: `file:${join(dir, 'test.db')}` });
  await client.execute('PRAGMA foreign_keys = ON');
  let adapter: DbAdapter;
  if (process.env.NOTEY_TEST_DB === 'gateway') {
    const secret = 'gateway-test-secret-'.padEnd(48, 'x');
    const shim = d1Shim(client);
    adapter = d1GatewayAdapter({
      url: 'http://gateway.test/',
      secret,
      fetch: (input, init) => handleGateway(new Request(input, init), { db: shim, secret }),
    });
  } else {
    adapter = libsqlAdapter(client);
  }
  await migrate(adapter);
  return adapter;
}

export function memoryStorage(): StorageAdapter {
  const files = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    kind: 'disk',
    async put(key, body, { contentType }) {
      files.set(key, { data: new Uint8Array(body as ArrayBuffer), contentType });
    },
    async get(key) {
      const f = files.get(key);
      if (!f) return null;
      return { body: new Response(f.data as BodyInit).body!, contentType: f.contentType, size: f.data.length };
    },
    async delete(key) {
      files.delete(key);
    },
  };
}

export async function makeApp(extraEnv: { NOTEY_TOKEN_RATE_LIMIT?: string } = {}, ai?: AiRunner) {
  const db = await makeDb();
  const app = createApp({
    db,
    storage: memoryStorage(),
    env: { NOTEY_SECRET: 'test-secret-'.padEnd(48, 'x'), PUBLIC_URL: ORIGIN, ...extraEnv },
    ai,
  });
  return { app, db };
}

export type TestApp = Awaited<ReturnType<typeof makeApp>>['app'];

/** Minimal client that keeps the session cookie between calls. */
export function client(app: TestApp, ip = '203.0.113.7') {
  let cookie = '';
  async function call(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { origin: ORIGIN, 'x-notey-client-ip': ip };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie();
    if (set.length) {
      cookie = set.map((c) => c.split(';')[0]).join('; ');
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, json: json as any };
  }
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b?: unknown) => call('POST', p, b ?? {}),
    patch: (p: string, b: unknown) => call('PATCH', p, b),
    put: (p: string, b: unknown) => call('PUT', p, b),
    /** The session cookie, for requests made by hand. */
    cookie: () => cookie,
    /** The raw Response (for streams), with the session. */
    raw: (method: string, path: string, body?: unknown) =>
      app.request(`${ORIGIN}${path}`, {
        method,
        headers: { origin: ORIGIN, 'x-notey-client-ip': ip, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    signOut: () => {
      cookie = '';
    },
  };
}

export const OWNER = {
  name: 'Nadia Rahman',
  email: 'nadia@example.com',
  password: 'correct horse battery',
  workspaceName: 'Personal',
};

export async function setupOwner(app: TestApp) {
  const c = client(app);
  const res = await c.post('/api/setup', OWNER);
  if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.json)}`);
  return { c, workspace: res.json.workspace as { id: string; name: string } };
}

export const owner = (userId = 'owner-1'): Actor => ({ kind: 'user', userId, name: 'Nadia Rahman' });
export const agent = (workspaceId: string, scope: 'read' | 'write' = 'write'): Actor => ({
  kind: 'agent',
  tokenId: 'tok-1',
  name: 'Claude',
  workspaceId,
  scope,
});

/** A client for /api/v1 and /mcp that sends a bearer token and no cookies. */
export function bearer(app: TestApp, token: string | null) {
  async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, headers: res.headers, json: json as any };
  }
  let id = 0;
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b?: unknown) => call('POST', p, b ?? {}),
    patch: (p: string, b: unknown) => call('PATCH', p, b),
    /** One MCP JSON-RPC request over Streamable HTTP (stateless, JSON responses). */
    mcp: (method: string, params: Record<string, unknown> = {}) =>
      call('POST', '/mcp', { jsonrpc: '2.0', id: ++id, method, params }, { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }),
    /** tools/call, returning the first text block and whether it was an error. */
    tool: async (name: string, args: Record<string, unknown> = {}) => {
      const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' });
      const result = r.json?.result;
      return { status: r.status, isError: !!result?.isError, text: String(result?.content?.[0]?.text ?? ''), error: r.json?.error };
    },
  };
}

/**
 * A model runner that records every request and streams back a fixed reply.
 * `fail` makes it throw before the first token (like a bad key).
 */
export function fakeAi(reply: string[] = ['Hello', ' from', ' the model.']) {
  const calls: { ref: ModelRef; req: RunRequest }[] = [];
  const state = { fail: null as Error | null };
  const runner: AiRunner = {
    async *stream(ref, req) {
      calls.push({ ref, req });
      if (state.fail) throw state.fail;
      for (const chunk of reply) yield chunk;
    },
  };
  /** Everything that would have been sent to the provider, as one string. */
  const sent = () => calls.map((c) => [c.req.system, ...c.req.messages.map((m) => m.content)].join('\n')).join('\n---\n');
  return { runner, calls, state, sent };
}
