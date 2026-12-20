import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import App from './App.svelte';
import { inlineGalleryHeight } from './lib/layout.js';

// Stub the MCP Apps SDK — not available in jsdom. Instances are captured and
// connect() resolves so tests can drive the tool-result / host-context paths
// (which flow through the real lib/mcpSession into App's callbacks).
const { mcpInstances, mcpState } = vi.hoisted(() => ({
  mcpInstances: [],
  mcpState: { hostContext: {} },
}));

vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
    constructor() {
      this.ontoolresult = null;
      this.onhostcontextchanged = null;
      this.sendSizeChanged = vi.fn().mockResolvedValue(undefined);
      this.requestDisplayMode = vi.fn().mockResolvedValue(undefined);
      mcpInstances.push(this);
    }
    connect() { return Promise.resolve(); }
    getHostContext() { return mcpState.hostContext; }
  },
  applyHostStyleVariables: () => {},
  applyDocumentTheme: () => {},
}));

/** The App instance constructed by the most recent render. */
function lastMcp() { return mcpInstances[mcpInstances.length - 1]; }

/** Deliver a tool result the way the MCP host would. */
function toolResult(payload) {
  lastMcp().ontoolresult({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
}

// Helpers ---------------------------------------------------------------

function makeSession(overrides = {}) {
  const matches = overrides.matches ?? [];
  return {
    matches,
    querySummary: 'test query',
    pageMap: [{ pageSize: 500, pageCount: 1, totalCount: matches.length }],
    sort: { by: null, order: null, reversible: false },
    ...overrides,
  };
}

function makeMatch(i) {
  return { contentHash: `hash${i}`, filename: `IMG_${String(i).padStart(3, '0')}.jpg`, partition: 'p' };
}

function makeMatches(n) {
  return Array.from({ length: n }, (_, i) => makeMatch(i));
}

// Put the session token in the /gallery/{token}/html path so App uses the HTTP
// path (not MCP postMessage) — the direct-browser entry.
function setUrlToken(token) {
  Object.defineProperty(window, 'location', {
    writable: true,
    value: {
      origin: 'http://localhost',
      pathname: `/gallery/${token}/html`,
      search: '',
    },
  });
}

// No URL params → App relies on the MCP postMessage path.
function setUrlNoParams() {
  Object.defineProperty(window, 'location', {
    writable: true,
    value: { origin: 'http://localhost', pathname: '/', search: '' },
  });
}

// test-setup.js mocks clientWidth = 652 → 5 columns × 3 rows = 15 tiles per display page.
const JSDOM_PAGE_SIZE = 15;
const JSDOM_WIDTH = 652;

// -----------------------------------------------------------------------

describe('App — initial session load via URL token', () => {
  beforeEach(() => setUrlToken('tok1'));
  afterEach(() => vi.restoreAllMocks());

  it('shows the item range and pageMap total in the pager after session loads', async () => {
    const session = makeSession({
      matches: makeMatches(3),
      pageMap: [{ pageSize: 500, pageCount: 2, totalCount: 600 }],
    });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByText } = render(App);
    await waitFor(() => expect(getByText('1–3 of 600')).toBeTruthy());
    expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok1/results');
  });

  it('has no status bar', async () => {
    const session = makeSession({ matches: makeMatches(3) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { container, getByText } = render(App);
    await waitFor(() => expect(getByText('1–3 of 3')).toBeTruthy());
    expect(container.querySelector('.status')).toBeNull();
  });

  it('shows the error in the footer when session fetch fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, statusText: 'Not Found' });

    const { getByRole } = render(App);
    await waitFor(() => expect(getByRole('status')).toHaveTextContent(/Error/));
    expect(getByRole('status').closest('footer')).not.toBeNull();
  });

  it('shows default title before querySummary is provided via MCP', async () => {
    // The URL-token path does not supply querySummary; the toolbar falls back to 'OuEstCharlie'.
    const session = makeSession({ matches: makeMatches(1) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByText } = render(App);
    await waitFor(() => expect(getByText('OuEstCharlie')).toBeTruthy());
  });
});

// -----------------------------------------------------------------------

describe('App — view switcher', () => {
  beforeEach(() => setUrlToken('vtok'));
  afterEach(() => vi.restoreAllMocks());

  it('is always shown, with the current view pressed', async () => {
    const session = makeSession({ matches: makeMatches(3) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByRole, getByLabelText } = render(App);
    await waitFor(() => expect(getByRole('group', { name: 'View' })).toBeTruthy());
    expect(getByLabelText('Grid')).toHaveAttribute('aria-pressed', 'true');
    expect(getByLabelText('Preview')).toHaveAttribute('aria-pressed', 'false');

    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(getByLabelText('Preview'));
    expect(getByLabelText('Grid')).toHaveAttribute('aria-pressed', 'false');
    expect(getByLabelText('Preview')).toHaveAttribute('aria-pressed', 'true');
  });
});

// -----------------------------------------------------------------------

describe('App — server page navigation', () => {
  beforeEach(() => setUrlToken('tok2'));
  afterEach(() => vi.restoreAllMocks());

  it('fetches next server page when Next is clicked at last local page', async () => {
    // 1 display page loaded; pageMap says 2 server pages → Next triggers server fetch.
    const pm = [{ pageSize: 500, pageCount: 2, totalCount: 600 }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });

    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) });   // page/1

    const { getByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());
    await fireEvent.click(getByLabelText('Next page'));

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok2/results/page/1'),
    );
    // Server page 1 starts at item 501.
    await waitFor(() => expect(getByLabelText('Previous page')).toBeEnabled());
  });

  it('fetches previous server page after navigating forward to server page 1', async () => {
    const pm = [{ pageSize: 500, pageCount: 2, totalCount: 600 }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page0 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });

    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) })   // /page/1
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page0) });  // /page/0

    const { getByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());

    // Navigate forward to server page 1.
    await fireEvent.click(getByLabelText('Next page'));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok2/results/page/1'),
    );

    // Now on server page 1, localPage 0 — Previous should fetch server page 0.
    await waitFor(() => expect(getByLabelText('Previous page')).toBeEnabled());
    await fireEvent.click(getByLabelText('Previous page'));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok2/results/page/0'),
    );
  });

  it('does not fetch a server page when navigating within the same server page', async () => {
    // 40 matches = 3 local pages (ceil(40/15)), all within one server page.
    const session = makeSession({ matches: makeMatches(40) }); // default pageMap: 1 server page
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());
    await fireEvent.click(getByLabelText('Next page'));

    await waitFor(() => expect(getByText('16–30 of 40')).toBeTruthy());
    // Only the initial session fetch should have been made — no /page/ call.
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('shows the error in the footer when a server page fetch fails, until the next load', async () => {
    const pm = [{ pageSize: 500, pageCount: 2, totalCount: 600 }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) })
      .mockResolvedValueOnce({ ok: false, statusText: 'Internal Server Error' })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) });

    const { getByLabelText, getAllByRole, queryByRole, queryByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());

    await fireEvent.click(getByLabelText('Next page'));
    // Shown in the grid footer (and in the hidden Preview's footer).
    await waitFor(() => expect(getAllByRole('status')[0]).toHaveTextContent(/Error loading page/));
    expect(getAllByRole('status')[0].closest('footer')).not.toBeNull();
    expect(queryByLabelText('Next page')).toBeNull();

    // Preview steps across the page too: Next at its last item fetches page 1,
    // which now succeeds and clears the error.
    await fireEvent.click(getByLabelText('Preview'));
    for (let i = 0; i < JSDOM_PAGE_SIZE; i++) {
      await fireEvent.keyDown(window, { key: 'ArrowRight' });
    }
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/tok2/results/page/1'),
    );
    await waitFor(() => expect(queryByRole('status')).toBeNull());
    await waitFor(() => expect(getByLabelText('Next photo')).toBeTruthy());
  });
});

// -----------------------------------------------------------------------

describe('App — MCP tool-result path', () => {
  beforeEach(() => {
    setUrlNoParams();
    mcpInstances.length = 0;
    mcpState.hostContext = {};
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders the indexing view when an indexing tool result arrives', async () => {
    // IndexingProgress polls status on mount; library/partition_scope now come
    // from the status response, not the tool result.
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ status: 'running', progress: 0, total: 1, library_name: 'Vacations' }),
    });

    const { getByText } = render(App);
    toolResult({
      type: 'indexing', session_id: 's1', serverUrls: ['http://localhost'],
    });

    await waitFor(() => expect(getByText(/Vacations/)).toBeTruthy());
  });

  it('loads and renders a gallery when a gallery tool result arrives', async () => {
    const session = makeSession({ matches: makeMatches(3), querySummary: 'sunsets' });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByText } = render(App);
    toolResult({
      type: 'gallery', session_id: 'gtok', querySummary: 'sunsets',
      serverUrls: ['http://localhost'],
    });

    await waitFor(() => expect(getByText('sunsets')).toBeTruthy());
    await waitFor(() => expect(getByText('1–3 of 3')).toBeTruthy());
    expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/gtok/results');
  });

  it('surfaces a gallery load failure in the footer', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, statusText: 'Forbidden' });

    const { getByRole } = render(App);
    toolResult({ type: 'gallery', token: 'gtok', querySummary: 'x', serverUrls: ['http://localhost'] });

    await waitFor(() => expect(getByRole('status')).toHaveTextContent(/Error loading gallery/));
  });
});

// -----------------------------------------------------------------------

describe('App — fullscreen', () => {
  beforeEach(() => {
    setUrlToken('fstok');
    mcpInstances.length = 0;
    mcpState.hostContext = {};
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws no full-screen button, even when the host allows full screen', async () => {
    mcpState.hostContext = { availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'inline' };
    const session = makeSession({ matches: makeMatches(1) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByLabelText, queryByTitle, queryByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText('Grid')).toBeTruthy());
    expect(queryByTitle(/full screen/i)).toBeNull();
    expect(queryByLabelText(/full screen/i)).toBeNull();
  });

  it('exits fullscreen on Escape when already fullscreen', async () => {
    mcpState.hostContext = { availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'fullscreen' };
    const session = makeSession({ matches: makeMatches(1) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByText } = render(App);
    await waitFor(() => expect(getByText('1 of 1')).toBeTruthy());

    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(lastMcp().requestDisplayMode).toHaveBeenCalledWith({ mode: 'inline' });
  });
});

// -----------------------------------------------------------------------

describe('App — inline height and safe area', () => {
  beforeEach(() => {
    setUrlToken('htok');
    mcpInstances.length = 0;
    mcpState.hostContext = {};
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('reports a height computed from the width', async () => {
    const session = makeSession({ matches: makeMatches(3) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    render(App);
    await waitFor(() =>
      expect(lastMcp().sendSizeChanged).toHaveBeenCalledWith({
        height: inlineGalleryHeight(JSDOM_WIDTH, { top: 0, bottom: 0 }),
      }),
    );
  });

  it('applies the host insets as root padding and adds them to the reported height', async () => {
    const insets = { top: 10, right: 6, bottom: 30, left: 8 };
    mcpState.hostContext = { safeAreaInsets: insets };
    const session = makeSession({ matches: makeMatches(3) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { container } = render(App);
    const app = container.querySelector('.app');
    await waitFor(() => expect(app.style.getPropertyValue('--safe-bottom')).toBe('30px'));
    expect(app.style.getPropertyValue('--safe-top')).toBe('10px');
    expect(app.style.getPropertyValue('--safe-left')).toBe('8px');
    expect(app.style.getPropertyValue('--safe-right')).toBe('6px');
    expect(app.classList.contains('gallery')).toBe(true);

    // The grid is measured inside the left/right insets.
    await waitFor(() =>
      expect(lastMcp().sendSizeChanged).toHaveBeenLastCalledWith({
        height: inlineGalleryHeight(JSDOM_WIDTH - 8 - 6, insets),
      }),
    );
  });

  it('grows the height for a portrait in Preview and never shrinks it back', async () => {
    const landscape = { width: 3000, height: 1000 };
    const portrait = { width: 1000, height: 1250 };
    const matches = [
      { ...makeMatch(0), ...landscape },
      { ...makeMatch(1), ...portrait },
      { ...makeMatch(2), ...landscape },
    ];
    const session = makeSession({ matches });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });
    const none = { top: 0, bottom: 0 };
    const grown = inlineGalleryHeight(JSDOM_WIDTH, none, 1250 / 1000);
    expect(grown).toBeGreaterThan(inlineGalleryHeight(JSDOM_WIDTH, none));

    const { getByLabelText, container } = render(App);
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    // The panorama first item fits the grid height: no growth.
    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() =>
      expect(lastMcp().sendSizeChanged).toHaveBeenLastCalledWith({
        height: inlineGalleryHeight(JSDOM_WIDTH, none),
      }),
    );

    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(lastMcp().sendSizeChanged).toHaveBeenLastCalledWith({ height: grown }),
    );
    const calls = lastMcp().sendSizeChanged.mock.calls.length;

    // Back to a panorama, then to the grid: the height stays.
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await fireEvent.click(getByLabelText('Grid'));
    expect(lastMcp().sendSizeChanged.mock.calls.length).toBe(calls);

    // Preview stage and grid rows share the grown stage height.
    const stage = grown - 64 - 64;
    const viewer = container.querySelector('.stage');
    const rows = container.querySelector('.rows');
    expect(Math.abs(parseFloat(viewer.style.height) - stage)).toBeLessThanOrEqual(1);
    expect(Math.abs(parseFloat(rows.style.minHeight) - stage)).toBeLessThanOrEqual(1);
  });

  it('notifies the host only when the height changes', async () => {
    const session = makeSession({ matches: makeMatches(40) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());
    await waitFor(() => expect(lastMcp().sendSizeChanged).toHaveBeenCalled());
    const calls = lastMcp().sendSizeChanged.mock.calls.length;

    await fireEvent.click(getByLabelText('Next page'));
    await waitFor(() => expect(getByText('16–30 of 40')).toBeTruthy());
    expect(lastMcp().sendSizeChanged.mock.calls.length).toBe(calls);
  });
});

// -----------------------------------------------------------------------

describe('App — reverse sort order', () => {
  beforeEach(() => setUrlToken('rtok'));
  afterEach(() => vi.restoreAllMocks());

  function makeReversibleSession(overrides = {}) {
    return makeSession({
      sort: { by: 'dateTaken', order: 'desc', reversible: true },
      ...overrides,
    });
  }

  it('hides the button when the session is not reversible', async () => {
    const session = makeSession({ matches: makeMatches(3) }); // default: not reversible
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByText, queryByLabelText } = render(App);
    await waitFor(() => expect(getByText('1–3 of 3')).toBeTruthy());
    expect(queryByLabelText(/Sort order/)).toBeNull();
  });

  it('shows "Newest first" / "Oldest first" for dateTaken', async () => {
    const session = makeReversibleSession({ matches: makeMatches(3) });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByLabelText } = render(App);
    await waitFor(() =>
      expect(getByLabelText('Sort order: Newest first. Reverse the order')).toBeTruthy(),
    );
  });

  it('shows "Highest first" / "Lowest first" for a numeric field like rating', async () => {
    const session = makeReversibleSession({
      matches: makeMatches(3),
      sort: { by: 'rating', order: 'asc', reversible: true },
    });
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(session) });

    const { getByLabelText } = render(App);
    await waitFor(() =>
      expect(getByLabelText('Sort order: Lowest first. Reverse the order')).toBeTruthy(),
    );
  });

  it('a second press reuses the original session id instead of creating a third one', async () => {
    const original = makeReversibleSession({ matches: makeMatches(3) });
    const reversed = makeReversibleSession({
      matches: makeMatches(3),
      sort: { by: 'dateTaken', order: 'asc', reversible: true },
    });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(original) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ session_id: 'rtok-rev', ...reversed }) }) // reverse
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(original) }); // results of rtok (2nd press)

    const { getByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText(/Sort order/)).toBeTruthy());

    await fireEvent.click(getByLabelText(/Sort order/));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        'http://localhost/gallery/rtok/results/reverse',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    await waitFor(() =>
      expect(getByLabelText('Sort order: Oldest first. Reverse the order')).toBeTruthy(),
    );

    await fireEvent.click(getByLabelText(/Sort order/));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/rtok/results'),
    );
    // No second reverse call was made — the known original id was reused.
    expect(global.fetch).toHaveBeenCalledTimes(3);
    await waitFor(() =>
      expect(getByLabelText('Sort order: Newest first. Reverse the order')).toBeTruthy(),
    );
  });

  it('keeps Preview on the same item, mirrored to the opposite position', async () => {
    const pm = [{ pageSize: 500, pageCount: 1, totalCount: 260 }];
    const original = makeReversibleSession({ matches: makeMatches(3), pageMap: pm });
    const reversed = makeReversibleSession({
      matches: makeMatches(3),
      pageMap: pm,
      sort: { by: 'dateTaken', order: 'asc', reversible: true },
    });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(original) })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ session_id: 'rtok-rev', ...reversed }),
      });

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    // Item index 2 (0-based) of 260 → "3 of 260".
    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() => expect(getByText('1 of 260')).toBeTruthy());
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(getByText('3 of 260')).toBeTruthy());

    await fireEvent.click(getByLabelText(/Sort order/));
    // position 2 (0-based) of 260 → mirrored to 260 - 1 - 2 = 257 (0-based) → "258 of 260".
    await waitFor(() => expect(getByText('258 of 260')).toBeTruthy());
  });

  it('does not reset the view away from Preview', async () => {
    const original = makeReversibleSession({ matches: makeMatches(3) });
    const reversed = makeReversibleSession({
      matches: makeMatches(3),
      sort: { by: 'dateTaken', order: 'asc', reversible: true },
    });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(original) })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ session_id: 'rtok-rev', ...reversed }),
      });

    const { getByLabelText } = render(App);
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(getByLabelText('Preview'));
    expect(getByLabelText('Preview')).toHaveAttribute('aria-pressed', 'true');

    await fireEvent.click(getByLabelText(/Sort order/));
    await waitFor(() =>
      expect(getByLabelText('Sort order: Oldest first. Reverse the order')).toBeTruthy(),
    );
    expect(getByLabelText('Preview')).toHaveAttribute('aria-pressed', 'true');
  });
});

// -----------------------------------------------------------------------

describe('App — thumbnail-strip prefetch and page cache', () => {
  beforeEach(() => setUrlToken('ptok'));
  afterEach(() => vi.restoreAllMocks());

  it('prefetches the next server page near the end of the current one without changing the selection', async () => {
    const pm = [{ pageSize: JSDOM_PAGE_SIZE, pageCount: 2, totalCount: 2 * JSDOM_PAGE_SIZE }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) }); // prefetch of page 1

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() => expect(getByText('1 of 30')).toBeTruthy());

    // Step close to the end of the 15-item page (test-setup.js mocks
    // clientWidth=652 → thumbsPerSide = 14, so index 1 is already "near the
    // end" of a 15-item page) — far from actually crossing it.
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/ptok/results/page/1'),
    );
    // The selection itself did not move past the explicit step.
    await waitFor(() => expect(getByText('2 of 30')).toBeTruthy());
  });

  it('does not re-fetch a server page the strip has already cached, crossing back into it', async () => {
    // Server page 0 is cached from the initial load; after Grid's "Next"
    // crosses to page 1 (which the cache also picks up), Preview stepping
    // back across the boundary must use the cache, not a third network call.
    const pm = [{ pageSize: JSDOM_PAGE_SIZE, pageCount: 2, totalCount: 2 * JSDOM_PAGE_SIZE }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) }); // Next page (Grid)

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Next page')).toBeEnabled());
    await fireEvent.click(getByLabelText('Next page'));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/ptok/results/page/1'),
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);

    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() => expect(getByText('16 of 30')).toBeTruthy());

    // Step back across the server-page boundary from its first item.
    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(getByText('15 of 30')).toBeTruthy());

    // No third network call — page 0 was already cached from the initial load.
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('a new search starts with an empty cache (no stale page from a previous session)', async () => {
    setUrlToken('ptok');
    const pm = [{ pageSize: JSDOM_PAGE_SIZE, pageCount: 2, totalCount: 2 * JSDOM_PAGE_SIZE }];
    const session = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const page1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(session) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(page1) });

    const first = render(App);
    const { getByLabelText, getByText } = first;
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() => expect(getByText('1 of 30')).toBeTruthy());
    // Prefetch page 1 into the cache.
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/ptok/results/page/1'),
    );
    // Unmount before mounting a second App — both would otherwise listen on
    // the same window keydown events.
    first.unmount();

    // A brand-new search (new session id): nothing reuses the old cache.
    const otherSession = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    const otherPage1 = makeSession({ matches: makeMatches(JSDOM_PAGE_SIZE), pageMap: pm });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(otherSession) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(otherPage1) });
    setUrlToken('other-tok');
    // loadGallery is only invoked from onMount/path parsing; simulate a new
    // search the way the MCP tool-result path does, by re-rendering App.
    const second = render(App);
    await waitFor(() => expect(second.getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(second.getByLabelText('Preview'));
    await waitFor(() => expect(second.getByText('1 of 30')).toBeTruthy());
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    // The new session must hit the network for its own page 1 — it cannot
    // have been satisfied by the old session's cached page 1.
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/other-tok/results/page/1'),
    );
  });

  it('a reverse (derived session id) starts with its own empty cache', async () => {
    setUrlToken('rtok2');
    const pm = [{ pageSize: JSDOM_PAGE_SIZE, pageCount: 2, totalCount: 2 * JSDOM_PAGE_SIZE }];
    const original = makeSession({
      matches: makeMatches(JSDOM_PAGE_SIZE),
      pageMap: pm,
      sort: { by: 'dateTaken', order: 'desc', reversible: true },
    });
    const originalPage1 = makeSession({
      matches: makeMatches(JSDOM_PAGE_SIZE),
      pageMap: pm,
      sort: { by: 'dateTaken', order: 'desc', reversible: true },
    });
    const reversed = makeSession({
      matches: makeMatches(JSDOM_PAGE_SIZE),
      pageMap: pm,
      sort: { by: 'dateTaken', order: 'asc', reversible: true },
    });
    const reversedPage1 = makeSession({
      matches: makeMatches(JSDOM_PAGE_SIZE),
      pageMap: pm,
      sort: { by: 'dateTaken', order: 'asc', reversible: true },
    });
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(original) }) // initial
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(originalPage1) }) // prefetch page 1
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ session_id: 'rtok2-rev', ...reversed }),
      }) // reverse
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(reversedPage1) }); // reversed's own page 1

    const { getByLabelText, getByText } = render(App);
    await waitFor(() => expect(getByLabelText('Preview')).toBeEnabled());
    await fireEvent.click(getByLabelText('Preview'));
    await waitFor(() => expect(getByText('1 of 30')).toBeTruthy());
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('http://localhost/gallery/rtok2/results/page/1'),
    );

    await fireEvent.click(getByLabelText(/Sort order/));
    await waitFor(() =>
      expect(getByLabelText('Sort order: Newest first. Reverse the order')).toBeTruthy(),
    );
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    // The reversed session's own page 1 must be fetched — the original
    // session's cached page 1 (a different session) cannot serve it.
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        'http://localhost/gallery/rtok2-rev/results/page/1',
      ),
    );
  });
});
