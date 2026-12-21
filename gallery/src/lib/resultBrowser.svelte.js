/**
 * Owns a gallery result, its server pages and the selection: a single
 * reactive object (Svelte 5 runes in a class, like api.svelte.js and
 * mcpSession.svelte.js) so every reader — MediaGrid, PreviewPanel, NavStrip —
 * stays in sync without stores or a manual "version" counter.
 *
 * The selection is one absolute index into the whole result (`selected`, or
 * `null`); the in-page index is derived from it with `pageOf`. `serverPage`
 * is kept in sync with `selected` by every method that moves either, rather
 * than derived from it outright: `viewPage()` lets a view switch the current
 * page before it has picked which item it wants on it (MediaGrid's and
 * PreviewPanel's page-then-item stepping), which `select(absIndex)` also
 * uses internally when the target item is on another page (cache first). A
 * server page's matches are cached (PageCache,
 * bounded to its MAX_CACHED_PAGES window) so the thumbnail strip can show
 * neighbor items across a server-page boundary, and so re-crossing a page
 * boundary that is still cached is instant.
 *
 * Race safety: `load()` and `reverse()` each start a new "generation"; a
 * page fetch or prefetch started under an older generation (or for a
 * session that `load()`/`reverse()` has since replaced) is discarded on
 * arrival instead of writing into the current session's state or cache —
 * otherwise a request in flight when a new search starts, or when the sort
 * order is reversed, could land a server page under the wrong session,
 * whose thumbnails and previews then fail (the server does not hold that
 * page in the new session's window).
 */

import { SvelteMap } from 'svelte/reactivity';
import { fetchResults, fetchResultsPage, reverseSession, initSessionId } from './api.svelte.js';
import { pageOf, totalServerPages } from './pagination.js';
import { PageCache } from './pageCache.js';
import * as m from '../paraglide/messages.js';

export class ResultBrowser {
  sessionId = $state(null);
  pageMap = $state(null);
  sort = $state({ by: null, order: null, reversible: false });
  // Current server page's matches.
  matches = $state([]);
  // The server page `matches` holds. Kept in sync with `selected` by every
  // method that changes either (select, step, viewPage) — not itself derived
  // from `selected`, so a page can be switched (viewPage, for a view's
  // "load the page, then I'll pick the item" two-step) before the selection
  // follows.
  serverPage = $state(0);
  // Absolute index into the whole result, or null when the result is empty.
  selected = $state(null);
  loading = $state(true);
  pageLoading = $state(false);
  reversing = $state(false);
  error = $state(null);

  indexInPage = $derived(
    this.selected != null && this.pageMap ? pageOf(this.pageMap, this.selected).indexInPage : null,
  );
  total = $derived(
    this.pageMap ? this.pageMap.reduce((sum, e) => sum + e.totalCount, 0) : this.matches.length,
  );
  current = $derived(this.indexInPage != null ? (this.matches[this.indexInPage] ?? null) : null);

  // Cache of recently-fetched server pages, backed by a reactive SvelteMap so
  // readers (NavStrip, via itemAt) re-run without a manual version counter.
  #cache = new PageCache(SvelteMap);

  // Bumped by load() and reverse(): the identity of the current "attempt".
  // A page fetch or prefetch captures it when it starts and checks it again
  // on arrival — see the module docstring.
  #generation = 0;

  // Session ids for both sort orders of the current gallery card, keyed by
  // order ("asc" | "desc") — lets a second reverse() return to the original
  // session instead of creating a third one. Reset on every new load().
  #reverseSessionIds = {};

  /**
   * Fetch session `sid` and select item 0. Shared by the direct-URL and MCP
   * tool-result entry paths, which map a failure to their own message.
   * @param {string} sid
   * @param {(err: Error) => string} mapError
   * @returns {Promise<boolean>} true once the session is applied; false on
   *   failure or if superseded by a later load()/reverse() before it resolved
   *   — callers that reset their own view state (e.g. snapping back to Grid)
   *   only on a successful load check this.
   */
  async load(sid, mapError) {
    const generation = ++this.#generation;
    this.loading = true;
    try {
      const data = await fetchResults(sid);
      if (generation !== this.#generation) return false; // superseded
      this.#reverseSessionIds = data.sort?.order ? { [data.sort.order]: sid } : {};
      this.#applySession(data, sid);
      return true;
    } catch (err) {
      if (generation !== this.#generation) return false;
      // The result stays in its loading (skeleton) state — pageMap is still
      // null, so rendering the populated grid would crash — while the error
      // shows in the footer, only when no older result is shown.
      if (!this.matches.length) this.error = mapError(err);
      return false;
    }
  }

  #applySession(data, sid) {
    this.sessionId = sid;
    this.matches = data.matches ?? [];
    this.pageMap = data.pageMap;
    this.sort = data.sort ?? { by: null, order: null, reversible: false };
    this.error = null;
    this.loading = false;
    this.serverPage = 0;
    this.selected = this.matches.length > 0 ? 0 : null;
    // New session (new search, or a sort reversal's derived session id):
    // start the cache empty rather than carrying over pages that belong to a
    // different session (and, server-side, a different recent-pages window).
    this.#cache.clear();
    this.#cache.set(0, this.matches);
  }

  /**
   * Select an item by its absolute index across the whole result. Loads its
   * server page first (cache first, then the server) when it is not the
   * current one. On failure the selection stays put.
   * @param {number} absIndex
   */
  async select(absIndex) {
    if (!this.pageMap) return;
    const { serverPage: targetPage } = pageOf(this.pageMap, absIndex);
    if (targetPage === this.serverPage) {
      this.selected = absIndex;
      return;
    }
    if (await this.viewPage(targetPage)) {
      this.selected = absIndex;
    }
  }

  /**
   * Switch the current server page to `page` without moving the selection —
   * for a view's two-step pattern (load the target page, then pick an item
   * within it by a page-local index), kept at the view's own prop boundary.
   * Cache first, then the server; true on success, false on failure (the
   * error then shows in the footer and the page stays put).
   * @param {number} page
   * @returns {Promise<boolean>}
   */
  async viewPage(page) {
    if (page === this.serverPage) return true;
    return this.#loadServerPage(page);
  }

  /**
   * Move the selection by `delta`, clamped to the result. A no-op past
   * either end.
   * @param {number} delta
   */
  async step(delta) {
    if (this.selected == null) return;
    const target = this.selected + delta;
    if (target < 0 || target >= this.total) return;
    await this.select(target);
  }

  /**
   * The match at absolute index `absIndex`, or null while its server page is
   * not cached yet.
   * @param {number} absIndex
   * @returns {any | null}
   */
  itemAt(absIndex) {
    if (!this.pageMap) return null;
    return this.#cache.itemAt(this.pageMap, absIndex);
  }

  /**
   * Prefetch a neighbor server page into the cache when the selection is
   * within `k` items of either end of its own page — for the thumbnail strip,
   * which shows items across a server-page boundary. Never touches the
   * current page or selection; a failed prefetch just leaves that neighbor's
   * thumbnails loading (stepping there normally retries it).
   * @param {number} k
   */
  async prefetchAround(k) {
    if (this.selected == null || !this.pageMap || k <= 0) return;
    const total = totalServerPages(this.pageMap);
    if (this.indexInPage < k && this.serverPage > 0) {
      await this.#prefetchPage(this.serverPage - 1);
    }
    if (this.indexInPage >= this.matches.length - k && this.serverPage + 1 < total) {
      await this.#prefetchPage(this.serverPage + 1);
    }
  }

  /**
   * Reverse the current sort order in place, as a new session derived from
   * the current one (reversing the session itself would also flip any other
   * gallery card backed by it, and would replace the matches its thumbnails
   * depend on). A second call returns to the original session: the target
   * order's session id is reused if still alive, falling back to a fresh
   * reverseSession() call otherwise (including on a stale id's failure).
   */
  async reverse() {
    if (!this.sort.reversible || this.reversing) return;
    const targetOrder = this.sort.order === 'desc' ? 'asc' : 'desc';
    const generation = ++this.#generation;
    this.reversing = true;
    try {
      let targetId = this.#reverseSessionIds[targetOrder];
      let data = null;
      if (targetId) {
        try {
          data = await fetchResults(targetId);
        } catch {
          targetId = null; // stale (e.g. evicted) — fall back below
        }
      }
      if (!targetId) {
        const result = await reverseSession(this.sessionId);
        targetId = result.session_id;
        data = result;
      }
      if (generation !== this.#generation) return; // superseded
      this.#reverseSessionIds = { ...this.#reverseSessionIds, [targetOrder]: targetId };
      initSessionId(targetId);
      this.#applySession(data, targetId);
    } catch (err) {
      if (generation === this.#generation) this.error = m.status_error({ message: err.message });
    } finally {
      if (generation === this.#generation) this.reversing = false;
    }
  }

  // Switch to another server page: from the cache when it holds the page
  // (the strip's prefetch, or a page just left), else from the server. A
  // cache hit is safe for media: the server keeps the same 3-page window,
  // with the same eviction rule, updated at the same moments (fetches only),
  // so a cached page's thumbnails and previews are still served.
  async #loadServerPage(page) {
    if (!this.sessionId) return false;
    const cached = this.#cache.get(page);
    if (cached) {
      this.matches = cached;
      this.serverPage = page;
      this.error = null;
      return true;
    }
    return this.#fetchServerPage(page);
  }

  // Fetch another server page from the server, always. true on success,
  // false on failure (the error then shows in the footer and the selection
  // stays put). Dropped on arrival if superseded by a later load()/reverse()
  // or by another session taking over meanwhile — see the module docstring.
  async #fetchServerPage(page) {
    if (!this.sessionId) return false;
    const generation = this.#generation;
    const sid = this.sessionId;
    this.pageLoading = true;
    try {
      const data = await fetchResultsPage(sid, page);
      if (generation !== this.#generation || sid !== this.sessionId) return false;
      this.matches = data.matches ?? [];
      this.serverPage = page;
      this.#cache.set(page, this.matches);
      this.error = null;
      return true;
    } catch (err) {
      if (generation !== this.#generation || sid !== this.sessionId) return false;
      this.error = m.status_error_loading_page({ message: err.message });
      return false;
    } finally {
      if (generation === this.#generation) this.pageLoading = false;
    }
  }

  // Best-effort prefetch; dropped on arrival under the same conditions as
  // #fetchServerPage.
  async #prefetchPage(page) {
    if (!this.sessionId || this.#cache.has(page)) return;
    const generation = this.#generation;
    const sid = this.sessionId;
    try {
      const data = await fetchResultsPage(sid, page);
      if (generation !== this.#generation || sid !== this.sessionId) return;
      this.#cache.set(page, data.matches ?? []);
    } catch {
      // Best-effort — see above.
    }
  }
}
