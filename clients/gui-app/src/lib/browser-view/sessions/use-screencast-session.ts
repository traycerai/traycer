import {
  afterVisibleFrame,
  type PaintedFrame,
  type ReusableJpeg,
} from "@/lib/browser-view/sessions/frame-paint";
import type { BrowserScreencastStreamCallbacks } from "@traycer-clients/shared/host-transport/browser-screencast-stream-client";
import {
  noteJpegArrival,
  noteJpegPresented,
  noteSurfaceFrame,
} from "@/lib/perf/task-open-paint";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  BrowserNavState,
  BrowserScreencastCaptureMode,
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { BrowserScreencastStreamClient } from "@traycer-clients/shared/host-transport/browser-screencast-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import {
  EMPTY_SCREENCAST_NAV_STATE,
  toastScreencastUnsupportedInteraction,
} from "@/components/epic-canvas/renderers/use-screencast-tile-chrome";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { isWindowFocusRestore } from "@/lib/browser-view/tiles/window-focus-restore";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useRetryOnHostUpdate } from "@/hooks/host/use-retry-on-host-update";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { isMac } from "@/lib/keybindings/platform";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { subscribeWakeSignals } from "@/lib/host/stream-wake-reconnect";
import { onWakeReconnect } from "@/lib/host/wake-reconnect";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  createScreencastController,
  type ScreencastController,
  type ScreencastDialog,
  type ScreencastImeHandlers,
  type ScreencastOverlayHandlers,
  type ScreencastPresentedFrame,
  type ScreencastSessionRefs,
} from "@/lib/browser-view/sessions/screencast-controller";
import type {
  AgentCursorPosition,
  ScreencastFrameSize,
} from "@/lib/browser-view/sessions/screencast-input-encoding";
import {
  clampScreencastDpr,
  screencastProfile,
  type ScreencastProfile,
} from "@/lib/browser-view/sessions/screencast-profile";
import {
  createVideoPlaneSession,
  NO_VIDEO_VIEW,
  startPlayback,
  type VideoPlaneSession,
  type VideoPlaneView,
} from "@/lib/browser-view/sessions/video-plane-session";
import {
  handoffTokenFor,
  onHandoffTokenRecorded,
} from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import type { WebrtcVideoStatsSample } from "@/lib/browser-view/tiles/webrtc-media-registry";
import {
  acquireBrowserMediaEntry,
  createBrowserMediaPeer,
} from "@/lib/browser-view/tiles/webrtc-media-registry";

const VIEWPORT_DEBOUNCE_MS = 200;
const RECONNECTING_DETAILS = "Reconnecting to the screencast stream.";
// The host sends an RTT probe every 10s, even when the page is unchanged.
const HOST_PROBE_SILENCE_MS = 15_000;
const INPUT_ACK_TIMEOUT_MS = 2_000;
const UNBOUNDED_LOSS_TIMEOUT_MS = 30_000;

function showsDecodedJpeg(
  element: HTMLImageElement,
  image: ScreencastImage,
): boolean {
  return (
    !element.hidden &&
    element.complete &&
    element.naturalWidth > 0 &&
    element.naturalHeight > 0 &&
    element.currentSrc === image.src
  );
}

/**
 * Server frames that start a fresh capture, so the ack-tracking sequence resets
 * and the ended plane's stale one cannot linger.
 */
const PRESENTED_SEQUENCE_RESET_KINDS: ReadonlySet<
  BrowserScreencastServerFrame["kind"]
> = new Set<BrowserScreencastServerFrame["kind"]>([
  "started",
  "resized",
  "failed",
  "complete",
]);

// The one re-export left: `ScreencastDialog` is this hook's OUTPUT type, so
// tiles read it off the session rather than off the controller they never see.
export type { ScreencastDialog };

export type ScreencastLifecycle =
  | "connecting"
  | "waiting"
  | "live"
  | "stale"
  | "disconnected"
  | "failed"
  | "complete";

type ScreencastViewportInput = Omit<
  Extract<BrowserScreencastClientFrame, { readonly kind: "viewport" }>,
  "kind" | "hasBinaryPayload"
>;

export interface ScreencastImage extends ScreencastPresentedFrame {
  readonly reusable?: ReusableJpeg;
  readonly src: string;
}

export interface ScreencastSession {
  readonly textFieldRect?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly refs: ScreencastSessionRefs;
  /** The latest JPEG, kept available for negotiation and fallback. */
  readonly image: ScreencastImage | null;
  /**
   * The track mounts as soon as it can decode. It paints after its first
   * frame and the host's switch to video.
   */
  readonly video: VideoPlaneView;
  /** The video plane's latest 5s stats sample; `null` off the live round. */
  readonly videoStats: WebrtcVideoStatsSample | null;
  readonly lifecycle: ScreencastLifecycle;
  readonly presentation: "opening" | "live" | "held" | "unavailable";
  /** Union of every condition that prevents page input. React re-renders when it changes. */
  readonly inputHeld: boolean;
  readonly reconnecting: boolean;
  readonly reconnectingAfterMask: boolean;
  readonly retry: () => void;
  readonly details: string | null;
  readonly frameSize: ScreencastFrameSize | null;
  readonly navState: BrowserNavState;
  /**
   * How many loads the page has finished on this stream: each `navState`
   * frame whose `loading` falls from true to false. The wire names no
   * navigation, so this edge is the only report that one ended where the URL
   * never moved (a download, an address with no page, a failure). It is
   * counted per frame, inside the state update, because two frames can be
   * applied in one render and a rendered `loading` would then never be true.
   */
  readonly navigationsEnded: number;
  /** Non-null only while this tile is visible AND the host has armed input. */
  readonly armedEpoch: number | null;
  readonly dialog: ScreencastDialog | null;
  readonly composing: boolean;
  readonly fieldEditConflict: boolean;
  readonly canPasteToField: boolean;
  readonly preparePaste: ScreencastController["preparePaste"];
  readonly disarm: () => void;
  readonly requestNav: ScreencastController["requestNav"];
  /** Defer Fit until the press settles, dropping claims while input is held. */
  readonly afterPressReachesHost: ScreencastController["afterPressReachesHost"];
  readonly cancelTouchForPinch: ScreencastController["cancelTouchForPinch"];
  readonly hasTextFocusSupport: ScreencastController["hasTextFocusSupport"];
  readonly releaseForwardedPageKeys: () => void;
  readonly respondToDialog: ScreencastController["respondToDialog"];
  /**
   * The browser has painted a frame (`<img onLoad>`): latches the presented
   * frame whose sequence pointer frames carry for host-side hit-test
   * correlation,
   * and marks the tile lifecycle live. The ack the host gates its next
   * capture on has already gone out at frame arrival - see
   * `noteFrameArrived` in the transport effect below.
   */
  readonly notePresented: (image: ScreencastImage) => void;
  /**
   * Where the agent driving this tab last pointed, or null while nobody is
   * driving it. Positional only - the overlay owns how long it stays visible.
   */
  readonly agentCursor: AgentCursorPosition | null;
  readonly overlayHandlers: ScreencastOverlayHandlers;
  readonly imeHandlers: ScreencastImeHandlers;
}

type ScreencastHostClient = IHostStreamClient<HostStreamRpcRegistry>;

/**
 * A value that only means anything while the client it was produced on is
 * still the tile's. Every interaction slice below is one, so a client swap
 * drops them all with no per-slice reset.
 */
interface ClientScoped<T> {
  readonly client: ScreencastHostClient;
  readonly value: T;
}

function scopedToClient<T>(
  state: ClientScoped<T> | null,
  client: ScreencastHostClient | null,
): T | null {
  return state !== null && state.client === client ? state.value : null;
}

interface ScreencastRenderState {
  readonly hostSilent: boolean;
  readonly reconnectingAfterMask: boolean;
  readonly captureMode: BrowserScreencastCaptureMode;
  readonly logicalViewport: ScreencastFrameSize | null;
  readonly client: ScreencastHostClient | null;
  readonly image: ScreencastImage | null;
  readonly lifecycle: ScreencastLifecycle;
  readonly details: string | null;
  readonly heldPresentation: {
    readonly lifecycle: ScreencastLifecycle;
    readonly details: string | null;
    readonly jpegAtHold: ScreencastImage | null;
  } | null;
  readonly switchingPlane: boolean;
  readonly jpegAtSwitch: ScreencastImage | null;
  readonly frameSize: ScreencastFrameSize | null;
  readonly paintedSize: ScreencastFrameSize | null;
  readonly navState: BrowserNavState;
  readonly navigationsEnded: number;
}

const CONNECTING_PRESENTATION = {
  captureMode: "jpeg",
  hostSilent: false,
  reconnectingAfterMask: false,
  image: null,
  lifecycle: "connecting",
  heldPresentation: null,
  switchingPlane: false,
  jpegAtSwitch: null,
  details: null,
  frameSize: null,
  paintedSize: null,
  logicalViewport: null,
} as const;

/** A partial, or a function of the client-reset base state, per `patchStreamState`. */
type ScreencastStatePatch =
  | Partial<ScreencastRenderState>
  | ((base: ScreencastRenderState) => Partial<ScreencastRenderState>);

export interface BoundBrowserViewer {
  readonly mediaId: string;
  readonly attach: (
    callbacks: BrowserScreencastStreamCallbacks,
  ) => BrowserScreencastStreamClient;
  readonly painted: PaintedFrame;
  readonly reset: () => void;
  readonly signal: AbortSignal;
}

export interface ScreencastSessionOptions {
  readonly viewer?: BoundBrowserViewer | undefined;
  readonly client: ScreencastHostClient | null;
  /**
   * The subscription's authorization scope: the epic whose canvas this tab is
   * on, or the device's `independent` inventory for a Start Page tile. May be
   * built inline - {@link useStableScope} takes the identity hazard out.
   */
  readonly scope: HostResourceScope;
  /** Identity half of the video plane's media key (with session + tab). */
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly viewerId?: string;
  readonly watchOnly?: boolean;
  readonly visible: boolean;
  readonly hasRetainedPicture?: boolean | undefined;
  readonly pageCrashed?: boolean | undefined;
  readonly suppressSubscription?: boolean | undefined;
  readonly hostUnreachable?: boolean | undefined;
  /**
   * Called from the `<video>` attach effect's cleanup, before `srcObject` is
   * cleared - the element still has its last decoded frame at that point,
   * whether the teardown is a plane fallback to JPEG, a fresh negotiation
   * swapping in a new `MediaStream`, or the tile unmounting outright. Passed
   * the live element plus whether the video plane was the one actually
   * painting (not merely attached-but-negotiating) at the moment of
   * teardown - both guards belong with the snapshot write itself, so callers
   * push both signals through rather than pre-filtering.
   */
  readonly captureDormantSnapshot: (
    video: HTMLVideoElement,
    wasActivePlane: boolean,
  ) => void;
  /** A new subscription or a fresh transport open. */
  readonly onStreamStarted: () => void;
  /**
   * The viewer has no stream that can resume. Only an application failure has
   * a reason here. A true result requests a return to first-open presentation.
   */
  readonly onStreamStopped: (failure: string | null) => boolean | void;
  /** When supplied, consumed by the first fresh displayed JPEG or video. */
  readonly onFreshPixels?: (() => void) | undefined;
  readonly onJpegPresented?: ((image: ScreencastImage) => void) | undefined;
  /** Guard a pending replacement at subscribe time. */
  readonly deferRetryOpen?: ((owner: Document) => boolean) | undefined;
  /**
   * What `mod+t` means on the surface hosting this tile, or `null` where it
   * means nothing and the chord belongs to the remote page. See
   * `readRequestNewTab` in `createScreencastController` for why a streamed
   * tile has to claim it itself.
   */
  readonly onRequestNewTab: (() => void) | null;
  /**
   * What `mod+w` means on the surface hosting this tile, or `null` where the
   * chord belongs to the remote page. Non-null only for a surface that owns
   * its row's close - see `readRequestCloseTab` in the controller.
   */
  readonly onRequestCloseTab: (() => void) | null;
}

/**
 * One referentially stable scope, so the subscribe effect below can depend on
 * it directly.
 *
 * A scope is an object, and every caller builds it from an epic id it already
 * holds - inline, because there is nothing else to build it from. Depending on
 * that object would tear the stream down and rebuild it on every render of the
 * tile. The epic id (or its absence) is the whole of the value, so memoizing on
 * that primitive is exact rather than merely convenient.
 */
function useStableScope(scope: HostResourceScope): HostResourceScope {
  const epicId = scopeEpicId(scope);
  return useMemo(
    () =>
      epicId === null ? { kind: "independent" } : { kind: "epic", epicId },
    [epicId],
  );
}

/**
 * The one primitive a scope reduces to. Exhaustive on `kind`, so a third
 * scope variant fails to compile here rather than being rebuilt as
 * `independent` - which would silently change the authorization scope the
 * subscription is opened under.
 */
function scopeEpicId(scope: HostResourceScope): string | null {
  switch (scope.kind) {
    case "epic":
      return scope.epicId;
    case "independent":
      return null;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

function useAppliedNativeTouch(tabId: string): RefObject<boolean> {
  const sessions = useMaybeBrowserSessionsContext();
  const touch = sessions?.viewports[tabId]?.touch === true;
  const current = useRef(touch);
  useLayoutEffect(() => {
    current.current = touch;
  }, [touch]);
  return current;
}

function isScreencastSubscribed(
  client: ScreencastHostClient | null,
  visible: boolean,
  suppressed: boolean | undefined,
): boolean {
  return client !== null && visible && suppressed !== true;
}

function isReconnectingAfterMask(
  state: ScreencastRenderState,
  client: ScreencastHostClient | null,
): boolean {
  return state.client === client && state.reconnectingAfterMask;
}

function transportContinuity(
  status: StreamConnectionStatus,
  continuity: StreamContinuity,
  wasOpen: boolean,
): {
  readonly wasOpen: boolean;
  readonly afterMask: boolean;
  readonly signalingOpen: boolean;
} {
  return {
    wasOpen: status === "open" || (continuity === "held" && wasOpen),
    afterMask: continuity === "held" && wasOpen,
    signalingOpen: status === "open" && continuity !== "held",
  };
}

/**
 * Headless `browser.screencast` viewer. This hook owns only what a render
 * reads - the frame image, the lifecycle, the armed epoch and the composing
 * flag - plus the transport that feeds them. Everything with its own state
 * machine (arm epochs, input queues, pointer bookkeeping) lives in
 * `createScreencastController`, which is plain TypeScript and testable without
 * React.
 */
export function useScreencastSession(
  options: ScreencastSessionOptions,
): ScreencastSession {
  const { client, hostId, sessionId, tabId, visible, viewerId, viewer } =
    options;
  const appliedTouchRef = useAppliedNativeTouch(tabId);
  const runnerHost = useRunnerHostOrNull();
  const [networkGeneration, setNetworkGeneration] = useState(0);
  const [retryGeneration, setRetryGeneration] = useState(0);
  const [inputAckStalled, setInputAckStalled] = useState(false);
  const [hasPainted, setHasPainted] = useState(
    options.hasRetainedPicture ?? false,
  );
  const [fieldEditConflict, setFieldEditConflict] = useState(false);
  const [textField, setTextField] = useState<Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "mode"
  > | null>(null);
  const hostEntry = useHostDirectoryEntry(hostId);
  const registeredHosts = useRegisteredHosts();
  const hostPlatform = registeredHosts.data?.hosts
    .find((host) => host.hostId === hostId)
    ?.platform?.split("-")[0];
  // Local sessions share the viewer's OS even offline. For remote sessions,
  // unknown registry metadata means pass through, never guess the host's OS.
  let hostIsMac: boolean | null = null;
  if (hostEntry?.kind === "local") hostIsMac = isMac();
  else if (hostPlatform === "darwin") hostIsMac = true;
  else if (hostPlatform === "linux" || hostPlatform === "win32") {
    hostIsMac = false;
  }
  const hostIsMacRef = useRef(hostIsMac);
  useLayoutEffect(() => {
    hostIsMacRef.current = hostIsMac;
  }, [hostIsMac]);
  const scope = useStableScope(options.scope);
  // A module constant chosen by the shell this bundle booted into, so the
  // reference is stable across renders and safe to depend on below.
  const profile = screencastProfile();
  const streamRef = useRef<BrowserScreencastStreamClient | null>(null);
  const inputAckWatchRef = useRef<InputAckWatch | null>(null);
  const videoPlaneRef = useRef<VideoPlaneSession | null>(null);
  /**
   * The last geometry the viewport bridge measured, restated whenever the
   * transport reports `open` below.
   *
   * A subscription is re-established (and reconnected) far more often than the
   * tile is resized, and the bridge only mints on a RESIZE - so an
   * already-laid-out tile carried no `viewport` frame at all, leaving the host
   * on the default metrics it falls back to when the last tile closes.
   *
   * The restatement has to wait for `open`, not for the subscribe CALL: the
   * transport drops every client frame while its phase is not `subscribed`
   * (`WsStreamSession.sendClientFrame`), silently. Anything minted in the same
   * tick as the subscribe - the bridge's own first measurement, or a
   * restatement queued at effect entry - is written into that window and lost,
   * which is exactly what the field showed: a whole session whose only
   * `viewport_override` records were `last-tile-close` 1280x720 while the tile
   * had been measuring 1272x800@2 since mount.
   */
  const lastViewportRef = useRef<ScreencastViewportInput | null>(null);
  /**
   * The host's smoothed control-plane RTT for this subscription, refreshed by
   * every `rttProbe`, `null` until the first one lands. The controller's arm
   * buffer and the video plane's first-frame window use the same estimate.
   */
  const controlPlaneRttRef = useRef<number | null>(null);
  const readControlPlaneRttMs = useCallback(
    () => controlPlaneRttRef.current,
    [],
  );
  // Latest-value refs so the video attach effect (keyed only on
  // `videoView.media`) can read the current "is video the painting plane"
  // state and the current callback at cleanup time without re-running - the
  // effect's own dependency array intentionally does not include either.
  const videoActiveRef = useRef(false);
  const videoDecodedRef = useRef(false);
  const awaitingVideoFrameRef = useRef(false);
  const logicalViewportRef = useRef<ScreencastFrameSize | null>(null);
  const videoGeometryRef = useRef<ScreencastFrameSize | null>(null);
  const inputHeldRef = useRef(false);
  // Loss can settle press waiters synchronously, before React commits the
  // combined input hold. Only the transport can reopen this gate.
  const signalingOpenRef = useRef(false);
  const fitAckWindowRef = useRef<symbol | null>(null);
  const videoModeAwaitingCommitRef = useRef(false);
  /**
   * The committed client, for the controller's `onControlEngaged` - which
   * fires from a DOM event, outside the subscription effect that owns the
   * `client` the frame handlers close over.
   */
  const clientRef = useRef(client);
  const captureDormantSnapshotRef = useRef(options.captureDormantSnapshot);
  /**
   * The surface's `mod+t` answer, read by the controller's key handler rather
   * than captured, so a re-render that hands over a fresh closure reaches a
   * controller built once for the life of the tile.
   */
  const requestNewTabRef = useRef(options.onRequestNewTab);
  /** The surface's `mod+w` answer, read the same way and for the same reason. */
  const requestCloseTabRef = useRef(options.onRequestCloseTab);
  const tileRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const overlayButtonRef = useRef<HTMLButtonElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  /**
   * The painted JPEG frame, as a latest-value ref: a new one lands ~25x/s
   * while the plane runs, and keying the visibility listener on the state
   * would tear down and re-register it at that rate.
   */
  const presentedImageRef = useRef<ScreencastImage | null>(null);
  // A newer receipt can arrive while the committed JPEG is still decoding.
  const freshJpegReceipts = useRef<WeakSet<ScreencastImage> | null>(null);
  const freshPixelsCallbackRef = useRef(options.onFreshPixels);
  const onJpegPresentedRef = useRef(options.onJpegPresented);
  useLayoutEffect(() => {
    freshPixelsCallbackRef.current = options.onFreshPixels;
    onJpegPresentedRef.current = options.onJpegPresented;
    if (options.onFreshPixels === undefined) freshJpegReceipts.current = null;
  }, [options.onFreshPixels, options.onJpegPresented]);
  const hostSilenceRef = useRef<HostSilenceWatch | null>(null);
  const videoRecovery = useRef<{
    readonly owner: VideoPlaneSession;
    frame: MediaStream | null;
  } | null>(null);

  const [armedState, setArmedState] = useState<ClientScoped<number> | null>(
    null,
  );
  const [dialogState, setDialogState] =
    useState<ClientScoped<ScreencastDialog> | null>(null);
  const [composing, setComposing] = useState(false);
  const [agentCursorState, setAgentCursorState] =
    useState<ClientScoped<AgentCursorPosition> | null>(null);
  const [videoViewState, setVideoView] =
    useState<VideoPlaneView>(NO_VIDEO_VIEW);
  const [videoStats, setVideoStats] = useState<WebrtcVideoStatsSample | null>(
    null,
  );
  const [videoFrameSize, setVideoFrameSize] =
    useState<ScreencastFrameSize | null>(null);
  const [streamState, setStreamState] = useState<ScreencastRenderState>(() => ({
    ...CONNECTING_PRESENTATION,
    client,
    navState: EMPTY_SCREENCAST_NAV_STATE,
    navigationsEnded: 0,
  }));
  // Bumped when a handoff token is recorded for this tab AFTER a stream is
  // already open on it, which is the one order the token registry cannot
  // absorb on its own: the device's inventory can list a tab this client just
  // opened before the open's own answer arrives, so the tile mounted from that
  // inventory subscribed presenting `null`. The subscribe effect below holds
  // this in its deps and re-subscribes with the token; in the common order the
  // token is recorded before the tile exists and nothing fires here.
  const [handoffTokenGeneration, setHandoffTokenGeneration] = useState(0);
  useEffect(
    () =>
      onHandoffTokenRecorded({ hostId, sessionId, tabId }, () => {
        setHandoffTokenGeneration((current) => current + 1);
      }),
    [hostId, sessionId, tabId],
  );

  const refs = useMemo<ScreencastSessionRefs>(
    () => ({
      tileRef,
      viewportRef,
      overlayButtonRef,
      imageRef,
      videoRef,
      imeInputRef,
    }),
    [],
  );
  const resetLocalArmState = useCallback(() => {
    setComposing(false);
    setDialogState(null);
    setArmedState(null);
  }, []);
  // eslint-disable-next-line react-hooks/refs -- the controller only stores the ref bag; it reads `.current` from handlers and effects, never during render.
  const [controller] = useState<ScreencastController>(() =>
    createScreencastController({
      readHostIsMac: () => hostIsMacRef.current,
      refs,
      sendFrame: (frame) => {
        forwardScreencastFrame(
          streamRef.current,
          inputAckWatchRef.current,
          frame,
        );
      },
      // The same latest-value ref the dormant snapshot reads, synced by the
      // passive effect below: pointer events always land after that commit.
      readVideoPainting: () => videoActiveRef.current,
      readInputHeld: () => inputHeldRef.current,
      readHostJudgesStalePress: () =>
        streamRef.current?.servesPresentedInput() ?? false,
      readNativeTouch: () =>
        appliedTouchRef.current &&
        isCoarsePointer() &&
        (streamRef.current?.supportsNativeTouch() ?? false),
      readRequestNewTab: () => requestNewTabRef.current,
      readRequestCloseTab: () => requestCloseTabRef.current,
      listeners: {
        onTextFieldChange: (next, conflict) => {
          setFieldEditConflict(conflict);
          setTextField((current) =>
            sameTextFieldRect(current, next) ? current : next,
          );
        },
        // Control, not the arm epoch, is what a render shows: a hover pre-arm
        // holds the epoch at the host but drives nothing.
        onControlEngaged: (epoch) => {
          const engagedClient = clientRef.current;
          if (engagedClient === null) return;
          setArmedState({ client: engagedClient, value: epoch });
        },
        onLocalArmCleared: () => {
          // A retired epoch can no longer earn an acknowledgement.
          inputAckWatchRef.current?.reset();
          resetLocalArmState();
        },
        onComposingChange: setComposing,
        onDialogSettled: () => {
          setDialogState(null);
        },
      },
    }),
  );
  useLayoutEffect(() => {
    controller.setInputEnabled(options.watchOnly !== true);
  }, [controller, options.watchOnly]);

  // No subscription means no plane: the last round's view would otherwise
  // keep a dead `srcObject` painting and keep reporting video geometry until
  // the tile subscribes again. Derived rather than reset in the effect.
  const subscribed = isScreencastSubscribed(
    client,
    visible,
    options.suppressSubscription,
  );
  const hostUpdateRetries = useRetryOnHostUpdate(
    hostId,
    () => !canPresentPixels(streamState.lifecycle),
  );
  const planeView = deriveScreencastPlaneView({
    client,
    subscribed,
    streamState,
    videoViewState,
    videoStats,
    videoFrameSize,
  });
  const { video: videoView, image: renderedImage, frameSize } = planeView;
  const armedEpoch = visible ? scopedToClient(armedState, client) : null;
  const dialog = scopedToClient(dialogState, client);
  const agentCursor = subscribed
    ? scopedToClient(agentCursorState, client)
    : null;

  /**
   * Every write into `streamState` goes through here: it re-bases on the
   * current client first (a stale client's values are dropped, never merged
   * into the new one's), then applies the caller's fields.
   */
  const patchStreamState = useCallback(
    (patch: ScreencastStatePatch) => {
      setStreamState((current) => {
        const base = resetScreencastStateForClient(current, client);
        const fields = typeof patch === "function" ? patch(base) : patch;
        return { ...base, ...fields };
      });
    },
    [client],
  );

  const notifyFreshPixels = useCallback(() => {
    const notify = freshPixelsCallbackRef.current;
    if (notify === undefined) return;
    freshPixelsCallbackRef.current = undefined;
    freshJpegReceipts.current = null;
    notify();
  }, []);
  const boundPainted = useRef(false);
  const nextJpeg = useRef<ScreencastImage | null>(null);
  const pendingPaint = useRef<(() => void) | null>(null);
  const cancelPaint = useCallback(() => {
    pendingPaint.current?.();
    pendingPaint.current = null;
    nextJpeg.current = null;
    boundPainted.current = false;
  }, []);
  useLayoutEffect(() => cancelPaint, [viewer, cancelPaint]);
  const verifyPaint = useCallback(
    (image: ScreencastImage) => {
      if (
        viewer !== undefined &&
        (!boundPainted.current || image.reusable !== undefined)
      ) {
        const element = imageRef.current;
        if (
          element === null ||
          !showsDecodedJpeg(element, image) ||
          viewer.signal.aborted
        )
          return;
        pendingPaint.current?.();
        pendingPaint.current = afterVisibleFrame(
          element,
          () =>
            !viewer.signal.aborted &&
            imageRef.current === element &&
            showsDecodedJpeg(element, image),
          (visible) => {
            pendingPaint.current = null;
            const next = nextJpeg.current;
            nextJpeg.current = null;
            if (viewer.signal.aborted) return;
            if (visible) {
              boundPainted.current = true;
              viewer.painted(
                image.reusable ?? null,
                element.naturalWidth,
                element.naturalHeight,
              );
            }
            if (next !== null) patchStreamState({ image: next });
          },
        );
      }
    },
    [patchStreamState, viewer],
  );
  const notePresented = useCallback(
    (image: ScreencastImage) => {
      if (
        controller.captureMode() !== "jpeg" ||
        imageRef.current?.hidden === true ||
        !controller.notePresentedFrame(image)
      ) {
        return;
      }
      if (
        overlayButtonRef.current?.hidden === false &&
        freshJpegReceipts.current?.delete(image) === true
      ) {
        notifyFreshPixels();
      }
      verifyPaint(image);
      noteJpegPresented(image, imageRef.current, overlayButtonRef.current);
      hostSilenceRef.current?.noteJpegPresented(image);
      onJpegPresentedRef.current?.(image);
      setHasPainted(true);
      patchStreamState((base) =>
        base.heldPresentation?.jpegAtHold === image ||
        (base.switchingPlane && base.jpegAtSwitch === image)
          ? {}
          : withLivePixels(base, "jpeg"),
      );
    },
    [controller, patchStreamState, notifyFreshPixels, verifyPaint],
  );

  // Input held for a stream that has not opened outlives a replaced
  // subscription, but never reaches another tab.
  useEffect(
    () => () => {
      controller.clearLocalArm(false);
    },
    [controller, hostId, sessionId, tabId],
  );

  const onStreamStarted = useEffectEvent(() => options.onStreamStarted());
  const onStreamStopped = useEffectEvent((failure: string | null) =>
    options.onStreamStopped(failure),
  );
  const shouldDeferRetryOpen = useEffectEvent((clientAvailable: boolean) => {
    const guard = options.deferRetryOpen;
    return (
      guard !== undefined &&
      (!clientAvailable || guard(tileRef.current?.ownerDocument ?? document))
    );
  });
  useEffect(() => {
    if (options.suppressSubscription === true) return;
    if (visible && shouldDeferRetryOpen(client !== null)) return;
    if (client === null || !visible) {
      streamRef.current = null;
      onStreamStopped(null);
      return;
    }
    logicalViewportRef.current = null;
    videoGeometryRef.current = null;
    onStreamStarted();
    // A late ack can clear the stall and settle the press in the same turn.
    // A press that timed out must not claim Fit in the new window.
    fitAckWindowRef.current = Symbol();
    const inputAckWatch = watchInputAcks((stalled) => {
      if (stalled) fitAckWindowRef.current = null;
      else fitAckWindowRef.current ??= Symbol();
      setInputAckStalled(stalled);
    });
    inputAckWatchRef.current = inputAckWatch;

    let stream: BrowserScreencastStreamClient | null = null;
    // A transport that replays its status synchronously from `subscribe`
    // reaches these callbacks while the client reference is still unset.
    const beforeOpen: BrowserScreencastClientFrame[] = [];
    const send = (frame: BrowserScreencastClientFrame): void => {
      if (stream === null) beforeOpen.push(frame);
      else stream.sendClientFrame(frame);
    };
    const isCurrent = (): boolean =>
      stream !== null && streamRef.current === stream;

    // The peer connection lives in the module-scoped registry, keyed host +
    // session + tab, so it outlives this subscription's remounts and is shared
    // with the PiP viewer. What is per-subscription is the SIGNALING: the
    // reply channel is this stream, and the host re-attaches (and re-offers)
    // on the next subscribe.
    const media = acquireBrowserMediaEntry({
      key: {
        hostId,
        sessionId: viewer === undefined ? sessionId : viewer.mediaId,
        tabId,
      },
      createPeer: createBrowserMediaPeer,
    });
    const captureVideo = (): void => {
      const video = videoRef.current;
      if (video !== null)
        captureDormantSnapshotRef.current(video, videoActiveRef.current);
    };
    const videoPlane = createVideoPlaneSession({
      media,
      port: {
        sendSdpAnswer: ({ negotiationId, sdp, candidates }) => {
          send({
            kind: "sdpAnswer",
            hasBinaryPayload: false,
            negotiationId,
            sdp,
            candidates: [...candidates],
          });
        },
        sendIceCandidate: ({ negotiationId, ...candidate }) => {
          send({
            kind: "iceCandidate",
            hasBinaryPayload: false,
            negotiationId,
            ...candidate,
          });
        },
        sendVideoPlaneState: ({ negotiationId, state, reason, detail }) => {
          send({
            kind: "videoPlaneState",
            hasBinaryPayload: false,
            negotiationId,
            state,
            reason,
            detail,
          });
        },
        sendVideoStats: ({ negotiationId, ...stats }) => {
          send({
            kind: "videoStats",
            hasBinaryPayload: false,
            negotiationId,
            ...stats,
          });
        },
        // A12: the batch's flush window scales with this same measured
        // control-plane RTT (webrtc-media-registry.ts).
        readControlPlaneRttMs,
      },
      onChange: (next) => {
        if (!next.active) captureVideo();
        videoDecodedRef.current = next.active;
        if (next.active && controller.captureMode() === "video")
          setHasPainted(true);
        setVideoView(next);
      },
      onVideoStats: setVideoStats,
      readControlPlaneRttMs,
    });
    videoPlaneRef.current = videoPlane;
    const hostSilence = watchHostSilence(
      () => {
        if (controller.captureMode() === "jpeg") {
          return videoActiveRef.current ? null : presentedImageRef.current;
        }
        const source = media.entry.getSnapshot().stream;
        return videoActiveRef.current &&
          !videoModeAwaitingCommitRef.current &&
          videoRef.current?.srcObject === source
          ? source
          : null;
      },
      (silent) => {
        if (silent) {
          videoRecovery.current = { owner: videoPlane, frame: null };
        }
        patchStreamState({ hostSilent: silent });
      },
    );
    hostSilenceRef.current = hostSilence;

    // Human input rides the round's DataChannels while both are
    // open, and reverts to the mux the moment they are not. Two independent
    // reverts, deliberately - the entry publishes `inputReady: false` on
    // channel close / round supersede / peer failure, and the controller's
    // own `captureMode !== "video"` gate covers a plane fallback whose
    // channels have not closed yet.
    const syncInputTransport = (): void => {
      controller.setInputTransport(
        media.entry.getSnapshot().inputReady
          ? (label, payload) => media.entry.sendInput(label, payload)
          : null,
      );
    };
    const unsubscribeInputTransport = media.entry.subscribe(syncInputTransport);
    syncInputTransport();

    let agentCursorSerial = 0;
    let attemptedVideo = false;
    let streamWasOpen = false;
    const construction = { opened: false };
    const noteNegotiatedInput = (): void => {
      if (stream === null) {
        construction.opened = true;
        return;
      }
      controller.noteNativeInputSupport(stream.supportsNativeTouch());
    };

    const onConnectionStatus = (
      status: StreamConnectionStatus,
      reason: StreamCloseReason | null,
      _retryCause: FatalErrorDetails | null,
      continuity: StreamContinuity,
    ): void => {
      if (stream !== null && !isCurrent()) return;
      const nextContinuity = transportContinuity(
        status,
        continuity,
        streamWasOpen,
      );
      signalingOpenRef.current = nextContinuity.signalingOpen;
      streamWasOpen = nextContinuity.wasOpen;
      if (status !== "open") {
        captureVideo();
        freshJpegReceipts.current = null;
      }
      if (status !== "open" && continuity !== "held") {
        inputAckWatch.reset();
        videoPlane.resetAttachment();
        attemptedVideo = false;
        controller.retirePresentedFrame();
        // Plane state cannot outlive the transport that established it: the
        // next subscription starts on JPEG until the host says otherwise.
        controller.noteViewportEpoch(null);
        controller.setCaptureMode("jpeg");
        controller.noteStreamLost(status !== "closed");
        if (status === "closed") onStreamStopped(null);
      } else if (status === "open" && continuity !== "continued") {
        onStreamStarted();
        noteNegotiatedInput();
        // Restate the measured geometry for THIS round - see `lastViewportRef`.
        // On `open`, because that is the first moment the transport stops
        // dropping what it is handed; every earlier attempt (the bridge's own
        // first measurement included) went into the pre-subscribe window. Also
        // covers a RECONNECT, which re-opens the same stream without re-running
        // this effect at all.
        const knownViewport = lastViewportRef.current;
        if (knownViewport !== null) {
          send({ kind: "viewport", hasBinaryPayload: false, ...knownViewport });
        }
        // A focus the window only handed back (an unlock or app switch, with
        // the stream lost meanwhile) is not someone reaching for the tab.
        const claim = controller.noteStreamOpened(
          viewportRef.current?.contains(document.activeElement) === true &&
            !isWindowFocusRestore(document.activeElement),
        );
        if (claim !== null) send(claim);
      }
      if (continuity === "continued") {
        videoPlane.setSignalingHeld(false);
        if (!hostSilence.isSilent()) videoRecovery.current = null;
        patchStreamState((base) => {
          const saved = base.heldPresentation;
          return saved === null
            ? { reconnectingAfterMask: false }
            : {
                lifecycle: saved.lifecycle,
                details: saved.details,
                heldPresentation: null,
                reconnectingAfterMask: false,
              };
        });
      } else if (continuity === "held") {
        videoPlane.setSignalingHeld(true);
        videoRecovery.current = { owner: videoPlane, frame: null };
        patchStreamState((base) => ({
          lifecycle: "stale",
          switchingPlane: false,
          details: RECONNECTING_DETAILS,
          reconnectingAfterMask: nextContinuity.afterMask,
          heldPresentation: base.heldPresentation ?? {
            lifecycle: base.lifecycle,
            details: base.details,
            jpegAtHold: base.image,
          },
        }));
      } else {
        videoRecovery.current = null;
        hostSilence.stop();
        patchStreamState({
          captureMode: "jpeg",
          heldPresentation: null,
          hostSilent: false,
          reconnectingAfterMask: false,
        });
        handleStreamStatus(status, reason, patchStreamState);
      }
    };

    const onJpegFrame = (
      frame: Extract<BrowserScreencastServerFrame, { kind: "frame" }>,
      binaryPayload: Uint8Array | null,
    ): void => {
      // Ack at arrival so the host can send its next frame before paint.
      const run = controller.noteFrameArrived(frame.sequence, frame.metadata);
      if (binaryPayload === null) return;
      const provenance = "provenance" in frame ? frame.provenance : null;
      if (
        viewer !== undefined &&
        (provenance === null || provenance.replaySeed)
      )
        return;
      const image: ScreencastImage = {
        ...(viewer !== undefined &&
        provenance !== null &&
        provenance.reuse !== null
          ? { reusable: { reuse: provenance.reuse, bytes: binaryPayload } }
          : {}),
        src: `data:image/jpeg;base64,${bytesToBase64(binaryPayload)}`,
        sequence: frame.sequence,
        run,
      };
      if (freshPixelsCallbackRef.current !== undefined) {
        if (freshJpegReceipts.current === null) {
          freshJpegReceipts.current = new WeakSet<ScreencastImage>();
        }
        freshJpegReceipts.current.add(image);
      }
      noteJpegArrival(image);
      hostSilence.noteJpegReceived(image);
      // Keep the decoded source stable through its paint opportunity. A
      // continuous stream otherwise replaces it before either RAF can verify it.
      if (pendingPaint.current !== null) nextJpeg.current = image;
      else patchStreamState({ image });
    };

    const onCaptureMode = (mode: BrowserScreencastCaptureMode): void => {
      const previousMode = controller.captureMode();
      if (mode === "jpeg") {
        awaitingVideoFrameRef.current = false;
        if (previousMode !== mode) captureVideo();
      } else {
        if (previousMode !== mode) videoGeometryRef.current = null;
        if (videoDecodedRef.current) setHasPainted(true);
      }
      controller.setCaptureMode(mode);
      // A mode announcement can share a batch with a fallback before paint.
      videoModeAwaitingCommitRef.current = mode === "video";
      const pending = videoRecovery.current;
      if (mode === "jpeg") {
        if (pending?.owner === videoPlane) pending.frame = null;
        if (previousMode === mode) {
          patchStreamState({ captureMode: mode });
          return;
        }
        patchStreamState((base) => ({
          captureMode: mode,
          switchingPlane: true,
          jpegAtSwitch: base.image,
          lifecycle: base.lifecycle === "live" ? "waiting" : base.lifecycle,
        }));
        return;
      }

      attemptedVideo = true;
      const snapshot = media.entry.getSnapshot();
      if (
        pending?.owner === videoPlane &&
        pending.frame !== null &&
        snapshot.phase === "streaming" &&
        snapshot.stream === pending.frame
      ) {
        videoRecovery.current = null;
        hostSilence.noteVideoPresented(pending.frame);
        patchStreamState((base) => ({
          captureMode: mode,
          ...withLivePixels(base, "video"),
        }));
        return;
      }
      patchStreamState((base) => ({
        captureMode: mode,
        switchingPlane: true,
        lifecycle: base.lifecycle === "live" ? "waiting" : base.lifecycle,
        heldPresentation:
          base.heldPresentation?.lifecycle === "live"
            ? { ...base.heldPresentation, lifecycle: "waiting", details: null }
            : base.heldPresentation,
      }));
    };

    const onSessionControlFrame = (
      frame: BrowserScreencastServerFrame,
    ): boolean => {
      switch (frame.kind) {
        case "frameInvalidated":
          if (viewer === undefined) return true;
          cancelPaint();
          controller.retirePresentedFrame();
          controller.setInputEnabled(false);
          imageRef.current?.removeAttribute("src");
          patchStreamState({
            image: null,
            heldPresentation: null,
            lifecycle: "waiting",
          });
          viewer.reset();
          return true;
        case "textFieldReady":
          controller.noteTextFieldReady(frame.supported);
          return true;
        case "textField":
          controller.noteTextField(frame);
          return true;
        case "compositionCapability":
          controller.noteCompositionCapability(frame);
          return true;
        case "textFocusReady":
          controller.noteTextFocusReady(frame.supported);
          return true;
        case "textFocus":
          controller.noteTextFocus(frame);
          return true;
        case "compositionEnded":
          controller.noteCompositionEnded(frame);
          return true;
        default:
          return false;
      }
    };

    const onServerFrame = (
      frame: BrowserScreencastServerFrame,
      binaryPayload: Uint8Array | null,
    ): void => {
      if (stream !== null && !isCurrent()) return;
      if (onSessionControlFrame(frame)) return;
      // A fresh capture the client has not presented yet: the ack-tracking
      // sequence resets so the ended plane's stale one cannot linger.
      if (PRESENTED_SEQUENCE_RESET_KINDS.has(frame.kind)) {
        controller.retirePresentedFrame();
        freshJpegReceipts.current = null;
      }
      if (frame.kind === "started") {
        awaitingVideoFrameRef.current = controller.captureMode() === "video";
      }
      if (frame.kind === "frame") {
        onJpegFrame(frame, binaryPayload);
      } else if (frame.kind === "viewportEpoch") {
        controller.noteViewportEpoch(frame.epoch);
        logicalViewportRef.current = frame.logicalViewport;
        patchStreamState({ logicalViewport: frame.logicalViewport });
      } else if (frame.kind === "rttProbe") {
        // Answered before anything else this frame could imply: the host is
        // timing this reply, so any work in between would be measured as link
        // latency. The estimate it carries is the PREVIOUS probe's result.
        controlPlaneRttRef.current = frame.controlPlaneRttMs;
        send({
          kind: "rttProbeAck",
          hasBinaryPayload: false,
          probeId: frame.probeId,
        });
        hostSilence.noteProbe(frame.probeId);
      } else if (frame.kind === "inputAck") {
        inputAckWatch.noteAck(frame.armEpoch, frame.lastSeq);
        controller.noteInputAck(frame.armEpoch, frame.lastSeq);
      } else if (frame.kind === "captureMode") {
        onCaptureMode(frame.mode);
      } else if (frame.kind === "sdpOffer") {
        attemptedVideo = true;
      } else if (frame.kind === "agentCursor") {
        // Only the video plane can be looking at a superseded viewport: a
        // JPEG tile's cursor is decoration over whatever frame it has painted,
        // and per-frame correlation is a thing input needs, not an overlay.
        if (
          shouldAcceptAgentCursorFrame(
            controller.captureMode(),
            frame.epoch,
            controller.viewportEpoch(),
          )
        ) {
          agentCursorSerial += 1;
          setAgentCursorState({
            client,
            value: {
              type: frame.type,
              normalizedX: frame.normalizedX,
              normalizedY: frame.normalizedY,
              label: frame.label,
              id: agentCursorSerial,
            },
          });
        }
      }
      videoPlane.handleServerFrame(frame);
      handleScreencastFrame(frame, patchStreamState, (failure) => {
        signalingOpenRef.current = false;
        hostSilence.stop();
        if (onStreamStopped(failure) === true) {
          videoModeAwaitingCommitRef.current = false;
          controller.clearLocalArm(false);
          setAgentCursorState(null);
          patchStreamState(CONNECTING_PRESENTATION);
        }
      });
      if (frame.kind === "navState") {
        controller.noteNavState(frame.url, frame.loading);
        patchStreamState((base) => ({
          navState: {
            url: frame.url,
            canGoBack: frame.canGoBack,
            canGoForward: frame.canGoForward,
            loading: frame.loading,
          },
          navigationsEnded:
            base.navState.loading && !frame.loading
              ? base.navigationsEnded + 1
              : base.navigationsEnded,
        }));
      } else if (frame.kind === "unsupportedInteraction") {
        toastScreencastUnsupportedInteraction(frame.feature);
      }
      applyScreencastArmFrame({
        frame,
        controller,
        onDialogOpened: (nextDialog) => {
          setDialogState({ client, value: nextDialog });
        },
        onDialogSettled: () => {
          setDialogState(null);
        },
      });
    };

    stream =
      viewer !== undefined
        ? viewer.attach({ onServerFrame, onConnectionStatus })
        : new BrowserScreencastStreamClient({
            wsStreamClient: client,
            scope,
            sessionId,
            tabId,
            viewerId: viewerId ?? null,
            maxWidth: profile.maxWidth,
            maxHeight: profile.maxHeight,
            quality: profile.quality,
            format: "jpeg",
            // Every shell drives the tab it shows: phone, web and desktop alike.
            // The host still honours `"viewer"` from older builds that declare it.
            role: "tile",
            // Read at subscribe time rather than held as a value: in the common
            // order the open that minted it resolved before this tile could mount.
            // `handoffTokenGeneration` in the deps covers the other order - a token
            // recorded after this stream opened re-runs the effect, so the opener
            // presents it instead of leaving the host's claim held until some
            // unrelated re-subscribe. A spent token presented again is inert there.
            handoffToken: handoffTokenFor({ hostId, sessionId, tabId }),
            callbacks: { onServerFrame, onConnectionStatus },
          });
    streamRef.current = stream;
    if (construction.opened) noteNegotiatedInput();
    const opened = stream;
    for (const frame of beforeOpen) opened.sendClientFrame(frame);

    // The mux can survive a network handoff that stopped the video path.
    // A parked viewer gets a fresh attachment on that edge, even when the
    // mux continues its existing subscription.
    const reattachParkedViewer = (): void => {
      if (attemptedVideo && controller.captureMode() === "jpeg") {
        attemptedVideo = false;
        setNetworkGeneration((generation) => generation + 1);
      }
    };
    const stopNetworkWatch =
      runnerHost === null
        ? onWakeReconnect(reattachParkedViewer)
        : subscribeWakeSignals(runnerHost, (reason) => {
            if (reason !== "wake-resume") reattachParkedViewer();
          });

    return () => {
      signalingOpenRef.current = false;
      inputAckWatch.stop();
      if (inputAckWatchRef.current === inputAckWatch)
        inputAckWatchRef.current = null;
      stopNetworkWatch();
      hostSilence.stop();
      if (hostSilenceRef.current === hostSilence) hostSilenceRef.current = null;
      if (streamRef.current === opened) streamRef.current = null;
      freshJpegReceipts.current = null;
      controller.retirePresentedFrame();
      controller.noteViewportEpoch(null);
      controller.setCaptureMode("jpeg");
      unsubscribeInputTransport();
      controller.setInputTransport(null);
      videoPlane.close();
      if (videoPlaneRef.current === videoPlane) videoPlaneRef.current = null;
      if (videoRecovery.current?.owner === videoPlane)
        videoRecovery.current = null;
      // H28: the view goes with the stats, or a healthy re-subscribe paints the
      // dead round's `srcObject` until its first decoded frame lands.
      setVideoView(NO_VIDEO_VIEW);
      setVideoStats(null);
      controller.noteStreamLost(true);
      controller.noteStreamDetached();
      if (viewer === undefined) opened.close();
    };
  }, [
    client,
    controller,
    cancelPaint,
    scope,
    handoffTokenGeneration,
    hostId,
    hostUpdateRetries,
    networkGeneration,
    options.suppressSubscription,
    patchStreamState,
    profile,
    readControlPlaneRttMs,
    runnerHost,
    sessionId,
    tabId,
    viewerId,
    viewer,
    visible,
  ]);

  const sendViewport = useCallback((viewport: ScreencastViewportInput) => {
    lastViewportRef.current = viewport;
    streamRef.current?.sendClientFrame({
      kind: "viewport",
      hasBinaryPayload: false,
      ...viewport,
    });
  }, []);
  useScreencastViewportBridge(viewportRef, visible, profile, sendViewport);

  // Keeps the two dormant-snapshot latest-value refs current after every
  // commit - a plain PASSIVE effect (not a render-time write, which
  // `react-hooks/refs` disallows; not a layout effect either). Layout
  // effects flush synchronously during commit, before any passive effect's
  // cleanup runs - so on the very commit that flips `videoActive` to false
  // (plane fallback, visible/client change: both derive from the same
  // `videoViewState` that also nulls `videoView.media`), a layout-effect
  // sync would already have overwritten the ref with the new `false` before
  // the video-attach effect's passive cleanup below reads it, silently
  // dropping the snapshot on every teardown but a bare unmount. A passive
  // effect runs its cleanup-then-create in DECLARATION order alongside every
  // other passive effect in the same commit: this one has no cleanup, so its
  // create (the ref write) runs after every passive cleanup already fired -
  // including the video-attach effect's, below - which is what lets that
  // cleanup still read the value from the render being torn down. General
  // hazard, not just this hook: any latest-value ref read inside a passive
  // effect's cleanup must be synced by another PASSIVE effect, never a
  // layout effect.
  useEffect(() => {
    videoActiveRef.current = videoView.active;
    clientRef.current = client;
    presentedImageRef.current = planeView.image;
    captureDormantSnapshotRef.current = options.captureDormantSnapshot;
    requestNewTabRef.current = options.onRequestNewTab;
    requestCloseTabRef.current = options.onRequestCloseTab;
    const watchdog = hostSilenceRef.current;
    if (videoView.active) {
      if (
        freshPixelsCallbackRef.current !== undefined &&
        canPresentPixels(planeView.lifecycle) &&
        overlayButtonRef.current?.hidden === false
      ) {
        notifyFreshPixels();
      }
      videoModeAwaitingCommitRef.current = false;
      if (watchdog?.isSilent() === true) {
        queueMicrotask(watchdog.presentationCommitted);
      }
    }
  });

  /**
   * The `<video>` half of the video plane. The tile renders the element (with
   * the same overlay above it as the `<img>`); everything about the media -
   * attaching it, its geometry, and the decoded-frame liveness that reports
   * `videoPlaneState: "live"` - is owned here, so both tile variants stay
   * pure JSX.
   */
  useEffect(() => {
    const element = videoRef.current;
    const media = videoView.media;
    const plane = videoPlaneRef.current;
    if (element === null || media === null || plane === null) return;
    let attached = true;
    element.srcObject = media;
    const noteSize = (): void => {
      setVideoFrameSize(
        element.videoWidth > 0 && element.videoHeight > 0
          ? { width: element.videoWidth, height: element.videoHeight }
          : null,
      );
    };
    // loadeddata supplies the first decoded frame even when the document is
    // hidden and presentation callbacks are paused.
    const acceptDecodedFrame = (
      metadata: VideoFrameCallbackMetadata | null,
    ): void => {
      if (!attached || !plane.noteVideoFrame(media, metadata)) return;
      if (controller.captureMode() === "video") {
        const size = videoFrameGeometry(element, logicalViewportRef.current);
        if (size !== null && !sameFrameSize(videoGeometryRef.current, size)) {
          videoGeometryRef.current = size;
          patchStreamState({ paintedSize: size });
        }
        if (metadata !== null)
          noteSurfaceFrame(element, overlayButtonRef.current);
        hostSilenceRef.current?.noteVideoPresented(media);
        if (awaitingVideoFrameRef.current) {
          awaitingVideoFrameRef.current = false;
          patchStreamState((base) => withLivePixels(base, "video"));
        }
      }
      const pending = videoRecovery.current;
      if (pending?.owner !== plane) return;
      if (controller.captureMode() === "jpeg") {
        pending.frame = media;
        return;
      }
      videoRecovery.current = null;
      patchStreamState((base) => withLivePixels(base, "video"));
    };
    const noteFrame = (): void => {
      acceptDecodedFrame(null);
    };
    let frameHandle: number | null = null;
    // The metadata argument is the whole glass-to-glass measurement:
    // `captureTime`/`receiveTime`/`expectedDisplayTime` are the only
    // client-side view of capture-to-paint there is, and discarding them was
    // what left `glassToGlassMs` null on every sample.
    const onDecodedFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (!attached) return;
      acceptDecodedFrame(metadata);
      frameHandle = element.requestVideoFrameCallback(onDecodedFrame);
    };
    if (typeof element.requestVideoFrameCallback === "function") {
      frameHandle = element.requestVideoFrameCallback(onDecodedFrame);
    } else {
      // No per-frame callback (an older WebView, jsdom): media progress is the
      // only decode evidence available.
      element.addEventListener("playing", noteFrame);
      element.addEventListener("timeupdate", noteFrame);
    }
    element.addEventListener("loadeddata", noteFrame);
    element.addEventListener("loadedmetadata", noteSize);
    element.addEventListener("resize", noteSize);
    noteSize();
    startPlayback(element);
    return () => {
      attached = false;
      // Snapshot before anything else touches the element: `srcObject`
      // clearing below (and, on a real unmount, DOM removal right after
      // this cleanup returns) is the deadline - the element still has its
      // last decoded frame right now.
      captureDormantSnapshotRef.current(element, videoActiveRef.current);
      if (frameHandle !== null) element.cancelVideoFrameCallback(frameHandle);
      element.removeEventListener("playing", noteFrame);
      element.removeEventListener("timeupdate", noteFrame);
      element.removeEventListener("loadeddata", noteFrame);
      element.removeEventListener("loadedmetadata", noteSize);
      element.removeEventListener("resize", noteSize);
      element.srcObject = null;
    };
  }, [controller, patchStreamState, videoView.media]);

  useEffect(() => {
    controller.setVisible(visible);
    if (visible) return;
    controller.detachLocalArm();
    // Refs and host disarm must win immediately; React state follows after
    // this visibility effect commits so the hidden render cannot route input.
    queueMicrotask(resetLocalArmState);
  }, [controller, resetLocalArmState, visible]);

  useLayoutEffect(() => {
    controller.setFrameSize(frameSize);
  }, [controller, frameSize]);

  useEffect(() => {
    const tile = tileRef.current;
    if (tile === null || armedEpoch === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      controller.handleTileKeyDown(event);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      controller.handleTileKeyUp(event);
    };
    tile.addEventListener("keydown", onKeyDown, true);
    tile.addEventListener("keyup", onKeyUp, true);
    return () => {
      tile.removeEventListener("keydown", onKeyDown, true);
      tile.removeEventListener("keyup", onKeyUp, true);
    };
  }, [armedEpoch, controller]);

  // For the controller's whole life, not only while the render shows it
  // armed: a granted pre-arm, or a grant whose render has not yet committed,
  // already holds keys. A key awaiting the grant is also owed a release.
  useEffect(() => {
    const onBeforeInput = (event: InputEvent): void => {
      controller.handleBeforeInput(event);
    };
    const onDocumentKeyUp = (event: KeyboardEvent): void => {
      controller.handleDocumentKeyUp(event);
    };
    const onVisibilityChange = (): void => {
      if (isDocumentVisible()) return;
      controller.abandonPointers();
      controller.abandonKeystrokes();
    };
    document.addEventListener("beforeinput", onBeforeInput, true);
    document.addEventListener("keyup", onDocumentKeyUp, true);
    document.addEventListener("focusin", controller.noteLocalFocusChange, true);
    document.addEventListener(
      "focusout",
      controller.noteLocalFocusChange,
      true,
    );
    window.addEventListener("blur", controller.abandonKeystrokes);
    const unsubscribe = subscribeDocumentVisibility(onVisibilityChange);
    return () => {
      document.removeEventListener("beforeinput", onBeforeInput, true);
      document.removeEventListener("keyup", onDocumentKeyUp, true);
      document.removeEventListener(
        "focusin",
        controller.noteLocalFocusChange,
        true,
      );
      document.removeEventListener(
        "focusout",
        controller.noteLocalFocusChange,
        true,
      );
      window.removeEventListener("blur", controller.abandonKeystrokes);
      unsubscribe();
    };
  }, [controller]);

  // Listened to armed or not: a wheel over the tile scrolls the tab, and from
  // a tile without control it asks for control first (`handleWheel`). Still
  // re-attached on every arm change, in case the overlay mounted after the
  // effect last ran.
  useEffect(() => {
    const button = overlayButtonRef.current;
    if (button === null) return;
    const onWheel = (event: WheelEvent): void => {
      controller.handleWheel(event, button);
    };
    button.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      button.removeEventListener("wheel", onWheel);
    };
  }, [armedEpoch, controller]);

  // Identical bytes do not trigger a new load. Confirm the fresh sequence
  // after React has revealed the JPEG and the controller has its geometry.
  useEffect(() => {
    const element = imageRef.current;
    if (
      renderedImage === null ||
      element === null ||
      !showsDecodedJpeg(element, renderedImage)
    ) {
      return;
    }
    queueMicrotask(() => {
      if (
        presentedImageRef.current === renderedImage &&
        imageRef.current === element &&
        showsDecodedJpeg(element, renderedImage)
      ) {
        notePresented(renderedImage);
      }
    });
  }, [renderedImage, videoView.active, notePresented]);

  // Republish the JPEG presentation after a hidden window returns. Its image
  // may have decoded while occluded without an observable load event, leaving
  // the controller without a sequence to map input against on a still page.
  useEffect(() => {
    let wasVisible = document.visibilityState === "visible";
    const onVisibilityChange = (): void => {
      const isVisible = document.visibilityState === "visible";
      const returned = isVisible && !wasVisible;
      wasVisible = isVisible;
      if (!returned) return;
      const presented = presentedImageRef.current;
      const element = imageRef.current;
      if (
        presented === null ||
        element === null ||
        !showsDecodedJpeg(element, presented)
      ) {
        return;
      }
      notePresented(presented);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [notePresented]);

  const {
    presentation: basePresentation,
    hostSilent,
    reconnecting,
  } = screencastPresentation({
    streamState,
    client,
    subscribed,
    videoActive: videoView.active,
    hasPainted,
    inputAckStalled,
    hostUnreachable: options.hostUnreachable === true,
  });
  const lossActive = hasBoundedLoss({
    visible,
    hostSilent,
    inputAckStalled,
    presentation: basePresentation,
    lifecycle: planeView.lifecycle,
    pageCrashed: options.pageCrashed,
  });
  const lossExpired = useBoundedLoss(lossActive, retryGeneration);
  const presentation = lossExpired ? "unavailable" : basePresentation;
  const inputHeld = isInputHeld({
    presentation,
    // A fresh picture can clear the reconnect marker while signaling is
    // still parked. Only continuation restores that subscription's input.
    signalingHeld:
      streamState.client === client && streamState.heldPresentation !== null,
    hostSilent,
    inputAckStalled,
    pageCrashed: options.pageCrashed,
    visible,
    suppressSubscription: options.suppressSubscription === true,
    lifecycle: planeView.lifecycle,
  });
  useLayoutEffect(() => {
    inputHeldRef.current = inputHeld;
    if (inputHeld) controller.noteStreamHeld();
    else controller.noteStreamResumed();
  }, [controller, inputHeld]);
  const canClaimFit = (): boolean =>
    signalingOpenRef.current &&
    !inputHeldRef.current &&
    !hostSilenceRef.current?.isSilent();
  return {
    refs,
    ...planeView,
    presentation,
    inputHeld,
    reconnecting: reconnecting && presentation === "held",
    reconnectingAfterMask: isReconnectingAfterMask(streamState, client),
    retry: () => {
      setRetryGeneration((generation) => generation + 1);
      patchStreamState({ lifecycle: "waiting", details: null });
      setNetworkGeneration((generation) => generation + 1);
    },
    ...(hostSilent
      ? { lifecycle: "stale", details: RECONNECTING_DETAILS }
      : {}),
    armedEpoch,
    dialog,
    composing,
    fieldEditConflict,
    ...textFieldPresentation(textField),
    preparePaste: controller.preparePaste,
    disarm: controller.disarm,
    requestNav: controller.requestNav,
    afterPressReachesHost: (run) => {
      const ackWindow = fitAckWindowRef.current;
      if (ackWindow === null || !canClaimFit()) return;
      controller.afterPressReachesHost(() => {
        if (ackWindow === fitAckWindowRef.current && canClaimFit()) run();
      });
    },
    cancelTouchForPinch: controller.cancelTouchForPinch,
    hasTextFocusSupport: controller.hasTextFocusSupport,
    releaseForwardedPageKeys: controller.releaseForwardedPageKeys,
    respondToDialog: controller.respondToDialog,
    notePresented,
    agentCursor,
    overlayHandlers: controller.overlayHandlers,
    imeHandlers: controller.imeHandlers,
  };
}

function screencastPresentation(input: {
  readonly streamState: ScreencastRenderState;
  readonly client: ScreencastHostClient | null;
  readonly subscribed: boolean;
  readonly videoActive: boolean;
  readonly hasPainted: boolean;
  readonly inputAckStalled: boolean;
  readonly hostUnreachable: boolean;
}): {
  presentation: ScreencastSession["presentation"];
  hostSilent: boolean;
  reconnecting: boolean;
} {
  const { streamState } = input;
  const current = streamState.client === input.client;
  const lifecycle = current ? streamState.lifecycle : "connecting";
  const planeWaiting =
    streamState.captureMode === "video" && !input.videoActive;
  const hostSilent = isHostSilent(input, current, lifecycle);
  const held = isPresentationHeld({
    lifecycle,
    hostSilent: hostSilent || input.inputAckStalled,
    planeWaiting,
    switchingPlane: streamState.switchingPlane,
    videoActive: input.videoActive,
  });
  let presentation: ScreencastSession["presentation"] = "live";
  if (lifecycle === "failed" || lifecycle === "disconnected")
    presentation = "unavailable";
  else if (!input.hasPainted) presentation = "opening";
  else if (held) presentation = "held";
  return {
    presentation,
    hostSilent,
    reconnecting:
      presentation === "held" &&
      (hostSilent ||
        input.inputAckStalled ||
        (!streamState.switchingPlane &&
          !(lifecycle === "live" && planeWaiting))),
  };
}

function isHostSilent(
  input: {
    readonly hostUnreachable: boolean;
    readonly subscribed: boolean;
    readonly streamState: ScreencastRenderState;
  },
  current: boolean,
  lifecycle: ScreencastLifecycle,
): boolean {
  return (
    input.hostUnreachable ||
    (input.subscribed &&
      current &&
      input.streamState.hostSilent &&
      canPresentPixels(lifecycle))
  );
}

function hasBoundedLoss(input: {
  readonly visible: boolean;
  readonly hostSilent: boolean;
  readonly inputAckStalled: boolean;
  readonly presentation: ScreencastSession["presentation"];
  readonly lifecycle: ScreencastLifecycle;
  readonly pageCrashed: boolean | undefined;
}): boolean {
  return (
    input.visible &&
    (input.hostSilent || input.inputAckStalled) &&
    input.presentation === "held" &&
    input.lifecycle !== "complete" &&
    input.pageCrashed !== true
  );
}

function useBoundedLoss(active: boolean, retryGeneration: number): boolean {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(
      () => setExpired(true),
      UNBOUNDED_LOSS_TIMEOUT_MS,
    );
    return () => {
      window.clearTimeout(timer);
      setExpired(false);
    };
  }, [active, retryGeneration]);
  return active && expired;
}

function isPresentationHeld(input: {
  readonly lifecycle: ScreencastLifecycle;
  readonly hostSilent: boolean;
  readonly planeWaiting: boolean;
  readonly switchingPlane: boolean;
  readonly videoActive: boolean;
}): boolean {
  const { lifecycle, hostSilent, planeWaiting, switchingPlane, videoActive } =
    input;
  return (
    hostSilent ||
    lifecycle === "stale" ||
    lifecycle === "connecting" ||
    (lifecycle === "live" && planeWaiting) ||
    (lifecycle === "waiting" && !(switchingPlane && videoActive))
  );
}

function isInputHeld(input: {
  readonly presentation: ScreencastSession["presentation"];
  readonly signalingHeld: boolean;
  readonly hostSilent: boolean;
  readonly inputAckStalled: boolean;
  readonly pageCrashed: boolean | undefined;
  readonly visible: boolean;
  readonly suppressSubscription: boolean;
  readonly lifecycle: ScreencastLifecycle;
}): boolean {
  // An ordinary redial, or a moment with no stream client, is not held: input
  // made then waits for the next grant, as it does while the stream first
  // connects.
  return (
    input.signalingHeld ||
    input.presentation === "held" ||
    input.presentation === "unavailable" ||
    input.hostSilent ||
    input.inputAckStalled ||
    input.pageCrashed === true ||
    !input.visible ||
    input.suppressSubscription ||
    input.lifecycle === "complete"
  );
}

function videoFrameGeometry(
  video: HTMLVideoElement,
  logical: ScreencastFrameSize | null,
): ScreencastFrameSize | null {
  if (logical !== null) return logical;
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  return { width: video.videoWidth, height: video.videoHeight };
}

function sameFrameSize(
  previous: ScreencastFrameSize | null,
  next: ScreencastFrameSize,
): boolean {
  return (
    previous !== null &&
    previous.width === next.width &&
    previous.height === next.height
  );
}

interface InputAckWatch {
  readonly noteSent: (armEpoch: number, seq: number) => void;
  readonly noteAck: (armEpoch: number, lastSeq: number) => void;
  readonly reset: () => void;
  readonly stop: () => void;
}

function forwardScreencastFrame(
  stream: BrowserScreencastStreamClient | null,
  watch: InputAckWatch | null,
  frame: BrowserScreencastClientFrame,
): void {
  if (stream === null) return;
  if ("armEpoch" in frame && "seq" in frame)
    watch?.noteSent(frame.armEpoch, frame.seq);
  stream.sendClientFrame(frame);
}

function watchInputAcks(update: (stalled: boolean) => void): InputAckWatch {
  // Later input must not postpone the oldest outstanding acknowledgement.
  let pending: {
    readonly armEpoch: number;
    readonly seq: number;
    readonly sentAt: number;
  }[] = [];
  let timer: number | null = null;
  const cancel = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  const schedule = (): void => {
    if (timer !== null || pending.length === 0) return;
    const oldest = pending[0];
    timer = window.setTimeout(
      () => {
        timer = null;
        update(true);
      },
      Math.max(0, oldest.sentAt + INPUT_ACK_TIMEOUT_MS - Date.now()),
    );
  };
  const reset = (): void => {
    cancel();
    pending = [];
    update(false);
  };
  return {
    noteSent: (armEpoch, seq) => {
      if (pending.length > 0 && pending[0].armEpoch !== armEpoch) reset();
      pending.push({ armEpoch, seq, sentAt: Date.now() });
      schedule();
    },
    noteAck: (armEpoch, lastSeq) => {
      const remaining = pending.filter(
        (item) => item.armEpoch !== armEpoch || item.seq > lastSeq,
      );
      if (remaining.length === pending.length) return;
      pending = remaining;
      cancel();
      const oldest = pending.at(0);
      const stalled =
        oldest !== undefined &&
        Date.now() - oldest.sentAt >= INPUT_ACK_TIMEOUT_MS;
      update(stalled);
      if (!stalled) schedule();
    },
    reset,
    stop: () => {
      reset();
    },
  };
}

function textFieldPresentation(
  field: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "mode"
  > | null,
): Pick<ScreencastSession, "textFieldRect" | "canPasteToField"> {
  return {
    textFieldRect: field?.rect ?? null,
    canPasteToField: field?.mode === "mirrored",
  };
}

function sameTextFieldRect(
  left: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "mode"
  > | null,
  right: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "mode"
  > | null,
): boolean {
  if (left === null || right === null) return left === right;
  if (left.mode !== right.mode) return false;
  if (left.rect === null || right.rect === null)
    return left.rect === right.rect;
  return (
    left.rect.x === right.rect.x &&
    left.rect.y === right.rect.y &&
    left.rect.width === right.rect.width &&
    left.rect.height === right.rect.height
  );
}

/**
 * The render-facing view of both planes: which one is painting, and the
 * lifecycle / geometry / nav state it reports. Pure derivation, pulled out of
 * the hook so its own branching stays readable. `subscribed` is a parameter
 * rather than recomputed here because the caller gates its interaction slices
 * on the same value.
 */
function deriveScreencastPlaneView(input: {
  readonly client: ScreencastHostClient | null;
  readonly subscribed: boolean;
  readonly streamState: ScreencastRenderState;
  readonly videoViewState: VideoPlaneView;
  readonly videoStats: WebrtcVideoStatsSample | null;
  readonly videoFrameSize: ScreencastFrameSize | null;
}): Pick<
  ScreencastSession,
  | "image"
  | "video"
  | "videoStats"
  | "lifecycle"
  | "details"
  | "frameSize"
  | "navState"
  | "navigationsEnded"
> {
  const { streamState, subscribed } = input;
  const current = streamState.client === input.client;
  const video = subscribed
    ? {
        ...input.videoViewState,
        active:
          current &&
          streamState.captureMode === "video" &&
          input.videoViewState.active,
      }
    : NO_VIDEO_VIEW;
  // The first decoded frame makes video live. After that, peer and stream
  // state own liveness because a static page can stop producing frames.
  const lifecycle = current ? streamState.lifecycle : "connecting";
  // Both planes map the same host viewport, even during a plane switch.
  const frameSize = planeFrameSize(
    streamState,
    current,
    video.active,
    input.videoFrameSize,
  );
  return {
    image: current ? streamState.image : null,
    video,
    videoStats: subscribed ? input.videoStats : null,
    lifecycle: video.active && lifecycle === "waiting" ? "live" : lifecycle,
    details: current
      ? streamState.details
      : clientlessDetails(input.client === null),
    frameSize,
    navState: current ? streamState.navState : EMPTY_SCREENCAST_NAV_STATE,
    navigationsEnded: current ? streamState.navigationsEnded : 0,
  };
}

function planeFrameSize(
  state: ScreencastRenderState,
  current: boolean,
  videoActive: boolean,
  videoSize: ScreencastFrameSize | null,
): ScreencastFrameSize | null {
  if (!current) return state.paintedSize ?? (videoActive ? videoSize : null);
  return (
    state.paintedSize ??
    state.logicalViewport ??
    (videoActive ? videoSize : state.frameSize)
  );
}

type ScreencastPicture = ScreencastImage | MediaStream;

interface HostSilenceWatch {
  readonly noteProbe: (probeId: number) => void;
  readonly noteJpegReceived: (image: ScreencastImage) => void;
  readonly noteJpegPresented: (image: ScreencastImage) => void;
  readonly noteVideoPresented: (source: MediaStream) => void;
  readonly presentationCommitted: () => void;
  readonly isSilent: () => boolean;
  readonly stop: () => void;
}

/** Host probes traverse the tab's subscription. Relay pongs stop at the edge. */
function watchHostSilence(
  readSelectedPicture: () => ScreencastPicture | null,
  update: (silent: boolean) => void,
): HostSilenceWatch {
  let deadline: number | null = null;
  let lastProbeId = -1;
  let silentAtProbeId: number | null = null;
  let renewedJpeg: ScreencastImage | null = null;
  let renewedPicture: ScreencastPicture | null = null;

  // The video path can still paint while the host's control stream is silent.
  const recoverIfReady = (): void => {
    if (
      silentAtProbeId === null ||
      lastProbeId === silentAtProbeId ||
      renewedPicture === null ||
      renewedPicture !== readSelectedPicture()
    ) {
      return;
    }
    silentAtProbeId = null;
    renewedPicture = null;
    renewedJpeg = null;
    update(false);
  };

  const noteNewPicture = (picture: ScreencastPicture): void => {
    if (silentAtProbeId === null) return;
    renewedPicture = picture;
    recoverIfReady();
  };

  return {
    noteProbe: (probeId) => {
      if (probeId <= lastProbeId) return;
      lastProbeId = probeId;
      if (deadline !== null) window.clearTimeout(deadline);
      deadline = window.setTimeout(() => {
        deadline = null;
        const enteredSilence = silentAtProbeId === null;
        silentAtProbeId = lastProbeId;
        renewedJpeg = null;
        renewedPicture = null;
        if (enteredSilence) update(true);
      }, HOST_PROBE_SILENCE_MS);
      recoverIfReady();
    },
    noteJpegReceived: (image) => {
      if (silentAtProbeId !== null) renewedJpeg = image;
    },
    noteJpegPresented: (image) => {
      if (image === renewedJpeg) noteNewPicture(image);
    },
    noteVideoPresented: noteNewPicture,
    presentationCommitted: recoverIfReady,
    isSilent: () => silentAtProbeId !== null,
    stop: () => {
      if (deadline !== null) window.clearTimeout(deadline);
      deadline = null;
      silentAtProbeId = null;
      lastProbeId = -1;
      renewedJpeg = null;
      renewedPicture = null;
    },
  };
}

/** The only detail line a tile with no client of its own ever shows. */
function clientlessDetails(clientless: boolean): string | null {
  return clientless ? "Waiting for the host stream." : null;
}

/** Whether an `agentCursor` frame is looking at the viewport currently painting. */
function shouldAcceptAgentCursorFrame(
  captureMode: BrowserScreencastCaptureMode,
  frameEpoch: number,
  viewportEpoch: number | null,
): boolean {
  return captureMode !== "video" || frameEpoch === viewportEpoch;
}

function resetScreencastStateForClient(
  current: ScreencastRenderState,
  client: ScreencastHostClient | null,
): ScreencastRenderState {
  if (current.client === client) return current;
  return {
    ...CONNECTING_PRESENTATION,
    client,
    paintedSize: current.paintedSize,
    details: clientlessDetails(client === null),
    navState: EMPTY_SCREENCAST_NAV_STATE,
    navigationsEnded: 0,
  };
}

function handleStreamStatus(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
  patch: (patch: ScreencastStatePatch) => void,
): void {
  if (status === "open") {
    patch({ lifecycle: "waiting", details: null, switchingPlane: false });
    return;
  }
  if (status === "connecting") {
    patch({ lifecycle: "connecting", details: null, switchingPlane: false });
    return;
  }
  if (status === "reconnecting") {
    patch({
      lifecycle: "stale",
      details: RECONNECTING_DETAILS,
      switchingPlane: false,
    });
    return;
  }
  if (reason?.kind === "fatalError") {
    patch({ lifecycle: "failed", details: reason.details.reason });
    return;
  }
  patch({
    lifecycle: "disconnected",
    details: "Screencast stream disconnected.",
  });
}

function canPresentPixels(lifecycle: ScreencastLifecycle): boolean {
  return (
    lifecycle !== "failed" &&
    lifecycle !== "complete" &&
    lifecycle !== "disconnected"
  );
}

function withLivePixels(
  base: ScreencastRenderState,
  mode: BrowserScreencastCaptureMode,
): Partial<ScreencastRenderState> {
  if (!canPresentPixels(base.lifecycle)) {
    return {};
  }
  const presentation: Pick<ScreencastRenderState, "lifecycle" | "details"> = {
    lifecycle: "live",
    details: null,
  };
  return {
    ...presentation,
    paintedSize:
      base.logicalViewport ??
      (mode === "jpeg" ? base.frameSize : base.paintedSize) ??
      base.paintedSize,
    switchingPlane: false,
    jpegAtSwitch: null,
    heldPresentation:
      base.heldPresentation === null
        ? null
        : { ...base.heldPresentation, ...presentation },
  };
}

function handleScreencastFrame(
  frame: BrowserScreencastServerFrame,
  patch: (patch: ScreencastStatePatch) => void,
  onEnd: (failure: string | null) => void,
): void {
  if (frame.kind === "started" || frame.kind === "resized") {
    patch({
      ...(frame.kind === "started"
        ? { lifecycle: "waiting", details: null, switchingPlane: false }
        : {}),
      frameSize: { width: frame.frameWidth, height: frame.frameHeight },
    });
    return;
  }
  if (frame.kind === "failed") {
    patch({
      lifecycle: "failed",
      hostSilent: false,
      details: frame.reason,
      heldPresentation: null,
    });
    onEnd(frame.reason);
    return;
  }
  if (frame.kind === "complete") {
    patch({
      lifecycle: "complete",
      hostSilent: false,
      details: "Screencast ended.",
      heldPresentation: null,
    });
    onEnd(null);
  }
}

function useScreencastViewportBridge(
  ref: RefObject<HTMLElement | null>,
  visible: boolean,
  profile: ScreencastProfile,
  sendViewport: (viewport: ScreencastViewportInput) => void,
): void {
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    let timer: number | null = null;
    const push = (width: number, height: number): void => {
      sendViewport({
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
        dpr: clampScreencastDpr(profile, window.devicePixelRatio),
      });
    };
    const emit = (width: number, height: number): void => {
      if (!visible) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        push(width, height);
      }, VIEWPORT_DEBOUNCE_MS);
    };
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        emit(entry.contentRect.width, entry.contentRect.height);
        break;
      }
    });
    observer.observe(element);
    // The FIRST measurement is not resize churn, so it does not wait out the
    // debounce: the host starts capturing at subscribe, and 200ms of silence
    // is 200ms of capture against whatever metrics the tab was left on. A tile
    // with no layout yet has nothing to state - the observer's own first
    // callback covers that case.
    if (visible && element.clientWidth > 0 && element.clientHeight > 0) {
      push(element.clientWidth, element.clientHeight);
    }
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [profile, ref, sendViewport, visible]);
}

function applyArmRevocation(
  controller: ScreencastController,
  frame: Extract<BrowserScreencastServerFrame, { kind: "revoked" }>,
): void {
  if (
    controller.activeArmEpoch() !== frame.armEpoch &&
    controller.desiredArmEpoch() !== frame.armEpoch
  ) {
    return;
  }
  // A refused pre-arm is the one teardown that says nothing about this
  // tile's own state - only that someone else is driving.
  if (frame.cause === "denied") controller.notePreArmDenied();
  if (frame.cause === "disarmed") controller.clearLocalArm(false);
  else controller.noteArmDisplaced();
}

/**
 * The arm half of a server frame: what it does to the local arm, and - since
 * a dialog only exists inside one - to the dialog the arm carries. Pulled out
 * of the frame handler so that handler stays a flat dispatch over frame kinds;
 * everything here is one concern, the arm lifecycle.
 */
function applyScreencastArmFrame(input: {
  readonly frame: BrowserScreencastServerFrame;
  readonly controller: ScreencastController;
  readonly onDialogOpened: (dialog: ScreencastDialog) => void;
  readonly onDialogSettled: () => void;
}): void {
  const { frame, controller } = input;
  if (frame.kind === "failed" || frame.kind === "complete") {
    controller.clearLocalArm(false);
    return;
  }
  if (frame.kind === "armed") {
    // `noteArmed` reports the engagement itself when this arm was a
    // deliberate one; a pre-arm's `armed` deliberately renders nothing. An
    // `armed` for any other epoch is a superseded request's, and is dropped.
    if (controller.desiredArmEpoch() === frame.armEpoch) {
      controller.noteArmed(frame.armEpoch);
    }
    return;
  }
  if (frame.kind === "revoked") {
    applyArmRevocation(controller, frame);
    return;
  }
  if (frame.kind === "dialogOpened") {
    const armEpoch = controller.activeArmEpoch();
    const current = controller.activeDialog();
    if (
      armEpoch === null ||
      (current !== null && frame.generation <= current.generation)
    ) {
      return;
    }
    const dialog: ScreencastDialog = { ...frame, armEpoch };
    controller.setActiveDialog(dialog);
    input.onDialogOpened(dialog);
    return;
  }
  if (
    frame.kind === "dialogSettled" &&
    controller.activeDialog()?.generation === frame.generation
  ) {
    controller.setActiveDialog(null);
    input.onDialogSettled();
  }
}
