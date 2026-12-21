import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SourceUnreachableError, type ChangeEvent, type SourceRef } from '@yacrag/core';
import { MoodleConnector, type MoodleConfig } from '../src/moodle.ts';

const TOKEN = 'tok-secret-123';
let server: Server;
let base = '';
const calls: string[] = [];

/** A Moodle site with one visible course (42), a hidden one (43) and the front page (1). */
function contents(courseId: number) {
  if (courseId !== 42) return [];
  const file = (path: string, name: string, t = 100, size = 10) => ({
    type: 'file',
    filename: name,
    filepath: path,
    filesize: size,
    fileurl: `${base}/webservice/pluginfile.php/1${path}${name}?forcedownload=1`,
    timecreated: 50,
    timemodified: t,
    mimetype: name.endsWith('.pdf') ? 'application/pdf' : 'text/html',
    author: 'Ada Lovelace',
  });
  return [
    {
      id: 1,
      name: 'Einführung',
      section: 0,
      visible: 1,
      modules: [
        { id: 10, name: 'Skript', modname: 'resource', visible: 1, contents: [file('/', 'skript.pdf')] },
        {
          id: 11,
          name: 'Material',
          modname: 'folder',
          visible: 1,
          contents: [file('/', 'a.pdf'), file('/sub/', 'b.pdf')],
        },
        {
          id: 12,
          name: 'Willkommen',
          modname: 'page',
          visible: 1,
          contents: [file('/', 'index.html'), file('/', 'bild.png')],
        },
        {
          id: 13,
          name: 'Handbuch',
          modname: 'book',
          visible: 1,
          contents: [
            {
              type: 'content',
              filename: 'structure',
              content: JSON.stringify([
                { title: 'Kapitel 1', href: '7/index.html', level: 0, hidden: '0', subitems: [] },
                { title: 'Entwurf', href: '8/index.html', level: 0, hidden: '1', subitems: [] },
              ]),
            },
            file('/7/', 'index.html'),
            file('/8/', 'index.html'),
          ],
        },
        { id: 14, name: 'Hinweis', modname: 'label', visible: 1, description: '<p>Bitte <b>vorbereiten</b>.</p>' },
        {
          id: 15,
          name: 'Link',
          modname: 'url',
          visible: 1,
          contents: [{ type: 'url', filename: 'Link', fileurl: 'https://example.org' }],
        },
        { id: 16, name: 'Versteckt', modname: 'resource', visible: 0, contents: [file('/', 'geheim.pdf')] },
        { id: 20, name: 'Forum', modname: 'forum', visible: 1 },
        {
          id: 21,
          name: 'Fremd',
          modname: 'resource',
          visible: 1,
          contents: [{ ...file('/', 'x.pdf'), fileurl: 'http://evil.example/webservice/pluginfile.php/1/x.pdf' }],
        },
      ],
    },
    {
      id: 2,
      name: 'Versteckter Abschnitt',
      section: 1,
      visible: 0,
      modules: [{ id: 30, name: 'Alt', modname: 'resource', visible: 1, contents: [file('/', 'alt.pdf')] }],
    },
  ];
}

function ws(fn: string, p: URLSearchParams): unknown {
  switch (fn) {
    case 'core_webservice_get_site_info':
      return {
        sitename: 'Test-Moodle',
        release: '4.4.1 (Build: 20240610)',
        userid: 7,
        downloadfiles: 1,
        functions: [
          'core_course_get_contents',
          'core_enrol_get_users_courses',
          'mod_forum_get_forums_by_courses',
          'mod_forum_get_forum_discussions',
          'mod_forum_get_discussion_posts',
        ].map((name) => ({ name })),
      };
    case 'core_enrol_get_users_courses':
      return [
        { id: 1, shortname: 'site', fullname: 'Startseite', visible: 1 },
        { id: 42, shortname: 'BIO', fullname: 'Biologie', visible: 1 },
        { id: 43, shortname: 'OLD', fullname: 'Alt', visible: 0 },
      ];
    case 'core_course_get_courses_by_field':
      return {
        courses: [{ id: 42, shortname: 'BIO', fullname: 'Biologie', categoryname: 'Naturwissenschaften', visible: 1 }],
      };
    case 'core_course_get_contents':
      return contents(Number(p.get('courseid')));
    case 'mod_forum_get_forums_by_courses':
      return [{ id: 5, course: 42, cmid: 20, name: 'Forum' }];
    case 'mod_forum_get_forum_discussions':
      return {
        discussions:
          Number(p.get('page')) === 0
            ? [{ discussion: 9, name: 'Frage zur Klausur', timemodified: 300, numreplies: 1 }]
            : [],
      };
    case 'mod_forum_get_discussion_posts':
      return {
        posts: [
          {
            id: 2,
            subject: 'Re: Frage zur Klausur',
            message: '<p>Kapitel 1 bis 3.</p>',
            author: { fullname: 'Grace Hopper' },
            timecreated: 250,
          },
          {
            id: 1,
            subject: 'Frage zur Klausur',
            message: '<p>Was kommt dran?</p>',
            author: { fullname: 'Alan Turing' },
            timecreated: 200,
          },
        ],
      };
    default:
      return {
        exception: 'webservice_access_exception',
        errorcode: 'accessexception',
        message: 'Access control exception',
      };
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST' && url.pathname === '/webservice/rest/server.php') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const p = new URLSearchParams(body);
        const fn = p.get('wsfunction') ?? '';
        calls.push(fn);
        const out =
          p.get('wstoken') !== TOKEN
            ? { exception: 'moodle_exception', errorcode: 'invalidtoken', message: 'Invalid token - token not found' }
            : ws(fn, p);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      });
      return;
    }
    if (url.pathname.startsWith('/webservice/pluginfile.php/')) {
      if (url.searchParams.get('token') !== TOKEN) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: 'Invalid token', errorcode: 'invalidtoken' }));
        return;
      }
      const name = url.pathname.split('/').pop() ?? '';
      if (name === 'index.html')
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<p>Inhalt von ${url.pathname}</p>`);
      else res.writeHead(200, { 'content-type': 'application/pdf' }).end(`%PDF ${name}`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const make = (cfg: Partial<MoodleConfig> = {}, token = TOKEN) =>
  new MoodleConnector('m1', { baseUrl: `${base}/`, ...cfg }, token);

async function list(c: MoodleConnector) {
  const refs = new Map<string, SourceRef & { version?: string }>();
  for await (const e of c.listChanges() as AsyncIterable<ChangeEvent>)
    if (e.op === 'upsert') refs.set(e.ref.externalId, { ...e.ref, version: e.version });
  return refs;
}

describe('Moodle connector', () => {
  it('lists files, pages, book chapters, text fields and forum discussions of the visible courses', async () => {
    const refs = await list(make({ forums: true }));
    expect([...refs.keys()].sort()).toEqual(
      [
        '42/10/skript.pdf',
        '42/11/a.pdf',
        '42/11/sub/b.pdf',
        '42/12/index.html',
        '42/13/7/index.html',
        '42/14/label',
        '42/20/d/9',
        '42/21/x.pdf',
      ].sort(),
    );
    expect(refs.get('42/10/skript.pdf')?.version).toBe('100-10');
    expect(refs.get('42/20/d/9')?.version).toBe('300-1');
    // the hidden course and the front page are never read
    expect(calls.filter((f) => f === 'core_course_get_contents')).toHaveLength(1);
  });

  it('leaves out what is switched off', async () => {
    expect([...(await list(make({ files: false, pages: false }))).keys()]).toEqual([]);
    expect([...(await list(make({ pages: false }))).keys()].every((k) => k.endsWith('.pdf'))).toBe(true);
  });

  it('reads a file with the token and links it without the token', async () => {
    const c = make();
    const refs = await list(c);
    const doc = await c.fetchDocument(refs.get('42/11/sub/b.pdf')!);
    expect(doc.body.toString()).toBe('%PDF b.pdf');
    expect(doc.uri).toBe(`${base}/pluginfile.php/1/sub/b.pdf`);
    expect(doc.path).toBe('Biologie/Einführung/Material/sub/b.pdf');
    expect(doc.author).toEqual([{ name: 'Ada Lovelace' }]);
    expect(doc.metatags).toMatchObject({
      course: 'Biologie',
      courseShortname: 'BIO',
      section: 'Einführung',
      activityType: 'folder',
    });
  });

  it('reads pages and book chapters as HTML with their titles', async () => {
    const c = make();
    const refs = await list(c);
    const p = await c.fetchDocument(refs.get('42/12/index.html')!);
    expect(p.title).toBe('Willkommen');
    expect(p.uri).toBe(`${base}/mod/page/view.php?id=12`);
    expect(p.body.toString()).toContain('<main><p>Inhalt von');
    const ch = await c.fetchDocument(refs.get('42/13/7/index.html')!);
    expect(ch.title).toBe('Kapitel 1');
    expect(ch.uri).toBe(`${base}/mod/book/view.php?id=13&chapterid=7`);
    const label = await c.fetchDocument(refs.get('42/14/label')!);
    expect(label.body.toString()).toContain('Bitte <b>vorbereiten</b>');
  });

  it('reads a forum discussion with all posts in order', async () => {
    const c = make({ forums: true });
    const d = await c.fetchDocument((await list(c)).get('42/20/d/9')!);
    const html = d.body.toString();
    expect(d.title).toBe('Frage zur Klausur');
    expect(d.uri).toBe(`${base}/mod/forum/discuss.php?d=9`);
    expect(html.indexOf('Alan Turing')).toBeLessThan(html.indexOf('Grace Hopper'));
    expect(d.author).toEqual([{ name: 'Alan Turing' }]);
  });

  it('fetches without a hint by reading the course again', async () => {
    const doc = await make().fetchDocument({ externalId: '42/10/skript.pdf' });
    expect(doc.body.toString()).toBe('%PDF skript.pdf');
  });

  it('never sends the token to another host', async () => {
    const c = make();
    await expect(c.fetchDocument((await list(c)).get('42/21/x.pdf')!)).rejects.toThrow(/nicht auf 127\.0\.0\.1/);
  });

  it('reports a wrong token as "sign in again" without showing it', async () => {
    const c = make({}, 'wrong-token-456');
    const err = await (async () => {
      for await (const _ of c.listChanges()) void _;
    })().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceUnreachableError);
    expect((err as SourceUnreachableError).reauth).toBe(true);
    expect((err as Error).message).not.toContain('wrong-token-456');
  });

  it('tests the connection and the functions of the external service', async () => {
    expect(await make({ forums: true }).test()).toEqual({
      ok: true,
      message: 'Test-Moodle (Moodle 4.4.1): 1 Kurse sichtbar',
    });
    const missing = await make({ courses: [42] }).test();
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('core_course_get_courses_by_field');
  });

  it('reads configured courses by ID with their category', async () => {
    const c = make({ courses: [42] });
    const doc = await c.fetchDocument((await list(c)).get('42/10/skript.pdf')!);
    expect(doc.metatags).toMatchObject({ courseCategory: 'Naturwissenschaften' });
  });
});
