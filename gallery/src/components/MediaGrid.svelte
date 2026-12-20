<script>
  import * as m from '../paraglide/messages.js';
  import { formatShortDate, formatDuration } from '../lib/format.js';
  import {
    absolutePageFromMap,
    totalDisplayPages,
    displayPageRange,
  } from '../lib/pagination.js';
  import { GAP, BAND_HEIGHT, chatColumns, gridRows, tileSize } from '../lib/layout.js';
  import { dayBands } from '../lib/grouping.js';
  import Pager from './Pager.svelte';

  /**
   * @type {{
   *   matches: any[],
   *   loading: boolean,
   *   selectedIndex: number | null,
   *   thumbnailTile: (match: any) => {url: string, col: number, row: number, cols: number} | null,
   *   serverPage: number,
   *   pageMap: Array<{pageSize: number, pageCount: number, totalCount: number}> | null,
   *   onFetchServerPage: ((page: number) => Promise<boolean | void>) | null,
   *   onSelect: (index: number) => void,
   *   onPageSelect: (index: number) => void,
   *   width?: number,
   *   stageHeight?: number,
   *   error?: string | null,
   *   sortBy?: string | null,
   * }}
   */
  let {
    matches,
    loading = false,
    selectedIndex,
    thumbnailTile,
    serverPage = 0,
    pageMap,
    onFetchServerPage = null,
    onSelect,
    onPageSelect,
    // Grid width in px: the full width inside the safe area.
    width = 0,
    // Height left for the grid rows in full screen; null in the chat card,
    // where the tile size follows the width only.
    stageHeight = 0,
    error = null,
    // Current sort field; day headings show only when it is 'dateTaken'. The
    // card height stays constant while paging within one result because this
    // is fixed for the whole result (reversing keeps the field, only flips
    // the order).
    sortBy = null,
  } = $props();

  let headingsOn = $derived(sortBy === 'dateTaken');
  let bandHeight = $derived(headingsOn ? BAND_HEIGHT : 0);

  // Short datetime describes a tile better than the filename; filename is the fallback.
  function tileDescription(match) {
    const date = formatShortDate(match.dateTaken);
    if (!date) return match.filename;
    return match.mediaType === 'video'
      ? m.grid_alt_video({ date })
      : m.grid_alt_photo({ date });
  }

  // Hover tooltip: the description, plus the filename when the description replaced it.
  function tileTitle(match) {
    const alt = tileDescription(match);
    return alt === match.filename ? alt : `${alt}\n${match.filename}`;
  }

  // Tiles are sized from the width, in the chat card and in full screen; the
  // rows fill the stage height (App: grid rows grown by Preview in the chat
  // card, what the screen leaves in full screen).
  let columns = $derived(chatColumns(width));
  let rows = $derived(gridRows(width, stageHeight, bandHeight));
  let displayPageSize = $derived(columns * rows);
  // Explicit px height of the rows area, so a partial last page keeps the
  // same height and the footer does not move. It is at least the stage
  // height: in full screen the spare pixels (less than a row) stay below the
  // rows, and when Preview has grown the chat card for a portrait item the
  // footer stays where it is in Preview. Each row's footprint includes the
  // heading band when headings are on.
  let rowsHeight = $derived(
    width > 0
      ? Math.max(
          Math.floor(rows * (tileSize(width, columns) + bandHeight) + (rows - 1) * GAP),
          Math.floor(stageHeight),
        )
      : 0,
  );

  // Local page within the current server page (derived from selectedIndex).
  let localPage = $derived(selectedIndex != null ? Math.floor(selectedIndex / displayPageSize) : 0);

  let absolutePage = $derived(absolutePageFromMap(pageMap, serverPage, localPage, displayPageSize));

  let displayPageTotal = $derived(totalDisplayPages(pageMap, displayPageSize));

  // Number of local display pages within the current server page's loaded matches.
  let localPageCount = $derived(Math.max(1, Math.ceil(matches.length / displayPageSize)));

  let hasMore = $derived(serverPage < pageMap.reduce((s, e) => s + e.pageCount, 0) - 1);

  let grandTotal = $derived(pageMap.reduce((s, e) => s + e.totalCount, 0));

  let range = $derived(
    displayPageRange(pageMap, serverPage, localPage, displayPageSize, matches.length),
  );

  let pageMatches = $derived(matches.slice(localPage * displayPageSize, (localPage + 1) * displayPageSize));

  // One label list per rendered row (empty when a row has no new day, or
  // when headings are off). dayBands is pure and looks only at this page's
  // matches, so a day continuing from the previous page repeats its label on
  // the first row — this page knows nothing about the previous one either.
  let bands = $derived(headingsOn ? dayBands(pageMatches, columns) : []);

  function rowTiles(row) {
    return pageMatches.slice(row * columns, (row + 1) * columns);
  }

  function rowBand(row) {
    return bands[row] ?? [];
  }

  // Column span for a label: up to the next label on the same row, or the
  // row's end, so it is clipped (ellipsis) instead of overlapping the next.
  function bandSpan(row, index) {
    const entries = rowBand(row);
    const next = entries[index + 1];
    return (next ? next.col : columns) - entries[index].col;
  }

  async function prevPage() {
    if (loading) return;
    if (localPage > 0) {
      onPageSelect((localPage - 1) * displayPageSize);
    } else if (serverPage > 0 && onFetchServerPage) {
      if ((await onFetchServerPage(serverPage - 1)) === false) return;
      // After fetch, select last item of the newly loaded server page.
      onPageSelect(matches.length - 1);
    }
  }

  async function nextPage() {
    if (loading) return;
    if (localPage < localPageCount - 1) {
      onPageSelect((localPage + 1) * displayPageSize);
    } else if (hasMore && onFetchServerPage) {
      if ((await onFetchServerPage(serverPage + 1)) === false) return;
      onPageSelect(0);
    }
  }
</script>

<div class="rows" style="min-height: {rowsHeight}px">
  {#each { length: rows } as _, r (r)}
    {#if headingsOn && !loading && rowBand(r).length > 0}
      <!-- Only rows where a day starts show a band; the row count reserves
           one for every row (gridRows), so collapsing the others never
           changes the page size, and the room they leave stays below. -->
      <div class="band" style="height: {bandHeight}px; --cols: {columns}">
        {#each rowBand(r) as entry, i (entry.col)}
          <span
            class="band-label"
            class:band-divider={entry.col > 0}
            role="heading"
            aria-level="2"
            style="grid-column: {entry.col + 1} / span {bandSpan(r, i)}"
          >{entry.label}</span>
        {/each}
      </div>
    {/if}
    <div class="grid" style="--cols: {columns}">
      {#if loading}
        {#each { length: columns } as _, i (i)}
          <div class="tile skeleton" style="animation-delay: {(i % columns) * 0.1}s"></div>
        {/each}
      {:else}
        {#each rowTiles(r) as match, i (match.partition + '/' + match.filename) }
          {@const tile = thumbnailTile(match)}
          <button
            class="tile"
            onclick={() => onSelect(localPage * displayPageSize + r * columns + i)}
            aria-label={tileDescription(match)}
            title={tileTitle(match)}
          >
            {#if tile}
              <!--
                The thumbnail is one cell of an AVIF sprite of `cols` columns.
                Scale the sprite to cols × the tile width, then shift it so the
                cell (col, row) sits at the tile's top-left. Percent margins are
                relative to the tile width, which equals its height (square tile),
                so the vertical offset is right too.
              -->
              <img
                src={tile.url}
                alt=""
                style="
                  width: {tile.cols * 100}%;
                  max-width: none;
                  height: auto;
                  max-height: none;
                  margin-left: -{tile.col * 100}%;
                  margin-top: -{tile.row * 100}%;
                "
              />
            {:else}
              <span class="label">{match.filename}</span>
            {/if}
            {#if match.mediaType === 'video'}
              <span class="video-badge" aria-hidden="true">
                <svg viewBox="0 0 10 10" width="9" height="9" fill="currentColor">
                  <path d="M2 1l7 4-7 4z" />
                </svg>
                {#if match.durationSeconds != null}{formatDuration(match.durationSeconds)}{/if}
              </span>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
  {/each}
</div>

<Pager
  label={loading ? '' : m.pager_page_range({ first: range.first, last: range.last, total: grandTotal })}
  previousLabel={m.pager_previous_page()}
  nextLabel={m.pager_next_page()}
  hasPrevious={!loading && absolutePage > 0}
  hasNext={!loading && absolutePage < displayPageTotal - 1}
  onPrevious={prevPage}
  onNext={nextPage}
  hidden={loading || displayPageTotal <= 1}
  {error}
/>

<style>
  /* Takes the height between toolbar and footer; spare pixels (full screen)
     stay below the rows. No vertical centering. */
  .rows {
    flex: 1 0 auto;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
    gap: 2px;
    align-content: start;
  }

  /* Day heading band, above a row where a day starts. Reuses the same column
     tracks as the tile row below it so a label lines up with the tile where
     its day starts. The label sits at the bottom, just above its photos, so
     the space above separates it from the row before. */
  .band {
    display: grid;
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
  }

  .band-label {
    min-width: 0;
    padding: 0 8px 4px;
    display: flex;
    align-items: flex-end;
    font-size: var(--font-text-xs-size, 12px);
    font-weight: var(--font-weight-semibold, 600);
    color: var(--color-text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Thin divider at the left edge of a label whose day starts mid-row. */
  .band-divider {
    border-left: var(--border-width-regular, 0.5px) solid var(--color-border-primary);
  }

  .tile {
    position: relative;
    aspect-ratio: 1;
    padding: 0;
    border: 0;
    overflow: hidden;
    cursor: pointer;
    border-radius: var(--border-radius-xs, 4px);
    background: var(--color-background-secondary);
    color: inherit;
    font: inherit;
  }

  .tile:focus-visible {
    outline: 3px solid var(--color-ring-primary);
    outline-offset: -3px;
  }

  /* Positioned at the top-left so the button's own content centering does not
     move the sprite. */
  .tile img {
    position: absolute;
    top: 0;
    left: 0;
    display: block;
  }

  @keyframes shimmer {
    0%   { background-position: -320px 0; }
    100% { background-position: 320px 0; }
  }

  .skeleton {
    background: linear-gradient(
      90deg,
      var(--color-background-secondary) 25%,
      var(--color-background-primary) 50%,
      var(--color-background-secondary) 75%
    );
    background-size: 320px 100%;
    animation: shimmer 1.4s infinite;
    cursor: default;
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton { animation: none; }
  }

  /* Video badge: play icon and duration on a flat dark fill (no blur, which
     costs too much on a page of tiles). */
  .video-badge {
    position: absolute;
    right: 4px;
    bottom: 4px;
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 2px 6px 2px 5px;
    border-radius: var(--border-radius-full, 9999px);
    background: rgba(20, 20, 19, 0.62);
    color: #fff;
    font-size: var(--font-text-xs-size, 12px);
    line-height: var(--font-text-xs-line-height, 1.4);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }

  .label {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-text-xs-size, 12px);
    color: var(--color-text-tertiary);
    text-align: center;
    padding: 0.5rem;
    word-break: break-all;
  }
</style>
