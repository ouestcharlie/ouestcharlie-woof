// Pure day-grouping logic for MediaGrid's heading bands.
//
// A band sits above every rendered row (always present, so the page height
// is constant for a given row count) and is empty except where a new day
// starts: tiles never break onto a new row for a day change (bands, not row
// breaks — see the design doc), so `dayBands` only has to say which column
// of which row gets a label.

import { getLocale } from '../paraglide/runtime.js';
import * as m from '../paraglide/messages.js';

/**
 * Calendar day key from a stored `dateTaken`, as the local capture time
 * (the leading "YYYY-MM-DD" of the ISO string — no time-zone conversion).
 * @param {string | null | undefined} dateTaken
 * @returns {string | null} null when missing or unparseable
 */
function dayKey(dateTaken) {
  if (!dateTaken) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateTaken);
  return match ? match[0] : null;
}

function dayYear(key) {
  return key ? Number(key.slice(0, 4)) : null;
}

/** Local Date at noon for a "YYYY-MM-DD" key, to format without DST edge cases. */
function dateFromKey(key) {
  const [y, mo, d] = key.split('-').map(Number);
  return new Date(y, mo - 1, d, 12);
}

/**
 * Label for one day, long ("Saturday, June 14") or short ("Sat, Jun 14"),
 * with the year added when the page spans more than one year.
 * @param {string | null} key - "YYYY-MM-DD", or null for an unknown date
 * @param {boolean} long
 * @param {boolean} withYear
 * @returns {string}
 */
function dayLabel(key, long, withYear) {
  if (!key) return m.grid_unknown_date();
  const date = dateFromKey(key);
  const options = long
    ? { weekday: 'long', month: 'long', day: 'numeric' }
    : { weekday: 'short', month: 'short', day: 'numeric' };
  if (withYear) options.year = 'numeric';
  return date.toLocaleDateString(getLocale(), options);
}

// A label needs at least this many tile-widths of room for the long format
// ("Saturday, June 14"); fewer tiles fall back to the short format ("Sat,
// Jun 14"), which a single tile (112 px minimum) fits.
const LONG_FORMAT_MIN_COLS = 3;

/**
 * Day bands for one rendered page: for each row, the labels to show (a new
 * day starting in that row, or the page's first day repeated at the top of
 * the first row) with the column they start at, so MediaGrid can place a
 * label and a divider there. Pure — no DOM, no component state.
 *
 * @param {Array<{dateTaken?: string | null}>} pageMatches - this page's tiles, in display order
 * @param {number} cols - columns per row
 * @returns {Array<Array<{col: number, label: string}>>} one entry per row (possibly empty)
 */
export function dayBands(pageMatches, cols) {
  if (!(cols > 0) || !pageMatches?.length) return [];

  const keys = pageMatches.map((match) => dayKey(match.dateTaken));
  const years = new Set(keys.filter((k) => k != null).map(dayYear));
  const withYear = years.size > 1;
  const rows = Math.ceil(pageMatches.length / cols);
  const bands = Array.from({ length: rows }, () => []);

  // Width (in columns) available to each label: up to the next label's
  // column, or the row's end — used to pick long vs. short format so a
  // label never overlaps the next one.
  const changeIndices = [0];
  for (let i = 1; i < keys.length; i++) {
    if (keys[i] !== keys[i - 1]) changeIndices.push(i);
  }

  for (const index of changeIndices) {
    const row = Math.floor(index / cols);
    const col = index % cols;
    // Room until the next label on this row, or the row's end.
    const nextOnRow = changeIndices.find((n) => n > index && Math.floor(n / cols) === row);
    const roomCols = (nextOnRow !== undefined ? nextOnRow % cols : cols) - col;
    const long = roomCols >= LONG_FORMAT_MIN_COLS;
    bands[row].push({ col, label: dayLabel(keys[index], long, withYear) });
  }

  return bands;
}
