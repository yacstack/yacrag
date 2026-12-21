import { randomBytes } from 'node:crypto';
import { log, safeEqual, sha256 } from '@yacrag/core';
import { withoutTrailingSlashes } from '@yacrag/shared';
import { QUEUES, type PushJob, type SyncJob } from '@yacrag/db-rag';
import { ServiceError, notFound } from './errors.ts';
import type { Runtime } from './runtime.ts';

const base = (publicUrl: string) => withoutTrailingSlashes(publicUrl);

/** URL an external system calls to start a sync of the source (with the source's webhook token). */
export const sourceHookUrl = (publicUrl: string, connectorId: string) =>
  `${base(publicUrl)}/api/hooks/sources/${connectorId}`;

/** URL Microsoft Graph sends change notifications of a SharePoint source to. */
export const graphHookUrl = (publicUrl: string, connectorId: string) =>
  `${base(publicUrl)}/api/hooks/graph/${connectorId}`;

/** A new webhook token: shown once, stored as SHA-256 only. */
export function newWebhookToken(): { token: string; hash: string } {
  const token = `kbwh_${randomBytes(32).toString('base64url')}`;
  return { token, hash: sha256(token) };
}

/** A random secret Graph echoes in every notification (`clientState`, at most 128 characters). */
export const newClientState = () => randomBytes(32).toString('base64url');

/**
 * Queues a sync run of a source. The singleton key keeps one queued run per source, so a burst of events
 * becomes one run; a run that finds the source busy queues itself again (worker, `trigger: 'webhook'`).
 */
export async function queueSync(rt: Runtime, connectorId: string, trigger: SyncJob['trigger']) {
  const job: SyncJob = { connectorId, trigger };
  return rt.jobs.send(QUEUES.sync, job, { singletonKey: connectorId });
}

/** Asks the worker to create, renew or remove the change subscriptions of one source (or of all). */
export async function queuePush(rt: Runtime, connectorId?: string) {
  const job: PushJob = connectorId ? { connectorId } : {};
  return rt.jobs.send(QUEUES.push, job, connectorId ? { singletonKey: connectorId } : undefined);
}

/** One item of a Graph change notification (`value[]`). */
export interface GraphNotification {
  subscriptionId?: string;
  clientState?: string;
}

/**
 * Incoming webhooks. They carry no user session: a source's webhook token, or the `clientState` of a Graph
 * subscription, is the only proof. Both only ever start a sync of that one source.
 */
export class HookService {
  constructor(private readonly rt: Runtime) {}

  /** Generic webhook: a valid token starts a sync of the source. Unknown source and wrong token look alike. */
  async source(connectorId: string, token: string | null): Promise<{ queued: boolean }> {
    const c = await this.rt.app.connectors.get(connectorId);
    if (!c?.webhookHash || !token || !safeEqual(sha256(token), c.webhookHash)) {
      throw new ServiceError(401, 'invalid_token', 'Webhook-Token ungültig');
    }
    if (c.paused) return { queued: false };
    await queueSync(this.rt, c.id, 'webhook');
    log('info', 'hook.sync', { connectorId: c.id, via: 'webhook' });
    return { queued: true };
  }

  /** Whether Graph may validate a subscription for this source (a SharePoint source with push switched on). */
  async graphEnabled(connectorId: string): Promise<boolean> {
    const c = await this.rt.app.connectors.get(connectorId);
    return Boolean(c && c.type === 'sharepoint' && (c.config as { push?: boolean }).push);
  }

  /**
   * Graph change notifications: every item must name one of the source's subscriptions and carry its
   * `clientState`; one valid item starts a delta sync. Returns how many items were accepted.
   */
  async graph(connectorId: string, items: GraphNotification[]): Promise<number> {
    if (!(await this.graphEnabled(connectorId))) throw notFound();
    const subs = (await this.rt.state.pushState(connectorId))?.subscriptions ?? [];
    const valid = items.filter((n) => {
      const sub = subs.find((s) => s.id === n.subscriptionId);
      return Boolean(sub && n.clientState && safeEqual(n.clientState, sub.clientState));
    });
    if (valid.length < items.length)
      log('warn', 'hook.graph_rejected', { connectorId, rejected: items.length - valid.length });
    const c = await this.rt.app.connectors.get(connectorId);
    if (valid.length && c && !c.paused) {
      await queueSync(this.rt, connectorId, 'webhook');
      log('info', 'hook.sync', { connectorId, via: 'graph', notifications: valid.length });
    }
    return valid.length;
  }
}
