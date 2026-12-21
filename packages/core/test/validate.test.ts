import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  ExtractiveLlm,
  HashEmbedder,
  KeywordTagger,
  NoOcr,
  pdfHasEncrypt,
  processDocument,
  validateFile,
  type Embedder,
} from '../src/index.ts';

const PDF = Buffer.from(
  '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
);
const pdfWith = (trailer: string) =>
  Buffer.from(PDF.toString('latin1').replace('<< /Root 1 0 R >>', `<< /Root 1 0 R ${trailer} >>`), 'latin1');
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2,
  0, 0, 0,
]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.alloc(32)]);
const CFB = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]);

const ooxml = async (main: string, part = 'word/document.xml') => {
  const z = new JSZip();
  z.file(
    '[Content_Types].xml',
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${part}" ContentType="${main}"/></Types>`,
  );
  z.file(part, '<w:document/>');
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};
const DOCX_MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const DOCM_MAIN = 'application/vnd.ms-word.document.macroEnabled.main+xml';

const codes = async (body: Buffer, name: string, mime?: string) =>
  (await validateFile(body, name, mime)).findings.map((f) => f.code);

describe('validateFile: real type', () => {
  it('accepts files that are what they claim', async () => {
    expect(await validateFile(PDF, 'a.pdf', 'application/pdf')).toMatchObject({
      verdict: 'clean',
      filetype: 'pdf',
      detectedMime: 'application/pdf',
    });
    expect(await validateFile(PNG, 'a.png', 'image/png')).toMatchObject({ verdict: 'clean', filetype: 'png' });
    expect(await validateFile(await ooxml(DOCX_MAIN), 'a.docx')).toMatchObject({ verdict: 'clean', filetype: 'docx' });
    expect(await validateFile(Buffer.from('# Titel\n\nText'), 'a.md', 'text/markdown')).toMatchObject({
      verdict: 'clean',
      filetype: 'md',
    });
    expect(await validateFile(Buffer.from('<!doctype html><html></html>'), 'seite', 'text/html')).toMatchObject({
      verdict: 'clean',
      filetype: 'html',
    });
    expect(await validateFile(Buffer.from('const a = 1;\n'), 'src/a.ts')).toMatchObject({
      verdict: 'clean',
      filetype: 'txt',
    });
    // A file without extension is judged by its content.
    expect(await validateFile(PDF, 'rechnung')).toMatchObject({ verdict: 'clean', filetype: 'pdf' });
  });

  it('ignores declared types that say nothing', async () => {
    expect((await validateFile(PDF, 'a.pdf', 'application/octet-stream')).verdict).toBe('clean');
    expect((await validateFile(PDF, 'a.pdf', 'binary/octet-stream; charset=x')).verdict).toBe('clean');
    expect((await validateFile(PDF, 'a.pdf', 'document/unknown')).verdict).toBe('clean');
  });

  it('keeps text that merely starts like a magic number as text', async () => {
    // file-type alone reads these as bmp, exe, mp3 and gif.
    expect(await validateFile(Buffer.from('BMW;1\nAudi;2\n'), 'autos.csv')).toMatchObject({
      verdict: 'clean',
      filetype: 'csv',
    });
    expect(await validateFile(Buffer.from('MZ-123;Teil\n'), 'teile.csv')).toMatchObject({
      verdict: 'clean',
      filetype: 'csv',
    });
    expect(await validateFile(Buffer.from('ID3 tags are metadata'), 'notiz.txt')).toMatchObject({
      verdict: 'clean',
      filetype: 'txt',
    });
    expect(await validateFile(Buffer.from('GIF89 is a format'), 'notiz')).toMatchObject({
      verdict: 'clean',
      filetype: 'txt',
    });
  });

  it('blocks renamed files', async () => {
    expect(await codes(PDF, 'bild.png')).toEqual(['type.mismatch']);
    expect(await codes(PNG, 'a.jpg')).toEqual(['type.mismatch']);
    expect(await codes(GIF, 'notiz.txt')).toEqual(['type.mismatch']);
    expect(await codes(Buffer.from('nur Text'), 'a.pdf')).toEqual(['type.mismatch']);
    expect(await codes(PDF, 'a.docx')).toEqual(['type.mismatch']);
  });

  it('blocks a declared type that disagrees with the content', async () => {
    expect(await codes(PDF, 'a.pdf', 'image/png')).toEqual(['type.mismatch_mime']);
    expect(await codes(Buffer.from('<html><script>x</script></html>'), 'a', 'application/pdf')).toEqual([
      'type.mismatch_mime',
    ]);
    // Text types agree with each other.
    expect((await validateFile(Buffer.from('# x'), 'a.md', 'text/plain')).verdict).toBe('clean');
  });

  it('blocks unsupported and dangerous types', async () => {
    expect(await codes(Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]), 'setup.exe')).toEqual([
      'type.executable',
    ]);
    const zip = new JSZip();
    zip.file('a.txt', 'x');
    expect(await codes(await zip.generateAsync({ type: 'nodebuffer' }), 'a.zip')).toEqual(['type.archive']);
    expect(await codes(await zip.generateAsync({ type: 'nodebuffer' }), 'a.pdf')).toEqual(['type.archive']);
    expect(await codes(Buffer.from('\u0000\u0001\u0002binary'), 'a.dat')).toEqual(['type.unknown_binary']);
    expect(await codes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hallo', 'utf16le')]), 'a.txt')).toEqual([
      'text.encoding',
    ]);
  });

  it('blocks SVG by extension and by content', async () => {
    const svg = Buffer.from(
      '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect(await codes(svg, 'logo.svg')).toEqual(['type.svg']);
    expect(await codes(svg, 'logo')).toEqual(['type.svg']);
    // An HTML page with an inline SVG is still HTML.
    expect(
      (await validateFile(Buffer.from('<!doctype html><html><body><svg></svg></body></html>'), 'a.html')).verdict,
    ).toBe('clean');
  });
});

describe('validateFile: Office', () => {
  it('blocks macro-enabled files, also when renamed to .docx', async () => {
    expect(await codes(await ooxml(DOCM_MAIN), 'a.docx')).toEqual(['office.macros']);
    expect(await codes(await ooxml(DOCM_MAIN), 'a.docm')).toEqual(['office.macros']);
  });

  it('blocks encrypted OOXML and legacy binary formats', async () => {
    const encrypted = Buffer.concat([CFB, Buffer.from('EncryptedPackage', 'utf16le'), Buffer.alloc(64)]);
    expect(await codes(encrypted, 'geheim.docx')).toEqual(['office.encrypted']);
    expect(await codes(CFB, 'alt.doc')).toEqual(['office.legacy']);
  });

  it('blocks ZIP containers over the limits before opening them', async () => {
    const z = new JSZip();
    z.file('word/document.xml', Buffer.alloc(100_000, 'a'));
    const buf = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const cd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    buf.writeUInt32LE(10, cd + 24); // declared uncompressed size: 10 bytes
    expect(await codes(buf, 'a.docx')).toEqual(['zip.unsafe']);
  });
});

describe('validateFile: PDF', () => {
  it('blocks encrypted PDFs, also with escaped names', async () => {
    expect(await codes(pdfWith('/Encrypt 5 0 R'), 'a.pdf')).toEqual(['pdf.encrypted']);
    expect(await codes(pdfWith('/Encrypt<</Filter/Standard>>'), 'a.pdf')).toEqual(['pdf.encrypted']);
    expect(await codes(pdfWith('/Encr#79pt 5 0 R'), 'a.pdf')).toEqual(['pdf.encrypted']);
    expect(pdfHasEncrypt(pdfWith('/EncryptMetadata false'))).toBe(false);
  });

  it('blocks data hidden after the end (PDF/ZIP polyglot) and cut-off files', async () => {
    const zip = new JSZip();
    zip.file('payload.txt', 'x'.repeat(200));
    const polyglot = Buffer.concat([PDF, await zip.generateAsync({ type: 'nodebuffer' })]);
    expect(await codes(polyglot, 'a.pdf')).toEqual(['pdf.trailing_data']);
    expect(await codes(Buffer.from(PDF.toString('latin1').replace('%%EOF', ''), 'latin1'), 'a.pdf')).toEqual([
      'pdf.malformed',
    ]);
    // White space and a stray byte after %%EOF are fine.
    expect((await validateFile(Buffer.concat([PDF, Buffer.from('\r\n\0\0 x\n')]), 'a.pdf')).verdict).toBe('clean');
  });
});

describe('pipeline with a blocked file', () => {
  it('records it without text, chunks or any model call', async () => {
    let embedded = 0;
    const embedder: Embedder = Object.assign(new HashEmbedder(8), {
      embed: async (t: string[]) => {
        embedded += t.length;
        return t.map(() => new Array(8).fill(0));
      },
    });
    const res = await processDocument(
      {
        externalId: 'x/geheim.pdf',
        uri: 's3://b/x/geheim.pdf',
        name: 'geheim.pdf',
        body: pdfWith('/Encrypt 5 0 R'),
        version: 'v1',
        mimeType: 'application/pdf',
      },
      {
        connector: { id: 's3', type: 's3', workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
        documentTypes: ['Richtlinie', 'Sonstiges'],
        embedder,
        tagger: new KeywordTagger(),
        llm: new ExtractiveLlm(),
        ocr: new NoOcr(),
      },
    );
    expect(res).toMatchObject({ status: 'blocked', chunks: [], extractor: 'validation' });
    expect(res.message).toMatch(/^Blockiert: PDF ist verschlüsselt/);
    expect(res.attributes).toMatchObject({
      title: 'geheim',
      filetype: 'pdf',
      mimeType: 'application/pdf',
      summary: null,
      documentType: 'Sonstiges',
    });
    expect(res.validation.findings.map((f) => f.code)).toEqual(['pdf.encrypted']);
    expect(embedded).toBe(0);
  });

  it('serves the detected type, not the declared one', async () => {
    const res = await processDocument(
      {
        externalId: 'a.md',
        uri: 'x://a.md',
        name: 'a.md',
        body: Buffer.from('# Titel\n\nEin Text mit genug Inhalt.'),
        version: 'v1',
        mimeType: 'text/plain',
      },
      {
        connector: { id: 'c', type: 'folder', workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
        documentTypes: ['Sonstiges'],
        embedder: new HashEmbedder(8),
        tagger: new KeywordTagger(),
        llm: new ExtractiveLlm(),
        ocr: new NoOcr(),
      },
    );
    expect(res.attributes).toMatchObject({ filetype: 'md', mimeType: 'text/markdown' });
  });
});
