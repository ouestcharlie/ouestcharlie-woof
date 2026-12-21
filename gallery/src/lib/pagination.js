// Pure pagination math for MediaGrid.
//
// The server returns results in variable-size "server pages" described by a
// pageMap: one entry per contiguous run of same-sized pages, each entry
// { pageSize, pageCount, totalCount }. The grid displays fixed-size "display
// pages" of `displayPageSize` tiles (columns × rows). These helpers translate
// between the two so the grid can show a single running "page N / M" counter
// spanning every server page.
//
// Within a pageMap entry, the first `pageCount - 1` pages hold `pageSize` items
// each; the last holds the remainder (`totalCount - (pageCount-1)*pageSize`),
// which may be partial.

/**
 * Number of display pages a server page of `size` items occupies.
 * @param {number} size
 * @param {number} displayPageSize
 * @returns {number}
 */
function displayPagesFor(size, displayPageSize) {
  return Math.ceil(size / displayPageSize);
}

/**
 * Absolute (across all server pages) display-page index for the local display
 * page `localPage` within server page `serverPage`.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @param {number} serverPage - zero-based server page index
 * @param {number} localPage - zero-based display page within that server page
 * @param {number} displayPageSize - tiles per display page (> 0)
 * @returns {number}
 */
export function absolutePageFromMap(pageMap, serverPage, localPage, displayPageSize) {
  let offset = 0;
  let remaining = serverPage;
  for (const { pageSize, pageCount, totalCount } of pageMap) {
    const dpp = displayPagesFor(pageSize, displayPageSize);
    if (remaining < pageCount) return offset + remaining * dpp + localPage;
    const fullPages = pageCount - 1;
    const lastSize = totalCount - fullPages * pageSize;
    offset += fullPages * dpp + displayPagesFor(lastSize, displayPageSize);
    remaining -= pageCount;
  }
  return offset + localPage;
}

/**
 * Total number of display pages across every server page in the map.
 * Always at least 1.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @param {number} displayPageSize - tiles per display page (> 0)
 * @returns {number}
 */
export function totalDisplayPages(pageMap, displayPageSize) {
  const total = pageMap.reduce((sum, { pageSize, pageCount, totalCount }) => {
    const fullPages = pageCount - 1;
    const lastSize = totalCount - fullPages * pageSize;
    return sum + fullPages * displayPagesFor(pageSize, displayPageSize)
      + displayPagesFor(lastSize, displayPageSize);
  }, 0);
  return Math.max(1, total);
}

/**
 * Number of items in all the server pages before `serverPage`.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @param {number} serverPage - zero-based server page index
 * @returns {number}
 */
export function itemOffset(pageMap, serverPage) {
  let offset = 0;
  let remaining = serverPage;
  for (const { pageSize, pageCount, totalCount } of pageMap) {
    if (remaining < pageCount) return offset + remaining * pageSize;
    offset += totalCount;
    remaining -= pageCount;
  }
  return offset;
}

/**
 * Total number of server pages across every entry in the map.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @returns {number}
 */
export function totalServerPages(pageMap) {
  return pageMap.reduce((sum, { pageCount }) => sum + pageCount, 0);
}

/**
 * The server page and in-page index containing absolute item index `absIndex`.
 * Used by the thumbnail-strip page cache to find which server page a
 * neighbor item lives on. Built on `itemOffset`; linear in the number of
 * server pages, which stays small in practice.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @param {number} absIndex - zero-based absolute item index
 * @returns {{serverPage: number, indexInPage: number}}
 */
export function pageOf(pageMap, absIndex) {
  const totalPages = totalServerPages(pageMap);
  let serverPage = 0;
  while (serverPage < totalPages - 1 && itemOffset(pageMap, serverPage + 1) <= absIndex) {
    serverPage += 1;
  }
  return { serverPage, indexInPage: absIndex - itemOffset(pageMap, serverPage) };
}

/**
 * One-based, inclusive range of the items shown on a display page, for a
 * "first–last of total" label.
 *
 * @param {Array<{pageSize: number, pageCount: number, totalCount: number}>} pageMap
 * @param {number} serverPage - zero-based server page index
 * @param {number} localPage - zero-based display page within that server page
 * @param {number} displayPageSize - tiles per display page (> 0)
 * @param {number} loaded - number of items loaded for that server page
 * @returns {{first: number, last: number}}
 */
export function displayPageRange(pageMap, serverPage, localPage, displayPageSize, loaded) {
  const before = itemOffset(pageMap, serverPage);
  const first = before + localPage * displayPageSize + 1;
  const last = Math.min(first + displayPageSize - 1, before + loaded);
  return { first, last };
}
