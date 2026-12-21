<script>
  import { tick } from 'svelte';
  import * as m from '../paraglide/messages.js';
  import { formatShortDate } from '../lib/format.js';
  import { thumbsPerSide } from '../lib/layout.js';

  /**
   * One side (`direction`) of the Preview thumbnail strip, rendered as one of
   * `Pager`'s `before`/`after` snippets. Shows up to `thumbsPerSide(measured
   * width)` thumbnails of the items adjacent to the current selection on that
   * side, nearest-to-the-pager last in the "prev" direction (so the item
   * closest to the pager sits against it) and first in the "next" direction.
   *
   * @type {{
   *   direction: 'prev' | 'next',
   *   absIndex: number,
   *   grandTotal: number,
   *   pageMap: Array<{pageSize: number, pageCount: number, totalCount: number}> | null,
   *   pageCache: { itemAt: (pageMap: any, i: number) => any | null },
   *   pageCacheVersion?: number,
   *   thumbnailTile: (match: any) => {url: string, col: number, row: number, cols: number} | null,
   *   onSelect: (absIndex: number) => void,
   *   onCount?: (count: number) => void,
   *   focusFallback?: () => void,
   * }}
   */
  let {
    direction,
    absIndex,
    grandTotal,
    pageMap,
    pageCache,
    pageCacheVersion = 0,
    thumbnailTile,
    onSelect,
    onCount = () => {},
    focusFallback = () => {},
  } = $props();

  let groupEl = $state(null);
  let measuredWidth = $state(0);
  let count = $derived(thumbsPerSide(measuredWidth));

  $effect(() => {
    onCount(count);
  });

  // Items by distance from the pager (0-based: distance 0 is the slot
  // adjacent to the pager). Stops at the ends of the result, so a side may
  // hold fewer than `count` items, or none.
  let bySlot = $derived.by(() => {
    void pageCacheVersion; // re-run when a prefetch (or page load) updates the cache
    const items = [];
    for (let d = 0; d < count; d++) {
      const idx = direction === 'prev' ? absIndex - (d + 1) : absIndex + (d + 1);
      if (idx < 0 || idx >= grandTotal) break;
      items.push({ absIndex: idx, match: pageCache.itemAt(pageMap, idx) });
    }
    return items;
  });

  // Visual (left-to-right) order: "prev" shows farthest-first so the nearest
  // item ends up adjacent to the pager; "next" is already nearest-first.
  let visualItems = $derived(direction === 'prev' ? [...bySlot].reverse() : bySlot);

  function describeThumbnail(match) {
    const date = formatShortDate(match?.dateTaken);
    if (!date) return match?.filename ?? '';
    return match?.mediaType === 'video' ? m.grid_alt_video({ date }) : m.grid_alt_photo({ date });
  }

  // After a click, the item leaves the strip (it becomes the current item).
  // Focus follows the same slot (same distance from the pager) if an item
  // still occupies it, or the pager's own button on this side otherwise —
  // never left to fall back to the page body.
  async function selectThumb(item, slot) {
    onSelect(item.absIndex);
    await tick();
    const buttons = groupEl?.querySelectorAll('button.thumb') ?? [];
    const target = direction === 'prev' ? buttons[buttons.length - 1 - slot] : buttons[slot];
    if (target) target.focus();
    else focusFallback();
  }
</script>

<div
  bind:this={groupEl}
  bind:clientWidth={measuredWidth}
  class="group"
  class:prev={direction === 'prev'}
  class:next={direction === 'next'}
  role="group"
  aria-label={m.nav_photo_navigation()}
>
  {#each visualItems as item, i (item.absIndex)}
    {@const slot = direction === 'prev' ? visualItems.length - 1 - i : i}
    {#if item.match}
      {@const tile = thumbnailTile(item.match)}
      <button
        type="button"
        class="thumb"
        aria-label={describeThumbnail(item.match)}
        onclick={() => selectThumb(item, slot)}
      >
        {#if tile}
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
        {/if}
      </button>
    {:else}
      <div class="thumb skeleton" aria-hidden="true"></div>
    {/if}
  {/each}
</div>

<style>
  .group {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 44px;
    overflow: hidden;
  }

  /* "prev" thumbnails hug the pager on their right; "next" on their left —
     the nearest item to the current one is always adjacent to the pager. */
  .group.prev {
    justify-content: flex-end;
  }

  .group.next {
    justify-content: flex-start;
  }

  .thumb {
    position: relative;
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    overflow: hidden;
    border: none;
    border-radius: 4px;
    background: var(--color-background-secondary);
    cursor: pointer;
  }

  .thumb img {
    display: block;
    max-width: none;
  }

  .thumb:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: 2px;
  }

  .thumb.skeleton {
    cursor: default;
    background: linear-gradient(
      90deg,
      var(--color-background-secondary) 25%,
      var(--color-background-primary) 50%,
      var(--color-background-secondary) 75%
    );
    background-size: 200% 100%;
    animation: shimmer 1.2s linear infinite;
  }

  @keyframes shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
</style>
