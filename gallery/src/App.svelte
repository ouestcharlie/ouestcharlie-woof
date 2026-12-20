<script>
  import { onMount, onDestroy, untrack } from 'svelte';
  import MediaGrid from './components/MediaGrid.svelte';
  import PreviewPanel from './components/PreviewPanel.svelte';
  import IndexingProgress from './components/IndexingProgress.svelte';
  import {
    initServerOrigins,
    initSessionId,
    fetchResults,
    fetchResultsPage,
    reverseSession,
    thumbnailUrl,
    previewUrl,
    videoUrl,
  } from './lib/api.svelte.js';
  import * as m from './paraglide/messages.js';
  import { sortFieldKind } from './lib/format.js';
  import { applyLocale } from './lib/locale.js';
  import { notifyHostHeight } from './lib/hostSize.js';
  import { initMcpSession } from './lib/mcpSession.svelte.js';
  import {
    TOOLBAR_HEIGHT,
    FOOTER_HEIGHT,
    BAND_HEIGHT,
    NARROW_BREAKPOINT,
    inlineGalleryHeight,
    inlineStageHeight,
    displayedAspectRatio,
  } from './lib/layout.js';
  import { PageCache } from './lib/pageCache.js';
  import { pageOf, totalServerPages } from './lib/pagination.js';

  let sessionId = $state(null);
  let matches = $state([]);
  let querySummary = $state('');
  let serverPage = $state(0);
  let pageMap = $state(null);
  let sort = $state({ by: null, order: null, reversible: false });
  // Session ids for both sort orders of the current gallery card, keyed by
  // order ("asc" | "desc") — lets a second press of the reverse button return
  // to the original session instead of creating a third one. Reset whenever a
  // new search result (not a reversal) loads.
  let reverseSessionIds = $state({});
  let reversing = $state(false);
  // Last load error, shown in the footer in place of the pager until the next
  // successful load.
  let error = $state(null);

  let loading = $state(true);
  let serverPageLoading = $state(false);
  let selectedIndex = $state(null);

  // Cache of recently-fetched server pages, for the Preview thumbnail strip
  // (which shows neighbor items that may live on an adjacent server page).
  // Belongs to the current session id alone: cleared on every new search
  // result and on every 81b sort reversal (a derived session id), so a
  // stale cache never serves — or even just displays stale thumbnails for —
  // items of a different session.
  const pageCache = new PageCache();
  // Bumped on every pageCache mutation so effects/derived values that read
  // from it (a plain class instance, outside Svelte's reactivity) re-run.
  let pageCacheVersion = $state(0);
  // Thumbnails per side the strip currently renders (the larger of the two
  // sides' measured widths) — the prefetch window radius *k*.
  let thumbsPerSide = $state(0);
  let mcpApp = $state(null);
  let mcpReady = $state(false); // true once app.connect() resolves
  let isFullscreen = $state(false);
  let view = $state('grid'); // 'grid' | 'preview'
  let mode = $state('gallery'); // 'gallery' | 'indexing'
  let modeKnown = $state(false); // false until first ontoolresult or URL param processed
  let indexingSessionId = $state(null);

  // Host safe-area insets, applied as padding on the root: toolbar, grid and
  // footer all sit inside them.
  let safeArea = $state({ top: 0, right: 0, bottom: 0, left: 0 });
  let appWidth = $state(0); // .app clientWidth, padding included
  let viewportHeight = $state(0);

  // The grid spans the whole width inside the left/right insets.
  let gridWidth = $derived(Math.max(0, appWidth - safeArea.left - safeArea.right));

  // Below this width the details panel becomes a Details button + overlay
  // instead of a docked side panel — one source of truth, from the width
  // measured here (also used for tile sizing), no CSS media query.
  let narrow = $derived(gridWidth < NARROW_BREAKPOINT);

  // Day headings are on for the whole result (only `sort.by` matters —
  // reversing via the toolbar button keeps the field, only flips the order),
  // so the card height is stable while paging within one result and only
  // differs between a headings-on and a headings-off result.
  let bandHeight = $derived(sort.by === 'dateTaken' ? BAND_HEIGHT : 0);

  // Full screen: tiles are sized from the height left for the grid. Laid out
  // by the container's size, not the display mode alone: in full screen the
  // iframe viewport is fixed by the host, so its height is stable.
  let fullscreenGridHeight = $derived(
    isFullscreen
      ? viewportHeight - safeArea.top - safeArea.bottom - TOOLBAR_HEIGHT - FOOTER_HEIGHT
      : null,
  );

  // body { height: 100%; overflow: hidden } prevents the SDK's autoResize (ResizeObserver on body)
  // from ever firing. Manually notify the host of the inline height.
  //
  // Tallest item shown in Preview so far, as height / width (0: none yet),
  // from the item's metadata on selection and from the decoded picture once
  // loaded (PreviewPanel onShownRatio; metadata can be stale).
  // It only rises, and resets with each new search result: the stage grows to
  // fit a portrait item and never shrinks back, so the footer pager stays
  // under the pointer while stepping through items of mixed shapes.
  let tallestRatio = $state(0);
  $effect(() => {
    if (view !== 'preview' || selectedIndex === null) return;
    const ratio = displayedAspectRatio(matches[selectedIndex]);
    if (!ratio) return;
    const r = 1 / ratio;
    if (r > untrack(() => tallestRatio)) tallestRatio = r;
  });

  // Stage: the area between toolbar and footer, the same in Grid and Preview.
  // Full screen: what the fixed viewport leaves. Chat card: the grid rows,
  // grown for the tallest item shown in Preview.
  let stageHeight = $derived(
    isFullscreen ? fullscreenGridHeight : inlineStageHeight(gridWidth, tallestRatio, bandHeight),
  );

  // body { height: 100%; overflow: hidden } prevents the SDK's autoResize (ResizeObserver on body)
  // from ever firing. Manually notify the host of the inline height.
  //
  // The inline height depends on the width and on the tallest item shown
  // (toolbar + stage + footer + vertical insets), never on the iframe height:
  // the host sets the width, so there is no feedback loop.
  let inlineHeight = $derived(inlineGalleryHeight(gridWidth, safeArea, tallestRatio, bandHeight));

  let reportedHeight = null;
  $effect(() => {
    if (isFullscreen) {
      // Report again when returning to the chat card.
      reportedHeight = null;
      return;
    }
    if (!modeKnown || !mcpApp || !mcpReady) return;
    // Indexing reports its own measured height (IndexingProgress.notifyHostMeasured) —
    // a fixed value here raced it and could clamp the iframe below the real content
    // height (e.g. clipping the Stop button / summary on Windows).
    if (mode === 'indexing') return;
    if (gridWidth <= 0 || inlineHeight === reportedHeight) return;
    reportedHeight = inlineHeight;
    notifyHostHeight(mcpApp, inlineHeight);
  });

  // @param resetView - false for a reverse-sort in-place order change, which
  // must not snap back to Grid or reset the stage growth.
  function applySession(session, sid, page, resetView = true) {
    if (sid !== undefined) sessionId = sid;
    matches = session.matches ?? [];
    pageMap = session.pageMap;
    sort = session.sort ?? { by: null, order: null, reversible: false };
    serverPage = page;
    error = null;
    loading = false;
    if (resetView) {
      view = 'grid';
      tallestRatio = 0;
    }
    selectedIndex = matches.length > 0 ? 0 : null;
    // New session (new search, or a sort reversal's derived session id):
    // start the thumbnail-strip cache empty rather than carrying over pages
    // that belong to a different session (and, server-side, a different
    // recent-pages window — see gallery_session_manager.SessionHandler).
    pageCache.clear();
    pageCache.set(page, matches);
    pageCacheVersion += 1;
  }

  // Load a gallery session by its session id and apply it, mapping failures to the
  // footer. Shared by the direct-URL path and the MCP tool-result path.
  // On failure the grid stays in its loading (skeleton) state — pageMap is
  // still null, so rendering the populated grid would crash — while the error
  // shows in the footer.
  async function loadGallery(sid, onError) {
    try {
      const data = await fetchResults(sid);
      reverseSessionIds = data.sort?.order ? { [data.sort.order]: sid } : {};
      applySession(data, sid, 0);
    } catch (err) {
      if (!matches.length) error = onError(err);
    }
  }

  /** Current sort order's label ("Newest first", "Highest first", …). */
  function sortOrderLabel() {
    const kind = sortFieldKind(sort.by);
    const desc = sort.order === 'desc';
    if (kind === 'date') return desc ? m.sort_newest_first() : m.sort_oldest_first();
    if (kind === 'numeric') return desc ? m.sort_highest_first() : m.sort_lowest_first();
    if (kind === 'text') return desc ? m.sort_z_to_a() : m.sort_a_to_z();
    return desc ? m.sort_descending() : m.sort_ascending();
  }

  // Reverse the current sort order in place, as a new session (derived from
  // the current one): reversing the session itself would also flip any other
  // gallery card backed by the same session and would replace the matches its
  // thumbnails depend on. Pressing twice returns to the original session: the
  // target order's session id is reused if still alive, falling back to a
  // fresh reverseSession() call otherwise (including on a stale id's 404).
  // Offered in Grid only, which then shows the first page of the new order.
  async function onReverseSort() {
    if (!sort.reversible || reversing) return;
    reversing = true;
    const targetOrder = sort.order === 'desc' ? 'asc' : 'desc';

    try {
      let targetId = reverseSessionIds[targetOrder];
      let data = null;
      if (targetId) {
        try {
          data = await fetchResults(targetId);
        } catch {
          targetId = null; // stale (e.g. evicted) — fall back below
        }
      }
      if (!targetId) {
        const result = await reverseSession(sessionId);
        targetId = result.session_id;
        data = result;
      }
      reverseSessionIds = { ...reverseSessionIds, [targetOrder]: targetId };
      initSessionId(targetId);
      applySession(data, targetId, 0, false);
    } catch (err) {
      error = m.status_error({ message: err.message });
    } finally {
      reversing = false;
    }
  }

  // Load another server page. Resolves to true on success, false on failure
  // (the error then shows in the footer and the selection stays put).
  async function fetchServerPage(page) {
    if (!sessionId) return false;
    serverPageLoading = true;
    try {
      const data = await fetchResultsPage(sessionId, page);
      matches = data.matches ?? [];
      serverPage = page;
      pageCache.set(page, matches);
      pageCacheVersion += 1;
      // Keep the selection inside the new page until the caller picks an item.
      if (selectedIndex !== null) {
        selectedIndex = matches.length ? Math.min(selectedIndex, matches.length - 1) : null;
      }
      error = null;
      return true;
    } catch (err) {
      error = m.status_error_loading_page({ message: err.message });
      return false;
    } finally {
      serverPageLoading = false;
    }
  }

  // Preview's own page-crossing (prev/next, stepping past the loaded page's
  // last/first item): consults the cache first, since the thumbnail strip's
  // prefetch has usually already loaded the neighbor, avoiding a redundant
  // network round trip for a page the strip just fetched moments ago.
  // MediaGrid keeps calling fetchServerPage directly (unchanged by the strip).
  async function fetchServerPageForPreview(page) {
    if (!sessionId) return false;
    const cached = pageCache.get(page);
    if (cached) {
      matches = cached;
      serverPage = page;
      if (selectedIndex !== null) {
        selectedIndex = matches.length ? Math.min(selectedIndex, matches.length - 1) : null;
      }
      error = null;
      return true;
    }
    return fetchServerPage(page);
  }

  // Select an item by its absolute index across the whole result — the
  // thumbnail strip's click handler. May land on a different server page
  // than the current one; that page is already cached (prefetched) in the
  // common case, so this only falls back to a network fetch otherwise.
  async function selectAbsolute(absIndex) {
    if (!pageMap) return;
    const { serverPage: targetPage, indexInPage } = pageOf(pageMap, absIndex);
    if (targetPage === serverPage) {
      selectedIndex = indexInPage;
      return;
    }
    const cached = pageCache.get(targetPage);
    if (cached) {
      matches = cached;
      serverPage = targetPage;
      selectedIndex = indexInPage;
      return;
    }
    if (await fetchServerPage(targetPage)) {
      selectedIndex = indexInPage;
    }
  }

  // Prefetch a neighbor server page into the cache without disturbing the
  // current page or selection — a failed prefetch just leaves that
  // neighbor's thumbnails as loading skeletons; stepping there normally
  // (fetchServerPage) retries it.
  async function prefetchPage(page) {
    if (!sessionId || pageCache.has(page)) return;
    try {
      const data = await fetchResultsPage(sessionId, page);
      pageCache.set(page, data.matches ?? []);
      pageCacheVersion += 1;
    } catch {
      // Best-effort — see above.
    }
  }

  // When the selection is within `thumbsPerSide` items of either end of its
  // server page, prefetch the neighbor page so the strip can show items
  // across the boundary. Never touches the current page or selection.
  $effect(() => {
    if (view !== 'preview' || selectedIndex === null || !pageMap) return;
    const k = thumbsPerSide;
    if (k <= 0) return;
    const total = totalServerPages(pageMap);
    if (selectedIndex < k && serverPage > 0) {
      prefetchPage(serverPage - 1);
    }
    if (selectedIndex >= matches.length - k && serverPage + 1 < total) {
      prefetchPage(serverPage + 1);
    }
  });

  onDestroy(() => window.removeEventListener('keydown', onKeydown));

  onMount(() => {
    window.addEventListener('keydown', onKeydown);
    // Initial locale from the browser; refined from the MCP host context below.
    applyLocale(navigator.language);
    // Direct access: location.origin is the Woof server. In the MCP iframe it is
    // ui://… (unusable), but the tool result overrides origins before any request.
    initServerOrigins([location.origin]);

    // Path 1: direct HTTP access (Chrome, any non-MCP host) — works because
    // app.connect() may hang indefinitely outside Claude Desktop, so we cannot
    // rely on it throwing before this fallback would otherwise run. The session id
    // is the second path segment of /gallery/{session_id}/html or
    // /indexing/{session_id}/html — URL-safe by construction, so no decoding needed;
    // indexing metadata (library, partitions) is read from the status endpoint.
    const galleryPath = location.pathname?.match(/^\/gallery\/([^/]+)\/html$/);
    const indexingPath = location.pathname?.match(/^\/indexing\/([^/]+)\/html$/);
    if (indexingPath) {
      initSessionId(indexingPath[1]);
      indexingSessionId = indexingPath[1];
      mode = 'indexing';
      modeKnown = true;
      loading = false;
    } else if (galleryPath) {
      initSessionId(galleryPath[1]);
      modeKnown = true;
      loadGallery(galleryPath[1], err => m.status_error({ message: err.message }));
    }

    // Path 2: MCP Apps channel — works in Claude Desktop via postMessage.
    // Session bootstrap (App construction, tool-result parsing, host context,
    // connect handshake) lives in lib/mcpSession; here we only route its
    // callbacks into local view state.
    initMcpSession({
      onApp: (app) => { mcpApp = app; },
      onReady: () => { mcpReady = true; },
      onDisplayMode: ({ isFullscreen: fs }) => {
        if (fs !== undefined) isFullscreen = fs;
      },
      onSafeArea: (insets) => { safeArea = insets; },
      onIndexing: ({ sessionId }) => {
        indexingSessionId = sessionId;
        mode = 'indexing';
        modeKnown = true;
        loading = false;
      },
      onGallery: ({ querySummary: qs, sessionId: sid }) => {
        mode = 'gallery';
        modeKnown = true;
        querySummary = qs;
        loadGallery(sid, err => m.status_error_loading_gallery({ message: err.message }));
      },
    });
  });

  const AVIF_GRID_COLS = 8;

  /**
   * Returns tile geometry for clipping a thumbnail AVIF grid, or null if unavailable.
   */
  function thumbnailTile(match) {
    const url = thumbnailUrl(match);
    if (!url) return null;
    const col = match.tileIndex % AVIF_GRID_COLS;
    const row = Math.floor(match.tileIndex / AVIF_GRID_COLS);
    return { url, col, row, cols: AVIF_GRID_COLS };
  }

  // Woof draws no full-screen button (the host has its own trigger), but
  // Escape still leaves full screen.
  function onKeydown(e) {
    if (e.key === 'Escape' && isFullscreen) exitFullscreen();
  }

  async function exitFullscreen() {
    if (!mcpApp) return;
    await mcpApp.requestDisplayMode({ mode: 'inline' });
  }

</script>

<svelte:window bind:innerHeight={viewportHeight} />

<div
  class="app"
  class:gallery={modeKnown && mode === 'gallery'}
  bind:clientWidth={appWidth}
  style="--safe-top: {safeArea.top}px; --safe-right: {safeArea.right}px; --safe-bottom: {safeArea.bottom}px; --safe-left: {safeArea.left}px;"
>
  {#if !modeKnown}
    <!-- waiting for first tool result — render nothing to avoid gallery skeleton flash -->
  {:else if mode === 'indexing'}
    <IndexingProgress
      sessionId={indexingSessionId}
      {mcpApp}
      {mcpReady}
    />
  {:else}
    <header class="toolbar">
      <h1>{querySummary || 'OuEstCharlie'}</h1>
      <!-- Grid only: the order is a property of the list; Preview shows one
           item, where reversing makes no sense. -->
      {#if sort.reversible && view === 'grid'}
        <button
          class="reverse-sort"
          aria-label={m.toolbar_reverse_sort({ label: sortOrderLabel() })}
          title={m.toolbar_reverse_sort({ label: sortOrderLabel() })}
          aria-busy={reversing}
          disabled={reversing}
          onclick={onReverseSort}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M4 3v9M4 3L1.5 5.5M4 3l2.5 2.5" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M12 13V4M12 13l2.5-2.5M12 13l-2.5-2.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span class="reverse-sort-label">{sortOrderLabel()}</span>
        </button>
      {/if}
      <div class="switcher" role="group" aria-label={m.toolbar_view()}>
        <button
          aria-label={m.toolbar_grid()}
          title={m.toolbar_grid()}
          aria-pressed={view === 'grid'}
          onclick={() => { view = 'grid'; }}
        >
          <span class="segment">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <rect x="2.5" y="2.5" width="5" height="5" rx="1" />
              <rect x="10.5" y="2.5" width="5" height="5" rx="1" />
              <rect x="2.5" y="10.5" width="5" height="5" rx="1" />
              <rect x="10.5" y="10.5" width="5" height="5" rx="1" />
            </svg>
          </span>
        </button>
        <span class="divider" aria-hidden="true"></span>
        <button
          aria-label={m.toolbar_preview()}
          title={m.toolbar_preview()}
          aria-pressed={view === 'preview'}
          disabled={selectedIndex === null}
          onclick={() => { view = 'preview'; }}
        >
          <span class="segment">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <rect x="2.5" y="3.5" width="13" height="11" rx="1.5" />
              <path d="M2.5 12l4-4 3 3 2-2 4 4" />
            </svg>
          </span>
        </button>
      </div>
    </header>

    <div class="view" class:hidden={view !== 'grid'}>
      <MediaGrid
        {matches}
        loading={loading || serverPageLoading || reversing}
        {selectedIndex}
        {thumbnailTile}
        serverPage={serverPage}
        {pageMap}
        width={gridWidth}
        {stageHeight}
        {error}
        sortBy={sort.by}
        onFetchServerPage={fetchServerPage}
        onSelect={(i) => { selectedIndex = i; view = 'preview'; }}
        onPageSelect={(i) => { selectedIndex = i; }}
      />
    </div>

    {#if selectedIndex !== null}
      <div class="view" class:hidden={view !== 'preview'}>
        <PreviewPanel
          {matches}
          {selectedIndex}
          active={view === 'preview'}
          stageWidth={gridWidth}
          {stageHeight}
          {narrow}
          {sessionId}
          onShownRatio={(ratio) => { if (1 / ratio > tallestRatio) tallestRatio = 1 / ratio; }}
          {serverPage}
          {pageMap}
          {error}
          onFetchServerPage={fetchServerPageForPreview}
          onNavigate={(i) => (selectedIndex = i)}
          {previewUrl}
          {videoUrl}
          {pageCache}
          {pageCacheVersion}
          {thumbnailTile}
          onSelectAbsolute={selectAbsolute}
          onThumbsPerSide={(n) => (thumbsPerSide = n)}
        />
      </div>
    {/if}
  {/if}
</div>

<style>
  :global(html),
  :global(body) {
    height: 100%;
    margin: 0;
    overflow: hidden;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--color-background-tertiary);
    color: var(--color-text-primary);
    font-family: var(--font-sans, system-ui, sans-serif);
  }

  /* The gallery sits inside the host's safe area. (The indexing view reports
     its own measured height, which does not include this padding.) */
  .app.gallery {
    padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
  }

  /* One toolbar, no border or background of its own: title on the left, the
     view switcher as the rightmost control. Fixed height (layout.js
     TOOLBAR_HEIGHT). */
  .toolbar {
    flex: none;
    height: 64px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 12px 0 16px;
  }

  .toolbar h1 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--font-text-md-size, 16px);
    line-height: var(--font-text-md-line-height, 1.4);
    font-weight: var(--font-weight-semibold, 600);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Reverse-sort control: same capsule style as the switcher, left of it.
     Icon + label above 600 px; icon-only, square (44 px) below it. */
  .reverse-sort {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 40px;
    padding: 0 14px;
    border-radius: var(--border-radius-full, 9999px);
    background: var(--color-background-primary);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-secondary);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
    color: var(--color-text-secondary);
    font-size: var(--font-text-sm-size, 13px);
    cursor: pointer;
  }

  .reverse-sort[aria-busy='true'] {
    opacity: 0.6;
    cursor: default;
  }

  .reverse-sort:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: -2px;
  }

  .reverse-sort-label {
    white-space: nowrap;
  }

  @media (max-width: 600px) {
    .reverse-sort {
      width: 44px;
      height: 44px;
      padding: 0;
      justify-content: center;
    }

    .reverse-sort-label {
      display: none;
    }
  }

  /* Segmented Grid | Preview switcher: a light capsule of icon-only segments;
     the selected one gets a darker pill fill and a darker icon. */
  .switcher {
    flex: none;
    display: flex;
    align-items: center;
    padding: 0 2px;
    border-radius: var(--border-radius-full, 9999px);
    background: var(--color-background-primary);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-secondary);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  }

  .switcher button {
    width: 48px;
    height: 40px;
    padding: 0;
    border: 0;
    background: transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .switcher button[aria-pressed='true'] {
    color: var(--color-text-primary);
  }

  .switcher button:disabled {
    color: var(--color-text-tertiary);
    cursor: default;
  }

  .switcher button:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: -2px;
    border-radius: var(--border-radius-full, 9999px);
  }

  .segment {
    width: 38px;
    height: 28px;
    border-radius: var(--border-radius-full, 9999px);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .switcher button[aria-pressed='true'] .segment {
    background: var(--color-border-tertiary);
  }

  .divider {
    width: 1px;
    height: 18px;
    background: var(--color-border-secondary);
  }

  .view {
    display: contents;
  }

  .view.hidden {
    display: none;
  }
</style>
