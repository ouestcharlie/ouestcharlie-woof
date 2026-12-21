// Client-side cache of recently-fetched server pages, for the Preview
// thumbnail strip: showing neighbor items across a server-page boundary
// requires holding more than one server page's matches at a time.
//
// Bounded to MAX_CACHED_PAGES pages (mirrors the server's own recent-pages
// window in gallery_session_manager.py) so memory stays flat regardless of
// how far the user has browsed.

import { pageOf } from './pagination.js';

export const MAX_CACHED_PAGES = 3;

/**
 * Bounded cache of server pages' matches, keyed by 0-indexed server page.
 */
export class PageCache {
  /**
   * @param {new () => Map<number, any[]>} MapImpl - the Map implementation
   *   backing the cache. Defaults to the plain `Map`; callers that need the
   *   cache's contents to be observed reactively (e.g. ResultBrowser, a
   *   Svelte 5 rune-based class) pass `SvelteMap` from `svelte/reactivity`
   *   instead.
   */
  constructor(MapImpl = Map) {
    this.pages = new MapImpl();
  }

  /**
   * Record *matches* as the content of server page `page`, evicting the
   * cached page farthest (in page number) from `page` if now over capacity —
   * that page is the one least likely to still be needed as the selection
   * keeps moving around `page`.
   * @param {number} page
   * @param {any[]} matches
   */
  set(page, matches) {
    this.pages.set(page, matches);
    while (this.pages.size > MAX_CACHED_PAGES) {
      let farthest = null;
      let farthestDist = -1;
      for (const p of this.pages.keys()) {
        const dist = Math.abs(p - page);
        if (dist > farthestDist) {
          farthestDist = dist;
          farthest = p;
        }
      }
      this.pages.delete(farthest);
    }
  }

  /** Whether server page `page` is currently cached. */
  has(page) {
    return this.pages.has(page);
  }

  /** Matches of server page `page`, or null if not cached. */
  get(page) {
    return this.pages.get(page) ?? null;
  }

  /** Drop every cached page (e.g. on a new search result). */
  clear() {
    this.pages.clear();
  }

  /**
   * The match at absolute index `absIndex` across the whole result, or null
   * while its server page is not in the cache yet (still loading, or not
   * requested).
   * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
   * @param {number} absIndex
   * @returns {any | null}
   */
  itemAt(pageMap, absIndex) {
    const { serverPage, indexInPage } = pageOf(pageMap, absIndex);
    const matches = this.get(serverPage);
    return matches ? (matches[indexInPage] ?? null) : null;
  }

  /**
   * The server page containing absolute index `absIndex`.
   * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
   * @param {number} absIndex
   * @returns {number}
   */
  pageOf(pageMap, absIndex) {
    return pageOf(pageMap, absIndex).serverPage;
  }
}
