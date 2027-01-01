import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, fireEvent } from '@testing-library/svelte';
import IndexingProgress from './IndexingProgress.svelte';
import { initServerOrigins } from '../lib/api.svelte.js';

beforeEach(() => initServerOrigins(['http://localhost']));

function mockFetch(sessions) {
  let call = 0;
  global.fetch = vi.fn(() => {
    const data = Array.isArray(sessions) ? sessions[Math.min(call++, sessions.length - 1)] : sessions;
    return Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
  });
}

// library_name/partition_scope travel in the status response, so the
// component reads scope from the poll, not from props.
function runningSession(overrides = {}) {
  return {
    status: 'running', progress: 0, total: 1, message: '', summary: null, error: null,
    library_name: 'MyLib', partition_scope: [], ...overrides,
  };
}

function completedSession(summary = {}) {
  return {
    status: 'completed', progress: 1, total: 1, message: '', summary, error: null,
    library_name: 'MyLib', partition_scope: [],
  };
}

function failedSession(error = 'disk full') {
  return {
    status: 'failed', progress: 0, total: 1, message: '', summary: null, error,
    library_name: 'MyLib', partition_scope: [],
  };
}

const baseProps = { sessionId: 'abc' };

afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------------------

describe('IndexingProgress — running state', () => {
  it('shows progress bar while running', async () => {
    mockFetch(runningSession({ progress: 3, total: 10 }));
    const { container } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => {
      const bar = container.querySelector('progress');
      expect(bar).toBeTruthy();
      expect(bar.value).toBe(3);
      expect(bar.max).toBe(10);
    });
  });

  it('shows progress message when provided', async () => {
    mockFetch(runningSession({ message: 'Processing 2024/07' }));
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('Processing 2024/07')).toBeTruthy());
  });

  it('shows RUNNING status chip', async () => {
    mockFetch(runningSession());
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('running')).toBeTruthy());
  });
});

// ---------------------------------------------------------------------------

describe('IndexingProgress — completed state', () => {
  it('shows summary card with photo and sidecar counts', async () => {
    mockFetch(completedSession({
      totalPhotosProcessed: 1250,
      totalSidecarsCreated: 999,
      totalThumbnailsRebuilt: 5,
      totalErrors: 0,
      totalDurationMs: 45000,
    }));
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => {
      expect(getByText(/1250/)).toBeTruthy();   // photos processed
      expect(getByText(/999/)).toBeTruthy();    // sidecars created
      expect(getByText(/45\.0s/)).toBeTruthy(); // duration in title
    });
  });

  it('shows changed sidecar count', async () => {
    mockFetch(completedSession({
      totalPhotosProcessed: 10,
      totalSidecarsCreated: 0,
      totalSidecarsChanged: 7,
      totalDurationMs: 1000,
    }));
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => {
      const label = getByText(/Sidecars changed/);
      expect(label.querySelector('strong').textContent).toBe('7');
    });
  });

  it('hides changed sidecar row when totalSidecarsChanged is absent', async () => {
    mockFetch(completedSession({ totalPhotosProcessed: 10, totalSidecarsCreated: 1, totalDurationMs: 1000 }));
    const { getByText, queryByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText(/Sidecars created/)).toBeTruthy());
    expect(queryByText(/Sidecars changed/)).toBeNull();
  });

  it('does not show errors row when totalErrors is 0', async () => {
    mockFetch(completedSession({ totalErrors: 0, totalPhotosProcessed: 10, totalDurationMs: 1000 }));
    const { queryByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(queryByText(/Errors/)).toBeNull());
  });

  it('shows collapsible errors row when totalErrors > 0', async () => {
    mockFetch(completedSession({
      totalErrors: 2,
      topErrorDetails: ['file1.jpg: read error', 'file2.jpg: corrupt'],
      totalPhotosProcessed: 10,
      totalDurationMs: 1000,
    }));
    const { getByText, container } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => {
      // <details><summary> splits "Errors: " and <strong>2</strong> into separate nodes;
      // query the container element directly instead of by text.
      expect(container.querySelector('details')).toBeTruthy();
    });
    // error details are in the DOM even when collapsed
    await waitFor(() => expect(getByText('file1.jpg: read error')).toBeTruthy());
  });

  it('shows COMPLETED status chip', async () => {
    mockFetch(completedSession());
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('completed')).toBeTruthy());
  });

  it('hides progress bar after completion', async () => {
    mockFetch(completedSession({ totalPhotosProcessed: 5, totalDurationMs: 500 }));
    const { container } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(container.querySelector('progress')).toBeNull());
  });
});

// ---------------------------------------------------------------------------

describe('IndexingProgress — failed state', () => {
  it('shows error card with the error message', async () => {
    mockFetch(failedSession('disk full'));
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('disk full')).toBeTruthy());
  });

  it('shows FAILED status chip', async () => {
    mockFetch(failedSession());
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('failed')).toBeTruthy());
  });
});

// ---------------------------------------------------------------------------

// Real timers: the host calls and reports change no DOM, so waitFor must poll for them.
describe('IndexingProgress — MCP callbacks on completion', () => {
  it('calls updateModelContext and sendMessage when mcpReady and completed', async () => {
    const updateModelContext = vi.fn().mockResolvedValue(undefined);
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    const mcpApp = { updateModelContext, sendMessage };

    mockFetch(completedSession({ totalPhotosProcessed: 42, totalDurationMs: 1000 }));
    render(IndexingProgress, {
      props: { ...baseProps, mcpApp, mcpReady: true },
    });

    await waitFor(() => expect(updateModelContext).toHaveBeenCalledOnce());
    const [{ content }] = updateModelContext.mock.calls[0];
    expect(content[0].text).toMatch(/Items processed: 42/);
    expect(sendMessage).toHaveBeenCalledWith({
      role: 'user',
      content: [{ type: 'text', text: 'Indexing complete.' }],
    });
  });

  it('reports a rejected sendMessage to the server instead of swallowing it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const updateModelContext = vi.fn().mockResolvedValue(undefined);
    const sendMessage = vi.fn().mockRejectedValue(new Error('dropped'));
    const mcpApp = { updateModelContext, sendMessage };

    mockFetch(completedSession({ totalPhotosProcessed: 1, totalDurationMs: 10 }));
    render(IndexingProgress, {
      props: { ...baseProps, mcpApp, mcpReady: true },
    });

    let reportCall;
    await waitFor(() => {
      reportCall = global.fetch.mock.calls.find(([url]) => url === 'http://localhost/indexing/abc/report');
      expect(reportCall).toBeTruthy();
    });
    expect(reportCall[1].method).toBe('POST');
    expect(JSON.parse(reportCall[1].body)).toEqual({ call: 'sendMessage', outcome: 'threw', detail: 'dropped' });
  });

  it('does not call MCP callbacks before mcpReady even if status is completed', async () => {
    const updateModelContext = vi.fn().mockResolvedValue(undefined);
    const mcpApp = { updateModelContext, sendMessage: vi.fn().mockResolvedValue(undefined) };

    mockFetch(completedSession({ totalPhotosProcessed: 5, totalDurationMs: 500 }));
    render(IndexingProgress, {
      props: { ...baseProps, mcpApp, mcpReady: false },
    });

    // Give the component time to process — callbacks must NOT fire yet.
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(updateModelContext).not.toHaveBeenCalled();
  });

  it('calls updateModelContext with error text on failure', async () => {
    const updateModelContext = vi.fn().mockResolvedValue(undefined);
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    const mcpApp = { updateModelContext, sendMessage };

    mockFetch(failedSession('out of memory'));
    render(IndexingProgress, {
      props: { ...baseProps, mcpApp, mcpReady: true },
    });

    await waitFor(() => expect(updateModelContext).toHaveBeenCalledOnce());
    const [{ content }] = updateModelContext.mock.calls[0];
    expect(content[0].text).toMatch(/out of memory/);
    expect(sendMessage).toHaveBeenCalledWith({
      role: 'user',
      content: [{ type: 'text', text: 'Indexing failed.' }],
    });
  });
});

// ---------------------------------------------------------------------------

describe('IndexingProgress — host told once per run', () => {
  const NOTIFIED_URL = 'http://localhost/indexing/abc/notified';

  // Status and notified routes over one shared session, like the server: the
  // first POST moves the session to `notified`, later ones get a 409.
  function mockServer(session) {
    global.fetch = vi.fn((url) => {
      if (url === NOTIFIED_URL) {
        if (session.status !== 'completed' && session.status !== 'failed') {
          return Promise.resolve({ ok: false, status: 409, statusText: 'Conflict' });
        }
        session.status = 'notified';
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ...session }) });
    });
  }

  function hostApp() {
    return {
      updateModelContext: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
  }

  const renderIn = (mcpApp) => render(IndexingProgress, { props: { ...baseProps, mcpApp, mcpReady: true } });
  const notifiedPosts = () => global.fetch.mock.calls.filter(([url]) => url === NOTIFIED_URL);
  // Lets pending promises, and any extra poll, run before asserting that nothing happened.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  it('claims the notification before calling the host', async () => {
    const mcpApp = hostApp();
    mockServer(completedSession({ totalPhotosProcessed: 1 }));
    mcpApp.updateModelContext.mockImplementation(() => {
      expect(notifiedPosts()).toHaveLength(1);
      return Promise.resolve();
    });
    renderIn(mcpApp);
    await waitFor(() => expect(mcpApp.sendMessage).toHaveBeenCalledOnce());
    expect(mcpApp.updateModelContext).toHaveBeenCalledOnce();
  });

  it.each([
    ['completed', () => completedSession({ totalPhotosProcessed: 42 }), 'Indexing complete'],
    ['failed', () => failedSession('disk full'), 'disk full'],
  ])('sends nothing more when a %s run is displayed again', async (label, session, cardText) => {
    const mcpApp = hostApp();
    mockServer(session());
    const first = renderIn(mcpApp);
    await waitFor(() => expect(mcpApp.sendMessage).toHaveBeenCalledOnce());
    first.unmount();

    const { getByText } = renderIn(mcpApp);
    await waitFor(() => expect(getByText(label)).toBeTruthy());
    expect(getByText(cardText)).toBeTruthy();
    await settle();
    expect(notifiedPosts()).toHaveLength(1);
    expect(mcpApp.updateModelContext).toHaveBeenCalledOnce();
    expect(mcpApp.sendMessage).toHaveBeenCalledOnce();
  });

  it('shows a notified run with an empty error message as failed', async () => {
    mockServer({ ...failedSession(''), status: 'notified' });
    const { getByText } = renderIn(hostApp());
    await waitFor(() => expect(getByText('failed')).toBeTruthy());
  });

  it('stops polling when the first poll returns notified', async () => {
    mockServer({ ...completedSession({ totalPhotosProcessed: 1 }), status: 'notified' });
    const { getByText } = renderIn(hostApp());
    await waitFor(() => expect(getByText('completed')).toBeTruthy());
    const calls = global.fetch.mock.calls.length;
    await settle();
    expect(global.fetch.mock.calls.length).toBe(calls);
  });

  it.each([
    ['is refused', () => Promise.resolve({ ok: false, status: 409, statusText: 'Conflict' })],
    ['hits a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('does not call the host when the claim %s', async (_label, respond) => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const mcpApp = hostApp();
    const session = completedSession({ totalPhotosProcessed: 1 });
    global.fetch = vi.fn((url) => url === NOTIFIED_URL
      ? respond()
      : Promise.resolve({ ok: true, json: () => Promise.resolve(session) }));
    renderIn(mcpApp);
    await waitFor(() => expect(notifiedPosts()).toHaveLength(1));
    await settle();
    expect(notifiedPosts()).toHaveLength(1);
    expect(mcpApp.updateModelContext).not.toHaveBeenCalled();
    expect(mcpApp.sendMessage).not.toHaveBeenCalled();
  });

  it('still tells the host when a late poll returns notified during the claim', async () => {
    const mcpApp = hostApp();
    const respond = (data) => ({ ok: true, json: () => Promise.resolve(data) });
    const session = failedSession('disk full');
    const polls = [];
    let grant;
    global.fetch = vi.fn((url) => new Promise((resolve) => {
      if (url === NOTIFIED_URL) grant = () => resolve(respond({ status: 'notified' }));
      else polls.push(resolve);
    }));
    renderIn(mcpApp);
    await waitFor(() => expect(polls.length).toBeGreaterThanOrEqual(2));
    polls[0](respond(session));
    await waitFor(() => expect(grant).toBeTruthy());
    polls[1](respond({ ...session, status: 'notified' }));
    await settle();
    grant();
    await waitFor(() => expect(mcpApp.sendMessage).toHaveBeenCalledOnce());
    expect(mcpApp.sendMessage.mock.calls[0][0].content[0].text).toBe('Indexing failed.');
  });

  it('makes no claim without a host', async () => {
    mockServer(completedSession({ totalPhotosProcessed: 1 }));
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('completed')).toBeTruthy());
    await settle();
    expect(notifiedPosts()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe('IndexingProgress — stop button', () => {
  it('shows Stop button while running', async () => {
    mockFetch(runningSession());
    const { getByRole } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByRole('button', { name: 'Stop' })).toBeTruthy());
  });

  it('hides Stop button after completion', async () => {
    mockFetch(completedSession({ totalPhotosProcessed: 5, totalDurationMs: 500 }));
    const { queryByRole } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(queryByRole('button', { name: 'Stop' })).toBeNull());
  });

  it('POSTs to cancel endpoint when Stop is clicked', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(runningSession()) })
      .mockResolvedValue({ ok: true, json: () => Promise.resolve({ status: 'cancelling' }) });
    global.fetch = fetchMock;

    const { getByRole } = render(IndexingProgress, { props: baseProps });
    const btn = await waitFor(() => getByRole('button', { name: 'Stop' }));
    await fireEvent.click(btn);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost/indexing/abc/cancel',
        { method: 'POST' },
      ),
    );
  });

  it('shows "cancelled" chip and neutral card when status is cancelled', async () => {
    mockFetch({ status: 'cancelled', progress: 0, total: 1, message: '', summary: null, error: null });
    const { getByText } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByText('cancelled')).toBeTruthy());
    await waitFor(() => expect(getByText('Indexing stopped')).toBeTruthy());
  });

  it('does not call MCP callbacks when status is cancelled', async () => {
    const updateModelContext = vi.fn().mockResolvedValue(undefined);
    const mcpApp = { updateModelContext, sendMessage: vi.fn().mockResolvedValue(undefined) };

    mockFetch({ status: 'cancelled', progress: 0, total: 1, message: '', summary: null, error: null });
    render(IndexingProgress, { props: { ...baseProps, mcpApp, mcpReady: true } });

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(updateModelContext).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------

describe('IndexingProgress — header', () => {
  it('shows library name in header', async () => {
    mockFetch(runningSession());
    const { getByRole } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByRole('heading', { name: /MyLib/ })).toBeTruthy());
  });

  it('shows partition count in header when scoped', async () => {
    mockFetch(runningSession({ partition_scope: ['2024/07'] }));
    const { getByRole } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByRole('heading', { name: /1 partition in MyLib/ })).toBeTruthy());
  });

  it('shows plural partition count in header for multiple entries', async () => {
    mockFetch(runningSession({ partition_scope: ['2024/07', '2024/08'] }));
    const { getByRole } = render(IndexingProgress, { props: baseProps });
    await waitFor(() => expect(getByRole('heading', { name: /2 partitions in MyLib/ })).toBeTruthy());
  });
});
