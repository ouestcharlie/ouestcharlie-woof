import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ResultBrowser } from './resultBrowser.svelte.js';
import { initServerOrigins } from './api.svelte.js';

// fetch is mocked per URL (not in call order): each test installs a map of
// path -> response (or a deferred promise, for ordering races) and a fetch
// that looks the path up, so test intent reads from the map instead of from
// a brittle sequence of mockResolvedValueOnce calls.

function makeMatch(i) {
  return { contentHash: `hash${i}`, filename: `IMG_${i}.jpg` };
}

function makeMatches(n, offset = 0) {
  return Array.from({ length: n }, (_, i) => makeMatch(offset + i));
}

function session(overrides = {}) {
  return {
    matches: [],
    sort: { by: null, order: null, reversible: false },
    pageMap: [{ pageSize: 10, pageCount: 1, totalCount: 0 }],
    ...overrides,
  };
}

/** A deferred promise, for controlling resolution order explicitly. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function okResponse(data) {
  return { ok: true, json: () => Promise.resolve(data) };
}

function failResponse(statusText = 'Not Found') {
  return { ok: false, statusText };
}

/** fetch stub: looks up `routes[path]` — a response, a function returning
 * one, or a promise (for deferred resolution) — keyed by the request path
 * (origin stripped). Missing routes reject. */
function fetchStub(routes) {
  return vi.fn((url, options) => {
    const path = url.replace('http://localhost', '');
    const entry = routes[path];
    if (entry === undefined) return Promise.reject(new Error(`unexpected request: ${path}`));
    const resolved = typeof entry === 'function' ? entry(options) : entry;
    return resolved instanceof Promise ? resolved : Promise.resolve(resolved);
  });
}

beforeEach(() => {
  initServerOrigins(['http://localhost']);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------

describe('ResultBrowser.load', () => {
  it('sets matches, pageMap, sort and selects item 0, seeding the cache', async () => {
    const data = session({
      matches: makeMatches(3),
      sort: { by: 'dateTaken', order: 'desc', reversible: true },
      pageMap: [{ pageSize: 500, pageCount: 1, totalCount: 3 }],
    });
    global.fetch = fetchStub({ '/gallery/tok/results': okResponse(data) });

    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);

    expect(browser.matches).toEqual(data.matches);
    expect(browser.pageMap).toEqual(data.pageMap);
    expect(browser.sort).toEqual(data.sort);
    expect(browser.selected).toBe(0);
    expect(browser.sessionId).toBe('tok');
    expect(browser.loading).toBe(false);
    expect(browser.itemAt(0)).toEqual(makeMatch(0)); // the cache was seeded
  });

  it('selects null for an empty result', async () => {
    global.fetch = fetchStub({ '/gallery/tok/results': okResponse(session()) });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    expect(browser.selected).toBeNull();
  });

  it('maps a failure through the caller-supplied function and keeps loading', async () => {
    global.fetch = fetchStub({ '/gallery/tok/results': failResponse('Forbidden') });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => `mapped: ${err.message}`);
    expect(browser.error).toBe('mapped: Forbidden');
    // pageMap stays null: a populated grid would otherwise crash.
    expect(browser.pageMap).toBeNull();
    expect(browser.loading).toBe(true);
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser.select', () => {
  async function loadedBrowser() {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    return browser;
  }

  it('selects within the current page without fetching', async () => {
    const browser = await loadedBrowser();
    global.fetch.mockClear();
    await browser.select(5);
    expect(browser.selected).toBe(5);
    expect(browser.indexInPage).toBe(5);
    expect(browser.serverPage).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fetches once when crossing a server page, then serves the cache', async () => {
    const browser = await loadedBrowser();
    await browser.select(12);
    expect(browser.selected).toBe(12);
    expect(browser.serverPage).toBe(1);
    expect(browser.indexInPage).toBe(2);
    expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok/results/page/1');

    global.fetch.mockClear();
    await browser.select(3); // back to page 0, cached
    await browser.select(12); // forward again, cached
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('keeps the selection and sets error on a failed page fetch', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': failResponse('Internal Server Error'),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);

    await browser.select(12);
    expect(browser.selected).toBe(0); // unchanged
    expect(browser.error).toMatch(/Internal Server Error/);
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser.step', () => {
  it('does nothing before the first item', async () => {
    const pm = [{ pageSize: 10, pageCount: 1, totalCount: 5 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(5), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.step(-1);
    expect(browser.selected).toBe(0);
  });

  it('does nothing past the last item', async () => {
    const pm = [{ pageSize: 10, pageCount: 1, totalCount: 5 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(5), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(4);
    await browser.step(1);
    expect(browser.selected).toBe(4);
  });

  it('steps across a server page boundary', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(9);
    await browser.step(1);
    expect(browser.selected).toBe(10);
    expect(browser.serverPage).toBe(1);
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser.itemAt', () => {
  it('returns the item across a boundary once cached, null while not', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    const { promise, resolve } = deferred();
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': () => promise,
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);

    expect(browser.itemAt(10)).toBeNull(); // page 1 not requested yet

    const selectPromise = browser.select(10);
    expect(browser.itemAt(10)).toBeNull(); // still loading
    resolve(okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })));
    await selectPromise;
    expect(browser.itemAt(10)).toEqual(makeMatch(10));
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser.prefetchAround', () => {
  it('prefetches the next page near the end without moving the selection', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(9); // last item of page 0

    await browser.prefetchAround(2);
    expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok/results/page/1');
    expect(browser.selected).toBe(9); // unmoved
    expect(browser.matches).toEqual(makeMatches(10)); // current page unmoved

    global.fetch.mockClear();
    await browser.select(10); // now served from the cache
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('prefetches the previous page near the start', async () => {
    // 5 pages; visiting 0..4 in order evicts 0 and 1 (MAX_CACHED_PAGES is 3),
    // leaving {2,3,4} — so back at page 2, its previous neighbor (page 1) is
    // genuinely uncached, exercising the fetch path rather than a cache hit.
    const pm = [{ pageSize: 10, pageCount: 5, totalCount: 50 }];
    const pageResponse = (n) => okResponse(session({ matches: makeMatches(10, n * 10), pageMap: pm }));
    global.fetch = fetchStub({
      '/gallery/tok/results': pageResponse(0),
      '/gallery/tok/results/page/1': pageResponse(1),
      '/gallery/tok/results/page/2': pageResponse(2),
      '/gallery/tok/results/page/3': pageResponse(3),
      '/gallery/tok/results/page/4': pageResponse(4),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(11); // page 1
    await browser.select(21); // page 2
    await browser.select(31); // page 3
    await browser.select(41); // page 4 — evicts pages 0 and 1 along the way
    await browser.select(21); // back to page 2, index 1 (cached)

    global.fetch = fetchStub({ '/gallery/tok/results/page/1': pageResponse(1) });
    await browser.prefetchAround(2);
    expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok/results/page/1');
  });

  it('does nothing when not near either end', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(5);
    global.fetch.mockClear();
    await browser.prefetchAround(2);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fails silently, leaving the neighbor uncached', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/tok/results/page/1': failResponse('boom'),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(9);
    await expect(browser.prefetchAround(2)).resolves.not.toThrow();
    expect(browser.itemAt(10)).toBeNull();
    // A failed prefetch does not surface in the footer — stepping there
    // normally retries it.
    expect(browser.error).toBeNull();
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser.reverse', () => {
  function reversibleSession(overrides = {}) {
    return session({
      matches: makeMatches(3),
      sort: { by: 'dateTaken', order: 'desc', reversible: true },
      pageMap: [{ pageSize: 500, pageCount: 1, totalCount: 3 }],
      ...overrides,
    });
  }

  it('creates a new session id and an empty cache', async () => {
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(reversibleSession()),
      '/gallery/tok/results/reverse': okResponse({
        session_id: 'tok-rev',
        ...reversibleSession({ sort: { by: 'dateTaken', order: 'asc', reversible: true } }),
      }),
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.reverse();

    expect(browser.sessionId).toBe('tok-rev');
    expect(browser.sort.order).toBe('asc');
    expect(browser.selected).toBe(0);
    expect(browser.itemAt(0)).toEqual(makeMatch(0));
  });

  it('a second reverse reuses the first derived id instead of calling reverseSession again', async () => {
    const original = reversibleSession();
    const reversed = reversibleSession({ sort: { by: 'dateTaken', order: 'asc', reversible: true } });
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(original),
      '/gallery/tok/results/reverse': okResponse({ session_id: 'tok-rev', ...reversed }),
      '/gallery/tok-rev/results': okResponse(original), // re-fetched on the 2nd press
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.reverse();
    await browser.reverse();

    expect(browser.sessionId).toBe('tok');
    expect(browser.sort.order).toBe('desc');
    expect(global.fetch).not.toHaveBeenCalledWith('http://localhost/gallery/tok-rev/results/reverse',
      expect.anything(),
    );
  });

  it('falls back to reverseSession when the reused id is stale', async () => {
    const original = reversibleSession();
    const reversed = reversibleSession({ sort: { by: 'dateTaken', order: 'asc', reversible: true } });
    const browser = new ResultBrowser();

    global.fetch = fetchStub({ '/gallery/tok/results': okResponse(original) });
    await browser.load('tok', (err) => err.message);

    // tok -> tok-rev (asc), via reverseSession (no reused id yet).
    global.fetch = fetchStub({
      '/gallery/tok/results/reverse': okResponse({ session_id: 'tok-rev', ...reversed }),
    });
    await browser.reverse();
    expect(browser.sessionId).toBe('tok-rev');

    // tok-rev -> tok (desc), reusing the known original id — not stale.
    global.fetch = fetchStub({ '/gallery/tok/results': okResponse(original) });
    await browser.reverse();
    expect(browser.sessionId).toBe('tok');

    // tok -> tok-rev (asc) again: the previously known 'tok-rev' id has since
    // been evicted server-side — fetchResults for it fails, so this falls
    // back to a fresh reverseSession() call.
    global.fetch = fetchStub({
      '/gallery/tok-rev/results': failResponse('Not Found'),
      '/gallery/tok/results/reverse': okResponse({ session_id: 'tok-rev-2', ...reversed }),
    });
    await browser.reverse();
    expect(browser.sessionId).toBe('tok-rev-2');
  });
});

// ---------------------------------------------------------------------

describe('ResultBrowser race safety', () => {
  it('drops a page fetch that resolves after a new load()', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    const slowPage = deferred();
    global.fetch = fetchStub({
      '/gallery/a/results': okResponse(session({ matches: makeMatches(10), pageMap: pm })),
      '/gallery/a/results/page/1': () => slowPage.promise,
    });
    const browser = new ResultBrowser();
    await browser.load('a', (err) => err.message);

    const selectPromise = browser.select(10); // in flight against session "a"

    // A new search starts (a different session) before the page/1 fetch
    // resolves.
    global.fetch = fetchStub({
      '/gallery/b/results': okResponse(session({ matches: makeMatches(5), pageMap: [{ pageSize: 10, pageCount: 1, totalCount: 5 }] })),
    });
    await browser.load('b', (err) => err.message);
    const bMatches = browser.matches;

    // Now the stale session-"a" page fetch resolves.
    slowPage.resolve(okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })));
    await selectPromise;

    // Session "b"'s state must be untouched by the stale response.
    expect(browser.sessionId).toBe('b');
    expect(browser.matches).toBe(bMatches);
    expect(browser.itemAt(10)).toBeNull(); // the stale page never entered the (now session "b") cache
  });

  it('drops a prefetch that resolves after reverse()', async () => {
    const pm = [{ pageSize: 10, pageCount: 2, totalCount: 20 }];
    const slowPrefetch = deferred();
    global.fetch = fetchStub({
      '/gallery/tok/results': okResponse(session({
        matches: makeMatches(10),
        pageMap: pm,
        sort: { by: 'dateTaken', order: 'desc', reversible: true },
      })),
      '/gallery/tok/results/page/1': () => slowPrefetch.promise,
    });
    const browser = new ResultBrowser();
    await browser.load('tok', (err) => err.message);
    await browser.select(9);

    const prefetchPromise = browser.prefetchAround(2); // in flight against session "tok"

    global.fetch = fetchStub({
      '/gallery/tok/results/reverse': okResponse({
        session_id: 'tok-rev',
        ...session({
          matches: makeMatches(3),
          pageMap: [{ pageSize: 500, pageCount: 1, totalCount: 3 }],
          sort: { by: 'dateTaken', order: 'asc', reversible: true },
        }),
      }),
    });
    await browser.reverse();

    slowPrefetch.resolve(okResponse(session({ matches: makeMatches(10, 10), pageMap: pm })));
    await prefetchPromise;

    expect(browser.sessionId).toBe('tok-rev');
    // The stale prefetch must not have entered the reversed session's cache.
    expect(browser.itemAt(10)).toBeNull();
  });
});
