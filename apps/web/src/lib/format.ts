import { INTL_LOCALE, defineMessages, getLocale, msg, type Locale } from './i18n';

const M = defineMessages({
  de: {
    today: (time: string) => `heute ${time}`,
    yesterday: 'gestern',
    running: 'läuft',
    never: 'nie',
    page: (n: number) => `S. ${n}`,
    slide: (n: number) => `Folie ${n}`,
    rows: (a: number, b: number) => `Zeilen ${a}–${b}`,
    sources: {
      sharepoint: 'SharePoint',
      bookstack: 'BookStack',
      moodle: 'Moodle',
      webdav: 'WebDAV',
      web: 'Webseite',
      s3: 'S3',
      wiki: 'Wiki',
      folder: 'Server-Ordner',
      git: 'Git',
      agent: 'Sync-Agent',
      api: 'Push-API',
      upload: 'Uploads',
    } as Record<string, string>,
    status: { active: 'aktiv', draft: 'Entwurf', archived: 'archiviert' } as Record<string, string>,
  },
  en: {
    today: (time: string) => `today ${time}`,
    yesterday: 'yesterday',
    running: 'running',
    never: 'never',
    page: (n: number) => `p. ${n}`,
    slide: (n: number) => `slide ${n}`,
    rows: (a: number, b: number) => `rows ${a}–${b}`,
    sources: {
      sharepoint: 'SharePoint',
      bookstack: 'BookStack',
      moodle: 'Moodle',
      webdav: 'WebDAV',
      web: 'Website',
      s3: 'S3',
      wiki: 'Wiki',
      folder: 'Server folder',
      git: 'Git',
      agent: 'Sync agent',
      api: 'Push API',
      upload: 'Uploads',
    },
    status: { active: 'active', draft: 'draft', archived: 'archived' },
  },
});

const fmts = new Map<Locale, { date: Intl.DateTimeFormat; time: Intl.DateTimeFormat; num: Intl.NumberFormat }>();
function f() {
  const l = getLocale();
  let x = fmts.get(l);
  if (!x) {
    const tag = INTL_LOCALE[l];
    x = {
      date: new Intl.DateTimeFormat(tag, { day: '2-digit', month: '2-digit', year: 'numeric' }),
      time: new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }),
      num: new Intl.NumberFormat(tag),
    };
    fmts.set(l, x);
  }
  return x;
}

/** BCP 47 tag of the UI language, for `toLocaleString` and `localeCompare`. */
export const intlLocale = () => INTL_LOCALE[getLocale()];

export const fmtNumber = (n: number) => f().num.format(n);
export const fmtTime = (iso: string) => f().time.format(new Date(iso));
/** "nie" / "never". */
export const neverLabel = () => msg(M).never;

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : f().date.format(d);
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${f().date.format(d)} ${f().time.format(d)}`;
}

/** "heute 10:42" / "today 10:42", "gestern" / "yesterday", or a date. */
export function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(today) - startOfDay(d)) / 86400_000);
  if (days === 0) return msg(M).today(f().time.format(d));
  if (days === 1) return msg(M).yesterday;
  return f().date.format(d);
}

export function fmtDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso) return '–';
  if (!endIso) return msg(M).running;
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Time since `startIso`, for a run that is still going: "42 s", "3 min 5 s", "1 h 12 min". */
export function fmtElapsed(startIso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(startIso).getTime()) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** Days from now until `iso`, at least 0. */
export function daysUntil(iso: string): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400_000));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/** Name of a source type ("Webseite" / "Website"); unknown types as they are. */
export const sourceLabel = (type: string) => msg(M).sources[type] ?? type;

/** Document status ("aktiv" / "active"); unknown values as they are. */
export const statusLabel = (status: string) => msg(M).status[status] ?? status;

/** Where in a document a chunk sits, as one line. */
export function positionLabel(p: {
  headingPath?: string[];
  page?: number;
  slide?: number;
  rows?: [number, number];
  timeStart?: number;
}): string {
  const parts: string[] = [];
  if (p.headingPath?.length) parts.push(p.headingPath.join(' › '));
  if (p.page) parts.push(msg(M).page(p.page));
  if (p.slide) parts.push(msg(M).slide(p.slide));
  if (p.rows) parts.push(msg(M).rows(p.rows[0], p.rows[1]));
  if (p.timeStart !== undefined) {
    const t = Math.floor(p.timeStart);
    parts.push(
      `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`,
    );
  }
  return parts.join(' · ');
}

export function download(filename: string, content: string, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
