import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { sharepointSite } from '@yacrag/shared';
import {
  SubscriptionGoneError,
  ensureOk,
  fetchWithRetry,
  readBodyLimited,
  readJsonLimited,
  type ConnectorFactory,
  type ConnectorLimits,
  type PushCapable,
} from '@yacrag/connectors';

export interface SharepointConfig {
  tenantId: string;
  /** e.g. `contoso.sharepoint.com:/sites/hr` or a site id. */
  site: string;
  /** Libraries (drive names); empty = all document libraries of the site. */
  drives?: string[];
  /** application: client credentials (Sites.Read.All / Sites.Selected); delegated: refresh token of one account. */
  auth: 'application' | 'delegated';
}

export interface SharepointSecrets {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
}

interface DriveItem {
  id: string;
  name: string;
  deleted?: unknown;
  file?: { mimeType?: string };
  folder?: unknown;
  eTag?: string;
  cTag?: string;
  webUrl?: string;
  lastModifiedDateTime?: string;
  createdDateTime?: string;
  createdBy?: { user?: { displayName?: string } };
  lastModifiedBy?: { user?: { displayName?: string } };
  parentReference?: { driveId?: string; path?: string };
}

const GRAPH = 'https://graph.microsoft.com/v1.0';

/** Microsoft Graph maximum for drive item subscriptions is 42,300 minutes (~29.4 days); stay below it. */
const GRAPH_SUBSCRIPTION_DAYS = 28;

export class GraphError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

/**
 * SharePoint/OneDrive over Microsoft Graph with delta query (FR-CON-02). Cursor = one deltaLink per drive (JSON).
 * Delegated: an expired or revoked refresh token sets "Anmeldung erneuern", never deletes (FR-CON-03).
 */
export class SharepointConnector implements Connector, PushCapable {
  readonly type = 'sharepoint' as const;
  readonly mode = 'delta' as const;
  readonly subscriptionDays = GRAPH_SUBSCRIPTION_DAYS;
  private token: { value: string; until: number } | null = null;
  private siteId: string | null = null;
  private readonly maxBytes: number;

  constructor(
    readonly id: string,
    private readonly cfg: SharepointConfig,
    private readonly secrets: SharepointSecrets,
    /** Delegated: Entra rotates refresh tokens; the new one must be stored. */
    private readonly onSecrets?: (s: SharepointSecrets) => Promise<void>,
    limits: ConnectorLimits = {},
  ) {
    this.maxBytes = limits.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const body = new URLSearchParams({ client_id: this.secrets.clientId, client_secret: this.secrets.clientSecret });
    if (this.cfg.auth === 'application') {
      body.set('grant_type', 'client_credentials');
      body.set('scope', 'https://graph.microsoft.com/.default');
    } else {
      if (!this.secrets.refreshToken) throw new SourceUnreachableError('Anmeldung erneuern: kein Refresh-Token', true);
      body.set('grant_type', 'refresh_token');
      body.set('refresh_token', this.secrets.refreshToken);
      body.set('scope', 'offline_access Sites.Read.All Files.Read.All');
    }
    const res = await fetchWithRetry(
      `https://login.microsoftonline.com/${this.cfg.tenantId}/oauth2/v2.0/token`,
      { method: 'POST', body },
      { label: 'Entra' },
    );
    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
      error?: string;
    };
    if (!res.ok || !json.access_token) {
      throw new SourceUnreachableError(
        `Anmeldung an Graph fehlgeschlagen: ${json.error ?? res.status}`,
        json.error === 'invalid_grant' || res.status === 400 || res.status === 401,
      );
    }
    if (json.refresh_token && json.refresh_token !== this.secrets.refreshToken && this.onSecrets) {
      this.secrets.refreshToken = json.refresh_token;
      await this.onSecrets(this.secrets);
    }
    this.token = { value: json.access_token, until: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async graph<T>(urlOrPath: string): Promise<T> {
    const url = urlOrPath.startsWith('http') ? urlOrPath : `${GRAPH}${urlOrPath}`;
    const res = await fetchWithRetry(
      url,
      { headers: { Authorization: `Bearer ${await this.accessToken()}` } },
      { label: 'Graph' },
    );
    await ensureOk(res, 'Graph');
    return readJsonLimited<T>(res, 'Graph', this.maxBytes);
  }

  private async site(): Promise<string> {
    if (this.siteId) return this.siteId;
    const s = await this.graph<{ id: string }>(`/sites/${sharepointSite(this.cfg.site)}`);
    this.siteId = s.id;
    return s.id;
  }

  private async drives(): Promise<{ id: string; name: string }[]> {
    const all = await this.graph<{ value: { id: string; name: string; driveType: string }[] }>(
      `/sites/${await this.site()}/drives`,
    );
    const wanted = new Set(this.cfg.drives ?? []);
    return all.value.filter((d) => d.driveType === 'documentLibrary' && (!wanted.size || wanted.has(d.name)));
  }

  async *listChanges(cursor: string | null, opts: { full: boolean }): AsyncIterable<ChangeEvent> {
    const links: Record<string, string> = cursor && !opts.full ? JSON.parse(cursor) : {};
    for (const d of await this.drives()) {
      let url: string | undefined =
        links[d.id] ??
        `${GRAPH}/drives/${d.id}/root/delta?$select=id,name,deleted,file,folder,eTag,cTag,webUrl,lastModifiedDateTime,createdDateTime,createdBy,lastModifiedBy,parentReference`;
      while (url) {
        const page: { value: DriveItem[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string } =
          await this.graph(url);
        for (const it of page.value) {
          const externalId = `${d.id}:${it.id}`;
          if (it.deleted) yield { op: 'delete', ref: { externalId } };
          else if (it.file)
            yield { op: 'upsert', ref: { externalId, hint: { item: it } }, version: it.cTag ?? it.eTag };
        }
        url = page['@odata.nextLink'];
        if (page['@odata.deltaLink']) {
          links[d.id] = page['@odata.deltaLink'];
          yield { op: 'cursor', cursor: JSON.stringify(links) };
        }
      }
    }
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const [driveId, itemId] = ref.externalId.split(':');
    const it =
      (ref.hint?.item as DriveItem | undefined) ?? (await this.graph<DriveItem>(`/drives/${driveId}/items/${itemId}`));
    let body: Buffer;
    let name = it.name;
    if (/\.aspx$/i.test(it.name)) {
      // Site pages: the web parts' HTML, not the raw ASPX file.
      const pages = await this.graph<{ value: { canvasLayout?: unknown; title?: string }[] }>(
        `/sites/${await this.site()}/pages/microsoft.graph.sitePage?$filter=name eq '${it.name.replace(/'/g, "''")}'&$expand=canvasLayout`,
      );
      const html =
        JSON.stringify(pages.value[0]?.canvasLayout ?? {})
          .match(/"innerHtml":"((?:[^"\\]|\\.)*)"/g)
          ?.map((m) => JSON.parse(`{${m}}`).innerHtml as string)
          .join('\n') ?? '';
      body = Buffer.from(
        `<html><head><title>${pages.value[0]?.title ?? it.name}</title></head><body><main>${html}</main></body></html>`,
      );
      name = it.name.replace(/\.aspx$/i, '.html');
    } else {
      const res = await fetchWithRetry(
        `${GRAPH}/drives/${driveId}/items/${itemId}/content`,
        { headers: { Authorization: `Bearer ${await this.accessToken()}` } },
        { label: 'Graph' },
      );
      await ensureOk(res, 'Graph');
      body = await readBodyLimited(res, this.maxBytes, it.name);
    }
    // SharePoint columns (e.g. "Gültig bis") as metatags for the mapping (FR-ATT-02).
    const fields = await this.graph<{ fields?: Record<string, unknown> }>(
      `/drives/${driveId}/items/${itemId}/listItem?$expand=fields`,
    ).catch(() => ({ fields: {} }));
    const metatags: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields.fields ?? {})) {
      if (k.startsWith('@') || k.startsWith('_') || v == null || typeof v === 'object') continue;
      metatags[k] = String(v);
    }
    return {
      externalId: ref.externalId,
      uri: it.webUrl ?? '',
      path: `${(it.parentReference?.path ?? '').replace(/^\/drives\/[^/]+\/root:?/, '')}/${it.name}`.replace(/^\//, ''),
      name,
      body,
      mimeType: it.file?.mimeType,
      version: it.cTag ?? it.eTag ?? '',
      timestamp: it.lastModifiedDateTime,
      createdAt: it.createdDateTime,
      author: it.createdBy?.user?.displayName ? [{ name: it.createdBy.user.displayName }] : [],
      modifiedBy: it.lastModifiedBy?.user?.displayName,
      metatags,
    };
  }

  /** Graph call with a JSON body (subscriptions); 204 gives null. */
  private async graphSend<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T | null> {
    const res = await fetchWithRetry(
      `${GRAPH}${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { label: 'Graph' },
    );
    if (res.status === 204) return null;
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new GraphError(
        res.status,
        `Graph ${res.status}: ${err.error?.code ?? ''} ${err.error?.message ?? ''}`.trim(),
      );
    }
    return readJsonLimited<T>(res, 'Graph', this.maxBytes);
  }

  /** Resources to subscribe to for change notifications: the root of every synced library. */
  async pushResources(): Promise<string[]> {
    return (await this.drives()).map((d) => `/drives/${d.id}/root`);
  }

  /** Subscribes to changes below a library root; Graph validates `notificationUrl` before it answers. */
  async subscribe(resource: string, notificationUrl: string, clientState: string, expiresAt: Date) {
    const s = await this.graphSend<{ id: string; expirationDateTime: string }>('POST', '/subscriptions', {
      changeType: 'updated',
      notificationUrl,
      resource,
      expirationDateTime: expiresAt.toISOString(),
      clientState,
    });
    return { id: s!.id, expiresAt: s!.expirationDateTime };
  }

  async renewSubscription(id: string, expiresAt: Date) {
    const s = await this.graphSend<{ expirationDateTime: string }>(
      'PATCH',
      `/subscriptions/${encodeURIComponent(id)}`,
      {
        expirationDateTime: expiresAt.toISOString(),
      },
    ).catch((e: unknown) => {
      throw e instanceof GraphError && e.status === 404 ? new SubscriptionGoneError(e.message) : e;
    });
    return { expiresAt: s?.expirationDateTime ?? expiresAt.toISOString() };
  }

  async unsubscribe(id: string) {
    await this.graphSend('DELETE', `/subscriptions/${encodeURIComponent(id)}`).catch((e: unknown) => {
      if (!(e instanceof GraphError && e.status === 404)) throw e;
    });
  }

  async test() {
    try {
      const d = await this.drives();
      return { ok: true, message: `${d.length} Bibliotheken: ${d.map((x) => x.name).join(', ')}` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}

export const sharepointConnector: ConnectorFactory = (def, secrets, deps, limits) =>
  new SharepointConnector(
    def.id,
    def.config as unknown as SharepointConfig,
    secrets as unknown as SharepointSecrets,
    (s) => deps.saveSecrets(def.id, s as unknown as Record<string, string>),
    limits,
  );
