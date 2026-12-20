import { describe, it, expect } from 'vitest';
import {
  absolutePageFromMap,
  totalDisplayPages,
  itemOffset,
  displayPageRange,
  totalServerPages,
  pageOf,
} from './pagination.js';

describe('totalDisplayPages', () => {
  it('returns 1 for an empty map', () => {
    expect(totalDisplayPages([], 12)).toBe(1);
  });

  it('returns 1 when a single partial page fits in one display page', () => {
    // 5 items, display page holds 12 → 1 display page.
    expect(totalDisplayPages([{ pageSize: 100, pageCount: 1, totalCount: 5 }], 12)).toBe(1);
  });

  it('splits a single server page across multiple display pages', () => {
    // 100 items / 12 per display page = ceil(100/12) = 9.
    expect(totalDisplayPages([{ pageSize: 100, pageCount: 1, totalCount: 100 }], 12)).toBe(9);
  });

  it('sums full pages plus a partial last page within one entry', () => {
    // 3 pages of 100: two full (ceil(100/12)=9 each) + last of 100-200 → 250 total.
    // last page holds 50 → ceil(50/12)=5. Total = 9 + 9 + 5 = 23.
    expect(totalDisplayPages([{ pageSize: 100, pageCount: 3, totalCount: 250 }], 12)).toBe(23);
  });

  it('handles a display page larger than a server page', () => {
    // Each server page holds 10 items but the display page holds 20 → each
    // server page is 1 display page. 3 pages → 3 display pages.
    expect(totalDisplayPages([{ pageSize: 10, pageCount: 3, totalCount: 25 }], 20)).toBe(3);
  });

  it('sums across multiple map entries', () => {
    const map = [
      { pageSize: 100, pageCount: 2, totalCount: 150 }, // full(9) + last 50 → 5 = 14
      { pageSize: 60, pageCount: 1, totalCount: 24 },   // ceil(24/12) = 2
    ];
    expect(totalDisplayPages(map, 12)).toBe(16);
  });
});

describe('absolutePageFromMap', () => {
  const map = [{ pageSize: 100, pageCount: 3, totalCount: 250 }];

  it('is 0 for the first display page of the first server page', () => {
    expect(absolutePageFromMap(map, 0, 0, 12)).toBe(0);
  });

  it('adds the local display page within the current server page', () => {
    expect(absolutePageFromMap(map, 0, 3, 12)).toBe(3);
  });

  it('offsets by full server pages already passed', () => {
    // server page 1 starts after ceil(100/12) = 9 display pages.
    expect(absolutePageFromMap(map, 1, 0, 12)).toBe(9);
    expect(absolutePageFromMap(map, 2, 0, 12)).toBe(18);
  });

  it('crosses map entries, accounting for a partial last page in a prior entry', () => {
    const multi = [
      { pageSize: 100, pageCount: 2, totalCount: 150 }, // 14 display pages (9 + 5)
      { pageSize: 60, pageCount: 1, totalCount: 24 },
    ];
    // first display page of the second entry's server page (absolute server page 2).
    expect(absolutePageFromMap(multi, 2, 0, 12)).toBe(14);
  });

  it('handles a single one-item map', () => {
    expect(absolutePageFromMap([{ pageSize: 1, pageCount: 1, totalCount: 1 }], 0, 0, 12)).toBe(0);
  });
});

describe('itemOffset', () => {
  it('is 0 for the first server page', () => {
    expect(itemOffset([{ pageSize: 500, pageCount: 3, totalCount: 1200 }], 0)).toBe(0);
  });

  it('counts full pages before the server page in a single entry', () => {
    const map = [{ pageSize: 500, pageCount: 3, totalCount: 1200 }];
    expect(itemOffset(map, 1)).toBe(500);
    expect(itemOffset(map, 2)).toBe(1000);
  });

  it('counts a prior entry by its totalCount, partial last page included', () => {
    const chained = [
      { pageSize: 500, pageCount: 2, totalCount: 620 }, // pages of 500 and 120
      { pageSize: 300, pageCount: 2, totalCount: 450 }, // pages of 300 and 150
    ];
    expect(itemOffset(chained, 2)).toBe(620);
    expect(itemOffset(chained, 3)).toBe(920);
  });
});

describe('displayPageRange', () => {
  const map = [{ pageSize: 500, pageCount: 2, totalCount: 620 }];

  it('covers a full first display page', () => {
    expect(displayPageRange(map, 0, 0, 18, 500)).toEqual({ first: 1, last: 18 });
  });

  it('adds the local display page', () => {
    expect(displayPageRange(map, 0, 2, 18, 500)).toEqual({ first: 37, last: 54 });
  });

  it('clips the last display page of a server page to the loaded items', () => {
    // 500 = 27 × 18 + 14 → local page 27 holds items 487–500.
    expect(displayPageRange(map, 0, 27, 18, 500)).toEqual({ first: 487, last: 500 });
  });

  it('offsets by the server pages before', () => {
    expect(displayPageRange(map, 1, 0, 18, 120)).toEqual({ first: 501, last: 518 });
    expect(displayPageRange(map, 1, 6, 18, 120)).toEqual({ first: 609, last: 620 });
  });
});

describe('totalServerPages', () => {
  it('sums pageCount across map entries', () => {
    const map = [
      { pageSize: 500, pageCount: 2, totalCount: 620 },
      { pageSize: 300, pageCount: 3, totalCount: 900 },
    ];
    expect(totalServerPages(map)).toBe(5);
  });

  it('returns 0 for an empty map', () => {
    expect(totalServerPages([])).toBe(0);
  });
});

describe('pageOf', () => {
  const map = [{ pageSize: 500, pageCount: 2, totalCount: 620 }];

  it('finds the first item of the first page', () => {
    expect(pageOf(map, 0)).toEqual({ serverPage: 0, indexInPage: 0 });
  });

  it('finds the last item of the first page', () => {
    expect(pageOf(map, 499)).toEqual({ serverPage: 0, indexInPage: 499 });
  });

  it('crosses into the next server page', () => {
    expect(pageOf(map, 500)).toEqual({ serverPage: 1, indexInPage: 0 });
  });

  it('finds the last item of the whole result', () => {
    expect(pageOf(map, 619)).toEqual({ serverPage: 1, indexInPage: 119 });
  });

  it('crosses map entries', () => {
    const chained = [
      { pageSize: 500, pageCount: 1, totalCount: 500 },
      { pageSize: 300, pageCount: 2, totalCount: 450 },
    ];
    expect(pageOf(chained, 500)).toEqual({ serverPage: 1, indexInPage: 0 });
    expect(pageOf(chained, 799)).toEqual({ serverPage: 1, indexInPage: 299 });
    expect(pageOf(chained, 800)).toEqual({ serverPage: 2, indexInPage: 0 });
  });
});
