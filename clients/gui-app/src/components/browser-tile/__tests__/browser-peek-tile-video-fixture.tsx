import "../../../../__tests__/test-browser-apis";
import {
  runnerOpenExternalLinkModule,
  epicNestedFocusNavigationModule,
  fakeMediaPeerModule,
  hostDirectoryEntryModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  type FakeStreamSession,
  clearScreencastOwner,
  fakeMediaStream,
  liveStream as fixtureLiveStream,
  makeFreshPeekNode,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import {
  browserPeekFrameKey,
  clearLastBrowserPeekFrame,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import type {
  MediaDataChannel,
  MediaPeerHandlers,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import { BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR } from "@traycer/protocol/host/browser/contracts";

/**
 * The video plane end to end through the REAL hook, controller, transport and
 * media registry: only the peer connection is stood in, through the registry's
 * own `createPeer` seam (jsdom has no `RTCPeerConnection`).
 */
const peers = vi.hoisted(
  () => [] as Array<{ readonly handlers: MediaPeerHandlers; closed: boolean }>,
);

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("@/lib/browser-view/tiles/webrtc-media-registry", (original) =>
  fakeMediaPeerModule(peers)(original),
);

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => hookState.streamClient,
}));

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () =>
  epicNestedFocusNavigationModule(),
);

export { peers, hookState };

const loadedJpegSources = new WeakMap<HTMLImageElement, string>();
export const decodedVideoSources = new WeakMap<
  HTMLVideoElement,
  HTMLVideoElement["srcObject"]
>();

const freshNode = makeFreshPeekNode("headless");
export let peekNode: BrowserPeekNode = freshNode();

export function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

export function planeStates(
  stream: FakeStreamSession,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === "videoPlaneState");
}

export function jpegFrame(sequence: number, bytes: readonly number[]): void {
  liveStream().emit(
    {
      kind: "frame",
      hasBinaryPayload: true,
      sequence,
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 800,
        deviceHeight: 600,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 1,
      },
    },
    new Uint8Array([...bytes]),
  );
}

/**
 * A subscription on a host that will attempt video: the JPEG cast is off from
 * the start, so nothing paints until a plane does.
 */
export function renderTile(): void {
  renderUnopenedTile();
  act(() => {
    liveStream().emitStatus("open");
  });
}

export function renderUnopenedTile(): void {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={peekNode}
      completeMeans="ended"
    />,
  );
}

export type QueuedVideoFrame = {
  readonly source: HTMLVideoElement["srcObject"];
  readonly callback: VideoFrameRequestCallback;
};

const originalRequestVideoFrameCallback = Object.getOwnPropertyDescriptor(
  HTMLVideoElement.prototype,
  "requestVideoFrameCallback",
);
const originalCancelVideoFrameCallback = Object.getOwnPropertyDescriptor(
  HTMLVideoElement.prototype,
  "cancelVideoFrameCallback",
);

export function installQueuedVideoFrameCallbacks(): QueuedVideoFrame[] {
  const queued: QueuedVideoFrame[] = [];
  Object.defineProperty(
    HTMLVideoElement.prototype,
    "requestVideoFrameCallback",
    {
      configurable: true,
      value: function requestVideoFrameCallback(
        this: HTMLVideoElement,
        callback: VideoFrameRequestCallback,
      ): number {
        queued.push({ source: this.srcObject, callback });
        return queued.length;
      },
    },
  );
  Object.defineProperty(
    HTMLVideoElement.prototype,
    "cancelVideoFrameCallback",
    {
      configurable: true,
      value: () => {},
    },
  );
  return queued;
}

function restoreQueuedVideoFrameCallbacks(): void {
  if (originalRequestVideoFrameCallback === undefined) {
    Reflect.deleteProperty(
      HTMLVideoElement.prototype,
      "requestVideoFrameCallback",
    );
  } else {
    Object.defineProperty(
      HTMLVideoElement.prototype,
      "requestVideoFrameCallback",
      originalRequestVideoFrameCallback,
    );
  }
  if (originalCancelVideoFrameCallback === undefined) {
    Reflect.deleteProperty(
      HTMLVideoElement.prototype,
      "cancelVideoFrameCallback",
    );
  } else {
    Object.defineProperty(
      HTMLVideoElement.prototype,
      "cancelVideoFrameCallback",
      originalCancelVideoFrameCallback,
    );
  }
}

export const TEST_VIDEO_FRAME_METADATA: VideoFrameCallbackMetadata = {
  expectedDisplayTime: 50,
  height: 600,
  mediaTime: 1,
  presentationTime: 40,
  presentedFrames: 1,
  width: 800,
};

/** The cast's geometry, which the host announces once and never re-sends. */
export function emitStarted(): void {
  act(() => {
    liveStream().emit(
      {
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: 800,
        frameHeight: 600,
        deviceScaleFactor: 1,
      },
      null,
    );
  });
}

export function emitLogicalViewport(
  epoch: number,
  width: number,
  height: number,
  dpr: number,
): void {
  act(() => {
    const minor = liveStream().negotiatedSchemaVersion?.minor ?? 0;
    liveStream().emit(
      {
        kind: "viewportEpoch",
        hasBinaryPayload: false,
        epoch,
        ...(minor >= BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR
          ? { touchPictures: "video" }
          : {}),
        logicalViewport: { width, height, dpr },
      },
      null,
    );
  });
}

/** The JPEG plane running: what a fallback (or a host with no video) looks like. */
export function paintJpeg(sequence: number, bytes: readonly number[]): void {
  emitStarted();
  act(() => {
    jpegFrame(sequence, bytes);
  });
}

export function emitCaptureMode(mode: "jpeg" | "video"): void {
  act(() => {
    liveStream().emit(
      { kind: "captureMode", hasBinaryPayload: false, mode },
      null,
    );
  });
}

export function emitRttProbe(probeId: number): void {
  act(() => {
    liveStream().emit(
      {
        kind: "rttProbe",
        hasBinaryPayload: false,
        probeId,
        controlPlaneRttMs: null,
      },
      null,
    );
  });
}

export async function offer(
  negotiationId: number,
  videoMode: "video" | null,
): Promise<void> {
  if (videoMode !== null) emitCaptureMode(videoMode);
  act(() => {
    liveStream().emit(
      { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 9 },
      null,
    );
  });
  await sendOffer(negotiationId);
}

export async function sendOffer(negotiationId: number): Promise<void> {
  await act(async () => {
    liveStream().emit(
      {
        kind: "sdpOffer",
        hasBinaryPayload: false,
        negotiationId,
        sdp: `offer-${negotiationId}`,
        iceServers: [],
      },
      null,
    );
    await Promise.resolve();
  });
}

/**
 * The page's input surface. Found by its label: a role query works out the
 * name and style of every node on the screen, and this is asked for in most of
 * the input cases.
 */
export function screencastControls(): HTMLElement {
  const surface = screen.getByLabelText("Browser screencast controls");
  if (
    !(surface instanceof HTMLButtonElement) ||
    surface.closest('[hidden], [aria-hidden="true"]') !== null
  ) {
    throw new Error("expected the screencast controls to be a shown button");
  }
  return surface;
}

/** Armed, with the overlay button given a real box to normalize against. */
export function armTile(): HTMLElement {
  const button = screencastControls();
  act(() => {
    fireEvent.focus(button);
    liveStream().emit(
      { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
      null,
    );
  });
  return button;
}

export function clickTile(button: HTMLElement): void {
  const init = { pointerId: 1, clientX: 400, clientY: 300, detail: 0 };
  fireEvent.pointerDown(button, { ...init, button: 0, buttons: 1 });
  fireEvent.pointerUp(button, { ...init, button: 0, buttons: 0 });
}

export function wheelTile(button: HTMLElement): void {
  fireEvent.wheel(button, { clientX: 400, clientY: 300, deltaY: 40 });
}

export interface FakeChannel extends MediaDataChannel {
  readonly sends: string[];
  /** Opens or closes it and tells the registry, as a real channel does. */
  readonly setOpen: (open: boolean) => void;
}

export function fakeChannel(label: string): FakeChannel {
  const sends: string[] = [];
  let open = true;
  const channel: FakeChannel = {
    label,
    sends,
    isOpen: () => open,
    send: (payload) => sends.push(payload),
    close: () => {},
    onStateChange: null,
    setOpen: (next) => {
      open = next;
      act(() => {
        channel.onStateChange?.();
      });
    },
  };
  return channel;
}

/** Opens both input channels; the reliable one records what rides it. */
export function openInputChannelPair(index: number): {
  readonly reliable: FakeChannel;
  readonly lossy: FakeChannel;
} {
  const { handlers } = peers[index];
  const reliable = fakeChannel("input-reliable");
  const lossy = fakeChannel("input-lossy");
  act(() => {
    handlers.onDataChannel(lossy);
    handlers.onDataChannel(reliable);
  });
  return { reliable, lossy };
}

export function pointerFrames(): Array<Record<string, unknown>> {
  return liveStream().sentFrames.filter((frame) => frame.kind === "pointer");
}

/** jsdom lays nothing out; the plane's own box is what normalization reads. */
export function giveSurfaceABox(element: HTMLElement): void {
  element.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
}

function restoreVisibility(): void {
  // Deleting the own property hands `visibilityState` back to the prototype.
  Reflect.deleteProperty(document, "visibilityState");
}

/**
 * jsdom loads no resources, so an `<img>` never completes on its own - which
 * is exactly the state a frame decoded inside a hidden window leaves behind:
 * pixels are there, the load event the tile listens for is not.
 */
export function markImageComplete(image: HTMLImageElement): void {
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    currentSrc: { configurable: true, value: image.src },
    naturalWidth: { configurable: true, value: 800 },
  });
  image.addEventListener(
    "load",
    () => loadedJpegSources.set(image, image.currentSrc),
    { once: true },
  );
}

export function paintImage(image: HTMLImageElement): void {
  markImageComplete(image);
  fireEvent.load(image);
}

export function loaderShown(): boolean {
  return screen.queryByTestId("screencast-connecting") !== null;
}

export function paintedPictureVisible(): boolean {
  const image = screencastImage();
  const video = screen.queryByTestId("browser-screencast-video");
  return (
    !loaderShown() &&
    ((image !== null &&
      !image.hidden &&
      image.complete &&
      image.naturalWidth > 0 &&
      image.currentSrc === image.src &&
      loadedJpegSources.get(image) === image.src) ||
      (video instanceof HTMLVideoElement &&
        !video.className.includes("opacity-0") &&
        video.srcObject !== null &&
        decodedVideoSources.get(video) === video.srcObject &&
        planeStates(liveStream()).some((frame) => frame.state === "live")))
  );
}

/** The tile mounts the element on `ontrack`; a decoded frame makes it live. */
export function attachTrack(index: number): HTMLVideoElement {
  act(() => {
    peers[index]?.handlers.onStream(fakeMediaStream(`track-${index}`));
  });
  const video = screen.getByTestId("browser-screencast-video");
  if (!(video instanceof HTMLVideoElement)) {
    throw new Error("expected a video element");
  }
  return video;
}

export function decodeFrame(video: HTMLVideoElement): void {
  // jsdom has no `requestVideoFrameCallback`, so the hook's media-progress
  // fallback is what carries liveness here.
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    value: video.currentTime + 1,
  });
  act(() => {
    fireEvent.timeUpdate(video);
  });
  decodedVideoSources.set(video, video.srcObject);
}

export function presentQueuedVideoFrame(
  callbacks: readonly QueuedVideoFrame[],
  video: HTMLVideoElement,
  now: number,
  presentationTime: number | undefined,
): void {
  const frame = callbacks.findLast(
    (queued) => queued.source === video.srcObject,
  );
  if (frame === undefined) {
    throw new Error("expected a queued frame callback for the active stream");
  }
  presentQueuedVideoCallback(video, frame, now, { presentationTime });
}

export function presentQueuedVideoCallback(
  video: HTMLVideoElement,
  frame: QueuedVideoFrame,
  now: number,
  frameMetadata: Partial<VideoFrameCallbackMetadata> | undefined,
): void {
  const frameTime =
    frameMetadata?.presentationTime ??
    TEST_VIDEO_FRAME_METADATA.presentationTime;
  Object.defineProperties(video, {
    paused: { configurable: true, value: false },
    ended: { configurable: true, value: false },
    error: { configurable: true, value: null },
  });
  act(() => {
    frame.callback(now, {
      ...TEST_VIDEO_FRAME_METADATA,
      ...frameMetadata,
      expectedDisplayTime: frameTime + 10,
      presentationTime: frameTime,
      width: video.videoWidth || TEST_VIDEO_FRAME_METADATA.width,
      height: video.videoHeight || TEST_VIDEO_FRAME_METADATA.height,
    });
  });
  decodedVideoSources.set(video, frame.source);
}

export function screencastImage(): HTMLImageElement | null {
  const image = screen.queryByAltText("Browser screencast");
  return image instanceof HTMLImageElement ? image : null;
}

/**
 * jsdom's `<video>` always reports 0x0 - a decoded frame here is simulated,
 * not real, so `snapshotVideoFrameIntoPeekCache`'s dimension guard passes.
 */
export function markDecodedSize(
  video: HTMLVideoElement,
  width: number,
  height: number,
): void {
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: width },
    videoHeight: { configurable: true, value: height },
  });
}

const originalGetContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);
const originalToDataURL = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "toDataURL",
);

function restoreCanvasPrototype(): void {
  if (originalGetContext !== undefined) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "getContext",
      originalGetContext,
    );
  }
  if (originalToDataURL !== undefined) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "toDataURL",
      originalToDataURL,
    );
  }
}

export function resetVideoPlane(): void {
  peers.length = 0;
  peekNode = freshNode();
  hookState.visible = true;
  hookState.streamClient = new ScreencastLineStreamClient(
    true,
    CURRENT_SCREENCAST_LINE,
  );
}

export function restoreVideoPlane(): void {
  cleanup();
  clearScreencastOwner();
  vi.useRealTimers();
  restoreQueuedVideoFrameCallbacks();
  clearLastBrowserPeekFrame(browserPeekFrameKey(peekNode));
  restoreCanvasPrototype();
  restoreVisibility();
}
