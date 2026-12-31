import {
  useBrowserViewport,
  type BrowserViewportPresentation,
} from "./use-browser-viewport";
import { useBrowserViewerId } from "./use-browser-viewer-id";
import { BrowserViewportFrame } from "./browser-viewport-frame";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { backoffFor } from "@traycer/protocol/host-transport/backoff";
import { RESUME_MASK_MS } from "@traycer/protocol/host-transport/remote/config";
import { Monitor, Pause, Radio, WifiOff } from "lucide-react";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import { BROWSER_DIALOG_MESSAGE_MAX_CHARS } from "@traycer/protocol/host/browser/contracts";
import {
  BrowserTileToolbar,
  BrowserTileToolbarCompact,
  type BrowserPictureInPictureControl,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import { BrowserDialogOverlay } from "./browser-dialog-overlay";
import { touchUiPlatform } from "./browser-touch-labels";
import { BrowserTouchLayer } from "./browser-touch-selection";
import { cropFrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import {
  BrowserContinueHereButton,
  BrowserNativeElsewhereSurface,
} from "./browser-native-elsewhere-surface";
import {
  offersContinueHere,
  openNativelyElsewhereSentence,
} from "./browser-native-elsewhere";
import { BrowserStartPage } from "./browser-start-page";
import { BrowserTileRebuildContext } from "./browser-tile-rebuild";
import { FocusKeepingButton } from "./focus-keeping-button";
import { OpenOnThisPhoneButton } from "./open-on-this-phone-button";
import { useBrowserAddressShortcut } from "@/lib/browser-view/tiles/browser-address-shortcut";
import { useRemoteBrowserComputerName } from "@/hooks/browser/use-remote-browser-computer-name";
import type { BrowserTileNode } from "./browser-tile-placement";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  BrowserActionRefusal,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { ScreencastSurface } from "@/components/epic-canvas/renderers/screencast-surface";
import { useScreencastTileChrome } from "@/components/epic-canvas/renderers/use-screencast-tile-chrome";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
import { readClipboardText } from "@/lib/native-clipboard";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useRegisterVisibleBrowserTile } from "@/lib/browser-view/tiles/visible-tile-registry";
import {
  isWindowBackWithoutInput,
  isWindowFocusRestore,
  isWindowUnusedSinceLoad,
} from "@/lib/browser-view/tiles/window-focus-restore";
import { compositeKey } from "@/lib/browser-view/tiles/browser-view-keys";
import {
  browserPeekFrameKey,
  getLastBrowserPeekFrame,
  isBrowserPeekFrameGenerationCurrent,
  snapshotVideoFrameIntoPeekCache,
  useRetainLastBrowserPeekFrame,
  useBrowserPeekFrameGeneration,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  useScreencastSession,
  type ScreencastLifecycle,
  type ScreencastImage,
  type ScreencastSession,
} from "@/lib/browser-view/sessions/use-screencast-session";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { cn } from "@/lib/utils";
import {
  screencastArmedInputAttributes,
  useScreencastArmedStore,
} from "@/stores/screencast-armed-store";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import { toast } from "sonner";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";

/**
 * `touch-none`: the controller translates a finger drag into wheel frames
 * itself, and it can only see the moves the browser does not consume for its
 * own panning and pinch-zoom. Touch-action governs touch and pen alone, so a
 * mouse is unaffected.
 */
const SCREENCAST_SURFACE_CLASS =
  "absolute inset-0 h-full w-full cursor-default touch-none overflow-hidden bg-background p-0 text-left outline-none";

interface BrowserPeekStatus {
  readonly label: string;
  readonly overlay: string | null;
  readonly tone: "live" | "muted" | "bad";
  readonly Icon: typeof Radio;
}

export type BrowserPeekNode = Pick<
  BrowserTileNode,
  "instanceId" | "hostId" | "sessionId" | "tabId"
> & {
  readonly initialUrl: string;
  readonly runtimeRevision: number;
};

/**
 * What the host's `complete` frame means for this tile. The host answers it for
 * every Electron-placed tab (`browser-screencast-plane.ts`'s
 * `subscribeScreencast`), because such a tab has no viewer plane there - so the
 * frame alone cannot say whether pixels are about to appear somewhere else on
 * this screen or will never appear here at all.
 *
 * - `ended` - an ordinary cast that stopped.
 * - `native-handoff` - this client is the one placing the native tab, so its
 *   own window is a beat away from showing the page.
 * - `native-elsewhere` - the tab is live in the desktop app on that host and no
 *   surface here can ever show it. Terminal, and said as such rather than
 *   dressed as a handoff that is not coming.
 */
export type BrowserPeekCompleteMeaning =
  | "ended"
  | "native-handoff"
  | "native-elsewhere";

interface BrowserPeekTileProps {
  readonly notice?: ReactNode;
  readonly scope: HostResourceScope;
  readonly node: BrowserPeekNode;
  /** Whether the tile body is actually on screen, not merely mounted. */
  readonly visible: boolean;
  readonly hostUnreachable?: boolean | undefined;
  /**
   * No `onRequestClose` here on purpose: the streamed VIEWER never retires its
   * own tile. The body owns that decision, and the picture-in-picture handoff
   * - the one path that used to close from here - closes from the adapter that
   * starts it. `onRequestCloseTab` below is not a way back in: it does not
   * retire this tile, it hands one chord to a surface that owns its row's
   * close, and the viewer that owns none passes `null`.
   */
  readonly onConvertToPip: (() => void) | null;
  /**
   * What `mod+t` means here, or `null` where the chord belongs to the page.
   *
   * Unlike `onRequestClose` above this one is NOT withheld: it does not retire
   * the tile, it asks the surface hosting it to open a tab - the streamed twin
   * of the `newTab` row a native tile gets from main's reserved-chord table.
   * The canvas passes `null` all the way down, so a canvas tile claims nothing.
   */
  readonly onRequestNewTab: (() => void) | null;
  /**
   * What `mod+w` means here, or `null` where the chord belongs to the page.
   *
   * The `closeTab` row's streamed half, non-null for exactly the surface that
   * OWNS its row's close - the Start Page panel, whose close is tombstone-first
   * and retires a row whose device may not even be reachable. The canvas passes
   * `null` and keeps the deliberate omission above intact: nothing here can
   * retire a canvas viewer's tile.
   */
  readonly onRequestCloseTab: (() => void) | null;
  readonly completeMeans: BrowserPeekCompleteMeaning;
}

// The application stream reports only a reason string. These reasons are
// emitted by native open failures and the CDP capture pump's deadlines.
const RETRYABLE_CAPTURE_FAILURES = new Set([
  "Couldn't open the tab. Try again.",
  "Screencast CDP session did not open in time",
  "Screencast CDP command timed out",
]);

interface BrowserPeekViewerState {
  readonly generation: number;
  readonly openedAtRevision: number;
  readonly end: "stopped" | "waiting" | "retrying" | null;
  readonly attempt: number;
}

export function BrowserPeekTile(props: BrowserPeekTileProps) {
  const frameGeneration = useBrowserPeekFrameGeneration();
  const revision = props.node.runtimeRevision;
  const [viewer, setViewer] = useState<BrowserPeekViewerState>({
    generation: 0,
    openedAtRevision: revision,
    end: null,
    attempt: 0,
  });
  if (viewer.end !== null && viewer.openedAtRevision !== revision) {
    setViewer({
      generation: viewer.generation + 1,
      openedAtRevision: revision,
      end: viewer.end === "stopped" ? null : "retrying",
      attempt: 0,
    });
  }
  const { generation, attempt } = viewer;
  const waitingToRetry = viewer.end === "waiting";
  const retryDelay = waitingToRetry ? backoffFor(attempt, 2_000, 30_000) : null;

  const onRetry = (): void => {
    setViewer((current) =>
      current.generation === generation && current.end === "waiting"
        ? { ...current, end: "retrying" }
        : current,
    );
  };
  const deferRetryOpen = (owner: Document): boolean => {
    if (retryDocumentVisible(owner)) return false;
    setViewer((current) =>
      current.generation === generation
        ? { ...current, end: "waiting" }
        : current,
    );
    return true;
  };
  const onStreamStarted = (): void => {
    setViewer((current) =>
      current.generation !== generation ||
      (current.end === null && current.openedAtRevision === revision)
        ? current
        : {
            ...current,
            openedAtRevision: revision,
            end: null,
            attempt: current.attempt + (current.end === "retrying" ? 1 : 0),
          },
    );
  };
  const onStreamStopped = (failure: string | null): boolean => {
    const retry =
      props.visible &&
      failure !== null &&
      RETRYABLE_CAPTURE_FAILURES.has(failure);
    setViewer((current) => {
      if (current.generation !== generation || current.end === "waiting")
        return current;
      if (retry) return { ...current, end: "waiting" };
      return current.end === "stopped"
        ? current
        : { ...current, end: "stopped" };
    });
    return retry;
  };
  const resetRetryDelay = useCallback(() => {
    setViewer((current) =>
      current.end === null && current.attempt !== 0
        ? { ...current, attempt: 0 }
        : current,
    );
  }, []);
  const onFreshPixels =
    !waitingToRetry && (attempt !== 0 || viewer.end === "retrying")
      ? resetRetryDelay
      : undefined;
  return (
    <BrowserPeekViewer
      key={compositeKey(
        browserPeekFrameKey(props.node),
        String(generation),
        String(frameGeneration),
      )}
      {...props}
      frameGeneration={frameGeneration}
      retryDelay={retryDelay}
      onRetry={onRetry}
      deferRetryOpen={viewer.end === "retrying" ? deferRetryOpen : undefined}
      onFreshPixels={onFreshPixels}
      onStreamStarted={onStreamStarted}
      onStreamStopped={onStreamStopped}
    />
  );
}

interface BrowserPeekViewerProps extends BrowserPeekTileProps {
  readonly frameGeneration: number;
  readonly retryDelay: number | null;
  readonly onRetry: () => void;
  readonly deferRetryOpen: ((owner: Document) => boolean) | undefined;
  readonly onFreshPixels: (() => void) | undefined;
  readonly onStreamStarted: () => void;
  readonly onStreamStopped: (failure: string | null) => boolean;
}

function isScreencastInputPress(event: SyntheticEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest(
      "[data-screencast-surface], [data-selection-handle]",
    ) !== null
  );
}

function useScreencastInputHold(
  agentHoldsInput: boolean,
  refs: ScreencastSession["refs"],
): void {
  useLayoutEffect(() => {
    if (!agentHoldsInput) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused === refs.imeInputRef.current)
      focused.blur();
  }, [agentHoldsInput, refs]);
}

function retryDocumentVisible(owner: Document): boolean {
  return owner === document
    ? isDocumentVisible()
    : owner.visibilityState !== "hidden";
}

function scheduleBrowserPeekRetry(
  owner: Document,
  delay: number,
  retry: () => void,
): () => void {
  let timer: number | null = null;
  const cancel = (): void => {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
  };
  const schedule = (): void => {
    if (!retryDocumentVisible(owner)) {
      cancel();
    } else if (timer === null) {
      timer = window.setTimeout(() => {
        timer = null;
        if (retryDocumentVisible(owner)) retry();
      }, delay);
    }
  };
  const unsubscribe =
    owner === document ? subscribeDocumentVisibility(schedule) : null;
  if (unsubscribe === null)
    owner.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    if (unsubscribe === null)
      owner.removeEventListener("visibilitychange", schedule);
    else unsubscribe();
    cancel();
  };
}

function useBrowserPeekRecovery(
  session: ScreencastSession,
  props: BrowserPeekViewerProps,
  crashed: boolean,
): boolean {
  const { tileRef } = session.refs;
  const { retryDelay: delay, onRetry } = props;
  const visible = props.visible && !crashed;
  const retryIfSelected = useEffectEvent(() => {
    if (visible && delay !== null) onRetry();
  });
  useEffect(() => {
    const owner = tileRef.current?.ownerDocument;
    if (owner === undefined || !visible || delay === null) return;
    return scheduleBrowserPeekRetry(owner, delay, () => retryIfSelected());
  }, [delay, tileRef, visible]);
  return useReconnectingMarker(
    visible && session.presentation === "held",
    session.inputRoute,
    session.lifecycle === "stale",
  );
}

function viewportSnapshotKey(viewport: BrowserViewportPresentation): string {
  const control = viewport.controller;
  return JSON.stringify([
    viewport.paintedSize,
    viewport.guestViewport,
    viewport.nativeShape,
    viewport.agentHoldsSize,
    viewport.agentHoldsInput,
    control?.state,
    control?.size,
    control?.expanded,
    control?.previewScale,
    control?.previewScaleSetting,
    control?.previewOrigin,
    control?.ratio,
    control?.resizeScale,
    control?.fitOwnedHere,
    control?.pending,
    control?.resetsToFit,
    control?.disabled,
    control?.error,
  ]);
}

function useHeldViewport(
  viewport: BrowserViewportPresentation,
  held: boolean,
  sessions: BrowserSessionsState | null,
): {
  readonly viewport: BrowserViewportPresentation;
  readonly holding: boolean;
} {
  const key = viewportSnapshotKey(viewport);
  const [last, setLast] = useState({ key, viewport });
  const awaitingViewport =
    !held &&
    sessions?.supportsNativeBrowserShape === true &&
    last.viewport.controller !== null &&
    viewport.controller === null;
  if (!held && !awaitingViewport && last.key !== key)
    setLast({ key, viewport });
  if (!held && !awaitingViewport) return { viewport, holding: false };
  return { viewport: last.viewport, holding: true };
}

function disabledViewport(
  viewport: BrowserViewportPresentation,
  disabled: boolean,
  session: ScreencastSession,
  sessions: BrowserSessionsState | null,
): BrowserViewportPresentation {
  if (!disabled || viewport.controller === null) return viewport;
  // While the agent's size holds, a viewer can magnify the local picture
  // without changing the host page.
  const canPreview =
    viewport.agentHoldsSize &&
    sessions?.lifecycle === "live" &&
    session.presentation === "live" &&
    session.inputAccess === "all";
  const noop = (): void => {};
  return {
    ...viewport,
    controller: {
      ...viewport.controller,
      disabled: true,
      open: canPreview ? viewport.controller.open : null,
      claim: noop,
      setPreviewScale: canPreview ? viewport.controller.setPreviewScale : noop,
      setRatio: noop,
      setRatioLocked: noop,
      reset: () => Promise.resolve(),
      resize: () => Promise.resolve(),
    },
  };
}

function BrowserPeekViewer(props: BrowserPeekViewerProps) {
  const { node, visible } = props;
  const coarsePointer = useCoarsePointer();
  const viewerId = useBrowserViewerId(node.instanceId);
  const hostEntry = useHostDirectoryEntry(node.hostId);
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(hostEntry, auth);
  useRegisterVisibleBrowserTile({
    hostId: node.hostId,
    sessionId: node.sessionId,
    tabId: node.tabId,
    visible,
  });
  const frameCacheKey = browserPeekFrameKey(node);
  const browserSessions = useMaybeBrowserSessionsContext();
  const viewport = useBrowserViewport({
    hostId: node.hostId,
    sessionId: node.sessionId,
    tabId: node.tabId,
    instanceId: node.instanceId,
    visible,
    disabled: client === null,
    pageZoom: 1,
    native: false,
    registrationId: null,
  });
  const { viewport: presentedViewport, holding } = useHeldViewport(
    viewport,
    props.hostUnreachable === true,
    browserSessions,
  );
  const agentHoldsInput = presentedViewport.agentHoldsInput;
  const snapshot = useVideoSnapshot(frameCacheKey, props.frameGeneration);
  const { crashed, promptAnswerMaxChars, sessionProfile } = peekedTabState(
    browserSessions,
    node,
  );
  const session = useScreencastSession({
    client,
    captureArea: viewport.captureArea,
    scope: props.scope,
    onRequestNewTab: props.onRequestNewTab,
    onRequestCloseTab: props.onRequestCloseTab,
    hostId: node.hostId,
    sessionId: node.sessionId,
    tabId: node.tabId,
    viewerId,
    agentHoldsInput,
    visible,
    openingLayout: viewport.openingPending ? viewport.openingLayout : undefined,
    hasRetainedPicture: snapshot.image !== null,
    suppressSubscription: crashed || props.retryDelay !== null,
    onFreshPixels: props.onFreshPixels,
    deferRetryOpen: props.deferRetryOpen,
    hostUnreachable: holding,
    captureDormantSnapshot: snapshot.capture,
    onJpegPresented: snapshot.notePresented,
    onStreamStarted: props.onStreamStarted,
    onStreamStopped: props.onStreamStopped,
  });
  const { openingPending, endOpening } = viewport;
  const { awaitingOwnSize } = session;
  useEffect(() => {
    if (openingPending && !awaitingOwnSize) endOpening();
  }, [openingPending, awaitingOwnSize, endOpening]);
  const { image, navState, armedEpoch, dialog } = session;
  const noteLatest = snapshot.noteLatest;
  useLayoutEffect(() => {
    noteLatest(image);
  }, [image, noteLatest]);
  const showReconnecting = useBrowserPeekRecovery(session, props, crashed);
  const { tileRef, viewportRef } = session.refs;
  useScreencastInputHold(agentHoldsInput, session.refs);
  const inputOwnerId =
    armedEpoch === null
      ? null
      : compositeKey(node.hostId, node.sessionId, node.tabId, node.instanceId);

  // `releaseForwardedPageKeys` is published with the claim rather than looked
  // up later: the keybinding provider fires app-forwarded actions while a tile
  // is armed, and the only tile it may ever tell about that is the one holding
  // the claim it read.
  const releaseForwardedPageKeys = session.releaseForwardedPageKeys;
  useLayoutEffect(() => {
    if (inputOwnerId === null) return;
    const store = useScreencastArmedStore.getState();
    store.claim(inputOwnerId, releaseForwardedPageKeys);
    return () => {
      useScreencastArmedStore.getState().release(inputOwnerId);
    };
  }, [inputOwnerId, releaseForwardedPageKeys]);

  const hostLabel = peekHostLabel(hostEntry, node.hostId);
  const status = useMemo(
    () =>
      browserPeekStatus({
        lifecycle: session.lifecycle,
        visible,
        details: session.details,
        completeMeans: props.completeMeans,
        hostLabel,
        canReopenTabHere:
          (browserSessions?.reopenTabHere ?? null) !== null &&
          offersContinueHere(
            browserSessions?.items.find(
              (item) => item.sessionId === node.sessionId,
            ),
          ),
        showReconnecting,
      }),
    [
      session.details,
      session.lifecycle,
      showReconnecting,
      visible,
      props.completeMeans,
      hostLabel,
      browserSessions,
      node.sessionId,
    ],
  );

  const { hasTextFocusSupport } = session;
  const unavailable = crashed || session.presentation === "unavailable";
  const access = presentedViewport.inputDisabled ? "none" : session.inputAccess;
  const inputDisabled = access !== "all";
  const visibleViewport = disabledViewport(
    presentedViewport,
    inputDisabled,
    session,
    browserSessions,
  );
  // A touch viewer that follows page focus hands nothing on from the bar: an
  // accepted address only dismisses its keyboard.
  const blurAddress = useCallback(() => {
    const tile = tileRef.current;
    const focused = tile?.ownerDocument.activeElement;
    if (focused instanceof HTMLInputElement && tile?.contains(focused))
      focused.blur();
  }, [tileRef]);
  // `navigationsEnded` when Enter on the start page asked for the keyboard.
  const pageFocusOwedAtEndCountRef = useRef<number | null>(null);
  const navigationDisabled = access === "none";
  const chrome = useScreencastTileChrome({
    profile: sessionProfile,
    navState,
    navigationsEnded: session.navigationsEnded,
    initialUrl: node.initialUrl,
    disabled: navigationDisabled,
    onNavigateUrl: (url) => {
      if (navigationDisabled) return false;
      session.requestNav({ kind: "navigate", url });
      return true;
    },
    onBack: () => {
      session.requestNav({ kind: "goBack" });
    },
    onForward: () => {
      session.requestNav({ kind: "goForward" });
    },
    onReload: () => {
      session.requestNav({ kind: "reload" });
    },
    focusPage: () => {
      if (coarsePointer && hasTextFocusSupport()) {
        blurAddress();
        return;
      }
      const keyInput = session.refs.imeInputRef.current;
      if (keyInput === null) return;
      if (keyInput.disabled) {
        pageFocusOwedAtEndCountRef.current = session.navigationsEnded;
        return;
      }
      keyInput.focus();
    },
  });

  // Focus in the address field must also drop any page keys still forwarded to
  // the screencast, so typing a URL does not reach the remote page.
  const remoteComputerName = useRemoteBrowserComputerName(node.hostId);
  const controller: TileController = {
    ...chrome.controller,
    computerName: remoteComputerName,
    viewport: visibleViewport.controller,
    onAddressFocusChange: (focused: boolean) => {
      if (focused) session.releaseForwardedPageKeys();
      // Leaving the bar is the person moving focus themselves, which cancels
      // a hand-off that Enter on the start page still owes.
      else pageFocusOwedAtEndCountRef.current = null;
      chrome.onAddressFocusChange(focused);
    },
  };
  const showStartPage = chrome.controller.url === DEFAULT_BROWSER_TILE_URL;
  // Enter on the start page owes the page the keyboard: the key input is
  // disabled there, and the stream briefly reports the start page again as a
  // load begins. The debt is paid once the navigation it started ends on a
  // page. It is dropped if that navigation ends back on the start page, or if
  // the person leaves the bar first, so focus never moves under them. Support
  // is read when it is paid: Enter can come before the stream says.
  const navigationsEnded = session.navigationsEnded;
  useEffect(() => {
    const owedAt = pageFocusOwedAtEndCountRef.current;
    if (owedAt === null || owedAt === navigationsEnded) return;
    pageFocusOwedAtEndCountRef.current = null;
    if (coarsePointer && hasTextFocusSupport()) blurAddress();
    else if (!showStartPage) session.refs.imeInputRef.current?.focus();
  }, [
    navigationsEnded,
    showStartPage,
    session.refs,
    hasTextFocusSupport,
    coarsePointer,
    blurAddress,
  ]);
  useBrowserAddressShortcut({
    enabled: visible && !chrome.controller.disabled,
    tileRef,
    focusAddress: chrome.controller.focusAddress,
  });
  // Taking Fit re-lays the page out. A press still on its way to the host
  // would then land on a layout that is gone, and the host refuses it, so the
  // claim waits for that press.
  const claimFitOn = (event: SyntheticEvent): void => {
    if (session.pageInputAccess !== "all") return;
    if (
      viewport.nativeShape &&
      viewport.controller?.state.fitOwnerId === viewerId
    )
      return;
    if (event.type === "wheel" && !viewport.nativeShape) return;
    session.afterPressReachesHost(() => viewport.onInteraction(event));
  };

  const inDesktopApp = useDesktopWindowId() !== null;
  const keyboard = screencastKeyboardInput({
    session,
    inputOwnerId,
    showStartPage,
    agentHoldsInput,
    unavailable,
    claimFitOn,
  });
  return (
    <div
      ref={tileRef}
      className="flex h-full w-full flex-col bg-canvas text-foreground"
      onPointerDownCapture={(event) => {
        // The page and selection handles register their press on pointer down.
        // Wait until it bubbles so Fit sees the new press.
        if (!isScreencastInputPress(event)) claimFitOn(event);
      }}
      onPointerDown={(event) => {
        if (isScreencastInputPress(event)) claimFitOn(event);
      }}
      onFocusCapture={(event) => {
        // Focus the window hands around on its way back is nobody using the
        // tile; only a press or a key is.
        if (
          isWindowFocusRestore(event.target) ||
          isWindowBackWithoutInput() ||
          (inDesktopApp && isWindowUnusedSinceLoad())
        )
          return;
        claimFitOn(event);
      }}
      onKeyDownCapture={(event) => {
        if (event.target !== session.refs.imeInputRef.current)
          claimFitOn(event);
      }}
      data-testid={`browser-peek-tile-${node.instanceId}`}
    >
      {coarsePointer ? (
        <div className="flex items-center">
          <div className="min-w-0 flex-1">
            <BrowserTileToolbarCompact
              controller={controller}
              loading={navState.loading}
              openOnPhone={
                <>
                  <BrowserFieldPasteButton session={session} />
                  <OpenOnThisPhoneButton
                    hostEntry={hostEntry}
                    scope={props.scope}
                    hostId={node.hostId}
                    url={chrome.controller.url}
                    streamClient={client}
                  />
                </>
              }
            />
          </div>
          <CompactReconnectingMarker visible={showReconnecting} />
        </div>
      ) : (
        <ScreencastPeekChromeBar
          controller={controller}
          pictureInPicture={{
            // Both halves of today's gate: a placement with nowhere to put a
            // picture-in-picture window supplies no callback, and a tile with
            // no stream client cannot hand one off either.
            disabled: props.onConvertToPip === null || client === null,
            convert: () => props.onConvertToPip?.(),
          }}
          loading={navState.loading}
          status={status}
          continueHere={
            <HeadlessContinueHere
              sessionId={node.sessionId}
              tabId={node.tabId}
            />
          }
        />
      )}
      <BrowserViewportFrame
        controlsDisabled={session.inputAccess !== "all"}
        notice={props.notice}
        viewport={visibleViewport}
        surfaceRef={null}
        focusTarget={session.textFieldTarget}
        focusRect={session.textFieldRect}
        caretRect={session.textFieldCaret}
        keyboardInputRef={session.refs.imeInputRef}
        keyboardPanRef={session.refs.keyboardPanRef}
        pinnedKeyboardInput={keyboard.pinned}
        onPinchStart={session.cancelTouchForPinch}
      >
        <div
          ref={viewportRef}
          className={cn(
            "relative h-full w-full min-h-0 cursor-default overflow-hidden bg-background p-0 text-left outline-none",
            armedEpoch !== null && "ring-2 ring-primary ring-inset",
          )}
        >
          <PeekNativeElsewhereGate
            sessionId={node.sessionId}
            tabId={node.tabId}
            streamComplete={session.lifecycle === "complete"}
            completeMeans={props.completeMeans}
          >
            {showStartPage && !unavailable ? (
              <BrowserStartPage
                scope={props.scope}
                hostId={node.hostId}
                browserRunsOnHost
                visible={visible}
                onNavigate={chrome.navigateToUrl}
              />
            ) : null}
            <ScreencastPeekSurface
              session={session}
              claimFitOn={claimFitOn}
              retryOpeningFit={viewport.retryOpeningFit}
              visible={visible}
              unavailable={unavailable}
              agentHoldsInput={agentHoldsInput}
              overlay={status.overlay}
              showStartPage={showStartPage}
              keyboardInput={keyboard.inline}
              videoSnapshot={retainedPicture(
                snapshot.image,
                snapshot.paintedJpeg,
                image,
              )}
            />
            {unavailable ? (
              <UnavailableSurface
                key={String(crashed)}
                crashed={crashed}
                node={node}
                viewerId={viewerId}
                agentHoldsSize={presentedViewport.agentHoldsSize}
                recover={browserSessions?.retryCrashedTab}
                retryCapture={session.retry}
              />
            ) : null}
            {showStartPage || dialog === null ? null : (
              <BrowserDialogOverlay
                key={dialog.generation}
                dialog={dialog}
                sheet={coarsePointer}
                acceptOnEnter={false}
                promptAnswerMaxChars={promptAnswerMaxChars}
                onRespond={session.respondToDialog}
                onCloseAutoFocus={(event) => {
                  // The key input is the page's only by a tap's answer.
                  if (hasTextFocusSupport()) event.preventDefault();
                }}
              />
            )}
          </PeekNativeElsewhereGate>
        </div>
      </BrowserViewportFrame>
    </div>
  );
}

interface HeldVideoSnapshot {
  readonly src: string;
  readonly jpeg: ScreencastImage | null;
}

function useVideoSnapshot(key: string, generation: number) {
  const lastJpeg = useRef<ScreencastImage | null>(null);
  const [image, setImage] = useState<HeldVideoSnapshot | null>(() => {
    const frame = getLastBrowserPeekFrame(key);
    return frame === null ? null : { src: frame.src, jpeg: null };
  });
  const [paintedJpeg, setPaintedJpeg] = useState<ScreencastImage | null>(null);
  useRetainLastBrowserPeekFrame(key, paintedJpeg, generation);
  const noteLatest = useCallback((next: ScreencastImage | null) => {
    lastJpeg.current = next;
  }, []);
  const capture = useCallback(
    (video: HTMLVideoElement, active: boolean) => {
      if (!isBrowserPeekFrameGenerationCurrent(generation)) return;
      const before = getLastBrowserPeekFrame(key);
      snapshotVideoFrameIntoPeekCache(key, video, active);
      if (!active || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      const frame = getLastBrowserPeekFrame(key);
      if (frame !== null && frame !== before)
        setImage({ src: frame.src, jpeg: lastJpeg.current });
    },
    [key, generation],
  );
  const notePresented = useCallback((presented: ScreencastImage) => {
    setPaintedJpeg(presented);
    setImage((current) =>
      current !== null && current.jpeg !== presented ? null : current,
    );
  }, []);
  return { noteLatest, image, paintedJpeg, capture, notePresented };
}

function retainedPicture(
  snapshot: HeldVideoSnapshot | null,
  paintedJpeg: ScreencastImage | null,
  currentJpeg: ScreencastImage | null,
): string | null {
  if (snapshot !== null) return snapshot.src;
  return currentJpeg !== paintedJpeg ? (paintedJpeg?.src ?? null) : null;
}

function peekedTabState(
  sessions: BrowserSessionsState | null,
  node: BrowserPeekNode,
) {
  const session = sessions?.items.find(
    (item) => item.sessionId === node.sessionId,
  );
  const tab = session?.tabs.find((candidate) => candidate.tabId === node.tabId);
  return {
    // The toolbar must not describe saved logins for an isolated session.
    sessionProfile: session?.profile ?? ("primary" as const),
    crashed: tab?.status === "crashed",
    // Only the native dialog route limits prompt answers.
    promptAnswerMaxChars:
      (tab?.boundWindowId ?? null) === null
        ? null
        : BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  };
}

function useReconnectingMarker(
  held: boolean,
  route: ScreencastSession["inputRoute"],
  masked: boolean,
): boolean {
  const [elapsed, setElapsed] = useState(false);
  const lastPeerEnd = useRef(-Infinity);
  const lossStarted = useRef<number | null>(null);
  if (!held && elapsed) setElapsed(false);
  useLayoutEffect(() => {
    if (held || route !== "peer") return;
    return () => {
      lastPeerEnd.current = performance.now();
    };
  }, [held, route]);
  useLayoutEffect(() => {
    if (!held) {
      lossStarted.current = null;
      return;
    }
    const now = performance.now();
    // A remote hold is reported after the mask. Count only the portion
    // during which the peer could not deliver input to the displayed page.
    const start = masked
      ? Math.max(now - RESUME_MASK_MS, lastPeerEnd.current)
      : now;
    lossStarted.current = Math.min(lossStarted.current ?? now, start);
    const remaining = 5_000 - (now - lossStarted.current);
    if (remaining <= 0) {
      setElapsed(true);
      return;
    }
    const timer = window.setTimeout(() => setElapsed(true), remaining);
    return () => window.clearTimeout(timer);
  }, [held, masked]);
  return held && elapsed;
}

function CompactReconnectingMarker(props: { readonly visible: boolean }) {
  if (!props.visible) return null;
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground">
      Reconnecting
    </span>
  );
}

// Ready inventory retires the crash button even before the request settles.
// Its reply must never restart an already live stream.
function UnavailableSurface(props: {
  readonly crashed: boolean;
  readonly node: BrowserPeekNode;
  readonly viewerId: string;
  readonly agentHoldsSize: boolean;
  readonly recover: BrowserSessionsState["retryCrashedTab"];
  readonly retryCapture: () => void;
}) {
  const [request, setRequest] = useState<
    "pending" | BrowserActionRefusal | null
  >(null);
  const { end: endRebuild } = useContext(BrowserTileRebuildContext);
  const { node, recover } = props;
  const pending = request === "pending";
  const retry = (): void => {
    if (!props.crashed) return props.retryCapture();
    if (recover === undefined || pending || props.agentHoldsSize) return;
    setRequest("pending");
    endRebuild();
    void recover(node.sessionId, node.tabId, props.viewerId).then(
      () => setRequest(null),
      (error: unknown) =>
        setRequest(error instanceof BrowserActionRefusal ? error : null),
    );
  };
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-center">
      <p>Couldn't show this tab.</p>
      {request !== null && !pending ? <p>{request.message}</p> : null}
      <Button
        type="button"
        onClick={retry}
        disabled={
          pending ||
          (props.crashed && (props.agentHoldsSize || recover === undefined))
        }
      >
        {pending ? (
          <AgentSpinningDots
            className={undefined}
            testId="browser-crash-retry-spinner"
            variant={undefined}
          />
        ) : null}
        Retry
      </Button>
    </div>
  );
}

function BrowserFieldPasteButton({
  session,
}: {
  readonly session: ScreencastSession;
}) {
  if (!session.canPasteToField) return null;
  return (
    <FocusKeepingButton
      ref={undefined}
      variant="ghost"
      size="sm"
      onClick={() => {
        const paste = session.preparePaste();
        void Promise.resolve()
          .then(() => readClipboardText())
          .then(paste, () => toast.error("Could not read the clipboard."));
      }}
    >
      Paste
    </FocusKeepingButton>
  );
}

/**
 * The stream's children, or Continue here in their place once the host has
 * answered that this tab is drawn in a desktop app elsewhere and offers to
 * reopen it here, on a session the person opened.
 */
function PeekNativeElsewhereGate(props: {
  readonly sessionId: string;
  readonly tabId: string;
  readonly streamComplete: boolean;
  readonly completeMeans: BrowserPeekCompleteMeaning;
  readonly children: ReactNode;
}) {
  const browserSessions = useMaybeBrowserSessionsContext();
  const reopenTabHere = browserSessions?.reopenTabHere ?? null;
  const session = browserSessions?.items.find(
    (item) => item.sessionId === props.sessionId,
  );
  if (
    !props.streamComplete ||
    props.completeMeans !== "native-elsewhere" ||
    reopenTabHere === null ||
    !offersContinueHere(session)
  ) {
    return props.children;
  }
  const tab = session?.tabs.find(
    (candidate) => candidate.tabId === props.tabId,
  );
  // A dormant sibling shares the live Electron runtime of whatever tab holds
  // another device's window, so fall back to that sibling's placement label.
  const nativePlacement =
    tab?.nativePlacement ??
    session?.tabs.find((candidate) => candidate.nativePlacement !== null)
      ?.nativePlacement ??
    null;
  return (
    <BrowserNativeElsewhereSurface
      sessionId={props.sessionId}
      tabId={props.tabId}
      nativePlacement={nativePlacement}
      targetWindowId={null}
      reopenTabHere={reopenTabHere}
    />
  );
}

function screencastKeyboardInput({
  session,
  inputOwnerId,
  showStartPage,
  agentHoldsInput,
  unavailable,
  claimFitOn,
}: {
  readonly session: ScreencastSession;
  readonly inputOwnerId: string | null;
  readonly showStartPage: boolean;
  readonly agentHoldsInput: boolean;
  readonly unavailable: boolean;
  readonly claimFitOn: (event: SyntheticEvent) => void;
}): { readonly pinned: ReactNode; readonly inline: ReactNode } {
  // Android can reveal the textarea after resize and iOS on the first
  // insertion. Neither reveal should scroll the picture off the remote field.
  const pinKeyboard = getMobileAppPlatform() !== null;
  const keyInputProps = {
    ...(inputOwnerId === null
      ? {}
      : screencastArmedInputAttributes(inputOwnerId)),
    autoComplete: "off",
    autoCapitalize: "none",
    autoCorrect: "off",
    spellCheck: false,
    // Without a hint the soft keyboard's action key can be "Next", which moves
    // focus to the app's next field instead of sending Enter to the page.
    enterKeyHint: "enter" as const,
    disabled: showStartPage || agentHoldsInput || unavailable,
    "aria-disabled": session.pageInputAccess !== "all" || undefined,
    className: "pointer-events-none absolute left-0 top-0 size-px opacity-0",
    ...session.imeHandlers,
  };
  const keyboardInput = (
    <textarea
      ref={session.refs.imeInputRef}
      aria-label="Browser IME input"
      {...keyInputProps}
      onKeyDown={(event) => {
        session.imeHandlers.onKeyDown(event);
        // A printable key sends its text on input, after the browser decides
        // whether the key types or starts a composition.
        if (event.key.length !== 1 || event.defaultPrevented) claimFitOn(event);
      }}
      onInput={(event) => {
        session.imeHandlers.onInput(event);
        claimFitOn(event);
      }}
    />
  );
  if (!pinKeyboard) return { inline: keyboardInput, pinned: null };
  return {
    inline: null,
    pinned: session.lifecycle === "complete" ? null : keyboardInput,
  };
}

interface ScreencastPeekSurfaceProps {
  readonly retryOpeningFit: BrowserViewportPresentation["retryOpeningFit"];
  readonly claimFitOn: (event: SyntheticEvent) => void;
  readonly session: ScreencastSession;
  readonly visible: boolean;
  readonly unavailable: boolean;
  readonly agentHoldsInput: boolean;
  readonly overlay: string | null;
  readonly showStartPage: boolean;
  readonly keyboardInput: ReactNode;
  readonly videoSnapshot: string | null;
}

function visiblePagePresentation(
  props: ScreencastPeekSurfaceProps,
): ScreencastSession["presentation"] | null {
  if (
    !props.visible ||
    props.unavailable ||
    props.showStartPage ||
    props.session.lifecycle === "complete"
  )
    return null;
  return props.session.presentation;
}

/**
 * Whether the visible page shows the opening loader, and the held picture
 * it shows otherwise: none until the opening's own picture is up, since a
 * held one is of an earlier layout.
 */
function openingSurface(
  props: ScreencastPeekSurfaceProps,
  presentation: ScreencastSession["presentation"] | null,
): { readonly loader: boolean; readonly videoSnapshot: string | null } {
  const fitting = props.session.awaitingOwnSize && presentation !== "opening";
  return {
    loader: presentation !== null && (fitting || presentation === "opening"),
    videoSnapshot: fitting ? null : props.videoSnapshot,
  };
}

function fieldEditStatus(
  session: ScreencastSession,
  presentation: ScreencastSession["presentation"] | null,
): string | null {
  // Navigation may bring the loader back during a notice. Keep the
  // warning visible there without exposing a previous field's draft.
  if (
    presentation !== "live" &&
    presentation !== "held" &&
    !(presentation === "opening" && session.fieldEditConflict)
  )
    return null;
  if (session.fieldEditConflict)
    return "The field changed. Some typing wasn’t sent.";
  if (session.fieldDraft === "") return "Typing not sent yet.";
  if (session.fieldDraft !== null)
    return `Not sent yet: “${session.fieldDraft}”`;
  return session.composing ? "Composing text…" : null;
}

function OpeningStatus({
  session,
  disabled,
  retry,
}: {
  readonly session: ScreencastSession;
  readonly disabled: boolean;
  readonly retry: BrowserViewportPresentation["retryOpeningFit"];
}) {
  return (
    <>
      <span role="status" className="sr-only">
        Connecting
      </span>
      {session.awaitingOwnSize &&
      session.inputAccess !== "none" &&
      !disabled &&
      retry !== null ? (
        <RetryOpeningFit retry={retry} tileRef={session.refs.tileRef} />
      ) : null}
    </>
  );
}

// Elapsed time offers another attempt. Only the applied layout and its
// painted picture can retire the loader.
const FIT_RETRY_DELAY_MS = 5_000;

function RetryOpeningFit({
  retry,
  tileRef,
}: {
  readonly retry: NonNullable<BrowserViewportPresentation["retryOpeningFit"]>;
  readonly tileRef: ScreencastSession["refs"]["tileRef"];
}) {
  const [phase, setPhase] = useState<"waiting" | "ready" | "sent">("waiting");
  useEffect(() => {
    const owner = tileRef.current?.ownerDocument;
    if (phase === "ready" || !owner) return;
    return scheduleBrowserPeekRetry(owner, FIT_RETRY_DELAY_MS, () =>
      setPhase("ready"),
    );
  }, [phase, tileRef]);
  if (phase === "waiting") return null;
  const disabled = phase !== "ready" || retry.settling;
  return (
    <Button
      type="button"
      data-viewport-action=""
      className="absolute left-1/2 top-1/2 z-10 mt-8 -translate-x-1/2 aria-disabled:opacity-50"
      aria-disabled={disabled}
      onClick={(event) => {
        if (
          disabled ||
          !retryDocumentVisible(event.currentTarget.ownerDocument)
        )
          return;
        if (retry.send()) setPhase("sent");
      }}
    >
      Retry Fit
    </Button>
  );
}

/** The pixels and everything that reaches them. */
function ScreencastPeekSurface(props: ScreencastPeekSurfaceProps) {
  const session = props.session;
  const presentation = visiblePagePresentation(props);
  const opening = openingSurface(props, presentation);
  const fieldStatus = fieldEditStatus(session, presentation);
  const { overlayButtonRef } = session.refs;
  const frameSize = session.frameSize;
  // During a recoverable hold the same IME must keep the keyboard and focus.
  const controlsDisabled = props.agentHoldsInput || props.unavailable;
  const pageDisabled = session.pageInputAccess !== "all";
  // The touch UI draws, and claims Back, only on a tile that is on screen and
  // takes this viewer's input.
  const touchUiInteractive =
    props.visible && !controlsDisabled && !pageDisabled;
  return (
    <>
      <button
        ref={overlayButtonRef}
        type="button"
        hidden={props.showStartPage}
        disabled={controlsDisabled}
        aria-disabled={pageDisabled || undefined}
        tabIndex={controlsDisabled || pageDisabled ? -1 : undefined}
        className={SCREENCAST_SURFACE_CLASS}
        aria-label="Browser screencast controls"
        data-history-gesture-owner=""
        data-screencast-surface=""
        onWheel={props.claimFitOn}
        {...session.overlayHandlers}
      >
        <ScreencastSurface
          session={session}
          showLoader={opening.loader}
          videoSnapshot={opening.videoSnapshot}
        />
        {props.overlay === null ? null : (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded border border-border bg-popover/95 px-3 py-2 text-ui-sm text-popover-foreground shadow-sm">
            {props.overlay}
          </div>
        )}
        {import.meta.env.DEV && frameSize !== null ? (
          <div className="pointer-events-none absolute left-3 top-3 rounded-sm bg-background/80 px-2 py-1 font-mono text-ui-xs text-muted-foreground">
            {frameSize.width} x {frameSize.height}
          </div>
        ) : null}
      </button>
      {props.showStartPage ? null : (
        // Beside the overlay button, not in it: the handles, bar and menu are
        // controls of their own, and a press on them is not a page touch.
        <BrowserTouchLayer
          gestures={session.touchGestures}
          frameSize={frameSize}
          platform={touchUiPlatform()}
          interactive={touchUiInteractive}
          fieldCaret={session.textFieldCaret}
          onBeginHandle={session.beginTouchSelectionHandle}
          onMoveHandle={session.moveTouchSelectionHandle}
          onEndHandle={session.endTouchSelectionHandle}
          onAction={session.chooseTouchMenuAction}
          onDismissMenu={session.dismissTouchMenu}
          onDismissSelection={session.dismissTouchSelection}
          cropShownFrame={(region) => {
            const source = session.video.active
              ? session.refs.videoRef.current
              : session.refs.imageRef.current;
            return source === null || frameSize === null
              ? null
              : cropFrameRegion(source, frameSize, region);
          }}
        />
      )}
      {opening.loader ? (
        <OpeningStatus
          session={session}
          disabled={controlsDisabled}
          retry={props.retryOpeningFit}
        />
      ) : null}
      {props.keyboardInput}
      {fieldStatus !== null ? (
        <div
          aria-live="polite"
          className="pointer-events-none absolute right-3 top-3 rounded-sm bg-background/90 px-2 py-1 text-ui-xs text-muted-foreground"
        >
          {fieldStatus}
        </div>
      ) : null}
    </>
  );
}

function ScreencastPeekChromeBar(props: {
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl;
  readonly loading: boolean;
  readonly status: BrowserPeekStatus;
  readonly continueHere: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-col border-b border-border">
      <div className="flex min-h-0 items-center">
        <div className="min-w-0 flex-1 [&>div]:border-b-0">
          <BrowserTileToolbar
            controller={props.controller}
            loading={props.loading}
            pictureInPicture={props.pictureInPicture}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2 pr-2">
          {props.continueHere}
          {props.status.label === "" ? null : (
            <div
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-sm border px-2 py-1 text-ui-xs",
                peekStatusToneClass(props.status.tone),
              )}
            >
              <props.status.Icon className="size-3.5" aria-hidden />
              <span>{props.status.label}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function peekStatusToneClass(tone: BrowserPeekStatus["tone"]): string {
  if (tone === "live") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (tone === "bad") {
    return "border-destructive/30 bg-destructive/10 text-destructive";
  }
  return "border-border bg-foreground/8 text-muted-foreground";
}

/**
 * The directory's name for the machine a tile is bound to, falling back to the
 * id, exactly as the Start Page names a device. Only the `native-elsewhere`
 * overlay reads it, and that overlay is the one place a tile has to name a
 * machine the reader cannot infer from the surface.
 */
function peekHostLabel(
  hostEntry: HostDirectoryEntry | null,
  hostId: string,
): string {
  return hostNameFromLabel(hostEntry?.label ?? null, hostId);
}

/**
 * Continue here for a streamed tab on a desktop the session's host accepted
 * as a place for its tabs, while the session runs headless at home: the page
 * comes back as a real tab in this window. Never below browser.sessions@2.5,
 * and never on a desktop the host has not accepted. Every session listed here
 * is the reader's own: the host lists no other, and refuses one with
 * `not_owner`. Only on a session the person opened: an agent's pages stay on
 * the computer (owner, 8 Dec).
 */
function HeadlessContinueHere(props: {
  readonly sessionId: string;
  readonly tabId: string;
}) {
  const browserSessions = useMaybeBrowserSessionsContext();
  if (browserSessions === null) return null;
  const { remoteDesktopAcceptance, reopenTabHere } = browserSessions;
  const session = browserSessions.items.find(
    (item) => item.sessionId === props.sessionId,
  );
  if (
    session?.runtime.kind !== "headless" ||
    !offersContinueHere(session) ||
    reopenTabHere === null ||
    !browserSessions.canMaterializeElectron ||
    remoteDesktopAcceptance === null ||
    !remoteDesktopAcceptance.accepted
  ) {
    return null;
  }
  return (
    <BrowserContinueHereButton
      sessionId={props.sessionId}
      tabId={props.tabId}
      targetWindowId={remoteDesktopAcceptance.desktopWindowId}
      reopenTabHere={reopenTabHere}
      size="xs"
      onFailure={toastContinueHereFailure}
    />
  );
}

/** The chrome bar has no room for a line of its own, so a refusal is toasted. */
function toastContinueHereFailure(message: string | null): void {
  if (message !== null) toast.error(message);
}

function browserPeekStatus(args: {
  readonly lifecycle: ScreencastLifecycle;
  readonly visible: boolean;
  readonly details: string | null;
  readonly completeMeans: BrowserPeekCompleteMeaning;
  readonly hostLabel: string;
  readonly canReopenTabHere: boolean;
  readonly showReconnecting: boolean;
}): BrowserPeekStatus {
  const {
    lifecycle,
    visible,
    details,
    completeMeans,
    hostLabel,
    canReopenTabHere,
    showReconnecting,
  } = args;
  if (!visible) {
    return {
      label: "Paused off-screen",
      overlay: "Peek is paused while this tile is hidden.",
      tone: "muted",
      Icon: Pause,
    };
  }
  if (lifecycle === "complete") {
    // An Electron wake's `complete` frame means "attached, going native", not
    // a dead cast (`browser-screencast-plane.ts`'s `subscribeScreencast`) -
    // WifiOff/"Ended" would read as a failure at the exact moment the tab is
    // succeeding.
    if (completeMeans === "native-handoff") {
      return {
        label: "",
        overlay: null,
        tone: "muted",
        Icon: Radio,
      };
    }
    // The same frame, read from a client with no native window of its own to
    // hand off to. Nothing is in flight and nothing will arrive, so it says so
    // rather than spinning on a handoff that is happening on another machine.
    //
    // The machine is NAMED rather than called "that host". A tile is bound to
    // its SESSION's host for life, so the referent was always this tile's own
    // host - but that host used to be, in practice, the host of the chat the
    // tab was opened from, which the reader was already looking at. Once an
    // agent's browser can run on a third machine - neither this viewer's nor
    // its chat's - "that host" points at something the reader has no way to
    // resolve from what is on screen.
    if (completeMeans === "native-elsewhere") {
      if (canReopenTabHere) {
        return {
          label: "Open elsewhere",
          overlay: null,
          tone: "muted",
          Icon: Monitor,
        };
      }
      return {
        label: "Open natively",
        overlay: openNativelyElsewhereSentence(hostLabel),
        tone: "muted",
        Icon: Monitor,
      };
    }
    return {
      label: "Ended",
      overlay: details,
      tone: "muted",
      Icon: WifiOff,
    };
  }
  if (showReconnecting) {
    return {
      label: "Reconnecting",
      overlay: null,
      tone: "muted",
      Icon: Radio,
    };
  }
  return {
    label: "",
    overlay: null,
    tone: "muted",
    Icon: Radio,
  };
}
