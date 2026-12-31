import { ChatStickyOffsetContext } from "@/components/chat/chat-sticky-offset-context";
import { useArtifactExpanded } from "@/components/artifacts/artifact-expanded-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TileFindBarPlace } from "@/components/epic-canvas/tile-find/tile-find-bar-place";
import { TilePageFindContext } from "@/components/epic-canvas/tile-find/tile-page-find-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import {
  use,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ArrowLeft, House, Minus, MoreHorizontal, Plus } from "lucide-react";
import {
  ActualSizeGlyph,
  ZoomLevelField,
} from "@/components/epic-canvas/zoom-controls/zoom-controls";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  SandboxFrame,
  type SandboxPageNavigation,
  type DocumentRead,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import { Button } from "@/components/ui/button";
import { AwaitedPage, PageStandIn } from "./awaited-page";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  artifactPagePaths,
  resolveManifestPath,
  type ArtifactManifest,
} from "@/lib/sandbox/artifact-serving";
import type {
  SandboxBridgeHost,
  SandboxHtmlScroll,
  SandboxHtmlView,
  SandboxSize,
  SandboxStatus,
} from "@/lib/sandbox/bridge-host";
import type { CanvasTextSelection } from "@/lib/sandbox/canvas-bridge";
import { countTurn } from "@/lib/comments/comment-editor-registry";
import { cn } from "@/lib/utils";
import { registerHistoryGestureFrame } from "@/components/layout/shell/desktop-history-frame-wheel";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useHtmlArtifactLinkOpener } from "./html-artifact-link-context";
import {
  HtmlArtifactPhoneControls,
  type PageNavigationState,
} from "./html-artifact-phone-controls";
import { readablePageName } from "./readable-page-name";

const NO_PERMISSIONS = [] as const;
const noop = (): void => undefined;

/**
 * The controls' bottom edge before they have been measured: the top offset
 * plus one row of controls at the pointer's size, so a page usually opens
 * clear of them in its first paint rather than moving once they measure.
 */
const ESTIMATED_CONTROLS_BOTTOM_PX = { fine: 44, coarse: 62 } as const;

/**
 * The space a filling page keeps above its content for the controls floating
 * over its top edge: their bottom edge, measured, so a row of controls that
 * wraps on a narrow tile still clears the page. A page in the chat keeps
 * none, since its toolbar occupies its own row above the frame.
 */
function useControlsInset(
  controls: HTMLDivElement | null,
  active: boolean,
  coarsePointer: boolean,
): number {
  const estimate = coarsePointer
    ? ESTIMATED_CONTROLS_BOTTOM_PX.coarse
    : ESTIMATED_CONTROLS_BOTTOM_PX.fine;
  const [measured, setMeasured] = useState<number | null>(null);
  // The phone has a row above the page in the chip's place.
  const phone = useIsMobileViewport();
  useLayoutEffect(() => {
    if (!active || controls === null) return;
    // An observer reports once as it starts, so this also takes the first
    // measurement, before the page's first paint. Ignore 0-height observations
    // while an ancestor is `display:none` so the page keeps its inset instead
    // of jumping when visibility returns.
    const observer = new ResizeObserver(() => {
      if (controls.offsetHeight === 0) return;
      setMeasured(Math.ceil(controls.offsetTop + controls.offsetHeight));
    });
    observer.observe(controls);
    return () => observer.disconnect();
  }, [controls, active]);
  if (!active || phone) return 0;
  return measured ?? estimate;
}

/** Where the reader last was on a page. */
interface PageScroll {
  readonly path: string;
  readonly scroll: SandboxHtmlScroll;
}

/**
 * Remembers the reader's last scroll position on the current page and asks the
 * bridge to restore it after an edit reloads the page or after visibility
 * returns from a `display:none` ancestor (where Chromium drops iframe scroll).
 * Moving to a different page drops the saved scroll so the target opens at its
 * top.
 */
function useHtmlScrollRestore(options: {
  readonly bridgeRef: RefObject<SandboxBridgeHost | null>;
  readonly provenPage: ProvenPage | null;
  readonly ready: boolean;
  readonly scrollRef: RefObject<PageScroll | null>;
}): {
  readonly onNavigate: (path: string) => void;
  readonly onHtmlScroll: (scroll: SandboxHtmlScroll) => void;
} {
  const { bridgeRef, provenPage, ready, scrollRef } = options;
  // Both default to `true`, so an isolated render behaves as on screen. Read
  // separately so the second hook is never called conditionally.
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const onScreen = paneVisible && tabSelected;
  // Track which `provenPage` was last restored while on screen: a reload that
  // finished while hidden still restores unconditionally once visible, whereas
  // returning to the same document only restores if Chromium dropped its
  // scroll to 0 under `display:none`.
  const restoredPageRef = useRef<ProvenPage | null>(null);
  const wasOnScreenRef = useRef(onScreen);
  const restoreScroll = useEffectEvent((onlyIfAtTop: boolean) => {
    const kept = scrollRef.current;
    if (!ready || provenPage === null || kept?.path !== provenPage.path) return;
    bridgeRef.current?.restoreHtmlScroll(kept.scroll, { onlyIfAtTop });
  });
  useEffect(() => {
    if (!onScreen) {
      wasOnScreenRef.current = false;
      return;
    }
    if (!ready || provenPage === null) return;
    const returned = !wasOnScreenRef.current;
    wasOnScreenRef.current = true;
    const isNewPage = restoredPageRef.current !== provenPage;
    restoredPageRef.current = provenPage;
    if (isNewPage) {
      restoreScroll(false);
    } else if (returned) {
      restoreScroll(true);
    }
  }, [provenPage, ready, onScreen]);
  return {
    onNavigate: (path) => {
      if (scrollRef.current?.path !== path) scrollRef.current = null;
    },
    onHtmlScroll: (scroll) => {
      // Ignore reports from a hidden pane or from a replacement document whose
      // deferred restore has not yet been dispatched (e.g. a background reload
      // zoomed while unselected), while still accepting trailing reports from a
      // concealed document that has not reloaded.
      if (
        provenPage !== null &&
        paneVisible &&
        restoredPageRef.current === provenPage
      )
        scrollRef.current = { path: provenPage.path, scroll };
    },
  };
}

/**
 * A phone's preview shows the top of its page, so one that was raised over the
 * chat and read further down goes back there once it is cut short again.
 */
function useCutPageAtTop(options: {
  readonly bridgeRef: RefObject<SandboxBridgeHost | null>;
  readonly scrollRef: RefObject<PageScroll | null>;
  readonly cut: boolean;
}): void {
  const { bridgeRef, scrollRef, cut } = options;
  useEffect(() => {
    if (!cut) return;
    scrollRef.current = null;
    bridgeRef.current?.restoreHtmlScroll(
      { top: 0, left: 0, anchor: null },
      { onlyIfAtTop: false },
    );
  }, [bridgeRef, scrollRef, cut]);
}

/** Hands the page on show to the tile's find bar. */
function useSearchedPage(options: {
  readonly bridgeRef: RefObject<SandboxBridgeHost | null>;
  readonly provenPage: ProvenPage | null;
  readonly ready: boolean;
}): void {
  const { bridgeRef, provenPage, ready } = options;
  const finder = use(TilePageFindContext)?.adapter;
  // `useHtmlScrollRestore` puts the reader back on a page that reloads in this
  // frame, and only there.
  const frameId = useId();
  useEffect(() => {
    const bridge = bridgeRef.current;
    if (
      finder === undefined ||
      !ready ||
      provenPage === null ||
      bridge === null
    )
      return;
    return finder.showPage(bridge, `${frameId}${provenPage.path}`, null);
  }, [bridgeRef, finder, frameId, provenPage, ready]);
}

/**
 * Back and Home only mean something where there is another page to be on,
 * and on such an artifact they are there from the first page rather than
 * appearing after the first link.
 */
function pageNavigationFor(
  manifest: ArtifactManifest,
  history: PageHistory,
): PageNavigationState | null {
  const awayFromEntry = history.currentPath !== history.entryPath;
  const canGoBack = history.backStack.length > 0;
  if (!awayFromEntry && !canGoBack && artifactPagePaths(manifest).length <= 1)
    return null;
  // A link to a page the folder lacks leaves the reader on the page that had
  // it, and Home is the way out. An unreachable page is not: Home would read
  // the same failed page again, which is what its own Retry is for.
  return {
    canGoBack,
    canGoHome: awayFromEntry || history.status === "missing",
  };
}

interface PageControlsProps {
  /** Hands over the chip's element, for measuring the room it takes. */
  readonly onElement: (element: HTMLDivElement | null) => void;
  readonly controlSize: "icon-touch" | "icon-sm";
  readonly pages: PageNavigationState | null;
  readonly onBack: () => void;
  readonly onHome: () => void;
  /**
   * The zoom of a page that fills its tile, or `null` for an inline preview,
   * which does not zoom and keeps its controls in the transcript scrollport.
   */
  readonly zoom: { readonly ready: boolean; readonly scale: number } | null;
  readonly onScale: (scale: number) => void;
  readonly toolbarControls: ReactNode;
  readonly menuItems: ReactNode;
}

function PageControls(
  props: PageControlsProps & {
    readonly pageName: string;
    readonly versionItem: ReactNode;
  },
) {
  const phone = useIsMobileViewport();
  if (!phone) return <ArtifactPageControls {...props} />;
  return props.zoom === null ? (
    <PhonePreviewControls>{props.toolbarControls}</PhonePreviewControls>
  ) : (
    <HtmlArtifactPhoneControls {...props} zoom={props.zoom} />
  );
}

/**
 * What a preview in a phone's chat has over its corner, kept in reach as the
 * chat scrolls and leaving with the preview's end. It takes no row from the
 * page.
 */
function PhonePreviewControls(props: { readonly children: ReactNode }) {
  const stickyOffset = useContext(ChatStickyOffsetContext);
  return (
    <div
      data-legend-list-anchor-skip=""
      className="pointer-events-none absolute inset-0 z-30"
    >
      <div
        data-mobile-shell-touch-scope=""
        style={{ top: stickyOffset }}
        // The chat's own round button hangs over the card's edge beside it.
        className="pointer-events-auto sticky ml-auto w-fit py-2 pr-5"
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * Inline controls stick within the preview; filling pages keep their
 * controls over the top-right corner.
 */
function ArtifactPageControls(props: PageControlsProps) {
  const {
    onElement,
    controlSize,
    pages,
    onBack,
    onHome,
    zoom,
    onScale,
    toolbarControls,
    menuItems,
  } = props;
  const inline = zoom === null;
  const stickyOffset = useContext(ChatStickyOffsetContext);
  const anythingAfterPages =
    zoom !== null || toolbarControls !== undefined || menuItems !== undefined;
  return (
    <div
      ref={onElement}
      data-controls-over-page={inline ? undefined : ""}
      data-legend-list-anchor-skip={inline ? "" : undefined}
      style={inline ? { top: stickyOffset } : undefined}
      className={cn(
        "z-30 flex items-start",
        inline
          ? "sticky w-full shrink-0 justify-end border-b bg-canvas p-1"
          : "pointer-events-none absolute top-2 right-2 max-w-[calc(100%-1rem)]",
      )}
    >
      <div
        role="toolbar"
        aria-label="HTML artifact controls"
        className="pointer-events-auto flex flex-wrap items-center justify-end gap-0.5 rounded-md border border-border/60 bg-canvas p-0.5 shadow-sm"
      >
        {pages === null ? null : (
          <>
            <TooltipWrapper
              label="Back"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <span className="inline-flex">
                <Button
                  type="button"
                  variant="ghost"
                  size={controlSize}
                  aria-label="Back"
                  disabled={!pages.canGoBack}
                  onClick={onBack}
                >
                  <ArrowLeft className="size-4" />
                </Button>
              </span>
            </TooltipWrapper>
            <TooltipWrapper
              label="Home"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <span className="inline-flex">
                <Button
                  type="button"
                  variant="ghost"
                  size={controlSize}
                  aria-label="Home"
                  disabled={!pages.canGoHome}
                  onClick={onHome}
                >
                  <House className="size-4" />
                </Button>
              </span>
            </TooltipWrapper>
            {anythingAfterPages ? (
              <Separator orientation="vertical" className="mx-0.5 h-4" />
            ) : null}
          </>
        )}
        {zoom === null ? null : (
          <HtmlPageZoomControls
            ready={zoom.ready}
            scale={zoom.scale}
            onScale={onScale}
            controlSize={controlSize}
          />
        )}
        {toolbarControls}
        {zoom === null && menuItems === undefined ? null : (
          <HtmlPageMoreActions
            controlSize={controlSize}
            actualSize={
              zoom === null
                ? null
                : {
                    // As the readout shows it: steps of 1.2 rarely land on 1.
                    disabled:
                      !zoom.ready || Math.round(zoom.scale * 100) === 100,
                    onSelect: () => onScale(1),
                  }
            }
            menuItems={menuItems}
          />
        )}
      </div>
    </div>
  );
}

interface PageHistory {
  readonly entryPath: string;
  readonly currentPath: string;
  /** Pages to go back to, the most recent last. There is no Forward. */
  readonly backStack: readonly string[];
  readonly status: "page" | "missing" | DocumentRead;
  /** Retire a waiting frame when asking again or leaving it. */
  readonly frame: number;
  /** Counts Back, Home and retry, see {@link SandboxPageNavigation.visit}. */
  readonly visit: number;
}

function freshHistory(entryPath: string): PageHistory {
  return {
    entryPath,
    currentPath: entryPath,
    backStack: [],
    status: "page",
    frame: 0,
    visit: 0,
  };
}

function nextVisit(previous: PageHistory): PageHistory {
  const retire = previous.status !== "page" && previous.status !== "missing";
  return {
    ...previous,
    status: "page",
    visit: previous.visit + 1,
    frame: retire ? previous.frame + 1 : previous.frame,
  };
}

function pageAt(previous: PageHistory, path: string): PageHistory {
  if (path === previous.currentPath) return previous;
  return {
    ...previous,
    currentPath: path,
    backStack: [...previous.backStack, previous.currentPath],
  };
}

/** Where the reader is in an artifact: its pages, and the place on this one. */
interface ReadingPlace {
  readonly history: PageHistory;
  readonly scroll: PageScroll | null;
  readonly scale: number;
}

/**
 * Where the reader of each artifact is: asked of the frame that shows it, and
 * kept once it is gone. The phone mounts only the tile on screen, so another
 * tab and back mounts the frame afresh, and so does picking another version.
 */
const placesByArtifact = new Map<string, () => ReadingPlace>();

/** Where an artifact opens: where its reader left it, else the top of the first page. */
function openingPlace(
  artifactId: string | undefined,
  source: ArtifactPagesFrameProps["source"],
  entryPath: string,
): ReadingPlace {
  const place =
    artifactId === undefined ? undefined : placesByArtifact.get(artifactId)?.();
  const hasPage = (path: string): boolean =>
    resolveManifestPath(source.manifest, path) !== null;
  if (
    place === undefined ||
    place.history.entryPath !== entryPath ||
    !hasPage(place.history.currentPath)
  )
    return { history: freshHistory(entryPath), scroll: null, scale: 1 };
  // This version may lack pages the reader came through on another one.
  // Without them a page can follow itself, and Back would seem to do nothing.
  const backStack = place.history.backStack
    .filter(hasPage)
    .filter(
      (path, index, kept) =>
        path !== (kept[index + 1] ?? place.history.currentPath),
    );
  // The new frame is already asking for the page. Never start a timer
  // from the previous frame's answer before this one replies.
  return { ...place, history: { ...place.history, backStack, status: "page" } };
}

function useKeepPlace(
  artifactId: string | undefined,
  place: () => ReadingPlace,
) {
  const readPlace = useRef(place);
  useLayoutEffect(() => {
    readPlace.current = place;
  });
  useEffect(() => {
    if (artifactId === undefined) return;
    placesByArtifact.set(artifactId, () => readPlace.current());
    return () => {
      const last = readPlace.current();
      placesByArtifact.set(artifactId, () => last);
    };
  }, [artifactId]);
}

/**
 * What the page the reader asked for is called: the title it reported while on
 * show, else its file's name.
 */
function usePageName(
  provenPage: ProvenPage | null,
  { currentPath, entryPath }: PageHistory,
  artifactTitle: string,
): {
  readonly pageName: string;
  readonly onHtmlTitle: (title: string) => void;
} {
  const [titles, setTitles] = useState<
    Readonly<Record<string, string | undefined>>
  >({});
  return {
    pageName:
      titles[currentPath] ??
      readablePageName(currentPath, entryPath, artifactTitle),
    onHtmlTitle: (title) => {
      if (provenPage === null) return;
      const { path } = provenPage;
      const named = title === "" ? undefined : title;
      setTitles((previous) =>
        previous[path] === named ? previous : { ...previous, [path]: named },
      );
    },
  };
}

/** A page the frame showed, a fresh object for each document that proved itself. */
export interface ProvenPage {
  readonly path: string;
}

/**
 * The document on show is the page the reader asked for once it has proved
 * itself: a page still loading, a stand-in and a page Back or Home is leaving
 * are none. Comments go on it when it is one of the artifact's own pages,
 * which are the files the host stamps a comment's id into; any other page on
 * show is `uncommentable`.
 */
function commentPageOnShow(
  history: PageHistory,
  provenPage: ProvenPage | null,
  ready: boolean,
  manifest: ArtifactManifest,
): {
  readonly commentPage: ProvenPage | null;
  readonly uncommentable: boolean;
} {
  if (
    !ready ||
    history.status !== "page" ||
    provenPage?.path !== history.currentPath
  )
    return { commentPage: null, uncommentable: false };
  return artifactPagePaths(manifest).includes(provenPage.path)
    ? { commentPage: provenPage, uncommentable: false }
    : { commentPage: null, uncommentable: true };
}

export interface ArtifactPagePreview {
  /** The phone's Open action, unavailable while the index is disconnected. */
  readonly open: (() => void) | null;
}

/**
 * The iframe fills the room left by the caption and toolbar, and only its
 * document can tell how much room the content would take. On a computer a
 * longer page scrolls inside that room. A phone's preview cuts it short, so a
 * swipe on it moves the chat.
 */
function usePageDisplay(
  preview: ArtifactPagePreview | undefined,
  standingIn: boolean,
) {
  const expanded = useArtifactExpanded();
  const inline = preview !== undefined && !expanded;
  const cuts = useIsMobileViewport() && inline;
  const room = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<"whole" | "cut" | HTMLIFrameElement>("whole");
  useLayoutEffect(() => {
    if (!cuts || typeof fit === "string") return;
    // Moving directly between iframes gives the parent no focus event.
    // Only an overflowing page that has the keyboard needs this check.
    let pending: number;
    const check = (): void => {
      if (fit.ownerDocument.activeElement === fit)
        pending = requestAnimationFrame(check);
      else setFit("cut");
    };
    pending = requestAnimationFrame(check);
    return () => cancelAnimationFrame(pending);
  }, [cuts, fit]);
  return {
    room,
    expanded,
    fills: !inline,
    cut: cuts && !standingIn && fit === "cut",
    onPress: preview?.open ?? null,
    onSize: (size: SandboxSize) => {
      if (!preview || size.overflows === undefined) return;
      const well = room.current;
      const active = well?.ownerDocument.activeElement;
      // Growing a form must not take the keyboard away from its current field.
      if (!size.overflows) setFit("whole");
      else if (
        inline &&
        active instanceof HTMLIFrameElement &&
        well?.contains(active)
      )
        setFit(active);
      else setFit("cut");
    },
    reset: () => setFit("whole"),
  };
}

const CUT_PAGE_FADE =
  "[&>iframe]:[-webkit-mask-image:linear-gradient(to_bottom,black_65%,transparent)] [&>iframe]:[mask-image:linear-gradient(to_bottom,black_65%,transparent)]";

/**
 * A page that a phone's preview cuts short: it fades out at its lower edge and
 * answers nothing itself, so a swipe on it moves the chat around it, and a
 * press anywhere goes to `onPress`. A raised surface shows the page whole, and
 * a stand-in has its own button.
 */
function CutPage(props: {
  readonly cut: boolean;
  readonly onPress: (() => void) | null;
  readonly children: ReactNode;
}) {
  const { cut } = props;
  // A short swipe on the chat's scroll bar makes iOS click the nearest button,
  // which is this one, so a click counts only after a press that began here.
  const pressBeganHere = useRef(false);
  const openAfterPress = (): void => {
    if (!pressBeganHere.current) return;
    pressBeganHere.current = false;
    props.onPress?.();
  };
  return (
    <>
      <div inert={cut} className={cn("contents", cut && CUT_PAGE_FADE)}>
        {props.children}
      </div>
      {cut && props.onPress !== null ? (
        <button
          type="button"
          // The toolbar offers the same action by name.
          aria-hidden
          tabIndex={-1}
          onPointerDown={() => {
            pressBeganHere.current = true;
          }}
          onPointerCancel={() => {
            pressBeganHere.current = false;
          }}
          onClick={openAfterPress}
          className="absolute inset-0 z-10 w-full cursor-pointer select-none"
        />
      ) : null}
    </>
  );
}

/** Opens a page of the artifact as a link would, so Back returns from it. */
export interface ArtifactPagesNavigator {
  readonly openPage: (path: string) => void;
}

interface ArtifactPagesFrameProps {
  readonly ref?: Ref<ArtifactPagesNavigator>;
  readonly source: Extract<SandboxSource, { kind: "artifact" }>;
  readonly title: string;
  readonly preview?: ArtifactPagePreview;
  /**
   * Whether a press on the page picks an element to comment on instead of
   * acting on the page. The page stays loaded either way - this is a mode the
   * loaded page is told to take - so its scroll, zoom and own state outlast
   * the switch. A page comments cannot go on shows a notice while this is on.
   */
  readonly commenting: boolean;
  /**
   * The page comments go on, told each time it changes: the page the reader
   * asked for once it proved itself, while it is one of the artifact's own
   * pages, and `null` while a page loads, fails or is not one of them.
   */
  readonly onCommentPage: ((page: ProvenPage | null) => void) | null;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onBridge: ((bridge: SandboxBridgeHost | null) => void) | null;
  readonly onTextSelection:
    | ((selection: CanvasTextSelection | null) => void)
    | null;
  /** Hands over the iframe element, and `null` once it is gone. */
  readonly onFrame: ((frame: HTMLIFrameElement | null) => void) | null;
  /** Layers drawn over the page, such as comment outlines and pins. */
  readonly overlay: ReactNode;
  /**
   * Keeps the mounted document through a source change it already carries,
   * such as the page's own first-comment id; `undefined` reloads on every
   * change. See the frame's own `sourceEquivalent`.
   */
  readonly sourceEquivalent:
    | ((previous: SandboxSource, next: SandboxSource) => boolean)
    | undefined;
  /** Loads the page again from its file when it changes. */
  readonly remountKey?: string;
  /** Controls shown in the floating chip, after zoom. */
  readonly toolbarControls?: ReactNode;
  /** Rows for the chip's "More actions" menu, after Actual size. */
  readonly menuItems?: ReactNode;
  /** The version list as a row of the phone's "More actions" menu. */
  readonly versionItem?: ReactNode;
  /** The artifact whose reader finds their page again when it is shown again. */
  readonly keepPlaceFor?: string;
  readonly openingNotice?: ReactNode;
}

/**
 * A served plain-html artifact: a folder of pages the reader moves between
 * inside one frame. The app keeps its own page stack, so Back and Home work
 * whatever the page does, and a link to a page the folder lacks says so
 * instead of leaving a blank frame. Every surface that shows such an
 * artifact (the canvas tile, the chat row) renders it through here.
 *
 * The expansion is NOT raised here. It belongs to whoever composes the whole
 * surface, because the comment draft and the selection overlay are siblings of
 * this frame, not children of it: an expansion starting inside the frame would
 * leave the draft outside the raised surface, behind an inert document.
 * `html-artifact-comment-surface.tsx`, `html-artifact-frame.tsx` and the chat
 * row each raise one around everything that belongs to their surface.
 */
export function ArtifactPagesFrame(props: ArtifactPagesFrameProps) {
  const {
    source,
    title,
    preview,
    commenting,
    onStatus,
    onBridge,
    onTextSelection,
    onFrame,
    overlay,
    sourceEquivalent,
    ref,
  } = props;
  // A link out of the artifact opens its target in a tile, through whatever
  // the surface around this frame provides (`HtmlArtifactLinks`).
  const openArtifactLink = useHtmlArtifactLinkOpener();
  const entryPath = source.entryPath === "" ? "index.html" : source.entryPath;
  const bridgeRef = useRef<SandboxBridgeHost | null>(null);
  // A wheel the page could not use reaches the app's back/forward swipe
  // before it moves the transcript, as it would over a Markdown artifact.
  const unregisterFrame = useRef<(() => void) | null>(null);
  const attachFrame = (frame: HTMLIFrameElement | null): void => {
    unregisterFrame.current?.();
    unregisterFrame.current =
      frame === null
        ? null
        : registerHistoryGestureFrame(frame, (held) =>
            bridgeRef.current?.notify("traycer/history-gesture/hold", {
              held,
            }),
          );
    onFrame?.(frame);
  };
  const [controlsElement, setControlsElement] = useState<HTMLDivElement | null>(
    null,
  );
  const [opening] = useState(() =>
    openingPlace(props.keepPlaceFor, source, entryPath),
  );
  const scaleRef = useRef(opening.scale);
  const [scale, setScale] = useState(opening.scale);
  const scrollRef = useRef(opening.scroll);
  const [ready, setReady] = useState(false);
  const [wasReady, setWasReady] = useState(false);
  // The page of the document that last proved itself. Back and Home move
  // `currentPath` at once while the page they leave is still loaded, so the
  // comment mode follows this, not the request.
  const [provenPage, setProvenPage] = useState<ProvenPage | null>(null);
  const coarsePointer = useCoarsePointer();
  const controlSize = coarsePointer ? "icon-touch" : "icon-sm";
  const [history, setHistory] = useState(opening.history);
  let current = history;
  if (history.entryPath !== entryPath) {
    current = freshHistory(entryPath);
    setHistory(current);
  }
  const { currentPath } = current;
  useKeepPlace(props.keepPlaceFor, () => ({
    history: current,
    scroll: scrollRef.current,
    scale: scaleRef.current,
  }));

  const goBack = (): void => {
    countTurn();
    setHistory((previous) => {
      const target = previous.backStack.at(-1);
      if (target === undefined) return previous;
      return {
        ...nextVisit(previous),
        currentPath: target,
        backStack: previous.backStack.slice(0, -1),
      };
    });
  };
  const goHome = (): void => {
    countTurn();
    setHistory((previous) => ({
      ...nextVisit(previous),
      currentPath: previous.entryPath,
      backStack: [],
    }));
  };
  const readAgain = (): void => {
    setHistory((previous) => ({ ...nextVisit(previous), status: "reading" }));
  };
  useImperativeHandle(
    ref,
    () => ({
      // Asking for the page already asked for reads it again, which is what
      // gets a reader off a stand-in shown in its place.
      openPage: (path) => {
        setHistory((previous) => nextVisit(pageAt(previous, path)));
      },
    }),
    [],
  );

  const openingNotice = wasReady ? null : props.openingNotice;
  const sha = resolveManifestPath(source.manifest, currentPath)?.sha256;
  const standIn = pageStandIn(
    current.status,
    <>
      <AwaitedPage
        page={JSON.stringify([currentPath, sha])}
        reader={source.readSpan}
        failed={current.status === "failing"}
        final={current.status === "unreachable"}
        onRetry={readAgain}
      />
      {openingNotice}
    </>,
    goHome,
  );
  const { fills, cut, expanded, room, onPress, onSize, reset } = usePageDisplay(
    preview,
    standIn !== null,
  );
  const { commentPage, uncommentable } = commentPageOnShow(
    current,
    provenPage,
    ready,
    source.manifest,
  );
  const commentingHere = commenting && commentPage !== null;
  const reportCommentPage = useEffectEvent((page: ProvenPage | null) =>
    props.onCommentPage?.(page),
  );
  useEffect(() => {
    reportCommentPage(commentPage);
  }, [commentPage]);
  const viewAt = (next: number): SandboxHtmlView => ({
    enabled: fills,
    scale: next,
    commenting: commentingHere,
  });
  const changeScale = (next: number): void => {
    bridgeRef.current?.setHtmlView(viewAt(next));
  };
  // Every load is a fresh document that opens for reading, so it is told its
  // view and mode once its proof has rendered, and again on each change.
  const tellReadyPage = useEffectEvent(() => {
    const bridge = bridgeRef.current;
    if (!ready || bridge === null) return;
    bridge.setHtmlView(viewAt(scaleRef.current));
    void bridge.setMode(commentingHere ? "edit" : "play");
  });
  useEffect(() => {
    tellReadyPage();
    // `fills` too: it follows `expanded`, and an already-ready page that is not
    // told its new view keeps the old one - a surface expanded from a fixed-height
    // row would stay zoom-disabled until something else happened to send a view.
    // `tellReadyPage` reads the live scale, so the reader keeps theirs.
  }, [provenPage, commentingHere, fills]);
  // After the view above: the offsets were taken at the reader's zoom.
  const scrollRestore = useHtmlScrollRestore({
    bridgeRef,
    provenPage,
    ready,
    scrollRef,
  });
  useCutPageAtTop({ bridgeRef, scrollRef, cut });
  // After the restore: a hit to bring into view has the last word on where
  // the page stands.
  useSearchedPage({ bridgeRef, provenPage, ready });
  const pageNavigation: SandboxPageNavigation = {
    path: currentPath,
    visit: current.visit,
    onNavigate: (path) => {
      // By a link in the page: the other ways ask for the page first.
      if (path !== currentPath) countTurn();
      reset();
      scrollRestore.onNavigate(path);
      setProvenPage({ path });
      setHistory((previous) => ({ ...pageAt(previous, path), status: "page" }));
    },
    onPageWaiting: (path) => {
      if (path !== currentPath) countTurn();
      setProvenPage(null);
      const listed = resolveManifestPath(source.manifest, path) !== null;
      setHistory((previous) => ({
        ...pageAt(previous, path),
        status: listed ? "failing" : "missing",
        frame: listed ? previous.frame + 1 : previous.frame,
      }));
    },
    // One load has one answer, so each of these displaces the other rather
    // than stacking a second overlay on the first.
    onPageMissing: () => {
      // Without its entry page, the artifact's contents have not all arrived.
      const arrived =
        resolveManifestPath(source.manifest, current.entryPath) !== null;
      setHistory((previous) => ({
        ...previous,
        status: arrived ? "missing" : "reading",
      }));
    },
    onPageUnreachable: () => {
      setHistory((previous) => ({
        ...previous,
        status: "unreachable",
      }));
    },
  };
  const pages = pageNavigationFor(source.manifest, current);
  const zoom = fills ? { ready, scale } : null;
  const pageInsetTop = useControlsInset(controlsElement, fills, coarsePointer);
  const { pageName, onHtmlTitle } = usePageName(provenPage, current, title);
  return (
    <div
      className={cn(
        "relative flex min-h-0 w-full flex-col",
        fills ? "h-full" : "flex-1",
      )}
    >
      <PageControls
        onElement={setControlsElement}
        controlSize={controlSize}
        pages={pages}
        pageName={pageName}
        onBack={goBack}
        onHome={goHome}
        zoom={zoom}
        onScale={changeScale}
        toolbarControls={
          <>
            {props.toolbarControls}
            <ArtifactExpandButton />
          </>
        }
        versionItem={props.versionItem}
        menuItems={props.menuItems}
      />
      <div ref={room} className="relative min-h-0 w-full flex-1">
        <CutPage cut={cut} onPress={onPress}>
          <SandboxFrame
            key={current.frame}
            pageInsetTop={pageInsetTop}
            source={source}
            kind="page"
            title={title}
            appName={null}
            networkPolicy="https-only"
            appCsp={null}
            permissions={NO_PERMISSIONS}
            appRequests={null}
            className="h-full w-full"
            height={null}
            onSize={onSize}
            onStatus={(status) => {
              setReady(status === "ready");
              if (status === "ready") setWasReady(true);
              onStatus(status);
            }}
            onDocumentRead={(read) => {
              setHistory((previous) =>
                previous.status === read
                  ? previous
                  : { ...previous, status: read },
              );
            }}
            onRequestTeardown={noop}
            displayMode={expanded ? "fullscreen" : "inline"}
            onBridge={(bridge) => {
              bridgeRef.current = bridge;
              if (bridge === null) {
                reset();
                setReady(false);
              }
              onBridge?.(bridge);
            }}
            onHtmlZoom={(next) => {
              scaleRef.current = next;
              setScale(next);
            }}
            onHtmlTitle={onHtmlTitle}
            onHtmlScroll={scrollRestore.onHtmlScroll}
            onTextSelection={(selection) => onTextSelection?.(selection)}
            onArtifactLink={openArtifactLink}
            pageNavigation={pageNavigation}
            sourceEquivalent={sourceEquivalent}
            remountKey={props.remountKey}
            ref={attachFrame}
          />
        </CutPage>
        {overlay}
        <TileFindBarPlace top={pageInsetTop} />
        {standIn ??
          (commenting && uncommentable ? (
            <PageStandIn
              sentence="Comments can't be added on this page."
              action={{ label: "Go home", onAct: goHome }}
            />
          ) : (
            openingNotice
          ))}
      </div>
    </div>
  );
}

/**
 * What stands in for the page when the frame has none to show, and the way
 * out it offers. The two answers are exclusive — one load has one answer —
 * and they offer different ways out on purpose: a page the folder lacks was
 * reached by a link and has the artifact's own entry page to fall back to,
 * while a page whose bytes did not arrive exists and is worth asking for
 * again. The second is usually the entry page itself, where Home would reload
 * the very document that failed.
 */
function pageStandIn(
  status: PageHistory["status"],
  pending: ReactNode,
  goHome: () => void,
): ReactNode {
  if (status === "page" || status === "arrived") return null;
  if (status === "missing")
    return (
      <PageStandIn
        sentence="This page is not in the artifact."
        action={{ label: "Go home", onAct: goHome }}
      />
    );
  return pending;
}

function HtmlPageZoomControls(props: {
  readonly ready: boolean;
  readonly scale: number;
  readonly onScale: (scale: number) => void;
  readonly controlSize: "icon-touch" | "icon-sm";
}) {
  const { ready, scale, onScale, controlSize } = props;
  return (
    <>
      <TooltipWrapper
        label="Zoom out"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="muted"
          size={controlSize}
          aria-label="Zoom out"
          disabled={!ready || scale <= 0.25}
          onClick={() => onScale(Math.max(0.25, scale / 1.2))}
        >
          <Minus className="size-3.5" />
        </Button>
      </TooltipWrapper>
      <ZoomLevelField
        ready={ready}
        scalePercent={ready ? Math.round(scale * 100) : null}
        // The page's own viewer script holds it to 25-400%, as it does a pinch.
        onZoomTo={(percent) => onScale(percent / 100)}
      />
      <TooltipWrapper
        label="Zoom in"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="muted"
          size={controlSize}
          aria-label="Zoom in"
          disabled={!ready || scale >= 4}
          onClick={() => onScale(Math.min(4, scale * 1.2))}
        >
          <Plus className="size-3.5" />
        </Button>
      </TooltipWrapper>
    </>
  );
}

/**
 * What the chip keeps one click away: Actual size, which a page rarely needs
 * once zoomed by pinch or the buttons, and the caller's own rows (Download).
 */
function HtmlPageMoreActions(props: {
  readonly controlSize: "icon-touch" | "icon-sm";
  readonly actualSize: {
    readonly disabled: boolean;
    readonly onSelect: () => void;
  } | null;
  readonly menuItems: ReactNode;
}) {
  return (
    <DropdownMenu modal={false}>
      <TooltipWrapper
        label="More actions"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size={props.controlSize}
            aria-label="More actions"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="end">
        {props.actualSize === null ? null : (
          <DropdownMenuItem
            disabled={props.actualSize.disabled}
            onSelect={props.actualSize.onSelect}
          >
            <ActualSizeGlyph />
            Actual size
          </DropdownMenuItem>
        )}
        {props.actualSize !== null && props.menuItems !== undefined ? (
          <DropdownMenuSeparator />
        ) : null}
        {props.menuItems}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
