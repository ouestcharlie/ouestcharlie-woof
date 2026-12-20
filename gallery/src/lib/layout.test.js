import { describe, it, expect } from 'vitest';
import {
  chatColumns,
  fullscreenColumns,
  tileSize,
  inlineGridHeight,
  inlineGalleryHeight,
  TOOLBAR_HEIGHT,
  FOOTER_HEIGHT,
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

describe('fullscreenColumns', () => {
  it('sizes tiles from the height and rounds the column count up', () => {
    // tile = (800 - 4) / 3 = 265.33 → ceil(1282 / 267.33) = 5 columns
    expect(fullscreenColumns(1280, 800)).toBe(5);
  });

  it('keeps 3 rows within the available height', () => {
    const width = 1280;
    const height = 800;
    const tile = tileSize(width, fullscreenColumns(width, height));
    expect(3 * tile + 2 * 2).toBeLessThanOrEqual(height);
  });

  it('keeps at least 3 columns in a tall, narrow panel', () => {
    expect(fullscreenColumns(360, 1600)).toBe(3);
  });

  it('falls back to the chat-card count without a usable height', () => {
    expect(fullscreenColumns(720, 0)).toBe(6);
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
});
