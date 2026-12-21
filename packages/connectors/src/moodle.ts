import { createHash } from 'node:crypto';
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  SourceUnreachableError,
  type ChangeEvent,
  type Connector,
  type RawDocument,
  type SourceRef,
} from '@yacrag/core';
import { withoutTrailingSlashes } from '@yacrag/shared';
import { ensureOk, fetchWithRetry, readBodyLimited, readJsonLimited } from './http.ts';
import { rulesOnce, type DomainRules } from './net-guard.ts';

export interface MoodleConfig {
  baseUrl: string;
  /** Only these courses (IDs). */
  courses?: number[];
  /** Only courses of these categories (IDs). Without courses and categories: every course the token's account is enrolled in. */
  categories?: number[];
  /** Files of the activities "Datei" and "Verzeichnis"; default on. */
  files?: boolean;
  /** Text pages, books (one document per chapter) and text fields (labels); default on. */
  pages?: boolean;
  /** Forum discussions, one document per discussion with all its posts; default off. */
  forums?: boolean;
}

interface MCourse {
  id: number;
  shortname: string;
  fullname: string;
  categoryid?: number;
  category?: number;
  categoryname?: string;
  visible?: number;
}

interface MContent {
  type: 'file' | 'url' | 'content';
  filename: string;
  filepath?: string | null;
  filesize?: number;
  fileurl?: string;
  content?: string;
  timecreated?: number | null;
  timemodified?: number | null;
  mimetype?: string;
  author?: string | null;
}

interface MModule {
  id: number;
  name: string;
  modname: string;
  visible?: number;
  uservisible?: boolean;
  description?: string;
  contents?: MContent[];
}

interface MSection {
  id: number;
  name: string;
  section?: number;
  visible?: number;
  uservisible?: boolean;
  modules: MModule[];
}

interface MForum {
  id: number;
  course: number;
  cmid: number;
  name: string;
}

interface MDiscussion {
  discussion: number;
  name: string;
  subject?: string;
  timemodified: number;
  modified?: number;
  numreplies?: number;
  created?: number;
  userfullname?: string;
}

interface MPost {
  id: number;
  subject: string;
  message: string;
  author?: { fullname?: string };
  timecreated: number;
  timemodified?: number;
}

/** What `fetchDocument` needs, carried from the listing in the ref's hint. */
type Item =
  | {
      kind: 'file';
      course: CourseInfo;
      section: string;
      module: string;
      modname: string;
      cmid: number;
      file: MContent;
      title?: string;
      chapterId?: string;
    }
  | { kind: 'label'; course: CourseInfo; section: string; module: string; cmid: number; html: string }
  | { kind: 'discussion'; course: CourseInfo; module: string; cmid: number; discussion: MDiscussion };

interface Listed {
  externalId: string;
  version: string;
  item: Item;
}

interface CourseInfo {
  id: number;
  shortname: string;
  fullname: string;
  category?: string;
}

/** Activity types whose files are documents. */
const FILE_MODULES = new Set(['resource', 'folder']);
/** Activity types read as HTML: their `index.html` files (page: the page, book: one per chapter). */
const HTML_MODULES = new Set(['page', 'book']);
/** The front page "course" of every Moodle site. */
const SITE_COURSE = 1;
const PER_PAGE = 100;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : undefined);
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/** Moodle answers errors with HTTP 200 and `{ exception, errorcode, message }`. */
interface MoodleError {
  exception?: string;
  errorcode?: string;
  message?: string;
  error?: string;
}
const isError = (v: unknown): v is MoodleError =>
  Boolean(
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    ('exception' in v || ('errorcode' in v && ('message' in v || 'error' in v))),
  );
/** Error codes that mean the token is no longer valid: the admin has to enter a new one. */
const REAUTH = new Set(['invalidtoken', 'accessexception_token', 'usernotfullysetup', 'restoredaccountresetpassword']);

/**
 * Moodle LMS over its REST web services (token of an own account, protocol REST, an external service with the
 * functions below and "download files" on). Reads courses → sections → activities; one document per file, text
 * page, book chapter, text field and forum discussion. Hidden courses, sections and activities are left out.
 */
export class MoodleConnector implements Connector {
  readonly type = 'moodle' as const;
  readonly mode = 'snapshot' as const;
  private readonly base: string;
  private readonly domains: () => Promise<DomainRules>;

  constructor(
    readonly id: string,
    private readonly cfg: MoodleConfig,
    private readonly token: string,
    private readonly opts: {
      maxDocumentBytes?: number;
      publicOnly?: boolean;
      domains?: () => Promise<DomainRules>;
    } = {},
  ) {
    this.base = withoutTrailingSlashes(cfg.baseUrl);
    this.domains = rulesOnce(opts.domains);
  }

  /** The token never shows in an error text (it may sit in a file address). */
  private mask(e: unknown): Error {
    const err = e as Error;
    if (this.token && err?.message?.includes(this.token)) err.message = err.message.split(this.token).join('***');
    return err;
  }

  private async fetch(url: string, init: RequestInit = {}) {
    try {
      return await fetchWithRetry(url, init, {
        label: 'Moodle',
        publicOnly: this.opts.publicOnly,
        domains: this.domains,
      });
    } catch (e) {
      throw this.mask(e);
    }
  }

  /** One web service call (POST, so the token is not in any URL or access log). */
  async call<T>(fn: string, params: Record<string, string | number> = {}): Promise<T> {
    const body = new URLSearchParams({ wstoken: this.token, wsfunction: fn, moodlewsrestformat: 'json' });
    for (const [k, v] of Object.entries(params)) body.set(k, String(v));
    const res = await this.fetch(`${this.base}/webservice/rest/server.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
    });
    try {
      await ensureOk(res, 'Moodle');
      const data = await readJsonLimited<T | MoodleError>(res, 'Moodle', this.opts.maxDocumentBytes);
      if (isError(data)) throw this.moodleError(fn, data);
      return data as T;
    } catch (e) {
      throw this.mask(e);
    }
  }

  private moodleError(fn: string, e: MoodleError) {
    const code = e.errorcode ?? '';
    const text = e.message ?? e.error ?? code;
    if (
      code === 'accessexception' ||
      code === 'servicenotavailable' ||
      /webservice_access_exception/.test(e.exception ?? '')
    )
      return new SourceUnreachableError(`Moodle: Funktion ${fn} ist im externen Dienst nicht freigegeben (${text})`);
    return new SourceUnreachableError(`Moodle (${fn}): ${text}`, REAUTH.has(code));
  }

  async siteInfo() {
    return this.call<{
      sitename: string;
      release?: string;
      userid: number;
      downloadfiles?: number;
      functions?: { name: string }[];
    }>('core_webservice_get_site_info');
  }

  /** The courses to read: the configured ones, those of the configured categories, else the account's own. */
  async courses(): Promise<MCourse[]> {
    const ids = this.cfg.courses ?? [];
    const cats = this.cfg.categories ?? [];
    const found = new Map<number, MCourse>();
    const add = (cs: MCourse[]) => {
      for (const c of cs) if (c.id !== SITE_COURSE && c.visible !== 0) found.set(c.id, c);
    };
    if (ids.length)
      add(
        (
          await this.call<{ courses: MCourse[] }>('core_course_get_courses_by_field', {
            field: 'ids',
            value: ids.join(','),
          })
        ).courses,
      );
    for (const cat of cats)
      add(
        (await this.call<{ courses: MCourse[] }>('core_course_get_courses_by_field', { field: 'category', value: cat }))
          .courses,
      );
    if (!ids.length && !cats.length) {
      const { userid } = await this.siteInfo();
      add(await this.call<MCourse[]>('core_enrol_get_users_courses', { userid }));
    }
    return [...found.values()].sort((a, b) => a.id - b.id);
  }

  private courseInfo(c: MCourse): CourseInfo {
    return {
      id: c.id,
      shortname: c.shortname,
      fullname: c.fullname,
      ...(c.categoryname ? { category: c.categoryname } : {}),
    };
  }

  /** Everything of one course except forum discussions, and the course modules of its visible forums. */
  private async courseItems(c: MCourse): Promise<{ items: Listed[]; forums: number[] }> {
    const course = this.courseInfo(c);
    const sections = await this.call<MSection[]>('core_course_get_contents', { courseid: c.id });
    const out: Listed[] = [];
    const forums: number[] = [];
    const files = this.cfg.files !== false;
    const pages = this.cfg.pages !== false;
    for (const s of sections) {
      if (s.visible === 0 || s.uservisible === false) continue;
      const section = s.name || `Abschnitt ${s.section ?? ''}`.trim();
      for (const m of s.modules ?? []) {
        if (m.visible === 0 || m.uservisible === false) continue;
        const base = { course, section, module: m.name, cmid: m.id };
        if (m.modname === 'forum') forums.push(m.id);
        if ((files && FILE_MODULES.has(m.modname)) || (pages && HTML_MODULES.has(m.modname))) {
          const chapters = m.modname === 'book' ? bookChapters(m.contents ?? []) : new Map<string, string>();
          for (const f of m.contents ?? []) {
            if (f.type !== 'file' || !f.fileurl) continue;
            if (HTML_MODULES.has(m.modname) && f.filename !== 'index.html') continue; // pictures of a page come with it
            const dir = f.filepath || '/';
            const chapterId = m.modname === 'book' ? dir.replace(/\//g, '') : undefined;
            if (chapterId && chapters.size && !chapters.has(chapterId)) continue; // hidden chapter
            out.push({
              externalId: `${c.id}/${m.id}${dir}${f.filename}`,
              version: `${f.timemodified ?? 0}-${f.filesize ?? 0}`,
              item: {
                kind: 'file',
                ...base,
                modname: m.modname,
                file: f,
                title: chapterId ? chapters.get(chapterId) : undefined,
                chapterId,
              },
            });
          }
        } else if (pages && m.modname === 'label' && m.description?.trim()) {
          out.push({
            externalId: `${c.id}/${m.id}/label`,
            version: sha1(m.description),
            item: { kind: 'label', ...base, html: m.description },
          });
        }
      }
    }
    return { items: out, forums };
  }

  /** Discussions of the forums of these courses. */
  private async *discussions(courses: MCourse[], visibleCms: Set<number>): AsyncIterable<Listed> {
    if (!courses.length) return;
    const byId = new Map(courses.map((c) => [c.id, c]));
    const params: Record<string, number> = {};
    courses.forEach((c, i) => (params[`courseids[${i}]`] = c.id));
    const forums = await this.call<MForum[]>('mod_forum_get_forums_by_courses', params);
    for (const f of forums) {
      const c = byId.get(f.course);
      if (!c || !visibleCms.has(f.cmid)) continue;
      for (let page = 0; ; page++) {
        const r = await this.call<{ discussions: MDiscussion[] }>('mod_forum_get_forum_discussions', {
          forumid: f.id,
          page,
          perpage: PER_PAGE,
        });
        for (const d of r.discussions ?? []) {
          yield {
            externalId: `${c.id}/${f.cmid}/d/${d.discussion}`,
            version: `${d.timemodified}-${d.numreplies ?? 0}`,
            item: { kind: 'discussion', course: this.courseInfo(c), module: f.name, cmid: f.cmid, discussion: d },
          };
        }
        if ((r.discussions?.length ?? 0) < PER_PAGE) break;
      }
    }
  }

  async *listChanges(): AsyncIterable<ChangeEvent> {
    const courses = await this.courses();
    const visibleCms = new Set<number>();
    for (const c of courses) {
      const { items, forums } = await this.courseItems(c);
      for (const x of items)
        yield { op: 'upsert', ref: { externalId: x.externalId, hint: { item: x.item } }, version: x.version };
      for (const cm of forums) visibleCms.add(cm);
    }
    if (this.cfg.forums) {
      for await (const x of this.discussions(courses, visibleCms))
        yield { op: 'upsert', ref: { externalId: x.externalId, hint: { item: x.item } }, version: x.version };
    }
  }

  /** The item behind an ID when the ref has no hint: read its course again. */
  private async findItem(externalId: string): Promise<Item> {
    const [courseId, cmid, kind, discussion] = externalId.split('/');
    const c = (
      await this.call<{ courses: MCourse[] }>('core_course_get_courses_by_field', {
        field: 'id',
        value: Number(courseId),
      })
    ).courses[0];
    if (!c) throw new Error(`Moodle: Kurs ${courseId} nicht gefunden`);
    if (kind === 'd' && discussion) {
      const forum = (await this.call<MForum[]>('mod_forum_get_forums_by_courses', { 'courseids[0]': c.id })).find(
        (f) => String(f.cmid) === cmid,
      );
      return {
        kind: 'discussion',
        course: this.courseInfo(c),
        module: forum?.name ?? '',
        cmid: Number(cmid),
        discussion: { discussion: Number(discussion), name: '', timemodified: 0 },
      };
    }
    const hit = (await this.courseItems(c)).items.find((x) => x.externalId === externalId);
    if (!hit) throw new Error(`Moodle: ${externalId} nicht gefunden`);
    return hit.item;
  }

  async fetchDocument(ref: SourceRef): Promise<RawDocument> {
    const item = (ref.hint?.item as Item | undefined) ?? (await this.findItem(ref.externalId));
    if (item.kind === 'file') return this.fileDocument(ref.externalId, item);
    if (item.kind === 'label') return this.labelDocument(ref.externalId, item);
    return this.discussionDocument(ref.externalId, item);
  }

  private meta(course: CourseInfo, extra: Record<string, string>) {
    return {
      course: course.fullname,
      courseShortname: course.shortname,
      ...(course.category ? { courseCategory: course.category } : {}),
      ...extra,
    };
  }

  /** Download with the token, only from the Moodle site itself (a file address elsewhere would get the token). */
  private async download(fileurl: string): Promise<{ body: Buffer; contentType: string }> {
    let u: URL;
    try {
      u = new URL(fileurl);
    } catch {
      throw new Error('Moodle: ungültige Dateiadresse');
    }
    if (u.origin !== new URL(this.base).origin)
      throw new Error(`Moodle: Datei liegt nicht auf ${new URL(this.base).host}`);
    u.searchParams.set('token', this.token);
    const res = await this.fetch(u.toString());
    try {
      await ensureOk(res, 'Moodle');
      const contentType = res.headers.get('content-type') ?? '';
      const body = await readBodyLimited(res, this.opts.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES, 'Moodle');
      // An error comes as JSON with HTTP 200 instead of the file.
      if (contentType.includes('json') && body.length < 4096) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body.toString('utf8'));
        } catch {
          parsed = null;
        }
        if (isError(parsed)) throw this.moodleError('pluginfile', parsed);
      }
      return { body, contentType };
    } catch (e) {
      throw this.mask(e);
    }
  }

  private async fileDocument(externalId: string, it: Extract<Item, { kind: 'file' }>): Promise<RawDocument> {
    const { body } = await this.download(it.file.fileurl!);
    const html = HTML_MODULES.has(it.modname);
    const title = it.title ?? (html ? it.module : it.file.filename);
    const dir = (it.file.filepath ?? '/').replace(/^\/|\/$/g, '');
    const path = [
      it.course.fullname,
      it.section,
      it.module,
      it.modname === 'folder' ? dir : '',
      html ? (it.title ?? '') : it.file.filename,
    ]
      .filter(Boolean)
      .join('/');
    return {
      externalId,
      uri: this.fileUri(it),
      path,
      name: html ? 'index.html' : it.file.filename,
      body: html ? Buffer.from(page(title, body.toString('utf8'))) : body,
      mimeType: html ? 'text/html' : it.file.mimetype,
      title,
      version: `${it.file.timemodified ?? 0}-${it.file.filesize ?? 0}`,
      timestamp: iso(it.file.timemodified),
      createdAt: iso(it.file.timecreated),
      author: it.file.author ? [{ name: it.file.author }] : [],
      metatags: this.meta(it.course, { section: it.section, activity: it.module, activityType: it.modname }),
    };
  }

  /** Link for citations: the file itself (opens after the Moodle login), the page or the book chapter. */
  private fileUri(it: Extract<Item, { kind: 'file' }>) {
    if (it.modname === 'page') return `${this.base}/mod/page/view.php?id=${it.cmid}`;
    if (it.modname === 'book')
      return `${this.base}/mod/book/view.php?id=${it.cmid}${it.chapterId ? `&chapterid=${it.chapterId}` : ''}`;
    const u = new URL(it.file.fileurl!);
    u.pathname = u.pathname.replace(/\/webservice\/pluginfile\.php/, '/pluginfile.php');
    u.searchParams.delete('token');
    u.searchParams.delete('forcedownload');
    return u.toString();
  }

  private labelDocument(externalId: string, it: Extract<Item, { kind: 'label' }>): RawDocument {
    const title = it.module || it.section;
    return {
      externalId,
      uri: `${this.base}/course/view.php?id=${it.course.id}#module-${it.cmid}`,
      path: [it.course.fullname, it.section, title].filter(Boolean).join('/'),
      name: 'label.html',
      body: Buffer.from(page(title, it.html)),
      mimeType: 'text/html',
      title,
      version: sha1(it.html),
      metatags: this.meta(it.course, { section: it.section, activityType: 'label' }),
    };
  }

  private async discussionDocument(
    externalId: string,
    it: Extract<Item, { kind: 'discussion' }>,
  ): Promise<RawDocument> {
    const r = await this.call<{ posts: MPost[] }>('mod_forum_get_discussion_posts', {
      discussionid: it.discussion.discussion,
      sortby: 'created',
      sortdirection: 'ASC',
    });
    const posts = [...(r.posts ?? [])].sort((a, b) => a.timecreated - b.timecreated);
    const title = it.discussion.name || posts[0]?.subject || `Diskussion ${it.discussion.discussion}`;
    const html = posts
      .map(
        (p) =>
          `<article><h2>${escapeHtml(p.subject)}</h2><p>${escapeHtml(p.author?.fullname ?? '')}${p.author?.fullname ? ', ' : ''}${iso(p.timecreated)?.slice(0, 10) ?? ''}</p>${p.message}</article>`,
      )
      .join('\n');
    const last = Math.max(it.discussion.timemodified, ...posts.map((p) => p.timemodified ?? p.timecreated));
    const first = posts[0];
    return {
      externalId,
      uri: `${this.base}/mod/forum/discuss.php?d=${it.discussion.discussion}`,
      path: [it.course.fullname, it.module, title].filter(Boolean).join('/'),
      name: 'discussion.html',
      body: Buffer.from(page(title, html)),
      mimeType: 'text/html',
      title,
      version: `${it.discussion.timemodified || last}-${it.discussion.numreplies ?? Math.max(posts.length - 1, 0)}`,
      timestamp: iso(last),
      createdAt: iso(first?.timecreated),
      author: first?.author?.fullname ? [{ name: first.author.fullname }] : [],
      metatags: this.meta(it.course, { activity: it.module, activityType: 'forum' }),
    };
  }

  async test() {
    try {
      const info = await this.siteInfo();
      const have = new Set((info.functions ?? []).map((f) => f.name));
      const need = ['core_course_get_contents'];
      if (this.cfg.courses?.length || this.cfg.categories?.length) need.push('core_course_get_courses_by_field');
      else need.push('core_enrol_get_users_courses');
      if (this.cfg.forums)
        need.push(
          'mod_forum_get_forums_by_courses',
          'mod_forum_get_forum_discussions',
          'mod_forum_get_discussion_posts',
        );
      const missing = have.size ? need.filter((n) => !have.has(n)) : [];
      if (missing.length) return { ok: false, message: `Im externen Dienst fehlen Funktionen: ${missing.join(', ')}` };
      if (info.downloadfiles === 0)
        return { ok: false, message: 'Im externen Dienst ist „Dateien herunterladen“ nicht eingeschaltet' };
      const courses = await this.courses();
      return {
        ok: true,
        message: `${info.sitename}${info.release ? ` (Moodle ${info.release.split(' ')[0]})` : ''}: ${courses.length} Kurse sichtbar`,
      };
    } catch (e) {
      return { ok: false, message: this.mask(e).message };
    }
  }
}

/** Chapter IDs → titles of a book, from its `structure` entry; hidden chapters are not in it. */
function bookChapters(contents: MContent[]): Map<string, string> {
  const out = new Map<string, string>();
  const structure = contents.find((c) => c.type === 'content' && c.filename === 'structure');
  if (!structure?.content) return out;
  type Node = { title: string; href: string; hidden?: string | number; subitems?: Node[] };
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      const id = /^(\d+)\//.exec(n.href)?.[1];
      if (id && !Number(n.hidden)) out.set(id, n.title);
      if (n.subitems) walk(n.subitems);
    }
  };
  try {
    walk(JSON.parse(structure.content) as Node[]);
  } catch {
    /* no titles then: every chapter still counts */
  }
  return out;
}

/** An HTML fragment from Moodle as a page with title and `<main>`, as the HTML extractor expects. */
function page(title: string, html: string) {
  return `<html><head><title>${escapeHtml(title)}</title></head><body><main>${html}</main></body></html>`;
}
