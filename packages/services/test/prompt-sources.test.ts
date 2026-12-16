import { describe, expect, it } from 'vitest';
import { promptTexts } from '../src/prompt-sources.ts';

describe('promptTexts', () => {
  it('gives the parent section once and the chunk text otherwise', () => {
    expect(
      promptTexts([
        { content: 'child a', context: 'section 1' },
        { content: 'child b', context: 'section 1' },
        { content: 'plain', context: null },
        { content: 'same', context: ' same ' },
      ]),
    ).toEqual(['section 1', 'child b', 'plain', 'same']);
  });
});
