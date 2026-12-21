// Pure layout math for the gallery frame: column count, tile size and the
// inline (chat card) height.
//
// The grid shows square tiles separated by GAP pixels and spans the whole
// width inside the safe area. The tile size follows the width, in the chat
// card and in full screen alike: a column is added as soon as a MIN_TILE tile
// fits, which keeps tiles between MIN_TILE and about 150 px (below MAX_TILE),
// so the 256 px thumbnails are never scaled up much. The row count fills the
// stage height, leaving the spare pixels (less than a row) below the rows: in
// the chat card that is ROWS rows, more once Preview has grown the stage for
// a portrait item; in full screen as many as fit the screen.
//
// The inline height depends on the width and on the tallest item shown in
// Preview, never on the iframe height: the host sets the iframe width and
// resizes its height to the value reported here, so a height that depended on
// the iframe height would feed back into itself.

export const ROWS = 3;
export const GAP = 2;
// Smallest tile; the column count grows with the width.
export const MIN_TILE = 112;
// Largest tile: thumbnails are 256 px, about 2 × 128 CSS px on a 2× screen.
// chatColumns never exceeds it (asserted in the tests), it is not a clamp.
export const MAX_TILE = 160;
export const MIN_COLUMNS = 3;
// Fixed heights of the toolbar above the grid and the pager footer below it.
export const TOOLBAR_HEIGHT = 64;
export const FOOTER_HEIGHT = 64;
// Height of the day-heading band counted above every row when the result is
// sorted by date taken (0 otherwise): the row count and the page size always
// reserve it, so paging never depends on the days on a page. Only rows where
// a day starts show their band; the others collapse, and the room they leave
// stays below the rows. The label sits at the band's bottom, close to the
// photos it heads, with the space above it.
export const BAND_HEIGHT = 30;

/**
 * Height of one row's footprint: the tile plus its heading band (0 when
 * headings are off). Rows stack with GAP between them, the band included —
 * so a page with headings fits fewer rows in the same height than one
 * without, in both the chat card and full screen.
 * @param {number} tile
 * @param {number} bandHeight
 * @returns {number}
 */
function rowFootprint(tile, bandHeight) {
  return tile + bandHeight;
}

/**
 * Column count: as many tiles of at least MIN_TILE px as fit, and at least
 * MIN_COLUMNS. Used in the chat card and in full screen.
 * @param {number} width - grid width in px
 * @returns {number}
 */
export function chatColumns(width) {
  return Math.max(MIN_COLUMNS, Math.floor((width + GAP) / (MIN_TILE + GAP)));
}

/**
 * Row count: as many rows of width-derived tiles as fit the stage height, and
 * at least ROWS. Full screen fills the screen; the chat card shows ROWS rows,
 * or more once Preview has grown the stage for a portrait item. When
 * `bandHeight` is given (headings on), each row's footprint includes it, so
 * fewer rows fit the same height than with headings off.
 * @param {number} width - grid width in px
 * @param {number} availableHeight - height left for the grid in px
 * @param {number} [bandHeight] - heading band height per row (0: no bands)
 * @returns {number}
 */
export function gridRows(width, availableHeight, bandHeight = 0) {
  const tile = tileSize(width, chatColumns(width));
  if (!(tile > 0) || !(availableHeight > 0)) return ROWS;
  const unit = rowFootprint(tile, bandHeight);
  return Math.max(ROWS, Math.floor((availableHeight + GAP) / (unit + GAP)));
}

/**
 * Side of a square tile when `columns` tiles span `width`.
 * @param {number} width
 * @param {number} columns
 * @returns {number}
 */
export function tileSize(width, columns) {
  return (width - (columns - 1) * GAP) / columns;
}

/**
 * Height of the ROWS grid rows in the chat card. When `bandHeight` is given
 * (headings on), it is added to every row's footprint.
 * @param {number} width - grid width in px
 * @param {number} [bandHeight] - heading band height per row (0: no bands)
 * @returns {number}
 */
export function inlineGridHeight(width, bandHeight = 0) {
  const unit = rowFootprint(tileSize(width, chatColumns(width)), bandHeight);
  return ROWS * unit + (ROWS - 1) * GAP;
}

// Preview may grow the chat card for portrait items, up to this multiple of
// the grid rows height.
export const MAX_STAGE_GROWTH = 2;

/**
 * Height of the stage (the area between toolbar and footer) in the chat card.
 * It starts at the grid rows height (band included when headings are on) and
 * grows to fit the tallest item shown in Preview so far, up to
 * MAX_STAGE_GROWTH times the rows height. The caller only ever raises
 * `tallest`, so the stage never shrinks while browsing: the footer pager
 * stays under the pointer.
 * @param {number} width - grid width in px
 * @param {number} tallest - largest height / width ratio shown so far (0: none)
 * @param {number} [bandHeight] - heading band height per row (0: no bands)
 * @returns {number}
 */
export function inlineStageHeight(width, tallest = 0, bandHeight = 0) {
  const rows = inlineGridHeight(width, bandHeight);
  const wanted = tallest > 0 ? width * tallest : 0;
  return Math.min(Math.max(rows, wanted), MAX_STAGE_GROWTH * rows);
}

// EXIF orientations that display the stored image turned by 90°, swapping
// its width and height.
const ROTATED_ORIENTATIONS = new Set([5, 6, 7, 8]);

/**
 * True when EXIF `orientation` displays the stored image turned by 90°
 * (sensor width/height swapped on screen).
 * @param {number | null | undefined} orientation
 * @returns {boolean}
 */
export function isRotated90(orientation) {
  return ROTATED_ORIENTATIONS.has(orientation);
}

/**
 * Displayed width ÷ height of an item, from its stored (sensor) `width` and
 * `height` and its EXIF `orientation`: a phone portrait is often stored
 * landscape with orientation 6, so orientations 5–8 swap the axes.
 * @param {{width?: number, height?: number, orientation?: number} | null | undefined} item
 * @returns {number | null} null when the dimensions are unknown
 */
export function displayedAspectRatio(item) {
  if (!(item?.width > 0 && item?.height > 0)) return null;
  return isRotated90(item.orientation)
    ? item.height / item.width
    : item.width / item.height;
}

// Breakpoint below which the details panel becomes a Details button + full-
// stage overlay instead of a docked side panel. The single source of truth:
// no media query duplicates it in CSS.
export const NARROW_BREAKPOINT = 600;

// Details panel width: default, clamp bounds (upper bound also capped to half
// the view width — see clampDetailsWidth).
export const DETAILS_DEFAULT_WIDTH = 230;
export const DETAILS_MIN_WIDTH = 200;
export const DETAILS_MAX_WIDTH = 560;

// Width of the drag/resize separator between the photo area and the panel.
export const DETAILS_SEPARATOR_WIDTH = 6;

// A collapsed docked panel is remembered/reported as width 0 (see
// clampDetailsWidth and photoAreaWidth) — never a width between 0 and
// DETAILS_MIN_WIDTH, so the panel only ever shows fully open or fully
// collapsed, like the macOS Finder sidebar.
export const DETAILS_COLLAPSED_WIDTH = 0;

// Dragging the splitter past DETAILS_MIN_WIDTH holds the panel there until
// the pointer has moved this much further past it, then it collapses to 0.
export const DETAILS_COLLAPSE_THRESHOLD = DETAILS_MIN_WIDTH / 2;

/**
 * Clamp a details panel width to [DETAILS_MIN_WIDTH, min(DETAILS_MAX_WIDTH,
 * viewWidth / 2)], so the panel never takes more than half the view. 0
 * (collapsed) is left as 0 — it is never turned back into DETAILS_MIN_WIDTH
 * by clamping.
 * @param {number} width
 * @param {number} viewWidth
 * @returns {number}
 */
export function clampDetailsWidth(width, viewWidth) {
  if (width <= 0) return DETAILS_COLLAPSED_WIDTH;
  const max = Math.min(DETAILS_MAX_WIDTH, viewWidth / 2);
  return Math.max(DETAILS_MIN_WIDTH, Math.min(width, max));
}

/**
 * Width that a dragged/keyboard-stepped panel settles to for a given
 * "requested" width, implementing the drag-to-collapse snap: between
 * DETAILS_MIN_WIDTH and DETAILS_COLLAPSE_THRESHOLD it holds at
 * DETAILS_MIN_WIDTH, below that it collapses to 0; a requested width at or
 * above DETAILS_MIN_WIDTH otherwise clamps normally.
 * @param {number} width - requested width, before clamping
 * @param {number} viewWidth
 * @returns {number}
 */
export function snapDetailsWidth(width, viewWidth) {
  if (width < DETAILS_COLLAPSE_THRESHOLD) return DETAILS_COLLAPSED_WIDTH;
  if (width < DETAILS_MIN_WIDTH) return DETAILS_MIN_WIDTH;
  return clampDetailsWidth(width, viewWidth);
}

/**
 * Width left for the photo area: the whole stage when narrow (overlay mode,
 * no docked panel), stage width minus the panel and separator when docked. A
 * collapsed panel (width 0) counts as width 0 — the photo area gets the
 * whole stage minus just the separator. Computed, never measured, so the
 * photo narrows/widens as the panel is resized or collapsed without an extra
 * layout pass.
 * @param {number} stageWidth
 * @param {boolean} narrow
 * @param {number} panelWidth
 * @returns {number}
 */
export function photoAreaWidth(stageWidth, narrow, panelWidth) {
  if (narrow) return stageWidth;
  return Math.max(0, stageWidth - panelWidth - DETAILS_SEPARATOR_WIDTH);
}

/**
 * Largest box of the given aspect ratio that fits the stage, in px.
 * @param {number} stageWidth
 * @param {number} stageHeight
 * @param {number} ratio - width / height (non-positive or invalid: square)
 * @returns {{width: number, height: number}}
 */
export function fitBox(stageWidth, stageHeight, ratio) {
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : 1;
  const width = Math.max(0, Math.min(stageWidth, stageHeight * r));
  return { width, height: width / r };
}

// Preview's navigation strip: square thumbnails flanking the footer pager,
// the height of its 44px buttons (10px above/below in the 64px footer), 2px
// gap — same proportions as the grid tiles (GAP).
export const STRIP_THUMB = 44;
export const STRIP_GAP = 2;

/**
 * Number of strip thumbnails that fit one side, from that side's measured
 * width (may be 0 in the narrow view). `floor((sideWidth + GAP) / (THUMB + GAP))`.
 * @param {number} sideWidth
 * @returns {number}
 */
export function thumbsPerSide(sideWidth) {
  return Math.max(0, Math.floor((sideWidth + STRIP_GAP) / (STRIP_THUMB + STRIP_GAP)));
}

/**
 * Height to report to the host for the gallery in the chat card: safe-area
 * top inset, toolbar, stage, footer, safe-area bottom inset. Rounded.
 * @param {number} width - grid width in px (inside the left/right insets)
 * @param {{top: number, bottom: number}} insets
 * @param {number} [tallest] - largest height / width ratio shown in Preview so far
 * @param {number} [bandHeight] - heading band height per row (0: no bands)
 * @returns {number}
 */
export function inlineGalleryHeight(width, insets, tallest = 0, bandHeight = 0) {
  return Math.round(
    insets.top + TOOLBAR_HEIGHT + inlineStageHeight(width, tallest, bandHeight)
      + FOOTER_HEIGHT + insets.bottom,
  );
}
