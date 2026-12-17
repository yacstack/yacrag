import { describe, expect, it } from 'vitest';
import { pageList } from './page-list';

describe('pageList', () => {
  it('lists every page when there are few', () => {
    expect(pageList(0, 1)).toEqual([0]);
    expect(pageList(3, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it('keeps seven slots with gaps around the current page', () => {
    expect(pageList(0, 20)).toEqual([0, 1, 2, 3, 4, null, 19]);
    expect(pageList(10, 20)).toEqual([0, null, 9, 10, 11, null, 19]);
    expect(pageList(19, 20)).toEqual([0, null, 15, 16, 17, 18, 19]);
  });
});
