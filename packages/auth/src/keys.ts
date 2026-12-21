import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PersonalKeyInput, ServiceKeyInput, ServiceKeyScope } from '@yacrag/shared';
import type { AppDb, PersonalKeyRow, ServiceKeyRow } from '@yacrag/db-app';

/** Prefix of every service key (FR-IAM-15); makes leaked keys easy to find by secret scanners. */
export const KEY_PREFIX = 'kb_sk_';
/** Maximum lifetime (FR-IAM-15). */
export const MAX_KEY_DAYS = 365;

/** SHA-256 of the full key. Keys carry 256 random bits, so a plain hash is enough (no password hashing). */
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export const looksLikeKey = (s: string | undefined | null): s is string =>
  !!s && s.startsWith(KEY_PREFIX) && s.length > 30;

/** Prefix of personal MCP keys; distinct from service keys, so REST can refuse them by their look alone. */
export const PERSONAL_KEY_PREFIX = 'kb_pk_';
/** Active personal keys per person. */
export const MAX_PERSONAL_KEYS = 10;

export const looksLikePersonalKey = (s: string | undefined | null): s is string =>
  !!s && s.startsWith(PERSONAL_KEY_PREFIX) && s.length > 30;

export interface CreatedKey {
  row: Omit<ServiceKeyRow, 'createdAt' | 'lastUsedAt' | 'revokedAt'>;
  plain: string;
}

/** Validates and creates a key; the plain text is returned once and never stored (FR-IAM-15). */
export async function createServiceKey(
  db: AppDb,
  input: ServiceKeyInput,
  createdBy: string,
  now = new Date(),
): Promise<CreatedKey | { error: string }> {
  const expires = new Date(input.expiresAt);
  if (expires <= now) return { error: 'Ablaufdatum muss in der Zukunft liegen' };
  if (expires.getTime() - now.getTime() > MAX_KEY_DAYS * 86400_000)
    return { error: `Höchstens ${MAX_KEY_DAYS} Tage gültig` };
  const known = new Set(await db.workspaces.allIds());
  const unknown = input.workspaceIds.filter((w) => !known.has(w));
  if (unknown.length) return { error: `Unbekannte Workspaces: ${unknown.join(', ')}` };
  const plain = `${KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  const row = {
    id: randomUUID(),
    name: input.name,
    prefix: plain.slice(0, 12),
    hash: hashKey(plain),
    workspaceIds: input.allWorkspaces ? [] : [...new Set(input.workspaceIds)],
    allWorkspaces: input.allWorkspaces,
    scopes: [...new Set(input.scopes)] as ServiceKeyScope[],
    expiresAt: expires.toISOString(),
    createdBy,
  };
  await db.keys.create(row);
  return { row, plain };
}

/** Resolves a presented key: unknown, revoked or expired keys are refused. */
export async function verifyServiceKey(db: AppDb, plain: string, now = new Date()): Promise<ServiceKeyRow | null> {
  if (!looksLikeKey(plain)) return null;
  const row = await db.keys.byHash(hashKey(plain));
  if (!row || row.revokedAt || new Date(row.expiresAt) <= now) return null;
  return row;
}

/** Creates a personal MCP key for a person; the plain text is returned once and never stored. */
export async function createPersonalKey(
  db: AppDb,
  userId: string,
  input: PersonalKeyInput,
  now = new Date(),
): Promise<{ row: PersonalKeyRow; plain: string } | { error: string }> {
  const expires = new Date(input.expiresAt);
  if (expires <= now) return { error: 'Ablaufdatum muss in der Zukunft liegen' };
  if (expires.getTime() - now.getTime() > MAX_KEY_DAYS * 86400_000)
    return { error: `Höchstens ${MAX_KEY_DAYS} Tage gültig` };
  const active = (await db.personalKeys.listOf(userId)).filter((k) => !k.revokedAt && new Date(k.expiresAt) > now);
  if (active.length >= MAX_PERSONAL_KEYS)
    return { error: `Höchstens ${MAX_PERSONAL_KEYS} aktive Schlüssel; widerrufen Sie einen alten` };
  const plain = `${PERSONAL_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  const row = {
    id: randomUUID(),
    userId,
    name: input.name,
    prefix: plain.slice(0, 12),
    hash: hashKey(plain),
    expiresAt: expires.toISOString(),
  };
  await db.personalKeys.create(row);
  const stored = (await db.personalKeys.listOf(userId)).find((k) => k.id === row.id)!;
  return { row: stored, plain };
}

/** Resolves a presented personal key: unknown, revoked or expired keys are refused. */
export async function verifyPersonalKey(db: AppDb, plain: string, now = new Date()): Promise<PersonalKeyRow | null> {
  if (!looksLikePersonalKey(plain)) return null;
  const row = await db.personalKeys.byHash(hashKey(plain));
  if (!row || row.revokedAt || new Date(row.expiresAt) <= now) return null;
  return row;
}
