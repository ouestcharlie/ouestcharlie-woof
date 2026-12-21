<script>
  import { onMount, onDestroy, untrack } from 'svelte';
  import MediaGrid from './components/MediaGrid.svelte';
  import PreviewPanel from './components/PreviewPanel.svelte';
  import IndexingProgress from './components/IndexingProgress.svelte';
  import {
    initServerOrigins,
    initSessionId,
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
  import { ResultBrowser } from './lib/resultBrowser.svelte.js';
  import { itemOffset } from './lib/pagination.js';

  // Owns the result, its server pages, the page cache and the selection —
  // see lib/resultBrowser.svelte.js. App keeps only what is about the app
  // itself: layout and heights, safe area, host height reporting, full
  // screen, views, indexing mode, MCP wiring.
  const browser = new ResultBrowser();

  let querySummary = $state('');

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
  let bandHeight = $derived(browser.sort.by === 'dateTaken' ? BAND_HEIGHT : 0);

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
    if (view !== 'preview' || browser.selected === null) return;
    const ratio = displayedAspectRatio(browser.current);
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

  // Load a gallery session and snap the view back to Grid (never on a
  // reverse-sort in-place order change, which keeps the view and the stage
  // growth — see onReverseSort). Shared by the direct-URL path and the MCP
  // tool-result path, which map a load failure to their own message.
  async function loadGallery(sid, mapError) {
    if (await browser.load(sid, mapError)) {
      view = 'grid';
      tallestRatio = 0;
    }
  }

  /** Current sort order's label ("Newest first", "Highest first", …). */
  function sortOrderLabel() {
    const kind = sortFieldKind(browser.sort.by);
    const desc = browser.sort.order === 'desc';
    if (kind === 'date') return desc ? m.sort_newest_first() : m.sort_oldest_first();
    if (kind === 'numeric') return desc ? m.sort_highest_first() : m.sort_lowest_first();
    if (kind === 'text') return desc ? m.sort_z_to_a() : m.sort_a_to_z();
    return desc ? m.sort_descending() : m.sort_ascending();
  }

  // Adapters between the module's absolute-index selection and the views'
  // page-local-index props (MediaGrid, PreviewPanel): translate a page-local
  // index on the server page the module currently has loaded (browser.matches,
  // browser.serverPage) into the absolute index `select` expects.
  function selectLocal(localIndex) {
    browser.select(itemOffset(browser.pageMap, browser.serverPage) + localIndex);
  }

  // The thumbnail strip already works in absolute indexes.
  const pageCacheForViews = { itemAt: (_pageMap, absIndex) => browser.itemAt(absIndex) };

  // When the selection is within `thumbsPerSide` items of either end of its
  // server page, prefetch the neighbor page so the strip can show items
  // across the boundary. Never touches the current page or selection.
  $effect(() => {
    if (view !== 'preview') return;
    browser.prefetchAround(thumbsPerSide);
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
      {#if browser.sort.reversible && view === 'grid'}
        <button
          class="reverse-sort"
          aria-label={m.toolbar_reverse_sort({ label: sortOrderLabel() })}
          title={m.toolbar_reverse_sort({ label: sortOrderLabel() })}
          aria-busy={browser.reversing}
          disabled={browser.reversing}
          onclick={() => browser.reverse()}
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
          disabled={browser.selected === null}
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
        matches={browser.matches}
        loading={browser.loading || browser.pageLoading || browser.reversing}
        selectedIndex={browser.indexInPage}
        {thumbnailTile}
        serverPage={browser.serverPage}
        pageMap={browser.pageMap}
        width={gridWidth}
        {stageHeight}
        error={browser.error}
        sortBy={browser.sort.by}
        onFetchServerPage={(page) => browser.viewPage(page)}
        onSelect={(i) => { selectLocal(i); view = 'preview'; }}
        onPageSelect={selectLocal}
      />
    </div>

    {#if browser.selected !== null}
      <div class="view" class:hidden={view !== 'preview'}>
        <PreviewPanel
          matches={browser.matches}
          selectedIndex={browser.indexInPage}
          active={view === 'preview'}
          stageWidth={gridWidth}
          {stageHeight}
          {narrow}
          sessionId={browser.sessionId}
          onShownRatio={(ratio) => { if (1 / ratio > tallestRatio) tallestRatio = 1 / ratio; }}
          serverPage={browser.serverPage}
          pageMap={browser.pageMap}
          error={browser.error}
          onFetchServerPage={(page) => browser.viewPage(page)}
          onNavigate={selectLocal}
          {previewUrl}
          {videoUrl}
          pageCache={pageCacheForViews}
          {thumbnailTile}
          onSelectAbsolute={(absIndex) => browser.select(absIndex)}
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
