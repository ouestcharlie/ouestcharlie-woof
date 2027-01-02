import { describe, it, expect } from 'vitest';
import {
  chatColumns,
  gridRows,
  MAX_TILE,
  MIN_TILE,
  tileSize,
  inlineGridHeight,
  inlineGalleryHeight,
  fitBox,
  displayedAspectRatio,
  TOOLBAR_HEIGHT,
  FOOTER_HEIGHT,
  BAND_HEIGHT,
  ROWS,
  thumbsPerSide,
  clampDetailsWidth,
  photoAreaWidth,
  snapDetailsWidth,
  DETAILS_MIN_WIDTH,
  DETAILS_MAX_WIDTH,
  DETAILS_SEPARATOR_WIDTH,
  FIT_VIEW,
  maxZoom,
  clampView,
  zoomAround,
  panBy,
  viewOffset,
} from './layout.js';

describe('chatColumns', () => {
  it.each([
    [320, 3], // floor(322 / 114) = 2 → at least 3
    [600, 5],
    [720, 6],
    [1000, 8],
  ])('%i px → %i columns', (width, cols) => {
    expect(chatColumns(width)).toBe(cols);
  });

  it('never goes below 3 columns', () => {
    expect(chatColumns(0)).toBe(3);
  });
});

describe('tile size', () => {
  it('stays between MIN_TILE and MAX_TILE from 340 px to 4000 px', () => {
    for (let width = 340; width <= 4000; width++) {
      const tile = tileSize(width, chatColumns(width));
      expect(tile).toBeGreaterThanOrEqual(MIN_TILE);
      expect(tile).toBeLessThanOrEqual(MAX_TILE);
    }
  });
});

describe('gridRows', () => {
  it('fills the height with width-derived tiles', () => {
    // 1280 px → 11 columns, tile = (1280 - 20) / 11 = 114.5
    // 672 px high → floor(674 / 116.5) = 5 rows
    expect(gridRows(1280, 672)).toBe(5);
  });

  it('keeps the rows within the available height', () => {
    for (const [width, height] of [[1280, 672], [1920, 952], [800, 1100], [360, 1600]]) {
      const rows = gridRows(width, height);
      const tile = tileSize(width, chatColumns(width));
      expect(rows * tile + (rows - 1) * 2).toBeLessThanOrEqual(height);
    }
  });

  it('keeps at least 3 rows on a short screen or without a usable height', () => {
    expect(gridRows(1280, 200)).toBe(3);
    expect(gridRows(1280, 0)).toBe(3);
  });

  it('is unchanged when bandHeight is 0 (headings off)', () => {
    for (const [width, height] of [[1280, 672], [720, 400], [360, 1600]]) {
      expect(gridRows(width, height, 0)).toBe(gridRows(width, height));
    }
  });

  it('fits fewer rows in the same height once each row reserves a band', () => {
    // Same inputs as the first test above, now with the heading band added
    // to every row's footprint.
    const withoutBands = gridRows(1280, 672);
    const withBands = gridRows(1280, 672, BAND_HEIGHT);
    expect(withBands).toBeLessThan(withoutBands);
  });

  it('keeps the rows (band included) within the available height', () => {
    for (const [width, height] of [[1280, 672], [1920, 952], [800, 1100], [360, 1600]]) {
      const rows = gridRows(width, height, BAND_HEIGHT);
      const tile = tileSize(width, chatColumns(width));
      expect(rows * (tile + BAND_HEIGHT) + (rows - 1) * 2).toBeLessThanOrEqual(height);
    }
  });

  it('keeps at least ROWS rows even with a band on a short screen', () => {
    expect(gridRows(1280, 200, BAND_HEIGHT)).toBe(ROWS);
  });
});

describe('inline height', () => {
  it('stacks 3 rows of width-derived tiles and 2 gaps', () => {
    // 720 px → 6 columns, tile = (720 - 10) / 6 = 118.33 → 3 × 118.33 + 4 = 359
    expect(inlineGridHeight(720)).toBeCloseTo(359, 5);
  });

  it('adds toolbar, footer and the vertical safe-area insets, rounded', () => {
    const grid = inlineGridHeight(720);
    expect(inlineGalleryHeight(720, { top: 0, bottom: 0 }))
      .toBe(Math.round(TOOLBAR_HEIGHT + grid + FOOTER_HEIGHT));
    expect(inlineGalleryHeight(720, { top: 10, bottom: 24 }))
      .toBe(Math.round(10 + TOOLBAR_HEIGHT + grid + FOOTER_HEIGHT + 24));
    expect(inlineGalleryHeight(720, { top: 0, bottom: 0 }, BAND_HEIGHT))
      .toBe(Math.round(TOOLBAR_HEIGHT + grid + ROWS * BAND_HEIGHT + FOOTER_HEIGHT));
  });

  it('is unchanged when bandHeight is 0 (headings off)', () => {
    expect(inlineGridHeight(720, 0)).toBe(inlineGridHeight(720));
  });

  it('adds the band height to every row when headings are on', () => {
    // Same 720 px → 6 columns, tile = 118.33, as the no-headings case above,
    // now with a BAND_HEIGHT band counted above each of the 3 rows.
    const tile = 118.33333333333333;
    expect(inlineGridHeight(720, BAND_HEIGHT))
      .toBeCloseTo(ROWS * (tile + BAND_HEIGHT) + (ROWS - 1) * 2, 5);
    expect(inlineGridHeight(720, BAND_HEIGHT)).toBeGreaterThan(inlineGridHeight(720));
  });

  it('grows by exactly ROWS × BAND_HEIGHT over the no-headings height', () => {
    // The tile term is identical with and without the band (same width, same
    // ROWS, same GAP), so the whole difference is the band added ROWS times.
    for (const width of [340, 720, 1280, 4000]) {
      expect(inlineGridHeight(width, BAND_HEIGHT) - inlineGridHeight(width))
        .toBeCloseTo(ROWS * BAND_HEIGHT, 5);
    }
  });
});

describe('chat card rows', () => {
  it('fits exactly ROWS rows at every width, with and without headings', () => {
    for (let width = 320; width <= 2000; width++) {
      for (const band of [0, BAND_HEIGHT]) {
        expect(gridRows(width, inlineGridHeight(width, band), band)).toBe(ROWS);
      }
    }
  });
});

describe('fitBox', () => {
  it('fills the width when the item is wider than the stage', () => {
    expect(fitBox(600, 300, 3)).toEqual({ width: 600, height: 200 });
  });

  it('fills the height when the item is taller than the stage', () => {
    expect(fitBox(600, 300, 0.5)).toEqual({ width: 150, height: 300 });
  });

  it('treats a missing or invalid ratio as square', () => {
    expect(fitBox(600, 300, 0)).toEqual({ width: 300, height: 300 });
    expect(fitBox(600, 300, NaN)).toEqual({ width: 300, height: 300 });
  });

  it('is empty for an empty stage', () => {
    expect(fitBox(0, 300, 1.5)).toEqual({ width: 0, height: 0 });
  });
});

describe('displayedAspectRatio', () => {
  it('swaps width and height for orientations 5–8', () => {
    for (const orientation of [5, 6, 7, 8]) {
      expect(displayedAspectRatio({ width: 4000, height: 3000, orientation })).toBe(0.75);
    }
  });

  it('keeps the stored axes for other orientations or none', () => {
    expect(displayedAspectRatio({ width: 4000, height: 3000, orientation: 1 })).toBeCloseTo(4 / 3);
    expect(displayedAspectRatio({ width: 4000, height: 3000, orientation: 3 })).toBeCloseTo(4 / 3);
    expect(displayedAspectRatio({ width: 4000, height: 3000 })).toBeCloseTo(4 / 3);
  });

  it('is null when the dimensions are unknown', () => {
    expect(displayedAspectRatio(null)).toBeNull();
    expect(displayedAspectRatio({ width: 4000 })).toBeNull();
    expect(displayedAspectRatio({ height: 0, width: 0, orientation: 6 })).toBeNull();
  });
});

describe('clampDetailsWidth', () => {
  it('clamps to [DETAILS_MIN_WIDTH, min(DETAILS_MAX_WIDTH, viewWidth / 2)]', () => {
    expect(clampDetailsWidth(100, 2000)).toBe(DETAILS_MIN_WIDTH);
    expect(clampDetailsWidth(1000, 2000)).toBe(DETAILS_MAX_WIDTH);
    expect(clampDetailsWidth(1000, 700)).toBe(350);
  });

  it('leaves 0 (collapsed) as 0, never turning it back into DETAILS_MIN_WIDTH', () => {
    expect(clampDetailsWidth(0, 2000)).toBe(0);
    expect(clampDetailsWidth(-10, 2000)).toBe(0);
  });
});

describe('snapDetailsWidth', () => {
  it('holds at DETAILS_MIN_WIDTH between the collapse threshold and the minimum', () => {
    expect(snapDetailsWidth(150, 2000)).toBe(DETAILS_MIN_WIDTH);
    expect(snapDetailsWidth(101, 2000)).toBe(DETAILS_MIN_WIDTH);
  });

  it('collapses to 0 below half the minimum width', () => {
    expect(snapDetailsWidth(99, 2000)).toBe(0);
    expect(snapDetailsWidth(0, 2000)).toBe(0);
  });

  it('clamps normally at or above the minimum', () => {
    expect(snapDetailsWidth(DETAILS_MIN_WIDTH, 2000)).toBe(DETAILS_MIN_WIDTH);
    expect(snapDetailsWidth(1000, 700)).toBe(350);
  });
});

describe('photoAreaWidth', () => {
  it('is the whole stage when narrow', () => {
    expect(photoAreaWidth(1000, true, 230)).toBe(1000);
  });

  it('subtracts the panel width and the separator when docked', () => {
    expect(photoAreaWidth(1000, false, 230)).toBe(1000 - 230 - DETAILS_SEPARATOR_WIDTH);
  });

  it('subtracts only the separator when the panel is collapsed (width 0)', () => {
    expect(photoAreaWidth(1000, false, 0)).toBe(1000 - DETAILS_SEPARATOR_WIDTH);
  });
});

describe('thumbsPerSide', () => {
  it('fits as many 44px thumbnails (2px gap) as the width allows', () => {
    // floor((138 + 2) / 46) = 3
    expect(thumbsPerSide(138)).toBe(3);
  });

  it('returns 0 below one thumbnail width (narrow view)', () => {
    expect(thumbsPerSide(30)).toBe(0);
    expect(thumbsPerSide(0)).toBe(0);
  });

  it('returns exactly 1 when just enough room for one thumbnail', () => {
    expect(thumbsPerSide(44)).toBe(1);
  });

  it('never goes negative for a negative width', () => {
    expect(thumbsPerSide(-10)).toBe(0);
  });
});

describe('maxZoom', () => {
  it.each([
    ['chat card, 3:2 landscape', 484, 1440, 2.98],
    ['full screen, 3:2 landscape', 1008, 1440, 1.43],
    ['chat card, 2:3 portrait', 235, 960, 4.09],
    ['image smaller than its box', 484, 300, 1],
  ])('%s', (_label, boxWidth, naturalWidth, expected) => {
    expect(maxZoom(naturalWidth, boxWidth)).toBeCloseTo(expected, 2);
  });

  it('is 1 while the image or the box has no size', () => {
    expect(maxZoom(0, 484)).toBe(1);
    expect(maxZoom(undefined, 484)).toBe(1);
    expect(maxZoom(1440, 0)).toBe(1);
  });
});

describe('zoom and pan', () => {
  // A 3:2 photo in a wider area: at Fit it touches the top and bottom only.
  const limits = { box: { width: 480, height: 320 }, area: { width: 600, height: 320 }, max: 3 };

  /** Photo point (px from its middle, at Fit) shown at `point` of the area. */
  function photoPointAt(view, point) {
    const { x, y } = viewOffset(view, limits.box);
    return { x: (point.x - x) / view.scale, y: (point.y - y) / view.scale };
  }

  it('keeps the point under the pointer fixed, zooming in then out', () => {
    const point = { x: 60, y: -40 };
    let view = zoomAround(FIT_VIEW, 2.5, { x: 0, y: 0 }, limits);
    for (const scale of [3, 2]) {
      const before = photoPointAt(view, point);
      view = zoomAround(view, scale, point, limits);
      expect(view.scale).toBe(scale);
      expect(photoPointAt(view, point).x).toBeCloseTo(before.x);
      expect(photoPointAt(view, point).y).toBeCloseTo(before.y);
    }
  });

  it('limits the scale to [1, max], and is centered at Fit', () => {
    expect(zoomAround(FIT_VIEW, 10, { x: 0, y: 0 }, limits).scale).toBe(3);
    const corner = panBy(zoomAround(FIT_VIEW, 3, { x: 0, y: 0 }, limits), 999, 999, limits);
    const fit = zoomAround(corner, 0.2, { x: 200, y: 100 }, limits);
    expect(fit.scale).toBe(1);
    expect(fit.cx).toBeCloseTo(0);
    expect(fit.cy).toBeCloseTo(0);
  });

  it('stops panning at the photo edges', () => {
    const view = zoomAround(FIT_VIEW, 2, { x: 0, y: 0 }, limits); // 960 × 640
    const moved = viewOffset(panBy(view, 50, -30, limits), limits.box);
    expect(moved.x).toBeCloseTo(50);
    expect(moved.y).toBeCloseTo(-30);
    const edge = viewOffset(panBy(view, 9999, -9999, limits), limits.box);
    expect(edge.x).toBeCloseTo((960 - 600) / 2);
    expect(edge.y).toBeCloseTo(-(640 - 320) / 2);
  });

  it('keeps a side smaller than the area centered', () => {
    const view = zoomAround(FIT_VIEW, 1.2, { x: 0, y: 0 }, limits); // 576 × 384
    const { x, y } = viewOffset(panBy(view, 100, 100, limits), limits.box);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo((384 - 320) / 2);
  });

  it('keeps the center point when the area is resized, within the new limits', () => {
    const view = panBy(zoomAround(FIT_VIEW, 2.5, { x: 0, y: 0 }, limits), 40, 20, limits);
    const larger = { box: { width: 960, height: 640 }, area: { width: 1200, height: 640 }, max: 1.5 };
    const resized = clampView(view, larger);
    expect(resized.scale).toBe(1.5);
    expect(resized.cx).toBeCloseTo(view.cx);
    expect(resized.cy).toBeCloseTo(view.cy);
  });

  it('is Fit while the box has no size', () => {
    const empty = { box: { width: 0, height: 0 }, area: { width: 0, height: 0 }, max: 1 };
    expect(clampView({ scale: 2, cx: 0.1, cy: 0.1 }, empty)).toEqual(FIT_VIEW);
  });
});
