<script>
  /**
   * Footer pager: a round Previous button, a position label and a round Next
   * button, centered. The footer keeps its fixed height in every state so the
   * view never changes height: when `hidden` it keeps its space but is
   * invisible, and an `error` takes the place of the controls.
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
  } = $props();
</script>

<footer class="pager">
  {#if error}
    <p class="error" role="status">{error}</p>
  {:else}
    <div class="controls" class:hidden aria-hidden={hidden}>
      <button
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
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .controls.hidden {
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
