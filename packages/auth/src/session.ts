import { createHmac, timingSafeEqual } from 'node:crypto';

/** The signed session cookie: who, how they logged in, until when. No database, like the elUid checker. */
export interface Session {
  uid: string;
  name: string;
  method: 'oidc' | 'password';
  exp: number;
  /** OIDC: key of the stored ID token (auth handoff), sent as `id_token_hint` when logging out at the IdP. */
  lk?: string;
  /** Local account: ID of its session in the app database; the cookie stops working when that row is gone. */
  sid?: string;
}

export const SESSION_COOKIE = 'kb_session';

const sign = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function encodeSession(s: Session, secret: string): string {
  const data = Buffer.from(JSON.stringify(s)).toString('base64url');
  return `${data}.${sign(data, secret)}`;
}

/** Verifies signature and expiry; null for anything else. */
export function decodeSession(value: string | undefined | null, secret: string, now = Date.now()): Session | null {
  if (!value) return null;
  const [data, sig] = value.split('.');
  if (!data || !sig) return null;
  const expected = Buffer.from(sign(data, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const s = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as Session;
    if (typeof s.exp !== 'number' || s.exp < now || typeof s.uid !== 'string') return null;
    return s;
  } catch {
    return null;
  }
}

/** `Set-Cookie` for a session: HttpOnly, SameSite=Lax, Secure outside localhost. */
export function sessionCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export const clearSessionCookie = (secure: boolean) => sessionCookie('', 0, secure);

/** Reads one cookie from a `Cookie` header. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** Above this many keys expired entries are dropped, so made-up addresses cannot fill the memory. */
const THROTTLE_KEYS = 10_000;

/**
 * Login throttle (FR-IAM-13): 10 failed logins block a client for 15 minutes. The client comes from
 * `clientOf`, so a caller cannot dodge it with its own `X-Forwarded-For` header. Also counts per e-mail address, and
 * requested mails.
 */
export class LoginThrottle {
  private failures = new Map<string, { count: number; since: number }>();
  constructor(
    private readonly limit = 10,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  blocked(client: string, now = Date.now()): boolean {
    const f = this.failures.get(client);
    if (!f) return false;
    if (now - f.since > this.windowMs) {
      this.failures.delete(client);
      return false;
    }
    return f.count >= this.limit;
  }

  fail(client: string, now = Date.now()) {
    if (this.failures.size >= THROTTLE_KEYS)
      for (const [key, x] of this.failures) if (now - x.since > this.windowMs) this.failures.delete(key);
    const f = this.failures.get(client);
    if (!f || now - f.since > this.windowMs) this.failures.set(client, { count: 1, since: now });
    else f.count++;
  }

  succeed(client: string) {
    this.failures.delete(client);
  }
}

/**
 * The calling client from `X-Forwarded-For`. The web app's `/api` proxy appends its peer; each trusted reverse
 * proxy in front of it (`hops`) appended one more entry before that. So the client is the entry `hops` places left
 * of the last one; anything further left came from the caller and is ignored. A shorter header (the API reached
 * without the web app) yields its first entry, which the outermost proxy wrote.
 */
export function clientOf(xff: string | null | undefined, hops = 0): string {
  const parts = (xff ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return 'direct';
  return parts[Math.max(0, parts.length - 1 - hops)]!;
}

/** A path on this site only, else `/` (open redirect guard). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}
