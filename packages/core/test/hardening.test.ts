import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  DocumentTooLargeError,
  ExtractPool,
  ExtractTimeoutError,
  HashEmbedder,
  ZIP_LIMITS,
  checkZip,
  corePropsOf,
  elementTexts,
  htmlExtractor,
  htmlMeta,
  mdLinks,
  processDocument,
  pptxExtractor,
  stripTags,
  wikilinks,
  xlsxExtractor,
  xmlElements,
  type PipelineContext,
} from '../src/index.ts';

/** Runs fn and asserts it finished within `ms`. */
const fast = <T>(ms: number, fn: () => T): T => {
  const t = performance.now();
  const r = fn();
  expect(performance.now() - t).toBeLessThan(ms);
  return r;
};

/** Deterministic random strings over a small alphabet, for comparing the scanners with the old regexes. */
function* randomStrings(alphabet: string[], count: number, maxLen: number) {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < count; n++) {
    let s = '';
    const len = Math.floor(rnd() * maxLen);
    for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    yield s;
  }
}

describe('linear scanners on adversarial input (ReDoS)', () => {
  const big = 300_000;

  it('htmlMeta and the HTML extractor stay linear', async () => {
    fast(500, () => htmlMeta('<meta '.repeat(big / 6)));
    fast(500, () => htmlMeta(`<meta ${' '.repeat(big)}`));
    fast(500, () => htmlMeta('<title'.repeat(big / 6)));
    fast(500, () => htmlMeta(`<meta name="a" content="${'x'.repeat(big)}`));
    const t = performance.now();
    await htmlExtractor.extract(Buffer.from('<main'.repeat(big / 5)), 'html', 'x.html');
    await htmlExtractor.extract(Buffer.from('<article'.repeat(big / 8)), 'html', 'x.html');
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('htmlMeta still reads meta tags and title', () => {
    const r = htmlMeta(
      '<html><head><TITLE lang="de"> Seite </TITLE><meta name="Description" content="Text"><meta property=\'og:title\' content=\'OG\'/><meta content="x" name="keywords"></head></html>',
    );
    expect(r).toEqual({ title: 'Seite', meta: { description: 'Text', 'og:title': 'OG', keywords: 'x' } });
  });

  it('Markdown links and wikilinks stay linear', () => {
    fast(500, () => mdLinks('['.repeat(big)));
    fast(500, () => mdLinks('[]('.repeat(big / 3)));
    fast(500, () => mdLinks(`[a](${'x'.repeat(big)}`));
    fast(500, () => mdLinks(`[a](x ${' '.repeat(big)}`));
    fast(500, () => wikilinks('[['.repeat(big / 2)));
    fast(500, () => wikilinks(`[[a#${'#'.repeat(big)}`));
  });

  it('Markdown links and wikilinks match exactly what the old regexes matched', () => {
    const oldMd = (t: string) => [
      ...new Set([...t.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]!)),
    ];
    const oldWiki = (t: string) => [
      ...new Set(
        [...t.matchAll(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g)].map((m) => m[1]!.trim()).filter(Boolean),
      ),
    ];
    for (const s of randomStrings(['[', ']', '(', ')', '!', ' ', '"', 'a', 'b', '#', '|', '\n'], 20_000, 24)) {
      expect(mdLinks(s), JSON.stringify(s)).toEqual(oldMd(s));
      expect(wikilinks(s), JSON.stringify(s)).toEqual(oldWiki(s));
    }
  });

  it('XML scanners stay linear and match the old regexes', () => {
    fast(500, () => [...elementTexts('<si>'.repeat(big / 4), 'si')]);
    fast(500, () => [...xmlElements('<row>'.repeat(big / 5), 'row')]);
    fast(500, () => [...xmlElements('<c r="A1">'.repeat(big / 10), 'c')]);
    fast(500, () => stripTags('<'.repeat(big)));
    fast(500, () => corePropsOf('<dc:a>'.repeat(big / 6)));
    for (const s of randomStrings(['<', '>', '/', 's', 'i', 'x', ' '], 20_000, 30)) {
      expect(stripTags(s), JSON.stringify(s)).toBe(s.replace(/<[^>]+>/g, ''));
      expect([...elementTexts(s, 'si')], JSON.stringify(s)).toEqual(
        [...s.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => m[1]),
      );
    }
  });
});

/** An xlsx with shared strings, an inline string and a self-closing cell. */
async function xlsx() {
  const z = new JSZip();
  z.file('xl/workbook.xml', '<workbook><sheets><sheet name="Tabelle 1" sheetId="1" r:id="rId1"/></sheets></workbook>');
  z.file(
    'xl/sharedStrings.xml',
    '<sst><si><t>Name</t></si><si><r><t>Al</t></r><r><t>ice</t></r><rPh><t>x</t></rPh></si></sst>',
  );
  z.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Wert</t></is></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c><c r="C2"/></row></sheetData><rowBreaks count="0"/></worksheet>',
  );
  z.file(
    'docProps/core.xml',
    '<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>Liste</dc:title><dc:creator>Ana</dc:creator></cp:coreProperties>',
  );
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('Office extraction after the rewrite', () => {
  it('reads xlsx cells, shared strings and properties', async () => {
    const r = await xlsxExtractor.extract(await xlsx(), 'xlsx', 'a.xlsx');
    expect(r.tableHeader).toBe('Name, Wert');
    expect(r.sections.map((s) => s.text)).toEqual(['Alice, 42, ']); // the empty C2 cell, as before
    expect(r.title).toBe('Liste');
    expect(r.metatags).toMatchObject({ title: 'Liste', creator: 'Ana' });
  });

  it('reads pptx paragraphs', async () => {
    const z = new JSZip();
    z.file(
      'ppt/slides/slide1.xml',
      '<p:sld><a:p><a:r><a:t>Hallo</a:t></a:r><a:r><a:t> &amp; Welt</a:t></a:r></a:p><a:p><a:t>Zwei</a:t></a:p></p:sld>',
    );
    const r = await pptxExtractor.extract(
      await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
      'pptx',
      'a.pptx',
    );
    expect(r.sections[0]).toMatchObject({ text: 'Hallo & Welt\nZwei', slide: 1 });
  });
});

describe('zip bomb check', () => {
  const zip = async (files: Record<string, Buffer | string>) => {
    const z = new JSZip();
    for (const [k, v] of Object.entries(files)) z.file(k, v);
    return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  };

  it('accepts a normal archive', async () => {
    expect(checkZip(await xlsx()).entries).toBeGreaterThanOrEqual(4);
  });

  it('refuses too much unpacked data, absurd ratios and too many entries', async () => {
    const zeros = await zip({ 'word/document.xml': Buffer.alloc(6 * 1024 * 1024) });
    expect(() => checkZip(zeros)).toThrow(/Kompressionsrate/);
    expect(() => checkZip(zeros, { ...ZIP_LIMITS, maxRatio: 1e9, maxUncompressedBytes: 1024 * 1024 })).toThrow(
      /entpackt zu groß/,
    );
    const many = await zip(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}.xml`, 'x'])));
    expect(() => checkZip(many, { ...ZIP_LIMITS, maxEntries: 10 })).toThrow(/zu viele Einträge/);
    await expect(xlsxExtractor.extract(zeros, 'xlsx', 'bomb.xlsx')).rejects.toThrow(/Kompressionsrate/);
  });

  it('refuses an entry that unpacks to more than its directory says', async () => {
    const buf = await zip({ 'a.xml': Buffer.alloc(100_000, 'a') });
    const cd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    buf.writeUInt32LE(10, cd + 24); // uncompressed size: 10 bytes
    expect(() => checkZip(buf)).toThrow(/größer als angegeben/);
  });
});

describe('extraction threads', () => {
  // A stand-in thread speaking the pool protocol: echoes, hangs, or eats memory depending on the name.
  const src = `
    const { parentPort } = require('node:worker_threads');
    parentPort.on('message', (m) => {
      if (m.name === 'hang') for (;;) {}
      if (m.name === 'oom') { const a = []; for (;;) a.push(new Array(1e6).fill(Math.random())); }
      if (m.name === 'fail') return parentPort.postMessage({ id: m.id, ok: false, error: { name: 'UnsafeArchiveError', message: 'kaputt' } });
      parentPort.postMessage({ id: m.id, ok: true, result: { text: Buffer.from(m.body).toString(), sections: [], metatags: {}, links: [], keywords: [], extractor: 'echo' } });
    });`;

  it('returns results, survives hangs and out-of-memory, and keeps working', async () => {
    const pool = new ExtractPool({ entry: src, eval: true, size: 2, timeoutMs: 1000, maxMemoryMb: 64 });
    try {
      expect((await pool.extract(Buffer.from('hallo'), 'txt', 'a.txt')).text).toBe('hallo');
      const t = performance.now();
      await expect(pool.extract(Buffer.from(''), 'txt', 'hang')).rejects.toBeInstanceOf(ExtractTimeoutError);
      expect(performance.now() - t).toBeLessThan(3000);
      await expect(pool.extract(Buffer.from(''), 'txt', 'oom')).rejects.toThrow(/Speichergrenze|abgebrochen/);
      await expect(pool.extract(Buffer.from(''), 'txt', 'fail')).rejects.toMatchObject({
        name: 'UnsafeArchiveError',
        message: 'kaputt',
      });
      const many = await Promise.all(
        Array.from({ length: 6 }, (_, i) => pool.extract(Buffer.from(`d${i}`), 'txt', 'x')),
      );
      expect(many.map((r) => r.text)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5']);
    } finally {
      await pool.close();
    }
  }, 30_000);
});

describe('pipeline size limit', () => {
  it('refuses a document over maxDocumentBytes before extracting it', async () => {
    const ctx = {
      connector: { id: 'c', type: 'folder', workspaceIds: ['w'] },
      documentTypes: [],
      embedder: new HashEmbedder(8),
      maxDocumentBytes: 10,
      extract: () => {
        throw new Error('must not extract');
      },
    } as unknown as PipelineContext;
    await expect(
      processDocument(
        { externalId: 'big.txt', uri: 'x', path: 'big.txt', name: 'big.txt', body: Buffer.alloc(11), version: '1' },
        ctx,
      ),
    ).rejects.toBeInstanceOf(DocumentTooLargeError);
  });
});
