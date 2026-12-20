// Pure layout math for the gallery frame: column count, tile size and the
// inline (chat card) height.
//
// The grid always shows ROWS rows of square tiles separated by GAP pixels and
// spans the whole width inside the safe area. In the chat card the tile size
// follows the width; in full screen it follows the available height, so the
// rows fill the screen and the column count follows from the width.
//
// The inline height depends on the width only: the host sets the iframe
// width and resizes its height to the value reported here, so a height that
// depended on the iframe height would feed back into itself.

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

/**
 * Height to report to the host for the gallery in the chat card: safe-area
 * top inset, toolbar, grid rows, footer, safe-area bottom inset. Rounded.
 * @param {number} width - grid width in px (inside the left/right insets)
 * @param {{top: number, bottom: number}} insets
 * @returns {number}
 */
export function inlineGalleryHeight(width, insets) {
  return Math.round(
    insets.top + TOOLBAR_HEIGHT + inlineGridHeight(width) + FOOTER_HEIGHT + insets.bottom,
  );
}
