import { describe, it, expect } from 'vitest';
import { dayBands } from './grouping.js';

function match(dateTaken) {
  return { dateTaken };
}

describe('dayBands', () => {
  it('labels only the first row when the whole page is one day', () => {
    const matches = Array.from({ length: 6 }, () => match('2026-06-14T10:00:00'));
    const bands = dayBands(matches, 3); // 2 rows of 3
    expect(bands).toHaveLength(2);
    expect(bands[0]).toEqual([{ col: 0, label: expect.stringContaining('June 14') }]);
    expect(bands[1]).toEqual([]);
  });

  it('labels a day change that starts a row', () => {
    const matches = [
      ...Array.from({ length: 3 }, () => match('2026-06-14T10:00:00')), // row 0
      ...Array.from({ length: 3 }, () => match('2026-06-15T10:00:00')), // row 1
    ];
    const bands = dayBands(matches, 3);
    expect(bands[0]).toEqual([{ col: 0, label: expect.stringContaining('June 14') }]);
    expect(bands[1]).toEqual([{ col: 0, label: expect.stringContaining('June 15') }]);
  });

  it('labels a day change mid-row, at its column', () => {
    const matches = [
      match('2026-06-14T10:00:00'),
      match('2026-06-14T11:00:00'),
      match('2026-06-15T09:00:00'),
      match('2026-06-15T10:00:00'),
    ];
    const bands = dayBands(matches, 4); // one row
    expect(bands[0]).toEqual([
      { col: 0, label: expect.stringContaining('Jun 14') },
      { col: 2, label: expect.stringContaining('Jun 15') },
    ]);
  });

  it('falls back to the short format when several days change within one row', () => {
    // 5 columns, a new day every tile: no label has 3+ columns of room.
    const matches = Array.from({ length: 5 }, (_, i) => match(`2026-06-${10 + i}T10:00:00`));
    const bands = dayBands(matches, 5);
    expect(bands[0]).toHaveLength(5);
    for (const entry of bands[0]) {
      // Short format: "Wed, Jun 10" has no weekday spelled out in full.
      expect(entry.label).not.toMatch(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),/);
    }
  });

  it('uses the long format when a label has 3 or more columns of room', () => {
    const matches = [
      match('2026-06-14T10:00:00'),
      match('2026-06-14T11:00:00'),
      match('2026-06-14T12:00:00'),
      match('2026-06-15T09:00:00'),
      match('2026-06-15T10:00:00'),
      match('2026-06-15T11:00:00'),
    ];
    const bands = dayBands(matches, 6); // one row, 3 cols of room each
    expect(bands[0][0].label).toMatch(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),/);
  });

  it('repeats the page-spanning day on the first row even with no change within the page', () => {
    // A day that continues from the previous page: this page only sees its
    // own matches, so the first tile's day always gets a label at row 0.
    const matches = Array.from({ length: 4 }, () => match('2026-06-14T10:00:00'));
    const bands = dayBands(matches, 4);
    expect(bands[0]).toEqual([{ col: 0, label: expect.stringContaining('June 14') }]);
  });

  it('shows "Unknown date" for missing dateTaken', () => {
    const matches = [match(null), match(undefined)];
    const bands = dayBands(matches, 2);
    expect(bands[0]).toEqual([{ col: 0, label: 'Unknown date' }]);
  });

  it('treats a day change from known to unknown as a new label', () => {
    const matches = [match('2026-06-14T10:00:00'), match(null)];
    const bands = dayBands(matches, 2);
    expect(bands[0]).toEqual([
      { col: 0, label: expect.stringContaining('Jun 14') },
      { col: 1, label: 'Unknown date' },
    ]);
  });

  it('adds the year when the page spans more than one calendar year', () => {
    const matches = [match('2025-12-31T10:00:00'), match('2026-01-01T10:00:00')];
    const bands = dayBands(matches, 2);
    expect(bands[0][0].label).toContain('2025');
    expect(bands[0][1].label).toContain('2026');
  });

  it('omits the year within a single calendar year', () => {
    const matches = [match('2026-06-14T10:00:00'), match('2026-06-15T10:00:00')];
    const bands = dayBands(matches, 2);
    expect(bands[0][0].label).not.toMatch(/2026/);
  });

  it('returns no bands for an empty page', () => {
    expect(dayBands([], 4)).toEqual([]);
  });

  it('reads day changes in display order, so a descending page gets labels too', () => {
    // Reverse-chronological display order (81b's descending sort): the
    // newest day first. dayBands must not assume ascending order — a day
    // change is simply "this tile's day differs from the one before it" in
    // whatever order the page hands it.
    const matches = [
      ...Array.from({ length: 2 }, () => match('2026-06-15T10:00:00')),
      ...Array.from({ length: 2 }, () => match('2026-06-14T10:00:00')),
    ];
    const bands = dayBands(matches, 2); // 2 rows of 2
    expect(bands[0]).toEqual([{ col: 0, label: expect.stringContaining('Jun 15') }]);
    expect(bands[1]).toEqual([{ col: 0, label: expect.stringContaining('Jun 14') }]);
  });

  it('labels every row past the first 3 (a taller stage or full screen)', () => {
    const matches = [
      ...Array.from({ length: 2 }, () => match('2026-06-14T10:00:00')), // row 0
      ...Array.from({ length: 2 }, () => match('2026-06-15T10:00:00')), // row 1
      ...Array.from({ length: 2 }, () => match('2026-06-16T10:00:00')), // row 2
      ...Array.from({ length: 2 }, () => match('2026-06-17T10:00:00')), // row 3
      ...Array.from({ length: 2 }, () => match('2026-06-18T10:00:00')), // row 4
    ];
    const bands = dayBands(matches, 2);
    expect(bands).toHaveLength(5);
    expect(bands[3]).toEqual([{ col: 0, label: expect.stringContaining('Jun 17') }]);
    expect(bands[4]).toEqual([{ col: 0, label: expect.stringContaining('Jun 18') }]);
  });
});
