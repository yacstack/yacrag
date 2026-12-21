import { lookup as dnsLookup } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { SourceUnreachableError } from '@yacrag/core';
import { trimChars } from '@yacrag/shared';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * Network rule for sources a workspace admin set up (`publicOnly`): the server fetches for them, so they may only
 * reach public addresses, never the platform's own network (databases, Coolify, cloud metadata, localhost).
 */
export class BlockedAddressError extends SourceUnreachableError {
  constructor(what: string) {
    super(
      `Adresse nicht erlaubt: ${what} ist eine interne Adresse. Workspace-Admins können nur öffentliche Adressen anbinden.`,
    );
  }
}

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, bits, 'ipv6');

/** IPv4 inside an IPv6 address (`::ffff:127.0.0.1`, `::ffff:7f00:1`), else null. */
function mappedV4(ip: string): string | null {
  const m = /^::ffff:(?:0:)?(.+)$/i.exec(ip);
  if (!m) return null;
  if (isIP(m[1]!) === 4) return m[1]!;
  const h = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(m[1]!);
  if (!h) return null;
  const n = (parseInt(h[1]!, 16) << 16) | parseInt(h[2]!, 16);
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** Loopback, private, link-local, carrier-grade NAT, documentation, multicast and reserved addresses. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v === 6) {
    const v4 = mappedV4(ip);
    return v4 ? blocked.check(v4, 'ipv4') : blocked.check(ip, 'ipv6');
  }
  return true;
}

/**
 * The platform's own server: its public addresses reach every port the host opens (Coolify dashboard, exposed
 * databases), past a firewall that only filters outside traffic. Sources of workspace admins may use them only on
 * the web ports, i.e. what Traefik serves to everyone. Filled from the host of `PUBLIC_URL` and `SOURCE_OWN_ADDRESSES`.
 */
const WEB_PORTS = new Set([80, 443]);
let ownHosts: string[] = [];
let ownFixed = new BlockList();
let ownCache: { at: number; ips: Set<string> } | null = null;
const OWN_TTL_MS = 10 * 60_000;

const normal = (ip: string) => mappedV4(ip) ?? ip.toLowerCase();

/** Sets the platform's own hosts (names or IPs) and extra addresses or CIDR ranges of the same server. */
export function configureNetGuard(o: { hosts?: string[]; addresses?: string[] }) {
  ownHosts = (o.hosts ?? []).filter(Boolean);
  ownFixed = new BlockList();
  for (const a of o.addresses ?? []) {
    const [net, bits] = a.trim().split('/');
    const v = isIP(net ?? '');
    if (!v) continue;
    const type = v === 4 ? 'ipv4' : 'ipv6';
    if (bits) ownFixed.addSubnet(net!, Number(bits), type);
    else ownFixed.addAddress(net!, type);
  }
  ownCache = null;
}

async function ownAddresses(): Promise<Set<string>> {
  if (ownCache && Date.now() - ownCache.at < OWN_TTL_MS) return ownCache.ips;
  const ips = new Set<string>();
  for (const h of ownHosts) {
    if (isIP(h)) ips.add(normal(h));
    else for (const a of await lookup(h, { all: true }).catch(() => [])) ips.add(normal(a.address));
  }
  ownCache = { at: Date.now(), ips };
  return ips;
}

/** An address of the platform's own server (last known set; `assertPublicUrl` refreshes it). */
function isOwnAddress(ip: string, ips: Set<string> | undefined = ownCache?.ips): boolean {
  const n = normal(ip);
  return Boolean(ips?.has(n)) || ownFixed.check(n, isIP(n) === 6 ? 'ipv6' : 'ipv4');
}

class OwnServerPortError extends BlockedAddressError {
  constructor(what: string, port: number) {
    super(what);
    this.message = `Adresse nicht erlaubt: ${what} ist der Plattform-Server, dort nur Port 80 und 443 (nicht ${port}).`;
  }
}

const portOf = (u: URL) => Number(u.port) || (u.protocol === 'http:' ? 80 : 443);

/**
 * Optional domain lists of the super admin for sources of workspace admins. An entry covers the domain and every
 * subdomain (`example.org` also covers `www.example.org`; a leading `*.` is ignored). `deny` always wins; a non-empty
 * `allow` lets nothing else through. They come on top of the address rules, never instead of them.
 */
export interface DomainRules {
  allow: string[];
  deny: string[];
}
export const NO_DOMAIN_RULES: DomainRules = { allow: [], deny: [] };

/** An entry as stored: lower case, without scheme, path, port, `*.` and dots at the ends; null if empty. */
export function normalizeDomain(entry: string): string | null {
  let d = entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  if (d.startsWith('[')) d = d.slice(1, d.indexOf(']') > 0 ? d.indexOf(']') : undefined);
  else if (isIP(d) !== 6) {
    const cut = d.search(/[/?#]/);
    d = (cut < 0 ? d : d.slice(0, cut)).replace(/:\d+$/, '');
  }
  d = trimChars(d.replace(/^\*\./, ''), '.');
  return d || null;
}

const coveredBy = (host: string, entry: string) => host === entry || host.endsWith(`.${entry}`);

export class DomainNotAllowedError extends SourceUnreachableError {}

/** Throws when the host is on the deny list, or an allow list exists and does not cover it. */
export function checkDomain(host: string, rules: DomainRules = NO_DOMAIN_RULES) {
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (rules.deny.some((e) => coveredBy(h, e)))
    throw new DomainNotAllowedError(`Domain nicht erlaubt: ${h} ist gesperrt.`);
  if (rules.allow.length && !rules.allow.some((e) => coveredBy(h, e)))
    throw new DomainNotAllowedError(
      `Domain nicht erlaubt: ${h} ist nicht freigegeben. Freigegeben: ${rules.allow.join(', ')}.`,
    );
}

/** Domain rules read once per connector instance, i.e. once per sync run. */
export function rulesOnce(src?: () => Promise<DomainRules>): () => Promise<DomainRules> {
  let p: Promise<DomainRules> | null = null;
  return () => (p ??= src ? src() : Promise.resolve(NO_DOMAIN_RULES));
}

const internalName = (host: string) => host === 'localhost' || host.endsWith('.localhost') || !host.includes('.');

/**
 * Checks that a URL uses an allowed protocol and that its host resolves to public addresses only. Returns the
 * addresses (for pinning, see git). A name that does not resolve is "unreachable", not blocked.
 */
export async function assertPublicUrl(
  raw: string,
  protocols: readonly string[] = ['http:', 'https:'],
  rules: DomainRules = NO_DOMAIN_RULES,
): Promise<string[]> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SourceUnreachableError(`Ungültige Adresse: ${raw}`);
  }
  if (!protocols.includes(u.protocol))
    throw new SourceUnreachableError(`Protokoll ${u.protocol} nicht erlaubt (nur ${protocols.join(', ')})`);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  checkDomain(host, rules);
  const port = portOf(u);
  const own = await ownAddresses();
  const checkOwn = (ip: string) => {
    if (!WEB_PORTS.has(port) && isOwnAddress(ip, own))
      throw new OwnServerPortError(host === ip ? ip : `${host} (${ip})`, port);
  };
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new BlockedAddressError(host);
    checkOwn(host);
    return [host];
  }
  if (internalName(host)) throw new BlockedAddressError(host);
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch (e) {
    throw new SourceUnreachableError(`${host} nicht auflösbar: ${(e as Error).message}`);
  }
  const bad = addrs.find((a) => isPrivateAddress(a.address));
  if (bad || !addrs.length) throw new BlockedAddressError(`${host} (${bad?.address ?? 'keine Adresse'})`);
  for (const a of addrs) checkOwn(a.address);
  return addrs.map((a) => a.address);
}

/**
 * DNS lookup for HTTP agents that refuses internal addresses at connect time (no DNS rebinding), and the platform's
 * own server unless `port` is a web port.
 */
export const publicLookup =
  (port: number): LookupFunction =>
  (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = addresses as unknown as { address: string; family: number }[];
      const bad = list.find((a) => isPrivateAddress(a.address));
      if (bad || !list.length)
        return callback(new BlockedAddressError(`${hostname} (${bad?.address ?? 'keine Adresse'})`), '', 0);
      const own = WEB_PORTS.has(port) ? undefined : list.find((a) => isOwnAddress(a.address));
      if (own) return callback(new OwnServerPortError(`${hostname} (${own.address})`, port), '', 0);
      if ((options as { all?: boolean }).all)
        return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };

const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * One connection pool per port whose sockets resolve names through `publicLookup`: the address checked is the
 * address connected to, so a name cannot switch to an internal address between check and request (DNS rebinding).
 */
const agents = new Map<number, Agent>();
const agentFor = (port: number) => {
  let a = agents.get(port);
  if (!a) agents.set(port, (a = new Agent({ connect: { lookup: publicLookup(port) } })));
  return a;
};

/**
 * fetch for `publicOnly` sources: every address is checked before it is called and again when the socket connects,
 * redirects are followed by hand (at most 10) so a public page cannot redirect into the internal network. With
 * `redirect: 'manual'` the redirect comes back as it is: a caller that sends credentials in headers (WebDAV Basic
 * auth) must not have them forwarded to wherever a `Location` points.
 */
export async function publicFetch(
  url: string,
  init: RequestInit = {},
  rules: DomainRules = NO_DOMAIN_RULES,
): Promise<Response> {
  let current = url;
  let method = init.method ?? 'GET';
  let body = init.body;
  const follow = init.redirect !== 'manual';
  for (let hop = 0; hop <= 10; hop++) {
    await assertPublicUrl(current, undefined, rules);
    const port = portOf(new URL(current));
    const res = (await undiciFetch(current, {
      ...(init as Parameters<typeof undiciFetch>[1]),
      method,
      body: body as never,
      redirect: 'manual',
      dispatcher: agentFor(port),
    })) as unknown as Response;
    const location = res.headers.get('location');
    if (!follow || !REDIRECTS.includes(res.status) || !location) return res;
    await res.body?.cancel().catch(() => undefined);
    current = new URL(location, current).toString();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
    }
  }
  throw new SourceUnreachableError(`Zu viele Weiterleitungen: ${url}`);
}
