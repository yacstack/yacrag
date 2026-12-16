import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TENANT_SKILL_LIMITS } from '@yacrag/shared';
import { startHarness, type Harness } from './harness.ts';

/** Tenant skills for AI clients (FR-MCP-07): tenant admins only, names and limits checked, audited. */
let h: Harness;
let tenantAdmin: string;
let wsAdmin: string;

const skill = {
  description: 'Support-Tickets: immer mit Ticketnummer suchen',
  body: '# Tickets\n\nSuche mit der Ticketnummer.',
};

beforeAll(async () => {
  h = await startHarness();
  const ws = await h.json('POST', '/api/admin/workspaces', { body: { name: 'Skills' } });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'skills-tenant-admins', workspaceId: null, workspaceRole: null, tenantRole: 'tenant_admin' },
  });
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'skills-ws-admins', workspaceId: ws.id, workspaceRole: 'admin', tenantRole: null },
  });
  tenantAdmin = await h.person('Tara', ['skills-tenant-admins']);
  wsAdmin = await h.person('Willi', ['skills-ws-admins']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('tenant skills', () => {
  it('a tenant admin creates, lists, replaces and deletes a skill; each change is audited', async () => {
    expect(await h.json('GET', '/api/admin/skills', { as: tenantAdmin })).toEqual([]);
    const saved = await h.json('PUT', '/api/admin/skills/support-tickets', { as: tenantAdmin, body: skill });
    expect(saved).toMatchObject({ name: 'support-tickets', ...skill, updatedBy: 'Tara' });
    await h.json('PUT', '/api/admin/skills/support-tickets', { as: tenantAdmin, body: { ...skill, body: 'Neu' } });
    const list = await h.json('GET', '/api/admin/skills', { as: tenantAdmin });
    expect(list).toHaveLength(1);
    expect(list[0].body).toBe('Neu');
    expect((await h.call('DELETE', '/api/admin/skills/support-tickets', { as: tenantAdmin })).status).toBe(204);
    expect(await h.json('GET', '/api/admin/skills', { as: tenantAdmin })).toEqual([]);
    expect((await h.call('DELETE', '/api/admin/skills/support-tickets', { as: tenantAdmin })).status).toBe(404);
    const audit = await h.json('GET', '/api/admin/audit?action=skill.save');
    expect(audit.length).toBe(2);
    expect((await h.json('GET', '/api/admin/audit?action=skill.delete')).length).toBe(1);
  });

  it('workspace admins and service keys may not read or change skills', async () => {
    expect((await h.call('GET', '/api/admin/skills', { as: wsAdmin })).status).toBe(403);
    expect((await h.call('PUT', '/api/admin/skills/x', { as: wsAdmin, body: skill })).status).toBe(403);
    const key = await h.json('POST', '/api/admin/keys', {
      body: {
        name: 'skills-key',
        allWorkspaces: true,
        scopes: ['mcp', 'search:read'],
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      },
    });
    const r = await h.call('PUT', '/api/admin/skills/x', { as: `Bearer ${key.key}`, body: skill });
    expect(r.status).toBe(403);
  });

  it('refuses bad names, reserved names, own frontmatter, multi-line descriptions and oversized bodies', async () => {
    const put = (name: string, body: unknown) =>
      h.call('PUT', `/api/admin/skills/${encodeURIComponent(name)}`, { as: tenantAdmin, body });
    expect((await put('Bad Name', skill)).status).toBe(400);
    expect((await put('-x', skill)).status).toBe(400);
    expect((await put('a'.repeat(65), skill)).status).toBe(400);
    expect((await put('wissensbasis-recherche', skill)).status).toBe(409);
    expect((await put('ok', { ...skill, body: '---\nallowed-tools: Bash\n---\nText' })).status).toBe(422);
    expect((await put('ok', { ...skill, description: 'zwei\nZeilen' })).status).toBe(422);
    expect((await put('ok', { ...skill, body: 'x'.repeat(TENANT_SKILL_LIMITS.body + 1) })).status).toBe(422);
    expect((await put('ok', { ...skill, body: 'mit \u0007 Steuerzeichen' })).status).toBe(422);
    expect((await put('ok', { description: '', body: 'x' })).status).toBe(422);
    expect(await h.json('GET', '/api/admin/skills', { as: tenantAdmin })).toEqual([]);
  });

  it(`allows at most ${TENANT_SKILL_LIMITS.skills} skills; replacing one still works at the limit`, async () => {
    for (let i = 0; i < TENANT_SKILL_LIMITS.skills; i++)
      await h.json('PUT', `/api/admin/skills/s-${i}`, { as: tenantAdmin, body: skill });
    const over = await h.call('PUT', '/api/admin/skills/one-more', { as: tenantAdmin, body: skill });
    expect(over.status).toBe(409);
    await h.json('PUT', '/api/admin/skills/s-0', { as: tenantAdmin, body: { ...skill, body: 'geändert' } });
    expect(await h.json('GET', '/api/admin/skills', { as: tenantAdmin })).toHaveLength(TENANT_SKILL_LIMITS.skills);
  });
});
