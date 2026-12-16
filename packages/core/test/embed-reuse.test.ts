import { describe, expect, it } from 'vitest';
import { embedReusing, HashEmbedder } from '../src/index.ts';

class CountingEmbedder extends HashEmbedder {
  calls: string[][] = [];
  override async embed(texts: string[]) {
    this.calls.push(texts);
    return super.embed(texts);
  }
}

describe('embedReusing', () => {
  it('embeds only chunks whose text is not known, once per distinct text', async () => {
    const e = new CountingEmbedder(16);
    const known = new Map([['alt', [1, 2, 3]]]);
    const out = await embedReusing(['alt', 'neu', 'neu'], e, known);
    expect(e.calls).toEqual([['neu']]);
    expect(out[0]).toEqual([1, 2, 3]);
    expect(out[1]).toEqual(out[2]);
    expect(out[1]).toHaveLength(16);
  });

  it('calls the embedder not at all when every chunk is known, and not for no chunks', async () => {
    const e = new CountingEmbedder(16);
    expect(await embedReusing(['a'], e, new Map([['a', [0.5]]]))).toEqual([[0.5]]);
    expect(await embedReusing([], e)).toEqual([]);
    expect(e.calls).toEqual([]);
  });
});
