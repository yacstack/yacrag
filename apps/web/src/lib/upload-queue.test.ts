import { describe, expect, it } from 'vitest';
import {
  mergeIndexStates,
  runQueue,
  summarize,
  summarizeIndexing,
  type IndexItem,
  type UploadItem,
} from './upload-queue';

describe('upload progress', () => {
  it('counts files and bytes; failed and skipped files count as finished', () => {
    const items: UploadItem[] = [
      { name: 'a.pdf', size: 100, loaded: 100, state: 'done' },
      { name: 'b.pdf', size: 300, loaded: 150, state: 'running' },
      { name: 'c.pdf', size: 100, loaded: 0, state: 'failed', error: 'x' },
      { name: 'd.pdf', size: 500, loaded: 0, state: 'waiting' },
    ];
    expect(summarize(items)).toEqual({
      files: 4,
      done: 1,
      failed: 1,
      skipped: 0,
      loaded: 350,
      bytes: 1000,
      percent: 35,
      running: ['b.pdf'],
    });
    expect(summarize([]).percent).toBe(0);
  });

  it('runs at most n at a time and stops taking new work when cancelled', async () => {
    let active = 0;
    let max = 0;
    const seen: number[] = [];
    const ctl = new AbortController();
    await runQueue(
      10,
      3,
      async (i) => {
        active++;
        max = Math.max(max, active);
        seen.push(i);
        await new Promise((r) => setTimeout(r, 5));
        if (i === 4) ctl.abort();
        active--;
      },
      ctl.signal,
    );
    expect(max).toBe(3);
    expect(seen.length).toBeLessThan(10);
  });
});

describe('indexing progress', () => {
  const item = (jobId: string, state: IndexItem['state'] = 'waiting', message: string | null = null): IndexItem => ({
    jobId,
    workspaceId: 'w',
    name: `${jobId}.pdf`,
    state,
    message,
  });

  it('counts finished, failed and retried files', () => {
    const s = summarizeIndexing([
      item('a', 'done'),
      item('b', 'failed', 'x'),
      item('c', 'running'),
      item('d', 'waiting', 'x'),
      item('e', 'unknown'),
    ]);
    expect(s).toEqual({ files: 5, done: 2, failed: 1, retrying: 1, percent: 60, running: ['c.pdf'] });
  });

  it('takes over new states and counts the files that finished since', () => {
    const items = [item('a'), item('b', 'running'), item('c', 'done')];
    const out = mergeIndexStates(items, [
      { jobId: 'a', state: 'running', message: null },
      { jobId: 'b', state: 'done', message: null },
      { jobId: 'c', state: 'done', message: null },
    ]);
    expect(out.items.map((i) => i.state)).toEqual(['running', 'done', 'done']);
    expect(out.finished).toBe(1);
    expect(out.items[2]).toBe(items[2]);
  });
});
