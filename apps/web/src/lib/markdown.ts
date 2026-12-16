import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';
import { textOn } from './color';
import { Marked, type Tokens } from 'marked';
import { defineMessages, msg } from './i18n';

const M = defineMessages({
  de: {
    externalImage: 'Externes Bild',
    externalImageTip: 'Externes Bild wird nicht automatisch geladen',
    pageNotFound: 'Seite nicht gefunden',
  },
  en: {
    externalImage: 'External image',
    externalImageTip: 'External image is not loaded automatically',
    pageNotFound: 'Page not found',
  },
});

export interface WikiTarget {
  title: string;
  path: string;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Link target that `resolveWikilinks` uses for unknown pages; the renderer turns it into a marked span. */
const MISSING_WIKILINK = '#kb-wikilink-missing';
/** Link title that marks a resolved wikilink, so the renderer can style it. */
const WIKILINK_TITLE = 'kb-wikilink';

/**
 * `[[Target]]` / `[[Target|Alias]]` / `[[Target#Heading]]` → Markdown links to pages of the same space; unknown
 * targets are marked. Obsidian embeds (`![[Target]]`) become plain links: pages are not transcluded.
 */
export function resolveWikilinks(
  md: string,
  pages: WikiTarget[],
  hrefOf: (path: string) => string,
  /** URL of an uploaded file; with it, `![[bild.png]]` embeds the image. */
  fileUrl?: (name: string) => string,
): string {
  const byKey = new Map<string, WikiTarget>();
  for (const p of pages) {
    byKey.set(p.title.toLowerCase(), p);
    byKey.set(p.path.toLowerCase(), p);
    byKey.set((p.path.split('/').pop() ?? p.path).toLowerCase(), p);
  }
  // Fenced blocks and inline code stay as they are.
  return md.replace(
    /(^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\2[ \t]*$)|(`+)[^`\n]*?\3|!?\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/gm,
    (m, fence: string, _f: string, tick: string, target: string, alias?: string) => {
      if (fence || tick) return m;
      if (fileUrl && m.startsWith('!') && /\.(png|jpe?g|gif|webp)$/i.test(target.trim()))
        return `![${(alias ?? target).trim().replace(/[[\]]/g, '')}](${fileUrl(target.trim())})`;
      const key = target.trim().replace(/\.md$/i, '').replace(/#.*$/, '').toLowerCase();
      const hit = byKey.get(key);
      const label = (alias ?? target).trim().replace(/[[\]]/g, '');
      // Raw HTML is escaped by the renderer, so a missing target is a link to a marker the renderer understands.
      return hit ? `[${label}](${hrefOf(hit.path)} "${WIKILINK_TITLE}")` : `[${label}](${MISSING_WIKILINK})`;
    },
  );
}

/** Turns `[n]` into citation badges that link to the source list. */
function citationsToLinks(
  html: string,
  known: Set<number> | null,
  anchorPrefix: string,
  colors?: Map<number, string>,
): string {
  // Only in text, not inside tags or code.
  return html.replace(/(<code[\s\S]*?<\/code>)|(<[^>]+>)|\[(\d{1,3})\]/g, (m, code: string, tag: string, n: string) => {
    if (code || tag) return m;
    const num = Number(n);
    if (known && !known.has(num)) return m;
    const bg = colors?.get(num);
    const style = bg && /^#[0-9a-f]{6}$/i.test(bg) ? ` style="background:${bg};color:${textOn(bg)}"` : '';
    return `<a class="cite" href="#${anchorPrefix}${num}" data-cite="${num}"${style}>${num}</a>`;
  });
}

/**
 * Which images may load.
 * - `none`: no `<img>` at all, only the alt text (chat answers: an LLM must not make the browser fetch URLs).
 * - `same-origin`: relative paths, own origin, `data:image/…` and `blob:`; any other image becomes a link.
 */
export type ImagePolicy = 'none' | 'same-origin';

export interface RenderOptions {
  /** Citation numbers to link; `null` links every `[n]`, `undefined` none. */
  citations?: Set<number> | null;
  citationAnchorPrefix?: string;
  /** Badge colour per citation number (the source's colour). */
  citationColors?: Map<number, string>;
  /** Default `same-origin`. */
  images?: ImagePolicy;
  /** Origin that counts as "own" for absolute image URLs; defaults to `window.location.origin`. */
  origin?: string;
  /** Inline `#tags` become links to the search (wiki pages; off for chat answers). */
  tags?: boolean;
}

const currentOrigin = (opts: RenderOptions) =>
  opts.origin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);

/** True if the browser may load this image URL without leaking data to a third party. */
export function isSafeImageSrc(src: string, origin: string | undefined): boolean {
  const s = src.trim();
  if (!s) return false;
  if (/^data:image\//i.test(s) || /^blob:/i.test(s)) return true;
  // Scheme-relative (`//host`) and backslash tricks (`/\host`) leave the origin.
  if (/^[/\\]{2}/.test(s) || /^\/\\/.test(s)) return false;
  // Any explicit scheme (`https:`, `javascript:` …) needs an exact origin match.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    if (!origin) return false;
    try {
      const u = new URL(s);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === origin;
    } catch {
      return false;
    }
  }
  return true; // relative path on this origin
}

/**
 * True if an `<img>` will never show: no `src` (removed by the sanitizer) or already finished loading without
 * pixels (404, unreadable file). A pending image is not broken yet; its `error` event decides.
 */
export function isBrokenImage(img: { src: string; complete: boolean; naturalWidth: number }): boolean {
  return !img.src || (img.complete && img.naturalWidth === 0);
}

function hostOf(src: string): string {
  try {
    return new URL(src).host;
  } catch {
    return '';
  }
}

/** Dedicated parser instances (one per image policy and origin), so the global `marked` stays untouched. */
const parsers = new Map<string, Marked>();

function parserFor(opts: RenderOptions): Marked {
  const policy = opts.images ?? 'same-origin';
  const origin = currentOrigin(opts);
  const key = `${policy}|${origin ?? ''}`;
  let parser = parsers.get(key);
  if (!parser) parsers.set(key, (parser = createParser(policy, origin)));
  return parser;
}

function createParser(policy: ImagePolicy, origin: string | undefined): Marked {
  return new Marked({
    async: false,
    gfm: true,
    breaks: false,
    renderer: {
      // Raw HTML (block and inline) is shown as text: no forms, styles or other markup from documents or the LLM.
      html({ text, block }: Tokens.HTML | Tokens.Tag) {
        if (/^\s*<!--[\s\S]*?-->\s*$/.test(text)) return ''; // comments are meant to be invisible
        if (/^<br\s*\/?>$/i.test(text.trim())) return '<br>';
        const escaped = escapeHtml(text);
        return block ? `<p>${escaped.trim()}</p>\n` : escaped;
      },
      image({ href, title, text, tokens }: Tokens.Image) {
        const alt = tokens?.length ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
        if (policy === 'none') return escapeHtml(alt);
        if (isSafeImageSrc(href, origin)) return false; // marked's own renderer
        const host = hostOf(href);
        const t = msg(M);
        const label = `${t.externalImage}${alt ? `: ${alt}` : host ? ` (${host})` : ''}`;
        const tip = `${t.externalImageTip}${title ? ` – ${title}` : ''}`;
        return `<a class="ext-image" href="${escapeHtml(href)}" title="${escapeHtml(tip)}">${escapeHtml(label)}</a>`;
      },
      link({ href, title, tokens }: Tokens.Link) {
        if (href === MISSING_WIKILINK)
          return `<span class="wikilink-missing" title="${escapeHtml(msg(M).pageNotFound)}">${this.parser.parseInline(tokens)}</span>`;
        if (title === WIKILINK_TITLE)
          return `<a class="wikilink" href="${escapeHtml(href)}">${this.parser.parseInline(tokens)}</a>`;
        return false;
      },
      // Mermaid diagrams: kept as source here, drawn by the Markdown component after sanitizing.
      code({ text, lang }: Tokens.Code) {
        if ((lang ?? '').trim().toLowerCase() !== 'mermaid') return false;
        return `<pre class="mermaid-src">${escapeHtml(text)}</pre>\n`;
      },
      // Obsidian callouts: `> [!note] Title` (optionally `[!note]-` / `[!note]+`, folding is not supported).
      blockquote({ tokens }: Tokens.Blockquote) {
        const body = this.parser.parse(tokens);
        const m = /^<p>\[!([a-z][\w-]*)\][+-]?[ \t]*([^\n<]*)(?:\n|(?=<\/p>))/i.exec(body);
        if (!m) return false;
        const type = m[1]!.toLowerCase();
        const title = m[2]!.trim() || type.charAt(0).toUpperCase() + type.slice(1);
        const rest = `<p>${body.slice(m[0].length)}`.replace(/^<p><\/p>\n?/, '');
        return `<div class="callout" data-callout="${escapeHtml(type)}"><div class="callout-title">${title}</div><div class="callout-content">${rest}</div></div>\n`;
      },
    },
    extensions: [
      {
        // `==highlight==`
        name: 'highlight',
        level: 'inline',
        start: (src: string) => src.indexOf('=='),
        tokenizer(src: string) {
          const m = /^==(?=\S)([^=\n]*?\S)==/.exec(src);
          if (!m) return undefined;
          return { type: 'highlight', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]!) };
        },
        renderer(token) {
          return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
        },
      },
    ],
  });
}

/** Inline `#tag` (Obsidian) → link to the search for that tag. Only in text, not in tags, code or links. */
function tagsToLinks(html: string): string {
  return html.replace(
    /(<(code|pre|a)\b[\s\S]*?<\/\2>)|(<[^>]+>)|(^|[\s(>])#([\p{L}_][\p{L}\p{N}_/-]*)/gu,
    (m, skip: string, _t: string, tag: string, pre: string, name: string) => {
      if (skip || tag) return m;
      return `${pre}<a class="tag" href="/search?tag=${encodeURIComponent(name)}">#${escapeHtml(name)}</a>`;
    },
  );
}

/** Markdown → HTML before sanitizing (raw HTML escaped, image policy applied, citations linked). */
export function markdownToHtml(md: string, opts: RenderOptions = {}): string {
  let html = parserFor(opts).parse(md, { async: false });
  if (opts.citations !== undefined)
    html = citationsToLinks(html, opts.citations, opts.citationAnchorPrefix ?? 'cite-', opts.citationColors);
  if (opts.tags) html = tagsToLinks(html);
  return html;
}

const FORBID_TAGS = [
  'style',
  'form',
  'button',
  'textarea',
  'select',
  'option',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'source',
  'picture',
  'svg',
  'math',
  'link',
  'meta',
  'base',
];
const FORBID_ATTR = ['action', 'formaction', 'srcset', 'background', 'poster', 'ping'];

/**
 * DOMPurify keeps its hooks per instance, so each image policy gets its own instance with fixed hooks.
 * Nothing is added or removed per call and the global `DOMPurify` stays untouched.
 */
const purifiers = new Map<ImagePolicy, Purifier>();

function purifier(policy: ImagePolicy): Purifier {
  let p = purifiers.get(policy);
  if (p) return p;
  p = DOMPurify(window);
  p.addHook('uponSanitizeAttribute', (node, data) => {
    // Inline styles only on citation badges (colour set by `citationsToLinks`).
    if (data.attrName === 'style' && !(node.nodeName === 'A' && (node as Element).classList.contains('cite')))
      data.keepAttr = false;
  });
  p.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element;
    if (el.nodeName === 'INPUT') {
      // Only read-only GFM task-list checkboxes.
      el.setAttribute('type', 'checkbox');
      el.setAttribute('disabled', '');
      el.removeAttribute('name');
      el.removeAttribute('value');
    }
    // Second line of defence behind the renderer: an image without `src` loads nothing.
    if (
      el.nodeName === 'IMG' &&
      (policy === 'none' || !isSafeImageSrc(el.getAttribute('src') ?? '', window.location.origin))
    )
      el.removeAttribute('src');
  });
  purifiers.set(policy, p);
  return p;
}

/** Markdown → sanitized HTML (browser only). */
export function renderMarkdown(md: string, opts: RenderOptions = {}): string {
  const html = markdownToHtml(md, opts);
  if (typeof window === 'undefined') return '';
  const policy = opts.images ?? 'same-origin';
  return purifier(policy).sanitize(html, {
    ADD_ATTR: ['data-cite', 'target'],
    FORBID_TAGS: policy === 'none' ? [...FORBID_TAGS, 'img'] : FORBID_TAGS,
    FORBID_ATTR,
  });
}
