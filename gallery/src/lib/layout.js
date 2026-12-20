// Pure layout math for the gallery frame: column count, tile size and the
// inline (chat card) height.
//
// The grid always shows ROWS rows of square tiles separated by GAP pixels and
// spans the whole width inside the safe area. In the chat card the tile size
// follows the width; in full screen it follows the available height, so the
// rows fill the screen and the column count follows from the width.
//
// The inline height depends on the width and on the tallest item shown in
// Preview, never on the iframe height: the host sets the iframe width and
// resizes its height to the value reported here, so a height that depended on
// the iframe height would feed back into itself.

export const ROWS = 3;
export const GAP = 2;
// Smallest tile in the chat card; the column count grows with the width.
export const MIN_TILE = 112;
export const MIN_COLUMNS = 3;
// Fixed heights of the toolbar above the grid and the pager footer below it.
export const TOOLBAR_HEIGHT = 64;
export const FOOTER_HEIGHT = 64;

/**
 * Column count in the chat card: as many tiles of at least MIN_TILE px as fit.
 * @param {number} width - grid width in px
 * @returns {number}
 */
export function chatColumns(width) {
  return Math.max(MIN_COLUMNS, Math.floor((width + GAP) / (MIN_TILE + GAP)));
}

/**
 * Column count in full screen: tiles sized so ROWS rows fit the available
 * height, then as many columns as needed to span the width. Rounding the
 * count up makes tiles a little smaller than a third of the height, so the
 * rows never overflow.
 * @param {number} width - grid width in px
 * @param {number} availableHeight - height left for the grid in px
 * @returns {number}
 */
export function fullscreenColumns(width, availableHeight) {
  const tile = (availableHeight - (ROWS - 1) * GAP) / ROWS;
  if (!(tile > 0)) return chatColumns(width);
  return Math.max(MIN_COLUMNS, Math.ceil((width + GAP) / (tile + GAP)));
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
 * Height of the ROWS grid rows in the chat card.
 * @param {number} width - grid width in px
 * @returns {number}
 */
export function inlineGridHeight(width) {
  return ROWS * tileSize(width, chatColumns(width)) + (ROWS - 1) * GAP;
}

// Preview may grow the chat card for portrait items, up to this multiple of
// the grid rows height.
export const MAX_STAGE_GROWTH = 2;

/**
 * Height of the stage (the area between toolbar and footer) in the chat card.
 * It starts at the grid rows height and grows to fit the tallest item shown
 * in Preview so far, up to MAX_STAGE_GROWTH times the rows height. The caller
 * only ever raises `tallest`, so the stage never shrinks while browsing: the
 * footer pager stays under the pointer.
 * @param {number} width - grid width in px
 * @param {number} tallest - largest height / width ratio shown so far (0: none)
 * @returns {number}
 */
export function inlineStageHeight(width, tallest = 0) {
  const rows = inlineGridHeight(width);
  const wanted = tallest > 0 ? width * tallest : 0;
  return Math.min(Math.max(rows, wanted), MAX_STAGE_GROWTH * rows);
}

// EXIF orientations that display the stored image turned by 90°, swapping
// its width and height.
const ROTATED_ORIENTATIONS = new Set([5, 6, 7, 8]);

/**
 * Displayed width ÷ height of an item, from its stored (sensor) `width` and
 * `height` and its EXIF `orientation`: a phone portrait is often stored
 * landscape with orientation 6, so orientations 5–8 swap the axes.
 * @param {{width?: number, height?: number, orientation?: number} | null | undefined} item
 * @returns {number | null} null when the dimensions are unknown
 */
export function displayedAspectRatio(item) {
  if (!(item?.width > 0 && item?.height > 0)) return null;
  return ROTATED_ORIENTATIONS.has(item.orientation)
    ? item.height / item.width
    : item.width / item.height;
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

/**
 * Height to report to the host for the gallery in the chat card: safe-area
 * top inset, toolbar, stage, footer, safe-area bottom inset. Rounded.
 * @param {number} width - grid width in px (inside the left/right insets)
 * @param {{top: number, bottom: number}} insets
 * @param {number} [tallest] - largest height / width ratio shown in Preview so far
 * @returns {number}
 */
export function inlineGalleryHeight(width, insets, tallest = 0) {
  return Math.round(
    insets.top + TOOLBAR_HEIGHT + inlineStageHeight(width, tallest) + FOOTER_HEIGHT + insets.bottom,
  );
}
