import YAML from 'yaml';

/** Splits `---` frontmatter off a Markdown text. */
export function parseFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  try {
    const data = YAML.parse(m[1] ?? '') as unknown;
    return {
      data: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {},
      body: text.slice(m[0].length).replace(/^\r?\n/, ''),
    };
  } catch {
    return { data: {}, body: text };
  }
}

/** Writes Markdown with frontmatter; keys with undefined values are left out. */
export function withFrontmatter(data: Record<string, unknown>, body: string): string {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  if (!Object.keys(clean).length) return body;
  return `---\n${YAML.stringify(clean).trimEnd()}\n---\n\n${body.replace(/^\n+/, '')}`;
}

/**
 * First index ≥ p whose character is a stop, else the length. Remembers its last answer: for queries that do not
 * go backwards each character is looked at once, so the link scanners below stay linear on runs of `[`.
 */
function nextStop(text: string, isStop: (c: string) => boolean) {
  let from = -1;
  let at = -1;
  return (p: number) => {
    if (p >= from && p <= at) return at;
    let i = p;
    while (i < text.length && !isStop(text[i]!)) i++;
    from = p;
    at = i;
    return i;
  };
}

const isSpace = (c: string) => /\s/.test(c);

/**
 * `[[Target]]`, `[[Target|Label]]`, `[[Target#Heading]]` → targets (FR-CON-08, FR-WIK-02). Same matches as
 * `/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g`, without its quadratic restarts.
 */
export function wikilinks(text: string): string[] {
  const out = new Set<string>();
  const targetEnd = nextStop(text, (c) => c === ']' || c === '|' || c === '#' || c === '\n');
  const headingEnd = nextStop(text, (c) => c === ']' || c === '|' || c === '\n');
  const labelEnd = nextStop(text, (c) => c === ']' || c === '\n');
  for (let i = text.indexOf('[['); i >= 0;) {
    const s = i + 2;
    let p = targetEnd(s);
    if (p > s) {
      const target = text.slice(s, p);
      if (text[p] === '#') p = headingEnd(p + 1);
      if (text[p] === '|') p = labelEnd(p + 1);
      if (text[p] === ']' && text[p + 1] === ']') {
        const t = target.trim();
        if (t) out.add(t);
        i = text.indexOf('[[', p + 2);
        continue;
      }
    }
    i = text.indexOf('[[', i + 1);
  }
  return [...out];
}

/**
 * Markdown links `[x](url)` that are not images. Same matches as
 * `/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g`, linear: the URL end comes from a forward-only scanner,
 * the rest after it is parsed once per URL end.
 */
export function mdLinks(text: string): string[] {
  const out = new Set<string>();
  const urlEnd = nextStop(text, (c) => c === ')' || isSpace(c));
  /** End of `)` or ` "title")` at p, -1 if neither. */
  const tails = new Map<number, number>();
  const tailAt = (p: number) => {
    let r = tails.get(p);
    if (r !== undefined) return r;
    r = -1;
    if (text[p] === ')') r = p + 1;
    else {
      let q = p;
      while (q < text.length && isSpace(text[q]!)) q++;
      if (q > p && text[q] === '"') {
        const e = text.indexOf('"', q + 1);
        if (e >= 0 && text[e + 1] === ')') r = e + 2;
      }
    }
    tails.set(p, r);
    return r;
  };
  let close = -1;
  for (let i = text.indexOf('['); i >= 0;) {
    if (i > 0 && text[i - 1] === '!') {
      i = text.indexOf('[', i + 1);
      continue;
    }
    if (close <= i) close = text.indexOf(']', i + 1);
    if (close < 0) break;
    if (text[close + 1] === '(') {
      const p = urlEnd(close + 2);
      const end = p > close + 2 ? tailAt(p) : -1;
      if (end >= 0) {
        out.add(text.slice(close + 2, p));
        i = text.indexOf('[', end);
        continue;
      }
    }
    i = text.indexOf('[', i + 1);
  }
  return [...out];
}

/** First `# Heading` of a Markdown text. */
export function firstHeading(text: string): string | undefined {
  // `[ \t]+(\S.*)` instead of `\s+(.+)`: the parts cannot match the same blanks, so no ReDoS on long runs.
  return /^#[ \t]+(\S.*)$/m.exec(text)?.[1]?.trim();
}

/** Inline `#tags` as used in Obsidian. */
export function inlineTags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]{2,})/gu)) if (m[1] && !/^\d+$/.test(m[1])) out.add(m[1]);
  return [...out];
}
