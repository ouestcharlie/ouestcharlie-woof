import { describe, it, expect } from 'vitest';
import {
  chatColumns,
  gridRows,
  MAX_TILE,
  MIN_TILE,
  tileSize,
  inlineGridHeight,
  inlineGalleryHeight,
  inlineStageHeight,
  fitBox,
  displayedAspectRatio,
  MAX_STAGE_GROWTH,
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

describe('inline stage height', () => {
  const rows = inlineGridHeight(720);

  it('is the grid rows height before any Preview', () => {
    expect(inlineStageHeight(720)).toBe(rows);
    expect(inlineStageHeight(720, 0)).toBe(rows);
  });

  it('stays at the rows height for items wider than the stage', () => {
    // A 3:2 landscape at 400 px (3 columns) wants 267 px, below the 400 px
    // rows: the stage does not shrink for it.
    expect(inlineStageHeight(400, 2 / 3)).toBe(inlineGridHeight(400));
  });

  it('grows to fit a portrait item', () => {
    // 4:5 portrait at 400 px wants 500 px, more than the 400 px rows.
    expect(inlineStageHeight(400, 5 / 4)).toBeCloseTo(500, 5);
  });

  it('is capped at MAX_STAGE_GROWTH times the rows height', () => {
    expect(inlineStageHeight(720, 3)).toBe(MAX_STAGE_GROWTH * rows);
  });

  it('is added to toolbar, footer and insets in the reported height', () => {
    expect(inlineGalleryHeight(400, { top: 0, bottom: 0 }, 5 / 4))
      .toBe(Math.round(TOOLBAR_HEIGHT + 500 + FOOTER_HEIGHT));
  });

  it('starts at the band-included rows height when headings are on', () => {
    expect(inlineStageHeight(720, 0, BAND_HEIGHT)).toBe(inlineGridHeight(720, BAND_HEIGHT));
    expect(inlineStageHeight(720, 0, BAND_HEIGHT)).toBeGreaterThan(inlineStageHeight(720));
  });

  it('is unchanged when bandHeight is 0 (headings off)', () => {
    expect(inlineStageHeight(720, 2, 0)).toBe(inlineStageHeight(720, 2));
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
