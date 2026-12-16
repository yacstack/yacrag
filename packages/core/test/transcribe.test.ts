import { describe, expect, it } from 'vitest';
import { HttpTranscriber, NoTranscriber, createTranscriber } from '../src/ai.ts';
import { testConfig } from '../src/config.ts';
import { ExtractiveLlm, HashEmbedder, KeywordTagger, NoOcr } from '../src/index.ts';
import { formatTimestamp, processDocument, transcriptExtract } from '../src/pipeline.ts';
import type { Transcriber } from '../src/types.ts';

/** Smallest thing `detectFiletype` reads as mp4: a box of type `ftyp`. */
const mp4 = Buffer.from([0, 0, 0, 0x18, ...Buffer.from('ftypisom'), 0, 0, 0, 0]);

describe('HttpTranscriber', () => {
  it('posts the file in OpenAI format and returns the segments with times', async () => {
    let url = '';
    let form: FormData | null = null;
    let auth = '';
    const fetcher = (async (u: string, init: RequestInit) => {
      url = u;
      form = init.body as FormData;
      auth = new Headers(init.headers).get('authorization') ?? '';
      return new Response(
        JSON.stringify({
          text: 'Hallo Welt. Zweiter Satz.',
          language: 'german',
          segments: [
            { start: 0, end: 2.5, text: ' Hallo Welt.' },
            { start: 2.5, end: 5, text: ' Zweiter Satz.' },
          ],
        }),
      );
    }) as unknown as typeof fetch;
    const t = new HttpTranscriber('https://llm.example/v1/', 'whisper-1', 'k', fetcher);
    const out = await t.transcribe(mp4, 'video/mp4', 'talk.mp4');
    expect(url).toBe('https://llm.example/v1/audio/transcriptions');
    expect(auth).toBe('Bearer k');
    const f = form as unknown as FormData;
    expect(f.get('model')).toBe('whisper-1');
    expect(f.get('response_format')).toBe('verbose_json');
    expect(f.get('timestamp_granularities[]')).toBe('segment');
    expect((f.get('file') as File).name).toBe('talk.mp4');
    expect(out).toEqual({
      text: 'Hallo Welt. Zweiter Satz.',
      language: 'german',
      segments: [
        { start: 0, end: 2.5, text: 'Hallo Welt.' },
        { start: 2.5, end: 5, text: 'Zweiter Satz.' },
      ],
    });
    expect(t.name).toBe('transcription:whisper-1');
  });

  it('asks again without timestamps when the model refuses verbose_json', async () => {
    const formats: string[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => {
      const fmt = String((init.body as FormData).get('response_format'));
      formats.push(fmt);
      return fmt === 'verbose_json'
        ? new Response('unsupported', { status: 400 })
        : new Response(JSON.stringify({ text: 'Nur Text' }));
    }) as unknown as typeof fetch;
    const out = await new HttpTranscriber('https://llm.example/v1', 'gpt-4o-transcribe', undefined, fetcher).transcribe(
      mp4,
      'video/mp4',
      'a.mp4',
    );
    expect(formats).toEqual(['verbose_json', 'json']);
    expect(out).toEqual({ text: 'Nur Text', segments: [] });
  });

  it('fails on an HTTP error with the status', async () => {
    const t = new HttpTranscriber(
      'https://llm.example/v1',
      'm',
      undefined,
      (async () => new Response('kaputt', { status: 500 })) as unknown as typeof fetch,
    );
    await expect(t.transcribe(mp4, 'video/mp4', 'a.mp4')).rejects.toThrow('HTTP 500');
  });

  it('is off by default and needs a base URL for openai-compatible', () => {
    expect(createTranscriber(testConfig())).toBeInstanceOf(NoTranscriber);
    expect(createTranscriber(testConfig({ TRANSCRIPTION_PROVIDER: 'openai' }))).toBeInstanceOf(HttpTranscriber);
    expect(() => testConfig({ TRANSCRIPTION_PROVIDER: 'openai-compatible' })).toThrow('TRANSCRIPTION_BASE_URL');
    expect(
      createTranscriber(
        testConfig({
          TRANSCRIPTION_PROVIDER: 'openai-compatible',
          TRANSCRIPTION_BASE_URL: 'https://litellm.example/v1',
          TRANSCRIPTION_MODEL: 'whisper',
        }),
      ).name,
    ).toBe('transcription:whisper');
  });
});

describe('transcripts in the pipeline', () => {
  it('formats timestamps and keeps the time range per section', () => {
    expect(formatTimestamp(75)).toBe('01:15');
    expect(formatTimestamp(3725.6)).toBe('1:02:05');
    const ex = transcriptExtract({ text: '', segments: [{ start: 61, end: 64, text: 'Eins' }] }, 'x');
    expect(ex.text).toBe('[01:01] Eins');
    expect(ex.sections).toEqual([{ text: 'Eins', timeStart: 61, timeEnd: 64, kind: 'paragraph' }]);
    expect(transcriptExtract({ text: 'Ohne Zeiten', segments: [] }, 'x').sections).toEqual([
      { text: 'Ohne Zeiten', kind: 'paragraph' },
    ]);
  });

  const ctx = (transcriber: Transcriber, cache: Map<string, string>) => ({
    connector: { id: 'up', type: 'upload' as const, workspaceIds: ['00000000-0000-4000-8000-000000000001'] },
    documentTypes: ['Sonstiges'],
    embedder: new HashEmbedder(8),
    tagger: new KeywordTagger(),
    llm: new ExtractiveLlm(),
    ocr: new NoOcr(),
    transcriber,
    transcriptCache: {
      get: async (k: string) => cache.get(k) ?? null,
      put: async (k: string, v: string) => void cache.set(k, v),
    },
  });

  it('indexes a video by its transcript in time windows and transcribes the same file only once', async () => {
    let calls = 0;
    const transcriber: Transcriber = {
      name: 'transcription:fake',
      available: true,
      transcribe: async () => {
        calls++;
        return {
          text: '',
          segments: [
            { start: 0, end: 30, text: 'Die Pumpe wird mit 45 Nm angezogen.' },
            { start: 30, end: 70, text: 'Danach die Dichtung prüfen.' },
            { start: 70, end: 90, text: 'Zum Schluss den Probelauf starten.' },
          ],
        };
      },
    };
    const cache = new Map<string, string>();
    const raw = {
      externalId: 'wartung.mp4',
      uri: 'upload://w/wartung.mp4',
      name: 'wartung.mp4',
      body: mp4,
      version: 'v1',
      mimeType: 'video/mp4',
    };
    const res = await processDocument(raw, ctx(transcriber, cache));
    expect(res.status).toBe('indexed');
    expect(res.extractor).toBe('transcription:fake');
    expect(res.attributes.filetype).toBe('mp4');
    expect(res.chunks.map((c) => c.position)).toEqual([
      { timeStart: 0, timeEnd: 70 },
      { timeStart: 70, timeEnd: 90 },
    ]);
    expect(res.chunks[0]!.content).toContain('45 Nm');
    await processDocument({ ...raw, version: 'v2' }, ctx(transcriber, cache));
    expect(calls).toBe(1);
  });

  it('without a transcriber a video stays without text', async () => {
    const res = await processDocument(
      { externalId: 'a.mp4', uri: 'upload://w/a.mp4', name: 'a.mp4', body: mp4, version: 'v1' },
      ctx(new NoTranscriber(), new Map()),
    );
    expect(res).toMatchObject({ status: 'skipped', message: 'Kein Transkript vorhanden', chunks: [] });
  });
});
