import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import PreviewPanel from './PreviewPanel.svelte';
import { DETAILS_DEFAULT_WIDTH } from '../lib/layout.js';

const MATCH = {
  contentHash: 'abc123',
  partition: '2024/2024-07',
  filename: 'IMG_001.jpg',
  width: 4000,
  height: 3000,
};

const MATCH2 = {
  contentHash: 'xyz789',
  partition: '2024/2024-07',
  filename: 'IMG_002.jpg',
  width: 3000,
  height: 2000,
};

const VIDEO_MATCH = {
  contentHash: 'vid456',
  partition: '2024/2024-07',
  filename: 'MOV_001.mov',
  width: 1920,
  height: 1080,
  mediaType: 'video',
  durationSeconds: 95,
  videoCodec: 'h264',
  hasAudio: true,
};

const previewUrl = (m) =>
  m?.contentHash
    ? `http://127.0.0.1:8080/previews/test/${m.partition}/${m.contentHash}.jpg`
    : null;

const videoUrl = (m) =>
  m?.contentHash
    ? `http://127.0.0.1:8080/video/test/${m.partition}/${m.contentHash}.mp4`
    : null;

function makeProps(matches, selectedIndex = 0, extra = {}) {
  return {
    matches,
    selectedIndex,
    onNavigate: vi.fn(),
    previewUrl,
    videoUrl,
    ...extra,
  };
}

describe('PreviewPanel — loading placeholder / swap', () => {
  it('shows incoming img (not yet loaded) before onload fires', () => {
    const { getByAltText } = render(PreviewPanel, makeProps([MATCH]));

    // Img is in the DOM so the browser can fetch it, but not yet marked loaded.
    const img = getByAltText('IMG_001.jpg');
    expect(img.classList.contains('incoming')).toBe(true);
    expect(img.classList.contains('loaded')).toBe(false);
  });

  it('removes the placeholder once onload fires', async () => {
    const { getByAltText, queryByText } = render(PreviewPanel, makeProps([MATCH]));

    await fireEvent.load(getByAltText('IMG_001.jpg'));

    expect(queryByText('Loading…')).toBeNull();
  });

  it('does NOT reset to loading when matches is replaced with new objects carrying the same URL', async () => {
    // Regression: applySession() replaces matches[] with fresh object references.
    // previewLoaded must not reset if jpegUrl is unchanged.
    const { getByAltText, queryByText, rerender } = render(PreviewPanel, makeProps([MATCH]));

    await fireEvent.load(getByAltText('IMG_001.jpg'));
    expect(queryByText('Loading…')).toBeNull();

    // Same data, new object reference — exactly what applySession() does.
    await rerender(makeProps([{ ...MATCH }]));

    expect(queryByText('Loading…')).toBeNull();
  });

  it('resets to loading when navigating to a different photo', async () => {
    const { getByAltText, rerender } = render(
      PreviewPanel,
      makeProps([MATCH, MATCH2]),
    );

    await fireEvent.load(getByAltText('IMG_001.jpg'));

    await rerender(makeProps([MATCH, MATCH2], 1));

    // New image is in the DOM but not yet marked loaded.
    const img = getByAltText('IMG_002.jpg');
    expect(img.classList.contains('incoming')).toBe(true);
    expect(img.classList.contains('loaded')).toBe(false);
  });
});

describe('PreviewPanel — stage', () => {
  it('keeps the stage height whatever the item, and fits the item box in it', () => {
    const panorama = { ...MATCH, width: 6000, height: 2000 };
    const { container } = render(PreviewPanel, {
      props: { ...makeProps([panorama]), stageWidth: 600, stageHeight: 400, narrow: true },
    });
    expect(container.querySelector('.stage').style.height).toBe('400px');
    // 3:1 panorama: full width, centered in the stage.
    const box = container.querySelector('.preview-container');
    expect(box.style.width).toBe('600px');
    expect(box.style.height).toBe('200px');
  });

  it('sizes a rotated phone portrait from its displayed aspect ratio', () => {
    // Stored landscape with EXIF orientation 6: displayed as a 3:4 portrait.
    const rotated = { ...MATCH, orientation: 6 };
    const { container } = render(PreviewPanel, {
      props: { ...makeProps([rotated]), stageWidth: 600, stageHeight: 400, narrow: true },
    });
    const box = container.querySelector('.preview-container');
    expect(box.style.height).toBe('400px');
    expect(box.style.width).toBe('300px');
  });

  it('narrows the photo area by the docked panel width + separator, stage height unaffected', () => {
    const { container } = render(PreviewPanel, {
      props: {
        ...makeProps([MATCH]),
        stageWidth: 1000,
        stageHeight: 400,
        narrow: false,
        sessionId: 'sess-width',
      },
    });
    const photoArea = container.querySelector('.photo-area');
    // Default docked width 230 + 6px separator = 1000 - 236 = 764.
    expect(photoArea.style.width).toBe('764px');
    expect(photoArea.style.height).toBe('400px');
    expect(container.querySelector('.stage').style.height).toBe('400px');
  });
});

describe('PreviewPanel — box from the decoded picture', () => {
  /** Fire `load` on an <img> whose decoded size is w × h. */
  async function loadAs(img, w, h) {
    Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true });
    await fireEvent.load(img);
  }

  const stage = { stageWidth: 600, stageHeight: 400, narrow: true };

  it('uses the metadata before the image loads, then the decoded size', async () => {
    // Stale metadata: 4000 × 3000 (4:3) for a picture that is 16:9.
    const { container, getByAltText } = render(PreviewPanel, {
      props: { ...makeProps([MATCH]), ...stage },
    });
    const box = container.querySelector('.preview-container');
    expect(parseFloat(box.style.width)).toBeCloseTo(400 * (4 / 3), 6);
    expect(parseFloat(box.style.height)).toBeCloseTo(400, 6);

    await loadAs(getByAltText('IMG_001.jpg'), 1600, 900);
    expect(parseFloat(box.style.width)).toBeCloseTo(600, 6);
    expect(parseFloat(box.style.height)).toBeCloseTo(600 / (16 / 9), 6);
  });

  it('keeps the shown picture\'s box while the next one loads', async () => {
    const props = { ...makeProps([MATCH, MATCH2]), ...stage };
    const { container, getByAltText, rerender } = render(PreviewPanel, { props });
    await loadAs(getByAltText('IMG_001.jpg'), 1600, 900);

    await rerender({ ...props, selectedIndex: 1 });
    const box = container.querySelector('.preview-container');
    expect(parseFloat(box.style.height)).toBeCloseTo(600 / (16 / 9), 6);

    // The next picture loads: its own decoded shape (a portrait here).
    await loadAs(getByAltText('IMG_002.jpg'), 900, 1200);
    expect(parseFloat(box.style.height)).toBeCloseTo(400, 6);
    expect(parseFloat(box.style.width)).toBeCloseTo(300, 6);
  });

  it('sizes a video from its decoded size once its metadata loads', async () => {
    // Metadata says 1920 × 1080; the decoded stream is a 9:16 portrait.
    const { container } = render(PreviewPanel, {
      props: { ...makeProps([VIDEO_MATCH]), ...stage },
    });
    const video = container.querySelector('video');
    const box = container.querySelector('.preview-container');
    expect(parseFloat(box.style.width)).toBeCloseTo(600, 6);

    Object.defineProperty(video, 'videoWidth', { value: 1080, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 1920, configurable: true });
    await fireEvent.loadedMetadata(video);
    expect(parseFloat(box.style.height)).toBeCloseTo(400, 6);
    expect(parseFloat(box.style.width)).toBeCloseTo(400 * (1080 / 1920), 6);
  });
});

describe('PreviewPanel — footer pager', () => {
  it('has no overlay arrows on the image', () => {
    const { container } = render(PreviewPanel, makeProps([MATCH, MATCH2], 0));
    expect(container.querySelector('.preview-container button.nav')).toBeNull();
    expect(container.querySelectorAll('.preview-container button[aria-label^="Previous"]')).toHaveLength(0);
  });

  it('disables Previous photo on the first photo', () => {
    const { getByLabelText } = render(PreviewPanel, makeProps([MATCH, MATCH2], 0));
    expect(getByLabelText('Previous photo')).toBeDisabled();
    expect(getByLabelText('Next photo')).toBeEnabled();
  });

  it('disables Next photo on the last photo', () => {
    const { getByLabelText } = render(PreviewPanel, makeProps([MATCH, MATCH2], 1));
    expect(getByLabelText('Next photo')).toBeDisabled();
  });

  it('calls onNavigate(-1) when Previous photo is clicked', async () => {
    const onNavigate = vi.fn();
    const { getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 1),
      onNavigate,
    });
    await fireEvent.click(getByLabelText('Previous photo'));
    expect(onNavigate).toHaveBeenCalledWith(0);
  });

  it('calls onNavigate(+1) when Next photo is clicked', async () => {
    const onNavigate = vi.fn();
    const { getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 0),
      onNavigate,
    });
    await fireEvent.click(getByLabelText('Next photo'));
    expect(onNavigate).toHaveBeenCalledWith(1);
  });

  it('labels the absolute position across server pages', () => {
    // Server page 1 starts after 500 items: item 1 of it is the 502nd.
    const { getByText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 1),
      serverPage: 1,
      pageMap: [{ pageSize: 500, pageCount: 2, totalCount: 502 }],
    });
    expect(getByText('502 of 502')).toHaveAttribute('aria-live', 'polite');
  });

  it('fetches the next server page at the last item and selects its first item', async () => {
    const onNavigate = vi.fn();
    const onFetchServerPage = vi.fn().mockResolvedValue(true);
    const { getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 1),
      onNavigate,
      onFetchServerPage,
      pageMap: [{ pageSize: 2, pageCount: 2, totalCount: 4 }],
    });
    expect(getByLabelText('Next photo')).toBeEnabled();
    await fireEvent.click(getByLabelText('Next photo'));
    expect(onFetchServerPage).toHaveBeenCalledWith(1);
    expect(onNavigate).toHaveBeenCalledWith(0);
  });

  it('fetches the previous server page at the first item and selects its last item', async () => {
    const onNavigate = vi.fn();
    const props = {
      ...makeProps([MATCH], 0),
      onNavigate,
      serverPage: 1,
      pageMap: [{ pageSize: 2, pageCount: 2, totalCount: 3 }],
    };
    // The parent swaps in the previous page's matches before the fetch resolves.
    const { getByLabelText, rerender } = render(PreviewPanel, {
      ...props,
      onFetchServerPage: vi.fn(async () => {
        await rerender({ matches: [MATCH, MATCH2], serverPage: 0 });
        return true;
      }),
    });
    await fireEvent.click(getByLabelText('Previous photo'));
    expect(onNavigate).toHaveBeenCalledWith(1);
  });

  it('keeps the selection when the server page fetch fails', async () => {
    const onNavigate = vi.fn();
    const { getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 1),
      onNavigate,
      onFetchServerPage: vi.fn().mockResolvedValue(false),
      pageMap: [{ pageSize: 2, pageCount: 2, totalCount: 4 }],
    });
    await fireEvent.click(getByLabelText('Next photo'));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('shows an error in place of the pager', () => {
    const { getByRole, queryByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 0),
      error: 'Error loading page: boom',
    });
    expect(getByRole('status')).toHaveTextContent('Error loading page: boom');
    expect(queryByLabelText('Next photo')).toBeNull();
  });
});

describe('PreviewPanel — keyboard navigation', () => {
  it('advances selection on ArrowRight when active', async () => {
    const onNavigate = vi.fn();
    render(PreviewPanel, { ...makeProps([MATCH, MATCH2], 0), onNavigate, active: true });
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onNavigate).toHaveBeenCalledWith(1);
  });

  it('moves back on ArrowLeft when active', async () => {
    const onNavigate = vi.fn();
    render(PreviewPanel, { ...makeProps([MATCH, MATCH2], 1), onNavigate, active: true });
    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onNavigate).toHaveBeenCalledWith(0);
  });

  it('ignores arrow keys while hidden (active: false) so grid browsing does not jump the selection', async () => {
    const onNavigate = vi.fn();
    render(PreviewPanel, { ...makeProps([MATCH, MATCH2], 0), onNavigate, active: false });
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe('PreviewPanel — caption chip', () => {
  it('shows the (truncated) description', () => {
    const long = 'x'.repeat(150);
    const match = { ...MATCH, description: long };
    const { container } = render(PreviewPanel, makeProps([match]));
    const chip = container.querySelector('.chip');
    expect(chip.textContent.trim()).toBe('x'.repeat(80) + '…');
  });

  it('shows the date when there is no description', () => {
    const match = { ...MATCH, dateTaken: '2024-07-15T14:32:00' };
    const { container } = render(PreviewPanel, makeProps([match]));
    const chip = container.querySelector('.chip');
    expect(chip.textContent).toContain('2024');
  });

  it('renders no chip when there is neither a description nor a date', () => {
    const { container } = render(PreviewPanel, makeProps([MATCH]));
    expect(container.querySelector('.chip')).toBeNull();
  });

  it('expands a cut-short title on click, and collapses it on a second click', async () => {
    const long = 'x'.repeat(150);
    const { container } = render(PreviewPanel, makeProps([{ ...MATCH, description: long }]));
    const chip = container.querySelector('button.chip');
    expect(chip).not.toBeNull();
    expect(chip.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(chip.textContent.trim()).toBe(long);

    await fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(chip.textContent.trim()).toBe('x'.repeat(80) + '…');
  });

  it('keeps a title that fits as plain, non-interactive text', () => {
    const { container } = render(PreviewPanel, makeProps([{ ...MATCH, description: 'hello' }]));
    expect(container.querySelector('button.chip')).toBeNull();
    expect(container.querySelector('.chip').textContent.trim()).toBe('hello');
  });

  it('Escape collapses the expanded title without reaching the window', async () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      const { container } = render(PreviewPanel, makeProps([{ ...MATCH, description: 'y'.repeat(150) }]));
      const chip = container.querySelector('button.chip');
      await fireEvent.click(chip);
      await fireEvent.keyDown(chip, { key: 'Escape' });
      expect(chip.getAttribute('aria-expanded')).toBe('false');
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('starts collapsed again on another item', async () => {
    const a = { ...MATCH, description: 'a'.repeat(150) };
    const b = { ...MATCH, filename: 'IMG_002.jpg', description: 'b'.repeat(150) };
    const { container, rerender } = render(PreviewPanel, makeProps([a, b], 0));
    await fireEvent.click(container.querySelector('button.chip'));
    await rerender(makeProps([a, b], 1));
    const chip = container.querySelector('button.chip');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(chip.textContent.trim()).toBe('b'.repeat(80) + '…');
  });

  it('does not render tags, filename or a scrim in the chip', () => {
    const match = { ...MATCH, description: 'hello', tags: ['a', 'b'] };
    const { container } = render(PreviewPanel, makeProps([match]));
    expect(container.querySelector('.chip .pill')).toBeNull();
    expect(container.querySelector('.caption')).toBeNull();
    expect(container.querySelector('.chip').textContent.trim()).toBe('hello');
  });
});

describe('PreviewPanel — docked panel (narrow: false)', () => {
  it('shows the panel, no Details button', () => {
    const { container, queryByTitle } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(container.querySelector('.details-panel')).not.toBeNull();
    expect(queryByTitle('Details')).toBeNull();
  });

  it('exposes the separator with the expected ARIA attributes', () => {
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const sep = container.querySelector('[role="separator"]');
    expect(sep.getAttribute('aria-orientation')).toBe('vertical');
    expect(sep.getAttribute('aria-valuenow')).toBe('230');
    expect(sep.getAttribute('aria-valuemin')).toBe('0');
    expect(sep.getAttribute('aria-valuemax')).toBe('500'); // min(560, 1000/2)
    expect(sep.getAttribute('aria-label')).toBe('Resize details');
    expect(sep.getAttribute('aria-controls')).toBe('details-panel');
    expect(sep.getAttribute('aria-expanded')).toBe('true');
    expect(sep.getAttribute('tabindex')).toBe('0');
  });

  it('widens the panel by 16px on ArrowLeft and narrows it on ArrowRight, clamped', async () => {
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(container.querySelector('.details-panel').style.width).toBe('246px');
    await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(container.querySelector('.details-panel').style.width).toBe('214px');
  });

  it('arrow keys on the focused separator resize the panel only, without stepping the photo', async () => {
    const onNavigate = vi.fn();
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH, MATCH2], 0),
      onNavigate,
      active: true,
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(container.querySelector('.details-panel').style.width).toBe('214px');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('clamps the width to [200, min(560, viewWidth/2)], then collapses at 200 on ArrowRight', async () => {
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const sep = container.querySelector('[role="separator"]');
    for (let i = 0; i < 2; i++) {
      await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    }
    expect(container.querySelector('.details-panel').style.width).toBe('200px');
    // One more ArrowRight at the minimum collapses the panel.
    await fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(container.querySelector('.details-panel')).toBeNull();
  });
});

describe('PreviewPanel — collapsible docked panel', () => {
  beforeEach(() => { sessionStorage.clear(); });

  function renderDocked(extra = {}) {
    return render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
      sessionId: 'sess-collapse',
      ...extra,
    });
  }

  async function dragTo(sep, dx) {
    await fireEvent.pointerDown(sep, { clientX: 0, pointerId: 1 });
    // Dragging left (negative dx) widens the panel; positive dx narrows it.
    await fireEvent.pointerMove(sep, { clientX: dx, buttons: 1 });
  }

  it('holds the panel at 200px when dragged just past the minimum', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    // Default width 230: dragging right by 60 requests 170 (below MIN,
    // above the 100px collapse threshold) — holds at 200.
    await dragTo(sep, 60);
    expect(container.querySelector('.details-panel').style.width).toBe('200px');
    expect(sep.getAttribute('aria-expanded')).toBe('true');
  });

  it('collapses the panel when dragged below the collapse threshold (requested width < 100px)', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    // Default width 230: dragging right by 150 requests 80, below the
    // threshold.
    await dragTo(sep, 150);
    expect(container.querySelector('.details-panel')).toBeNull();
    expect(sep.getAttribute('aria-expanded')).toBe('false');
    expect(sep.getAttribute('aria-valuenow')).toBe('0');
    // The photo area gets the whole stage minus just the separator.
    const photoArea = container.querySelector('.photo-area');
    expect(photoArea.style.width).toBe('994px');
  });

  it('reopens at 200px when dragged back past the threshold after collapsing', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    await dragTo(sep, 150);
    expect(container.querySelector('.details-panel')).toBeNull();
    // From the collapsed pointer-down baseline (0), drag left (negative dx)
    // to request a positive width past the threshold.
    await fireEvent.pointerDown(sep, { clientX: 0, pointerId: 1 });
    await fireEvent.pointerMove(sep, { clientX: -150, buttons: 1 });
    expect(container.querySelector('.details-panel').style.width).toBe('200px');
  });

  it('Enter toggles collapsed, reopening at the width from before collapsing', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'Enter' });
    expect(container.querySelector('.details-panel')).toBeNull();
    await fireEvent.keyDown(sep, { key: 'Enter' });
    expect(container.querySelector('.details-panel').style.width).toBe(`${DETAILS_DEFAULT_WIDTH}px`);
  });

  it('double-click toggles collapsed, reopening at the width from before collapsing', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.dblClick(sep);
    expect(container.querySelector('.details-panel')).toBeNull();
    await fireEvent.dblClick(sep);
    expect(container.querySelector('.details-panel').style.width).toBe(`${DETAILS_DEFAULT_WIDTH}px`);
  });

  it('ArrowRight at 200px collapses; ArrowLeft when collapsed reopens at 200px', async () => {
    const { container } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'ArrowRight' }); // 230 -> 214
    await fireEvent.keyDown(sep, { key: 'ArrowRight' }); // 214 -> 200
    expect(container.querySelector('.details-panel').style.width).toBe('200px');
    await fireEvent.keyDown(sep, { key: 'ArrowRight' }); // 200 -> collapsed
    expect(container.querySelector('.details-panel')).toBeNull();
    await fireEvent.keyDown(sep, { key: 'ArrowLeft' }); // collapsed -> 200
    expect(container.querySelector('.details-panel').style.width).toBe('200px');
  });

  it('saves collapsed as 0 and reads it back; a new session starts open at the default width', async () => {
    const { container, unmount } = renderDocked();
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'Enter' });
    expect(sessionStorage.getItem('woof.detailsWidth.sess-collapse')).toBe('0');
    unmount();

    const { container: again } = renderDocked();
    expect(again.querySelector('.details-panel')).toBeNull();

    const { container: freshSession } = renderDocked({ sessionId: 'sess-collapse-2' });
    expect(freshSession.querySelector('.details-panel').style.width).toBe(`${DETAILS_DEFAULT_WIDTH}px`);
  });

  it('keeps working in memory when storage throws', async () => {
    const original = window.sessionStorage;
    Object.defineProperty(window, 'sessionStorage', {
      value: {
        getItem: () => { throw new Error('denied'); },
        setItem: () => { throw new Error('denied'); },
      },
      configurable: true,
    });
    try {
      const { container } = renderDocked();
      const sep = container.querySelector('[role="separator"]');
      await fireEvent.keyDown(sep, { key: 'Enter' });
      expect(container.querySelector('.details-panel')).toBeNull();
    } finally {
      Object.defineProperty(window, 'sessionStorage', { value: original, configurable: true });
    }
  });

  it('narrow mode with a stored collapsed (0) width: Details button and overlay work as today', async () => {
    sessionStorage.setItem('woof.detailsWidth.sess-collapse', '0');
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
      sessionId: 'sess-collapse',
    });
    expect(container.querySelector('.details-panel')).toBeNull();
    const toggle = getByLabelText('Show details');
    await fireEvent.click(toggle);
    expect(container.querySelector('.overlay')).not.toBeNull();
  });
});

describe('PreviewPanel — panel width persistence', () => {
  beforeEach(() => { sessionStorage.clear(); });

  it('saves the width per session id and reads it back', async () => {
    const { container, unmount } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
      sessionId: 'sess-1',
    });
    const sep = container.querySelector('[role="separator"]');
    await fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(container.querySelector('.details-panel').style.width).toBe('246px');
    unmount();

    const { container: container2 } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
      sessionId: 'sess-1',
    });
    expect(container2.querySelector('.details-panel').style.width).toBe('246px');
  });

  it('starts a new search (a different session id) at the default width', () => {
    sessionStorage.setItem('woof.detailsWidth.sess-1', '400');
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
      sessionId: 'sess-2',
    });
    expect(container.querySelector('.details-panel').style.width).toBe(`${DETAILS_DEFAULT_WIDTH}px`);
  });

  it('keeps working in memory when storage throws', async () => {
    const original = window.sessionStorage;
    Object.defineProperty(window, 'sessionStorage', {
      value: {
        getItem: () => { throw new Error('denied'); },
        setItem: () => { throw new Error('denied'); },
      },
      configurable: true,
    });
    try {
      const { container } = render(PreviewPanel, {
        ...makeProps([MATCH]),
        stageWidth: 1000,
        stageHeight: 400,
        narrow: false,
        sessionId: 'sess-3',
      });
      const sep = container.querySelector('[role="separator"]');
      await fireEvent.keyDown(sep, { key: 'ArrowLeft' });
      expect(container.querySelector('.details-panel').style.width).toBe('246px');
    } finally {
      Object.defineProperty(window, 'sessionStorage', { value: original, configurable: true });
    }
  });

  it('re-clamps the remembered width to the new half-view maximum when the view narrows', () => {
    sessionStorage.setItem('woof.detailsWidth.sess-4', '500');
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 700, // half = 350 < 500
      stageHeight: 400,
      narrow: false,
      sessionId: 'sess-4',
    });
    expect(container.querySelector('.details-panel').style.width).toBe('350px');
  });
});

describe('PreviewPanel — overlay (narrow: true)', () => {
  it('shows a Details button, no docked panel or separator', () => {
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    expect(container.querySelector('.details-panel')).toBeNull();
    expect(container.querySelector('[role="separator"]')).toBeNull();
    const toggle = getByLabelText('Show details');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the overlay when the Details button is clicked, and moves focus to the close button', async () => {
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    await fireEvent.click(getByLabelText('Show details'));
    const overlay = container.querySelector('.overlay');
    expect(overlay).not.toBeNull();
    const close = getByLabelText('Close details');
    expect(close).toHaveFocus();
  });

  it('closes the overlay with the close button and moves focus back to the Details button', async () => {
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    await fireEvent.click(getByLabelText('Show details'));
    await fireEvent.click(getByLabelText('Close details'));
    expect(container.querySelector('.overlay')).toBeNull();
    expect(getByLabelText('Show details')).toHaveFocus();
  });

  it('closes the overlay on Escape, stopping propagation before it reaches another window listener', async () => {
    const outerHandler = vi.fn();
    window.addEventListener('keydown', outerHandler);
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    await fireEvent.click(getByLabelText('Show details'));
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.overlay')).toBeNull();
    expect(outerHandler).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outerHandler);
  });

  it('does not intercept Escape when the overlay is closed', async () => {
    const outerHandler = vi.fn();
    window.addEventListener('keydown', outerHandler);
    render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(outerHandler).toHaveBeenCalled();
    window.removeEventListener('keydown', outerHandler);
  });
});

describe('PreviewPanel — panel content', () => {
  function openNarrowOverlay(getByLabelText) {
    return fireEvent.click(getByLabelText('Show details'));
  }

  it('does not repeat the description (it is on the chip)', async () => {
    const match = { ...MATCH, description: 'A lovely sunset over the hills' };
    const { container, getByLabelText } = render(PreviewPanel, {
      ...makeProps([match]),
      stageWidth: 400,
      stageHeight: 400,
      narrow: true,
    });
    await openNarrowOverlay(getByLabelText);
    expect(container.querySelector('.overlay').textContent).not.toContain('A lovely sunset');
  });

  it('orders sections Information, Camera, Location', () => {
    const { container } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const headings = [...container.querySelectorAll('.details-panel h3')].map((h) => h.textContent);
    expect(headings).toEqual(['Information', 'Camera', 'Location']);
  });

  it('groups hierarchical tags by parent, ancestors muted', () => {
    const match = {
      ...MATCH,
      tags: ['Places|Europe|France|Paris', 'Family', 'Places|Europe|France|Lyon'],
    };
    const { container } = render(PreviewPanel, {
      ...makeProps([match]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const pills = [...container.querySelectorAll('.details-panel .pill')];
    expect(pills.map((p) => p.textContent)).toEqual(['Places›Europe›France›Paris·Lyon', 'Family']);
  });

  it('renders camera make/model/lens and formatted EXIF cells', () => {
    const match = {
      ...MATCH,
      make: 'Canon',
      model: 'EOS R5',
      lensModel: 'RF 24-70mm',
      aperture: 1.7999999523162842,
      focalLength: 5.539999961853027,
      focalLength35mm: 23,
    };
    const { container, getByText } = render(PreviewPanel, {
      ...makeProps([match]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText(/Canon EOS R5/)).toBeTruthy();
    expect(getByText(/RF 24-70mm/)).toBeTruthy();
    expect(getByText('ƒ/1.8')).toBeTruthy();
    // Only the 35mm equivalent is shown; the actual length is in the tooltip.
    const focal = getByText('23 mm');
    expect(focal.closest('.cell').getAttribute('title')).toBe('Actual focal length: 5.5 mm');
    expect(container.textContent).not.toContain('5.5 mm');
    expect(container.querySelector('.camera-cells')).not.toBeNull();
  });

  it('shows rating with the "Rated n out of 5" aria-label', () => {
    const match = { ...MATCH, rating: 4 };
    const { container } = render(PreviewPanel, {
      ...makeProps([match]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const stars = container.querySelector('.stars');
    expect(stars.textContent).toBe('★★★★☆');
    expect(stars.getAttribute('aria-label')).toBe('Rated 4 out of 5');
  });

  it('shows dimensions as displayed (swapped for a rotated phone portrait)', () => {
    const rotated = { ...MATCH, orientation: 6 };
    const { getByText } = render(PreviewPanel, {
      ...makeProps([rotated]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText('3000 × 4000')).toBeTruthy();
  });

  it('shows a video\'s codec and audio as pills, like a photo\'s camera cells', () => {
    const { container, getByText, queryByText } = render(PreviewPanel, {
      ...makeProps([VIDEO_MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(container.querySelector('.camera-cells')).not.toBeNull();
    const cells = [...container.querySelectorAll('.camera-cells .cell')];
    expect(cells).toHaveLength(2);
    expect(getByText('H.264').closest('.cell').querySelector('.cell-key').textContent).toBe('Codec');
    expect(getByText('Yes').closest('.cell').querySelector('.cell-key').textContent).toBe('Audio');
    expect(queryByText('ISO')).toBeNull();
  });

  it('shows the HEVC short label in the pill, the full name in its title', () => {
    const hevc = { ...VIDEO_MATCH, videoCodec: 'hevc' };
    const { getByText } = render(PreviewPanel, {
      ...makeProps([hevc]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    const codecCell = getByText('HEVC').closest('.cell');
    expect(codecCell.getAttribute('title')).toBe('H.265 / HEVC');
  });

  it('shows a cross icon and "No" accessible text when hasAudio is false', () => {
    const silent = { ...VIDEO_MATCH, hasAudio: false };
    const { getByText } = render(PreviewPanel, {
      ...makeProps([silent]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText('No')).toBeTruthy();
    const audioCell = getByText('No').closest('.cell');
    expect(audioCell.querySelector('svg')).not.toBeNull();
  });

  it('renders no audio pill when hasAudio is unknown (null)', () => {
    const unknown = { ...VIDEO_MATCH, hasAudio: null };
    const { container, queryByText } = render(PreviewPanel, {
      ...makeProps([unknown]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(queryByText('Audio')).toBeNull();
    expect(container.querySelectorAll('.camera-cells .cell')).toHaveLength(1);
  });

  it('shows the playability warning below the pills and a mark on the codec pill for an unplayable codec', () => {
    const orig = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = () => '';
    try {
      const hevc = { ...VIDEO_MATCH, videoCodec: 'hevc' };
      const { container, getByText } = render(PreviewPanel, {
        ...makeProps([hevc]),
        stageWidth: 1000,
        stageHeight: 400,
        narrow: false,
      });
      expect(container.querySelector('.codec-warn')).not.toBeNull();
      const codecCell = getByText('HEVC').closest('.cell');
      expect(codecCell.querySelector('.codec-mark')).not.toBeNull();
    } finally {
      HTMLMediaElement.prototype.canPlayType = orig;
    }
  });

  it('shows the "No camera data" empty state when a video has neither codec nor audio data', () => {
    const bare = { ...VIDEO_MATCH, videoCodec: null, hasAudio: null };
    const { getByText, container } = render(PreviewPanel, {
      ...makeProps([bare]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText('No camera data')).toBeTruthy();
    expect(container.querySelector('.camera-cells')).toBeNull();
  });

  it('shows GPS coordinates in the Location section', () => {
    const match = { ...MATCH, gps: [48.8566, 2.3522] };
    const { getByText } = render(PreviewPanel, {
      ...makeProps([match]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText(/48\.85660° N, 2\.35220° E/)).toBeTruthy();
  });

  it('shows an empty state for Location when GPS is absent', () => {
    const { getByText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText('No location data')).toBeTruthy();
  });

  it('shows an empty state for Camera when no camera data is present', () => {
    const { getByText } = render(PreviewPanel, {
      ...makeProps([MATCH]),
      stageWidth: 1000,
      stageHeight: 400,
      narrow: false,
    });
    expect(getByText('No camera data')).toBeTruthy();
  });
});

describe('PreviewPanel — video rendering', () => {
  it('renders a <video> with poster and src for a video match', () => {
    const { container } = render(PreviewPanel, makeProps([VIDEO_MATCH]));
    const video = container.querySelector('video.preview-video');
    expect(video).not.toBeNull();
    expect(video.getAttribute('src')).toContain('/video/test/');
    expect(video.getAttribute('poster')).toContain('/previews/test/');
    expect(container.querySelector('img.preview-img')).toBeNull();
  });

  it('renders a photo with <img>, not <video>', () => {
    const { container } = render(PreviewPanel, makeProps([MATCH]));
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('img.preview-img')).not.toBeNull();
  });
});

describe('PreviewPanel — crossfade / shownUrl layer', () => {
  it('adds loaded class to incoming img after onload', async () => {
    const { getByAltText } = render(PreviewPanel, makeProps([MATCH]));
    const img = getByAltText('IMG_001.jpg');
    expect(img.classList.contains('loaded')).toBe(false);
    await fireEvent.load(img);
    expect(img.classList.contains('loaded')).toBe(true);
  });

  it('keeps previous image visible as background while next image loads', async () => {
    const { getByAltText, container, rerender } = render(PreviewPanel, makeProps([MATCH, MATCH2]));
    await fireEvent.load(getByAltText('IMG_001.jpg'));

    await rerender(makeProps([MATCH, MATCH2], 1));

    // shownUrl layer shows the previous image (aria-hidden), incoming shows the new one
    const hidden = container.querySelector('img[aria-hidden="true"]');
    expect(hidden).not.toBeNull();
    expect(hidden.src).toContain('abc123');
    expect(getByAltText('IMG_002.jpg')).toBeTruthy();
  });

  it('updates background layer to the new image once it finishes loading', async () => {
    const { getByAltText, container, rerender } = render(PreviewPanel, makeProps([MATCH, MATCH2]));
    await fireEvent.load(getByAltText('IMG_001.jpg'));
    await rerender(makeProps([MATCH, MATCH2], 1));
    await fireEvent.load(getByAltText('IMG_002.jpg'));

    // shownUrl is now xyz789 — background layer updated to the newly loaded image
    const hidden = container.querySelector('img[aria-hidden="true"]');
    expect(hidden).not.toBeNull();
    expect(hidden.src).toContain('xyz789');
  });
});

describe('PreviewPanel — spinner delay', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does not show spinner immediately on first load', () => {
    const { container } = render(PreviewPanel, makeProps([MATCH]));
    expect(container.querySelector('.spinner')).toBeNull();
  });

  it('shows spinner after 300ms if image has not loaded', async () => {
    const { container } = render(PreviewPanel, makeProps([MATCH]));
    await vi.advanceTimersByTimeAsync(300);
    expect(container.querySelector('.spinner')).not.toBeNull();
  });

  it('does not show spinner if image loads before 300ms', async () => {
    const { container, getByAltText } = render(PreviewPanel, makeProps([MATCH]));
    await fireEvent.load(getByAltText('IMG_001.jpg'));
    await vi.advanceTimersByTimeAsync(300);
    expect(container.querySelector('.spinner')).toBeNull();
  });

  it('hides spinner once image loads even after 300ms', async () => {
    const { container, getByAltText } = render(PreviewPanel, makeProps([MATCH]));
    await vi.advanceTimersByTimeAsync(300);
    expect(container.querySelector('.spinner')).not.toBeNull();
    await fireEvent.load(getByAltText('IMG_001.jpg'));
    expect(container.querySelector('.spinner')).toBeNull();
  });
});

describe('PreviewPanel — playback follows active view', () => {
  afterEach(() => vi.restoreAllMocks());

  it('autoplays a video when active and pauses when the preview is left', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const { rerender } = render(PreviewPanel, {
      matches: [VIDEO_MATCH], selectedIndex: 0, onNavigate: vi.fn(), previewUrl, videoUrl, active: true,
    });
    await Promise.resolve();
    expect(play).toHaveBeenCalled();
    pause.mockClear();
    await rerender({ active: false });
    expect(pause).toHaveBeenCalled();
  });

  it('does not call play() for a photo', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    render(PreviewPanel, {
      matches: [MATCH], selectedIndex: 0, onNavigate: vi.fn(), previewUrl, videoUrl, active: true,
    });
    await Promise.resolve();
    expect(play).not.toHaveBeenCalled();
  });
});

describe('PreviewPanel — size style guard (regression)', () => {
  it('keeps the container non-empty even before match data is settled', () => {
    const { container } = render(PreviewPanel, makeProps([MATCH]));
    const stage = container.querySelector('.stage');
    expect(stage.getAttribute('style')).not.toBe('');
    expect(stage.getAttribute('style')).toMatch(/height:\s*\d/);
  });
});

describe('PreviewPanel — zoom', () => {
  // Narrow, so the photo area is the whole stage: a 4:3 photo fits as
  // 400 × 300 in 500 × 300, and its 1200 px preview zooms up to 3×. jsdom has
  // no layout: every rect is 0, so client coordinates are px from the center.
  const STAGE = { stageWidth: 500, stageHeight: 300, narrow: true };

  async function renderLoaded(matches = [MATCH], extra = {}, naturalWidth = 1200) {
    const props = makeProps(matches, 0, { ...STAGE, ...extra });
    const view = render(PreviewPanel, props);
    const load = async (name) => {
      const img = view.getByAltText(name);
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: naturalWidth });
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: naturalWidth * 0.75 });
      await fireEvent.load(img);
    };
    await load(matches[0].filename);
    const surface = view.container.querySelector('.photo-view');
    const transform = () => {
      const style = view.container.querySelector('.preview-container').style.transform;
      const found = style.match(/^translate\((.+)px, (.+)px\) scale\((.+)\)$/);
      return found
        ? { x: Number(found[1]), y: Number(found[2]), scale: Number(found[3]) }
        : { x: 0, y: 0, scale: 1 };
    };
    return { ...view, props, load, surface, transform };
  }

  function pointer(surface, type, pointerId, x, y, extra = {}) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
    });
    Object.defineProperties(event, {
      pointerId: { value: pointerId },
      pointerType: { value: extra.pointerType ?? 'mouse' },
      ...(extra.timeStamp !== undefined && { timeStamp: { value: extra.timeStamp } }),
    });
    return fireEvent(surface, event);
  }

  it('zooms with the buttons, each disabled at its limit', async () => {
    const { getByRole, transform } = await renderLoaded();
    const zoomIn = getByRole('button', { name: 'Zoom in' });
    const zoomOut = getByRole('button', { name: 'Zoom out' });
    const fit = getByRole('button', { name: 'Fit to view' });
    expect([zoomOut.disabled, fit.disabled, zoomIn.disabled]).toEqual([true, true, false]);

    await fireEvent.click(zoomIn);
    expect(transform()).toEqual({ x: 0, y: 0, scale: 1.5 });
    expect([zoomOut.disabled, fit.disabled, zoomIn.disabled]).toEqual([false, false, false]);

    await fireEvent.click(zoomIn);
    await fireEvent.click(zoomIn);
    expect(transform().scale).toBeCloseTo(3);
    expect(zoomIn.disabled).toBe(true);

    await fireEvent.click(zoomOut);
    expect(transform().scale).toBeCloseTo(2);
    await fireEvent.click(fit);
    expect(transform().scale).toBe(1);
  });

  it('never changes the stage or the photo box', async () => {
    const { container, getByRole } = await renderLoaded();
    await fireEvent.click(getByRole('button', { name: 'Zoom in' }));
    expect(container.querySelector('.stage').style.height).toBe('300px');
    const box = container.querySelector('.preview-container');
    expect([box.style.width, box.style.height]).toEqual(['400px', '300px']);
  });

  it('zooms with +, - and 0', async () => {
    const { transform } = await renderLoaded();
    await fireEvent.keyDown(window, { key: '+' });
    await fireEvent.keyDown(window, { key: '+' });
    expect(transform().scale).toBeCloseTo(2.25);
    await fireEvent.keyDown(window, { key: '-' });
    expect(transform().scale).toBeCloseTo(1.5);
    await fireEvent.keyDown(window, { key: '0' });
    expect(transform().scale).toBe(1);
  });

  it('leaves Ctrl/Cmd + and all keys while hidden alone', async () => {
    const { transform, rerender, props } = await renderLoaded();
    expect(await fireEvent.keyDown(window, { key: '+', ctrlKey: true })).toBe(true);
    expect(await fireEvent.keyDown(window, { key: '+', metaKey: true })).toBe(true);
    await rerender({ ...props, active: false });
    await fireEvent.keyDown(window, { key: '+' });
    expect(transform().scale).toBe(1);
  });

  it.each(['ctrlKey', 'metaKey'])('zooms around the pointer with %s + wheel', async (modifier) => {
    const { surface, transform } = await renderLoaded();
    const notPrevented = await fireEvent.wheel(surface, {
      deltaY: -100, clientX: 100, clientY: 50, [modifier]: true,
    });
    expect(notPrevented).toBe(false);
    const { scale, y } = transform();
    expect(scale).toBeCloseTo(Math.exp(0.25));
    expect(y).toBeCloseTo(50 * (1 - scale)); // the point at y = 50 has not moved
  });

  it('does not capture a plain wheel at Fit; pans with it while zoomed', async () => {
    const { surface, transform } = await renderLoaded();
    expect(await fireEvent.wheel(surface, { deltaY: 40 })).toBe(true);
    expect(transform().scale).toBe(1);

    await fireEvent.dblClick(surface);
    expect(await fireEvent.wheel(surface, { deltaX: 30, deltaY: 40 })).toBe(false);
    expect(transform().x).toBeCloseTo(-30);
    expect(transform().y).toBeCloseTo(-40);
  });

  it('double-click switches between Fit and the maximum, around the pointer', async () => {
    const { surface, transform } = await renderLoaded();
    await fireEvent.dblClick(surface, { clientX: 50, clientY: 20 });
    expect(transform().scale).toBe(3);
    expect(transform().x).toBeCloseTo(-100);
    expect(transform().y).toBeCloseTo(-40);
    await fireEvent.dblClick(surface, { clientX: 50, clientY: 20 });
    expect(transform().scale).toBe(1);
  });

  it('double-tap switches once, even when the browser also sends dblclick', async () => {
    const { surface, transform } = await renderLoaded();
    const touch = (type, timeStamp) => pointer(surface, type, 1, 0, 0, { pointerType: 'touch', timeStamp });
    await touch('pointerdown', 1000);
    await touch('pointerup', 1050);
    expect(transform().scale).toBe(1);
    await touch('pointerdown', 1150);
    await touch('pointerup', 1200);
    expect(transform().scale).toBe(3);
    const dblclick = new MouseEvent('dblclick', { bubbles: true });
    Object.defineProperty(dblclick, 'timeStamp', { value: 1201 });
    await fireEvent(surface, dblclick);
    expect(transform().scale).toBe(3);
  });

  it('drags the zoomed photo, and only while the pointer is down', async () => {
    const { surface, transform } = await renderLoaded();
    await pointer(surface, 'pointerdown', 1, 0, 0);
    await pointer(surface, 'pointermove', 1, 40, 10);
    expect(transform().scale).toBe(1); // nothing to drag at Fit
    await pointer(surface, 'pointerup', 1, 40, 10);

    await fireEvent.dblClick(surface);
    await pointer(surface, 'pointerdown', 1, 0, 0);
    await pointer(surface, 'pointermove', 1, 40, 10);
    await pointer(surface, 'pointerup', 1, 40, 10);
    await pointer(surface, 'pointermove', 1, 90, 90);
    expect(transform().x).toBeCloseTo(40);
    expect(transform().y).toBeCloseTo(10);
  });

  it('pinches with two fingers around their midpoint', async () => {
    const { surface, transform } = await renderLoaded();
    const touch = (type, id, x, y) => pointer(surface, type, id, x, y, { pointerType: 'touch' });
    await touch('pointerdown', 1, -50, 30);
    await touch('pointerdown', 2, 50, 30);
    await touch('pointermove', 1, -100, 30);
    await touch('pointermove', 2, 100, 30);
    expect(transform().scale).toBeCloseTo(2);
    expect(transform().y).toBeCloseTo(-30); // y = 30 stays under the fingers
  });

  it('Shift + arrows pan while zoomed; plain arrows still step the photo', async () => {
    const { surface, transform, props } = await renderLoaded([MATCH, MATCH2]);
    await fireEvent.dblClick(surface);
    await fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    await fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    expect(transform().x).toBeCloseTo(-64);
    expect(transform().y).toBeCloseTo(-64);
    expect(props.onNavigate).not.toHaveBeenCalled();
    await fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(props.onNavigate).toHaveBeenCalledWith(1);
  });

  it('Escape goes back to Fit first, and only then reaches the window', async () => {
    const { surface, transform } = await renderLoaded();
    const onEscape = vi.fn();
    window.addEventListener('keydown', onEscape);
    try {
      await fireEvent.dblClick(surface);
      await fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(transform().scale).toBe(1);
      expect(onEscape).not.toHaveBeenCalled();
      await fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onEscape).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', onEscape);
    }
  });

  it('Escape closes the overlay, then the expanded title, before the zoom', async () => {
    const long = { ...MATCH, description: 'word '.repeat(40) };
    const { container, surface, transform, getByRole } = await renderLoaded([long]);
    await fireEvent.dblClick(surface);
    await fireEvent.click(container.querySelector('.details-toggle'));
    expect(container.querySelector('.zoom-controls')).toBeNull();
    await fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(container.querySelector('.overlay')).toBeNull();
    expect(transform().scale).toBe(3);

    const chip = getByRole('button', { name: /^word/ });
    await fireEvent.click(chip);
    await fireEvent.keyDown(chip, { key: 'Escape' });
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(transform().scale).toBe(3);
    await fireEvent.keyDown(chip, { key: 'Escape' });
    expect(transform().scale).toBe(1);
  });

  it('goes back to Fit on another photo and when Preview is left', async () => {
    const { surface, transform, rerender, props, load } = await renderLoaded([MATCH, MATCH2]);
    await fireEvent.dblClick(surface);
    await rerender({ ...props, selectedIndex: 1 });
    await load('IMG_002.jpg');
    expect(transform().scale).toBe(1);

    await fireEvent.dblClick(surface);
    expect(transform().scale).toBeGreaterThan(1);
    await rerender({ ...props, selectedIndex: 1, active: false });
    await rerender({ ...props, selectedIndex: 1, active: true });
    expect(transform().scale).toBe(1);
  });

  it('re-applies the limits when the photo area is resized', async () => {
    const { surface, transform, rerender, props } = await renderLoaded();
    await fireEvent.dblClick(surface);
    await rerender({ ...props, stageWidth: 1000, stageHeight: 600 });
    expect(transform().scale).toBeCloseTo(1.5); // 1200 / 800
  });

  it('has no zoom before the photo loads, for a small image, nor for a video', async () => {
    const loading = render(PreviewPanel, makeProps([MATCH], 0, STAGE));
    expect(loading.container.querySelector('.zoom-controls')).toBeNull();
    loading.unmount();

    const small = await renderLoaded([MATCH], {}, 200);
    expect(small.container.querySelector('.zoom-controls')).toBeNull();
    expect(await fireEvent.wheel(small.surface, { deltaY: -100, ctrlKey: true })).toBe(true);
    await fireEvent.dblClick(small.surface);
    expect(small.transform().scale).toBe(1);
    small.unmount();

    const video = render(PreviewPanel, makeProps([VIDEO_MATCH], 0, STAGE));
    expect(video.container.querySelector('.zoom-controls')).toBeNull();
  });
});
