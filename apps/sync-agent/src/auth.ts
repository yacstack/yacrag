import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Login of the sync agent (FR-CON-07a): OAuth 2.0 Device Authorization Grant (RFC 8628) against the tenant's IdP.
 * The refresh token is kept in the user's config directory with mode 0600; no password ever touches the agent.
 */
export interface Credentials {
  issuer: string;
  clientId: string;
  tokenEndpoint: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

export const credentialsPath = () =>
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'kb-agent', 'credentials.json');

async function discover(issuer: string) {
  const res = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC-Discovery fehlgeschlagen: HTTP ${res.status}`);
  const doc = (await res.json()) as { device_authorization_endpoint?: string; token_endpoint: string };
  if (!doc.device_authorization_endpoint) throw new Error('Der IdP bietet keinen Device-Flow an');
  return { device: doc.device_authorization_endpoint, token: doc.token_endpoint };
}

export async function deviceLogin(issuer: string, clientId: string, print: (s: string) => void): Promise<Credentials> {
  const ep = await discover(issuer);
  const start = await fetch(ep.device, {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, scope: 'openid profile email offline_access' }),
  });
  const d = (await start.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    interval?: number;
    expires_in: number;
    error?: string;
  };
  if (!start.ok) throw new Error(`Device-Flow abgelehnt: ${d.error ?? start.status}`);
  print(`Im Browser öffnen: ${d.verification_uri_complete ?? d.verification_uri}`);
  print(`Code: ${d.user_code}`);
  let interval = (d.interval ?? 5) * 1000;
  const until = Date.now() + d.expires_in * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, interval));
    const res = await fetch(ep.token, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: d.device_code,
        client_id: clientId,
      }),
    });
    const t = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (t.access_token) {
      const creds: Credentials = {
        issuer,
        clientId,
        tokenEndpoint: ep.token,
        accessToken: t.access_token,
        refreshToken: t.refresh_token ?? null,
        expiresAt: Date.now() + (t.expires_in ?? 300) * 1000,
      };
      await save(creds);
      return creds;
    }
    if (t.error === 'slow_down') interval += 5000;
    else if (t.error !== 'authorization_pending') throw new Error(`Anmeldung fehlgeschlagen: ${t.error}`);
  }
  throw new Error('Code abgelaufen, bitte erneut anmelden');
}

async function save(c: Credentials) {
  const path = credentialsPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(c, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function load(): Promise<Credentials | null> {
  try {
    return JSON.parse(await readFile(credentialsPath(), 'utf8')) as Credentials;
  } catch {
    return null;
  }
}

/** A valid access token, refreshed when it expires within a minute. */
export async function accessToken(): Promise<string> {
  const c = await load();
  if (!c) throw new Error('Nicht angemeldet: zuerst `yacrag-agent login` oder `--key` verwenden');
  if (c.expiresAt - Date.now() > 60_000) return c.accessToken;
  if (!c.refreshToken) throw new Error('Sitzung abgelaufen: bitte `yacrag-agent login`');
  const res = await fetch(c.tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: c.clientId }),
  });
  const t = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!t.access_token) throw new Error(`Sitzung abgelaufen (${t.error ?? res.status}): bitte \`yacrag-agent login\``);
  const next = {
    ...c,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? c.refreshToken,
    expiresAt: Date.now() + (t.expires_in ?? 300) * 1000,
  };
  await save(next);
  return next.accessToken;
}
