import { and, eq } from 'drizzle-orm';
import { PROVIDER_LABEL, type AiProviderInfo, type AiProviderKind } from '../../../shared/ai';
import { uuidv7 } from '../../../shared/ids';
import { open, seal } from '../../crypto/secret-box';
import { aiProvider, workspace } from '../../db/schema';
import type { DbAdapter } from '../../db/types';
import { assertLiveWorkspace } from '../content';
import { assertOwner, ServiceError, type WsCtx } from '../context';
import type { ModelRef } from './runner';

/*
 * BYOK providers, per workspace (CLAUDE.md rule 5): keys are sealed with
 * AES-GCM and never leave the server; responses carry only the last four
 * characters. Built-in AI is the owner's: agent tokens can't use it.
 */

const PURPOSE = 'ai-provider-key';
type Row = typeof aiProvider.$inferSelect;

const hint = (key: string) => (key.length > 8 ? `••••${key.slice(-4)}` : '••••');

async function dto(secret: string, r: Row): Promise<AiProviderInfo> {
  let keyHint: string;
  try {
    keyHint = hint(await open(secret, PURPOSE, r.apiKeyEnc));
  } catch {
    keyHint = 'Can’t read the key (NOTEY_SECRET changed). Paste it again.';
  }
  return { id: r.id, kind: r.kind as AiProviderKind, label: r.label, baseUrl: r.baseUrl, model: r.defaultModel ?? '', keyHint };
}

/** Owner only, and only while the workspace has built-in AI on. */
export async function assertAiAvailable(a: DbAdapter, ctx: WsCtx) {
  await assertLiveWorkspace(a, ctx);
  assertOwner(ctx, 'use built-in AI');
  const [w] = await a.db.select({ on: workspace.aiEnabled }).from(workspace).where(eq(workspace.id, ctx.workspaceId));
  if (!w?.on) throw new ServiceError('forbidden', 'Built-in AI is off for this workspace. Turn it on in Settings › AI.');
}

export async function listProviders(a: DbAdapter, ctx: WsCtx, secret: string): Promise<AiProviderInfo[]> {
  await assertLiveWorkspace(a, ctx);
  assertOwner(ctx, 'see AI providers');
  const rows = await a.db.select().from(aiProvider).where(eq(aiProvider.workspaceId, ctx.workspaceId));
  return Promise.all(rows.map((r) => dto(secret, r)));
}

export async function createProvider(
  a: DbAdapter,
  ctx: WsCtx,
  secret: string,
  input: { kind: AiProviderKind; label?: string; apiKey: string; baseUrl?: string | null; model: string },
): Promise<AiProviderInfo> {
  await assertLiveWorkspace(a, ctx);
  assertOwner(ctx, 'add AI providers');
  const row: Row = {
    id: uuidv7(),
    workspaceId: ctx.workspaceId,
    kind: input.kind,
    label: input.label || PROVIDER_LABEL[input.kind],
    baseUrl: input.kind === 'openrouter' ? null : (input.baseUrl ?? null),
    apiKeyEnc: await seal(secret, PURPOSE, input.apiKey),
    defaultModel: input.model,
  };
  await a.db.insert(aiProvider).values(row);
  return dto(secret, row);
}

async function row(a: DbAdapter, ctx: WsCtx, id: string): Promise<Row> {
  const [r] = await a.db.select().from(aiProvider).where(and(eq(aiProvider.id, id), eq(aiProvider.workspaceId, ctx.workspaceId)));
  if (!r) throw new ServiceError('not_found', 'AI provider not found');
  return r;
}

export async function updateProvider(
  a: DbAdapter,
  ctx: WsCtx,
  secret: string,
  id: string,
  input: { label?: string; apiKey?: string; baseUrl?: string | null; model?: string },
): Promise<AiProviderInfo> {
  await assertLiveWorkspace(a, ctx);
  assertOwner(ctx, 'change AI providers');
  const current = await row(a, ctx, id);
  const patch: Partial<Row> = {};
  if (input.label !== undefined) patch.label = input.label || PROVIDER_LABEL[current.kind as AiProviderKind];
  if (input.apiKey !== undefined) patch.apiKeyEnc = await seal(secret, PURPOSE, input.apiKey);
  if (input.baseUrl !== undefined && current.kind !== 'openrouter') patch.baseUrl = input.baseUrl;
  if (input.model !== undefined) patch.defaultModel = input.model;
  await a.db.update(aiProvider).set(patch).where(and(eq(aiProvider.id, id), eq(aiProvider.workspaceId, ctx.workspaceId)));
  return dto(secret, { ...current, ...patch });
}

export async function deleteProvider(a: DbAdapter, ctx: WsCtx, id: string): Promise<void> {
  await assertLiveWorkspace(a, ctx);
  assertOwner(ctx, 'remove AI providers');
  await row(a, ctx, id);
  await a.db.delete(aiProvider).where(and(eq(aiProvider.id, id), eq(aiProvider.workspaceId, ctx.workspaceId)));
}

/** The model to call: the one asked for, else the workspace's first provider. Server-side only. */
export async function resolveModel(a: DbAdapter, ctx: WsCtx, secret: string, providerId?: string): Promise<ModelRef & { label: string }> {
  let r: Row | undefined;
  if (providerId) r = await row(a, ctx, providerId);
  else [r] = await a.db.select().from(aiProvider).where(eq(aiProvider.workspaceId, ctx.workspaceId)).limit(1);
  if (!r) throw new ServiceError('invalid', 'Add an AI provider first, in Settings › AI.');
  let apiKey: string;
  try {
    apiKey = await open(secret, PURPOSE, r.apiKeyEnc);
  } catch {
    throw new ServiceError('invalid', 'This provider’s key can’t be read (NOTEY_SECRET changed). Paste the key again in Settings › AI.');
  }
  return { kind: r.kind as AiProviderKind, apiKey, baseUrl: r.baseUrl, model: r.defaultModel ?? '', label: r.label };
}
