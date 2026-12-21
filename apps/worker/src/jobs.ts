import { createGroupSource, syncAllGroups } from '@yacrag/auth';
import {
  SubscriptionGoneError,
  agentPrefix,
  copyKeys,
  copyPrefix,
  isPushCapable,
  pushPrefix,
  uploadPrefix,
} from '@yacrag/connectors';
import { SourceUnreachableError, log } from '@yacrag/core';
import type { StoredConnector } from '@yacrag/db-app';
import {
  QUEUES,
  type CleanupJob,
  type IngestJob,
  type PushJob,
  type PushSubscription,
  type SyncJob,
  type TaskJob,
} from '@yacrag/db-rag';
import { BUILTIN_SOURCE_TYPES, cronDue, type SyncStatus } from '@yacrag/shared';
import {
  AdminService,
  graphHookUrl,
  missingSourceTypes,
  newClientState,
  research,
  type Runtime,
} from '@yacrag/services';
import { Indexer, type IndexerOptions } from './indexer.ts';

/**
 * Job handlers. Every handler is idempotent: the job queue may deliver a job again after a crash.
 */
/** Thrown inside the sync loop when an admin cancelled the run. */
class SyncCancelled extends Error {
  constructor() {
    super('Abgebrochen');
    this.name = 'SyncCancelled';
  }
}

export function createHandlers(rt: Runtime, opts: IndexerOptions = {}) {
  const indexer = new Indexer(rt, opts);
  const missing = missingSourceTypes(rt.ext);

  async function deletePrefix(prefix: string) {
    let n = 0;
    for await (const o of rt.storage.list(prefix)) {
      await rt.storage.delete(o.key);
      n++;
    }
    return n;
  }

  /** Every minute: due sources get a `sync` job; singleton per source, so a slow run is not queued twice. */
  async function syncTick() {
    const stale = await rt.state.recoverStale();
    if (stale.length) log('warn', 'sync.stale_recovered', { connectorIds: stale });
    const last = await rt.state.lastStarts();
    const now = Date.now();
    const { sourceTypesDisabled, scheduleTimezone } = await new AdminService(rt).settings();
    const off = [...sourceTypesDisabled, ...missing];
    for (const c of await rt.app.connectors.list()) {
      if (c.paused || (BUILTIN_SOURCE_TYPES as readonly string[]).includes(c.type)) continue;
      if (!c.scheduleCron && c.scheduleMinutes <= 0) continue;
      if (off.includes(c.type)) continue;
      const started = last.get(c.id);
      // Cron: due once a fire time has passed since the last start. Interval: scheduleMinutes since the last start.
      if (c.scheduleCron) {
        if (!cronDue(c.scheduleCron, started, new Date(now), scheduleTimezone)) continue;
      } else if (started && now - started.getTime() < c.scheduleMinutes * 60_000) continue;
      const job: SyncJob = { connectorId: c.id, trigger: 'schedule' };
      await rt.jobs.send(QUEUES.sync, job, { singletonKey: c.id });
    }
  }

  /**
   * One sync run (FR-CON-10…15): one run per source (sync lock), unchanged versions skipped, deletions only
   * after a complete listing, cursor stored at the end. An unreachable source deletes nothing.
   */
  async function sync(job: SyncJob, signal?: AbortSignal) {
    const def = await rt.app.connectors.get(job.connectorId);
    if (!def) return { skipped: 'connector gone' };
    // Not in this build: nothing is read and nothing deleted, the documents stay searchable.
    if (missing.includes(def.type)) return { skipped: 'type not available' };
    // Switched off by the super admin: no run at all (also for webhooks and runs queued before).
    if ((await new AdminService(rt).settings()).sourceTypesDisabled.includes(def.type))
      return { skipped: 'type disabled' };
    const lock = await rt.state.tryLock(def.id);
    if (!lock && job.trigger === 'webhook') {
      // A change arrived while a run was busy; that run may have listed past it, so try again shortly.
      await rt.jobs.send(QUEUES.sync, job, { singletonKey: def.id, startAfter: 30 });
      return { deferred: 'running' };
    }
    if (!lock) {
      await rt.state.markSkipped(def.id);
      return { skipped: 'running' };
    }
    const runId = await rt.state.start(def.id);
    const stats = { added: 0, updated: 0, deleted: 0, failed: 0 };
    // Unchanged versions are skipped, except for tasks (reindex/retag) and an explicit reindex of the source.
    const force = job.trigger === 'task' || job.reindex === true;
    // Live progress for the dashboard, written at most every 2 s.
    let checked = 0;
    // Size estimate, only for full runs: an incremental run lists just the changes.
    let expected: number | null = null;
    let lastProgress = Date.now();
    // Cancel (admin): read with every progress write, so at most 2 seconds after the current document.
    let cancelled = false;
    const report = async () => {
      if (Date.now() - lastProgress < 2000) return;
      lastProgress = Date.now();
      cancelled = (await rt.state.progress(def.id, { ...stats, checked, expected }).catch(() => false)) || cancelled;
      if (cancelled) throw new SyncCancelled();
    };
    try {
      const conn = indexer.connectorFor(def);
      const ctx = await indexer.context(def);
      const full = Boolean(job.full) || conn.mode === 'snapshot';
      const cursor = full ? null : await rt.state.cursor(def.id);
      const known = await rt.docs.versionsByConnector(def.id);
      if (full) expected = known.size;
      // keepCopy: which originals already have a copy, so unchanged documents get one once.
      const copying = Indexer.keepsCopy(def);
      const copied = copying ? await indexer.copySegments(def.id).catch(() => null) : null;
      lastProgress = 0;
      await report();
      const seen = new Set<string>();
      let nextCursor = cursor;
      for await (const ev of conn.listChanges(cursor, { full, signal })) {
        if (signal?.aborted) throw new Error('Zeitlimit erreicht');
        if (ev.op === 'cursor') {
          nextCursor = ev.cursor;
          continue;
        }
        if (ev.op === 'delete') {
          if (await rt.docs.tx((cl) => rt.docs.deleteByExternal(cl, def.id, ev.ref.externalId))) {
            stats.deleted++;
            await rt.docs
              .log(def.id, 'info', 'Entfernt: nicht mehr in der Quelle', ev.ref.externalId)
              .catch(() => undefined);
          }
          if (copying) await indexer.dropCopy(def.id, ev.ref.externalId);
          await report();
          continue;
        }
        seen.add(ev.ref.externalId);
        if (ev.op === 'keep') continue;
        checked++;
        if (!force && ev.version && known.get(ev.ref.externalId) === ev.version) {
          if (copied && !copied.has(copyKeys(def.id, ev.ref.externalId).segment))
            await indexer.copyOnly(def, conn, ev.ref);
          await report();
          continue;
        }
        const out = await indexer.indexOne(def, conn, ev.ref, ctx);
        if (out.kind === 'failed') stats.failed++;
        else if (out.kind === 'added') stats.added++;
        else if (out.kind === 'updated') stats.updated++;
        await report();
      }
      // The listing was complete: whatever the source no longer has goes (snapshot or full run).
      if (full) {
        for (const id of known.keys()) {
          if (seen.has(id)) continue;
          if (await rt.docs.tx((cl) => rt.docs.deleteByExternal(cl, def.id, id))) {
            stats.deleted++;
            await rt.docs.log(def.id, 'info', 'Entfernt: nicht mehr in der Quelle', id).catch(() => undefined);
          }
          if (copying) await indexer.dropCopy(def.id, id);
        }
      }
      await rt.state.setCursor(lock, def.id, nextCursor);
      lastProgress = 0;
      await report();
      const message = stats.failed ? `${stats.failed} Dokument(e) fehlgeschlagen, siehe Verarbeitungslog` : null;
      await rt.state.finish(def.id, runId, 'ok', stats, message);
      log('info', 'sync.done', { connectorId: def.id, ...stats });
      return stats;
    } catch (e) {
      // Cancelled by an admin: no delete sweep, no new cursor, no retry.
      if (e instanceof SyncCancelled) {
        await rt.state.finish(def.id, runId, 'cancelled', stats, 'Abgebrochen');
        log('info', 'sync.cancelled', { connectorId: def.id, ...stats });
        return { status: 'cancelled' as const };
      }
      const unreachable = e instanceof SourceUnreachableError;
      const status: SyncStatus = unreachable ? (e.reauth ? 'reauth_required' : 'unreachable') : 'error';
      await rt.state.finish(def.id, runId, status, stats, (e as Error).message.slice(0, 1000));
      log(unreachable ? 'warn' : 'error', 'sync.failed', { connectorId: def.id, status, error: e as Error });
      if (!unreachable) throw e; // retry with backoff; unreachable waits for the next schedule
      return { status };
    } finally {
      await lock.release();
    }
  }

  /** One document right away: wiki save, push item, agent upload (FR-WIK-06, FR-CON-16). */
  async function ingest(job: IngestJob) {
    const def = (await rt.app.connectors.get(job.connectorId)) ?? (await indexer.ensureBuiltin(job.connectorId));
    const builtin = Indexer.builtinWorkspace(job.connectorId);
    // Push items: into „Uploads“ or the wiki they carry `pushId`; items of the old `api-<ws>` source are their own ID.
    const pushId = job.pushId ?? (builtin?.type === 'api' ? job.externalId : null);
    const pushWs = pushId !== null && builtin ? builtin.workspaceId : null;
    if (!def) {
      log('warn', 'ingest.no_connector', { connectorId: job.connectorId });
      return { skipped: 'connector gone' };
    }
    if (job.op === 'delete') {
      const gone = await rt.docs.tx((cl) => rt.docs.deleteByExternal(cl, def.id, job.externalId));
      if (pushWs && pushId !== null) await rt.push.remove(pushWs, pushId);
      return { deleted: gone };
    }
    const conn = indexer.connectorFor(def);
    const out = await indexer.indexOne(def, conn, { externalId: job.externalId }, await indexer.context(def));
    if (pushWs && pushId !== null) {
      await rt.push.set(pushWs, pushId, {
        status:
          out.kind === 'failed'
            ? 'failed'
            : out.kind === 'skipped'
              ? 'skipped'
              : out.kind === 'blocked'
                ? 'blocked'
                : 'indexed',
        documentId: out.kind === 'failed' ? null : out.documentId,
        message: out.kind === 'failed' || out.kind === 'blocked' ? out.message : null,
      });
    }
    if (out.kind === 'failed' && !pushWs) throw new Error(out.message); // retry; push items report the failure instead
    return out;
  }

  /**
   * Change notifications of SharePoint sources (Graph): one subscription per library while push is on and the
   * source is not paused, renewed when less than 3 days are left, removed otherwise. Polling on the schedule
   * stays the fallback, so a failure here only costs speed; it is shown on the source.
   */
  async function push(job: PushJob) {
    if (missing.includes('sharepoint')) return { sources: 0 };
    const defs = (await rt.app.connectors.list()).filter(
      (c) => c.type === 'sharepoint' && (!job.connectorId || c.id === job.connectorId),
    );
    for (const def of defs) await pushOne(def);
    return { sources: defs.length };
  }

  async function pushOne(def: StoredConnector) {
    const state = await rt.state.pushState(def.id);
    const subs = state?.subscriptions ?? [];
    const wanted = !def.paused && Boolean((def.config as { push?: boolean }).push);
    if (!wanted && !subs.length) {
      if (state) await rt.state.setPushState(def.id, null);
      return;
    }
    const conn = indexer.connectorFor(def);
    if (!isPushCapable(conn)) return;
    const alive = (s: PushSubscription) => Date.parse(s.expiresAt) > Date.now();
    const message = (e: unknown) => (e as Error).message.slice(0, 500);
    let kept: PushSubscription[] = [];
    let error: string | null = null;
    try {
      if (!wanted) {
        for (const s of subs) await conn.unsubscribe(s.id);
        await rt.state.setPushState(def.id, null);
        log('info', 'push.removed', { connectorId: def.id, subscriptions: subs.length });
        return;
      }
      if (!rt.c.PUBLIC_URL.startsWith('https://'))
        throw new Error('Push braucht eine öffentliche https-Adresse (PUBLIC_URL)');
      const resources = await conn.pushResources();
      for (const s of subs.filter((x) => !resources.includes(x.resource))) await conn.unsubscribe(s.id);
      const until = new Date(Date.now() + conn.subscriptionDays * 86400_000);
      for (const resource of resources) {
        const s = subs.find((x) => x.resource === resource);
        try {
          if (s && Date.parse(s.expiresAt) - Date.now() > 3 * 86400_000) {
            kept.push(s);
            continue;
          }
          if (s) {
            try {
              kept.push({ ...s, ...(await conn.renewSubscription(s.id, until)) });
              continue;
            } catch (e) {
              if (!(e instanceof SubscriptionGoneError)) throw e; // subscribe again
            }
          }
          const clientState = newClientState();
          const created = await conn.subscribe(resource, graphHookUrl(rt.c.PUBLIC_URL, def.id), clientState, until);
          kept.push({ id: created.id, resource, clientState, expiresAt: created.expiresAt });
        } catch (e) {
          error = message(e);
          if (s && alive(s)) kept.push(s);
        }
      }
    } catch (e) {
      error = message(e);
      kept = subs.filter(alive);
    }
    await rt.state.setPushState(def.id, { subscriptions: kept, checkedAt: new Date().toISOString(), error });
    log(error ? 'warn' : 'info', 'push.checked', { connectorId: def.id, subscriptions: kept.length, error });
  }

  /** IdP groups → memberships for everyone (FR-IAM-06); lost access cancels open tasks (FR-IAM-08). */
  async function groupSync() {
    const source = createGroupSource(rt.c, rt.idp);
    if (!source) return { skipped: 'no group source' };
    const res = await syncAllGroups(rt.app, source);
    for (const uid of res.lostAll) await rt.tasks.cancelAllOf(uid);
    log('info', 'groups.synced', { checked: res.checked, lostAll: res.lostAll.length, failed: res.failed });
    return res;
  }

  async function cleanup(job: CleanupJob) {
    if (job.kind === 'connector-deleted') {
      const n = await rt.docs.deleteConnector(job.connectorId);
      if (job.connectorId.startsWith('api-')) await deletePrefix(`${pushPrefix(job.connectorId.slice(4))}/`);
      else if (job.connectorId.startsWith('upload-')) await deletePrefix(`${uploadPrefix(job.connectorId.slice(7))}/`);
      else await deletePrefix(`${agentPrefix(job.connectorId)}/`);
      await deletePrefix(`${copyPrefix(job.connectorId)}/`);
      return { documents: n };
    }
    if (job.kind === 'connector-copies') return { copies: await deletePrefix(`${copyPrefix(job.connectorId)}/`) };
    if (job.kind === 'workspace-deleted') return { documents: await rt.docs.removeWorkspace(job.workspaceId) };
    return { documents: await rt.docs.setWorkspaces(job.connectorId, job.workspaceIds) };
  }

  /** Chat history after the retention period, expired drafts, expired sessions and links of local accounts (FR-CHT-10, FR-DOC-05). */
  async function retention() {
    const settings = await new AdminService(rt).settings();
    const days = settings.chatRetentionDays ?? rt.c.CHAT_RETENTION_DAYS;
    const chats = await rt.app.chats.deleteOlderThan(new Date(Date.now() - days * 86400_000));
    let drafts = 0;
    for (const d of await rt.app.drafts.expired(new Date())) {
      for (const k of await rt.app.drafts.delete(d.id, d.userId)) await rt.storage.delete(k).catch(() => undefined);
      drafts++;
    }
    const accounts = await rt.app.localAccounts.cleanup();
    log('info', 'retention.done', { chats, drafts, accounts });
    return { chats, drafts, accounts };
  }

  /**
   * Long tasks (FR-MCP-08): reindex/retag run a forced full sync per source, sync (bulk import) a full sync of one
   * source that skips unchanged documents; research answers from search results. A task still waiting for its
   * confirmation (`input_required`) does not run.
   */
  async function task(job: TaskJob) {
    const t = await rt.tasks.getAny(job.taskId);
    if (!t || t.status !== 'working') return { skipped: true };
    try {
      if (job.kind === 'reindex' || job.kind === 'retag' || job.kind === 'sync') {
        const only = job.input.connectorId as string | undefined;
        if (job.kind === 'sync' && !only) throw new Error('connectorId fehlt');
        const defs = (await rt.app.connectors.list()).filter((c) => !only || c.id === only);
        const runs: Record<string, unknown>[] = [];
        let i = 0;
        for (const def of defs) {
          if (await rt.tasks.isCancelled(job.taskId)) return rt.tasks.update(job.taskId, { status: 'cancelled' });
          await rt.tasks.update(job.taskId, { statusMessage: `${++i}/${defs.length}: ${def.name}` });
          const trigger = job.kind === 'sync' ? 'manual' : 'task';
          const out = await sync({ connectorId: def.id, trigger, full: true, taskId: job.taskId });
          runs.push({ connectorId: def.id, name: def.name, ...(out as object) });
        }
        await rt.tasks.update(job.taskId, { status: 'completed', result: { sources: defs.length, runs } });
        return;
      }
      if (job.kind === 'research') {
        const access = t.owner.startsWith('key:') ? null : await rt.app.memberships.accessOf(t.owner);
        const allowed = (job.input.workspaceIds as string[]).filter(
          (w) => !access || access.workspaces.some((x) => x.id === w),
        );
        const principal = {
          kind: 'user' as const,
          id: t.owner,
          name: t.owner,
          tenantRoles: [],
          scopes: null,
          actorType: 'mcp_client' as const,
          workspaces: allowed.map((id) => ({ id, name: id, role: 'member' as const })),
        };
        const result = await research(rt, principal, String(job.input.query));
        // Cancelled meanwhile (tasks/cancel, lost access): the result is dropped.
        if (await rt.tasks.isCancelled(job.taskId)) return;
        await rt.tasks.update(job.taskId, { status: 'completed', result });
      }
    } catch (e) {
      await rt.tasks.update(job.taskId, { status: 'failed', error: (e as Error).message.slice(0, 1000) });
    }
  }

  return { syncTick, sync, ingest, push, groupSync, cleanup, retention, task, indexer };
}
