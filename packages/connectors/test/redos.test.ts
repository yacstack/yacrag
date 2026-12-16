import { describe, expect, it } from 'vitest';
import { normalizeDomain } from '../src/net-guard.ts';
import { parseMultistatus, parseXml } from '../src/webdav.ts';

/** Runs `fn` and fails if it takes longer than `ms`: a quadratic regex needs seconds on these inputs. */
function fast<T>(fn: () => T, ms = 250): T {
  const start = performance.now();
  const out = fn();
  expect(performance.now() - start).toBeLessThan(ms);
  return out;
}

const N = 50_000;

describe('parseXml', () => {
  it('reads elements, attributes with > in quotes, CDATA, comments, entities and self-closing tags', () => {
    const root = parseXml(
      '<?xml version="1.0"?><!-- c --><d:a xmlns:d="DAV:" x="1>2"><d:b>t &amp; u</d:b><c/><e><![CDATA[<raw>]]></e></d:a>',
    );
    const a = root.children[0]!;
    expect(a.name).toBe('a');
    expect(a.children.map((c) => c.name)).toEqual(['b', 'c', 'e']);
    expect(a.children[0]!.text).toBe('t & u');
    expect(a.children[1]!.children).toEqual([]);
    expect(a.children[2]!.text).toBe('<raw>');
  });

  it('refuses a DOCTYPE', () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x/>')).toThrow(/DOCTYPE/);
  });

  it('still reads a multistatus answer', () => {
    const xml =
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/f/a.txt</d:href><d:propstat><d:prop>' +
      '<d:getcontentlength>3</d:getcontentlength><d:getetag>"e1"</d:getetag></d:prop>' +
      '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
    expect(parseMultistatus(xml)).toMatchObject([{ href: '/f/a.txt', collection: false, etag: 'e1' }]);
  });

  it('stays linear on hostile answers (no ReDoS)', () => {
    fast(() => parseXml('<![CDATA[a'.repeat(N)));
    fast(() => parseXml('<!--a'.repeat(N)));
    fast(() => parseXml('<a'.repeat(N)));
    fast(() => parseXml(`${'<1'.repeat(N)}>`));
    fast(() => parseXml(`<a x="${'>'.repeat(N)}`));
  });
});

describe('normalizeDomain', () => {
  it('keeps its results', () => {
    expect(normalizeDomain(' https://WWW.Example.org/pfad?q#f ')).toBe('www.example.org');
    expect(normalizeDomain('...example.org..')).toBe('example.org');
    expect(normalizeDomain('*.example.org:8443')).toBe('example.org');
  });

  it('stays linear on long runs', () => {
    expect(fast(() => normalizeDomain(`a${'#'.repeat(N)}\n`))).toBe('a');
    expect(fast(() => normalizeDomain(`${'.'.repeat(N)}a${'.'.repeat(N)}b`))).toBe(`a${'.'.repeat(N)}b`);
  });
});
