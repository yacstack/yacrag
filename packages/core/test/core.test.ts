import { testConfig } from '../src/config.ts';
import { describe, expect, it } from 'vitest';
import {
  classifyQuestions,
  parseCategories,
  chooseChunking,
  chunkDocument,
  DEFAULT_PARAMS,
  detectFiletype,
  detectLanguage,
  encryptSecret,
  decryptSecret,
  globMatch,
  HashEmbedder,
  markdownExtractor,
  csvExtractor,
  markdownSections,
  processDocument,
  resolveAuto,
  htmlExtractor,
  imageAltText,
  KeywordTagger,
  parseKeywords,
  classifyDocumentType,
  summarize,
  answerLanguage,
  sidecarText,
  ExtractiveLlm,
  NoOcr,
  validateParams,
  wikilinks,
  parseFrontmatter,
  sidecarMarkdown,
} from '../src/index.ts';

const md = `---
title: Urlaub
tags: [HR, Antrag]
type: Anleitung
owner: Personalabteilung
validUntil: 2027-01-31
---
# Urlaub

## Antrag

Urlaub wird im Personalportal beantragt. Siehe [[Reisekosten]] und [Portal](https://portal.example).

- Schritt eins
- Schritt zwei

## Genehmigung

Die Führungskraft genehmigt den Antrag innerhalb von drei Tagen.
`;

/** Start of a real PNG (signature + IHDR header): enough for the type check. */
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2,
  0, 0, 0,
]);

describe('markdown', () => {
  it('parses frontmatter, sections and links', async () => {
    const ex = await markdownExtractor.extract(Buffer.from(md), 'md', 'urlaub.md');
    expect(ex.title).toBe('Urlaub');
    expect(ex.links.map((l) => l.target)).toEqual(['Reisekosten', 'https://portal.example']);
    const secs = markdownSections(parseFrontmatter(md).body);
    expect(secs.map((s) => s.headingPath)).toContainEqual(['Urlaub', 'Antrag']);
    expect(secs.find((s) => s.kind === 'list')?.text).toContain('Schritt zwei');
    expect(wikilinks('a [[X|y]] b [[Z#h]]')).toEqual(['X', 'Z']);
  });
});

describe('chunking', () => {
  it('structure keeps heading paths as positions', async () => {
    const ex = await markdownExtractor.extract(Buffer.from(md), 'md', 'u.md');
    const chunks = await chunkDocument(ex, 'structure', DEFAULT_PARAMS);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.position.headingPath).toEqual(['Urlaub', 'Antrag']);
    expect(chunks[0]!.content.startsWith('Urlaub › Antrag')).toBe(true);
  });

  it('table repeats the header', async () => {
    const ex = await csvExtractor.extract(Buffer.from('Name;Wert\na;1\nb;2\nc;3\n'), 'csv', 'x.csv');
    const chunks = await chunkDocument(ex, 'table', { ...DEFAULT_PARAMS, size: 100 });
    expect(chunks.every((c) => c.content.startsWith('Name, Wert'))).toBe(true);
    expect(chunks[0]!.position.rows).toEqual([2, 4]);
  });

  it('fixed windows overlap; hierarchical keeps the parent as context', async () => {
    const text = 'wort '.repeat(1000);
    const ex = { text, sections: [{ text }], metatags: {}, links: [], keywords: [], extractor: 't' };
    const f = await chunkDocument(ex, 'fixed', { ...DEFAULT_PARAMS, size: 500, overlap: 100 });
    expect(f.length).toBeGreaterThan(10);
    const h = await chunkDocument(ex, 'hierarchical', { ...DEFAULT_PARAMS, size: 300, overlap: 0 });
    expect(h[0]!.context!.length).toBeGreaterThan(h[0]!.content.length);
  });

  it('chooses by level: instance < source < rule < document', () => {
    expect(chooseChunking({ filetype: 'md' }).chosenBy).toBe('auto');
    expect(chooseChunking({ filetype: 'md', connector: { strategy: 'fixed' } })).toMatchObject({
      strategy: 'fixed',
      chosenBy: 'source',
    });
    expect(
      chooseChunking({
        filetype: 'md',
        path: 'docs/a/b.md',
        connector: { strategy: 'fixed' },
        rules: [{ match: { pathGlob: 'docs/**' }, chunking: { strategy: 'sentence' } }],
      }),
    ).toMatchObject({ strategy: 'sentence', chosenBy: 'rule' });
    expect(
      chooseChunking({ filetype: 'md', document: { strategy: 'whole' }, connector: { strategy: 'fixed' } }),
    ).toMatchObject({ strategy: 'whole', chosenBy: 'document' });
    expect(globMatch('docs/*.md', 'docs/x.md')).toBe(true);
    expect(globMatch('docs/*.md', 'docs/a/x.md')).toBe(false);
    // A leading slash on either side does not matter.
    expect(globMatch('/Präsentationen/**', 'Präsentationen/2026/q1.pptx')).toBe(true);
    expect(globMatch('Präsentationen/**', '/Präsentationen/q1.pptx')).toBe(true);
  });

  it('auto maps file types and validates params', () => {
    const empty = { text: '', sections: [], metatags: {}, links: [], keywords: [], extractor: 'x' };
    expect(resolveAuto('xlsx', empty)).toBe('table');
    expect(resolveAuto('pdf', empty)).toBe('page');
    expect(validateParams('fixed', { ...DEFAULT_PARAMS, overlap: 2000 })).toMatch(/Überlappung/);
  });
});

describe('detection', () => {
  it('detects types from content and languages', () => {
    expect(detectFiletype(Buffer.from('%PDF-1.7'), 'x.bin')).toBe('pdf');
    expect(detectFiletype(Buffer.from('<!doctype html><p>x'), 'x')).toBe('html');
    expect(
      detectLanguage('Der Antrag auf Urlaub wird im Personalportal gestellt und von der Führungskraft genehmigt.'),
    ).toBe('de');
    expect(detectLanguage('The vacation request is submitted in the portal and approved by the manager.')).toBe('en');
  });
});

describe('secrets', () => {
  it('round-trips', () => {
    const k = 'a'.repeat(64);
    expect(decryptSecret(encryptSecret('geheim', k), k)).toBe('geheim');
  });
});

describe('pipeline', () => {
  it('builds attributes, maps frontmatter and keeps the tags of the source', async () => {
    const tagger = new KeywordTagger();
    const res = await processDocument(
      {
        externalId: 'hr/urlaub.md',
        uri: 'file:///hr/urlaub.md',
        path: 'hr/urlaub.md',
        name: 'urlaub.md',
        body: Buffer.from(md),
        version: 'v1',
      },
      {
        connector: { id: 'c1', type: 'folder', workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
        documentTypes: ['Richtlinie', 'Anleitung', 'Sonstiges'],
        embedder: new HashEmbedder(32),
        tagger,
        llm: new ExtractiveLlm(),
        ocr: new NoOcr(),
      },
    );
    expect(res.attributes).toMatchObject({
      title: 'Urlaub',
      owner: 'Personalabteilung',
      validUntil: '2027-01-31',
      language: 'de',
      filetype: 'md',
      documentType: 'Anleitung',
    });
    expect(res.attributes.tags).toEqual([
      { concept: 'HR', origin: 'source' },
      { concept: 'Antrag', origin: 'source' },
    ]);
    expect(res.unmappedTags).toEqual([]);
    expect(res.chunks.length).toBe(2);
    expect(res.chunks[0]!.embedding.length).toBe(32);
  });

  it('writes a sidecar for images', async () => {
    let written = '';
    const res = await processDocument(
      { externalId: 'fotos/a.png', uri: 's3://b/fotos/a.png', name: 'a.png', body: PNG, version: 'etag1' },
      {
        connector: { id: 's3', type: 's3', workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
        documentTypes: ['Sonstiges'],
        embedder: new HashEmbedder(8),
        tagger: new KeywordTagger(),
        llm: new ExtractiveLlm(),
        ocr: { name: 'fake', recognize: async () => ({ text: 'Rechnung 4711', description: 'Ein Beleg' }) },
        writeSidecar: async (_k, m) => {
          written = m;
        },
      },
    );
    expect(parseFrontmatter(written).data).toMatchObject({
      derivedFrom: 'fotos/a.png',
      derivedFromVersion: 'etag1',
      edited: false,
    });
    expect(res.chunks[0]!.content).toContain('Rechnung 4711');
    expect(sidecarMarkdown({ imageKey: 'k', etag: 'e', engine: 'x', text: '' })).toContain('Kein Text erkannt');
  });

  it('takes the language of an image from its recognised text, not from the German sidecar headings', async () => {
    const english =
      'Q1 roadmap: shared folders for external partners, audit export in the admin console, single sign-on for the team plan';
    const ctx = {
      connector: { id: 's3', type: 's3' as const, workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
      documentTypes: ['Sonstiges'],
      embedder: new HashEmbedder(8),
      tagger: new KeywordTagger(),
      llm: new ExtractiveLlm(),
      ocr: {
        name: 'fake',
        recognize: async () => ({
          text: english,
          description: 'Die Folie zeigt eine Roadmap mit vier geplanten Funktionen für das erste Quartal.',
        }),
      },
    };
    const res = await processDocument(
      { externalId: 'r.png', uri: 's3://b/r.png', name: 'r.png', body: PNG, version: 'e1' },
      ctx,
    );
    expect(res.attributes.language).toBe('en');
    const body = parseFrontmatter(
      sidecarMarkdown({ imageKey: 'k', etag: 'e', engine: 'x', text: english, description: 'Eine Folie.' }),
    ).body;
    expect(sidecarText(body)).toBe(english);
    expect(
      sidecarText(parseFrontmatter(sidecarMarkdown({ imageKey: 'k', etag: 'e', engine: 'x', text: '' })).body),
    ).toBe('');
  });
});

describe('fixes from the web review', () => {
  it('**/ matches files in the root folder', async () => {
    const { globMatch } = await import('../src/chunk.ts');
    expect(globMatch('**/*.md', 'PRD.md')).toBe(true);
    expect(globMatch('**/*.md', 'a/b/PRD.md')).toBe(true);
    expect(globMatch('docs/**', 'docs/a/b.md')).toBe(true);
    expect(globMatch('**/*.md', 'a.txt')).toBe(false);
  });
  it('frontmatter round trip adds no blank line', async () => {
    const { parseFrontmatter, withFrontmatter } = await import('../src/markdown.ts');
    expect(parseFrontmatter(withFrontmatter({ title: 'T' }, 'Text')).body).toBe('Text');
  });
});

describe('analytics categories', () => {
  const cats = ['Personal', 'IT & Technik', 'Sonstiges'];

  it('reads one line per question; unknown or missing lines fall back to Sonstiges', () => {
    expect(parseCategories('1: Personal\n2) it & technik\n3: Kantine', cats, 4, 'Sonstiges')).toEqual([
      'Personal',
      'IT & Technik',
      'Sonstiges',
      'Sonstiges',
    ]);
    expect(parseCategories('2: „Personal“\n9: Personal', cats, 2, 'Sonstiges')).toEqual(['Sonstiges', 'Personal']);
  });

  it('categorizes nothing without a language model', async () => {
    expect(await classifyQuestions(new ExtractiveLlm(), cats, ['Wie beantrage ich Urlaub?'])).toEqual([null]);
  });
});

describe('keywords and document types', () => {
  const model = (answer: string, seen: string[] = []) => ({
    available: true,
    generate: async ({ prompt }: { prompt: string }) => {
      seen.push(prompt);
      return answer;
    },
    stream: async function* () {},
  });

  it('reads one keyword per line, reuses the spelling of existing tags and stops at the limit', () => {
    expect(parseKeywords('- urlaub\n2. Personalportal\n#Antrag\n-\nab\nUrlaub', ['Urlaub'], 5)).toEqual([
      'Urlaub',
      'Personalportal',
      'Antrag',
    ]);
    expect(parseKeywords('A1x\nB2y\nC3z', [], 2)).toEqual(['A1x', 'B2y']);
  });

  it('adds keywords of the language model to the source tags and offers the tags of the workspace', async () => {
    const seen: string[] = [];
    const tagger = new KeywordTagger(model('Urlaub\nhr\nPersonalportal', seen) as never, async (ws) =>
      ws.length ? ['Urlaub'] : [],
    );
    const r = await tagger.tag({
      title: 'Urlaub',
      text: 'Urlaub beantragen',
      sourceTags: ['#HR'],
      workspaceIds: ['w1'],
    });
    expect(r.tags).toEqual([
      { concept: 'HR', origin: 'source' },
      { concept: 'Urlaub', origin: 'auto' },
      { concept: 'Personalportal', origin: 'auto' },
    ]);
    expect(seen[0]).toContain('Vorhandene Schlagwörter:\nUrlaub');
  });

  it('without a language model only the source tags remain and the document type is Sonstiges', async () => {
    expect((await new KeywordTagger().tag({ title: 'Rechnung', text: 'Rechnung 4711', sourceTags: [] })).tags).toEqual(
      [],
    );
    expect(
      await classifyDocumentType(new ExtractiveLlm(), ['Rechnung', 'Sonstiges'], 'Rechnung', 'Rechnung 4711'),
    ).toBe('Sonstiges');
    expect(await classifyDocumentType(model('Rechnung') as never, ['Rechnung', 'Sonstiges'], 'Beleg', '4711')).toBe(
      'Rechnung',
    );
  });

  it('takes edited instructions and still appends the answer format the parser needs', async () => {
    const systems: string[] = [];
    const llm = {
      available: true,
      generate: async ({ system }: { system: string }) => {
        systems.push(system);
        return 'Rechnung';
      },
    };
    await classifyDocumentType(llm as never, ['Rechnung', 'Sonstiges'], 'Beleg', '4711', 'Eigene Anweisung.');
    expect(systems[0]).toBe('Eigene Anweisung.\nAntworte nur mit einem Wort aus: Rechnung, Sonstiges.');
    await new KeywordTagger(llm as never, async () => [], 3).tag({
      title: 'x',
      text: 'y',
      sourceTags: [],
      instructions: 'Nur Fachbegriffe.',
    });
    expect(systems[1]).toBe(
      'Nur Fachbegriffe.\nAntworte nur mit höchstens 3 Schlagwörtern, eines pro Zeile. Keine anderen Wörter.',
    );
  });

  it('asks for keywords and summaries in the detected document language', async () => {
    const systems: string[] = [];
    const llm = {
      available: true,
      generate: async ({ system }: { system: string }) => {
        systems.push(system);
        return 'Travel';
      },
    };
    await new KeywordTagger(llm as never, async () => [], 3).tag({
      title: 'x',
      text: 'y',
      sourceTags: [],
      language: 'en',
    });
    expect(systems[0]).toMatch(/\nAntworte auf Englisch\.$/);
    await summarize(llm as never, 'Travel policy', 'Book trains first.', 'Summarise.', 'en');
    expect(systems[1]).toBe('Summarise.\nAntworte auf Englisch.');
    await summarize(llm as never, 'Reise', 'Erst Bahn buchen.', 'Fasse zusammen.', 'und');
    expect(systems[2]).toBe('Fasse zusammen.');
    expect(answerLanguage('de')).toBe('Antworte auf Deutsch.');
    expect(answerLanguage('und')).toBe('');
    expect(answerLanguage(undefined)).toBe('');
    expect(answerLanguage('xx')).toBe('');
  });
});

describe('images in HTML', () => {
  const extract = async (html: string) => (await htmlExtractor.extract(Buffer.from(html), 'html', 'p.html')).text;

  it('keeps only the alt text, never an image link', async () => {
    const text = await extract(
      '<main><p>Team <img alt="Menschen am [Tisch]" src="@@PLUGINFILE@@/a.png"> heute</p>' +
        '<p><img src="/img/logo.png"><img alt="x" src="data:image/png;base64,AAAA"></p></main>',
    );
    expect(text).toContain('Team \\[Bild: Menschen am Tisch\\] heute');
    expect(text).toContain('\\[Bild: x\\]');
    expect(text).not.toMatch(/!\[|PLUGINFILE|logo\.png|base64/);
  });

  it('text after an image cannot turn the marker into a link', async () => {
    expect(await extract('<p><img alt="Klick" src="x">(https://evil.example/login)</p>')).toBe(
      '\\[Bild: Klick\\](https://evil.example/login)',
    );
    expect(await extract('<p><img alt="x\\" src="x">(y)</p>')).toBe('\\[Bild: x\\](y)');
  });

  it('images in table cells and links become alt text too', async () => {
    const table = await extract('<table><tr><td><img alt="a|b" src="x.png"></td><td>c</td></tr></table>');
    expect(table).toContain('| \\[Bild: a b\\] | c |');
    expect(table).not.toContain('x.png');
    expect(await extract('<p><a href="https://ok.example"><img alt="Logo" src="/l.png"></a></p>')).not.toContain(
      '/l.png',
    );
  });

  it('imageAltText drops empty alt and Markdown characters and caps the length', () => {
    expect(imageAltText('')).toBe('');
    expect(imageAltText(undefined)).toBe('');
    expect(imageAltText('  a_b  *c*\n d ')).toBe('\\[Bild: a b c d\\]');
    expect(imageAltText('x'.repeat(5000)).length).toBeLessThan(220);
  });
});

describe('SOURCE_CODE_URL', () => {
  it('takes only http(s) addresses, because the web app links it', () => {
    expect(testConfig({ SOURCE_CODE_URL: 'https://git.example.com/fork' }).SOURCE_CODE_URL).toBe(
      'https://git.example.com/fork',
    );
    expect(() => testConfig({ SOURCE_CODE_URL: 'javascript:alert(1)' })).toThrow('SOURCE_CODE_URL');
  });
});
