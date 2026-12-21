import { describe, it, expect } from 'vitest';
import { PageCache, MAX_CACHED_PAGES } from './pageCache.js';

const PAGE_SIZE = 10;
function pageMapFor(totalCount) {
  return [{ pageSize: PAGE_SIZE, pageCount: Math.ceil(totalCount / PAGE_SIZE), totalCount }];
}

function matchesFor(page) {
  return Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: `p${page}-${i}` }));
}

describe('PageCache.set / get / has', () => {
  it('stores and retrieves a page', () => {
    const cache = new PageCache();
    const matches = matchesFor(0);
    cache.set(0, matches);
    expect(cache.has(0)).toBe(true);
    expect(cache.get(0)).toBe(matches);
  });

  it('returns null for an uncached page', () => {
    const cache = new PageCache();
    expect(cache.get(5)).toBeNull();
    expect(cache.has(5)).toBe(false);
  });
});

describe('PageCache eviction', () => {
  it('keeps at most MAX_CACHED_PAGES pages', () => {
    const cache = new PageCache();
    for (let p = 0; p < MAX_CACHED_PAGES; p++) cache.set(p, matchesFor(p));
    expect(cache.pages.size).toBe(MAX_CACHED_PAGES);
  });

  it('evicts the page farthest from the one just set', () => {
    const cache = new PageCache();
    cache.set(0, matchesFor(0));
    cache.set(1, matchesFor(1));
    cache.set(2, matchesFor(2));
    // Now set page 1 again (no-op on size) then set page 5: farthest from 5
    // among {0,1,2} is 0 (distance 5) vs 1 (4) vs 2 (3) → 0 evicted.
    cache.set(5, matchesFor(5));
    expect(cache.has(0)).toBe(false);
    expect(cache.has(1)).toBe(true);
    expect(cache.has(2)).toBe(true);
    expect(cache.has(5)).toBe(true);
  });

  it('keeps the current page and its two neighbors when prefetching forward', () => {
    const cache = new PageCache();
    cache.set(1, matchesFor(1)); // current
    cache.set(0, matchesFor(0)); // previous
    cache.set(2, matchesFor(2)); // next (prefetched)
    expect(cache.has(0)).toBe(true);
    expect(cache.has(1)).toBe(true);
    expect(cache.has(2)).toBe(true);
  });
});

describe('PageCache.clear', () => {
  it('drops every cached page', () => {
    const cache = new PageCache();
    cache.set(0, matchesFor(0));
    cache.clear();
    expect(cache.has(0)).toBe(false);
  });
});

describe('PageCache.itemAt', () => {
  it('returns the item at an absolute index within a cached page', () => {
    const cache = new PageCache();
    cache.set(0, matchesFor(0));
    const pageMap = pageMapFor(25);
    expect(cache.itemAt(pageMap, 3)).toEqual({ id: 'p0-3' });
  });

  it('returns null while the item\'s page is not cached (loading)', () => {
    const cache = new PageCache();
    cache.set(0, matchesFor(0));
    const pageMap = pageMapFor(25);
    // Index 15 is on page 1, not cached.
    expect(cache.itemAt(pageMap, 15)).toBeNull();
  });

  it('finds an item across a server page boundary once both pages are cached', () => {
    const cache = new PageCache();
    cache.set(0, matchesFor(0));
    cache.set(1, matchesFor(1));
    const pageMap = pageMapFor(25);
    expect(cache.itemAt(pageMap, 10)).toEqual({ id: 'p1-0' });
    expect(cache.itemAt(pageMap, 9)).toEqual({ id: 'p0-9' });
  });
});

describe('PageCache.pageOf', () => {
  it('maps an absolute index to its server page', () => {
    const cache = new PageCache();
    const pageMap = pageMapFor(25);
    expect(cache.pageOf(pageMap, 0)).toBe(0);
    expect(cache.pageOf(pageMap, 10)).toBe(1);
    expect(cache.pageOf(pageMap, 24)).toBe(2);
  });
});
