<script>
  /**
   * Footer pager: a round Previous button, a position label and a round Next
   * button, centered. The footer keeps its fixed height in every state so the
   * view never changes height: when `hidden` it keeps its space but is
   * invisible, and an `error` takes the place of the controls.
   *
   * `before` and `after` are optional snippets placed on either side of the
   * controls (e.g. Preview's thumbnail strip); `MediaGrid` passes neither, so
   * its footer is unchanged. Both flex to fill the remaining width and are
   * hidden together with the controls (`hidden`) and omitted entirely when
   * `error` replaces the controls — a strip makes no sense without the item
   * it would be centered on.
   *
   * @type {{
   *   label: string,
   *   previousLabel: string,
   *   nextLabel: string,
   *   hasPrevious: boolean,
   *   hasNext: boolean,
   *   onPrevious: () => void,
   *   onNext: () => void,
   *   hidden?: boolean,
   *   error?: string | null,
   *   before?: import('svelte').Snippet | null,
   *   after?: import('svelte').Snippet | null,
   * }}
   */
  let {
    label,
    previousLabel,
    nextLabel,
    hasPrevious,
    hasNext,
    onPrevious,
    onNext,
    hidden = false,
    error = null,
    before = null,
    after = null,
  } = $props();

  // Imperative focus targets for the strip: after a thumbnail click removes
  // the clicked item from the strip, focus may need to land on the pager
  // button on that side instead (see NavStrip).
  let prevBtnEl = $state(null);
  let nextBtnEl = $state(null);
  export function focusPrevious() { prevBtnEl?.focus(); }
  export function focusNext() { nextBtnEl?.focus(); }
</script>

<footer class="pager">
  {#if error}
    <p class="error" role="status">{error}</p>
  {:else}
    {#if before}
      <div class="side before" class:hidden aria-hidden={hidden}>{@render before()}</div>
    {/if}
    <div class="controls" class:hidden aria-hidden={hidden}>
      <button
        bind:this={prevBtnEl}
        class="round"
        aria-label={previousLabel}
        title={previousLabel}
        disabled={!hasPrevious}
        onclick={onPrevious}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10 3L5 8l5 5" />
        </svg>
      </button>
      <span class="label" aria-live="polite">{label}</span>
      <button
        bind:this={nextBtnEl}
        class="round"
        aria-label={nextLabel}
        title={nextLabel}
        disabled={!hasNext}
        onclick={onNext}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      </button>
    </div>
    {#if after}
      <div class="side after" class:hidden aria-hidden={hidden}>{@render after()}</div>
    {/if}
  {/if}
</footer>

<style>
  /* Fixed height (layout.js FOOTER_HEIGHT): the 44 px buttons keep 10 px above
     and below, so they are never flush with the bottom edge. */
  .pager {
    flex: none;
    height: 64px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 12px;
  }

  .controls {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .controls.hidden {
    visibility: hidden;
  }

  /* Thumbnail-strip slots (before/after the controls): flex-grow equally so
     the controls stay centered exactly as in Grid (no sides, nothing to
     grow) — see PreviewPanel's description of the strip's own content. */
  .side {
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  /* Breathing room between the strip and the controls; the strip measures
     its width inside this padding, so the thumbnail count accounts for it. */
  .side.before {
    padding-right: 16px;
  }

  .side.after {
    padding-left: 16px;
  }

  .side.hidden {
    visibility: hidden;
  }

  .round {
    width: 44px;
    height: 44px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: var(--border-width-regular, 0.5px) solid var(--color-border-secondary);
    border-radius: var(--border-radius-full, 9999px);
    background: transparent;
    color: var(--color-text-primary);
    cursor: pointer;
  }

  .round:hover:not(:disabled) {
    background: var(--color-background-secondary);
  }

  .round:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: 2px;
  }

  /* Disabled stays readable: tertiary text instead of a low opacity. */
  .round:disabled {
    border-color: var(--color-border-tertiary);
    color: var(--color-text-tertiary);
    cursor: default;
  }

  .label {
    min-width: 104px;
    text-align: center;
    font-size: var(--font-text-sm-size, 14px);
    line-height: var(--font-text-sm-line-height, 1.4);
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .error {
    margin: 0;
    font-size: var(--font-text-sm-size, 14px);
    line-height: var(--font-text-sm-line-height, 1.4);
    color: var(--color-text-danger, var(--color-text-secondary));
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
