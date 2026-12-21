/*
 * Linear scanners for HTML/XML from untrusted sources. Regexes like `<main[\s\S]*?<\/main>` or
 * `<meta\s[^>]*name=…` restart at every candidate and turn quadratic on crafted input; these helpers only move
 * forward (indexOf or literal regexes), so their cost grows with the input length.
 */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reCache = new Map<string, RegExp>();

/** Case-insensitive search for a literal (ASCII) needle from `from`; -1 if absent. */
export function indexOfCI(s: string, needle: string, from = 0): number {
  let re = reCache.get(needle);
  if (!re) reCache.set(needle, (re = new RegExp(escapeRe(needle), 'gi')));
  re.lastIndex = from;
  return re.exec(s)?.index ?? -1;
}

/** Outer HTML of the first `<tag …>…</tag>` (case-insensitive), as `/<tag[\s\S]*?<\/tag>/i` would give it. */
export function firstElement(html: string, tag: string): string | undefined {
  const open = indexOfCI(html, `<${tag}`);
  if (open < 0) return undefined;
  const close = indexOfCI(html, `</${tag}>`, open + tag.length + 1);
  return close < 0 ? undefined : html.slice(open, close + tag.length + 3);
}

/** Text between the first `<tag …>` and the following `</tag>` (case-insensitive). */
export function firstElementText(html: string, tag: string): string | undefined {
  const open = indexOfCI(html, `<${tag}`);
  if (open < 0) return undefined;
  const gt = html.indexOf('>', open);
  if (gt < 0) return undefined;
  const close = indexOfCI(html, `</${tag}>`, gt + 1);
  return close < 0 ? undefined : html.slice(gt + 1, close);
}

const isWs = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/** Attributes of a tag's inside (`name="x" content='y' flag`); names lowercased, the first of a name wins. */
export function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = s.length;
  let i = 0;
  while (i < n) {
    while (i < n && (isWs(s[i]) || s[i] === '/')) i++;
    const ns = i;
    while (i < n && !isWs(s[i]) && s[i] !== '=' && s[i] !== '/') i++;
    const name = s.slice(ns, i).toLowerCase();
    while (i < n && isWs(s[i])) i++;
    if (s[i] !== '=') {
      if (name && !(name in out)) out[name] = '';
      continue;
    }
    i++;
    while (i < n && isWs(s[i])) i++;
    let value: string;
    const q = s[i];
    if (q === '"' || q === "'") {
      const j = s.indexOf(q, i + 1);
      value = s.slice(i + 1, j < 0 ? n : j);
      i = j < 0 ? n : j + 1;
    } else {
      const vs = i;
      while (i < n && !isWs(s[i])) i++;
      value = s.slice(vs, i);
    }
    if (name && !(name in out)) out[name] = value;
  }
  return out;
}

/** Attributes of every start tag `<name …>` (case-insensitive), in document order. */
export function* startTags(html: string, name: string): Generator<Record<string, string>> {
  const re = new RegExp(`<${escapeRe(name)}[\\s/>]`, 'gi');
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const end = html.indexOf('>', m.index + name.length + 1);
    if (end < 0) return; // no `>` later either
    yield parseAttrs(html.slice(m.index + name.length + 1, end));
    re.lastIndex = end + 1;
  }
}

/**
 * Inner text of every `<tag>…</tag>` with exactly this (case-sensitive) open tag, like
 * `/<tag>([\s\S]*?)<\/tag>/g`. Stops at the first open tag without a close tag: no later one has one either.
 */
export function* elementTexts(xml: string, tag: string, from = 0, to = xml.length): Generator<string> {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  for (let i = xml.indexOf(open, from); i >= 0 && i < to; i = xml.indexOf(open, i)) {
    const j = xml.indexOf(close, i + open.length);
    if (j < 0 || j + close.length > to) return;
    yield xml.slice(i + open.length, j);
    i = j + close.length;
  }
}

/** Inner text of the first `<tag>…</tag>` (case-sensitive), like `/<tag>([\s\S]*?)<\/tag>/.exec(s)?.[1]`. */
export function firstText(xml: string, tag: string): string | undefined {
  for (const t of elementTexts(xml, tag)) return t;
  return undefined;
}

/**
 * Every XML element that opens with `<name` followed by space, `>` or `/>`: its attribute text and its inner
 * text (undefined when self-closing). Elements without a close tag are skipped; the close tag is searched once.
 */
export function* xmlElements(
  xml: string,
  name: string,
  from = 0,
  to = xml.length,
): Generator<{ attrs: string; inner?: string }> {
  const open = `<${name}`;
  const close = `</${name}>`;
  let noClose = false;
  for (let i = xml.indexOf(open, from); i >= 0 && i < to; i = xml.indexOf(open, i)) {
    const after = xml[i + open.length];
    if (after !== ' ' && after !== '>' && after !== '/' && after !== '\t' && after !== '\n' && after !== '\r') {
      i += open.length;
      continue;
    }
    const gt = xml.indexOf('>', i + open.length);
    if (gt < 0 || gt >= to) return;
    if (xml[gt - 1] === '/') {
      yield { attrs: xml.slice(i + open.length, gt - 1) };
      i = gt + 1;
      continue;
    }
    const j = noClose ? -1 : xml.indexOf(close, gt + 1);
    if (j < 0 || j + close.length > to) {
      noClose = true;
      i = gt + 1;
      continue;
    }
    yield { attrs: xml.slice(i + open.length, gt), inner: xml.slice(gt + 1, j) };
    i = j + close.length;
  }
}

/** Removes every `<…>` tag (like `.replace(/<[^>]+>/g, '')`); a `<` without a later `>` is kept as text. */
export function stripTags(s: string): string {
  let out = '';
  let i = 0;
  for (let lt = s.indexOf('<'); lt >= 0; lt = s.indexOf('<', i)) {
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) break;
    out += s.slice(i, lt);
    i = gt + 1;
    // `<>` is no tag for /<[^>]+>/: keep it.
    if (gt === lt + 1) out += '<>';
  }
  return out + s.slice(i);
}

/** Removes every `<open…close>` span (like `.replace(/<rPh[\s\S]*?<\/rPh>/g, '')`). */
export function removeSpans(s: string, open: string, close: string): string {
  let out = '';
  let i = 0;
  for (let a = s.indexOf(open); a >= 0; a = s.indexOf(open, i)) {
    const b = s.indexOf(close, a + open.length);
    if (b < 0) break;
    out += s.slice(i, a);
    i = b + close.length;
  }
  return out + s.slice(i);
}
