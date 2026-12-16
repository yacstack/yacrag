import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Transcriber } from '@yacrag/core';
import { downloadName } from '@yacrag/services';
import { form, startHarness, type Harness } from './harness.ts';

/** Audio and video: uploaded or loaded from a URL, transcribed by the indexer, searchable by what is said. */
let h: Harness;
let ws: string;
let member: string;
let calls = 0;

const mp4 = Buffer.from([0, 0, 0, 0x18, ...Buffer.from('ftypisom'), 0, 0, 0, 0]);

const fake: Transcriber = {
  name: 'transcription:fake',
  available: true,
  transcribe: async () => {
    calls++;
    return {
      text: '',
      segments: [{ start: 12, end: 20, text: 'Die Gleitringdichtung wird alle 2000 Betriebsstunden getauscht.' }],
    };
  },
};

beforeAll(async () => {
  h = await startHarness();
  h.rt.transcriber = fake;
  ws = (await h.json('POST', '/api/admin/workspaces', { body: { name: 'Wartung' } })).id;
  await h.json('POST', '/api/admin/mappings', {
    body: { idpGroup: 'wartung', workspaceId: ws, workspaceRole: 'member', tenantRole: null },
  });
  member = await h.person('Mia', ['wartung']);
}, 120_000);
afterAll(() => h?.close(), 60_000);

describe('transcription of uploaded video', () => {
  it('indexes an uploaded mp4 by its transcript, with the time of the passage', async () => {
    const res = await h.call('PUT', `/api/uploads/${ws}/wartung.mp4`, {
      as: member,
      raw: { data: form('wartung.mp4', mp4, 'video/mp4') },
    });
    expect(res.status).toBe(202);
    await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'wartung.mp4', op: 'upsert' });
    const doc = (await h.json('GET', `/api/documents?workspaceId=${ws}&connectorId=upload-${ws}`)).items[0];
    expect(doc).toMatchObject({ filetype: 'mp4', processingStatus: 'indexed' });
    const { hits } = await h.json('POST', '/api/search', {
      as: member,
      body: { query: 'Gleitringdichtung Betriebsstunden', filters: { workspaceIds: [ws] } },
    });
    expect(hits[0]).toMatchObject({ documentId: doc.id });
    expect(hits[0].position).toMatchObject({ timeStart: 12, timeEnd: 20 });
  });

  it('does not pay for the same recording twice', async () => {
    const before = calls;
    await h.jobs.ingest({ connectorId: `upload-${ws}`, externalId: 'wartung.mp4', op: 'upsert' });
    expect(calls).toBe(before);
  });
});

describe('POST /api/uploads/:ws/from-url', () => {
  it('refuses internal addresses, other protocols and non-members', async () => {
    const blocked = await h.call('POST', `/api/uploads/${ws}/from-url`, {
      as: member,
      body: { url: 'http://127.0.0.1:3011/api/health' },
    });
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error).toBe('url_blocked');
    expect(
      (await h.call('POST', `/api/uploads/${ws}/from-url`, { as: member, body: { url: 'http://localhost/video.mp4' } }))
        .status,
    ).toBe(422);
    expect(
      (await h.call('POST', `/api/uploads/${ws}/from-url`, { as: member, body: { url: 'file:///etc/passwd' } })).status,
    ).toBe(422);
    const other = await h.person('Otto', ['andere']);
    expect(
      (await h.call('POST', `/api/uploads/${ws}/from-url`, { as: other, body: { url: 'https://example.com/a.mp4' } }))
        .status,
    ).toBe(403);
  });

  it('names the file after the download', () => {
    expect(downloadName('https://cdn.example.com/media/Wartung%20P-200.mp4?sig=1', 'video/mp4', null)).toBe(
      'Wartung P-200.mp4',
    );
    expect(downloadName('https://cdn.example.com/stream/42', 'video/mp4', null)).toBe('42.mp4');
    expect(downloadName('https://cdn.example.com/', 'audio/mpeg', null)).toBe('download.mp3');
    expect(downloadName('https://cdn.example.com/x', 'video/mp4', 'attachment; filename="schulung.mp4"')).toBe(
      'schulung.mp4',
    );
    expect(downloadName('https://cdn.example.com/x', 'video/mp4', "attachment; filename*=UTF-8''%C3%9Cbung.mp4")).toBe(
      'Übung.mp4',
    );
    expect(downloadName('https://cdn.example.com/..%2F..%2Fetc', 'text/plain', null)).not.toContain('/');
  });
});
