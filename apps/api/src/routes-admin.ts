import { Hono } from 'hono';
import { z } from 'zod';
import {
  ConnectorCreate,
  ConnectorInput,
  SCHEDULE_ONCE,
  GroupMappingInput,
  SWITCHABLE_SOURCE_TYPES,
  InviteInput,
  KnowledgeBaseInput,
  RoleGrantInput,
  ServiceKeyInput,
  WorkspaceCreateInput,
  WorkspaceInput,
  Appearance,
  DocumentTypeLabels,
  HybridSearch,
  isTimeZone,
  PROMPT_DEFAULTS,
  type PromptKey,
} from '@yacrag/shared';
import { missingSourceTypes, type Runtime } from '@yacrag/services';
import type { Services } from './app.ts';
import { body, localeOf, query, uuid, who, type Env } from './http.ts';

/** A domain or IP for the domain lists; scheme, path and `*.` are stripped when saved. */
const SourceDomain = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[\p{L}\p{N}.:[\]-]+(?::\d+)?(?:\/.*)?$/iu, 'Domain wie example.org');

const SettingsPatch = z
  .object({
    documentTypes: z.array(z.string().min(1).max(100)).min(1),
    /** Labels of the document types per UI language (display only); the whole map, replaces the stored one. */
    documentTypeLabels: DocumentTypeLabels.refine((x) => Object.keys(x).length <= 200, 'Höchstens 200 Dokumentarten'),
    chunking: z.record(z.string(), z.unknown()).nullable(),
    metatagBlocklist: z.array(z.string().max(200)),
    chatRetentionDays: z.number().int().min(1).max(3650),
    analyticsEnabled: z.boolean(),
    analyticsCategories: z.array(z.string().trim().min(1).max(100)).max(50),
    /** Super admin only: display name of the instance; null = `INSTANCE_NAME`. */
    instanceName: z.string().trim().min(1).max(100).nullable(),
    /** Super admin only: domains for sources of workspace admins (`example.org` covers its subdomains). */
    sourceDomainAllow: z.array(SourceDomain).max(500),
    sourceDomainDeny: z.array(SourceDomain).max(500),
    /** Super admin only: source types switched off for the whole instance. */
    sourceTypesDisabled: z.array(z.enum(SWITCHABLE_SOURCE_TYPES)).max(SWITCHABLE_SOURCE_TYPES.length),
    /** Time zone of the cron schedules of sources, e.g. `Europe/Berlin`. */
    scheduleTimezone: z.string().trim().min(1).max(100).refine(isTimeZone, 'Unbekannte Zeitzone'),
    appearance: Appearance,
    hybridSearch: HybridSearch,
    /** Models of the LLM provider offered in the chat besides the default; null = every chat model of the provider. */
    chatModels: z.array(z.string().trim().min(1).max(200)).max(100).nullable(),
    /** Model a new chat starts with; null = `LLM_MODEL`. */
    defaultChatModel: z.string().trim().min(1).max(200).nullable(),
    /** System prompt of every chat; empty = none. */
    chatSystemPrompt: z.string().max(20_000),
    /** Instructions to the language model (Einstellungen → Prompts); empty = default. */
    prompts: z
      .object(
        Object.fromEntries(Object.keys(PROMPT_DEFAULTS).map((k) => [k, z.string().max(20_000)])) as Record<
          PromptKey,
          z.ZodString
        >,
      )
      .partial(),
  })
  .partial();

const ConnectorPatch = ConnectorInput.partial().extend({ confirmReadableByAll: z.literal(true).optional() });

/** Administration; every handler checks the role itself through the services (service keys: 403 user_required). */
export function adminRoutes(rt: Runtime, svc: Services) {
  const r = new Hono<Env>();
  const a = svc.admin;
  /** The settings plus what this build lacks, so the web app offers no source type that cannot work. */
  const withBuild = <T extends object>(settings: T) => ({
    ...settings,
    sourceTypesMissing: missingSourceTypes(rt.ext),
  });

  r.get('/api/admin/workspaces', async (c) => c.json(await a.workspaces(who(c))));
  r.post('/api/admin/workspaces', async (c) =>
    c.json(await a.createWorkspace(who(c), await body(c, WorkspaceCreateInput), localeOf(c)), 201),
  );
  r.put('/api/admin/workspaces/:id', async (c) => {
    await a.updateWorkspace(who(c), uuid(c.req.param('id')), await body(c, WorkspaceInput));
    return c.body(null, 204);
  });
  r.delete('/api/admin/workspaces/:id', async (c) => {
    await a.deleteWorkspace(who(c), uuid(c.req.param('id')));
    return c.body(null, 202);
  });
  r.get('/api/admin/workspaces/:id/members', async (c) => c.json(await a.members(who(c), uuid(c.req.param('id')))));
  r.get('/api/admin/workspaces/:id/invites', async (c) => c.json(await a.invites(who(c), uuid(c.req.param('id')))));
  r.post('/api/admin/workspaces/:id/invites', async (c) =>
    c.json(await a.invite(who(c), uuid(c.req.param('id')), await body(c, InviteInput), localeOf(c)), 201),
  );
  r.post('/api/admin/workspaces/:id/invites/:inviteId/resend', async (c) =>
    c.json(await a.resendInvite(who(c), uuid(c.req.param('id')), uuid(c.req.param('inviteId')), localeOf(c))),
  );
  r.delete('/api/admin/workspaces/:id/invites/:inviteId', async (c) => {
    await a.revokeInvite(who(c), uuid(c.req.param('id')), uuid(c.req.param('inviteId')));
    return c.body(null, 204);
  });

  r.post('/api/admin/kbs', async (c) => c.json(await svc.kbs.create(who(c), await body(c, KnowledgeBaseInput)), 201));
  r.get('/api/admin/kbs/folders', async (c) => {
    const q = query(c, z.object({ workspaceId: z.uuid(), sourceId: z.string().min(1).max(100) }));
    return c.json(await svc.kbs.folders(who(c), q.workspaceId, q.sourceId));
  });
  r.put('/api/admin/kbs/:id', async (c) =>
    c.json(await svc.kbs.update(who(c), uuid(c.req.param('id')), await body(c, KnowledgeBaseInput))),
  );
  r.delete('/api/admin/kbs/:id', async (c) => {
    await svc.kbs.delete(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });

  r.get('/api/admin/roles', async (c) => c.json(await a.roleGrants(who(c))));
  r.post('/api/admin/roles', async (c) =>
    c.json(await a.grantRole(who(c), await body(c, RoleGrantInput), localeOf(c)), 201),
  );
  r.post('/api/admin/roles/:id/resend', async (c) =>
    c.json(await a.resendRole(who(c), uuid(c.req.param('id')), localeOf(c))),
  );
  r.delete('/api/admin/roles/:id', async (c) => {
    await a.revokeRole(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });

  r.get('/api/admin/mappings', async (c) => c.json(await a.mappings(who(c))));
  r.post('/api/admin/mappings', async (c) =>
    c.json(await a.createMapping(who(c), await body(c, GroupMappingInput)), 201),
  );
  r.delete('/api/admin/mappings/:id', async (c) => {
    await a.deleteMapping(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });
  r.post('/api/admin/group-sync', async (c) => c.json(await a.triggerGroupSync(who(c)), 202));
  r.get('/api/admin/users', async (c) => c.json(await a.users(who(c))));
  r.post('/api/admin/users/:id/lock', async (c) => c.json(await a.setLocked(who(c), c.req.param('id'), true)));
  r.post('/api/admin/users/:id/unlock', async (c) => c.json(await a.setLocked(who(c), c.req.param('id'), false)));
  /** Mail for a new password of a local account; without a mail server the super admin gets the link. */
  r.post('/api/admin/users/:id/password-reset', async (c) =>
    c.json(await a.resetPassword(who(c), c.req.param('id'), localeOf(c))),
  );

  r.get('/api/admin/mail', (c) => c.json(a.mailState(who(c))));
  r.post('/api/admin/mail/test', async (c) =>
    c.json(await a.sendTestMail(who(c), (await body(c, z.object({ to: z.email().max(320) }))).to, localeOf(c))),
  );

  r.get('/api/admin/connectors', async (c) => c.json(await a.connectors(who(c))));
  r.post('/api/admin/connectors', async (c) => {
    const raw = (await c.req.raw
      .clone()
      .json()
      .catch(() => ({}))) as Record<string, unknown>;
    const input = await body(c, ConnectorCreate);
    // Website sources fetch once unless the request names a schedule (Zod would fill in the 15-minute default).
    if (input.type === 'web' && !('scheduleMinutes' in raw)) input.scheduleMinutes = SCHEDULE_ONCE;
    return c.json(await a.createConnector(who(c), input), 201);
  });
  r.post('/api/admin/connectors/test', async (c) =>
    c.json(await a.testConnector(who(c), { def: await body(c, ConnectorInput) })),
  );
  r.get('/api/admin/connectors/:id', async (c) => c.json(await a.connectorDetail(who(c), c.req.param('id'))));
  r.get('/api/admin/connectors/:id/runs/:runId', async (c) =>
    c.json(await a.syncRun(who(c), c.req.param('id'), c.req.param('runId'))),
  );
  r.patch('/api/admin/connectors/:id', async (c) => {
    const raw = (await c.req.raw
      .clone()
      .json()
      .catch(() => ({}))) as Record<string, unknown>;
    const parsed = await body(c, ConnectorPatch);
    // Zod fills defaults (paused, scheduleMinutes) for absent keys; a PATCH changes only what was sent.
    const patch = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in raw)) as typeof parsed;
    return c.json(await a.updateConnector(who(c), c.req.param('id'), patch));
  });
  r.delete('/api/admin/connectors/:id', async (c) => {
    const { keepDocuments } = query(c, z.object({ keepDocuments: z.enum(['true', 'false']).default('false') }));
    await a.deleteConnector(who(c), c.req.param('id'), { keepDocuments: keepDocuments === 'true' });
    return c.body(null, 202);
  });
  r.post('/api/admin/connectors/:id/sync', async (c) => {
    const { full, reindex } = query(
      c,
      z.object({
        full: z.enum(['true', 'false']).default('false'),
        reindex: z.enum(['true', 'false']).default('false'),
      }),
    );
    return c.json(await a.sync(who(c), c.req.param('id'), full === 'true', reindex === 'true'), 202);
  });
  r.post('/api/admin/connectors/:id/sync/cancel', async (c) => {
    await a.cancelSync(who(c), c.req.param('id'));
    return c.body(null, 202);
  });
  r.post('/api/admin/connectors/:id/webhook', async (c) =>
    c.json(await a.createWebhook(who(c), c.req.param('id')), 201),
  );
  r.delete('/api/admin/connectors/:id/webhook', async (c) => {
    await a.deleteWebhook(who(c), c.req.param('id'));
    return c.body(null, 204);
  });
  r.post('/api/admin/connectors/:id/test', async (c) =>
    c.json(await a.testConnector(who(c), { id: c.req.param('id') })),
  );

  r.get('/api/admin/keys', async (c) => c.json(await a.keys(who(c))));
  r.post('/api/admin/keys', async (c) => c.json(await a.createKey(who(c), await body(c, ServiceKeyInput)), 201));
  r.delete('/api/admin/keys/:id', async (c) => {
    await a.revokeKey(who(c), uuid(c.req.param('id')));
    return c.body(null, 204);
  });

  r.get('/api/admin/settings', async (c) => {
    who(c);
    return c.json(withBuild(await a.settings()));
  });
  r.put('/api/admin/settings', async (c) =>
    c.json(withBuild(await a.updateSettings(who(c), await body(c, SettingsPatch)))),
  );
  /** Every model the LLM provider offers (to choose the chat models from). */
  r.get('/api/admin/llm-models', async (c) => c.json(await a.llmModels(who(c))));

  /** Questions and answers of the chats, anonymous (workspace admins: their workspaces; tenant admins: all). */
  r.get('/api/admin/analytics', async (c) => {
    const q = query(
      c,
      z.object({
        workspaceId: z.uuid().optional(),
        days: z.coerce.number().int().min(1).max(3650).optional(),
        rating: z.enum(['up', 'down', 'none']).optional(),
        notFound: z.enum(['true', 'false']).optional(),
        /** A category; empty = not categorized yet. */
        category: z.string().max(100).optional(),
        kbId: z.uuid().optional(),
        q: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    );
    return c.json(await svc.chat.analytics(who(c), { ...q, notFound: q.notFound === 'true', q: q.q || undefined }));
  });
  /**
   * Sorts the not yet categorized questions (up to 100 per call) with the language model; `redo: true` first clears
   * the categories in the scope, e.g. after the category list changed. The client calls again while `remaining > 0`.
   */
  r.post('/api/admin/analytics/categorize', async (c) => {
    const b = await body(c, z.object({ workspaceId: z.uuid().optional(), redo: z.boolean().optional() }));
    return c.json(await svc.chat.categorize(who(c), b));
  });
  r.get('/api/admin/audit', async (c) => {
    const q = query(
      c,
      z.object({
        limit: z.coerce.number().int().min(1).max(1000).default(200),
        actor: z.string().optional(),
        action: z.string().optional(),
      }),
    );
    return c.json(await a.auditLog(who(c), q));
  });

  r.post('/api/admin/retag', async (c) => c.json(await a.retag(who(c)), 202));

  return r;
}
