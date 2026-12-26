import { TouchPictures, TypingPictures } from "./displayed-picture";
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
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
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
  NO_TOUCH_GESTURES,
  type KeyboardBandPan,
  type ScreencastController,
  type ScreencastDialog,
  type ScreencastFieldInput,
  type ScreencastImeHandlers,
  type ScreencastInputAccess,
  type ScreencastInputTransport,
  type ScreencastOverlayHandlers,
  type ScreencastPresentedFrame,
  type ScreencastSessionRefs,
  type ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import type {
  AgentCursorPosition,
  ScreencastFrameSize,
} from "@/lib/browser-view/sessions/screencast-input-encoding";
import {
  clampScreencastDpr,
  screencastProfile,
} from "@/lib/browser-view/sessions/screencast-profile";
import {
  decodedVideoGeometry,
  type DecodedVideoGeometry,
} from "@/lib/browser-view/sessions/decoded-video-geometry";
import {
  COUNTED_PAGE_PICTURE,
  createVideoPageMarks,
  type VideoPageMarks,
} from "@/lib/browser-view/sessions/video-page-marks";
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
import { createRelayHandoff, type RelaySurfaces } from "./relay-handoff";
import type {
  WebrtcSignalPort,
  WebrtcVideoStatsSample,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import {
  acquireBrowserMediaEntry,
  createBrowserMediaPeer,
} from "@/lib/browser-view/tiles/webrtc-media-registry";

const RECONNECTING_DETAILS = "Reconnecting to the screencast stream.";
// The host sends an RTT probe every 10s, even when the page is unchanged.
const HOST_PROBE_SILENCE_MS = 15_000;

function showsDecodedJpeg(
  element: HTMLImageElement,
  image: ScreencastImage,
): boolean {
  return (
    !element.hidden &&
    element.complete &&
    element.naturalWidth > 0 &&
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
  readonly src: string;
}

type TextFieldRect = NonNullable<
  Extract<BrowserScreencastServerFrame, { kind: "textField" }>["rect"]
>;

interface InputGrant {
  readonly epoch: number | "preArm";
  readonly transport: "peer" | "mux";
}

type Picture = "opening" | "retained" | "current" | "changing" | "obsolete";

export interface ScreencastSession {
  readonly textFieldRect?: TextFieldRect | null;
  /** The focused field's caret line, when the page can place it. */
  readonly textFieldCaret: TextFieldRect | null;
  /** The focused field, which changes only when focus moves to another one. */
  readonly textFieldTarget: string | null;
  /** Typing the stream has not carried yet, shown where the field status is. */
  readonly fieldDraft: string | null;
  readonly refs: ScreencastSessionRefs;
  /** The latest JPEG, kept available for negotiation and fallback. */
  readonly image: ScreencastImage | null;
  /**
   * The track mounts as soon as it can decode. It paints after its first
   * frame and the host's switch to video.
   */
  readonly video: VideoPlaneView;
  readonly relaySurfaces?: RelaySurfaces;
  /** The video plane's latest 5s stats sample; `null` off the live round. */
  readonly videoStats: WebrtcVideoStatsSample | null;
  readonly lifecycle: ScreencastLifecycle;
  readonly presentation: "opening" | "live" | "held" | "unavailable";
  readonly inputRoute: "peer" | "mux" | null;
  readonly inputAccess: ScreencastInputAccess;
  readonly pageInputAccess: ScreencastInputAccess;
  readonly awaitingOwnSize: boolean;
  readonly retry: () => void;
  readonly details: string | null;
  readonly frameSize: ScreencastFrameSize | null;
  readonly navState: BrowserNavState;
  /**
   * How many loads the page has finished on this stream: each `navState`
   * frame whose `loading` falls from true to false, and the first one of a
   * subscription that says nothing loads, since a load can end while no stream
   * is open to say so (never while a navigation made here has yet to be
   * sent). The wire names no navigation, so this is the only report that one
   * ended where the URL never moved (a download, an address with no page, a
   * failure). It is counted per frame, because two frames can be applied in
   * one render and a rendered `loading` would then never be true.
   */
  readonly navigationsEnded: number;
  /** Non-null only while this tile is visible AND the host has armed input. */
  readonly armedEpoch: number | null;
  readonly dialog: ScreencastDialog | null;
  readonly composing: boolean;
  readonly fieldEditConflict: boolean;
  readonly canPasteToField: boolean;
  readonly preparePaste: ScreencastController["preparePaste"];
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
  /** A phone's long-press menu, selection and drag, for the tile to draw. */
  readonly touchGestures: ScreencastTouchGestures;
  readonly beginTouchSelectionHandle: ScreencastController["beginTouchSelectionHandle"];
  readonly moveTouchSelectionHandle: ScreencastController["moveTouchSelectionHandle"];
  readonly endTouchSelectionHandle: ScreencastController["endTouchSelectionHandle"];
  readonly chooseTouchMenuAction: ScreencastController["chooseTouchMenuAction"];
  readonly dismissTouchMenu: ScreencastController["dismissTouchMenu"];
  readonly dismissTouchSelection: ScreencastController["dismissTouchSelection"];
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

/** The touch UI the client's stream left up; none after a client swap. */
function touchGesturesOf(
  state: ClientScoped<ScreencastTouchGestures> | null,
  client: ScreencastHostClient | null,
): ScreencastTouchGestures {
  return scopedToClient(state, client) ?? NO_TOUCH_GESTURES;
}

interface ScreencastRenderState {
  readonly hostSilent: boolean;
  readonly captureMode: BrowserScreencastCaptureMode;
  readonly logicalViewport: ScreencastFrameSize | null;
  readonly client: ScreencastHostClient | null;
  readonly image: ScreencastImage | null;
  readonly lifecycle: ScreencastLifecycle;
  readonly details: string | null;
  readonly frameSize: ScreencastFrameSize | null;
  readonly paintedSize: ScreencastFrameSize | null;
  readonly navState: BrowserNavState;
  readonly navigationsEnded: number;
}

const CONNECTING_PRESENTATION = {
  captureMode: "jpeg",
  hostSilent: false,
  image: null,
  lifecycle: "connecting",
  details: null,
  frameSize: null,
  paintedSize: null,
  logicalViewport: null,
} as const;

/** A partial, or a function of the client-reset base state, per `patchStreamState`. */
type ScreencastStatePatch =
  | Partial<ScreencastRenderState>
  | ((base: ScreencastRenderState) => Partial<ScreencastRenderState>);

export interface ScreencastSessionOptions {
  /** The pane measured without keyboard insets or preview controls. */
  readonly captureArea: ScreencastFrameSize | null;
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
  /** An agent acts and the host refuses this viewer's input meanwhile. */
  readonly agentHoldsInput?: boolean;
  readonly visible: boolean;
  /** Undefined outside opening Fit, null until the claim has a layout. */
  readonly openingLayout?: ScreencastFrameSize | null | undefined;
  readonly hasRetainedPicture?: boolean | undefined;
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
   * a reason here. A true result schedules a replacement capture.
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
  const { client, hostId, sessionId, tabId, visible, viewerId } = options;
  const appliedTouchRef = useAppliedNativeTouch(tabId);
  const runnerHost = useRunnerHostOrNull();
  const [networkGeneration, setNetworkGeneration] = useState(0);
  const [picture, setPicture] = useState<Picture>(
    options.hasRetainedPicture === true ? "retained" : "opening",
  );
  const [fieldEditConflict, setFieldEditConflict] = useState(false);
  const [textField, setTextField] = useState<Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "caret" | "mode" | "targetToken"
  > | null>(null);
  const [fieldInput, setFieldInput] = useState<ScreencastFieldInput>({
    draft: null,
    canPaste: false,
  });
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
  const waitingPageRef = useRef<number | null>(null);
  const fitPendingRef = useRef(false);
  const activeRoundRef = useRef<() => number | null>(() => null);
  const resizedRef = useRef<{
    notice: Extract<BrowserScreencastServerFrame, { kind: "resizedEmbeds" }>;
    at: number;
    readyAt: number[];
  } | null>(null);
  const pictureSupportRef = useRef(false);
  const [pictures] = useState(() => new TouchPictures());
  const [typingPictures] = useState(() => new TypingPictures());
  const typingSupportRef = useRef(false);
  const videoPlaneRef = useRef<VideoPlaneSession | null>(null);
  /** How this subscription's host names the current page's first picture. */
  const pageMarksRef = useRef<VideoPageMarks | null>(null);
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
  const geometryRef = useRef<DecodedVideoGeometry | null>(null);
  const logicalViewportRef = useRef<BrowserViewportGeometry | null | undefined>(
    undefined,
  );
  const videoGeometryRef = useRef<ScreencastFrameSize | null>(null);
  const inputHeldRef = useRef(false);
  // Loss can settle press waiters synchronously, before React commits the
  // combined input hold. Only the transport can reopen this gate.
  const signalingOpenRef = useRef(false);
  /**
   * The committed client, for the controller's `onGrant` - which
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
  const [overlayBinding] = useState<OverlayButtonBinding>(
    createOverlayButtonBinding,
  );
  const imageRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const keyboardPanRef = useRef<KeyboardBandPan | null>(null);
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
  const [grantState, setGrantState] = useState<ClientScoped<InputGrant> | null>(
    null,
  );
  const [dialogState, setDialogState] =
    useState<ClientScoped<ScreencastDialog> | null>(null);
  const [touchGesturesState, setTouchGesturesState] =
    useState<ClientScoped<ScreencastTouchGestures> | null>(null);
  const [composing, setComposing] = useState(false);
  const [agentCursorState, setAgentCursorState] =
    useState<ClientScoped<AgentCursorPosition> | null>(null);
  const [relaySurfaces, setRelaySurfaces] = useState<RelaySurfaces>({
    active: 0,
    prepare: null,
  });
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
      overlayButtonRef: overlayBinding.ref,
      imageRef,
      videoRef,
      imeInputRef,
      keyboardPanRef,
    }),
    [overlayBinding],
  );
  const resetLocalArmState = useCallback(() => {
    setComposing(false);
    setDialogState(null);
    setGrantState(null);
  }, []);
  // eslint-disable-next-line react-hooks/refs -- the controller only stores the ref bag; it reads `.current` from handlers and effects, never during render.
  const [controller] = useState<ScreencastController>(() =>
    createScreencastController({
      readHostIsMac: () => hostIsMacRef.current,
      refs,
      sendFrame: (frame) => {
        streamRef.current?.sendClientFrame(frame);
      },
      // The same latest-value ref the dormant snapshot reads, synced by the
      // passive effect below: pointer events always land after that commit.
      changingVideoEpoch: () =>
        fitPendingRef.current ? null : waitingPageRef.current,
      resizeAt: (x, y) => {
        const state = resizedRef.current;
        if (!state || !streamRef.current?.servesResizedEmbeds())
          return undefined;
        const now = performance.now();
        if (
          !state.notice.regions.some(
            (b, i) =>
              x >= b.left &&
              x <= b.right &&
              y >= b.top &&
              y <= b.bottom &&
              (b.ready ? now - state.readyAt[i] < 500 : now - state.at < 4500),
          )
        )
          return undefined;
        return { revision: state.notice.revision, elapsedMs: now - state.at };
      },
      clearPictures: () => {
        pictures.clear();
        typingPictures.clear();
      },
      clearTyping: () => typingPictures.clear(),
      freezeTyping: (armEpoch) => {
        const source = videoRef.current;
        const negotiationId = activeRoundRef.current();
        if (
          !typingSupportRef.current ||
          !streamRef.current?.servesTypingPictures() ||
          !source?.srcObject ||
          negotiationId === null ||
          fitPendingRef.current ||
          !signalingOpenRef.current ||
          !videoActiveRef.current ||
          !videoDecodedRef.current ||
          document.visibilityState !== "visible" ||
          getComputedStyle(source).opacity === "0"
        ) {
          typingPictures.clear();
          return null;
        }
        const segment = typingPictures.freeze(source, armEpoch, negotiationId);
        return segment === null ? null : { segment, negotiationId };
      },
      freezeResize: (touchId, start, revision, valid) => {
        const stream = streamRef.current;
        const round = activeRoundRef.current();
        const source = videoRef.current;
        const media = source?.srcObject;
        const y = start.frame.normalizedY;
        const displayHeight = start.painted.height;
        const live = videoActiveRef.current && videoDecodedRef.current;
        const shown = live ? source : imageRef.current;
        if (
          !shown ||
          !stream?.servesResizedEmbeds() ||
          document.visibilityState !== "visible" ||
          (live && (!media || round === null))
        )
          return null;
        return pictures.freeze(shown, y, displayHeight, (token, sample) => {
          if (
            !valid(token.armEpoch) ||
            stream !== streamRef.current ||
            resizedRef.current?.notice.revision !== revision ||
            document.visibilityState !== "visible" ||
            (live &&
              (activeRoundRef.current() !== round ||
                source?.srcObject !== media))
          )
            return false;
          return stream.sendTouchPicture(
            {
              kind: "touchPicture",
              hasBinaryPayload: true,
              ...token,
              touchId,
              negotiationId: live ? round : null,
              displayHeight,
              stripBytes: sample.stripBytes,
            },
            sample.bytes,
          );
        });
      },
      freezeStart: (touchId, y, displayHeight, valid) => {
        const stream = streamRef.current;
        const round = activeRoundRef.current();
        const source = videoRef.current;
        const media = source?.srcObject;
        if (
          fitPendingRef.current ||
          !signalingOpenRef.current ||
          !pictureSupportRef.current ||
          !stream?.servesTouchPictures() ||
          !source ||
          !media ||
          !videoActiveRef.current ||
          !videoDecodedRef.current ||
          round === null ||
          document.visibilityState !== "visible"
        )
          return null;
        return pictures.freeze(source, y, displayHeight, (token, sample) => {
          if (
            !valid(token.armEpoch) ||
            !pictureSupportRef.current ||
            stream !== streamRef.current ||
            activeRoundRef.current() !== round ||
            source !== videoRef.current ||
            source.srcObject !== media ||
            !videoActiveRef.current ||
            !videoDecodedRef.current ||
            document.visibilityState !== "visible"
          )
            return false;
          return stream.sendTouchPicture(
            {
              kind: "touchPicture",
              hasBinaryPayload: true,
              ...token,
              touchId,
              negotiationId: round,
              displayHeight,
              stripBytes: sample.stripBytes,
            },
            sample.bytes,
          );
        });
      },
      readVideoPainting: () =>
        videoActiveRef.current && videoDecodedRef.current,
      readHostJudgesStalePress: () =>
        streamRef.current?.servesPresentedInput() ?? false,
      readNativeTouch: () =>
        appliedTouchRef.current &&
        isCoarsePointer() &&
        (streamRef.current?.supportsNativeTouch() ?? false),
      readChannelTouch: () => streamRef.current?.servesChannelTouch() ?? false,
      readGroupedTouch: () => streamRef.current?.servesPinch() ?? false,
      readNumberedKeys: () => streamRef.current?.servesNumberedKeys() ?? false,
      readLongTyping: () => streamRef.current?.servesLongTyping() ?? false,
      readRequestNewTab: () => requestNewTabRef.current,
      readRequestCloseTab: () => requestCloseTabRef.current,
      readTouchGestures: () =>
        streamRef.current?.servesTouchGestures() ?? false,
      listeners: {
        onTextFieldChange: (next, conflict) => {
          setFieldEditConflict(conflict);
          setTextField((current) =>
            sameTextFieldRect(current, next) ? current : next,
          );
        },
        onFieldInputChange: setFieldInput,
        onGrant: (epoch, transport) => {
          const owner = clientRef.current;
          if (owner !== null)
            setGrantState({ client: owner, value: { epoch, transport } });
        },
        onLocalArmCleared: resetLocalArmState,
        onComposingChange: setComposing,
        onDialogSettled: () => {
          setDialogState(null);
        },
        onTouchGesturesChange: (state) => {
          const owner = clientRef.current;
          if (owner !== null)
            setTouchGesturesState({ client: owner, value: state });
        },
      },
    }),
  );
  useLayoutEffect(() => {
    controller.setInputEnabled(options.agentHoldsInput !== true);
  }, [controller, options.agentHoldsInput]);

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
  const grant = visible ? scopedToClient(grantState, client) : null;
  const armedEpoch = typeof grant?.epoch === "number" ? grant.epoch : null;
  const dialog = scopedToClient(dialogState, client);
  const touchGestures = touchGesturesOf(touchGesturesState, client);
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
        overlayBinding.isShown() &&
        freshJpegReceipts.current?.delete(image) === true
      ) {
        notifyFreshPixels();
      }
      onJpegPresentedRef.current?.(image);
      setPicture("current");
      patchStreamState(withPresentedJpeg);
    },
    [controller, notifyFreshPixels, overlayBinding, patchStreamState],
  );

  // Input held for a stream that has not opened outlives a replaced
  // subscription, but never reaches another tab.
  useEffect(
    () => () => {
      controller.clearLocalArm(false);
    },
    [controller, hostId, sessionId, tabId],
  );

  useEffect(
    () => () => {
      controller.stopHearingLifts();
    },
    [controller],
  );

  const retirePicture = useEffectEvent(
    (reason: "layout" | "stream" | "fallback") => {
      // A gesture can arrive before React commits the new presentation.
      if (picture === "current" && !inputHeldRef.current) {
        inputHeldRef.current = true;
        controller.setInputAccess("navigation");
      }
      setPicture((current) => {
        if (current === "opening" || current === "retained") return current;
        // Losing Fit can uncover the old picture before the new layout paints.
        // Keep the opening cue only when the covered layout was retired.
        if (
          !visible ||
          (reason === "layout" && options.openingLayout !== undefined)
        )
          return "retained";
        return "obsolete";
      });
    },
  );
  const holdUnsafeVideo = useCallback(
    (keepVideo: boolean) => {
      if (
        keepVideo &&
        waitingPageRef.current !== null &&
        controller.captureMode() === "video"
      ) {
        controller.setInputAccess("navigation");
        inputHeldRef.current = true;
        setPicture("changing");
        return;
      }
      waitingPageRef.current = null;
      videoDecodedRef.current = false;
      if (controller.captureMode() !== "video") return;
      controller.setVideoGeometryBlocked(true);
      inputHeldRef.current = true;
      setPicture("retained");
    },
    [controller],
  );

  const captureVideo = useCallback(() => {
    const video = videoRef.current;
    if (video !== null && geometryRef.current?.canSnapshot(video))
      captureDormantSnapshotRef.current(video, videoActiveRef.current);
  }, []);
  const onStreamStarted = useEffectEvent(() => options.onStreamStarted());
  const onStreamStopped = useEffectEvent((failure: string | null) =>
    options.onStreamStopped(failure),
  );
  const shouldDeferRetryOpen = useEffectEvent((canSubscribe: boolean) => {
    const guard = options.deferRetryOpen;
    return (
      guard !== undefined &&
      (!canSubscribe || guard(tileRef.current?.ownerDocument ?? document))
    );
  });
  useEffect(() => {
    if (options.suppressSubscription === true) return;
    if (shouldDeferRetryOpen(visible && client !== null)) return;
    if (client === null || !visible) {
      streamRef.current = null;
      onStreamStopped(null);
      return;
    }
    logicalViewportRef.current = undefined;
    videoGeometryRef.current = null;
    onStreamStarted();

    let stream: BrowserScreencastStreamClient | null = null;
    // A transport that replays its status synchronously from `subscribe`
    // reaches these callbacks while the client reference is still unset.
    const beforeOpen: BrowserScreencastClientFrame[] = [];
    let openingClaim: BrowserScreencastClientFrame | null = null;
    const sendOn = (
      clientStream: BrowserScreencastStreamClient,
      frame: BrowserScreencastClientFrame,
    ): void => {
      clientStream.sendClientFrame(frame);
      if (
        frame.kind === "arm" &&
        frame === openingClaim &&
        frame.resumeField === undefined &&
        streamRef.current === clientStream
      ) {
        controller.noteOpeningArmSent(
          frame.armEpoch,
          () => streamRef.current === clientStream && openingClaim === frame,
        );
      }
    };
    const send = (frame: BrowserScreencastClientFrame): void => {
      if (stream === null) beforeOpen.push(frame);
      else sendOn(stream, frame);
    };
    const pageMarks = createVideoPageMarks({
      hostNamesPictures: () => stream?.servesVideoMarks() ?? false,
      current: () => ({
        epoch: controller.viewportEpoch(),
        negotiationId: media.entry.getSnapshot().negotiationId,
      }),
      onGivenUp: () => geometryRef.current?.pageNamed(),
    });
    pageMarksRef.current = pageMarks;
    const isCurrent = (): boolean =>
      stream !== null && streamRef.current === stream;

    // The peer connection lives in the module-scoped registry, keyed host +
    // session + tab, so it outlives this subscription's remounts and is shared
    // with the PiP viewer. What is per-subscription is the SIGNALING: the
    // reply channel is this stream, and the host re-attaches (and re-offers)
    // on the next subscribe.
    const media = acquireBrowserMediaEntry({
      key: { hostId, sessionId, tabId },
      createPeer: createBrowserMediaPeer,
    });
    const port: WebrtcSignalPort = {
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
    };
    activeRoundRef.current = () => {
      const current = media.entry.getSnapshot();
      return isCurrent() &&
        videoRef.current?.srcObject === current.stream &&
        current.stream !== null
        ? current.negotiationId
        : null;
    };
    const bindInput = (): void => {
      const source = media.entry.getSnapshot();
      const transport: ScreencastInputTransport | null =
        !relay.muxOnly() && source.inputReady
          ? (label, payload) =>
              media.entry.getSnapshot().stream === source.stream &&
              !relay.muxOnly() &&
              media.entry.sendInput(label, payload)
          : null;
      controller.setInputTransport(transport);
    };
    const relay = createRelayHandoff({
      servingVideo: () => videoRef.current,
      media,
      port,
      send,
      bindInput,
      epoch: controller.viewportEpoch,
      viewport: () => logicalViewportRef.current,
      visible: () =>
        isCurrent() &&
        signalingOpenRef.current &&
        videoActiveRef.current &&
        videoDecodedRef.current &&
        document.visibilityState === "visible",
      adoptMark: pageMarks.note,
      surfaces: setRelaySurfaces,
    });
    const videoPlane = createVideoPlaneSession({
      media,
      port,
      isPresentedReplacement: relay.isPresented,
      onChange: (next) => {
        if (!next.active) {
          pictures.clear();
          typingPictures.clear();
          waitingPageRef.current = null;
          captureVideo();
          if (videoDecodedRef.current && next.media === null) {
            videoDecodedRef.current = false;
            if (controller.captureMode() === "video") {
              controller.setVideoGeometryBlocked(true);
              retirePicture("fallback");
            }
          } else if (videoDecodedRef.current) holdUnsafeVideo(false);
          else
            setPicture((current) =>
              current === "changing" ? "retained" : current,
            );
        }
        // The registry publishes channel changes even on a static picture.
        if (!next.active) relay.cancel(true);
        bindInput();
        setVideoView(next);
      },
      onVideoStats: setVideoStats,
      readControlPlaneRttMs,
    });
    videoPlaneRef.current = videoPlane;
    // A mark can get lost with its transport, and its picture while the
    // document is hidden and the engine reports none.
    const askForPageMark = (): void => {
      const epoch = controller.viewportEpoch();
      const { negotiationId } = media.entry.getSnapshot();
      if (
        epoch === null ||
        negotiationId === null ||
        document.visibilityState !== "visible" ||
        geometryRef.current?.awaitsNamedPage() !== true
      )
        return;
      send({
        kind: "videoMarkNeeded",
        hasBinaryPayload: false,
        epoch,
        negotiationId,
      });
    };
    const onDocumentVisibility = (): void => {
      if (document.visibilityState !== "visible") {
        pictures.clear();
        typingPictures.clear();
        relay.cancel(true);
      }
      geometryRef.current?.visibilityChanged();
      askForPageMark();
    };
    document.addEventListener("visibilitychange", onDocumentVisibility);
    const hostSilence = watchHostSilence((silent) => {
      patchStreamState({ hostSilent: silent });
    });
    hostSilenceRef.current = hostSilence;

    let agentCursorSerial = 0;
    let attemptedVideo = false;
    const construction = { opened: false };
    const noteNegotiatedInput = (): void => {
      if (stream === null) {
        construction.opened = true;
        return;
      }
      controller.noteNativeInputSupport(stream.supportsNativeTouch());
    };

    // A cover can share the first announced epoch, but never a later layout
    // or document. Retire its run too, so a late load cannot revive it.
    const invalidatePicture = (reason: "layout" | "stream"): void => {
      pictures.clear();
      typingPictures.clear();
      waitingPageRef.current = null;
      controller.retirePresentedFrame();
      videoDecodedRef.current = false;
      retirePicture(reason);
    };

    const hasPageFocus = (): boolean => {
      const active = document.activeElement;
      return (
        active !== null &&
        (active === imeInputRef.current ||
          viewportRef.current?.contains(active) === true) &&
        !isWindowFocusRestore(active)
      );
    };
    const onConnectionStatus = (
      status: StreamConnectionStatus,
      reason: StreamCloseReason | null,
      _retryCause: FatalErrorDetails | null,
      continuity: StreamContinuity,
    ): void => {
      if (stream !== null && !isCurrent()) return;
      openingClaim = null;
      signalingOpenRef.current = status === "open";
      if (status !== "open") {
        pictures.clear();
        typingPictures.clear();
        captureVideo();
        freshJpegReceipts.current = null;
      }
      if (status !== "open" && continuity !== "held") {
        relay.reset();
        videoPlane.resetAttachment();
        resizedRef.current = null;
        typingSupportRef.current = false;
        pictureSupportRef.current = false;
        logicalViewportRef.current = undefined;
        videoGeometryRef.current = null;
        attemptedVideo = false;
        invalidatePicture("stream");
        // Plane state cannot outlive the transport that established it: the
        // next subscription starts on JPEG until the host says otherwise.
        controller.noteViewportEpoch(null);
        pageMarks.reset();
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
        const focused = hasPageFocus();
        const claim = controller.noteStreamOpened(focused);
        openingClaim = focused ? claim : null;
        if (claim !== null) send(claim);
      }
      if (continuity === "continued") {
        videoPlane.setSignalingHeld(false);
        askForPageMark();
        patchStreamState((base) =>
          base.lifecycle === "stale"
            ? { lifecycle: "waiting", details: null }
            : {},
        );
      } else if (continuity === "held") {
        relay.cancel(false);
        videoPlane.setSignalingHeld(true);
        patchStreamState((base) =>
          canPresentPixels(base.lifecycle)
            ? { lifecycle: "stale", details: RECONNECTING_DETAILS }
            : {},
        );
      } else {
        // A subscribe held before its first frame ends in a plain open.
        videoPlane.setSignalingHeld(false);
        hostSilence.stop();
        patchStreamState({ captureMode: "jpeg", hostSilent: false });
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
      const image: ScreencastImage = {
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
      patchStreamState({ image });
    };

    const onCaptureMode = (mode: BrowserScreencastCaptureMode): void => {
      const previousMode = controller.captureMode();
      if (mode === "jpeg") {
        pictures.clear();
        typingPictures.clear();
        waitingPageRef.current = null;
        if (previousMode !== mode) {
          captureVideo();
          retirePicture("fallback");
        }
      } else {
        if (previousMode !== mode) videoGeometryRef.current = null;
      }
      controller.setCaptureMode(mode);
      if (mode === "video") {
        geometryRef.current?.recheck();
        if (videoDecodedRef.current) {
          setPicture("current");
          if (
            logicalViewportRef.current !== null &&
            logicalViewportRef.current !== undefined
          )
            patchStreamState({ paintedSize: logicalViewportRef.current });
        }
      }
      if (mode === "video") attemptedVideo = true;
      patchStreamState({ captureMode: mode });
    };

    const onKeyboardStateFrame = (
      frame: BrowserScreencastServerFrame,
    ): boolean => {
      switch (frame.kind) {
        case "typingPictureRequest": {
          const live = streamRef.current;
          const { armEpoch, negotiationId, segment, seq } = frame;
          if (
            live &&
            typingSupportRef.current &&
            activeRoundRef.current() === negotiationId
          ) {
            void typingPictures
              .answer(armEpoch, negotiationId, segment)
              .then((bytes) => {
                if (
                  live === streamRef.current &&
                  activeRoundRef.current() === negotiationId &&
                  typingSupportRef.current &&
                  document.visibilityState === "visible"
                )
                  live.sendTypingPicture(
                    {
                      kind: "typingPicture",
                      hasBinaryPayload: true,
                      armEpoch,
                      seq,
                      segment,
                      negotiationId,
                    },
                    bytes ?? new Uint8Array(0),
                  );
              })
              .catch(() => {
                typingPictures.clear();
              });
          }
          return true;
        }
        case "typingRefused":
          controller.noteTypingRefused(frame.armEpoch, frame.seq);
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
        case "touchContextMenu":
        case "touchSelection":
        case "touchDrag":
        case "clipboardText":
          controller.noteTouchGestureFrame(frame);
          return true;
        default:
          return false;
      }
    };

    const keepsLivePicture = (
      frame: Extract<BrowserScreencastServerFrame, { kind: "viewportEpoch" }>,
    ): boolean => {
      const before = logicalViewportRef.current;
      const next = frame.logicalViewport;
      return (
        controller.captureMode() === "video" &&
        pictureSupportRef.current &&
        videoDecodedRef.current &&
        activeRoundRef.current() !== null &&
        before !== undefined &&
        before !== null &&
        next !== null &&
        sameFrameSize(before, next) &&
        before.dpr === next.dpr
      );
    };
    const onViewportEpoch = (
      frame: Extract<BrowserScreencastServerFrame, { kind: "viewportEpoch" }>,
    ): void => {
      const previous = controller.viewportEpoch();
      if (
        previous !== null &&
        frame.epoch < previous &&
        stream?.servesTouchPictures()
      )
        return;
      typingSupportRef.current =
        frame.typingPictures === "video" &&
        stream?.servesTypingPictures() === true;
      pictureSupportRef.current =
        frame.touchPictures === "video" &&
        stream?.servesTouchPictures() === true;
      const sameSurface = keepsLivePicture(frame);
      if (previous !== null && previous !== frame.epoch) {
        if (sameSurface) {
          waitingPageRef.current ??= previous;
          controller.retirePresentedFrame();
        } else {
          waitingPageRef.current = null;
          invalidatePicture("layout");
        }
      }
      controller.noteViewportEpoch(frame.epoch);
      pageMarks.enterEpoch(frame.epoch);
      logicalViewportRef.current = frame.logicalViewport;
      patchStreamState({ logicalViewport: frame.logicalViewport });
      if (previous !== frame.epoch)
        geometryRef.current?.changeEpoch(sameSurface);
      else geometryRef.current?.recheck();
    };

    const onPlaneFrame = (frame: BrowserScreencastServerFrame): void => {
      switch (frame.kind) {
        case "resizedEmbeds": {
          const prior = resizedRef.current;
          const state =
            prior?.notice.revision === frame.revision
              ? prior
              : {
                  notice: frame,
                  at: performance.now(),
                  readyAt: new Array<number>(),
                };
          state.notice = frame;
          for (const [i, b] of frame.regions.entries())
            if (b.ready) state.readyAt[i] ??= performance.now();
          resizedRef.current = state;
          return;
        }
        case "viewportEpoch":
          onViewportEpoch(frame);
          return;
        case "videoMark":
          pageMarks.note(frame);
          geometryRef.current?.pageNamed();
          return;
        case "inputAck":
          controller.noteInputAck(frame.armEpoch, frame.lastSeq);
          return;
        case "captureMode":
          onCaptureMode(frame.mode);
          return;
        default:
          return;
      }
    };

    const onServerFrame = (
      frame: BrowserScreencastServerFrame,
      binaryPayload: Uint8Array | null,
    ): void => {
      if (stream !== null && !isCurrent()) return;
      if (relay.handle(frame) || onKeyboardStateFrame(frame)) return;
      // A fresh capture the client has not presented yet: the ack-tracking
      // sequence resets so the ended plane's stale one cannot linger.
      if (PRESENTED_SEQUENCE_RESET_KINDS.has(frame.kind)) {
        invalidatePicture(frame.kind === "resized" ? "layout" : "stream");
        freshJpegReceipts.current = null;
      }
      onPlaneFrame(frame);
      if (frame.kind === "frame") {
        onJpegFrame(frame, binaryPayload);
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
        const retry = onStreamStopped(failure) === true;
        if (retry) {
          // The failed subscription may also report a close before cleanup.
          streamRef.current = null;
          captureVideo();
          setAgentCursorState(null);
        }
        return retry;
      });
      if (frame.kind === "navState") {
        const ended = controller.noteNavState(frame.url, frame.loading);
        patchStreamState((base) => ({
          navState: {
            url: frame.url,
            canGoBack: frame.canGoBack,
            canGoForward: frame.canGoForward,
            loading: frame.loading,
          },
          navigationsEnded: ended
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

    stream = new BrowserScreencastStreamClient({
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
    for (const frame of beforeOpen) sendOn(opened, frame);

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
      stopNetworkWatch();
      hostSilence.stop();
      if (hostSilenceRef.current === hostSilence) hostSilenceRef.current = null;
      if (streamRef.current === opened) {
        streamRef.current = null;
        // A replacement can reuse this client without reporting a dial.
        setStreamState((current) =>
          current.client !== client || current.lifecycle === "connecting"
            ? current
            : {
                ...current,
                lifecycle: "connecting",
                hostSilent: false,
                details: null,
              },
        );
      }
      freshJpegReceipts.current = null;
      invalidatePicture("stream");
      controller.noteViewportEpoch(null);
      controller.setCaptureMode("jpeg");
      relay.reset();
      setRelaySurfaces({ active: 0, prepare: null });
      resizedRef.current = null;
      typingSupportRef.current = false;
      pictureSupportRef.current = false;
      activeRoundRef.current = () => null;
      waitingPageRef.current = null;
      controller.setInputTransport(null);
      document.removeEventListener("visibilitychange", onDocumentVisibility);
      if (pageMarksRef.current === pageMarks) pageMarksRef.current = null;
      pageMarks.reset();
      videoPlane.close();
      if (videoPlaneRef.current === videoPlane) videoPlaneRef.current = null;
      // H28: the view goes with the stats, or a healthy re-subscribe paints the
      // dead round's `srcObject` until its first decoded frame lands.
      setVideoView(NO_VIDEO_VIEW);
      setVideoStats(null);
      controller.noteStreamLost(true);
      controller.noteStreamDetached();
      opened.close();
    };
  }, [
    client,
    controller,
    scope,
    captureVideo,
    holdUnsafeVideo,
    pictures,
    typingPictures,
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
    visible,
  ]);

  useScreencastViewportBridge(options, streamRef, lastViewportRef);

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
    if (
      videoView.active &&
      freshPixelsCallbackRef.current !== undefined &&
      canPresentPixels(planeView.lifecycle) &&
      overlayBinding.isShown()
    ) {
      notifyFreshPixels();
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
    if (element.srcObject !== media) element.srcObject = media;
    const hasSuccessor = (): boolean =>
      videoRef.current !== null && videoRef.current !== element;
    const noteSize = (): void => {
      setVideoFrameSize(
        element.videoWidth > 0 && element.videoHeight > 0
          ? { width: element.videoWidth, height: element.videoHeight }
          : null,
      );
    };
    // loadeddata supplies the first decoded frame even when the document is
    // hidden and presentation callbacks are paused.
    const geometry = decodedVideoGeometry({
      video: element,
      media,
      plane,
      viewport: () => logicalViewportRef.current,
      pagePicture: () =>
        pageMarksRef.current?.pagePicture() ?? COUNTED_PAGE_PICTURE,
      onHeld: (held) => pageMarksRef.current?.noteHeld(held),
      drawn: () => element.ownerDocument.visibilityState === "visible",
      onMismatch: holdUnsafeVideo,
      onUsable: () => {
        const newlyDecoded =
          !videoDecodedRef.current || waitingPageRef.current !== null;
        waitingPageRef.current = null;
        videoDecodedRef.current = true;
        if (controller.captureMode() !== "video") return;
        if (newlyDecoded) setPicture("current");
        const size = videoFrameGeometry(
          element,
          logicalViewportRef.current ?? null,
        );
        if (size !== null && !sameFrameSize(videoGeometryRef.current, size)) {
          videoGeometryRef.current = size;
          patchStreamState({ paintedSize: size });
        }
      },
    });
    geometryRef.current = geometry;
    // Intrinsic dimensions may change before resize is delivered. Capture
    // before both React handlers and the overlay's native wheel listener.
    const removeInputGuard = guardVideoInput(
      tileRef.current,
      geometry.beforeInput,
    );
    const noteFrame = geometry.intrinsic;
    const resize = (event: Event): void => {
      geometry.resize(event);
      noteSize();
    };
    let frameHandle: number | null = null;
    // The metadata argument is the whole glass-to-glass measurement:
    // `captureTime`/`receiveTime`/`expectedDisplayTime` are the only
    // client-side view of capture-to-paint there is, and discarding them was
    // what left `glassToGlassMs` null on every sample.
    const onDecodedFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (!attached) return;
      geometry.frame(metadata);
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
    element.addEventListener("resize", resize);
    noteSize();
    startPlayback(element);
    return () => {
      attached = false;
      pictures.clear();
      typingPictures.clear();
      // Snapshot before anything else touches the element: `srcObject`
      // clearing below (and, on a real unmount, DOM removal right after
      // this cleanup returns) is the deadline - the element still has its
      // last decoded frame right now.
      if (geometry.canSnapshot(element) && !hasSuccessor())
        captureDormantSnapshotRef.current(element, videoActiveRef.current);
      removeInputGuard();
      if (geometryRef.current === geometry) {
        geometryRef.current = null;
        pageMarksRef.current?.noteHeld(false);
      }
      element.style.removeProperty("opacity");
      if (frameHandle !== null) element.cancelVideoFrameCallback(frameHandle);
      element.removeEventListener("playing", noteFrame);
      element.removeEventListener("timeupdate", noteFrame);
      element.removeEventListener("loadeddata", noteFrame);
      element.removeEventListener("loadedmetadata", noteSize);
      element.removeEventListener("resize", resize);
      element.srcObject = null;
    };
  }, [
    controller,
    holdUnsafeVideo,
    patchStreamState,
    pictures,
    typingPictures,
    videoView.media,
  ]);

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
  // a tile without control it asks for control first (`handleWheel`). Non-passive
  // touch listeners consume touches on the enabled surface on the main thread so
  // a delayed previous `touchend` ACK (`TouchActionFilter::ResetTouchAction`)
  // cannot leak `GestureScrollBegin` / `GesturePinchBegin` and synthesize
  // `pointercancel`. `overlayBinding` binds directly on `ref.current` changes
  // (including child-only remounts such as `PeekNativeElsewhereGate`), while
  // this effect covers StrictMode effect cleanup/re-run and hook unmount.
  useLayoutEffect(() => {
    overlayBinding.setWheelHandler((event, button) => {
      controller.handleWheel(event, button);
    });
    overlayBinding.setTouchMoveHandler(controller.handleTouchMove);
    return () => {
      overlayBinding.setWheelHandler(null);
      overlayBinding.setTouchMoveHandler(null);
    };
  }, [controller, overlayBinding]);

  useEffect(() => {
    overlayBinding.ensureAttached();
    return overlayBinding.detach;
  }, [overlayBinding]);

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

  const presentation = screencastPresentation({
    options,
    lifecycle: planeView.lifecycle,
    frameSize,
    picture,
    grant,
    captureMode: streamState.captureMode,
    probeSilent:
      subscribed && streamState.client === client && streamState.hostSilent,
  });
  useLayoutEffect(() => {
    fitPendingRef.current = presentation.awaitingOwnSize;
    if (presentation.awaitingOwnSize) {
      pictures.clear();
      typingPictures.clear();
    }
    controller.setOpening(presentation.presentation === "opening");
    inputHeldRef.current = presentation.pageInputAccess !== "all";
    controller.setInputAccess(presentation.pageInputAccess);
    // Release only once the compatible plane and its dimensions have committed.
    if (
      controller.captureMode() === "jpeg" ||
      (videoView.active && videoDecodedRef.current)
    )
      controller.setVideoGeometryBlocked(false);
  });
  const canClaimFit = (): boolean =>
    signalingOpenRef.current &&
    !inputHeldRef.current &&
    !hostSilenceRef.current?.isSilent();
  return {
    refs,
    ...planeView,
    relaySurfaces,
    ...presentation,
    retry: () => {
      setNetworkGeneration((generation) => generation + 1);
    },
    armedEpoch,
    dialog,
    composing,
    fieldEditConflict,
    ...textFieldPresentation(textField, fieldInput),
    preparePaste: controller.preparePaste,
    requestNav: controller.requestNav,
    afterPressReachesHost: (run) => {
      if (!canClaimFit()) return;
      controller.afterPressReachesHost(() => {
        if (canClaimFit()) run();
      });
    },
    cancelTouchForPinch: controller.cancelTouchForPinch,
    hasTextFocusSupport: controller.hasTextFocusSupport,
    releaseForwardedPageKeys: controller.releaseForwardedPageKeys,
    respondToDialog: controller.respondToDialog,
    notePresented,
    agentCursor,
    touchGestures,
    beginTouchSelectionHandle: controller.beginTouchSelectionHandle,
    moveTouchSelectionHandle: controller.moveTouchSelectionHandle,
    endTouchSelectionHandle: controller.endTouchSelectionHandle,
    chooseTouchMenuAction: controller.chooseTouchMenuAction,
    dismissTouchMenu: controller.dismissTouchMenu,
    dismissTouchSelection: controller.dismissTouchSelection,
    overlayHandlers: controller.overlayHandlers,
    imeHandlers: controller.imeHandlers,
  };
}

interface InputFacts {
  readonly frameSize: ScreencastFrameSize | null;
  readonly options: ScreencastSessionOptions;
  readonly lifecycle: ScreencastLifecycle;
  readonly picture: Picture;
  readonly probeSilent: boolean;
  readonly grant: InputGrant | null;
  readonly captureMode: BrowserScreencastCaptureMode;
}

function inputRouteFor(input: InputFacts): ScreencastSession["inputRoute"] {
  const { options, lifecycle, picture } = input;
  if (
    !options.visible ||
    options.suppressSubscription ||
    !canPresentPixels(lifecycle)
  )
    return null;
  // An open mux can acquire an arm on the first action. A held mux keeps
  // ordering, but only a granted peer can deliver the action immediately.
  if (input.captureMode === "video" && input.grant?.transport === "peer")
    return "peer";
  if (options.hostUnreachable || input.probeSilent || lifecycle === "stale")
    return null;
  // The first grant can still collect input while the page is opening.
  if (picture === "opening" || lifecycle === "live" || lifecycle === "waiting")
    return "mux";
  return null;
}

const OPENING_STREAM_ENDS: ReadonlySet<ScreencastLifecycle> = new Set([
  "stale",
  "disconnected",
  "failed",
  "complete",
]);

// An old-size frame can be live and acknowledged under the opaque Fit
// loader. The surface and native listeners must agree on when it clears.
function waitingForOpeningLayout(
  input: InputFacts,
  presentation: ScreencastSession["presentation"],
): boolean {
  const { openingLayout } = input.options;
  if (openingLayout === undefined || OPENING_STREAM_ENDS.has(input.lifecycle))
    return false;
  const shown = input.frameSize;
  return (
    presentation !== "live" ||
    openingLayout === null ||
    shown === null ||
    Math.abs(shown.width - openingLayout.width) > 1 ||
    Math.abs(shown.height - openingLayout.height) > 1
  );
}

function screencastPresentation(
  input: InputFacts,
): Pick<
  ScreencastSession,
  | "presentation"
  | "inputRoute"
  | "inputAccess"
  | "pageInputAccess"
  | "awaitingOwnSize"
> {
  const inputRoute = inputRouteFor(input);
  const { lifecycle, picture } = input;
  let inputAccess: ScreencastInputAccess = "all";
  if (inputRoute === null) inputAccess = "none";
  else if (
    picture === "obsolete" ||
    picture === "retained" ||
    picture === "changing"
  )
    inputAccess = "navigation";
  let presentation: ScreencastSession["presentation"] = "live";
  if (lifecycle === "failed" || lifecycle === "disconnected")
    presentation = "unavailable";
  else if (picture === "opening" || picture === "retained")
    presentation = "opening";
  else if (inputAccess !== "all" && lifecycle !== "complete")
    presentation = "held";

  const awaitingOwnSize = waitingForOpeningLayout(input, presentation);
  const pageInputAccess =
    awaitingOwnSize && inputAccess === "all" ? "navigation" : inputAccess;
  return {
    presentation,
    inputAccess,
    pageInputAccess,
    inputRoute,
    awaitingOwnSize,
  };
}

function guardVideoInput(
  tile: HTMLElement | null,
  check: () => void,
): () => void {
  const events = [
    "pointerdown",
    "pointermove",
    "pointerup",
    "wheel",
    "keydown",
  ];
  for (const event of events) tile?.addEventListener(event, check, true);
  return () => {
    for (const event of events) tile?.removeEventListener(event, check, true);
  };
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

function textFieldPresentation(
  field: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "caret" | "targetToken"
  > | null,
  input: ScreencastFieldInput,
): Pick<
  ScreencastSession,
  | "textFieldRect"
  | "textFieldCaret"
  | "textFieldTarget"
  | "fieldDraft"
  | "canPasteToField"
> {
  return {
    textFieldRect: field?.rect ?? null,
    textFieldCaret: field?.caret ?? null,
    textFieldTarget: field?.targetToken ?? null,
    fieldDraft: input.draft,
    canPasteToField: input.canPaste,
  };
}

function sameRect(
  left: TextFieldRect | null,
  right: TextFieldRect | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function sameTextFieldRect(
  left: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "caret" | "mode" | "targetToken"
  > | null,
  right: Pick<
    Extract<BrowserScreencastServerFrame, { kind: "textField" }>,
    "rect" | "caret" | "mode" | "targetToken"
  > | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.mode === right.mode &&
    left.targetToken === right.targetToken &&
    sameRect(left.rect, right.rect) &&
    sameRect(left.caret, right.caret)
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

interface HostSilenceWatch {
  readonly noteProbe: (probeId: number) => void;
  readonly isSilent: () => boolean;
  readonly stop: () => void;
}

/** Probes traverse the control stream even when the page is unchanged. */
function watchHostSilence(update: (silent: boolean) => void): HostSilenceWatch {
  let deadline: number | null = null;
  let lastProbeId = -1;
  const isSilent = (): boolean => lastProbeId !== -1 && deadline === null;
  return {
    noteProbe: (probeId) => {
      if (probeId <= lastProbeId) return;
      if (isSilent()) update(false);
      lastProbeId = probeId;
      if (deadline !== null) window.clearTimeout(deadline);
      deadline = window.setTimeout(() => {
        deadline = null;
        update(true);
      }, HOST_PROBE_SILENCE_MS);
    },
    isSilent,
    stop: () => {
      if (deadline !== null) window.clearTimeout(deadline);
      deadline = null;
      lastProbeId = -1;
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
    patch({ lifecycle: "waiting", details: null });
    return;
  }
  if (status === "connecting" || status === "reconnecting") {
    patch({ lifecycle: "connecting", details: null });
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

function withPresentedJpeg(
  base: ScreencastRenderState,
): Partial<ScreencastRenderState> {
  const paintedSize =
    base.logicalViewport ?? base.frameSize ?? base.paintedSize;
  // A JPEG already received can finish decoding during a signaling hold.
  if (base.lifecycle === "stale") return { paintedSize };
  if (base.lifecycle !== "waiting" && base.lifecycle !== "live") return {};
  return { lifecycle: "live", details: null, paintedSize };
}

function handleScreencastFrame(
  frame: BrowserScreencastServerFrame,
  patch: (patch: ScreencastStatePatch) => void,
  onEnd: (failure: string | null) => boolean,
): void {
  if (frame.kind === "started" || frame.kind === "resized") {
    patch({
      frameSize: { width: frame.frameWidth, height: frame.frameHeight },
    });
    return;
  }
  if (frame.kind === "failed") {
    const retry = onEnd(frame.reason);
    patch({
      lifecycle: retry ? "connecting" : "failed",
      hostSilent: false,
      details: retry ? null : frame.reason,
    });
    return;
  }
  if (frame.kind === "complete") {
    patch({
      lifecycle: "complete",
      hostSilent: false,
      details: "Screencast ended.",
    });
    onEnd(null);
  }
}

function useScreencastViewportBridge(
  options: Pick<ScreencastSessionOptions, "captureArea" | "visible">,
  streamRef: RefObject<BrowserScreencastStreamClient | null>,
  lastViewportRef: RefObject<ScreencastViewportInput | null>,
): void {
  const { visible } = options;
  const profile = screencastProfile();
  // Capture and page geometry must share the keyboard-free measurement.
  // A changed capture size can retire the host's input route mid-edit.
  const captureWidth = options.captureArea?.width;
  const captureHeight = options.captureArea?.height;
  useEffect(() => {
    if (!visible || !captureWidth || !captureHeight) return;
    const viewport = {
      width: Math.max(1, Math.round(captureWidth)),
      height: Math.max(1, Math.round(captureHeight)),
      dpr: clampScreencastDpr(profile, window.devicePixelRatio),
    };
    const previous = lastViewportRef.current;
    if (sameFrameSize(previous, viewport) && previous?.dpr === viewport.dpr)
      return;
    lastViewportRef.current = viewport;
    streamRef.current?.sendClientFrame({
      kind: "viewport",
      hasBinaryPayload: false,
      ...viewport,
    });
  }, [
    captureWidth,
    captureHeight,
    profile,
    visible,
    streamRef,
    lastViewportRef,
  ]);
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
    controller.noteViewerEnded();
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

interface OverlayButtonBinding {
  readonly ref: RefObject<HTMLButtonElement | null>;
  readonly isShown: () => boolean;
  readonly setWheelHandler: (
    handler: ((event: WheelEvent, button: HTMLButtonElement) => void) | null,
  ) => void;
  readonly setTouchMoveHandler: (handler: (() => void) | null) => void;
  readonly ensureAttached: () => void;
  readonly detach: () => void;
}

function createOverlayButtonBinding(): OverlayButtonBinding {
  let current: HTMLButtonElement | null = null;
  let cleanup: (() => void) | null = null;
  let wheelHandler:
    | ((event: WheelEvent, button: HTMLButtonElement) => void)
    | null = null;
  let touchMoveHandler: (() => void) | null = null;
  const detach = (): void => {
    cleanup?.();
    cleanup = null;
  };
  const bind = (button: HTMLButtonElement | null): void => {
    if (button === current && (button === null || cleanup !== null)) return;
    detach();
    current = button;
    if (button === null) return;
    const onWheel = (event: WheelEvent): void => {
      wheelHandler?.(event, button);
    };
    const onTouch = (event: TouchEvent): void => {
      if (!button.disabled && event.cancelable) event.preventDefault();
    };
    const onTouchMove = (event: TouchEvent): void => {
      touchMoveHandler?.();
      onTouch(event);
    };
    button.addEventListener("wheel", onWheel, { passive: false });
    button.addEventListener("touchstart", onTouch, { passive: false });
    button.addEventListener("touchmove", onTouchMove, { passive: false });
    cleanup = () => {
      button.removeEventListener("wheel", onWheel);
      button.removeEventListener("touchstart", onTouch);
      button.removeEventListener("touchmove", onTouchMove);
    };
  };
  return {
    ref: {
      get current(): HTMLButtonElement | null {
        return current;
      },
      set current(next: HTMLButtonElement | null) {
        bind(next);
      },
    },
    isShown: () => current?.hidden === false,
    setWheelHandler: (handler) => {
      wheelHandler = handler;
    },
    setTouchMoveHandler: (handler) => {
      touchMoveHandler = handler;
    },
    ensureAttached: () => {
      bind(current);
    },
    detach,
  };
}
