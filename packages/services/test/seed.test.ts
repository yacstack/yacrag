import { describe, expect, it } from 'vitest';
import type { GroupMapping, GroupMappingInput } from '@yacrag/shared';
import { seedDefaults } from '../src/seed.ts';

/** Just enough of the app database for the seed. */
function fakeDb(workspaceIds: string[] = [], mappings: GroupMapping[] = []) {
  const state = { workspaces: [...workspaceIds], mappings: [...mappings], reapplied: 0, audit: [] as string[] };
  const app = {
    workspaces: {
      allIds: async () => state.workspaces,
      create: async (input: { name: string }) => {
        const id = `ws-${state.workspaces.length + 1}`;
        state.workspaces.push(id);
        return { id, name: input.name, description: null, instructions: null, createdAt: '' };
      },
    },
    mappings: {
      list: async () => state.mappings,
      create: async (m: GroupMappingInput) => {
        const row = { id: `m-${state.mappings.length + 1}`, ...m } as GroupMapping;
        state.mappings.push(row);
        return row;
      },
    },
    memberships: { reapplyAll: async () => void state.reapplied++ },
    audit: { add: async (e: { action: string }) => void state.audit.push(e.action) },
  };
  return { state, app: app as unknown as Parameters<typeof seedDefaults>[1] };
}

const cfg = (o: Partial<Parameters<typeof seedDefaults>[0]> = {}) => ({
  DEFAULT_WORKSPACE: 'Allgemein',
  DEFAULT_WORKSPACE_GROUP: undefined,
  DEFAULT_WORKSPACE_ADMIN_GROUP: undefined,
  TENANT_ADMIN_GROUP: undefined,
  ...o,
});

describe('seedDefaults', () => {
  it('creates the workspace and the configured mappings on an empty instance', async () => {
    const { state, app } = fakeDb();
    const r = await seedDefaults(
      cfg({
        DEFAULT_WORKSPACE_GROUP: 'kb-allgemein',
        DEFAULT_WORKSPACE_ADMIN_GROUP: 'kb-allgemein-admins',
        TENANT_ADMIN_GROUP: 'kb-mandanten-admins',
      }),
      app,
    );
    expect(r).toEqual({ workspaceId: 'ws-1' });
    expect(state.mappings.map((m) => [m.idpGroup, m.workspaceId, m.workspaceRole, m.tenantRole])).toEqual([
      ['kb-allgemein', 'ws-1', 'member', null],
      ['kb-allgemein-admins', 'ws-1', 'admin', null],
      ['kb-mandanten-admins', null, null, 'tenant_admin'],
    ]);
    expect(state.reapplied).toBe(1);
    expect(state.audit).toEqual(['workspace.seed']);
  });

  it('creates only the workspace when no groups are configured', async () => {
    const { state, app } = fakeDb();
    expect(await seedDefaults(cfg(), app)).toEqual({ workspaceId: 'ws-1' });
    expect(state.mappings).toEqual([]);
    expect(state.reapplied).toBe(0);
  });

  it('does nothing once a workspace exists', async () => {
    const { state, app } = fakeDb(['existing']);
    expect(await seedDefaults(cfg({ DEFAULT_WORKSPACE_GROUP: 'kb-allgemein' }), app)).toBeNull();
    expect(state.workspaces).toEqual(['existing']);
    expect(state.mappings).toEqual([]);
  });

  it('is off with an empty name', async () => {
    const { state, app } = fakeDb();
    expect(await seedDefaults(cfg({ DEFAULT_WORKSPACE: ' ' }), app)).toBeNull();
    expect(state.workspaces).toEqual([]);
  });

  it('does not duplicate an existing tenant admin mapping', async () => {
    const existing = {
      id: 'm-0',
      idpGroup: 'kb-mandanten-admins',
      workspaceId: null,
      workspaceRole: null,
      tenantRole: 'tenant_admin',
    } as GroupMapping;
    const { state, app } = fakeDb([], [existing]);
    await seedDefaults(cfg({ TENANT_ADMIN_GROUP: 'kb-mandanten-admins' }), app);
    expect(state.mappings).toEqual([existing]);
  });
});
