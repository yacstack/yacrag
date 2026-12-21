import { describe, expect, it } from 'vitest';
import { isBrokenImage, isSafeImageSrc, markdownToHtml, resolveWikilinks } from './markdown';

// No DOM in the test setup (no jsdom/happy-dom), so this covers the marked stage; DOMPurify runs after it in the browser.
const ORIGIN = 'https://kb.example.org';

describe('markdownToHtml: images', () => {
  it('turns an external image into a link instead of loading it', () => {
    const html = markdownToHtml('![x](https://evil.tld/x?d=secret)', { origin: ORIGIN });
    expect(html).not.toContain('<img');
    expect(html).toContain('<a class="ext-image" href="https://evil.tld/x?d=secret"');
    expect(html).toContain('Externes Bild: x');
  });

  it('blocks scheme-relative and foreign-origin images', () => {
    for (const src of ['//evil.tld/a.png', 'http://kb.example.org.evil.tld/a.png', 'http://kb.example.org/a.png'])
      expect(markdownToHtml(`![a](${src})`, { origin: ORIGIN })).not.toContain('<img');
  });

  it('keeps same-origin, relative, data: and blob: images', () => {
    for (const src of [
      '/api/files/1.png',
      'bilder/a.png',
      `${ORIGIN}/api/x.png`,
      'data:image/png;base64,AAAA',
      'blob:https://kb.example.org/1',
    ])
      expect(markdownToHtml(`![a](${src})`, { origin: ORIGIN })).toContain(`<img src="${src}"`);
  });

  it('chat mode renders no image at all, only the alt text', () => {
    const html = markdownToHtml('Text ![geheim](/api/files/1.png) ![b](https://evil.tld/y)', {
      images: 'none',
      origin: ORIGIN,
    });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('evil.tld');
    expect(html).toContain('geheim');
  });

  it('isSafeImageSrc rejects javascript: and empty sources', () => {
    expect(isSafeImageSrc('javascript:alert(1)', ORIGIN)).toBe(false);
    expect(isSafeImageSrc('', ORIGIN)).toBe(false);
    expect(isSafeImageSrc('https://kb.example.org/a.png', undefined)).toBe(false);
  });
});

describe('markdownToHtml: raw HTML', () => {
  it('escapes block HTML like forms', () => {
    const html = markdownToHtml('<form action="https://evil.tld"><input name="pw"><button>Login</button></form>');
    expect(html).not.toMatch(/<form|<input|<button/);
    expect(html).toContain('&#60;form');
  });

  it('escapes inline HTML and style blocks', () => {
    const html = markdownToHtml('Hallo <span style="position:fixed">x</span>\n\n<style>body{display:none}</style>');
    expect(html).not.toMatch(/<span|<style/);
    expect(html).toContain('&#60;style&#62;');
  });

  it('drops comments and keeps plain <br>', () => {
    const html = markdownToHtml('a<br>b <!-- intern -->');
    expect(html).toContain('a<br>b');
    expect(html).not.toContain('intern');
  });

  it('still renders Markdown and code', () => {
    const html = markdownToHtml('**fett** `<b>`');
    expect(html).toContain('<strong>fett</strong>');
    expect(html).toContain('<code>&lt;b&gt;</code>');
  });
});

describe('markdownToHtml: citations and wiki links', () => {
  it('renders citation badges with colour', () => {
    const html = markdownToHtml('Laut Quelle [1] und [2].', {
      citations: new Set([1]),
      citationAnchorPrefix: 'src-m1-',
      citationColors: new Map([[1, '#1f6feb']]),
    });
    expect(html).toContain(
      '<a class="cite" href="#src-m1-1" data-cite="1" style="background:#1f6feb;color:#ffffff">1</a>',
    );
    expect(html).toContain('[2]');
  });

  it('marks missing wiki links without raw HTML in the source', () => {
    const md = resolveWikilinks(
      '[[Da]] und [[Fehlt|<b>Alias</b>]]',
      [{ title: 'Da', path: 'ordner/da.md' }],
      (p) => `/wiki/s/${p}`,
    );
    expect(md).not.toContain('<span');
    const html = markdownToHtml(md);
    expect(html).toContain('<a class="wikilink" href="/wiki/s/ordner/da.md">Da</a>');
    expect(html).toContain(
      '<span class="wikilink-missing" title="Seite nicht gefunden">&#60;b&#62;Alias&#60;/b&#62;</span>',
    );
  });
});

describe('markdownToHtml: Obsidian syntax', () => {
  it('renders callouts with type and title', () => {
    const html = markdownToHtml('> [!warning] Achtung\n> Text **fett**', { origin: ORIGIN });
    expect(html).toContain('<div class="callout" data-callout="warning">');
    expect(html).toContain('<div class="callout-title">Achtung</div>');
    expect(html).toContain('<strong>fett</strong>');
    expect(html).not.toContain('[!warning]');
  });

  it('uses the type as title when none is given, and keeps plain quotes', () => {
    expect(markdownToHtml('> [!note]\n> Inhalt', { origin: ORIGIN })).toContain(
      '<div class="callout-title">Note</div>',
    );
    expect(markdownToHtml('> nur Zitat', { origin: ORIGIN })).toContain('<blockquote>');
  });

  it('renders ==highlight==', () => {
    expect(markdownToHtml('ein ==wichtiger== Satz', { origin: ORIGIN })).toContain('<mark>wichtiger</mark>');
  });

  it('links #tags only when enabled and not in code or headings', () => {
    const md = '# Titel\n\nText #vertrieb/nord und `#code`';
    const on = markdownToHtml(md, { origin: ORIGIN, tags: true });
    expect(on).toContain('<a class="tag" href="/search?tag=vertrieb%2Fnord">#vertrieb/nord</a>');
    expect(on).toContain('<code>#code</code>');
    expect(markdownToHtml(md, { origin: ORIGIN })).not.toContain('class="tag"');
  });

  it('styles resolved wikilinks and turns embeds into links', () => {
    const md = resolveWikilinks(
      'Siehe [[Urlaub]] und ![[Urlaub|Regeln]]',
      [{ title: 'Urlaub', path: 'hr/urlaub' }],
      (p) => `/w?path=${p}`,
    );
    const html = markdownToHtml(md, { origin: ORIGIN });
    expect(html).toContain('<a class="wikilink" href="/w?path=hr/urlaub">Urlaub</a>');
    expect(html).toContain('<a class="wikilink" href="/w?path=hr/urlaub">Regeln</a>');
    expect(html).not.toContain('!<a');
  });
});

describe('resolveWikilinks: code', () => {
  it('leaves [[links]] in inline code and fenced blocks alone', () => {
    const md = 'a `[[X]]` b\n\n```\n[[X]]\n```\n\n[[X]]';
    const out = resolveWikilinks(md, [{ title: 'X', path: 'x' }], (p) => `/w/${p}`);
    expect(out).toContain('`[[X]]`');
    expect(out).toContain('```\n[[X]]\n```');
    expect(out).toContain('[X](/w/x "kb-wikilink")');
  });
});

describe('markdownToHtml: Mermaid and image embeds', () => {
  it('keeps mermaid blocks as escaped source for the client renderer', () => {
    const html = markdownToHtml('```mermaid\nflowchart LR\n  A --> B<script>\n```', { origin: ORIGIN });
    expect(html).toContain('<pre class="mermaid-src">flowchart LR\n  A --&#62; B&#60;script&#62;</pre>');
    expect(markdownToHtml('```js\nx\n```', { origin: ORIGIN })).toContain('<code class="language-js">');
  });

  it('turns ![[bild.png]] into an image when a file URL is known', () => {
    const md = resolveWikilinks(
      '![[Plan 1.png]] und ![[Seite]]',
      [{ title: 'Seite', path: 's' }],
      (p) => `/w/${p}`,
      (n) => `/f/${encodeURIComponent(n)}`,
    );
    expect(md).toContain('![Plan 1.png](/f/Plan%201.png)');
    expect(md).toContain('[Seite](/w/s "kb-wikilink")');
    expect(markdownToHtml(md, { origin: ORIGIN })).toContain('<img src="/f/Plan%201.png" alt="Plan 1.png">');
  });
});

describe('isBrokenImage', () => {
  it('treats a missing src and a finished load without pixels as broken', () => {
    expect(isBrokenImage({ src: '', complete: true, naturalWidth: 0 })).toBe(true);
    expect(isBrokenImage({ src: '/x.png', complete: true, naturalWidth: 0 })).toBe(true);
  });

  it('leaves loaded and still loading images alone', () => {
    expect(isBrokenImage({ src: '/x.png', complete: true, naturalWidth: 640 })).toBe(false);
    expect(isBrokenImage({ src: '/x.png', complete: false, naturalWidth: 0 })).toBe(false);
  });
});
