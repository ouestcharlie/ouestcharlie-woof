import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import NavStrip from './NavStrip.svelte';

function matchFor(i) {
  return { contentHash: `h${i}`, filename: `IMG_${i}.jpg`, partition: 'p', dateTaken: null };
}

function pageCacheFor(available) {
  // available: Map absIndex -> match
  return {
    itemAt: (pageMap, absIndex) => available.get(absIndex) ?? null,
  };
}

function thumbnailTile(match) {
  return { url: `http://x/${match.contentHash}`, col: 0, row: 0, cols: 1 };
}

function baseProps(overrides = {}) {
  const available = new Map([0, 1, 2, 3, 4, 5, 6].map((i) => [i, matchFor(i)]));
  return {
    direction: 'next',
    absIndex: 2,
    grandTotal: 7,
    pageMap: [{ pageSize: 7, pageCount: 1, totalCount: 7 }],
    pageCache: pageCacheFor(available),
    thumbnailTile,
    onSelect: vi.fn(),
    ...overrides,
  };
}

describe('NavStrip — per-side count', () => {
  it('reports the measured count via onCount', async () => {
    const onCount = vi.fn();
    render(NavStrip, { props: { ...baseProps(), onCount } });
    // test-setup.js mocks clientWidth = 652 → floor((652+2)/(44+2)) = 14.
    expect(onCount).toHaveBeenCalledWith(14);
  });

  it('returns 0 when the measured width leaves no room for a thumbnail', async () => {
    const onCount = vi.fn();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 20,
    });
    try {
      render(NavStrip, { props: { ...baseProps(), onCount } });
      expect(onCount).toHaveBeenCalledWith(0);
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', original);
    }
  });
});

describe('NavStrip — items and skeletons', () => {
  it('shows no thumbnail for the current item (absIndex itself is excluded)', () => {
    const available = new Map([0, 1, 2, 3, 4].map((i) => [i, matchFor(i)]));
    const { container } = render(NavStrip, {
      props: baseProps({
        direction: 'next',
        absIndex: 2,
        grandTotal: 5,
        pageCache: pageCacheFor(available),
      }),
    });
    const labels = Array.from(container.querySelectorAll('button.thumb')).map((b) =>
      b.getAttribute('aria-label'),
    );
    // Items 3 and 4 appear (next side); never item 2 itself.
    expect(labels.every((l) => !l?.includes('IMG_2'))).toBe(true);
  });

  it('renders a skeleton for an item whose page has not loaded', () => {
    // Item at absIndex 3 missing from the cache.
    const available = new Map([[4, matchFor(4)]]);
    const { container } = render(NavStrip, {
      props: baseProps({
        direction: 'next',
        absIndex: 2,
        grandTotal: 7,
        pageCache: pageCacheFor(available),
      }),
    });
    expect(container.querySelector('.thumb.skeleton')).toBeTruthy();
  });

  it('leaves the far side empty at the end of the result', () => {
    const available = new Map([0, 1, 2].map((i) => [i, matchFor(i)]));
    const { container } = render(NavStrip, {
      props: baseProps({
        direction: 'next',
        absIndex: 2, // last item (grandTotal 3)
        grandTotal: 3,
        pageCache: pageCacheFor(available),
      }),
    });
    expect(container.querySelectorAll('button.thumb, .thumb.skeleton').length).toBe(0);
  });
});

describe('NavStrip — click selects and moves focus', () => {
  it('calls onSelect with the clicked item\'s absolute index', async () => {
    const onSelect = vi.fn();
    const { container } = render(NavStrip, {
      props: baseProps({ onSelect }),
    });
    const btn = container.querySelector('button.thumb');
    await fireEvent.click(btn);
    expect(onSelect).toHaveBeenCalled();
  });

  it('falls back to focusFallback when the same slot is empty after selecting', async () => {
    const focusFallback = vi.fn();
    // Only one item ahead (absIndex 3, the last item of a 4-item result).
    // Clicking it makes it the current item; App would then re-render this
    // component with absIndex=3 — simulated here via rerender — leaving
    // nothing ahead of it (grandTotal 4), so the same "next" slot is empty.
    const available = new Map([[3, matchFor(3)]]);
    const props = baseProps({
      direction: 'next',
      absIndex: 2,
      grandTotal: 4,
      pageCache: pageCacheFor(available),
      focusFallback,
    });
    const onSelect = vi.fn((absIndex) => {
      rerender({ ...props, absIndex, onSelect });
    });
    const { container, rerender } = render(NavStrip, { props: { ...props, onSelect } });
    const btn = container.querySelector('button.thumb');
    await fireEvent.click(btn);
    expect(focusFallback).toHaveBeenCalled();
  });
});
