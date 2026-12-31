<script>
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import * as m from '../paraglide/messages.js';
  import {
    formatDate,
    formatDimensions,
    formatCamera,
    formatAperture,
    formatExposure,
    formatFocal,
    formatFocalActual,
    formatDuration,
    codecLabel,
    codecShortLabel,
    codecUnplayable,
    formatGps,
    truncate,
    groupTagPaths,
  } from '../lib/format.js';
  import { itemOffset } from '../lib/pagination.js';
  import NavStrip from './NavStrip.svelte';
  import {
    fitBox,
    displayedAspectRatio,
    photoAreaWidth,
    clampDetailsWidth,
    snapDetailsWidth,
    DETAILS_DEFAULT_WIDTH,
    DETAILS_MIN_WIDTH,
    DETAILS_MAX_WIDTH,
    FIT_VIEW,
    ZOOM_STEP,
    maxZoom,
    clampView,
    zoomAround,
    panBy,
    viewOffset,
  } from '../lib/layout.js';
  import Pager from './Pager.svelte';

  /**
   * @type {{
   *   matches: any[],
   *   selectedIndex: number,
   *   onNavigate: (index: number) => void,
   *   previewUrl: (match: any) => string | null,
   *   videoUrl?: (match: any) => string | null,
   *   active?: boolean,
   *   stageWidth?: number,
   *   stageHeight?: number,
   *   narrow?: boolean,
   *   sessionId?: string | null,
   *   serverPage?: number,
   *   pageMap?: Array<{pageSize: number, pageCount: number, totalCount: number}> | null,
   *   onFetchServerPage?: ((page: number) => Promise<boolean | void>) | null,
   *   error?: string | null,
   *   pageCache?: { itemAt: (pageMap: any, i: number) => any | null } | null,
   *   pageCacheVersion?: number,
   *   thumbnailTile?: ((match: any) => {url: string, col: number, row: number, cols: number} | null) | null,
   *   onSelectAbsolute?: ((absIndex: number) => void) | null,
   *   onThumbsPerSide?: (count: number) => void,
   * }}
   */
  let {
    matches,
    selectedIndex,
    onNavigate,
    previewUrl,
    videoUrl = () => null,
    active = true,
    stageWidth = 0,
    stageHeight = 0,
    narrow = false,
    sessionId = null,
    serverPage = 0,
    pageMap = null,
    onFetchServerPage = null,
    error = null,
    pageCache = null,
    pageCacheVersion = 0,
    thumbnailTile = null,
    onSelectAbsolute = null,
    onThumbsPerSide = () => {},
  } = $props();

  let pagerEl = $state(null);
  // The strip needs its own per-side thumbnail count from both sides (they
  // may briefly disagree mid-resize); App's prefetch uses the larger one so
  // it never under-fetches.
  let prevCount = $state(0);
  let nextCount = $state(0);
  $effect(() => {
    onThumbsPerSide(Math.max(prevCount, nextCount));
  });

  let match = $derived(matches[selectedIndex]);
  let isVideo = $derived(match?.mediaType === 'video');
  // Cover-frame JPEG — the crossfade image for photos, the <video> poster for videos.
  let jpegUrl = $derived(previewUrl(match));
  let videoSrc = $derived(isVideo ? videoUrl(match) : null);

  // Ref to the active <video>, so navigating away can pause it.
  let videoEl = $state(null);

  // --- Details panel: docked at >= 600px, a full-stage overlay below. ---
  // Narrow mode: the overlay is collapsed by default, toggled by the Details
  // button. Docked mode: the panel is always visible, resizable.
  let overlayOpen = $state(false);
  let detailsButtonEl = $state(null);
  let overlayCloseEl = $state(null);

  function storageKey() {
    return sessionId ? `woof.detailsWidth.${sessionId}` : null;
  }

  // Read the remembered panel width for this session. The MCP iframe may
  // refuse storage access (e.g. partitioned/third-party storage): keep the
  // width in memory only when that happens.
  function loadPanelWidth() {
    const key = storageKey();
    if (!key) return DETAILS_DEFAULT_WIDTH;
    try {
      const raw = sessionStorage.getItem(key);
      const n = raw != null ? Number(raw) : NaN;
      return Number.isFinite(n) ? n : DETAILS_DEFAULT_WIDTH;
    } catch {
      return DETAILS_DEFAULT_WIDTH;
    }
  }

  function savePanelWidth(width) {
    const key = storageKey();
    if (!key) return;
    try {
      sessionStorage.setItem(key, String(Math.round(width)));
    } catch {
      // Storage refused — the width stays in memory for this session only.
    }
  }

  // Initial value only — deliberately not reactive: re-clamping on later
  // width/session changes is handled by the $effects below.
  let panelWidth = $state(
    untrack(() => clampDetailsWidth(loadPanelWidth(), stageWidth || DETAILS_DEFAULT_WIDTH * 2)),
  );
  let lastSessionId = untrack(() => sessionId);

  // A new search (new session id) starts the panel at the default width.
  // Re-clamp whenever the view width changes, so the panel never ends up
  // past half the view after a resize.
  $effect(() => {
    if (sessionId !== lastSessionId) {
      lastSessionId = sessionId;
      panelWidth = clampDetailsWidth(loadPanelWidth(), stageWidth || DETAILS_DEFAULT_WIDTH * 2);
    }
  });
  $effect(() => {
    const clamped = clampDetailsWidth(panelWidth, stageWidth);
    if (clamped !== panelWidth) panelWidth = clamped;
  });

  function setPanelWidth(width) {
    panelWidth = clampDetailsWidth(width, stageWidth);
    savePanelWidth(panelWidth);
  }

  // Width the panel had before it was last collapsed, for reopening (Enter,
  // double-click, or dragging back past the collapse threshold). Starts at
  // the default: a panel that has never been collapsed this session reopens
  // there if somehow asked to.
  let lastOpenWidth = $state(DETAILS_DEFAULT_WIDTH);

  function collapsePanel() {
    if (panelWidth > 0) lastOpenWidth = panelWidth;
    setPanelWidth(0);
  }

  // Enter and double-click: reopen at the width the panel had before
  // collapsing (unlike ArrowLeft, which always reopens at DETAILS_MIN_WIDTH).
  function toggleCollapsed() {
    if (panelWidth === 0) setPanelWidth(lastOpenWidth);
    else collapsePanel();
  }

  const ARROW_STEP = 16;
  function onSeparatorKeydown(e) {
    if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed(); return; }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (panelWidth === 0) setPanelWidth(DETAILS_MIN_WIDTH);
      else setPanelWidth(panelWidth + ARROW_STEP);
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (panelWidth === DETAILS_MIN_WIDTH) collapsePanel();
      else setPanelWidth(panelWidth - ARROW_STEP);
    }
  }

  // Drag-resize: pointer capture so the drag survives leaving the handle.
  // Dragging right past DETAILS_MIN_WIDTH holds the panel there until past
  // half of it further, then it collapses to 0 (snapDetailsWidth) — no width
  // between 0 and DETAILS_MIN_WIDTH is ever shown.
  let dragStartX = 0;
  let dragStartWidth = 0;
  function onSeparatorPointerDown(e) {
    dragStartX = e.clientX;
    dragStartWidth = panelWidth;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }
  function onSeparatorPointerMove(e) {
    if (e.buttons === 0) return;
    // The panel sits right of the separator: dragging left (negative dx)
    // widens it.
    const requested = dragStartWidth - (e.clientX - dragStartX);
    const snapped = snapDetailsWidth(requested, stageWidth);
    if (snapped === 0 && panelWidth > 0) lastOpenWidth = panelWidth;
    setPanelWidth(snapped);
  }
  function onSeparatorPointerUp(e) {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  }

  function openOverlay() {
    overlayOpen = true;
    tick().then(() => overlayCloseEl?.focus());
  }
  function closeOverlay() {
    overlayOpen = false;
    tick().then(() => detailsButtonEl?.focus());
  }

  // Capture phase on window: fires before App's own (bubble-phase) Escape
  // handler, so the first Escape only closes the overlay and never reaches
  // the full-screen exit. Same for a zoomed photo, which goes back to Fit —
  // after the expanded caption title, which handles its own Escape.
  function onWindowKeydownCapture(e) {
    if (e.key !== 'Escape') return;
    if (overlayOpen) {
      e.stopPropagation();
      closeOverlay();
    } else if (active && zoomed && !(chipExpanded && e.target === chipEl)) {
      e.stopPropagation();
      zoomToFit();
    }
  }

  let photoWidth = $derived(photoAreaWidth(stageWidth, narrow, panelWidth));
  let detailsMaxWidth = $derived(Math.min(DETAILS_MAX_WIDTH, stageWidth / 2));

  // shownUrl: the last fully-loaded URL, kept visible while the next image loads.
  // jpegUrl becomes shownUrl only once the img fires onload, avoiding flicker.
  let shownUrl = $state(null);
  // Displayed width ÷ height of the image in shownUrl, from its decoded size.
  let shownRatio = $state(null);
  // Decoded width of the image in shownUrl: the pixels available to zoom.
  let shownNaturalWidth = $state(0);
  let previewLoaded = $state(false);
  // showSpinner is delayed so it only appears if loading takes more than ~300ms.
  let showSpinner = $state(false);
  let spinnerTimer = null;
  $effect(() => {
    jpegUrl;
    previewLoaded = false;
    showSpinner = false;
    clearTimeout(spinnerTimer);
    spinnerTimer = setTimeout(() => { if (!previewLoaded) showSpinner = true; }, 300);
  });

  // Displayed width ÷ height of the video, from its decoded size (the browser
  // applies the container's rotation); null until its metadata has loaded.
  let videoRatio = $state(null);
  $effect(() => {
    videoSrc; // re-run when navigating between videos
    videoRatio = null;
  });

  /** Width ÷ height of a decoded image or video, or null when not known. */
  function decodedRatio(w, h) {
    return w > 0 && h > 0 ? w / h : null;
  }

  function onImageLoad(e) {
    previewLoaded = true;
    showSpinner = false;
    shownUrl = jpegUrl;
    shownRatio = decodedRatio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
    shownNaturalWidth = e.currentTarget.naturalWidth;
  }

  function onVideoMetadata(e) {
    videoRatio = decodedRatio(e.currentTarget.videoWidth, e.currentTarget.videoHeight);
  }

  // The stage (viewer) has an explicit px size from App, whatever the item:
  // the footer pager does not move when stepping between items of different
  // shapes. The item box is the largest of its aspect ratio that fits.
  //
  // The ratio is the one of what is on screen: the decoded image (or video)
  // once loaded, so the box, and the caption chip at its top, always match the
  // picture even when the item's width/height metadata is stale (e.g. EXIF
  // size tags not updated after a crop). The metadata is the first guess,
  // before anything is decoded. While the next photo loads, the previous one
  // stays on screen and so does its box; both switch when the new one fades in.
  let metadataRatio = $derived(displayedAspectRatio(match) ?? 1);
  let aspectRatio = $derived(
    (isVideo ? videoRatio : shownUrl ? shownRatio : null) ?? metadataRatio,
  );
  // Width comes from the computed photo area (narrows/widens with the docked
  // panel); height is the stage's explicit px height, unaffected by the panel.
  let box = $derived(fitBox(photoWidth, stageHeight, aspectRatio));

  // --- Zoom and pan (photos only; the math is in lib/layout.js). ---
  // `requestedView` is what the user asked for; `zoomView` is that view within
  // the limits of the current photo and photo area. Resizing the area only
  // changes the limits, so the center point is kept. Zoom waits for the photo
  // to load: until then the previous one is still on screen.
  let requestedView = $state.raw(FIT_VIEW);
  let zoomLimits = $derived({
    box,
    area: { width: photoWidth, height: stageHeight },
    max: isVideo || !previewLoaded ? 1 : maxZoom(shownNaturalWidth, box.width),
  });
  let zoomView = $derived(clampView(requestedView, zoomLimits));
  // Tolerances: a limit reached through floating-point steps, or a zoom range
  // too small to see, both count as "at the limit".
  let zoomable = $derived(zoomLimits.max > 1.01);
  let zoomed = $derived(zoomView.scale > 1.001);
  let atMaxZoom = $derived(zoomView.scale > zoomLimits.max - 0.001);
  let zoomTransform = $derived.by(() => {
    if (!zoomed) return '';
    const { x, y } = viewOffset(zoomView, box);
    return `transform: translate(${x}px, ${y}px) scale(${zoomView.scale})`;
  });
  // Steps are animated; wheel, pinch and drag follow the hand directly.
  let zoomAnimated = $state(false);
  let photoViewEl = $state(null);

  // Another photo, or leaving Preview: back to Fit. Derived to a string, so
  // compared by value: the same photo in a refreshed `matches` keeps its zoom.
  let zoomSubject = $derived(
    [active, match?.library, match?.partition, match?.filename, match?.contentHash].join('\n'),
  );
  $effect(() => {
    void zoomSubject;
    requestedView = FIT_VIEW;
    zoomAnimated = false;
  });

  const CENTER = { x: 0, y: 0 };

  function zoomTo(scale, point = CENTER, animated = true) {
    zoomAnimated = animated;
    requestedView = zoomAround(zoomView, scale, point, zoomLimits);
  }
  function zoomIn() { zoomTo(zoomView.scale * ZOOM_STEP); }
  function zoomOut() { zoomTo(zoomView.scale / ZOOM_STEP); }
  function zoomToFit() { zoomTo(1); }
  function toggleZoom(point) { zoomTo(zoomed ? 1 : zoomLimits.max, point); }

  function pan(dx, dy, animated = false) {
    zoomAnimated = animated;
    requestedView = panBy(zoomView, dx, dy, zoomLimits);
  }

  /** Pointer position in px from the center of the photo area. */
  function pointFromCenter(e) {
    const rect = photoViewEl.getBoundingClientRect();
    return {
      x: e.clientX - rect.left - rect.width / 2,
      y: e.clientY - rect.top - rect.height / 2,
    };
  }

  // Wheel deltas come in px, lines or pages (WheelEvent.deltaMode).
  const WHEEL_LINE = 16;
  // A trackpad pinch sends many small deltas, a mouse wheel one of about 100
  // per notch: capped, so that a notch stays a moderate step.
  const WHEEL_ZOOM_MAX_DELTA = 25;
  const WHEEL_ZOOM_RATE = 0.01;

  // Browsers send a trackpad pinch as a wheel event with ctrlKey. A plain wheel
  // at Fit is left alone: it scrolls the conversation around the chat card.
  function onPhotoWheel(e) {
    if (!zoomable) return;
    const unit = e.deltaMode === 1 ? WHEEL_LINE : e.deltaMode === 2 ? stageHeight : 1;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = Math.max(
        -WHEEL_ZOOM_MAX_DELTA, Math.min(WHEEL_ZOOM_MAX_DELTA, e.deltaY * unit),
      );
      zoomTo(zoomView.scale * Math.exp(-delta * WHEEL_ZOOM_RATE), pointFromCenter(e), false);
    } else if (zoomed) {
      e.preventDefault();
      pan(-e.deltaX * unit, -e.deltaY * unit);
    }
  }

  // Pointers down on the photo, by id: one drags, two pinch.
  const pointers = new Map(); // eslint-disable-line svelte/prefer-svelte-reactivity -- not rendered
  let dragging = $state(false);

  // Double-tap: touch browsers do not all send dblclick.
  const TAP_MAX_MS = 300;
  const TAP_MAX_MOVE = 10;
  const DOUBLE_TAP_MAX_DISTANCE = 30;
  let tapStart = null; // {x, y, time} while a single finger may still be a tap
  let lastTap = null;
  let lastDoubleTapTime = -Infinity;

  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  function onPhotoPointerDown(e) {
    if (!zoomable || e.button !== 0) return;
    const point = pointFromCenter(e);
    pointers.set(e.pointerId, point);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragging = true;
    tapStart = e.pointerType === 'touch' && pointers.size === 1
      ? { ...point, time: e.timeStamp }
      : null;
  }

  function onPhotoPointerMove(e) {
    const previous = pointers.get(e.pointerId);
    if (!previous) return;
    const point = pointFromCenter(e);
    const [first, second] = pointers.keys();
    if (pointers.size === 1) {
      if (zoomed) pan(point.x - previous.x, point.y - previous.y);
    } else if (e.pointerId === first || e.pointerId === second) {
      const other = pointers.get(e.pointerId === first ? second : first);
      const from = middle(previous, other);
      const to = middle(point, other);
      const spread = distance(previous, other);
      if (spread > 0) {
        zoomTo(zoomView.scale * (distance(point, other) / spread), from, false);
        pan(to.x - from.x, to.y - from.y);
      }
    }
    pointers.set(e.pointerId, point);
  }

  function onPhotoPointerEnd(e) {
    if (!pointers.delete(e.pointerId)) return;
    dragging = pointers.size > 0;
    const start = tapStart;
    tapStart = null;
    if (e.type !== 'pointerup' || !start) return;
    const point = pointFromCenter(e);
    if (e.timeStamp - start.time > TAP_MAX_MS || distance(point, start) > TAP_MAX_MOVE) {
      lastTap = null;
      return;
    }
    if (
      lastTap && e.timeStamp - lastTap.time <= TAP_MAX_MS
      && distance(point, lastTap) <= DOUBLE_TAP_MAX_DISTANCE
    ) {
      lastTap = null;
      lastDoubleTapTime = e.timeStamp;
      toggleZoom(point);
    } else {
      lastTap = { ...point, time: e.timeStamp };
    }
  }

  function onPhotoDblClick(e) {
    // Already handled as a double-tap, in a browser that sends both.
    if (!zoomable || e.timeStamp - lastDoubleTapTime < 500) return;
    toggleZoom(pointFromCenter(e));
  }

  // At Fit one finger still scrolls the conversation (touch-action), but two
  // must pinch the photo, not scroll. Not an ontouchmove attribute: Svelte
  // registers those as passive, which cannot prevent the scroll.
  function preventPinchScroll(node) {
    const onTouchMove = (e) => {
      if (zoomable && e.touches.length > 1 && e.cancelable) e.preventDefault();
    };
    node.addEventListener('touchmove', onTouchMove, { passive: false });
    return { destroy: () => node.removeEventListener('touchmove', onTouchMove) };
  }

  const PAN_KEY_STEP = 64;
  // Pan direction of the view: the photo moves the other way.
  const PAN_KEYS = {
    ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
  };

  /** Zoom and pan keys. True when the key was handled. */
  function onZoomKeydown(e) {
    // Ctrl/Cmd +, - and 0 stay the browser's (or the host's) own zoom.
    if (!zoomable || overlayOpen || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === '+' || e.key === '=') zoomIn(); // "=": the + key without Shift
    else if (e.key === '-') zoomOut();
    else if (e.key === '0') zoomToFit();
    else if (e.shiftKey && zoomed && PAN_KEYS[e.key]) {
      const [dx, dy] = PAN_KEYS[e.key];
      pan(dx * PAN_KEY_STEP, dy * PAN_KEY_STEP, true);
    } else return false;
    e.preventDefault();
    return true;
  }

  // Stepping crosses server pages: past the last item of a loaded page, Next
  // fetches the following page; before its first item, Previous fetches the
  // page before. Without a pageMap only the loaded page is reachable.
  let serverPageTotal = $derived(pageMap ? pageMap.reduce((s, e) => s + e.pageCount, 0) : 1);
  let grandTotal = $derived(pageMap ? pageMap.reduce((s, e) => s + e.totalCount, 0) : matches.length);
  let position = $derived((pageMap ? itemOffset(pageMap, serverPage) : 0) + selectedIndex + 1);
  let canFetch = $derived(!!onFetchServerPage);

  let hasPrev = $derived(selectedIndex > 0 || (canFetch && serverPage > 0));
  let hasNext = $derived(
    selectedIndex < matches.length - 1 || (canFetch && serverPage < serverPageTotal - 1),
  );

  // Pause any playing video before leaving it, otherwise audio keeps playing
  // off-screen after navigation.
  function pauseVideo() { videoEl?.pause(); }

  // The panel stays mounted while hidden: stop playback when the preview is left,
  // and start it when a video is shown (blocked autoplay just leaves poster + controls).
  $effect(() => {
    videoSrc; // re-run when navigating between videos
    if (!videoEl) return;
    if (active) videoEl.play()?.catch(() => {});
    else videoEl.pause();
  });

  async function prev() {
    if (!hasPrev) return;
    pauseVideo();
    if (selectedIndex > 0) {
      onNavigate(selectedIndex - 1);
    } else {
      if ((await onFetchServerPage(serverPage - 1)) === false) return;
      // Reads the newly loaded page's length.
      onNavigate(matches.length - 1);
    }
  }

  async function next() {
    if (!hasNext) return;
    pauseVideo();
    if (selectedIndex < matches.length - 1) {
      onNavigate(selectedIndex + 1);
    } else {
      if ((await onFetchServerPage(serverPage + 1)) === false) return;
      onNavigate(0);
    }
  }

  // The panel is kept mounted while hidden (to preserve image load state), so
  // ignore arrow keys unless the preview is the active view — otherwise grid
  // browsing would silently advance the selection in the background.
  // A key already handled by a focused control (the details splitter resizes
  // with the arrows and calls preventDefault) does not also step the photo.
  function onKeydown(e) {
    if (!active || e.defaultPrevented) return;
    if (onZoomKeydown(e)) return;
    if (e.key === 'ArrowLeft')  { e.preventDefault(); prev(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
  }

  // Caption chip: title only — the description, truncated, or the date when
  // there is no description. (The old caption scrim showed tags/filename/date
  // too; those moved into the details panel.)
  // A title cut short (past CHIP_MAX, or by the CSS ellipsis at the photo
  // area's width) makes the chip a button: a click shows the whole
  // description, wrapped within the photo area; a second click, Escape or
  // another item collapses it.
  const CHIP_MAX = 80;
  let description = $derived(match?.description || null);
  let chipExpanded = $state(false);
  let chipEl = $state(null);
  let chipOverflows = $state(false);
  let chipText = $derived(
    chipExpanded && description
      ? description
      : (truncate(description, CHIP_MAX) ?? formatDate(match?.dateTaken)),
  );
  let chipExpandable = $derived(
    !!description && (chipExpanded || description.length > CHIP_MAX || chipOverflows),
  );

  // Another item: start collapsed.
  $effect(() => {
    void match;
    chipExpanded = false;
  });

  // Is the collapsed text cut by the CSS ellipsis? Measured after layout,
  // again whenever the text or the photo area's width changes.
  $effect(() => {
    void chipText;
    void photoWidth;
    void narrow;
    if (!chipEl || chipExpanded) return;
    const el = chipEl;
    tick().then(() => {
      chipOverflows = el.scrollWidth > el.clientWidth;
    });
  });

  function toggleChip() {
    chipExpanded = !chipExpanded;
  }

  // Escape on the expanded chip only collapses it: it never reaches App's
  // full-screen exit (window, bubble phase).
  function onChipKeydown(e) {
    if (e.key === 'Escape' && chipExpanded) {
      e.stopPropagation();
      chipExpanded = false;
    }
  }

  // Tags: the details panel shows the whole hierarchy grouped by parent.
  let tagGroups = $derived(groupTagPaths(match?.tags));
  let cameraLine = $derived(formatCamera(match));
  let gpsLine = $derived(formatGps(match?.gps));
  let durationLine = $derived(isVideo ? formatDuration(match?.durationSeconds) : null);
  let codecName = $derived(isVideo ? codecShortLabel(match?.videoCodec) : null);
  let codecFullName = $derived(isVideo ? codecLabel(match?.videoCodec) : null);
  let codecWarn = $derived(isVideo && codecUnplayable(match?.videoCodec));
  let noCameraData = $derived(
    isVideo
      ? !codecName && match?.hasAudio == null
      : !cameraLine && !match?.lensModel && match?.isoSpeed == null
        && match?.aperture == null && match?.exposureTime == null && match?.focalLength == null,
  );

  onMount(() => {
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('keydown', onWindowKeydownCapture, true);
  });
  onDestroy(() => {
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('keydown', onWindowKeydownCapture, true);
    pauseVideo();
  });
</script>

<div class="panel">
  <!-- Stage: [photo area | separator | details panel] when docked (>= 600px);
       the photo area is the whole stage when narrow. Explicit px height
       throughout (stageHeight, from App) — never height: 100% or dvh, the
       height chain above is indefinite in the MCP iframe. Only the photo
       area's width changes with the panel; the stage height never does. -->
  <div class="stage" style="height: {stageHeight}px">
    {#if match}
      <div class="photo-area" style="width: {photoWidth}px; height: {stageHeight}px">
        <!-- Zoom surface: the whole photo area, below the chip and buttons, so
             that they keep their own clicks and scrolling. Every pointer
             action has a keyboard or button equivalent. -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          bind:this={photoViewEl}
          class="photo-view"
          class:zoomable
          class:zoomed
          class:dragging
          use:preventPinchScroll
          onwheel={onPhotoWheel}
          onpointerdown={onPhotoPointerDown}
          onpointermove={onPhotoPointerMove}
          onpointerup={onPhotoPointerEnd}
          onpointercancel={onPhotoPointerEnd}
          ondblclick={onPhotoDblClick}
        >
        <div
          class="preview-container"
          class:animated={zoomAnimated}
          style="width: {box.width}px; height: {box.height}px; {zoomTransform}"
          ontransitionend={(e) => { if (e.target === e.currentTarget) zoomAnimated = false; }}
        >
          {#if isVideo}
            <!--
              Video: <video> with the cover-frame JPEG as poster so the panel shows
              an image instantly while the stream buffers. Playback starts
              automatically when the preview is active (see the effect above).
            -->
            <!-- svelte-ignore a11y_media_has_caption -->
            <video
              bind:this={videoEl}
              class="preview-video"
              src={videoSrc}
              poster={jpegUrl}
              controls
              preload="metadata"
              onloadedmetadata={onVideoMetadata}
            ></video>
          {:else}
            <!-- Previous image stays visible underneath while the next one loads. -->
            {#if shownUrl}
              <img src={shownUrl} class="preview-img" alt="" aria-hidden="true" draggable="false" />
            {/if}

            <!--
              Incoming image. Always in DOM (when jpegUrl is available) so the browser
              fetches it and fires onload reliably — display:none suppresses onload
              in some sandboxed environments (e.g. Claude Desktop iframe).
              Fades in once loaded, then becomes the new shownUrl.
            -->
            {#if jpegUrl}
              <img
                src={jpegUrl}
                class="preview-img incoming"
                class:loaded={previewLoaded}
                onload={onImageLoad}
                alt={match.filename}
                draggable="false"
              />
            {/if}

            {#if showSpinner}
              <div class="loading-overlay" class:dim={!!shownUrl}>
                <div class="spinner"></div>
              </div>
            {/if}
          {/if}
        </div>
        </div>

        <!-- Caption chip: top left corner of the photo area, with the same
             inset on every side, whatever the photo's shape. -->
        {#if chipText}
          {#if chipExpandable}
            <button
              type="button"
              bind:this={chipEl}
              class="chip expandable"
              class:expanded={chipExpanded}
              class:narrow
              aria-expanded={chipExpanded}
              onclick={toggleChip}
              onkeydown={onChipKeydown}
            >{chipText}</button>
          {:else}
            <div bind:this={chipEl} class="chip" class:narrow>{chipText}</div>
          {/if}
        {/if}

        {#if zoomable && !overlayOpen}
          <div class="zoom-controls">
            <button
              type="button"
              aria-label={m.preview_zoom_out()}
              title={m.preview_zoom_out()}
              disabled={!zoomed}
              onclick={zoomOut}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                <path d="M4 9h10" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={m.preview_zoom_fit()}
              title={m.preview_zoom_fit()}
              disabled={!zoomed}
              onclick={zoomToFit}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6.5V3h3.5M11.5 3H15v3.5M15 11.5V15h-3.5M6.5 15H3v-3.5" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={m.preview_zoom_in()}
              title={m.preview_zoom_in()}
              disabled={atMaxZoom}
              onclick={zoomIn}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                <path d="M4 9h10M9 4v10" />
              </svg>
            </button>
          </div>
        {/if}

        {#if narrow}
          <!-- Narrow screens: a glass Details button opens a full-stage overlay. -->
          {#if !overlayOpen}
            <button
              bind:this={detailsButtonEl}
              class="details-toggle"
              onclick={openOverlay}
              aria-label={m.preview_show_details()}
              aria-expanded="false"
              title={m.preview_details()}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <rect x="2.5" y="2.5" width="13" height="13" rx="1.5" />
                <line x1="12" y1="2.5" x2="12" y2="15.5" />
              </svg>
            </button>
          {/if}

          {#if overlayOpen}
            <aside class="overlay" aria-label={m.preview_details()}>
              <button
                bind:this={overlayCloseEl}
                class="overlay-close"
                onclick={closeOverlay}
                aria-label={m.preview_close_details()}
                title={m.preview_close_details()}
              >×</button>
              <div class="overlay-body">
                {@render panelSections()}
              </div>
            </aside>
          {/if}
        {/if}
      </div>

      {#if !narrow}
        <!-- Resize separator. Dragging and the arrow keys change the docked
             panel's width; the stage height never moves. -->
        <!-- A focusable, draggable separator (ARIA "splitter" pattern) is a
             recognized exception to the usual non-interactive-element rules. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <!-- aria-expanded on role="separator" is non-standard but part of the
             WAI-ARIA window-splitter pattern this collapsible panel follows:
             svelte-ignore the a11y lint for it. -->
        <!-- svelte-ignore a11y_role_supports_aria_props -->
        <div
          class="separator"
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={Math.round(panelWidth)}
          aria-valuemin={0}
          aria-valuemax={Math.round(detailsMaxWidth)}
          aria-label={m.preview_resize_details()}
          aria-controls="details-panel"
          aria-expanded={panelWidth > 0}
          tabindex="0"
          onkeydown={onSeparatorKeydown}
          onpointerdown={onSeparatorPointerDown}
          onpointermove={onSeparatorPointerMove}
          onpointerup={onSeparatorPointerUp}
          ondblclick={toggleCollapsed}
        ></div>

        <!-- Docked details panel: always visible while open, same height as
             the stage. Collapsed (panelWidth 0): not rendered at all, so its
             content leaves the tab order and the accessibility tree — the
             separator (above) stays, to reopen it. -->
        {#if panelWidth > 0}
          <aside id="details-panel" class="details-panel" style="width: {panelWidth}px; height: {stageHeight}px">
            <div class="panel-scroll">
              {@render panelSections()}
            </div>
          </aside>
        {/if}
      {/if}
    {/if}
  </div>

  {#snippet panelSections()}
    <section class="subpane" class:bordered={narrow}>
      <h3 class:visually-hidden={narrow}>{m.preview_information()}</h3>
      {#if match.rating > 0}
        <div class="stars" aria-label={m.preview_rating({ n: match.rating })}>
          <span aria-hidden="true">{'★'.repeat(match.rating)}{'☆'.repeat(5 - match.rating)}</span>
        </div>
      {/if}
      {#if tagGroups.length}
        <div class="pills tags">
          {#each tagGroups as group (group.paths[0])}
            <!-- No whitespace between segments: spacing comes from .tag-sep margins. -->
            <span class="pill tag-path" title={group.paths.join('\n')}
              >{#each group.parent as level, i (i)}<span class="tag-ancestor">{level}</span
                ><span class="tag-sep" aria-hidden="true">›</span
              >{/each}{#each group.leaves as leaf, i (leaf)}{#if i > 0}<span
                    class="tag-sep"
                    aria-hidden="true">·</span
                  >{/if}<span class="tag-leaf">{leaf}</span
                >{/each}</span
          >
          {/each}
        </div>
      {/if}
      <div class="fields">
      {#if match.dateTaken}
        <div class="field"><span class="field-key">{m.field_date()}</span><span class="field-val">{formatDate(match.dateTaken)}</span></div>
      {/if}
      <div class="field"><span class="field-key">{m.field_file()}</span><span class="field-val">{match.filename}</span></div>
      {#if match.partition}
        <div class="field"><span class="field-key">{m.field_partition()}</span><span class="field-val">{match.partition}</span></div>
      {/if}
      {#if formatDimensions(match)}
        <div class="field"><span class="field-key">{m.field_dimensions()}</span><span class="field-val">{formatDimensions(match)}</span></div>
      {/if}
      {#if durationLine}
        <div class="field"><span class="field-key">{m.field_duration()}</span><span class="field-val">{durationLine}</span></div>
      {/if}
      </div>
    </section>

    {#if isVideo}
      <section class="subpane" class:bordered={narrow}>
        <h3 class:visually-hidden={narrow}>{m.preview_camera()}</h3>
        {#if !noCameraData}
          <div class="camera-cells">
            {#if codecName}
              <div class="cell" title={codecFullName}>
                <span class="cell-val">
                  {codecName}
                  {#if codecWarn}
                    <span class="codec-mark" aria-hidden="true">!</span>
                  {/if}
                </span>
                <span class="cell-key">{m.field_codec()}</span>
              </div>
            {/if}
            {#if match.hasAudio != null}
              <div class="cell">
                <span class="cell-val audio-val">
                  {#if match.hasAudio}
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M3 8.5l3 3 7-8" />
                    </svg>
                  {:else}
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  {/if}
                  <span class="visually-hidden">{match.hasAudio ? m.preview_audio_yes() : m.preview_audio_no()}</span>
                </span>
                <span class="cell-key">{m.field_audio()}</span>
              </div>
            {/if}
          </div>
          {#if codecWarn}
            <div class="codec-warn">{m.preview_codec_warning({ codec: codecName })}</div>
          {/if}
        {:else}
          <div class="field empty">{m.preview_no_camera()}</div>
        {/if}
      </section>
    {:else}
      <section class="subpane" class:bordered={narrow}>
        <h3 class:visually-hidden={narrow}>{m.preview_camera()}</h3>
        {#if cameraLine || match.lensModel}
          <div class="camera-line">
            {[cameraLine, match.lensModel].filter(Boolean).join(' — ')}
          </div>
        {/if}
        {#if !noCameraData}
          <div class="camera-cells">
            {#if match.isoSpeed != null}
              <div class="cell"><span class="cell-val">{match.isoSpeed}</span><span class="cell-key">{m.field_iso()}</span></div>
            {/if}
            {#if formatAperture(match.aperture)}
              <div class="cell"><span class="cell-val">{formatAperture(match.aperture)}</span><span class="cell-key">{m.field_aperture()}</span></div>
            {/if}
            {#if formatExposure(match.exposureTime)}
              <div class="cell"><span class="cell-val">{formatExposure(match.exposureTime)}</span><span class="cell-key">{m.field_exposure()}</span></div>
            {/if}
            {#if formatFocal(match)}
              {@const actual = formatFocalActual(match)}
              <div class="cell" title={actual ? m.field_focal_length_actual({ value: actual }) : undefined}>
                <span class="cell-val">{formatFocal(match)}</span><span class="cell-key">{m.field_focal_length()}</span>
              </div>
            {/if}
          </div>
        {:else}
          <div class="field empty">{m.preview_no_camera()}</div>
        {/if}
      </section>
    {/if}

    <section class="subpane" class:bordered={narrow}>
      <h3 class:visually-hidden={narrow}>{m.preview_location()}</h3>
      {#if gpsLine}
        <div class="field"><span class="field-val">{gpsLine}</span></div>
      {:else}
        <div class="field empty">{m.preview_no_location()}</div>
      {/if}
    </section>
  {/snippet}

  <Pager
    bind:this={pagerEl}
    label={m.pager_item_position({ n: position, total: grandTotal })}
    previousLabel={m.pager_previous_photo()}
    nextLabel={m.pager_next_photo()}
    hasPrevious={hasPrev}
    hasNext={hasNext}
    onPrevious={prev}
    onNext={next}
    {error}
  >
    {#snippet before()}
      {#if pageCache && thumbnailTile && onSelectAbsolute && match}
        <NavStrip
          direction="prev"
          absIndex={position - 1}
          {grandTotal}
          {pageMap}
          {pageCache}
          {pageCacheVersion}
          {thumbnailTile}
          onSelect={onSelectAbsolute}
          onCount={(n) => (prevCount = n)}
          focusFallback={() => pagerEl?.focusPrevious()}
        />
      {/if}
    {/snippet}
    {#snippet after()}
      {#if pageCache && thumbnailTile && onSelectAbsolute && match}
        <NavStrip
          direction="next"
          absIndex={position - 1}
          {grandTotal}
          {pageMap}
          {pageCache}
          {pageCacheVersion}
          {thumbnailTile}
          onSelect={onSelectAbsolute}
          onCount={(n) => (nextCount = n)}
          focusFallback={() => pagerEl?.focusNext()}
        />
      {/if}
    {/snippet}
  </Pager>
</div>

<style>
  .panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* Explicit px height (inline style, from App): the height chain is
     indefinite in the MCP iframe, and a height taken from the item would move
     the footer pager at every step. No dvh: it would feed back into the
     reported inline height. Row layout: [photo area | separator | panel];
     the photo area is the whole stage in narrow mode. No vertical centering
     of the stage itself — only the photo box within the (already definite)
     photo area is centered. */
  .stage {
    display: flex;
    flex: none;
    overflow: hidden;
  }

  .photo-area {
    position: relative;
    flex: none;
    overflow: hidden;
    background: var(--color-background-secondary);
  }

  /* Fills the photo area, which clips the zoomed photo. */
  .photo-view {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* At Fit one finger scrolls the conversation; the browser's own pinch and
     double-tap zoom are off. */
  .photo-view.zoomable {
    touch-action: pan-x pan-y;
    user-select: none;
    -webkit-user-select: none;
  }

  .photo-view.zoomed {
    touch-action: none;
    cursor: grab;
  }

  .photo-view.zoomed.dragging {
    cursor: grabbing;
  }

  .preview-container {
    position: relative;
    overflow: hidden;
    border-radius: 12px;
    flex-shrink: 0;
    background: var(--color-background-secondary);
    /* Width and height: inline style, the largest box of the item's aspect
       ratio that fits the photo area (fitBox). Zoom only adds a transform,
       so it never changes the layout. */
  }

  .photo-view.zoomed .preview-container {
    border-radius: 0;
  }

  @media (prefers-reduced-motion: no-preference) {
    .preview-container.animated {
      transition: transform 0.15s ease-out;
    }
  }

  .preview-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .preview-video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
  }

  .preview-img.incoming {
    opacity: 0;
  }

  .preview-img.incoming.loaded {
    opacity: 1;
    transition: opacity 0.25s ease-in;
  }

  .loading-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-background-secondary);
  }

  /* When a previous image is already shown, use a translucent overlay instead */
  .loading-overlay.dim {
    background: rgba(0, 0, 0, 0.5);
  }

  .spinner {
    width: 2rem;
    height: 2rem;
    border: 2px solid var(--color-border-primary);
    border-top-color: var(--color-text-secondary);
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  /* Caption chip — glass pill at the top-left corner of the photo area, the
     same 0.6rem inset on the left, top and right (max-width). */
  .chip {
    position: absolute;
    top: 0;
    left: 0;
    margin: 0.6rem;
    max-width: calc(100% - 1.2rem);
    padding: 0.35rem 0.6rem;
    font-size: 12px;
    line-height: 1.3;
    color: #fff;
    background: rgba(20, 20, 19, 0.62);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    border: 0.5px solid rgba(255, 255, 255, 0.25);
    border-radius: 10px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    z-index: 2;
    pointer-events: none;
  }

  /* A cut-short title: the chip is a button that expands in place. */
  .chip.expandable {
    pointer-events: auto;
    cursor: pointer;
    font-family: inherit;
    text-align: left;
  }

  .chip.expandable:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: 2px;
  }

  /* Narrow mode: keep clear of the 44px Details button at the top right. */
  .chip.narrow {
    max-width: calc(100% - 1.2rem - 44px - 0.5rem);
  }

  /* Expanded: the whole description, wrapped within the photo area,
     scrolling if taller than it. */
  .chip.expanded {
    max-height: calc(100% - 1.2rem);
    white-space: normal;
    overflow-wrap: anywhere;
    overflow-y: auto;
    text-overflow: clip;
  }

  /* Details toggle (narrow mode) — glass button, top right of the photo. */
  .details-toggle {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(20, 20, 19, 0.62);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    border: 0.5px solid rgba(255, 255, 255, 0.25);
    border-radius: 10px;
    color: #fff;
    cursor: pointer;
    z-index: 3;
  }

  /* Zoom buttons — glass capsule, bottom right of the photo area. */
  .zoom-controls {
    position: absolute;
    right: 0.5rem;
    bottom: 0.5rem;
    display: flex;
    background: rgba(20, 20, 19, 0.62);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    border: 0.5px solid rgba(255, 255, 255, 0.25);
    border-radius: 10px;
    color: #fff;
    z-index: 3;
  }

  .zoom-controls button {
    width: 44px;
    height: 44px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: 10px;
    color: inherit;
    cursor: pointer;
  }

  .zoom-controls button:focus-visible {
    outline: 2px solid #fff;
    outline-offset: -4px;
  }

  .zoom-controls button:disabled {
    color: rgba(255, 255, 255, 0.45);
    cursor: default;
  }

  /* Full-stage overlay (narrow mode). */
  .overlay {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    color: #fff;
    background: rgba(20, 20, 19, 0.8);
    backdrop-filter: blur(20px) saturate(1.6);
    -webkit-backdrop-filter: blur(20px) saturate(1.6);
    z-index: 4;
  }

  .overlay-close {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.12);
    border: none;
    border-radius: 10px;
    color: #fff;
    font-size: 1.4rem;
    line-height: 1;
    cursor: pointer;
    z-index: 5;
  }

  .overlay-body {
    flex: 1;
    min-height: 0;
    padding: 3.5rem 1rem 1rem;
    overflow-y: auto;
    scrollbar-width: thin;
  }

  .overlay-body::-webkit-scrollbar {
    width: 8px;
  }
  .overlay-body::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.3);
    border-radius: 4px;
  }

  /* Resize separator between the photo area and the docked panel: a narrow
     clear gutter (width = DETAILS_SEPARATOR_WIDTH in lib/layout.js) with a
     small grip. The ::before hit area reaches 4px over each neighbour, so the
     handle stays easy to grab although it looks thin. */
  .separator {
    position: relative;
    z-index: 1;
    flex: none;
    width: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: col-resize;
    touch-action: none;
  }

  .separator::before {
    content: '';
    position: absolute;
    inset: 0 -4px;
  }

  .separator::after {
    content: '';
    width: 2px;
    height: 32px;
    border-radius: 999px;
    background: var(--color-border-secondary);
    transition: background-color 0.15s;
  }

  .separator:hover::after,
  .separator:active::after,
  .separator:focus-visible::after {
    background: var(--color-text-secondary, currentColor);
  }

  .separator:focus-visible {
    outline: 2px solid var(--color-ring-primary);
    outline-offset: -2px;
    border-radius: 4px;
  }

  /* Docked details panel (>= 600px). Same height as the stage; width does
     not affect it. Scrolls inside itself, with a scrollbar only when the
     content is taller than the stage. Flat like the photo area next to it:
     no border, square corners. */
  .details-panel {
    flex: none;
    display: flex;
    flex-direction: column;
    background: var(--color-background-primary);
    color: var(--color-text-primary);
    overflow: hidden;
  }

  .panel-scroll {
    flex: 1;
    min-height: 0;
    padding: 0.9rem 1rem 1rem;
    overflow-y: auto;
    scrollbar-width: thin;
  }

  .panel-scroll::-webkit-scrollbar {
    width: 8px;
  }
  .panel-scroll::-webkit-scrollbar-thumb {
    background: var(--color-border-secondary);
    border-radius: 4px;
  }

  .subpane {
    padding: 0.6rem 0;
  }

  .subpane.bordered {
    border-top: 1px solid rgba(255, 255, 255, 0.15);
  }

  .subpane h3 {
    margin: 0 0 0.4rem;
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    opacity: 0.65;
  }

  /* Narrow-mode sections are separated by a thin line, not titled; the
     heading stays in the DOM (for structure/tests) but is visually hidden. */
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  .field {
    display: flex;
    gap: 0.5rem;
    font-size: 0.8rem;
    line-height: 1.4;
    padding: 0.1rem 0;
  }

  .field-key {
    flex-shrink: 0;
    opacity: 0.6;
  }

  .field-val {
    min-width: 0;
    word-break: break-word;
  }

  /* Key/value rows share one grid: the key column is as wide as the longest
     label (at most 45% of the panel), and values take the rest. Each row is a
     subgrid, so it keeps its own padding. */
  .fields {
    display: grid;
    grid-template-columns: fit-content(45%) minmax(0, 1fr);
    column-gap: 0.75rem;
  }

  .fields > .field {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
  }

  .field.empty {
    opacity: 0.5;
    font-style: italic;
  }

  .camera-line {
    font-size: 0.85rem;
    margin-bottom: 0.4rem;
  }

  /* Camera cells wrap as the panel narrows/widens. */
  .camera-cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
    gap: 4px;
  }

  /* Camera pill: value over its label, centered. Same translucent fill as the
     tag pills, so it reads on the docked panel and on the dark overlay. */
  .cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 8px 4px;
    border-radius: 8px;
    background: var(--color-border-tertiary, rgba(128, 128, 128, 0.18));
    text-align: center;
  }

  .cell-val {
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .cell-key {
    font-size: 0.75rem;
    line-height: 1.4;
    opacity: 0.6;
  }

  /* Playability warning text, full width below the pills. */
  .codec-warn {
    display: block;
    margin-top: 0.4rem;
    font-size: 0.72rem;
    color: #f5a623;
    opacity: 0.9;
  }

  /* Small warning mark on the codec pill, linking it to .codec-warn below. */
  .codec-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    margin-left: 0.2em;
    font-size: 0.6rem;
    line-height: 1;
    border-radius: 50%;
    border: 1px solid currentColor;
    color: #f5a623;
    vertical-align: middle;
  }

  /* Audio pill value: tick/cross icon, same muted color whichever way —
     no sound is a fact, not an error. */
  .audio-val {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--color-text-secondary, currentColor);
  }

  .stars {
    color: #f5c451;
    font-size: 0.95rem;
    letter-spacing: 0.12em;
    line-height: 1;
    margin-bottom: 0.5rem;
  }

  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
  }

  .pills.tags {
    margin-bottom: 0.5rem;
  }

  .pill {
    display: inline-block;
    padding: 0.1rem 0.55rem;
    font-size: 0.72rem;
    line-height: 1.4;
    border-radius: 999px;
    background: var(--color-border-tertiary, rgba(128, 128, 128, 0.18));
  }

  /* Hierarchical tag pill: ancestors muted, leaves emphasized. Wraps inside the
     pill when a path is longer than the panel. */
  .pill.tag-path {
    white-space: normal;
  }

  .tag-ancestor {
    opacity: 0.6;
  }

  .tag-sep {
    opacity: 0.45;
    margin: 0 0.25em;
  }

  .tag-leaf {
    font-weight: var(--font-weight-medium, 500);
  }
</style>
