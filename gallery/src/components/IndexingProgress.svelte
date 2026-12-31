<script>
  import { onMount, onDestroy } from 'svelte';
  import {
    fetchIndexingStatus, cancelIndexing, markIndexingNotified, reportIndexingHostCall,
  } from '../lib/api.svelte.js';
  import { reportedHostCall } from '../lib/hostCall.js';
  import { notifyHostMeasured } from '../lib/hostSize.js';
  import * as m from '../paraglide/messages.js';

  let { sessionId, mcpApp, mcpReady = false } = $props();

  // Library and partition scope come from the indexing status response,
  // not from the caller — so both the MCP and direct-URL entries need only a sessionId.
  let library = $state('');
  let partitionScope = $state([]);

  let scopeLabel = $derived(
    partitionScope.length === 0
      ? library
      : partitionScope.length === 1
        ? m.indexing_scope_partitions_one({ count: 1, library })
        : m.indexing_scope_partitions_other({ count: partitionScope.length, library })
  );

  let status = $state('running');
  let progress = $state(0);
  let total = $state(1);
  let message = $state('');
  let summary = $state(null);
  let error = $state(null);
  let contextSent = $state(false);
  let stopping = $state(false);

  // What the view displays. `notified` means the run ended and the host was already
  // told; the run's result is then read from `error` (an empty string is an error).
  let outcome = $derived(
    status === 'notified' ? (error !== null ? 'failed' : 'completed') : status
  );

  // Localized label for the outcome (falls back to the raw value).
  let statusLabel = $derived({
    running: m.indexing_status_running(),
    cancelling: m.indexing_status_cancelling(),
    cancelled: m.indexing_status_cancelled(),
    completed: m.indexing_status_completed(),
    failed: m.indexing_status_failed(),
  }[outcome] ?? outcome);

  let pollInterval = null;
  let rootEl = $state(null);

  async function poll() {
    if (!sessionId) return;
    try {
      const data = await fetchIndexingStatus(sessionId);
      status = data.status ?? 'running';
      progress = data.progress ?? 0;
      total = data.total ?? 1;
      message = data.message ?? '';
      summary = data.summary ?? null;
      error = data.error ?? null;
      library = data.library_name ?? '';
      partitionScope = data.partition_scope ?? [];

      if (status !== 'running' && status !== 'cancelling') {
        clearInterval(pollInterval);
        pollInterval = null;
        // handleDone is triggered by $effect once mcpReady is also true
      }
    } catch {
      // transient network error — keep polling
    }
  }

  // Fire handleDone only when BOTH the status is terminal AND the MCP connection
  // has completed its handshake. Without mcpReady, postMessages arrive before
  // Claude Desktop has registered this iframe as a trusted source, causing
  // "Ignoring message from unknown source" errors.
  $effect(() => {
    if ((status === 'completed' || status === 'failed' || status === 'cancelled') && (mcpReady || !mcpApp)) {
      handleDone();
    }
  });

  async function stopIndexing() {
    stopping = true;
    try {
      await cancelIndexing(sessionId);
    } catch {
      // poll will reflect the new status
    }
  }

  async function handleDone() {
    if (contextSent) return;
    contextSent = true;
    if (!mcpApp) return;

    if (status === 'cancelled') {
      return; // no MCP turn for user-initiated stop
    }

    // Read before awaiting: a poll still in flight may change `status` meanwhile.
    const ended = outcome;

    // The host may destroy and recreate this view at any time, so only the server
    // knows whether the host was already told. Claim first, then tell the host:
    // the other order could tell it twice.
    try {
      await markIndexingNotified(sessionId);
    } catch (err) {
      console.debug('Indexing end not sent to the host:', err);
      return;
    }

    if (ended === 'completed') {
      // updateModelContext stores context for next turn but does not trigger the model.
      // sendMessage triggers a new turn so the assistant receives the summary immediately.
      await informHost(formatSummaryMarkdown(summary), 'Indexing complete.');
    } else if (ended === 'failed') {
      await informHost(`Indexing failed: ${error ?? 'unknown error'}`, 'Indexing failed.');
    }
  }

  // Best-effort: a failed host call never breaks the view, but is logged on the
  // server, since the host may silently drop a view's messages.
  async function informHost(contextText, messageText) {
    const report = (call, outcome, detail) => reportIndexingHostCall(sessionId, call, outcome, detail);
    const contextOk = await reportedHostCall(
      'updateModelContext',
      () => mcpApp.updateModelContext({ content: [{ type: 'text', text: contextText }] }),
      report,
    );
    if (!contextOk) return;
    await reportedHostCall(
      'sendMessage',
      () => mcpApp.sendMessage({ role: 'user', content: [{ type: 'text', text: messageText }] }),
      report,
    );
  }

  function formatSummaryMarkdown(s) {
    const lines = [`Indexing complete for **${scopeLabel}**.`];
    if (s?.totalPhotosProcessed !== undefined) lines.push(`- Items processed: ${s.totalPhotosProcessed}`);
    if (s?.totalSidecarsCreated !== undefined) lines.push(`- Sidecars created: ${s.totalSidecarsCreated}`);
    if (s?.totalSidecarsChanged !== undefined) lines.push(`- Sidecars changed: ${s.totalSidecarsChanged}`);
    if (s?.totalThumbnailsRebuilt !== undefined) lines.push(`- Thumbnail batches rebuilt: ${s.totalThumbnailsRebuilt}`);
    if (s?.totalErrors !== undefined && s.totalErrors > 0) lines.push(`- Errors: ${s.totalErrors}`);
    if (s?.totalDurationMs !== undefined) lines.push(`- Duration: ${(s.totalDurationMs / 1000).toFixed(1)}s`);
    return lines.join('\n');
  }

  onMount(() => {
    poll();
    pollInterval = setInterval(poll, 250);
  });

  onDestroy(() => {
    if (pollInterval !== null) clearInterval(pollInterval);
  });

  let progressPct = $derived(total > 0 ? Math.min(100, (progress / total) * 100) : 0);

  // Notify host of height change after each status transition so the iframe
  // resizes to fit the new content (html/body are fixed-height so autoResize
  // via ResizeObserver never fires for content-driven changes).
  $effect(() => {
    void outcome; // depend on outcome so this re-runs on every transition
    notifyHostMeasured(mcpApp, rootEl);
  });
</script>

<div class="indexing" bind:this={rootEl}>
  <header class="indexing-header">
    <h1>{m.indexing_title({ scope: scopeLabel })}</h1>
    <div class="header-right">
      <span class="indexing-status" class:running={status === 'running'} class:cancelling={status === 'cancelling'} class:cancelled={status === 'cancelled'} class:completed={outcome === 'completed'} class:failed={outcome === 'failed'}>
        {statusLabel}
      </span>
    </div>
  </header>

  {#if status === 'running' || status === 'cancelling'}
    <div class="progress-section">
      <progress value={progress} max={total}></progress>
      <div class="progress-label">{m.indexing_progress_label({ pct: Math.round(progressPct), progress: Math.round(progress), total: Math.round(total) })}</div>
      {#if message}
        <div class="progress-message">{message}</div>
      {/if}
    </div>
    <div class="stop-row">
      <button class="stop-btn" onclick={stopIndexing} disabled={stopping}>{m.indexing_stop()}</button>
    </div>
  {/if}

  {#if outcome === 'completed'}
    <div class="summary-card">
      <div class="summary-title">{m.indexing_complete()}
        {#if summary.totalDurationMs !== undefined}
            <span>{m.indexing_complete_in({ seconds: (summary.totalDurationMs / 1000).toFixed(1) })}</span>
        {/if}
      </div>
      {#if summary}
        <ul class="summary-list">
          {#if summary.totalPhotosProcessed !== undefined}
            <li>{m.indexing_items_processed()} <strong>{summary.totalPhotosProcessed}</strong></li>
          {/if}
          {#if summary.totalSidecarsCreated !== undefined}
            <li>{m.indexing_sidecars_created()} <strong>{summary.totalSidecarsCreated}</strong></li>
          {/if}
          {#if summary.totalSidecarsChanged !== undefined}
            <li>{m.indexing_sidecars_changed()} <strong>{summary.totalSidecarsChanged}</strong></li>
          {/if}
          {#if summary.totalThumbnailsRebuilt !== undefined}
            <li>{m.indexing_thumbnails_rebuilt()} <strong>{summary.totalThumbnailsRebuilt}</strong></li>
          {/if}
          {#if summary.totalErrors !== undefined && summary.totalErrors > 0}
            <li class="error-count">
              <details ontoggle={() => notifyHostMeasured(mcpApp, rootEl)}>
                <summary>{m.indexing_errors()} <strong>{summary.totalErrors}</strong></summary>
                {#if summary.topErrorDetails?.length}
                  <ul class="error-details">
                    {#each summary.topErrorDetails as detail, i (i)}
                      <li>{detail}</li>
                    {/each}
                  </ul>
                {/if}
              </details>
            </li>
          {/if}         
        </ul>
      {:else}
        <p class="summary-empty">{m.indexing_no_summary()}</p>
      {/if}
    </div>
  {/if}

  {#if status === 'cancelled'}
    <div class="cancelled-card">
      <div class="cancelled-title">{m.indexing_stopped()}</div>
    </div>
  {/if}

  {#if outcome === 'failed'}
    <div class="error-card">
      <div class="error-title">{m.indexing_failed_title()}</div>
      <p class="error-message">{error ?? m.error_unknown()}</p>
    </div>
  {/if}
</div>

<style>
  .indexing {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 1.5rem;
    background: var(--color-background-tertiary);
    color: var(--color-text-primary);
    font-family: var(--font-sans, system-ui, sans-serif);
    font-size: var(--font-text-sm-size, 14px);
    line-height: var(--font-text-sm-line-height, 1.4);
    box-sizing: border-box;
  }

  .indexing-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 1.5rem;
    padding-bottom: 0.75rem;
    border-bottom: var(--border-width-regular, 0.5px) solid var(--color-border-primary);
  }

  .indexing-header h1 {
    margin: 0;
    font-size: var(--font-heading-md-size, 16px);
    font-weight: var(--font-weight-semibold, 600);
    line-height: var(--font-heading-md-line-height, 1.4);
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  .stop-row {
    margin-top: 1rem;
    display: flex;
    justify-content: flex-end;
    padding-top: 1rem;
  }

  .stop-btn {
    font-size: var(--font-text-sm-size, 14px);
    padding: 0.4rem 1.1rem;
    border-radius: var(--border-radius-xs, 4px);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-danger);
    background: transparent;
    color: var(--color-text-danger);
    cursor: pointer;
    font-weight: var(--font-weight-semibold, 600);
    width: fit-content;
  }

  .stop-btn:hover:not(:disabled) {
    background: var(--color-background-danger);
  }

  .stop-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .indexing-status {
    font-size: var(--font-text-xs-size, 12px);
    padding: 0.2rem 0.5rem;
    border-radius: var(--border-radius-xs, 4px);
    font-weight: var(--font-weight-semibold, 600);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .indexing-status.running {
    background: var(--color-background-info);
    color: var(--color-text-info);
  }

  .indexing-status.cancelling {
    background: var(--color-background-warning);
    color: var(--color-text-warning);
  }

  .indexing-status.cancelled {
    background: var(--color-background-secondary);
    color: var(--color-text-tertiary);
  }

  .indexing-status.completed {
    background: var(--color-background-success);
    color: var(--color-text-success);
  }

  .indexing-status.failed {
    background: var(--color-background-danger);
    color: var(--color-text-danger);
  }

  .progress-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  progress {
    width: 100%;
    height: 0.5rem;
    appearance: none;
    border: none;
    border-radius: var(--border-radius-xs, 4px);
    background: var(--color-background-secondary);
    overflow: hidden;
  }

  progress::-webkit-progress-bar {
    background: var(--color-background-secondary);
    border-radius: var(--border-radius-xs, 4px);
  }

  progress::-webkit-progress-value {
    background: var(--color-border-info);
    border-radius: var(--border-radius-xs, 4px);
    transition: width 0.3s ease;
  }

  progress::-moz-progress-bar {
    background: var(--color-border-info);
    border-radius: var(--border-radius-xs, 4px);
  }

  .progress-label {
    font-size: var(--font-text-xs-size, 12px);
    color: var(--color-text-secondary);
  }

  .progress-message {
    font-size: var(--font-text-xs-size, 12px);
    color: var(--color-text-tertiary);
    font-family: var(--font-mono, monospace);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .summary-card {
    background: var(--color-background-secondary);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-primary);
    border-radius: var(--border-radius-sm, 6px);
    padding: 1rem 1.25rem;
  }

  .summary-title {
    font-size: var(--font-text-sm-size, 14px);
    font-weight: var(--font-weight-semibold, 600);
    margin-bottom: 0.75rem;
    color: var(--color-text-success);
  }

  .summary-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .summary-list li {
    font-size: var(--font-text-sm-size, 14px);
    color: var(--color-text-secondary);
  }

  .summary-list .error-count {
    color: var(--color-text-danger);
  }

  .summary-list .error-count details summary {
    cursor: pointer;
    list-style: none;
    display: flex;
    gap: 0.3rem;
    align-items: baseline;
  }

  .summary-list .error-count details summary::before {
    content: '▶';
    font-size: var(--font-text-xs-size, 12px);
    transition: transform 0.15s ease;
  }

  .summary-list .error-count details[open] summary::before {
    transform: rotate(90deg);
  }

  .error-details {
    margin: 0.4rem 0 0 1rem;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .error-details li {
    font-size: var(--font-text-xs-size, 12px);
    font-family: var(--font-mono, monospace);
    color: var(--color-text-secondary);
    word-break: break-all;
  }

  .summary-empty {
    margin: 0;
    font-size: var(--font-text-sm-size, 14px);
    color: var(--color-text-tertiary);
  }

  .error-card {
    background: var(--color-background-danger);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-danger);
    border-radius: var(--border-radius-sm, 6px);
    padding: 1rem 1.25rem;
  }

  .error-title {
    font-size: var(--font-text-sm-size, 14px);
    font-weight: var(--font-weight-semibold, 600);
    color: var(--color-text-danger);
    margin-bottom: 0.5rem;
  }

  .error-message {
    margin: 0;
    font-size: var(--font-text-sm-size, 14px);
    color: var(--color-text-secondary);
    font-family: var(--font-mono, monospace);
  }

  .cancelled-card {
    background: var(--color-background-secondary);
    border: var(--border-width-regular, 0.5px) solid var(--color-border-primary);
    border-radius: var(--border-radius-sm, 6px);
    padding: 1rem 1.25rem;
  }

  .cancelled-title {
    font-size: var(--font-text-sm-size, 14px);
    font-weight: var(--font-weight-semibold, 600);
    color: var(--color-text-tertiary);
  }
</style>
