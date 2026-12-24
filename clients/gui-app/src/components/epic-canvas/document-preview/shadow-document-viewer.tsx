/**
 * Shared paged Shadow-DOM shell for document viewers (`DocxPreview`,
 * `PptxPreview`). Owns the shadow boundary, fit-to-width + manual CSS `zoom`,
 * pinch/wheel zoom anchoring, scroll-tracked page/slide navigation, link
 * interception (internal bookmarks/slide jumps and `useOpenLink` egress),
 * tile-scoped Select All, and CSS Custom Highlight find.
 *
 * Each concrete viewer only supplies a `ShadowDocumentRenderer` that parses
 * the blob into the shadow root and returns the wrapper, page sections,
 * natural width, and optional resource cleanup.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { appLogger } from "@/lib/logger";
import { isFindEngineSupported } from "@/lib/find-engine/find-engine";
import { useRegisterTileFindOpener } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { registerTileSelectionRoot } from "@/lib/commands/tile-select-all";
import { useOpenLink } from "@/lib/links/open-link";
import { usePinchZoom, type PinchFocal } from "@/hooks/ui/use-pinch-zoom";
import { useWheelZoom } from "@/hooks/ui/use-wheel-zoom";
import type { DocumentViewerProps } from "./lazy-document-viewer";
import { DocumentSearchBar } from "./document-search-bar";
import {
  DocumentPreviewToolbar,
  type DocumentPageUnit,
} from "./document-preview-toolbar";
import { ShadowDocumentFindEngine } from "./shadow-document-find";
import { currentPageAmong, scrollTopForPage } from "./document-page-position";
import {
  documentPointUnder,
  scrollOffsetPlacing,
} from "./document-zoom-anchor";

const ZOOM_STEP = 1.1;
const MIN_SCALE = 0.25;
const MAX_SCALE = 5;

/** Gutter around the pages/slides, in CSS px - what fit-to-width leaves on each side. */
export const SHADOW_DOCUMENT_PAGE_GUTTER_PX = 16;

function clampScale(scale: number): number {
  return Math.min(Math.max(scale, MIN_SCALE), MAX_SCALE);
}

/**
 * A pinch in flight. The zoom is CSS `zoom`, which reflows the whole
 * document, too slow to run on every finger move, so the gesture previews as
 * a transform on the shadow host (a paint) and commits the real zoom once
 * the fingers lift. `origin*` pins the transform to the content point that
 * was under the fingers, `document*` is that same point in document units so
 * the commit can scroll it back under the fingers after the reflow.
 */
interface ShadowPinch {
  readonly startScale: number;
  readonly originX: number;
  readonly originY: number;
  readonly documentX: number;
  readonly documentY: number;
  ratio: number;
  lastFocal: PinchFocal;
}

/** `"page-width"` while the automatic fit is in force, `null` once the user has zoomed by hand. */
type ScaleMode = "page-width" | null;

export interface ShadowRenderedDocument {
  /** The outer wrapper element CSS `zoom` is applied to. */
  readonly wrapper: HTMLElement;
  /** The page/slide sections in document order - what navigation walks. */
  readonly pages: readonly HTMLElement[];
  /** The widest page/slide's width at 100%, for fit-to-width. */
  readonly naturalPageWidth: number;
  /** Optional cleanup for renderer-owned resources (e.g. blob URLs, observers). */
  readonly dispose: (() => void) | null;
}

export interface ShadowDocumentRenderContext {
  readonly blob: Blob;
  readonly body: HTMLElement;
  readonly shadow: ShadowRoot;
  readonly scrollContainer: HTMLElement;
  readonly isCancelled: () => boolean;
}

export interface ShadowDocumentRenderer {
  readonly logTag: string;
  readonly toolbarAriaLabel: string;
  readonly pageUnit: DocumentPageUnit;
  readonly containerTestId: string;
  readonly hostTestId: string;
  readonly render: (
    context: ShadowDocumentRenderContext,
  ) => Promise<ShadowRenderedDocument | null>;
}

interface MountedDocument extends ShadowRenderedDocument {
  readonly find: ShadowDocumentFindEngine;
}

export interface ShadowDocumentViewerProps extends DocumentViewerProps {
  readonly renderer: ShadowDocumentRenderer;
  readonly onWrapper?: (wrapper: HTMLElement | null) => void;
}

function resolveSlideTargetPage(
  pages: readonly HTMLElement[],
  slideTarget: string,
): number | null {
  const targetIndex = Number.parseInt(slideTarget, 10);
  if (Number.isNaN(targetIndex)) return null;
  const matchedIdx = pages.findIndex(
    (page) => page.getAttribute("data-slide-index") === slideTarget,
  );
  if (matchedIdx !== -1) return matchedIdx + 1;
  return pages.every((page) => page.getAttribute("data-slide-index") === null)
    ? targetIndex
    : null;
}

export function ShadowDocumentViewer(
  props: ShadowDocumentViewerProps,
): ReactNode {
  return <ShadowDocumentInstance key={props.url} {...props} />;
}

/** One document owns its controls, DOM and renderer resources. */
function ShadowDocumentInstance(props: ShadowDocumentViewerProps): ReactNode {
  const { renderer, onWrapper } = props;
  const openLink = useOpenLink();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const renderedRef = useRef<MountedDocument | null>(null);
  const [documentReady, setDocumentReady] = useState(false);
  const [pageCount, setPageCount] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  // Mirrors `pageNumber` for the scroll listener, which is bound once per
  // document and must not be re-bound on every page change.
  const pageNumberRef = useRef(1);
  const [scalePercent, setScalePercent] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchState, setMatchState] = useState<{
    readonly current: number;
    readonly total: number;
  } | null>(null);
  // Old WebKit lacks the Highlight API the search paints with - the same
  // check the find-in-page bar hides itself on.
  const searchSupported = isFindEngineSupported();

  // Which automatic scale mode is in force: `"page-width"` until the user
  // zooms manually, then `null`. A resize observer re-applies the mode so
  // fit-to-width survives tile resizes. Held twice on purpose: the ref is
  // what the observer callback reads, the state is what presses the
  // toolbar's fit button.
  const scaleModeRef = useRef<ScaleMode>("page-width");
  const [scaleMode, setScaleModeState] = useState<ScaleMode>("page-width");
  const setScaleMode = useCallback((mode: ScaleMode): void => {
    scaleModeRef.current = mode;
    setScaleModeState(mode);
  }, []);
  const scaleRef = useRef(1);

  const onRenderFailureRef = useRef(props.onRenderFailure);
  useEffect(() => {
    onRenderFailureRef.current = props.onRenderFailure;
  });

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const applyScale = useCallback((scale: number) => {
    const rendered = renderedRef.current;
    if (rendered === null) return;
    const clamped = clampScale(scale);
    scaleRef.current = clamped;
    // `zoom` (not `transform`) so the layout size scales with the pages and
    // the scroll container measures the zoomed document.
    rendered.wrapper.style.zoom = String(clamped);
    setScalePercent(Math.round(clamped * 100));
  }, []);

  const applyFitWidth = useCallback(() => {
    const rendered = renderedRef.current;
    const container = scrollContainerRef.current;
    if (rendered === null || container === null) return;
    const available =
      container.clientWidth - SHADOW_DOCUMENT_PAGE_GUTTER_PX * 2;
    if (available <= 0 || rendered.naturalPageWidth <= 0) return;
    applyScale(available / rendered.naturalPageWidth);
  }, [applyScale]);

  const goToPage = useCallback((target: number) => {
    const rendered = renderedRef.current;
    const container = scrollContainerRef.current;
    if (rendered === null || container === null) return;
    if (rendered.pages.length === 0) return;
    const clamped = Math.min(Math.max(target, 1), rendered.pages.length);
    const page = rendered.pages[clamped - 1];
    // Set directly rather than waiting for the scroll listener: a page too
    // short to reach the top of the container never becomes the most visible
    // one by scrolling alone, and the listener keeps a fully visible current
    // page in place. Bounding rects are zoomed already; the gutter is not.
    pageNumberRef.current = clamped;
    setPageNumber(clamped);
    container.scrollTop = scrollTopForPage(
      page.getBoundingClientRect(),
      container.getBoundingClientRect(),
      container.scrollTop,
      SHADOW_DOCUMENT_PAGE_GUTTER_PX,
    );
  }, []);

  const handleLinkClick = useEffectEvent((event: MouseEvent): void => {
    if (event.defaultPrevented || event.button > 1) return;
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest("a[href], a[data-slide-target]");
    if (anchor === null) return;
    event.preventDefault();
    const slideTarget = anchor.getAttribute("data-slide-target");
    if (slideTarget !== null) {
      const page = resolveSlideTargetPage(
        renderedRef.current?.pages ?? [],
        slideTarget,
      );
      if (page !== null) goToPage(page);
      return;
    }
    const href = anchor.getAttribute("href")?.trim() ?? "";
    if (href.startsWith("#")) {
      // Browser fragment navigation cannot find bookmarks in a shadow tree.
      hostRef.current?.shadowRoot
        ?.getElementById(href.slice(1))
        ?.scrollIntoView({ block: "start", inline: "nearest" });
    } else if (href !== "") {
      void openLink(href, "markdown", event);
    }
  });

  useEffect(() => {
    const host = hostRef.current;
    const container = scrollContainerRef.current;
    if (host === null || container === null) return;
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;
    let resizeObserver: ResizeObserver | null = null;
    let stopTrackingPage: (() => void) | null = null;

    // Strict Mode can re-run setup on the same host. Reuse its shadow root
    // while giving each render its own content container.
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.replaceChildren();
    const body = document.createElement("div");
    shadow.append(body);
    body.addEventListener("click", handleLinkClick);
    body.addEventListener("auxclick", handleLinkClick);
    const unregisterSelection = registerTileSelectionRoot(container, body);

    const open = async (): Promise<void> => {
      const response = await fetch(props.url);
      const blob = await response.blob();
      if (isCancelled()) return;

      const rendered = await renderer.render({
        blob,
        body,
        shadow,
        scrollContainer: container,
        isCancelled,
      });
      if (isCancelled()) {
        rendered?.dispose?.();
        return;
      }
      if (rendered === null) {
        throw new Error(`${renderer.logTag} rendered no document`);
      }

      renderedRef.current = {
        ...rendered,
        find: new ShadowDocumentFindEngine(rendered.wrapper),
      };
      setPageCount(rendered.pages.length);
      applyFitWidth();

      // The page counter follows the scroll position, one measurement per
      // frame - a scroll fires far more often than the page changes.
      let frame: number | null = null;
      const trackCurrentPage = (): void => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          const page = currentPageAmong(
            rendered.pages.length,
            (index) => rendered.pages[index].getBoundingClientRect(),
            container.getBoundingClientRect(),
            pageNumberRef.current,
          );
          if (page === pageNumberRef.current) return;
          pageNumberRef.current = page;
          setPageNumber(page);
        });
      };
      container.addEventListener("scroll", trackCurrentPage, {
        passive: true,
      });
      stopTrackingPage = () => {
        container.removeEventListener("scroll", trackCurrentPage);
        if (frame !== null) cancelAnimationFrame(frame);
      };

      // Keep the automatic fit in force across container resizes (tile
      // resize, first layout after a zero-width mount). Re-applying the same
      // computed scale is a no-op, so this never fights a manual zoom (which
      // clears the mode).
      resizeObserver = new ResizeObserver(() => {
        if (scaleModeRef.current !== null) applyFitWidth();
        trackCurrentPage();
      });
      resizeObserver.observe(container);
      setDocumentReady(true);
      onWrapper?.(rendered.wrapper);
    };

    open().catch((error: unknown) => {
      if (isCancelled()) return;
      appLogger.warn(`${renderer.logTag}: document failed to open`, {
        error: error instanceof Error ? error.message : String(error),
      });
      onRenderFailureRef.current();
    });

    return () => {
      cancelled = true;
      body.removeEventListener("click", handleLinkClick);
      body.removeEventListener("auxclick", handleLinkClick);
      unregisterSelection();
      resizeObserver?.disconnect();
      stopTrackingPage?.();
      renderedRef.current?.find.dispose();
      renderedRef.current?.dispose?.();
      renderedRef.current = null;
      onWrapper?.(null);
    };
  }, [props.url, renderer, applyFitWidth, onWrapper]);

  const zoomBy = useCallback(
    (factor: number) => {
      setScaleMode(null);
      applyScale(scaleRef.current * factor);
    },
    [applyScale, setScaleMode],
  );

  const handleFitWidth = useCallback(() => {
    setScaleMode("page-width");
    applyFitWidth();
  }, [applyFitWidth, setScaleMode]);

  const handleActualSize = useCallback(() => {
    setScaleMode(null);
    applyScale(1);
  }, [applyScale, setScaleMode]);

  const pinchRef = useRef<ShadowPinch | null>(null);
  usePinchZoom(scrollContainerRef, {
    onPinchStart: (focal) => {
      const host = hostRef.current;
      const container = scrollContainerRef.current;
      if (host === null || container === null || renderedRef.current === null) {
        return;
      }
      const hostRect = host.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const startScale = scaleRef.current;
      pinchRef.current = {
        startScale,
        originX: focal.clientX - hostRect.left,
        originY: focal.clientY - hostRect.top,
        documentX: documentPointUnder(
          container.scrollLeft,
          focal.clientX - containerRect.left,
          host.offsetLeft,
          startScale,
        ),
        documentY: documentPointUnder(
          container.scrollTop,
          focal.clientY - containerRect.top,
          host.offsetTop,
          startScale,
        ),
        ratio: 1,
        lastFocal: focal,
      };
      setScaleMode(null);
    },
    onPinchMove: (update) => {
      const pinch = pinchRef.current;
      const host = hostRef.current;
      const container = scrollContainerRef.current;
      if (pinch === null || host === null || container === null) return;
      // Two fingers drag the document the way one does; the transform rides
      // along with the host, so the anchored point keeps following them.
      container.scrollLeft -= update.focalDeltaX;
      container.scrollTop -= update.focalDeltaY;
      const target = clampScale(pinch.startScale * update.ratio);
      pinch.ratio = target / pinch.startScale;
      pinch.lastFocal = update.focal;
      host.style.transformOrigin = `${pinch.originX}px ${pinch.originY}px`;
      host.style.transform = `scale(${pinch.ratio})`;
      // The readout follows the fingers, not the commit.
      setScalePercent(Math.round(target * 100));
    },
    onPinchEnd: () => {
      const pinch = pinchRef.current;
      const host = hostRef.current;
      const container = scrollContainerRef.current;
      pinchRef.current = null;
      if (pinch === null || host === null || container === null) return;
      host.style.transform = "";
      host.style.transformOrigin = "";
      const scale = clampScale(pinch.startScale * pinch.ratio);
      applyScale(scale);
      const containerRect = container.getBoundingClientRect();
      container.scrollLeft = scrollOffsetPlacing(
        pinch.documentX,
        scale,
        host.offsetLeft,
        pinch.lastFocal.clientX - containerRect.left,
      );
      container.scrollTop = scrollOffsetPlacing(
        pinch.documentY,
        scale,
        host.offsetTop,
        pinch.lastFocal.clientY - containerRect.top,
      );
    },
  });

  // Live search, debounced, the way every findbar behaves; an emptied query
  // clears the highlights. Enter stays "next match" via `stepMatch`.
  useEffect(() => {
    if (!searchOpen) return;
    const timer = setTimeout(() => {
      const rendered = renderedRef.current;
      if (rendered === null) return;
      rendered.find.search(query);
      setMatchState(rendered.find.result() ?? { current: 0, total: 0 });
      rendered.find.scrollActiveIntoView();
    }, 250);
    return () => clearTimeout(timer);
  }, [query, searchOpen]);

  const stepMatch = useCallback((previous: boolean) => {
    const rendered = renderedRef.current;
    if (rendered === null) return;
    if (previous) {
      rendered.find.previous();
    } else {
      rendered.find.next();
    }
    setMatchState(rendered.find.result() ?? { current: 0, total: 0 });
    rendered.find.scrollActiveIntoView();
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
    setMatchState(null);
    renderedRef.current?.find.search("");
  }, []);

  const openSearch = useCallback((typedWords: string) => {
    setSearchOpen(true);
    if (typedWords !== "") setQuery(typedWords);
    // Already open: select its words, ready to be typed over.
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, []);
  useRegisterTileFindOpener(
    documentReady && searchSupported ? openSearch : null,
  );

  const toggleSearch = useCallback(() => {
    if (searchOpen) {
      closeSearch();
    } else {
      setSearchOpen(true);
    }
  }, [closeSearch, searchOpen]);

  // Desktop zoom affordance beyond the buttons (touch has the pinch above).
  useWheelZoom(scrollContainerRef, zoomBy);

  const handleZoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy]);
  const handleZoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy]);
  const handleZoomTo = useCallback(
    (percent: number) => {
      setScaleMode(null);
      applyScale(percent / 100);
    },
    [applyScale, setScaleMode],
  );

  const matchCountLabel = (() => {
    if (matchState === null) return "";
    if (matchState.total > 0) {
      return `${matchState.current} / ${matchState.total}`;
    }
    return query === "" ? "" : "0 results";
  })();

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <DocumentPreviewToolbar
        ariaLabel={renderer.toolbarAriaLabel}
        pageUnit={renderer.pageUnit}
        fileName={props.fileName}
        compact={props.compact}
        toolbarActions={props.toolbarActions}
        documentReady={documentReady}
        pageNumber={pageNumber}
        pageCount={pageCount}
        onGoToPage={goToPage}
        zoom={{
          ready: documentReady,
          scalePercent,
          canZoomIn: scalePercent === null || scalePercent < MAX_SCALE * 100,
          canZoomOut: scalePercent === null || scalePercent > MIN_SCALE * 100,
          onZoomIn: handleZoomIn,
          onZoomOut: handleZoomOut,
          onZoomTo: handleZoomTo,
          fitKind: "width",
          fitActive: scaleMode === "page-width",
          onFit: handleFitWidth,
          actualSizeActive: scalePercent === 100,
          onActualSize: handleActualSize,
        }}
        onRotate={null}
        outline={null}
        searchSupported={searchSupported}
        searchOpen={searchOpen}
        onToggleSearch={toggleSearch}
      />
      {searchOpen ? (
        <DocumentSearchBar
          inputRef={searchInputRef}
          query={query}
          onQueryChange={setQuery}
          onStep={stepMatch}
          onClose={closeSearch}
          matchCountLabel={matchCountLabel}
        />
      ) : null}
      <div className="relative min-h-0 flex-1 bg-canvas">
        <div
          ref={scrollContainerRef}
          // Ctrl/Cmd+A selects the document, not the whole window.
          data-selection-root=""
          className="absolute inset-0 overflow-auto p-4"
          data-testid={renderer.containerTestId}
        >
          {/* Document styles stay inside this shadow host. */}
          <div ref={hostRef} data-testid={renderer.hostTestId} />
        </div>
        {documentReady ? null : (
          <div className="absolute inset-0 flex items-center justify-center">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
