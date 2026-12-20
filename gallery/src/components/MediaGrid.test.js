import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import MediaGrid from './MediaGrid.svelte';

// A 720 px chat card: 6 columns × 3 rows = 18 tiles per display page.
const WIDTH = 720;
const PAGE_SIZE = 18;

function makeMatches(n) {
  return Array.from({ length: n }, (_, i) => ({
    contentHash: `hash${i}`,
    filename: `IMG_${String(i).padStart(3, '0')}.jpg`,
  }));
}

/** Single server-page map — used for local-only pagination tests. */
function makePageMap(totalCount, pageSize = 500) {
  return [{ pageSize, pageCount: Math.max(1, Math.ceil(totalCount / pageSize)), totalCount }];
}

function makeProps(overrides = {}) {
  const matches = overrides.matches ?? [];
  return {
    matches,
    loading: false,
    selectedIndex: 0,
    thumbnailTile: () => null,
    serverPage: 0,
    // Default: single server page — covers all loaded matches with no cross-server navigation.
    pageMap: makePageMap(matches.length),
    width: WIDTH,
    onSelect: vi.fn(),
    onPageSelect: vi.fn(),
    ...overrides,
  };
}

function tiles(container) {
  return container.querySelectorAll('.grid .tile');
}

describe('MediaGrid — column count', () => {
  // Exhaustive column math is in lib/layout.test.js; this checks the wiring.
  it.each([
    [320, 3],
    [600, 5],
    [720, 6],
    [1000, 8],
  ])('lays out %i px in %i columns of 3 rows', (width, cols) => {
    const { container } = render(MediaGrid, makeProps({ matches: makeMatches(40), width }));
    expect(container.querySelector('.grid').style.getPropertyValue('--cols')).toBe(String(cols));
    expect(tiles(container)).toHaveLength(cols * 3);
  });

  it('adds rows in the chat card once Preview has grown the stage', () => {
    // 720 px → 6 columns of 118.3 px; 3 rows by default, 4 in a 490 px stage.
    const grown = render(
      MediaGrid,
      makeProps({ matches: makeMatches(100), width: 720, stageHeight: 490 }),
    );
    expect(tiles(grown.container)).toHaveLength(24);
  });

  it('keeps the chat-card tile size in full screen and adds rows', () => {
    // 1280 px → 11 columns of 114.5 px; 672 px high → 5 rows (see layout.test.js).
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(100), width: 1280, stageHeight: 672 }),
    );
    expect(tiles(container)).toHaveLength(55);
    expect(container.querySelector('.grid').style.getPropertyValue('--cols')).toBe('11');
  });
});

describe('MediaGrid — page size', () => {
  it('shows fewer tiles on the last partial page', () => {
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(PAGE_SIZE + 1), selectedIndex: PAGE_SIZE }),
    );
    expect(tiles(container)).toHaveLength(1);
  });

  it('shows all tiles when total fits within one page', () => {
    const { container } = render(MediaGrid, makeProps({ matches: makeMatches(2) }));
    expect(tiles(container)).toHaveLength(2);
  });
});

describe('MediaGrid — tiles', () => {
  it('renders tiles as buttons labelled by date, with an empty sprite alt', () => {
    const tile = { url: 'http://x/t', col: 0, row: 0, cols: 8 };
    const matches = [{ contentHash: 'a', filename: 'IMG_1.jpg', dateTaken: '2026-03-12T14:32:00' }];
    const { container } = render(MediaGrid, makeProps({ matches, thumbnailTile: () => tile }));
    const btn = tiles(container)[0];
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.getAttribute('aria-label')).toMatch(/^Photo, .*2026/);
    expect(btn.querySelector('img').getAttribute('alt')).toBe('');
  });

  it('falls back to the filename for the label and title without dateTaken', () => {
    const matches = [{ contentHash: 'a', filename: 'IMG_1.jpg' }];
    const { container } = render(MediaGrid, makeProps({ matches }));
    expect(tiles(container)[0].getAttribute('aria-label')).toBe('IMG_1.jpg');
    expect(tiles(container)[0].getAttribute('title')).toBe('IMG_1.jpg');
  });

  it('shows the description and filename in the title', () => {
    const matches = [{ contentHash: 'a', filename: 'IMG_1.jpg', dateTaken: '2026-03-12T14:32:00' }];
    const { container } = render(MediaGrid, makeProps({ matches }));
    expect(tiles(container)[0].getAttribute('title')).toMatch(/^Photo, .*2026.*\nIMG_1\.jpg$/);
  });

  it('places the sprite cell with percentages of the tile width', () => {
    const { container } = render(
      MediaGrid,
      makeProps({
        matches: makeMatches(1),
        thumbnailTile: () => ({ url: 'sprite.avif', col: 2, row: 1, cols: 8 }),
      }),
    );
    const img = container.querySelector('.tile img');
    expect(img.style.width).toBe('800%');
    expect(img.style.marginLeft).toBe('-200%');
    expect(img.style.marginTop).toBe('-100%');
    // A host default must not shrink the sprite.
    expect(img.style.maxWidth).toBe('none');
    expect(img.style.maxHeight).toBe('none');
  });

  it('shows the duration on a video tile', () => {
    const matches = [{ contentHash: 'v', filename: 'MOV_1.mov', mediaType: 'video', durationSeconds: 76 }];
    const { container } = render(MediaGrid, makeProps({ matches }));
    expect(container.querySelector('.video-badge')).toHaveTextContent('1:16');
  });

  it('calls onSelect with absolute index on tile click (page 0)', async () => {
    const onSelect = vi.fn();
    const { container } = render(MediaGrid, makeProps({ matches: makeMatches(3), onSelect }));
    await fireEvent.click(tiles(container)[2]);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('calls onSelect with correct absolute index on page 1', async () => {
    const onSelect = vi.fn();
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(40), selectedIndex: PAGE_SIZE, onSelect }),
    );
    await fireEvent.click(tiles(container)[0]);
    expect(onSelect).toHaveBeenCalledWith(PAGE_SIZE);
  });
});

describe('MediaGrid — pager', () => {
  it('renders a single pager', () => {
    const { getAllByLabelText } = render(MediaGrid, makeProps({ matches: makeMatches(40) }));
    expect(getAllByLabelText('Next page')).toHaveLength(1);
    expect(getAllByLabelText('Previous page')).toHaveLength(1);
  });

  it('keeps the pager space but hides it for a single display page', () => {
    const { container } = render(MediaGrid, makeProps({ matches: makeMatches(PAGE_SIZE) }));
    const controls = container.querySelector('.pager .controls');
    expect(controls).not.toBeNull();
    expect(controls.classList.contains('hidden')).toBe(true);
    expect(controls.getAttribute('aria-hidden')).toBe('true');
  });

  it('labels the range of the first page, announced politely', () => {
    const { getByText } = render(MediaGrid, makeProps({ matches: makeMatches(260) }));
    expect(getByText('1–18 of 260')).toHaveAttribute('aria-live', 'polite');
  });

  it('labels the range across server pages', () => {
    // Server page 1 of 500-item pages, second display page: items 519–536.
    const { getByText } = render(
      MediaGrid,
      makeProps({
        matches: makeMatches(120),
        selectedIndex: PAGE_SIZE,
        serverPage: 1,
        pageMap: makePageMap(620),
      }),
    );
    expect(getByText('519–536 of 620')).toBeTruthy();
  });

  it('clips the range on the last, partial page', () => {
    const { getByText } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(20), selectedIndex: PAGE_SIZE }),
    );
    expect(getByText('19–20 of 20')).toBeTruthy();
  });

  it('disables Previous page on page 0', () => {
    const { getByLabelText } = render(MediaGrid, makeProps({ matches: makeMatches(40) }));
    expect(getByLabelText('Previous page')).toBeDisabled();
  });

  it('disables Next page on the last page', () => {
    const { getByLabelText } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(PAGE_SIZE + 1), selectedIndex: PAGE_SIZE }),
    );
    expect(getByLabelText('Next page')).toBeDisabled();
  });

  it('calls onPageSelect with first index of next page when Next clicked', async () => {
    const onPageSelect = vi.fn();
    const { getByLabelText } = render(MediaGrid, makeProps({ matches: makeMatches(40), onPageSelect }));
    await fireEvent.click(getByLabelText('Next page'));
    expect(onPageSelect).toHaveBeenCalledWith(PAGE_SIZE);
  });

  it('calls onPageSelect with first index of previous page when Previous clicked', async () => {
    const onPageSelect = vi.fn();
    const { getByLabelText } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(40), selectedIndex: PAGE_SIZE, onPageSelect }),
    );
    await fireEvent.click(getByLabelText('Previous page'));
    expect(onPageSelect).toHaveBeenCalledWith(0);
  });

  it('shows an error in place of the pager', () => {
    const { getByRole, queryByLabelText } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(40), error: 'Error loading page: boom' }),
    );
    expect(getByRole('status')).toHaveTextContent('Error loading page: boom');
    expect(queryByLabelText('Next page')).toBeNull();
  });
});

describe('MediaGrid — day headings', () => {
  function makeDatedMatches(dates) {
    return dates.map((d, i) => ({ contentHash: `h${i}`, filename: `IMG_${i}.jpg`, dateTaken: d }));
  }

  it('shows no bands when sort.by is not dateTaken', () => {
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(40), sortBy: 'rating' }),
    );
    expect(container.querySelectorAll('.band-label')).toHaveLength(0);
  });

  it('shows no bands by default (sortBy omitted)', () => {
    const { container } = render(MediaGrid, makeProps({ matches: makeMatches(40) }));
    expect(container.querySelectorAll('.band-label')).toHaveLength(0);
  });

  it('shows a band only above rows where a day starts', () => {
    const matches = makeDatedMatches(Array.from({ length: 12 }, () => '2026-06-14T10:00:00'));
    const { container } = render(MediaGrid, makeProps({ matches, sortBy: 'dateTaken' }));
    // 720 px → 6 columns × 3 rows, one day: only the first row has a band;
    // the empty bands of rows 2 and 3 collapse.
    expect(container.querySelectorAll('.grid')).toHaveLength(3);
    expect(container.querySelectorAll('.band')).toHaveLength(1);
    expect(container.querySelectorAll('.band-label')).toHaveLength(1);
  });

  it('shows a band above a later row when a new day starts in it', () => {
    // Row 1: June 14; row 2: June 14 then June 15 from its 3rd tile.
    const days = [
      ...Array.from({ length: 8 }, () => '2026-06-14T10:00:00'),
      ...Array.from({ length: 4 }, () => '2026-06-15T10:00:00'),
    ];
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeDatedMatches(days), sortBy: 'dateTaken' }),
    );
    const grids = [...container.querySelectorAll('.grid')];
    const bands = [...container.querySelectorAll('.band')];
    expect(bands).toHaveLength(2);
    // Each band sits right before the row it heads.
    expect(bands[1].nextElementSibling).toBe(grids[1]);
  });

  it('labels the column where a new day starts mid-row', () => {
    const matches = makeDatedMatches([
      '2026-06-14T10:00:00', '2026-06-14T11:00:00', '2026-06-14T12:00:00',
      '2026-06-15T09:00:00', '2026-06-15T10:00:00', '2026-06-15T11:00:00',
    ]);
    const { container } = render(MediaGrid, makeProps({ matches, sortBy: 'dateTaken' }));
    const labels = container.querySelectorAll('.band-label');
    expect(labels).toHaveLength(2);
    expect(labels[1].style.gridColumn).toMatch(/^4/);
    expect(labels[1].classList.contains('band-divider')).toBe(true);
    expect(labels[0].classList.contains('band-divider')).toBe(false);
  });

  it('still sizes the display page as cols × rows with headings on', () => {
    const matches = makeDatedMatches(Array.from({ length: 40 }, () => '2026-06-14T10:00:00'));
    const { container } = render(MediaGrid, makeProps({ matches, sortBy: 'dateTaken' }));
    expect(tiles(container)).toHaveLength(PAGE_SIZE);
  });

  it('shows no bands while loading (the days are not known yet)', () => {
    const { container } = render(
      MediaGrid,
      makeProps({ loading: true, pageMap: null, sortBy: 'dateTaken' }),
    );
    expect(container.querySelectorAll('.band')).toHaveLength(0);
    expect(container.querySelectorAll('.grid')).toHaveLength(3);
  });

  it('counts a band for every row in a taller stage, shown or not', () => {
    // 720 px → 6 columns of 118.3 px; with a 30 px band each row's footprint
    // is 148.3 + 2 px gap. A 600 px stage fits 4 rows (4 × 148.3 + 3 × 2 =
    // 599.2), not 5, whether or not the bands are shown.
    const days = Array.from({ length: 24 }, (_, i) => `2026-06-${String(10 + Math.floor(i / 6)).padStart(2, '0')}T10:00:00`);
    const { container } = render(
      MediaGrid,
      makeProps({ matches: makeDatedMatches(days), sortBy: 'dateTaken', stageHeight: 600 }),
    );
    expect(container.querySelectorAll('.grid')).toHaveLength(4);
    expect(tiles(container)).toHaveLength(24);
    // A new day at the start of every row: every row has its band.
    expect(container.querySelectorAll('.band')).toHaveLength(4);
  });

  it('follows the reversed (descending) display order after 81b reverse-sort', () => {
    // Reversing keeps sort.by = 'dateTaken' and only flips the matches'
    // order; bands must recompute from the new display order, not stick to
    // the original ascending labels.
    const matches = makeDatedMatches([
      '2026-06-15T10:00:00', '2026-06-15T11:00:00', '2026-06-15T12:00:00',
      '2026-06-14T09:00:00', '2026-06-14T10:00:00', '2026-06-14T11:00:00',
    ]);
    const { container } = render(MediaGrid, makeProps({ matches, sortBy: 'dateTaken' }));
    const labels = container.querySelectorAll('.band-label');
    expect(labels).toHaveLength(2);
    // 3 columns of room each (6 total columns): long format applies.
    expect(labels[0].textContent).toContain('June 15');
    expect(labels[1].textContent).toContain('June 14');
    expect(labels[1].style.gridColumn).toMatch(/^4/);
  });
});

describe('MediaGrid — loading state', () => {
  it('renders skeleton tiles when loading', () => {
    const { container } = render(MediaGrid, makeProps({ loading: true }));
    expect(container.querySelectorAll('.skeleton')).toHaveLength(PAGE_SIZE);
  });

  it('renders no real tiles when loading, without a pageMap yet', () => {
    const { container } = render(
      MediaGrid,
      makeProps({ loading: true, matches: makeMatches(5), pageMap: null }),
    );
    expect(container.querySelectorAll('button.tile')).toHaveLength(0);
  });

  it('shows a load error in the footer while the skeleton stays', () => {
    const { getByRole } = render(
      MediaGrid,
      makeProps({ loading: true, pageMap: null, error: 'Error: Not Found' }),
    );
    expect(getByRole('status')).toHaveTextContent('Error: Not Found');
  });
});

describe('MediaGrid — server pages', () => {
  it('Next at last local page triggers onFetchServerPage when more server pages exist', async () => {
    const onFetchServerPage = vi.fn().mockResolvedValue(true);
    const onPageSelect = vi.fn();
    const { getByLabelText } = render(
      MediaGrid,
      makeProps({
        matches: makeMatches(PAGE_SIZE),
        pageMap: makePageMap(600),
        onFetchServerPage,
        onPageSelect,
      }),
    );
    await fireEvent.click(getByLabelText('Next page'));
    expect(onFetchServerPage).toHaveBeenCalledWith(1);
    expect(onPageSelect).toHaveBeenCalledWith(0);
  });

  it('Previous at first local page selects the last item of the newly loaded page', async () => {
    // Server page 1 holds 20 items; the fetched page 0 holds 500. The selection
    // must read the new page's length, not the one before the fetch.
    const onPageSelect = vi.fn();
    const { getByLabelText, rerender } = render(
      MediaGrid,
      makeProps({
        matches: makeMatches(20),
        serverPage: 1,
        pageMap: makePageMap(520),
        onPageSelect,
        onFetchServerPage: vi.fn(async (page) => {
          await rerender({ matches: makeMatches(500), serverPage: page });
          return true;
        }),
      }),
    );
    await fireEvent.click(getByLabelText('Previous page'));
    expect(onPageSelect).toHaveBeenCalledWith(499);
  });

  it('keeps the selection when the server page fetch fails', async () => {
    const onPageSelect = vi.fn();
    const { getByLabelText } = render(
      MediaGrid,
      makeProps({
        matches: makeMatches(PAGE_SIZE),
        pageMap: makePageMap(600),
        onFetchServerPage: vi.fn().mockResolvedValue(false),
        onPageSelect,
      }),
    );
    await fireEvent.click(getByLabelText('Next page'));
    expect(onPageSelect).not.toHaveBeenCalled();
  });

  it('disables Next page on the last display page of the last server page', () => {
    const { getByLabelText } = render(
      MediaGrid,
      makeProps({ matches: makeMatches(40), selectedIndex: 36, pageMap: makePageMap(40) }),
    );
    expect(getByLabelText('Next page')).toBeDisabled();
  });

  // Exhaustive pagination arithmetic (chained sessions, partial last pages,
  // display-page-larger-than-server-page) lives in lib/pagination.test.js.
});
