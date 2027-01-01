import type { CanvasCommentView } from "./canvas-frame-registry";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
import type { CommentedNote, PlacedBoard, PlacedNote } from "./canvas-model";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CommentedSurface } from "@/components/comments/commented-surface";
import { CanvasNodeContext } from "./canvas-node-context";
import {
  use,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { TilePageFindContext } from "@/components/epic-canvas/tile-find/tile-page-find-context";
import {
  ReadAheadContext,
  useReadDeadline,
} from "@/components/html-artifact/use-awaited-read";
import { AwaitedPage } from "@/components/html-artifact/awaited-page";
import type { DocumentRead } from "@/components/sandbox/sandbox-frame";
import type { ArtifactManifestEntry } from "@/lib/sandbox/artifact-serving";
import { BoardImages } from "./canvas-board-images";
import {
  isConnectionAway,
  useConnectionReturns,
  useImageWaitingText,
} from "./canvas-image-reads";
import {
  SandboxFrame,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type {
  SandboxBridgeHost,
  SandboxSize,
  SandboxStatus,
} from "@/lib/sandbox/bridge-host";
import type {
  CanvasMode,
  CanvasPageError,
  CanvasPanGesture,
  CanvasElement,
  CanvasTextSelection,
} from "@/lib/sandbox/canvas-bridge";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { CommentedInPage } from "./commented-in-page";

/** Selection and editing compose through these seams outside the opaque frame. */
export interface CanvasFrameEvents {
  readonly onZoom?: (
    delta: number,
    point: { readonly x: number; readonly y: number },
  ) => void;
  /** A wheel gesture the playing board could not scroll by, handed over as a
   * canvas pan. */
  readonly onPan?: (gesture: CanvasPanGesture) => void;
  /** A search in the full view board stepped to a hit at this height on screen. */
  readonly onHitShown?: (clientY: number) => void;
  readonly commentsEnabled?: boolean;
  readonly onCanvasView?: (view: CanvasCommentView | null) => void;
  /** Asked before comment mode ends. It settles an unsent comment the way
   * Escape does and drops what was picked while commenting; false keeps the
   * mode on, holding the comment the person chose to keep. */
  readonly onLeaveCommentMode?: () => boolean;
  /** Whether a board element picked in this view is still to be let go. */
  readonly holdsElement?: () => boolean;
  /** A comment-mode click outside the boards: the canvas-space point on the
   * page the pin is stored at, and the drawn item under it, or null on blank
   * canvas. */
  readonly onPaneComment?: (point: {
    readonly canvas: { readonly x: number; readonly y: number };
    readonly page: string;
    readonly on: CommentedNote | null;
  }) => void;
  /** Where the boards have what this view's open comment is on. */
  readonly commentedInPage?: CommentedInPage;
  /** The canvas-space comment pins laid over the page. `notes` is the page's
   * drawn items by id, and `boards` its boards by path: a pin on one goes
   * where it goes. */
  readonly renderCanvasPins?: (
    page: string,
    viewport: { readonly x: number; readonly y: number; readonly zoom: number },
    notes: ReadonlyMap<string, PlacedNote>,
    boards: ReadonlyMap<string, PlacedBoard>,
  ) => ReactNode;
  /** Laid over a drawn item, to show that a comment goes, or is going, on it. */
  readonly renderNoteOutline?: (item: {
    readonly noteId: string;
    readonly note: CanvasNote;
    readonly size: { readonly width: number; readonly height: number };
    readonly hovered: boolean;
  }) => ReactNode;
  readonly onSource?: (path: string, source: SandboxSource | null) => void;
  readonly onDoubleClick?: (path: string, element: CanvasElement) => void;
  readonly onBridge: (path: string, bridge: SandboxBridgeHost | null) => void;
  readonly onStatus: (
    path: string,
    status: SandboxStatus | "unavailable" | "slow",
  ) => void;
  readonly onEditPointer: (
    path: string,
    point: { readonly x: number; readonly y: number },
  ) => void;
  readonly onBoardPage?: (path: string, page: string | null) => void;
  readonly onBoardSelect?: (path: string | null) => void;
  readonly onServedSource?: (path: string, sha256: string | null) => void;
  /**
   * Whether the live document already adopted this revision change in place
   * (a stamped tid), so the board must keep its mount instead of reloading.
   */
  readonly sourceAdopted?: (
    path: string,
    previousSha256: string,
    nextSha256: string,
  ) => boolean;
  /**
   * Whether a page of `source` would be without a text the person has saved, so
   * it must not take the place of the page on screen yet.
   */
  readonly isBehindSavedText?: (
    path: string,
    source: SandboxSource,
  ) => Promise<boolean>;
  /** Hands over how to load the page again from its file, while mounted. */
  readonly onReloadable?: (path: string, reload: () => void) => () => void;
  readonly onFrame?: (path: string, iframe: HTMLIFrameElement | null) => void;
  readonly onTextSelection?: (
    path: string,
    selection: CanvasTextSelection | null,
  ) => void;
  readonly onPageError?: (path: string, error: CanvasPageError) => void;
  readonly onRelativeLink?: (path: string, href: string) => void;
  readonly onAddError?: (path: string, error: CanvasPageError) => void;
  /** Replaces the edit shield; must shield everything except the selected text. */
  readonly renderOverlay?: (path: string, editing: boolean) => ReactNode;
  /** `canvas` is the view of a canvas around the box; an html page has none. */
  readonly renderCommentDraft?: (canvas: CommentedSurface | null) => ReactNode;
  /** Mounts what puts back the boards' texts in the undo history of `store`. */
  readonly renderTextUndo?: (store: CanvasLayoutStorePort) => ReactNode;
  /**
   * The independent commenting-mode control, for the canvas or for the board
   * a full screen header shows.
   */
  readonly renderToolbarControls?: (
    fullscreenBoard: string | null,
  ) => ReactNode;
}
/** A preload and a page waiting on media have no visible notice deadline
 * to release their place. Neither should show an error for taking too long. */
function needsSlotDeadline(
  read: DocumentRead | null,
  preloading: boolean,
): boolean {
  return preloading ? read !== null : read === "arrived";
}

function LoadingBoard({ release }: { readonly release: () => void }) {
  useReadDeadline(0, "admitted", release);
  return null;
}

const NO_PERMISSIONS = [] as const;
const noop = (): void => undefined;

/**
 * A manifest head moves on every file write in the artifact. A board reloads
 * only when a file its document can read changed: its own entry, or anything
 * outside the other boards and the layout file (a shared stylesheet or
 * asset). Even its own entry changing is absorbed when the live document
 * adopted the revision in place (a stamped comment tid).
 */
function sameBoardSourceIdentity(
  previous: Extract<SandboxSource, { kind: "artifact" }>,
  next: Extract<SandboxSource, { kind: "artifact" }>,
): boolean {
  return (
    previous.artifactId === next.artifactId &&
    previous.treePath === next.treePath &&
    previous.entryPath === next.entryPath &&
    previous.canvas === next.canvas &&
    previous.canvasLinks === next.canvasLinks &&
    previous.readSpan === next.readSpan &&
    Object.hasOwn(previous.manifest.files, previous.entryPath) &&
    Object.hasOwn(next.manifest.files, next.entryPath)
  );
}

/** Scrolls a page that waits, and its lists, to where the page on screen is. */
async function scrollAlike(
  onScreen: SandboxBridgeHost | null,
  waiting: SandboxBridgeHost,
): Promise<void> {
  const position = (await onScreen?.scrollPosition()) ?? null;
  if (position !== null) await waiting.scrollTo(position);
}

function boardSourceEquivalent(
  previous: SandboxSource,
  next: SandboxSource,
  sourceAdopted: (beforeSha256: string, afterSha256: string) => boolean,
): "unchanged" | "adopted" | null {
  if (previous.kind !== "artifact" || next.kind !== "artifact") return null;
  if (!sameBoardSourceIdentity(previous, next)) return null;
  // Only other board DOCUMENTS are unrelated: a stylesheet or data file under
  // boards/ can be read by this board and must still invalidate it.
  const otherBoardOrLayout = (file: string): boolean =>
    file !== previous.entryPath &&
    (file === "canvas.json" ||
      (file.startsWith("boards/") && /\.html?$/i.test(file)));
  for (const file of new Set([
    ...Object.keys(previous.manifest.files),
    ...Object.keys(next.manifest.files),
  ])) {
    if (file === previous.entryPath || otherBoardOrLayout(file)) continue;
    const beforeSha = Object.hasOwn(previous.manifest.files, file)
      ? previous.manifest.files[file].sha256
      : null;
    const afterSha = Object.hasOwn(next.manifest.files, file)
      ? next.manifest.files[file].sha256
      : null;
    if (beforeSha !== afterSha) return null;
  }
  const before = previous.manifest.files[previous.entryPath].sha256;
  const after = next.manifest.files[next.entryPath].sha256;
  if (before === after) return "unchanged";
  return sourceAdopted(before, after) ? "adopted" : null;
}
/** Only a board that waits for a picture follows its computer's state. */
function FailedImagesText({ images }: { readonly images: BoardImages }) {
  const waitingText = useImageWaitingText();
  useEffect(() => images.setWaitingText(waitingText), [images, waitingText]);
  const connectionReturns = useConnectionReturns();
  useEffect(() => {
    if (connectionReturns > 0) images.connectionReturned();
  }, [images, connectionReturns]);
  return null;
}
export function CanvasBoardFrame({
  path,
  title,
  source,
  events,
  fullscreen,
  mode,
  onError,
  navigation,
}: {
  readonly path: string;
  readonly title: string;
  readonly source: SandboxSource;
  readonly events: CanvasFrameEvents | null;
  readonly fullscreen: boolean;
  readonly mode: CanvasMode;
  readonly onError?: (error: CanvasPageError | null) => void;
  readonly navigation?: {
    readonly search: string;
    readonly hash: string;
    readonly visit: number;
  } | null;
}) {
  const actions = useContext(CanvasNodeContext);
  // A playing board under the comment shield is not being tried out, so its
  // page does not hear Escape before the board.
  const covered = mode === "play" && actions?.commentMode === true;
  const bridgeRef = useRef<SandboxBridgeHost | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const appliedNavigation = useRef<typeof navigation>(null);
  // What the navigation prop says RIGHT NOW, for a navigateCanvas() reply
  // that lands after the prop moved on: a cleared entry must reset the board
  // even when the clear arrived while the request was still in flight.
  const latestNavigation = useRef<typeof navigation>(null);
  // The navigation a replacement page was given while it waited behind this
  // one, so that taking the screen does not navigate it a second time.
  const waitingNavigation = useRef<{
    readonly bridge: SandboxBridgeHost;
    readonly navigation: NonNullable<typeof navigation>;
    /** The page's answer, or `null` to ask it (again). */
    readonly accepted: Promise<boolean> | null;
  } | null>(null);
  // The source of the page on screen, which trails `source` while a reload
  // keeps the old page.
  const presentedSource = useRef<SandboxSource | null>(null);
  // The live document adopted a revision in place, so its server mount still
  // holds the pre-adoption bytes.
  const adoptedDocument = useRef(false);
  const [remountEpoch, setRemountEpoch] = useState(0);
  const presentedEpoch = useRef(remountEpoch);
  const [crashed, setCrashed] = useState(false);
  const preloading = use(ReadAheadContext);
  const [read, setRead] = useState<DocumentRead | null>(null);
  const navigate = useCallback((): void => {
    latestNavigation.current = navigation;
    const bridge = bridgeRef.current;
    // A cleared navigation entry (play stopped) discards wherever the played
    // document went: the board comes back as a fresh mount of its own source.
    if (navigation === null || navigation === undefined) {
      if (
        appliedNavigation.current !== null ||
        waitingNavigation.current !== null
      ) {
        appliedNavigation.current = null;
        waitingNavigation.current = null;
        adoptedDocument.current = false;
        setRemountEpoch((epoch) => epoch + 1);
      }
      return;
    }
    if (bridge === null || navigation === appliedNavigation.current) return;
    // A query change reloads the document. An adopted document must not
    // reload from its stale mount: give it a fresh mount from the current
    // manifest, and apply the navigation once that document is ready.
    if (
      adoptedDocument.current &&
      navigation.search !== (appliedNavigation.current?.search ?? "")
    ) {
      adoptedDocument.current = false;
      setRemountEpoch((epoch) => epoch + 1);
      return;
    }
    void bridge.navigateCanvas(navigation).then((applied) => {
      if (!applied || bridgeRef.current !== bridge) return;
      if (latestNavigation.current === navigation) {
        appliedNavigation.current = navigation;
        return;
      }
      // Stopped while this request was in flight: the document just went
      // somewhere no longer wanted, so reset it like the cleared-entry
      // branch would have. A REPLACED navigation needs nothing here - its
      // own call is already pending and records itself.
      if (
        latestNavigation.current === null ||
        latestNavigation.current === undefined
      ) {
        adoptedDocument.current = false;
        setRemountEpoch((epoch) => epoch + 1);
      }
    });
  }, [navigation]);
  useEffect(navigate, [navigate]);
  const imagesRef = useRef<BoardImages | null>(null);
  const [failedImages, setFailedImages] = useState<BoardImages | null>(null);
  const onFileUnavailable = (
    src: string,
    entry: ArtifactManifestEntry | null,
  ): void => {
    if (source.kind !== "artifact") return;
    if (imagesRef.current === null) {
      imagesRef.current = new BoardImages(source.readSpan, (images) =>
        bridgeRef.current?.showImages(images),
      );
      setFailedImages(imagesRef.current);
    }
    imagesRef.current.failed(src, entry);
  };
  const reload = useCallback((): void => {
    adoptedDocument.current = false;
    setRemountEpoch((epoch) => epoch + 1);
  }, []);
  useEffect(() => events?.onReloadable?.(path, reload), [events, path, reload]);
  const connectionAway = useMaybeEpicStore(isConnectionAway, false);
  const hadBreak = useRef(false);
  useEffect(() => {
    bridgeRef.current?.setConnectionAway(connectionAway);
    if (connectionAway) hadBreak.current = true;
    else if (crashed && hadBreak.current) {
      // Once for each break, or a broken page would load over and over.
      hadBreak.current = false;
      reload();
    }
  }, [connectionAway, crashed, reload]);
  const fittedPathRef = useRef<string | null>(null);
  const onSource = useCallback(
    (served: SandboxSource | null): void => {
      presentedSource.current = served;
      events?.onSource?.(path, served);
    },
    [events, path],
  );
  const onBridge = useCallback(
    (bridge: SandboxBridgeHost | null) => {
      bridgeRef.current = bridge;
      // The failed pictures belong to the document that asked for them.
      imagesRef.current?.dispose();
      imagesRef.current = null;
      setFailedImages(null);
      // A new bridge is a freshly served document: never adopted, and sitting
      // at the bare entry URL, so a held navigation must be applied again
      // unless the document was given it while it waited off screen.
      if (bridge !== null) {
        presentedEpoch.current = remountEpoch;
        const waited = waitingNavigation.current;
        adoptedDocument.current = false;
        appliedNavigation.current =
          waited?.bridge === bridge ? waited.navigation : null;
        waitingNavigation.current = null;
        setCrashed(false);
        bridge.setConnectionAway(connectionAway);
      }
      onError?.(null);
      const served = presentedSource.current;
      let sha256: string | null = null;
      if (
        bridge !== null &&
        served?.kind === "artifact" &&
        Object.hasOwn(served.manifest.files, path)
      )
        sha256 = served.manifest.files[path].sha256;
      events?.onServedSource?.(path, sha256);
      events?.onBridge(path, bridge);
    },
    [events, path, onError, remountEpoch, connectionAway],
  );
  const finder = use(TilePageFindContext)?.adapter;
  const frameId = useId();
  // A tall board's frame does not scroll, the canvas scrolls around it.
  const onHitShown = useEffectEvent((shownAt: number) => {
    const frame = frameRef.current;
    if (frame === null) return;
    const bounds = frame.getBoundingClientRect();
    events?.onHitShown?.(
      bounds.top + (shownAt * bounds.height) / frame.clientHeight,
    );
  });
  // Hands the page of a board in full view to the tile's find bar, again at
  // each change of its status. A ref and not state: a board that loads on the
  // overview is not drawn again for a search it has no part in.
  const updateSearchedPage = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (finder === undefined || !fullscreen) return;
    let letGo: (() => void) | null = null;
    const update = (): void => {
      letGo?.();
      const bridge = bridgeRef.current;
      letGo =
        bridge?.status === "ready"
          ? finder.showPage(bridge, frameId, onHitShown)
          : null;
    };
    update();
    updateSearchedPage.current = update;
    return () => {
      updateSearchedPage.current = null;
      letGo?.();
    };
  }, [finder, frameId, fullscreen]);
  const onStatus = useCallback(
    (status: SandboxStatus) => {
      if (status === "ready") {
        setRead(null);
        void bridgeRef.current?.setMode(mode);
        void bridgeRef.current?.setCovered(covered);
        imagesRef.current?.showAll();
        navigate();
        setCrashed(false);
      }
      // The frame's own notice stands: no board is on its way.
      if (status === "unsupported") setRead(null);
      if (status === "crashed") setCrashed(true);
      updateSearchedPage.current?.();
      events?.onStatus(path, status);
    },
    [events, path, mode, covered, navigate],
  );
  const onFrame = useCallback(
    (iframe: HTMLIFrameElement | null) => {
      frameRef.current = iframe;
      events?.onFrame?.(path, iframe);
    },
    [events, path],
  );
  const onSize = useCallback(
    (size: SandboxSize) => {
      if (
        fullscreen ||
        actions === null ||
        actions.viewOnly ||
        fittedPathRef.current === path ||
        size.height === null ||
        !Number.isFinite(size.height)
      )
        return;
      const viewportHeight = frameRef.current?.clientHeight ?? 0;
      if (viewportHeight <= 0) return;
      // A page sized to the viewport (100vh) reports exactly the frame's
      // height and has no intrinsic one, so it keeps the nominal 800. A taller
      // report is real overflowing content and is kept.
      const height =
        Math.abs(size.height - viewportHeight) <= 1 ? 800 : size.height;
      fittedPathRef.current = path;
      actions.fitBoardHeight(path, Math.max(60, height));
    },
    [actions, fullscreen, path],
  );
  useEffect(() => {
    void bridgeRef.current?.setMode(mode);
  }, [mode]);
  useEffect(() => {
    void bridgeRef.current?.setCovered(covered);
  }, [covered]);
  const retainWhileReloading = useCallback(
    async (bridge: SandboxBridgeHost): Promise<boolean> => {
      if ((await events?.isBehindSavedText?.(path, source)) === true)
        return false;
      const answers = [bridge.setMode(mode), bridge.setCovered(covered)];
      if (navigation !== null && navigation !== undefined) {
        // Asked once, though the document it loads is primed too: that page's
        // own query need not read as this one (it is percent-encoded, or the
        // board rewrote it), and asking again would load yet another.
        const given = waitingNavigation.current;
        const asked =
          given?.bridge === bridge && given.navigation === navigation
            ? given.accepted
            : null;
        const accepted = asked ?? bridge.navigateCanvas(navigation);
        waitingNavigation.current = { bridge, navigation, accepted };
        answers.push(
          accepted.then((applied) => {
            if (!applied && waitingNavigation.current?.accepted === accepted)
              waitingNavigation.current = {
                bridge,
                navigation,
                accepted: null,
              };
            return applied;
          }),
        );
      } else if (waitingNavigation.current?.bridge === bridge) {
        // It went where the board is no longer asked to be. `navigate` sees
        // the cleared entry too, and starts it over.
        return false;
      }
      if (!(await Promise.all(answers)).every(Boolean)) return false;
      // An edited board stays where it was scrolled to. One started over, as
      // when play stops, begins at its top.
      if (remountEpoch === presentedEpoch.current)
        await scrollAlike(bridgeRef.current, bridge);
      return true;
    },
    [mode, covered, navigation, events, path, source, remountEpoch],
  );
  const sourceEquivalent = useCallback(
    (
      previous: SandboxSource,
      next: SandboxSource,
      isOnScreen: boolean,
    ): boolean => {
      const verdict = boardSourceEquivalent(
        previous,
        next,
        // Only the page on screen adopts a change in place. A replacement
        // still loading behind it was mounted from bytes without the change.
        (before, after) =>
          isOnScreen && events?.sourceAdopted?.(path, before, after) === true,
      );
      if (verdict === "adopted") adoptedDocument.current = true;
      return verdict !== null;
    },
    [events, path],
  );
  return (
    <>
      {needsSlotDeadline(read, preloading) && !crashed ? (
        <LoadingBoard release={() => events?.onStatus(path, "slow")} />
      ) : null}
      {crashed || (read !== null && read !== "arrived") ? (
        <AwaitedPage
          page={JSON.stringify([
            path,
            source.kind === "artifact"
              ? source.manifest.files[source.entryPath]?.sha256
              : null,
          ])}
          reader={source.kind === "artifact" ? source.readSpan : null}
          failed={read === "failing"}
          final={crashed || read === "unreachable"}
          onBoardUnavailable={
            crashed ? undefined : () => events?.onStatus(path, "unavailable")
          }
          onRetry={() => {
            setCrashed(false);
            setRemountEpoch((epoch) => epoch + 1);
          }}
        />
      ) : null}
      {failedImages === null ? null : (
        <FailedImagesText images={failedImages} />
      )}
      <SandboxFrame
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
        onStatus={onStatus}
        onDocumentRead={setRead}
        onRequestTeardown={noop}
        displayMode={fullscreen ? "fullscreen" : "inline"}
        pageNavigation={null}
        onBridge={onBridge}
        sourceEquivalent={sourceEquivalent}
        remountKey={String(remountEpoch)}
        retainWhileReloading={retainWhileReloading}
        onSource={onSource}
        onDoubleClick={(element) => events?.onDoubleClick?.(path, element)}
        onTextSelection={(selection) =>
          events?.onTextSelection?.(path, selection)
        }
        onPageError={(error) => {
          onError?.(error);
          events?.onPageError?.(path, error);
        }}
        onCanvasZoom={(gesture) => {
          const frame = frameRef.current;
          if (frame === null || fullscreen) return;
          const bounds = frame.getBoundingClientRect();
          events?.onZoom?.(gesture.delta, {
            x: bounds.left + (gesture.x * bounds.width) / frame.clientWidth,
            y: bounds.top + (gesture.y * bounds.height) / frame.clientHeight,
          });
        }}
        onCanvasPan={(gesture) => events?.onPan?.(gesture)}
        onRelativeLink={(href) => events?.onRelativeLink?.(path, href)}
        onFileUnavailable={onFileUnavailable}
        ref={onFrame}
      />
    </>
  );
}
