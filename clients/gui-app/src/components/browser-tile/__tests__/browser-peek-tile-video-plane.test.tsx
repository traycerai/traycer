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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  type FakeStreamSession,
  clearScreencastOwner,
  fakeMediaStream,
  liveStream as fixtureLiveStream,
  makeFreshPeekNode,
  ScreencastLineStreamClient,
  pointerAim,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { UNAIMED_CLICK } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import { UNAIMED_WHEEL } from "@/lib/browser-view/sessions/screencast-input-encoding";
import {
  BrowserPeekTile,
  type BrowserPeekNode,
} from "@/components/browser-tile/browser-peek-tile";
import {
  browserPeekFrameKey,
  clearLastBrowserPeekFrame,
  getLastBrowserPeekFrame,
  snapshotVideoFrameIntoPeekCache,
  useLastBrowserPeekFrame,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  MARK_COVER_MS,
  MARK_SILENCE_MS,
} from "@/lib/browser-view/sessions/video-page-marks";
import type {
  MediaDataChannel,
  MediaPeerHandlers,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import {
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  BROWSER_SCREENCAST_TOUCH_PICTURE_MINOR,
  BROWSER_SCREENCAST_VIDEO_MARK_MINOR,
  browserScreencastV26,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";

type TextFieldFrame = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

const loadedJpegSources = new WeakMap<HTMLImageElement, string>();
const decodedVideoSources = new WeakMap<
  HTMLVideoElement,
  HTMLVideoElement["srcObject"]
>();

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

const freshNode = makeFreshPeekNode("headless");
let peekNode: BrowserPeekNode = freshNode();

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function sentKinds(stream: FakeStreamSession): string[] {
  return stream.sentFrames.map((frame) => String(frame.kind));
}

function planeStates(
  stream: FakeStreamSession,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === "videoPlaneState");
}

function jpegFrame(sequence: number, bytes: readonly number[]): void {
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
function renderTile(): void {
  renderUnopenedTile();
  act(() => {
    liveStream().emitStatus("open");
  });
}

/**
 * The relay link was down as the tile mounted: its subscribe is held before
 * the first frame, and the resumed link ends that in a plain open.
 */
function renderTileOpenedWithLinkDown(): void {
  renderUnopenedTile();
  act(() => {
    liveStream().emitContinuityStatus("reconnecting", "held");
  });
  act(() => {
    liveStream().emitStatus("open");
  });
}

function renderUnopenedTile(): void {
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

type QueuedVideoFrame = {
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

function installQueuedVideoFrameCallbacks(): QueuedVideoFrame[] {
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

const TEST_VIDEO_FRAME_METADATA: VideoFrameCallbackMetadata = {
  expectedDisplayTime: 50,
  height: 600,
  mediaTime: 1,
  presentationTime: 40,
  presentedFrames: 1,
  width: 800,
};

/** The cast's geometry, which the host announces once and never re-sends. */
function emitStarted(): void {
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

function emitLogicalViewport(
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

function emitVideoMark(epoch: number, rtpTimestamp: number | null): void {
  act(() => {
    liveStream().emit(
      {
        kind: "videoMark",
        hasBinaryPayload: false,
        epoch,
        negotiationId: 1,
        rtpTimestamp,
      },
      null,
    );
  });
}

/** The JPEG plane running: what a fallback (or a host with no video) looks like. */
function paintJpeg(sequence: number, bytes: readonly number[]): void {
  emitStarted();
  act(() => {
    jpegFrame(sequence, bytes);
  });
}

function emitCaptureMode(mode: "jpeg" | "video"): void {
  act(() => {
    liveStream().emit(
      { kind: "captureMode", hasBinaryPayload: false, mode },
      null,
    );
  });
}

function emitRttProbe(probeId: number): void {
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

async function offer(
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

async function sendOffer(negotiationId: number): Promise<void> {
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
function screencastControls(): HTMLElement {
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
function armTile(): HTMLElement {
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

function clickTile(button: HTMLElement): void {
  const init = { pointerId: 1, clientX: 400, clientY: 300, detail: 0 };
  fireEvent.pointerDown(button, { ...init, button: 0, buttons: 1 });
  fireEvent.pointerUp(button, { ...init, button: 0, buttons: 0 });
}

function wheelTile(button: HTMLElement): void {
  fireEvent.wheel(button, { clientX: 400, clientY: 300, deltaY: 40 });
}

function swipeTile(button: HTMLElement): void {
  const finger = { pointerId: 3, pointerType: "touch", clientX: 400 };
  fireEvent.pointerDown(button, { ...finger, clientY: 300, buttons: 1 });
  fireEvent.pointerMove(button, { ...finger, clientY: 200, buttons: 1 });
  fireEvent.pointerUp(button, { ...finger, clientY: 200, buttons: 0 });
}

interface FakeChannel extends MediaDataChannel {
  readonly sends: string[];
  /** Opens or closes it and tells the registry, as a real channel does. */
  readonly setOpen: (open: boolean) => void;
}

function fakeChannel(label: string): FakeChannel {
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
function openInputChannelPair(index: number): {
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

function openInputChannels(index: number): FakeChannel {
  return openInputChannelPair(index).reliable;
}

function pointerFrames(): Array<Record<string, unknown>> {
  return liveStream().sentFrames.filter((frame) => frame.kind === "pointer");
}

/** jsdom lays nothing out; the plane's own box is what normalization reads. */
function giveSurfaceABox(element: HTMLElement): void {
  element.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
}

/**
 * An occluded window, which is what a backgrounded desktop app is: the page
 * keeps running and keeps receiving, it just stops presenting.
 */
function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  act(() => {
    fireEvent(document, new Event("visibilitychange"));
  });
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
function markImageComplete(image: HTMLImageElement): void {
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

function paintImage(image: HTMLImageElement): void {
  markImageComplete(image);
  fireEvent.load(image);
}

function loaderShown(): boolean {
  return screen.queryByTestId("screencast-connecting") !== null;
}

function paintedPictureVisible(): boolean {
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
function attachTrack(index: number): HTMLVideoElement {
  act(() => {
    peers[index]?.handlers.onStream(fakeMediaStream(`track-${index}`));
  });
  const video = screen.getByTestId("browser-screencast-video");
  if (!(video instanceof HTMLVideoElement)) {
    throw new Error("expected a video element");
  }
  return video;
}

function decodeFrame(video: HTMLVideoElement): void {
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

function setVideoProgress(video: HTMLVideoElement, frames: number): void {
  Object.defineProperty(video, "getVideoPlaybackQuality", {
    configurable: true,
    value: () => ({ totalVideoFrames: frames, droppedVideoFrames: 0 }),
  });
}

function presentQueuedVideoFrame(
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

function presentQueuedVideoCallback(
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

function screencastImage(): HTMLImageElement | null {
  const image = screen.queryByAltText("Browser screencast");
  return image instanceof HTMLImageElement ? image : null;
}

/**
 * jsdom's `<video>` always reports 0x0 - a decoded frame here is simulated,
 * not real, so `snapshotVideoFrameIntoPeekCache`'s dimension guard passes.
 */
function markDecodedSize(
  video: HTMLVideoElement,
  width: number,
  height: number,
): void {
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: width },
    videoHeight: { configurable: true, value: height },
  });
}

/**
 * jsdom has no canvas 2D backend - stubbed the same way
 * `browser-peek-tile-video-snapshot.test.ts` stubs it, so this suite can
 * assert the hook actually reaches `snapshotVideoFrameIntoPeekCache` at the
 * right teardown moment, not just that the pure function's guards hold in
 * isolation.
 */
function stubCanvasPrototype(dataUrl: string): void {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage: () => {} }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
    configurable: true,
    value: () => dataUrl,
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

function serveRelayHandoffFrames(): void {
  hookState.streamClient = new ScreencastLineStreamClient(true, {
    major: 2,
    minor: BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  });
}

/**
 * For a row about the counters' rule: a host below 2.12 names no pictures, so
 * that rule is all the tile has.
 */
function serveWithoutPageMarks(): void {
  hookState.streamClient = new ScreencastLineStreamClient(true, {
    major: 2,
    minor: BROWSER_SCREENCAST_VIDEO_MARK_MINOR - 1,
  });
}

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

describe("BrowserPeekTile video plane", () => {
  beforeEach(() => {
    peers.length = 0;
    peekNode = freshNode();
    hookState.visible = true;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.useRealTimers();
    restoreQueuedVideoFrameCallbacks();
    clearLastBrowserPeekFrame(browserPeekFrameKey(peekNode));
    restoreCanvasPrototype();
    restoreVisibility();
  });

  it("holds the connecting loader through negotiation, then paints video with no JPEG underneath", async () => {
    renderTile();
    const stream = liveStream();
    expect(loaderShown()).toBe(true);

    await offer(1, "video");
    expect(sentKinds(stream)).toContain("sdpAnswer");
    expect(planeStates(stream)).toEqual([]);
    expect(loaderShown()).toBe(true);
    expect(screencastImage()).toBeNull();

    const video = attachTrack(0);
    expect(video.className).toContain("opacity-0");
    expect(planeStates(stream)).toEqual([]);
    expect(loaderShown()).toBe(true);
    expect(screencastImage()).toBeNull();

    decodeFrame(video);

    expect(planeStates(stream)).toEqual([
      {
        kind: "videoPlaneState",
        hasBinaryPayload: false,
        negotiationId: 1,
        state: "live",
        reason: null,
        detail: null,
      },
    ]);
    expect(video.className).not.toContain("opacity-0");
    expect(screencastImage()).toBeNull();
    expect(loaderShown()).toBe(false);
    expect(paintedPictureVisible()).toBe(true);
  });

  it("sizes both planes from the host logical viewport", async () => {
    renderTile();
    const stream = liveStream();
    paintJpeg(1, [1, 2, 3]);
    act(() => {
      stream.emit(
        {
          kind: "viewportEpoch",
          hasBinaryPayload: false,
          epoch: 9,
          logicalViewport: { width: 1_280, height: 720, dpr: 1 },
        },
        null,
      );
    });
    await offer(1, "video");
    const video = attachTrack(0);
    markDecodedSize(video, 1_280, 720);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);

    act(() => {
      stream.emit(
        {
          kind: "viewportEpoch",
          hasBinaryPayload: false,
          epoch: 10,
          logicalViewport: { width: 1_280, height: 720, dpr: 1 },
        },
        null,
      );
    });

    const image = screencastImage();
    if (image === null) throw new Error("expected the held JPEG plane");
    expect(image.style.width).toContain("177.77777777777777cqh");
    expect(video.dataset.viewportWidth).toBe("1280");
    expect(video.dataset.viewportHeight).toBe("720");
    expect(video.style.width).toContain("177.77777777777777cqh");
  });

  it("requires a decode from the current viewport epoch before restoring video input", async () => {
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1_280);
    giveSurfaceABox(video);
    decodeFrame(video);
    expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });

    const button = armTile();
    giveSurfaceABox(button);
    clickTile(button);
    const epochNineInputCount = pointerFrames().length;
    expect(pointerFrames().slice(-2)).toMatchObject([
      { type: "down", viewportEpoch: 9 },
      { type: "up", viewportEpoch: 9 },
    ]);

    emitLogicalViewport(10, 640, 360, 2);
    expect(video.className).toContain("opacity-0");
    expect(loaderShown()).toBe(true);
    clickTile(button);
    expect(pointerFrames()).toHaveLength(epochNineInputCount);

    emitLogicalViewport(11, 360, 640, 2);
    expect(video.className).toContain("opacity-0");
    expect(loaderShown()).toBe(true);
    clickTile(button);
    expect(pointerFrames()).toHaveLength(epochNineInputCount);

    // No video event arrived for either rotation; this decode is the first
    // evidence compatible with the currently announced epoch.
    decodeFrame(video);
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
    clickTile(button);
    expect(pointerFrames().slice(epochNineInputCount)).toMatchObject([
      { type: "down", viewportEpoch: 11 },
      { type: "up", viewportEpoch: 11 },
    ]);
  });

  it("keeps live video until the original no-frame deadline across repeated same-size epochs", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1280);
    emitVideoMark(9, null);
    presentAt(video, callbacks, 1, performance.now());
    expect(video.className).not.toContain("opacity-0");

    emitLogicalViewport(10, 360, 640, 2);
    emitVideoMark(10, null);
    presentAt(video, callbacks, 2, performance.now());
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    emitLogicalViewport(11, 360, 640, 2);
    emitVideoMark(11, null);
    expect(video.className).not.toContain("opacity-0");
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
    expect(video.className).not.toContain("opacity-0");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(planeStates(liveStream()).at(-1)).toMatchObject({
      state: "failed",
      reason: "frames-stopped",
    });
  });

  function presentWith(
    video: HTMLVideoElement,
    callbacks: readonly QueuedVideoFrame[],
    metadata: Pick<
      VideoFrameCallbackMetadata,
      "presentedFrames" | "presentationTime" | "receiveTime" | "rtpTimestamp"
    >,
  ): void {
    const frame = callbacks.findLast(
      (entry) => entry.source === video.srcObject,
    );
    if (frame === undefined) throw new Error("expected a frame callback");
    act(() => {
      frame.callback(performance.now(), {
        ...TEST_VIDEO_FRAME_METADATA,
        expectedDisplayTime: metadata.presentationTime + 16,
        mediaTime: metadata.presentationTime / 1_000,
        width: video.videoWidth,
        height: video.videoHeight,
        ...metadata,
      });
    });
  }

  function presentAt(
    video: HTMLVideoElement,
    callbacks: readonly QueuedVideoFrame[],
    presentedFrames: number,
    presentationTime: number,
  ): void {
    presentWith(video, callbacks, { presentedFrames, presentationTime });
  }

  it.each(["resize", "loadeddata", "callback"] as const)(
    "requires frame progress across identical layouts after intrinsic startup (%s)",
    async (delayed) => {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      serveWithoutPageMarks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      setVideoProgress(video, 7);
      Object.defineProperty(video, "readyState", {
        configurable: true,
        value: video.HAVE_CURRENT_DATA,
      });
      if (delayed === "resize") fireEvent.loadedData(video);
      else fireEvent(video, new Event("resize"));
      expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      clickTile(button);
      expect(pointerFrames()).toHaveLength(2);

      emitLogicalViewport(10, 360, 640, 2);
      act(() => {
        vi.advanceTimersByTime(16);
      });
      if (delayed === "resize") fireEvent(video, new Event("resize"));
      else if (delayed === "loadeddata") fireEvent.loadedData(video);
      else presentAt(video, callbacks, 7, performance.now());
      clickTile(button);
      expect(pointerFrames()).toHaveLength(2);
      expect(video.className).toContain("opacity-0");
      expect(loaderShown()).toBe(true);
      setVideoProgress(video, 8);
      presentAt(video, callbacks, 8, performance.now());
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames().slice(2)).toMatchObject([
        { type: "down", viewportEpoch: 10 },
        { type: "up", viewportEpoch: 10 },
      ]);
    },
  );

  it.each(["counter", "quality count ahead", "consecutive epochs"] as const)(
    "rejects a delayed callback presented before the latest epoch (%s)",
    async (scenario) => {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      serveWithoutPageMarks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      if (scenario === "quality count ahead") setVideoProgress(video, 14);
      if (scenario === "consecutive epochs") fireEvent.loadedData(video);
      else presentAt(video, callbacks, 7, performance.now());
      expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      if (scenario === "consecutive epochs")
        emitLogicalViewport(10, 640, 360, 2);
      act(() => {
        vi.advanceTimersByTime(16);
      });
      const beforeBoundary = performance.now();
      act(() => {
        vi.advanceTimersByTime(16);
      });
      const epoch = scenario === "consecutive epochs" ? 11 : 10;
      emitLogicalViewport(epoch, 360, 640, 2);
      act(() => {
        vi.advanceTimersByTime(16);
      });
      presentAt(video, callbacks, 8, beforeBoundary);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);
      expect(video.className).toContain("opacity-0");
      presentAt(video, callbacks, 9, performance.now());
      clickTile(button);
      expect(pointerFrames()).toMatchObject([
        { type: "down", viewportEpoch: epoch },
        { type: "up", viewportEpoch: epoch },
      ]);
    },
  );

  it.each([
    { size: "the same", width: 360, height: 640 },
    { size: "another", width: 640, height: 360 },
  ])(
    "takes the next picture after an epoch of $size size though the quality count runs ahead",
    async ({ width, height }) => {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      // WebKit's playback quality counts past what its callbacks report.
      setVideoProgress(video, 14);
      presentAt(video, callbacks, 7, performance.now());
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);

      emitLogicalViewport(10, width, height, 2);
      markDecodedSize(video, width * 2, height * 2);
      act(() => {
        vi.advanceTimersByTime(16);
      });
      presentAt(video, callbacks, 8, performance.now());

      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toMatchObject([
        { type: "down", viewportEpoch: 10 },
        { type: "up", viewportEpoch: 10 },
      ]);
    },
  );

  it("waits one picture, not the quality count, when no callback ran before the epoch", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    serveWithoutPageMarks();
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1280);
    setVideoProgress(video, 14);
    fireEvent.loadedData(video);
    expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
    const button = armTile();
    giveSurfaceABox(button);
    giveSurfaceABox(video);

    emitLogicalViewport(10, 360, 640, 2);
    act(() => {
      vi.advanceTimersByTime(16);
    });
    presentAt(video, callbacks, 1, performance.now());
    expect(loaderShown()).toBe(true);
    clickTile(button);
    expect(pointerFrames()).toEqual([]);

    presentAt(video, callbacks, 2, performance.now());
    expect(loaderShown()).toBe(false);
    clickTile(button);
    expect(pointerFrames()).toMatchObject([
      { type: "down", viewportEpoch: 10 },
      { type: "up", viewportEpoch: 10 },
    ]);
  });

  const EPOCH_TEN_TAP = [
    { type: "down", viewportEpoch: 10 },
    { type: "up", viewportEpoch: 10 },
  ];

  it.each([
    {
      outcome: "stays input-gated",
      qualityCount: 14,
      reportsReceiveTime: true,
      firstTap: [],
    },
    {
      outcome: "opens",
      qualityCount: 14,
      reportsReceiveTime: false,
      firstTap: EPOCH_TEN_TAP,
    },
    {
      outcome: "opens",
      qualityCount: 7,
      reportsReceiveTime: true,
      firstTap: EPOCH_TEN_TAP,
    },
  ])(
    "$outcome on a picture received before the epoch message and shown after it (quality count $qualityCount at picture 7, receive time reported: $reportsReceiveTime)",
    async ({ qualityCount, reportsReceiveTime, firstTap }) => {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      setVideoProgress(video, qualityCount);
      presentAt(video, callbacks, 7, performance.now());
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      const present = (presentedFrames: number, receiveTime: number): void => {
        presentWith(video, callbacks, {
          presentedFrames,
          presentationTime: performance.now(),
          ...(reportsReceiveTime ? { receiveTime } : {}),
        });
      };
      act(() => {
        vi.advanceTimersByTime(16);
      });
      const beforeMessage = performance.now();
      act(() => {
        vi.advanceTimersByTime(16);
      });
      emitLogicalViewport(10, 360, 640, 2);
      act(() => {
        vi.advanceTimersByTime(16);
      });

      present(8, beforeMessage);
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toMatchObject(firstTap);

      // One received after the message opens the tile in every case.
      present(9, performance.now());
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames().slice(-2)).toMatchObject(EPOCH_TEN_TAP);
    },
  );

  it.each(["counter", "clock"] as const)(
    "samples the live %s at every epoch before accepting delayed media progress",
    async (evidence) => {
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      const advance = (step: number): void => {
        if (evidence === "counter") setVideoProgress(video, 6 + step);
        else
          Object.defineProperty(video, "currentTime", {
            configurable: true,
            value: step,
          });
      };
      advance(1);
      fireEvent.loadedData(video);
      expect(video.className).not.toContain("opacity-0");
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      for (const step of [2, 3]) {
        // The next presentation happened before the epoch, but its event did not.
        advance(step);
        emitLogicalViewport(8 + step, 360, 640, 2);
        fireEvent.timeUpdate(video);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        expect(video.className).not.toContain("opacity-0");
        expect(loaderShown()).toBe(false);
      }
      advance(4);
      fireEvent.timeUpdate(video);
      clickTile(button);
      expect(pointerFrames()).toMatchObject([
        { type: "down", viewportEpoch: 11 },
        { type: "up", viewportEpoch: 11 },
      ]);
    },
  );

  it("keeps the original fallback deadline and JPEG cache through duplicate timeupdates", async () => {
    vi.useFakeTimers();
    stubCanvasPrototype("data:image/jpeg;base64,RETIRED_VIDEO");
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const jpeg = screencastImage();
    if (jpeg === null) throw new Error("expected JPEG cover");
    paintImage(jpeg);
    const key = browserPeekFrameKey(peekNode);
    const cached = getLastBrowserPeekFrame(key)?.src;
    expect(cached).toBeDefined();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1280);
    decodeFrame(video);
    emitLogicalViewport(10, 360, 640, 2);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    fireEvent.timeUpdate(video);
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(planeStates(liveStream()).at(-1)).toMatchObject({
      state: "failed",
      reason: "frames-stopped",
    });
    expect(getLastBrowserPeekFrame(key)?.src).toBe(cached);
  });

  it("cannot report a retired intrinsic picture live when signaling continues", async () => {
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1280);
    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    fireEvent.loadedData(video);
    expect(planeStates(stream)).toEqual([]);
    emitLogicalViewport(10, 360, 640, 2);
    fireEvent.timeUpdate(video);
    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(planeStates(stream)).toEqual([]);
    decodeFrame(video);
    expect(planeStates(stream)).toMatchObject([{ state: "live" }]);
  });

  it.each(["unchanged", "rotated"] as const)(
    "scopes a pending callback to its matching layout (%s)",
    async (layout) => {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      presentAt(video, callbacks, 7, performance.now());
      act(() => {
        vi.advanceTimersByTime(16);
      });
      // The callback and the element disagree until resize.
      const next = callbacks.at(-1);
      if (!next) throw new Error("expected another frame callback");
      const rotated = layout === "rotated";
      const width = rotated ? 1280 : 720;
      const height = rotated ? 720 : 1280;
      markDecodedSize(video, 428, 550);
      act(() =>
        next.callback(performance.now(), {
          ...TEST_VIDEO_FRAME_METADATA,
          width,
          height,
          presentedFrames: 8,
          presentationTime: performance.now(),
          expectedDisplayTime: performance.now() + 16,
        }),
      );
      expect(video.className).toContain("opacity-0");
      act(() => {
        vi.advanceTimersByTime(16);
      });
      emitLogicalViewport(10, width / 2, height / 2, 2);
      markDecodedSize(video, width, height);
      fireEvent(video, new Event("resize"));
      if (!rotated) {
        expect(video.className).toContain("opacity-0");
        act(() => {
          vi.advanceTimersByTime(16);
        });
        presentAt(video, callbacks, 9, performance.now());
      }
      expect(video.className).not.toContain("opacity-0");
    },
  );

  it("admits one new landscape decode which arrived before its viewport", async () => {
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1280);
    decodeFrame(video);
    markDecodedSize(video, 1280, 720);
    decodeFrame(video);
    expect(video.className).toContain("opacity-0");
    emitLogicalViewport(10, 640, 360, 2);
    expect(video.className).not.toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("640");
    expect(loaderShown()).toBe(false);
  });

  it("rejects bad presentation geometry despite loadeddata, resize and the idle bound", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    stubCanvasPrototype("data:image/jpeg;base64,INVALID_VIDEO");
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const jpeg = screencastImage();
    if (jpeg === null) throw new Error("expected the JPEG fallback");
    paintImage(jpeg);
    const key = browserPeekFrameKey(peekNode);
    const cachedJpeg = getLastBrowserPeekFrame(key)?.src;
    if (cachedJpeg === undefined) throw new Error("expected the cached JPEG");

    await offer(1, "video");
    emitLogicalViewport(9, 800, 600, 1);
    const video = attachTrack(0);
    openInputChannels(0);
    markDecodedSize(video, 800, 600);
    const first = callbacks.find((frame) => frame.source === video.srcObject);
    if (first === undefined)
      throw new Error("expected the first video callback");
    act(() => {
      first.callback(40, {
        ...TEST_VIDEO_FRAME_METADATA,
        width: 428,
        height: 550,
      });
    });

    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: video.HAVE_CURRENT_DATA,
    });
    act(() => {
      fireEvent.loadedData(video);
      fireEvent(video, new Event("resize"));
      vi.advanceTimersByTime(60_000);
    });

    expect(
      planeStates(liveStream()).some((frame) => frame.state === "live"),
    ).toBe(false);
    expect(planeStates(liveStream()).at(-1)).toMatchObject({
      state: "failed",
      reason: "no-first-frame",
    });
    expect(loaderShown()).toBe(true);
    expect(jpeg.hidden).toBe(false);

    expect(getLastBrowserPeekFrame(key)?.src).toBe(cachedJpeg);
    expect(getLastBrowserPeekFrame(key)?.src).not.toBe(
      "data:image/jpeg;base64,INVALID_VIDEO",
    );
  });

  it("uses the latest compatible callback when intrinsic size catches up, then stays live while idle", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 800, 600, 1);
    const video = attachTrack(0);
    markDecodedSize(video, 428, 550);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    const first = callbacks.find((frame) => frame.source === video.srcObject);
    if (first === undefined)
      throw new Error("expected the first video callback");
    act(() => {
      first.callback(40, {
        ...TEST_VIDEO_FRAME_METADATA,
        width: 428,
        height: 550,
      });
    });
    expect(loaderShown()).toBe(true);

    const newer = callbacks.findLast(
      (frame) => frame.source === video.srcObject,
    );
    if (newer === undefined || newer === first) {
      throw new Error("expected a callback newer than the rejected frame");
    }
    act(() => {
      newer.callback(80, TEST_VIDEO_FRAME_METADATA);
    });
    expect(
      planeStates(liveStream()).some((frame) => frame.state === "live"),
    ).toBe(false);

    markDecodedSize(video, 800, 600);
    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: video.HAVE_CURRENT_DATA,
    });
    act(() => {
      fireEvent(video, new Event("resize"));
    });

    expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(video.className).not.toContain("opacity-0");
    expect(screen.queryByText("Stale")).toBeNull();
  });
  it("waits for the first epoch, then accepts one idle padded decode without another frame", async () => {
    renderTile();
    emitCaptureMode("video");
    await sendOffer(1);
    const video = attachTrack(0);
    markDecodedSize(video, 1920, 1088);
    decodeFrame(video);
    expect(planeStates(liveStream())).toEqual([]);
    expect(loaderShown()).toBe(true);

    emitLogicalViewport(1, 800, 450, 2.4);
    expect(planeStates(liveStream()).map((frame) => frame.state)).toEqual([
      "live",
    ]);
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
  });

  it("uses callback dimensions even while the element still reports the previous size", async () => {
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(10, 800, 600, 1);
    const video = attachTrack(0);
    markDecodedSize(video, 800, 600);
    presentQueuedVideoFrame(callbacks, video, 40, undefined);
    const next = callbacks.at(-1);
    if (next === undefined) throw new Error("expected video callback");
    act(() =>
      next.callback(50, {
        ...TEST_VIDEO_FRAME_METADATA,
        width: 428,
        height: 550,
      }),
    );
    expect(video.className).toContain("opacity-0");
    expect(loaderShown()).toBe(true);
    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: video.HAVE_CURRENT_DATA,
    });
    fireEvent.loadedData(video);
    expect(video.className).toContain("opacity-0");
    fireEvent(video, new Event("resize"));
    expect(video.className).toContain("opacity-0");
    presentQueuedVideoFrame(callbacks, video, 60, undefined);
    expect(video.className).not.toContain("opacity-0");
    expect(loaderShown()).toBe(false);
  });
  it.each([
    { width: 812, height: 1_040 },
    { width: 428, height: 550 },
  ])(
    "keeps the JPEG for $width×$height video at logical 360×640, then accepts the first uniformly rounded DPR frame",
    async ({ width, height }) => {
      renderTile();
      const stream = liveStream();
      paintJpeg(1, [1, 2, 3]);
      const jpeg = screencastImage();
      if (jpeg === null) throw new Error("expected the JPEG cover");
      paintImage(jpeg);

      await offer(1, "video");
      emitLogicalViewport(10, 360, 640, 2.25);
      const video = attachTrack(0);
      markDecodedSize(video, width, height);
      act(() => {
        fireEvent.loadedMetadata(video);
      });
      decodeFrame(video);

      expect(planeStates(stream).some((frame) => frame.state === "live")).toBe(
        false,
      );
      expect(jpeg.hidden).toBe(false);
      expect(loaderShown()).toBe(true);

      // 360×640 at 2.25 DPR rounds to 810×1440; each axis differs by one.
      markDecodedSize(video, 811, 1_441);
      act(() => {
        fireEvent(video, new Event("resize"));
      });
      decodeFrame(video);

      expect(planeStates(stream).at(-1)).toMatchObject({ state: "live" });
      expect(video.dataset.viewportWidth).toBe("360");
      expect(video.dataset.viewportHeight).toBe("640");
      expect(jpeg.hidden).toBe(true);
      expect(paintedPictureVisible()).toBe(true);
    },
  );

  it("rejects taps against resized and rotated video until one matching frame arrives", async () => {
    vi.useFakeTimers();
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const jpeg = screencastImage();
    if (jpeg === null) throw new Error("expected the JPEG cover");
    paintImage(jpeg);

    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1_280);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);

    const button = armTile();
    giveSurfaceABox(button);
    giveSurfaceABox(video);
    clickTile(button);
    const priorInputCount = pointerFrames().length;
    expect(priorInputCount).toBe(2);

    // Intrinsic video geometry changes before a resize event can render.
    markDecodedSize(video, 2_560, 1_265);
    clickTile(button);
    expect(pointerFrames()).toHaveLength(priorInputCount);

    act(() => {
      fireEvent(video, new Event("resize"));
    });
    decodeFrame(video);
    expect(jpeg.hidden).toBe(false);
    expect(loaderShown()).toBe(true);

    emitLogicalViewport(10, 640, 360, 2);
    const beforeRotationFrame = pointerFrames().length;
    clickTile(button);
    expect(pointerFrames()).toHaveLength(beforeRotationFrame);

    markDecodedSize(video, 1_280, 720);
    act(() => {
      fireEvent(video, new Event("resize"));
    });
    decodeFrame(video);
    expect(video.dataset.viewportWidth).toBe("640");
    expect(video.dataset.viewportHeight).toBe("360");
    expect(paintedPictureVisible()).toBe(true);

    clickTile(button);
    expect(pointerFrames().slice(beforeRotationFrame)).toMatchObject([
      { type: "down", viewportEpoch: 10 },
      { type: "up", viewportEpoch: 10 },
    ]);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("does not replace a usable JPEG snapshot with video from a mismatched decoded size", async () => {
    stubCanvasPrototype("data:image/jpeg;base64,MISMATCHED_VIDEO");
    renderTile();
    const stream = liveStream();
    paintJpeg(1, [1, 2, 3]);
    const jpeg = screencastImage();
    if (jpeg === null) throw new Error("expected the JPEG cover");
    paintImage(jpeg);
    const key = browserPeekFrameKey(peekNode);
    const usableJpeg = getLastBrowserPeekFrame(key)?.src;
    if (usableJpeg === undefined) throw new Error("expected the cached JPEG");

    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1_280);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    expect(planeStates(stream).at(-1)).toMatchObject({ state: "live" });

    markDecodedSize(video, 2_560, 1_265);
    act(() => {
      fireEvent(video, new Event("resize"));
      peers[0]?.handlers.onFailure("track-ended");
    });

    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(getLastBrowserPeekFrame(key)?.src).toBe(usableJpeg);
    expect(getLastBrowserPeekFrame(key)?.src).not.toBe(
      "data:image/jpeg;base64,MISMATCHED_VIDEO",
    );
    expect(jpeg.hidden).toBe(false);
    expect(loaderShown()).toBe(true);
  });

  it("uses loadeddata as first decoded-frame evidence when presentation callbacks are paused", async () => {
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);

    setVisibility("hidden");
    act(() => {
      decodedVideoSources.set(video, video.srcObject);
      fireEvent.loadedData(video);
    });

    expect(planeStates(stream)).toEqual([
      {
        kind: "videoPlaneState",
        hasBinaryPayload: false,
        negotiationId: 1,
        state: "live",
        reason: null,
        detail: null,
      },
    ]);
  });

  it("ignores a queued decoded-frame callback from a superseded stream", async () => {
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const oldVideo = attachTrack(0);
    markDecodedSize(oldVideo, 720, 1_280);
    act(() => {
      fireEvent.loadedMetadata(oldVideo);
    });
    const oldSource = oldVideo.srcObject;
    const oldCallback = callbacks.find((queued) => queued.source === oldSource);
    if (oldCallback === undefined) {
      throw new Error("expected a queued callback for the old stream");
    }

    presentQueuedVideoCallback(oldVideo, oldCallback, 40, undefined);
    expect(planeStates(stream)).toHaveLength(1);
    expect(planeStates(stream).at(-1)).toMatchObject({
      negotiationId: 1,
      state: "live",
    });

    await offer(2, "video");
    emitLogicalViewport(10, 360, 640, 2);
    const replacementVideo = attachTrack(1);
    markDecodedSize(replacementVideo, 720, 1_280);
    act(() => {
      fireEvent.loadedMetadata(replacementVideo);
    });
    expect(replacementVideo.srcObject).not.toBe(oldSource);
    expect(planeStates(stream)).toHaveLength(1);
    expect(paintedPictureVisible()).toBe(false);

    presentQueuedVideoCallback(replacementVideo, oldCallback, 80, undefined);

    expect(planeStates(stream)).toHaveLength(1);
    expect(paintedPictureVisible()).toBe(false);
  });

  it("aims a click and a wheel at the incoming video epoch using the visible JPEG's geometry during a plane switch", async () => {
    vi.useFakeTimers();
    renderTile();
    paintJpeg(7, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the JPEG cover");
    paintImage(initialImage);

    await offer(1, "video");
    const image = screencastImage();
    if (image === null) throw new Error("expected the JPEG cover");
    expect(image.hidden).toBe(false);
    expect(loaderShown()).toBe(false);
    const button = armTile();
    giveSurfaceABox(button);
    giveSurfaceABox(image);

    clickTile(button);
    wheelTile(button);
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    const centered = { castSequence: null, normalizedX: 0.5, normalizedY: 0.5 };
    expect(pointerFrames()).toMatchObject([
      { type: "down", viewportEpoch: 9, ...centered },
      { type: "up", viewportEpoch: 9, ...centered },
      { type: "wheel", viewportEpoch: 9, ...centered },
    ]);
    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("keeps page and toolbar actions ordered through a held mux with open input channels", async () => {
    renderTile();
    await offer(1, "video");
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    const reliable = openInputChannels(0);
    const stream = liveStream();
    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: "http://localhost:3000/b",
          canGoBack: true,
          canGoForward: true,
          loading: false,
        },
        null,
      );
    });
    const button = armTile();
    giveSurfaceABox(button);
    const back = screen.getByRole("button", { name: "Back" });
    const ime = screen.getByRole("textbox", { name: "Browser IME input" });

    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
    });
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(ime.getAttribute("aria-disabled")).not.toBe("true");
    expect(back).toHaveProperty("disabled", false);

    clickTile(button);
    fireEvent.keyDown(ime, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(ime, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.click(back);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(back).toHaveProperty("disabled", true);
    act(() => {
      stream.emitContinuityStatus("open", "continued");
    });
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    const address = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Browser address",
    });
    expect(address.disabled).toBe(false);
    const url = "https://example.com/next";
    fireEvent.focus(address);
    fireEvent.change(address, { target: { value: url } });
    if (address.form === null) throw new Error("expected the address form");
    fireEvent.submit(address.form);

    const ordered = (): Array<Record<string, unknown>> =>
      stream.sentFrames.filter((frame) => typeof frame.seq === "number");
    const expectedOrder = [
      { kind: "pointer", type: "down", seq: 0 },
      { kind: "pointer", type: "up", seq: 1 },
      { kind: "keyboard", type: "rawKeyDown", code: "ArrowLeft", seq: 2 },
      { kind: "keyboard", type: "keyUp", code: "ArrowLeft", seq: 3 },
      { kind: "goBack", seq: 4 },
      { kind: "goForward", seq: 5 },
      { kind: "reload", seq: 6 },
      { kind: "navigate", seq: 7, url },
    ];
    expect(ordered()).toMatchObject(expectedOrder);
    // Both paths share the same sequence space. Reliable input is mirrored
    // for acknowledgement and navigation stays on the ordered mux.
    expect(reliable.sends).toEqual(
      ordered()
        .slice(0, 4)
        .map((frame) => JSON.stringify(frame)),
    );
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("sends a queued video tap on its press epoch when the painted plane's epoch changes", async () => {
    renderTile();
    await offer(1, "video");
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    expect(video.className).not.toContain("opacity-0");

    const button = screencastControls();
    giveSurfaceABox(button);
    fireEvent.pointerDown(button, {
      pointerId: 7,
      pointerType: "touch",
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 1,
      detail: 0,
    });
    fireEvent.pointerUp(button, {
      pointerId: 7,
      pointerType: "touch",
      clientX: 400,
      clientY: 300,
      button: 0,
      buttons: 0,
      detail: 0,
    });
    expect(pointerFrames()).toEqual([]);

    act(() => {
      liveStream().emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 10 },
        null,
      );
    });
    act(() => {
      liveStream().emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    expect(pointerFrames()).toEqual([]);
    decodeFrame(video);
    // Epoch 9 is superseded, so the host refuses it, and the tap still takes
    // control.
    expect(pointerFrames()).toMatchObject([
      { type: "down", viewportEpoch: 9, castSequence: null },
      { type: "up", viewportEpoch: 9, castSequence: null },
    ]);
  });

  it("sends an armed video tap on its press epoch when the viewport epoch changes before release", async () => {
    renderTile();
    await offer(1, "video");
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    expect(video.className).not.toContain("opacity-0");

    const button = armTile();
    giveSurfaceABox(button);
    const touch = {
      pointerId: 7,
      pointerType: "touch",
      clientX: 400,
      clientY: 300,
      button: 0,
      detail: 0,
    };
    fireEvent.pointerDown(button, { ...touch, buttons: 1 });
    fireEvent.pointerUp(button, { ...touch, buttons: 0 });
    expect(pointerFrames()).toMatchObject([
      { type: "down", viewportEpoch: 9 },
      { type: "up", viewportEpoch: 9 },
    ]);

    const frameCount = pointerFrames().length;
    fireEvent.pointerDown(button, { ...touch, buttons: 1 });
    act(() => {
      liveStream().emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 10 },
        null,
      );
    });
    fireEvent.pointerUp(button, { ...touch, buttons: 0 });
    expect(pointerFrames().slice(frameCount)).toEqual([]);
    decodeFrame(video);

    expect(pointerFrames().slice(frameCount)).toMatchObject([
      { type: "down", viewportEpoch: 9 },
      { type: "up", viewportEpoch: 9 },
    ]);
  });

  it("keeps the last decoded video picture visible while JPEG fallback starts", async () => {
    stubCanvasPrototype("data:image/jpeg;base64,HELD_VIDEO_SNAPSHOT");
    renderTile();
    await offer(1, "video");
    const video = attachTrack(0);
    markDecodedSize(video, 800, 600);
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });
    const heldImage = screen.getByAltText("");
    if (!(heldImage instanceof HTMLImageElement)) {
      throw new Error("expected the held video picture");
    }
    expect(heldImage.src).toBe("data:image/jpeg;base64,HELD_VIDEO_SNAPSHOT");
    expect(heldImage.hidden).toBe(false);
    expect(loaderShown()).toBe(false);

    emitCaptureMode("jpeg");
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(screen.getByAltText("")).toBe(heldImage);
    expect(loaderShown()).toBe(false);

    paintJpeg(8, [9, 9, 9]);
    const renewedImage = screencastImage();
    if (renewedImage === null) throw new Error("expected the new JPEG frame");
    paintImage(renewedImage);
    expect(paintedPictureVisible()).toBe(true);
    expect(loaderShown()).toBe(false);
    expect(heldImage.isConnected).toBe(false);
  });

  it("reports failed and repaints JPEG on the frame alone", async () => {
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });

    expect(planeStates(stream).at(-1)).toEqual({
      kind: "videoPlaneState",
      hasBinaryPayload: false,
      negotiationId: 1,
      state: "failed",
      reason: "track-ended",
      detail: null,
    });
    expect(peers[0]?.closed).toBe(true);
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();

    // `started` is latched host-side and does not re-fire for a cast that has
    // already run once, so a resumed pump has to paint on the frame alone.
    act(() => {
      jpegFrame(8, [9, 9, 9]);
    });
    expect(screencastImage()).not.toBeNull();
    expect(loaderShown()).toBe(false);
  });

  it("snapshots the last decoded video frame into the dormant cache on plane fallback (ticket 13)", async () => {
    stubCanvasPrototype("data:image/jpeg;base64,DORMANT_SNAPSHOT");
    renderTile();
    paintJpeg(7, [1, 2, 3]);
    await offer(1, "video");
    const video = attachTrack(0);
    markDecodedSize(video, 640, 480);
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);

    const key = browserPeekFrameKey(peekNode);
    // The JPEG cache write already ran once (`paintJpeg` above); the video
    // snapshot below must overwrite it.
    const beforeFallback = getLastBrowserPeekFrame(key)?.src;

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });

    // B1 regression: the video plane's own state (and `videoActive`) has
    // already flipped to JPEG by the time this teardown runs - the same
    // commit that unmounts `<video>`. Only a snapshot taken from the value
    // as of the render being torn down, not the new one, lands here.
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(getLastBrowserPeekFrame(key)?.src).toBe(
      "data:image/jpeg;base64,DORMANT_SNAPSHOT",
    );
    expect(getLastBrowserPeekFrame(key)?.src).not.toBe(beforeFallback);
  });

  it("keeps a static decoded video frame live indefinitely", async () => {
    // Installed BEFORE the tile mounts: the 8s stale interval is created at
    // mount, and a real one would never fire under `advanceTimersByTime`.
    vi.useFakeTimers();
    renderTile();
    await offer(1, "video");
    emitLogicalViewport(9, 360, 640, 2);
    const video = attachTrack(0);
    markDecodedSize(video, 720, 1_280);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);

    // A healthy static page may not produce another frame callback after its
    // first picture. The capture remains live even while those pixels hold.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
    expect(planeStates(liveStream())).toHaveLength(1);
    expect(video.dataset.viewportWidth).toBe("360");
    expect(video.dataset.viewportHeight).toBe("640");
  });

  it("stays Live for a static video while host RTT probes continue", async () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    emitRttProbe(1);

    for (const probeId of [2, 3, 4, 5, 6, 7]) {
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      emitRttProbe(probeId);
      expect(paintedPictureVisible()).toBe(true);
      expect(screen.queryByText("Stale")).toBeNull();
      expect(screen.queryByText("Reconnecting")).toBeNull();
    }

    expect(screen.getByTestId("browser-screencast-video")).toBe(video);
    expect(video.className).not.toContain("opacity-0");
    expect(planeStates(stream)).toHaveLength(1);
    expect(peers[0]?.closed).toBe(false);
  });

  it("marks a silent video stream reconnecting without covering its picture", async () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    emitRttProbe(1);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Reconnecting")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByTestId("browser-screencast-video")).toBe(video);
    expect(video.className).not.toContain("opacity-0");
    expect(peers[0]?.closed).toBe(false);
    expect(planeStates(stream)).toEqual([
      {
        kind: "videoPlaneState",
        hasBinaryPayload: false,
        negotiationId: 1,
        state: "live",
        reason: null,
        detail: null,
      },
    ]);
  });

  it("keeps the reconnect marker through fresh frames until the host probe resumes", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    presentQueuedVideoFrame(callbacks, video, 40, undefined);
    emitRttProbe(1);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.queryByText("Reconnecting")).toBeNull();

    presentQueuedVideoFrame(callbacks, video, 15_100, undefined);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    emitRttProbe(2);

    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.getByTestId("browser-screencast-video")).toBe(video);
    expect(planeStates(stream)).toHaveLength(1);
    expect(peers[0]?.closed).toBe(false);
  });

  it("keeps the JPEG picture and reconnect marker until the host probe resumes", () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial JPEG");
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    emitRttProbe(1);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.queryByText("Reconnecting")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    fireEvent.load(initialImage);
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => {
      jpegFrame(2, [4, 5, 6]);
    });
    const renewedImage = screencastImage();
    if (renewedImage === null) throw new Error("expected the renewed JPEG");
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(paintedPictureVisible()).toBe(false);
    markImageComplete(renewedImage);
    fireEvent.load(renewedImage);

    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    emitRttProbe(2);

    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(renewedImage.hidden).toBe(false);
    expect(planeStates(stream)).toEqual([]);
  });

  it("falls back when a connected video track ends after presenting its picture", async () => {
    // Installed BEFORE the tile mounts: the 8s stale interval is created at
    // mount, and a real one would never fire under `advanceTimersByTime`.
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });

    // A definitive media failure restores JPEG; mere frame silence does not.
    expect(planeStates(stream).at(-1)).toEqual({
      kind: "videoPlaneState",
      hasBinaryPayload: false,
      negotiationId: 1,
      state: "failed",
      reason: "track-ended",
      detail: null,
    });
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("stays on JPEG when the host advertises video but never offers", () => {
    vi.useFakeTimers();
    renderTile();
    paintJpeg(7, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the JPEG plane");
    paintImage(image);
    const stream = liveStream();

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(peers).toEqual([]);
    expect(sentKinds(stream)).not.toContain("sdpAnswer");
    expect(planeStates(stream)).toEqual([]);
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    // Never offered means the cast never stopped: the JPEG plane keeps it.
    expect(screencastImage()).not.toBeNull();
    expect(loaderShown()).toBe(false);
  });

  it("aims no pointer input until the video plane has decoded a frame", async () => {
    renderTile();
    // Geometry without pixels: the frame size is known all the way through, so
    // the ONLY thing leaving a pointer unaimed below is the missing paint surface.
    emitStarted();
    await offer(1, "video");
    const button = armTile();
    giveSurfaceABox(button);

    // (a) The connecting loader: no plane at all, nothing to aim at.
    clickTile(button);
    expect(pointerFrames().map(pointerAim)).toEqual(UNAIMED_CLICK);

    // (b) The track arrived and the element is mounted, but it has decoded
    // nothing - it is a blank box over the same loader, not a surface.
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent(video, new Event("resize"));
    });
    clickTile(button);
    expect(pointerFrames().map(pointerAim)).toEqual([
      ...UNAIMED_CLICK,
      ...UNAIMED_CLICK,
    ]);

    // (c) The first decoded frame is the boundary: now there are pixels the
    // viewer can see, and a pointer means something.
    decodeFrame(video);
    clickTile(button);
    expect(pointerFrames().map(pointerAim)).toEqual([
      ...UNAIMED_CLICK,
      ...UNAIMED_CLICK,
      ["down", null, 9],
      ["up", null, 9],
    ]);
  });

  it("stamps a queued finger tap on the video plane with the epoch alone", async () => {
    renderTile();
    emitStarted();
    await offer(1, "video");
    const button = screencastControls();
    giveSurfaceABox(button);
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent(video, new Event("resize"));
    });
    decodeFrame(video);

    // The press asks for control, so the whole tap happens inside the arm
    // round trip and is replayed by `armed`.
    const init = {
      pointerId: 3,
      pointerType: "touch",
      clientX: 400,
      clientY: 300,
      button: 0,
      detail: 0,
    };
    fireEvent.pointerDown(button, { ...init, buttons: 1 });
    fireEvent.pointerUp(button, { ...init, buttons: 0 });
    act(() => {
      liveStream().emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    const tap = pointerFrames();
    expect(tap.map((frame) => frame.type)).toEqual(["down", "up"]);
    // A frame naming BOTH surfaces names no single one, and the host's
    // `inputCorrelation` maps it to nothing at all.
    expect(tap.map((frame) => frame.castSequence)).toEqual([null, null]);
    expect(tap.map((frame) => frame.viewportEpoch)).toEqual([9, 9]);
  });

  it("ignores a duplicate offer for the round already in flight", async () => {
    renderTile();
    await offer(2, "video");
    await offer(2, "video");

    expect(peers).toHaveLength(1);
  });

  it("does not condemn a live round while the window cannot see it", async () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    expect(planeStates(stream)).toHaveLength(1);

    // Occluded: frame presentation stops on a track that is still arriving and
    // still decoding, so the only liveness signal this side has goes quiet for
    // reasons that say nothing about the stream. Judging it here tears down a
    // healthy round and strands the viewer on a plane it must renegotiate.
    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(planeStates(stream)).toHaveLength(1);
    expect(screen.queryByText("Stale")).toBeNull();
    expect(paintedPictureVisible()).toBe(true);

    // Once observable again, a real track failure is still reported through
    // the peer's terminal event rather than inferred from a quiet picture.
    setVisibility("visible");
    expect(planeStates(stream)).toHaveLength(1);

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });
    expect(planeStates(stream).at(-1)).toEqual({
      kind: "videoPlaneState",
      hasBinaryPayload: false,
      negotiationId: 1,
      state: "failed",
      reason: "track-ended",
      detail: null,
    });
  });

  it("keeps an idle but healthy JPEG capture live without the idle or stale overlay", () => {
    vi.useFakeTimers();
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected JPEG image");
    markImageComplete(image);
    fireEvent.load(image);

    act(() => {
      vi.advanceTimersByTime(6_000);
      liveStream().emit({ kind: "stalled", hasBinaryPayload: false }, null);
      vi.advanceTimersByTime(60_000);
    });

    expect(screencastImage()).not.toBeNull();
    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Live idle")).toBeNull();
    expect(
      screen.queryByText("Page is live but idle between repaints."),
    ).toBeNull();
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("paints JPEG when capture returns to JPEG before the peer reports closed", async () => {
    renderTile();
    await offer(1, "video");
    attachTrack(0);

    // A host first-frame deadline can switch capture back to JPEG before a
    // peer close notification reaches the browser.
    emitCaptureMode("jpeg");
    paintJpeg(2, [4, 5, 6]);

    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(screencastImage()).not.toBeNull();
  });

  it("keeps the JPEG cover through initial and retry negotiation until host video mode", async () => {
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected initial JPEG image");
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const coverSrc = initialImage.src;

    // The host keeps JPEG capture on while the direct peer negotiates.
    await offer(1, null);
    const firstAttemptImage = screencastImage();
    expect
      .soft({
        imageSrc: firstAttemptImage?.src,
        imageHidden: firstAttemptImage?.hidden,
        connecting: loaderShown(),
      })
      .toEqual({
        imageSrc: coverSrc,
        imageHidden: false,
        connecting: false,
      });

    const button = armTile();
    giveSurfaceABox(button);
    giveSurfaceABox(initialImage);
    clickTile(button);
    expect(pointerFrames().map((frame) => frame.castSequence)).toEqual([1, 1]);

    attachTrack(0);
    act(() => {
      peers[0]?.handlers.onFailure("connection-failed");
    });
    // The host's JPEG-mode signal retires the failed peer before it sends the
    // TURN offer. The already-painted JPEG remains the viewer's surface.
    emitCaptureMode("jpeg");
    const failedAttemptImage = screencastImage();
    expect
      .soft({
        peerClosed: peers[0]?.closed,
        videoMounted: screen.queryByTestId("browser-screencast-video") !== null,
        imageSrc: failedAttemptImage?.src,
        imageHidden: failedAttemptImage?.hidden,
      })
      .toEqual({
        peerClosed: true,
        videoMounted: false,
        imageSrc: coverSrc,
        imageHidden: false,
      });

    await offer(2, null);
    const retryImage = screencastImage();
    expect
      .soft({
        peerCount: peers.length,
        answerCount: liveStream().sentFrames.filter(
          (frame) => frame.kind === "sdpAnswer",
        ).length,
        imageSrc: retryImage?.src,
        imageHidden: retryImage?.hidden,
        connecting: loaderShown(),
      })
      .toEqual({
        peerCount: 2,
        answerCount: 2,
        imageSrc: coverSrc,
        imageHidden: false,
        connecting: false,
      });

    const retryVideo = attachTrack(1);
    decodeFrame(retryVideo);
    expect
      .soft({
        liveReported: planeStates(liveStream()).at(-1)?.state,
        imageHidden: screencastImage()?.hidden,
        videoVisible: !retryVideo.className.includes("opacity-0"),
      })
      .toEqual({
        liveReported: "live",
        imageHidden: false,
        videoVisible: false,
      });

    // Only after the host confirms it has stopped JPEG does the decoded video
    // replace the cover. A later JPEG mode retires the peer synchronously and
    // reveals that same cover before any replacement JPEG frame arrives.
    emitCaptureMode("video");
    emitCaptureMode("jpeg");
    const fallbackImage = screencastImage();
    expect
      .soft({
        peerClosed: peers[1]?.closed,
        videoMounted: screen.queryByTestId("browser-screencast-video") !== null,
        imageSrc: fallbackImage?.src,
        imageHidden: fallbackImage?.hidden,
      })
      .toEqual({
        peerClosed: true,
        videoMounted: false,
        imageSrc: coverSrc,
        imageHidden: false,
      });
  });

  it("reattaches a parked video viewer after a network online edge", async () => {
    vi.useFakeTimers();
    renderTile();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    const client = hookState.streamClient;
    if (client === null) throw new Error("expected a stream client");
    const subscriptionsBeforeWake = client.sessions.length;

    emitCaptureMode("jpeg");
    paintJpeg(2, [4, 5, 6]);
    const image = screencastImage();
    if (image === null)
      throw new Error("expected JPEG after the video fallback");
    markImageComplete(image);
    fireEvent.load(image);

    act(() => {
      fireEvent(window, new Event("online"));
      vi.advanceTimersByTime(250);
    });

    expect(client.sessions.length).toBeGreaterThan(subscriptionsBeforeWake);
    expect(client.sessions[subscriptionsBeforeWake - 1]?.closed).toBe(true);
  });

  it("keeps an idle JPEG tile healthy across a hidden interval", () => {
    vi.useFakeTimers();
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected JPEG image");
    markImageComplete(image);
    fireEvent.load(image);

    // A resting page does not repaint while the tile is hidden. Its retained
    // picture stays healthy when it becomes visible again.
    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    setVisibility("visible");

    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("retires the old peer on a fresh reopen before JPEG-only frames arrive", async () => {
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    attachTrack(0);
    decodeFrame(screen.getByTestId("browser-screencast-video"));
    const peer = peers[0];

    act(() => {
      stream.emitStatus("reconnecting");
    });
    expect(peer.closed).toBe(true);

    act(() => {
      stream.emitStatus("open");
    });
    paintJpeg(2, [4, 5, 6]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the reopened JPEG frame");
    markImageComplete(image);
    fireEvent.load(image);

    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    expect(paintedPictureVisible()).toBe(true);

    // A host restart can reuse the same ID. It owns a fresh peer even if
    // an event from the retired peer is delivered after the new offer.
    await offer(1, "video");
    const replacement = attachTrack(1);
    act(() => {
      peer.handlers.onFailure("track-ended");
    });
    expect(peers[1].closed).toBe(false);
    decodeFrame(replacement);
    expect(paintedPictureVisible()).toBe(true);
  });

  it("plays live video in a tab opened while the link was down", async () => {
    renderTileOpenedWithLinkDown();
    const stream = liveStream();

    await offer(1, "video");
    decodeFrame(attachTrack(0));

    expect(
      stream.sentFrames.filter((frame) => frame.kind === "sdpAnswer"),
    ).toEqual([expect.objectContaining({ negotiationId: 1 })]);
    expect(planeStates(stream)).toEqual([
      expect.objectContaining({ negotiationId: 1, state: "live" }),
    ]);
  });

  it("tells the host that video failed in a tab opened while the link was down", async () => {
    renderTileOpenedWithLinkDown();
    const stream = liveStream();
    await offer(1, "video");

    act(() => {
      peers[0]?.handlers.onFailure("connection-failed");
    });

    expect(planeStates(stream)).toEqual([
      expect.objectContaining({
        negotiationId: 1,
        state: "failed",
        reason: "connection-failed",
      }),
    ]);
  });

  it("preserves the active peer across held and continued status", async () => {
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    attachTrack(0);
    decodeFrame(screen.getByTestId("browser-screencast-video"));
    const peer = peers[0];

    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
    });
    expect(peer.closed).toBe(false);

    act(() => {
      stream.emitContinuityStatus("open", "continued");
    });

    expect(peer.closed).toBe(false);
    expect(paintedPictureVisible()).toBe(true);
  });

  it("retries a decoded Live report dropped while held without resending its answer", async () => {
    renderTile();
    const stream = liveStream();
    const deliver = stream.sendClientFrame.bind(stream);
    let held = false;
    vi.spyOn(stream, "sendClientFrame").mockImplementation((frame, payload) => {
      if (held && frame.kind === "videoPlaneState" && frame.state === "live") {
        return;
      }
      deliver(frame, payload);
    });

    await offer(1, "video");
    const video = attachTrack(0);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "sdpAnswer"),
    ).toHaveLength(1);

    act(() => {
      held = true;
      stream.emitContinuityStatus("reconnecting", "held");
    });
    decodeFrame(video);
    expect(planeStates(stream)).toEqual([]);

    act(() => {
      held = false;
      stream.emitContinuityStatus("open", "continued");
    });

    expect(planeStates(stream)).toEqual([
      {
        kind: "videoPlaneState",
        hasBinaryPayload: false,
        negotiationId: 1,
        state: "live",
        reason: null,
        detail: null,
      },
    ]);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "sdpAnswer"),
    ).toHaveLength(1);
  });

  it("replays a late candidate from an answered restart after held signaling continues", async () => {
    renderTile();
    const stream = liveStream();
    const deliver = stream.sendClientFrame.bind(stream);
    const firstAnswerSent = Promise.withResolvers<void>();
    const restartAnswerSent = Promise.withResolvers<void>();
    let answerCount = 0;
    let held = false;
    let droppedCandidates = 0;
    vi.spyOn(stream, "sendClientFrame").mockImplementation((frame, payload) => {
      if (held && frame.kind === "iceCandidate") {
        droppedCandidates += 1;
        return;
      }
      deliver(frame, payload);
      if (frame.kind === "sdpAnswer") {
        answerCount += 1;
        if (answerCount === 1) firstAnswerSent.resolve();
        if (answerCount === 2) restartAnswerSent.resolve();
      }
    });

    await offer(1, "video");
    await firstAnswerSent.promise;
    const peer = peers.at(0);
    if (peer === undefined) throw new Error("expected the video peer");

    await act(async () => {
      stream.emit(
        {
          kind: "sdpOffer",
          hasBinaryPayload: false,
          negotiationId: 1,
          sdp: "restart-offer-1",
          iceServers: [],
        },
        null,
      );
      await restartAnswerSent.promise;
    });
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "sdpAnswer"),
    ).toHaveLength(2);

    act(() => {
      held = true;
      stream.emitContinuityStatus("reconnecting", "held");
      peer.handlers.onLocalIceCandidate({
        candidate: "candidate:viable-after-restart",
        sdpMid: "0",
        sdpMLineIndex: 0,
      });
    });
    expect(droppedCandidates).toBe(0);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "iceCandidate"),
    ).toEqual([]);

    act(() => {
      held = false;
      stream.emitContinuityStatus("open", "continued");
    });

    expect(
      stream.sentFrames.filter((frame) => frame.kind === "iceCandidate"),
    ).toEqual([
      {
        kind: "iceCandidate",
        hasBinaryPayload: false,
        negotiationId: 1,
        candidate: "candidate:viable-after-restart",
        sdpMid: "0",
        sdpMLineIndex: 0,
      },
    ]);
  });

  it("delivers a terminal video failure after held signaling continues without reviving the peer", async () => {
    renderTile();
    const stream = liveStream();
    const deliver = stream.sendClientFrame.bind(stream);
    let held = false;
    vi.spyOn(stream, "sendClientFrame").mockImplementation((frame, payload) => {
      if (
        held &&
        frame.kind === "videoPlaneState" &&
        frame.state === "failed"
      ) {
        return;
      }
      deliver(frame, payload);
    });

    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    expect(planeStates(stream)).toHaveLength(1);
    const peer = peers.at(0);
    if (peer === undefined) throw new Error("expected the video peer");

    act(() => {
      held = true;
      stream.emitContinuityStatus("reconnecting", "held");
      peer.handlers.onFailure("track-ended");
    });
    expect(peer.closed).toBe(true);
    expect(planeStates(stream)).toHaveLength(1);

    act(() => {
      held = false;
      stream.emitContinuityStatus("open", "continued");
    });

    expect(planeStates(stream).at(-1)).toEqual({
      kind: "videoPlaneState",
      hasBinaryPayload: false,
      negotiationId: 1,
      state: "failed",
      reason: "track-ended",
      detail: null,
    });
    expect(peer.closed).toBe(true);
    expect(peers).toHaveLength(1);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "sdpAnswer"),
    ).toHaveLength(1);
  });

  it("keeps a held reconnect marker through a fresh video frame until continuation", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    const source = video.srcObject;
    const firstFrame = callbacks.findLast((queued) => queued.source === source);
    if (firstFrame === undefined)
      throw new Error("expected the first video frame");
    presentQueuedVideoCallback(video, firstFrame, 50, undefined);
    expect(paintedPictureVisible()).toBe(true);

    // The transport's own five-second mask passes silently before it reports
    // a held connection, so the marker is due the moment it does.
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    const nextFrame = callbacks.findLast((queued) => queued.source === source);
    if (nextFrame === undefined || nextFrame === firstFrame) {
      throw new Error("expected the next video frame");
    }
    presentQueuedVideoCallback(video, nextFrame, 100, undefined);

    expect({
      picture: paintedPictureVisible(),
      stale: screen.queryByText("Stale") !== null,
      reconnecting: screen.queryByText("Reconnecting") !== null,
    }).toEqual({ picture: true, stale: false, reconnecting: true });

    act(() => {
      stream.emitContinuityStatus("open", "continued");
    });
    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Reconnecting")).toBeNull();

    act(() => {
      peers[0].handlers.onFailure("track-ended");
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it("keeps a held reconnect marker through a fresh JPEG until continuation", () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial JPEG");
    markImageComplete(initialImage);
    fireEvent.load(initialImage);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    paintJpeg(2, [4, 5, 6]);
    const freshImage = screencastImage();
    if (freshImage === null) throw new Error("expected the fresh JPEG");
    markImageComplete(freshImage);
    fireEvent.load(freshImage);

    expect({
      picture: paintedPictureVisible(),
      stale: screen.queryByText("Stale") !== null,
      reconnecting: screen.queryByText("Reconnecting") !== null,
    }).toEqual({ picture: true, stale: false, reconnecting: true });

    act(() => {
      stream.emitContinuityStatus("open", "continued");
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
  });

  it.each(["failed", "complete"] as const)(
    "keeps a %s stream terminal after held transport continues",
    (kind) => {
      renderTile();
      const stream = liveStream();
      paintJpeg(1, [1, 2, 3]);
      const image = screencastImage();
      if (image === null) throw new Error("expected the initial JPEG");
      markImageComplete(image);
      fireEvent.load(image);
      expect(paintedPictureVisible()).toBe(true);

      act(() => {
        stream.emitContinuityStatus("reconnecting", "held");
        stream.emit(
          kind === "failed"
            ? { kind, hasBinaryPayload: false, reason: "Capture failed" }
            : { kind, hasBinaryPayload: false },
          null,
        );
        stream.emitContinuityStatus("open", "continued");
      });

      expect(screen.queryByText("Live")).toBeNull();
      expect(
        screen.getByText(
          kind === "failed" ? "Couldn't show this tab." : "Screencast ended.",
        ),
      ).toBeTruthy();
    },
  );

  it("aims no input at an identical fallback JPEG until the image is showing", async () => {
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the JPEG cover");
    markImageComplete(image);
    fireEvent.load(image);

    await offer(1, "video");
    const video = attachTrack(0);
    giveSurfaceABox(video);
    markDecodedSize(video, 800, 600);
    act(() => {
      fireEvent.loadedMetadata(video);
    });
    decodeFrame(video);
    expect(image.hidden).toBe(true);

    const button = armTile();
    giveSurfaceABox(image);
    giveSurfaceABox(button);
    await act(async () => {
      emitCaptureMode("jpeg");
      jpegFrame(2, [1, 2, 3]);
      expect(image.hidden).toBe(true);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);
      await Promise.resolve();
    });

    expect(image.hidden).toBe(false);
    clickTile(button);
    expect(pointerFrames().map(pointerAim)).toEqual([
      ["down", 2, null],
      ["up", 2, null],
    ]);
  });

  it("keeps the last JPEG visible without a loader during a live video fallback", async () => {
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const cover = screencastImage();
    if (cover === null) throw new Error("expected the JPEG cover");
    markImageComplete(cover);
    fireEvent.load(cover);
    const coverSrc = cover.src;

    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);

    emitCaptureMode("jpeg");
    const fallback = screencastImage();
    expect({
      imageSrc: fallback?.src,
      imageHidden: fallback?.hidden,
      connecting: loaderShown(),
    }).toEqual({
      imageSrc: coverSrc,
      imageHidden: false,
      connecting: false,
    });

    paintJpeg(2, [4, 5, 6]);
    const freshImage = screencastImage();
    if (freshImage === null) throw new Error("expected the replacement JPEG");
    markImageComplete(freshImage);
    fireEvent.load(freshImage);

    expect(freshImage.src).not.toBe(coverSrc);
    expect(freshImage.hidden).toBe(false);
    expect(loaderShown()).toBe(false);
    expect(paintedPictureVisible()).toBe(true);
  });

  it("keeps the JPEG picture uncovered when video fallback coalesces while held", async () => {
    vi.useFakeTimers();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    paintJpeg(1, [1, 2, 3]);
    const cover = screencastImage();
    if (cover === null) throw new Error("expected the JPEG cover");
    markImageComplete(cover);
    fireEvent.load(cover);

    await offer(1, "video");
    const video = attachTrack(0);
    presentQueuedVideoFrame(callbacks, video, 40, undefined);
    expect(paintedPictureVisible()).toBe(true);

    emitRttProbe(1);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    emitRttProbe(2);
    expect(screen.queryByText("Reconnecting")).toBeNull();

    const decoded = callbacks.findLast(
      (queued) => queued.source === video.srcObject,
    );
    if (decoded === undefined)
      throw new Error("expected a queued decoded frame");
    act(() => {
      liveStream().emitContinuityStatus("reconnecting", "held");
      liveStream().emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      decoded.callback(15_100, TEST_VIDEO_FRAME_METADATA);
      decodedVideoSources.set(video, decoded.source);
      liveStream().emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "jpeg" },
        null,
      );
      liveStream().emitContinuityStatus("open", "continued");
    });

    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(screen.queryByText("Live")).toBeNull();
    expect(screencastImage()?.hidden).toBe(false);

    paintJpeg(2, [4, 5, 6]);
    const renewedImage = screencastImage();
    if (renewedImage === null) throw new Error("expected the renewed JPEG");
    markImageComplete(renewedImage);
    fireEvent.load(renewedImage);

    expect(paintedPictureVisible()).toBe(true);
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("retains the JPEG picture through a capture switch while held", () => {
    renderTile();
    const stream = liveStream();
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial JPEG frame");
    markImageComplete(image);
    fireEvent.load(image);
    expect(paintedPictureVisible()).toBe(true);

    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emitContinuityStatus("open", "continued");
    });

    expect(screen.getByAltText("Browser screencast")).toBe(image);
    expect(image.hidden).toBe(false);
    expect(screen.queryByText("Stale")).toBeNull();
  });

  it("gives a round a full window of observable time after the window returns", async () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    // A round whose channels opened but whose media never flows: only the
    // first-frame deadline bounds it once both input channels prove a
    // connected path, and it is fed by frame presentation.
    attachTrack(0);
    openInputChannels(0);

    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(29_000);
    });
    expect(planeStates(stream)).toEqual([]);

    // Back on screen almost two windows in. Restarting the clock blind while
    // hidden would leave one about to expire, condemning the round seconds
    // after the viewer could first have seen anything - on a first-attempt
    // round that is a bare loader, with the JPEG cast stopped underneath.
    setVisibility("visible");
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(planeStates(stream)).toEqual([]);

    // The window is measured from the return, and a round that still has not
    // painted by the end of it is still judged.
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(planeStates(stream).at(-1)).toEqual({
      kind: "videoPlaneState",
      hasBinaryPayload: false,
      negotiationId: 1,
      state: "failed",
      reason: "no-first-frame",
      detail: null,
    });
  });

  it.each([
    ["a wheel, queued for the grant", wheelTile, false],
    ["a wheel, on an armed tile", wheelTile, true],
    ["a swipe, queued for the grant", swipeTile, false],
    ["a swipe, on an armed tile", swipeTile, true],
  ] as const)(
    "takes control with %s before the video paints, though the lossy channel loses it",
    async (_name, scroll, armed) => {
      vi.useFakeTimers();
      renderTile();
      await offer(1, "video");
      openInputChannels(0);
      const button = screencastControls();
      if (armed) armTile();

      scroll(button);
      if (!armed) armTile();
      act(() => {
        vi.advanceTimersByTime(50);
      });

      // The stream carries a copy of what goes reliably, and nothing else does.
      expect(pointerFrames()).toMatchObject([UNAIMED_WHEEL]);
    },
  );

  it("keeps JPEG input held through a visible paint until signaling continues", async () => {
    vi.useFakeTimers();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    markDecodedSize(video, 800, 600);
    decodeFrame(video);
    const button = armTile();
    giveSurfaceABox(button);

    act(() => {
      peers[0]?.handlers.onFailure("track-ended");
    });
    act(() => {
      stream.emitContinuityStatus("reconnecting", "held");
    });
    expect(screen.queryByTestId("browser-screencast-video")).toBeNull();
    setVisibility("hidden");
    emitCaptureMode("jpeg");
    paintJpeg(37, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the JPEG plane to paint");
    giveSurfaceABox(image);
    markImageComplete(image);

    const pointerFrameCountAtHold = pointerFrames().length;
    clickTile(button);
    expect(pointerFrames().slice(pointerFrameCountAtHold)).toEqual([]);

    Object.defineProperties(image, {
      currentSrc: { configurable: true, value: image.src },
      naturalWidth: { configurable: true, value: 800 },
    });
    setVisibility("visible");
    fireEvent.load(image);
    expect(paintedPictureVisible()).toBe(true);
    clickTile(button);
    expect(pointerFrames().slice(pointerFrameCountAtHold)).toEqual([]);

    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(pointerFrames().slice(pointerFrameCountAtHold)).toEqual([]);
    clickTile(button);
    expect(
      pointerFrames().slice(pointerFrameCountAtHold).map(pointerAim),
    ).toEqual([
      ["down", 37, null],
      ["up", 37, null],
    ]);
  });

  describe("input routing", () => {
    // What a person can do. "all": page input and the toolbar. "nav": the
    // toolbar only, since navigation needs no picture coordinates. "none".
    // Columns: open mux with both channels, open mux without them, held mux
    // with both channels, held mux without them.
    const TABLE = [
      ["decoded video", "none", "all", "all", "none", "none"],
      ["decoded video", "hover pre-arm", "all", "all", "all", "none"],
      ["decoded video", "engaged", "all", "all", "all", "none"],
      ["valid cover", "none", "all", "all", "none", "none"],
      ["valid cover", "hover pre-arm", "all", "all", "all", "none"],
      ["valid cover", "engaged", "all", "all", "all", "none"],
      ["same-epoch pushState", "none", "all", "all", "none", "none"],
      ["same-epoch pushState", "hover pre-arm", "all", "all", "all", "none"],
      ["same-epoch pushState", "engaged", "all", "all", "all", "none"],
      ["stale cover", "none", "nav", "nav", "none", "none"],
      ["stale cover", "hover pre-arm", "nav", "nav", "nav", "none"],
      ["stale cover", "engaged", "nav", "nav", "nav", "none"],
      ["fallback before JPEG paint", "none", "nav", "nav", "none", "none"],
      [
        "fallback before JPEG paint",
        "hover pre-arm",
        "nav",
        "nav",
        "none",
        "none",
      ],
      ["fallback before JPEG paint", "engaged", "nav", "nav", "none", "none"],
    ] as const;
    type Picture = (typeof TABLE)[number][0];
    const ROWS = TABLE.flatMap(
      ([picture, grant, openBoth, openMissing, heldBoth, heldMissing]) => [
        { picture, grant, mux: "open", channels: "open", outcome: openBoth },
        {
          picture,
          grant,
          mux: "open",
          channels: "missing",
          outcome: openMissing,
        },
        { picture, grant, mux: "held", channels: "open", outcome: heldBoth },
        {
          picture,
          grant,
          mux: "held",
          channels: "missing",
          outcome: heldMissing,
        },
      ],
    );

    function emitNav(url: string, loading: boolean): void {
      act(() => {
        liveStream().emit(
          {
            kind: "navState",
            hasBinaryPayload: false,
            url,
            canGoBack: true,
            canGoForward: false,
            loading,
          },
          null,
        );
      });
    }

    function decodeCurrentVideo(): void {
      const video = attachTrack(0);
      giveSurfaceABox(video);
      markDecodedSize(video, 800, 600);
      act(() => {
        fireEvent.loadedMetadata(video);
      });
      decodeFrame(video);
    }

    /** A video-mode session showing `picture`, with the surface boxed to 800x600. */
    async function mountSession(picture: Picture): Promise<HTMLElement> {
      renderTile();
      if (picture !== "valid cover" && picture !== "stale cover") {
        await offer(1, "video");
        decodeCurrentVideo();
      } else {
        paintJpeg(7, [1, 2, 3]);
        const cover = screencastImage();
        if (cover === null) throw new Error("expected the JPEG cover");
        paintImage(cover);
        await offer(1, "video");
        giveSurfaceABox(cover);
      }
      emitNav("http://localhost:3000/a", false);
      const button = screencastControls();
      giveSurfaceABox(button);
      return button;
    }

    /** The page navigates, and the host publishes the next document's epoch. */
    function navigateToEpoch10(): void {
      emitNav("http://localhost:3000/b", true);
      emitNav("http://localhost:3000/b", false);
      act(() => {
        liveStream().emit(
          { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 10 },
          null,
        );
      });
    }

    function grantClaim(kind: "preArm" | "arm"): void {
      const armEpoch = liveStream().sentFrames.findLast(
        (frame) => frame.kind === kind,
      )?.armEpoch;
      if (typeof armEpoch !== "number")
        throw new Error("expected a control request");
      act(() => {
        liveStream().emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch },
          null,
        );
      });
    }

    /** What happens to the picture after the grant and the hold. */
    function disturb(picture: Picture): void {
      if (picture === "stale cover") navigateToEpoch10();
      else if (picture === "same-epoch pushState")
        emitNav("http://localhost:3000/a#section", false);
      else if (picture === "fallback before JPEG paint")
        emitCaptureMode("jpeg");
    }

    /** The first picture that can be verified against the new target. */
    function presentNewPicture(picture: Picture): {
      readonly castSequence: number | null;
      readonly viewportEpoch: number | null;
    } {
      if (picture === "stale cover") {
        decodeCurrentVideo();
        return { castSequence: null, viewportEpoch: 10 };
      }
      const image = screencastImage();
      if (image === null) throw new Error("expected the fallback JPEG");
      giveSurfaceABox(image);
      paintImage(image);
      return { castSequence: 8, viewportEpoch: null };
    }

    function holdMux(): void {
      act(() => {
        liveStream().emitContinuityStatus("reconnecting", "held");
      });
    }

    function advance(ms: number): void {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    }

    function goBackFrames(): Array<Record<string, unknown>> {
      return liveStream().sentFrames.filter((frame) => frame.kind === "goBack");
    }

    function checkMarkerTiming({
      mux,
      picture,
      outcome,
    }: (typeof ROWS)[number]): void {
      // Neither a fresh probe nor an acknowledged JPEG restores a click
      // target until the replacement image is displayed.
      const marker = (): HTMLElement | null =>
        screen.queryByText("Reconnecting");
      advance(2_000);
      if (mux === "open") emitRttProbe(1);
      if (picture === "fallback before JPEG paint") {
        act(() => jpegFrame(8, [4, 5, 6]));
        expect(liveStream().sentFrames).toContainEqual(
          expect.objectContaining({ kind: "ack", sequence: 8 }),
        );
      }
      advance(2_999);
      if (outcome !== "none") expect(marker()).toBeNull();
      advance(1);
      expect(marker() !== null).toBe(outcome !== "all");
      advance(5_000);
      if (mux === "open") emitRttProbe(2);
      expect(marker() !== null).toBe(outcome !== "all");
    }

    it.each(ROWS)(
      "$picture, grant $grant, mux $mux, channels $channels: $outcome",
      async (row) => {
        const { picture, grant, mux, channels, outcome } = row;
        vi.useFakeTimers();
        const page = outcome === "all";
        const nav = outcome !== "none";
        const button = await mountSession(picture);
        const peer = channels === "open" ? openInputChannelPair(0) : null;
        let granted = grant !== "none";
        if (grant === "hover pre-arm") {
          fireEvent.pointerEnter(button);
          grantClaim("preArm");
        }
        if (grant === "engaged") armTile();
        if (mux === "held") {
          holdMux();
          // Time already spent on a held mux with a working peer is not loss
          // of the page, so it never counts toward the marker.
          advance(3_000);
        }
        disturb(picture);
        const asksForGrant = (): boolean =>
          liveStream().sentFrames.some((frame) => frame.kind === "arm");
        // The grant arrives after the first action that asked for it.
        const answerAsk = (): void => {
          if (granted || !asksForGrant()) return;
          grantClaim("arm");
          granted = true;
        };

        const ime = screen.getByRole("textbox", { name: "Browser IME input" });
        const back = screen.getByRole("button", { name: "Back" });
        expect(button.getAttribute("aria-disabled") === "true").toBe(!page);
        expect(ime.getAttribute("aria-disabled") === "true").toBe(!page);
        expect(back).toHaveProperty("disabled", !nav);

        clickTile(button);
        if (!page) wheelTile(button);
        if (!page && !granted) expect(asksForGrant()).toBe(false);
        answerAsk();
        if (peer !== null)
          expect(peer.reliable.sends).toEqual(
            pointerFrames().map((frame) => JSON.stringify(frame)),
          );
        const target = {
          viewportEpoch: 9,
          castSequence: null,
          normalizedX: 0.5,
          normalizedY: 0.5,
        };
        expect(pointerFrames()).toMatchObject(
          page
            ? [
                { type: "down", ...target },
                { type: "up", ...target },
              ]
            : [],
        );

        checkMarkerTiming(row);

        // A mux-only action ends the channels' lead until the mux catches up,
        // so on a held mux it comes last.
        const pressBack = (): void => {
          fireEvent.click(back);
          answerAsk();
          expect(goBackFrames()).toMatchObject(nav ? [{ kind: "goBack" }] : []);
          if (!nav && !granted) expect(asksForGrant()).toBe(false);
        };
        if (mux === "open") pressBack();

        if (!page && nav) {
          const presented = presentNewPicture(picture);
          expect(button.getAttribute("aria-disabled")).not.toBe("true");
          expect(screen.queryByText("Reconnecting")).toBeNull();
          clickTile(button);
          answerAsk();
          expect(pointerFrames()).toMatchObject([
            {
              type: "down",
              ...presented,
              normalizedX: 0.5,
              normalizedY: 0.5,
            },
            { type: "up", ...presented },
          ]);
        }
        if (mux === "held") pressBack();
      },
    );

    it.each([
      { order: "Back before the hold", recovery: "a covering ack" },
      { order: "Back before the hold", recovery: "a live mux" },
      { order: "Back during the hold", recovery: "a covering ack" },
      { order: "Back during the hold", recovery: "a live mux" },
    ])(
      "$order stops page input behind it and times the marker from the demotion, then $recovery restores it",
      async ({ order, recovery }) => {
        vi.useFakeTimers();
        const button = await mountSession("decoded video");
        const { reliable } = openInputChannelPair(0);
        armTile();
        const back = screen.getByRole("button", { name: "Back" });
        if (order === "Back before the hold") {
          fireEvent.click(back);
          holdMux();
        } else {
          holdMux();
          advance(3_000);
          fireEvent.click(back);
        }
        const sent = goBackFrames().at(0);
        if (typeof sent?.seq !== "number" || typeof sent.armEpoch !== "number")
          throw new Error("expected a sequenced Back");
        const { armEpoch, seq } = sent;
        expect(goBackFrames()).toHaveLength(1);

        expect(button.getAttribute("aria-disabled")).toBe("true");
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        advance(4_999);
        expect(screen.queryByText("Reconnecting")).toBeNull();
        advance(1);
        expect(screen.getByText("Reconnecting")).toBeTruthy();

        act(() => {
          if (recovery === "a covering ack") {
            liveStream().emit(
              {
                kind: "inputAck",
                hasBinaryPayload: false,
                armEpoch,
                lastSeq: seq,
              },
              null,
            );
          } else {
            liveStream().emitContinuityStatus("open", "continued");
          }
        });

        expect(screen.queryByText("Reconnecting")).toBeNull();
        expect(button.getAttribute("aria-disabled")).not.toBe("true");
        const beforeClick = reliable.sends.length;
        clickTile(button);
        expect(pointerFrames()).toMatchObject([
          { type: "down", viewportEpoch: 9, castSequence: null },
          { type: "up", viewportEpoch: 9, castSequence: null },
        ]);
        // A continuation opens the mux but cannot lift its ordering barrier.
        expect(reliable.sends.slice(beforeClick)).toEqual(
          recovery === "a covering ack"
            ? pointerFrames().map((frame) => JSON.stringify(frame))
            : [],
        );
      },
    );

    it("counts only the part of a transport mask without working channels", async () => {
      vi.useFakeTimers();
      await mountSession("valid cover");
      const { reliable } = openInputChannelPair(0);
      armTile();
      advance(3_000);
      reliable.setOpen(false);
      advance(2_000);
      holdMux();
      advance(2_999);
      expect(screen.queryByText("Reconnecting")).toBeNull();
      advance(1);
      expect(screen.getByText("Reconnecting")).toBeTruthy();
    });

    it("counts five seconds from each loss of control while signalling is held, and starts again after the channels return", async () => {
      vi.useFakeTimers();
      await mountSession("decoded video");
      const { lossy } = openInputChannelPair(0);
      armTile();
      holdMux();
      const marker = (): HTMLElement | null =>
        screen.queryByText("Reconnecting");

      // Working channels are control: a held mux alone shows nothing.
      advance(5_000);
      expect(marker()).toBeNull();

      lossy.setOpen(false);
      expect(marker()).toBeNull();
      advance(4_999);
      expect(marker()).toBeNull();
      advance(1);
      expect(marker()).not.toBeNull();

      lossy.setOpen(true);
      expect(marker()).toBeNull();

      // Two short losses in the same hold never add up to one.
      lossy.setOpen(false);
      advance(3_000);
      lossy.setOpen(true);
      lossy.setOpen(false);
      advance(3_000);
      expect(marker()).toBeNull();
      advance(2_000);
      expect(marker()).not.toBeNull();
    });
  });

  describe("the host's mark of each page's first picture", () => {
    function marksAskedFor(): Array<Record<string, unknown>> {
      return liveStream().sentFrames.filter(
        (frame) => frame.kind === "videoMarkNeeded",
      );
    }

    /** A picture the element draws now; `undefined` where it has no timestamp. */
    function draw(
      video: HTMLVideoElement,
      callbacks: readonly QueuedVideoFrame[],
      presentedFrames: number,
      rtpTimestamp: number | undefined,
    ): void {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      presentWith(video, callbacks, {
        presentedFrames,
        presentationTime: performance.now(),
        ...(rtpTimestamp === undefined ? {} : { rtpTimestamp }),
      });
    }

    /** The video element at epoch 9, its stream attached and nothing decoded. */
    async function attachedAtEpochNine(): Promise<{
      readonly video: HTMLVideoElement;
      readonly callbacks: readonly QueuedVideoFrame[];
    }> {
      vi.useFakeTimers();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      return { video, callbacks };
    }

    /** Epoch 9's named picture, number 1, on screen and input armed. */
    async function showingPage(): Promise<{
      readonly video: HTMLVideoElement;
      readonly callbacks: readonly QueuedVideoFrame[];
      readonly button: HTMLElement;
    }> {
      const { video, callbacks } = await attachedAtEpochNine();
      emitVideoMark(9, 1_000);
      draw(video, callbacks, 1, 1_000);
      expect(loaderShown()).toBe(false);
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      return { video, callbacks, button };
    }

    function expectTapAt(button: HTMLElement, viewportEpoch: number): void {
      clickTile(button);
      expect(pointerFrames().slice(-2)).toMatchObject([
        { type: "down", viewportEpoch },
        { type: "up", viewportEpoch },
      ]);
    }

    it("keeps live same-size video visible while repeated epochs gate input until an unstamped mark", async () => {
      const { video, callbacks } = await attachedAtEpochNine();
      paintJpeg(1, [1, 2, 3]);
      const jpeg = screencastImage();
      if (jpeg === null) throw new Error("expected the JPEG fallback");
      paintImage(jpeg);
      emitVideoMark(9, 1_000);
      draw(video, callbacks, 1, 1_000);
      expect(jpeg.hidden).toBe(true);
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);

      emitLogicalViewport(10, 360, 640, 2);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      expect(loaderShown()).toBe(false);
      emitVideoMark(10, 2_000);
      draw(video, callbacks, 50, 1_999);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);
      draw(video, callbacks, 51, 2_000);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);

      emitLogicalViewport(11, 360, 640, 2);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      draw(video, callbacks, 52, undefined);
      clickTile(button);
      expect(pointerFrames().slice(-2)).toMatchObject([
        { type: "down", viewportEpoch: 10 },
        { type: "up", viewportEpoch: 10 },
      ]);

      emitVideoMark(11, null);
      draw(video, callbacks, 53, undefined);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      expect(loaderShown()).toBe(false);
      const beforeUnstampedEpochElevenTap = pointerFrames().length;
      expectTapAt(button, 11);
      expect(pointerFrames()).toHaveLength(beforeUnstampedEpochElevenTap + 2);

      emitLogicalViewport(12, 360, 640, 2);
      const beforeEpochTwelveTap = pointerFrames().length;
      clickTile(button);
      expect(pointerFrames()).toHaveLength(beforeEpochTwelveTap);
      emitLogicalViewport(12, 640, 360, 2);
      markDecodedSize(video, 1_280, 720);
      act(() => {
        fireEvent(video, new Event("resize"));
      });
      expect(video.className).toContain("opacity-0");
      expect(jpeg.hidden).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toHaveLength(beforeEpochTwelveTap);
      emitVideoMark(12, 4_000);
      draw(video, callbacks, 55, 4_000);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      expect(loaderShown()).toBe(false);
      expectTapAt(button, 12);

      emitVideoMark(13, 5_000);
      draw(video, callbacks, 56, 5_000);
      emitLogicalViewport(13, 640, 360, 2);
      expect(video.className).not.toContain("opacity-0");
      expect(jpeg.hidden).toBe(true);
      expect(loaderShown()).toBe(false);
      expectTapAt(button, 13);
    });

    it("takes the named picture already on screen without covering live same-size video", async () => {
      const { video, callbacks, button } = await showingPage();
      emitLogicalViewport(10, 360, 640, 2);
      draw(video, callbacks, 2, 2_000);
      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);

      emitVideoMark(10, 2_000);

      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);
    });

    it("takes the named picture drawn before its epoch, over the page it replaces", async () => {
      const { video, callbacks, button } = await showingPage();
      emitVideoMark(10, 2_000);
      draw(video, callbacks, 2, 2_000);

      emitLogicalViewport(10, 360, 640, 2);

      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);
    });

    it("takes a named picture drawn before its same-size epoch without covering video", async () => {
      const { video, callbacks, button } = await showingPage();
      emitLogicalViewport(10, 360, 640, 2);
      emitVideoMark(11, 3_000);
      draw(video, callbacks, 2, 3_000);
      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);

      emitLogicalViewport(11, 360, 640, 2);

      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      expectTapAt(button, 11);
    });

    it("stays open for later pictures of an epoch once the named one was shown", async () => {
      const { video, callbacks, button } = await showingPage();
      emitLogicalViewport(10, 360, 640, 2);
      emitVideoMark(10, 2_000);
      draw(video, callbacks, 2, 2_000);

      // Answered again, naming a newer picture than the next one on screen.
      emitVideoMark(10, 9_000);
      draw(video, callbacks, 3, 2_500);

      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);
    });

    it.each(["before", "after"] as const)(
      "goes by the counters on a mark without a timestamp that arrives %s the picture",
      async (order) => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);

        if (order === "before") emitVideoMark(10, null);
        draw(video, callbacks, 2, 50);
        if (order === "after") emitVideoMark(10, null);

        expect(loaderShown()).toBe(false);
        expectTapAt(button, 10);
      },
    );

    it("goes by the counters on an engine that gives pictures no timestamp", async () => {
      const { video, callbacks } = await attachedAtEpochNine();

      draw(video, callbacks, 1, undefined);
      expect(loaderShown()).toBe(false);
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);
      emitLogicalViewport(10, 360, 640, 2);
      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);
      draw(video, callbacks, 2, undefined);

      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);
    });

    it("leaves an open page uncovered over one picture without a timestamp", async () => {
      const { video, callbacks } = await showingPage();

      draw(video, callbacks, 2, undefined);

      expect(loaderShown()).toBe(false);
      expect(video.className).not.toContain("opacity-0");
    });

    it("does not open a page on one picture without a timestamp", async () => {
      const { video, callbacks, button } = await showingPage();
      emitLogicalViewport(10, 360, 640, 2);
      emitVideoMark(10, 2_000);

      draw(video, callbacks, 9, undefined);
      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);

      draw(video, callbacks, 10, 2_000);
      expect(loaderShown()).toBe(false);
    });

    it("reports the first picture a hidden document decodes, and covers an old one once visible", async () => {
      const { video, callbacks } = await attachedAtEpochNine();
      emitVideoMark(9, 2_000);
      setVisibility("hidden");

      act(() => {
        fireEvent.loadedData(video);
      });
      expect(planeStates(liveStream()).at(-1)).toMatchObject({ state: "live" });
      expect(video.className).not.toContain("opacity-0");

      setVisibility("visible");
      draw(video, callbacks, 1, 1_000);
      expect(loaderShown()).toBe(true);
      draw(video, callbacks, 2, 2_000);
      expect(loaderShown()).toBe(false);
    });

    it("asks for the mark on becoming visible, and only while covered", async () => {
      const { video, callbacks } = await showingPage();
      setVisibility("hidden");
      setVisibility("visible");
      expect(marksAskedFor()).toEqual([]);

      emitLogicalViewport(10, 360, 640, 2);
      setVisibility("hidden");
      expect(marksAskedFor()).toEqual([]);
      setVisibility("visible");

      expect(marksAskedFor()).toEqual([
        {
          kind: "videoMarkNeeded",
          hasBinaryPayload: false,
          epoch: 10,
          negotiationId: 1,
        },
      ]);
      emitVideoMark(10, 2_000);
      draw(video, callbacks, 2, 2_000);
      setVisibility("visible");
      expect(marksAskedFor()).toHaveLength(1);
    });

    it("asks for the mark when held signaling continues, and only while covered", async () => {
      await showingPage();
      const interrupt = (): void => {
        act(() => {
          liveStream().emitContinuityStatus("reconnecting", "held");
          liveStream().emitContinuityStatus("open", "continued");
        });
      };
      interrupt();
      expect(marksAskedFor()).toEqual([]);
      emitLogicalViewport(10, 360, 640, 2);

      interrupt();

      expect(marksAskedFor()).toMatchObject([{ epoch: 10, negotiationId: 1 }]);
    });

    it("counts on an engine without picture callbacks, and asks for no mark", async () => {
      renderTile();
      await offer(1, "video");
      emitLogicalViewport(9, 360, 640, 2);
      const video = attachTrack(0);
      markDecodedSize(video, 720, 1280);
      decodeFrame(video);
      expect(loaderShown()).toBe(false);
      const button = armTile();
      giveSurfaceABox(button);
      giveSurfaceABox(video);

      emitLogicalViewport(10, 360, 640, 2);
      expect(video.className).not.toContain("opacity-0");
      expect(loaderShown()).toBe(false);
      clickTile(button);
      expect(pointerFrames()).toEqual([]);
      setVisibility("hidden");
      setVisibility("visible");
      act(() => {
        liveStream().emitContinuityStatus("reconnecting", "held");
        liveStream().emitContinuityStatus("open", "continued");
      });
      expect(marksAskedFor()).toEqual([]);
      decodeFrame(video);

      expect(loaderShown()).toBe(false);
      expectTapAt(button, 10);
    });

    it("forgets a mark with the transport, though the epoch and round numbers return", async () => {
      const { callbacks } = await showingPage();
      emitVideoMark(10, 2_000);
      act(() => {
        liveStream().emitStatus("reconnecting");
      });
      act(() => {
        liveStream().emitStatus("open");
      });
      emitCaptureMode("video");
      emitLogicalViewport(10, 360, 640, 2);
      await sendOffer(1);
      const video = attachTrack(1);
      markDecodedSize(video, 720, 1280);

      // Past the old transport's mark, which says nothing of this one's clock.
      draw(video, callbacks, 1, 5_000);
      expect(video.className).toContain("opacity-0");

      emitVideoMark(10, 6_000);
      draw(video, callbacks, 2, 6_000);
      expect(video.className).not.toContain("opacity-0");
    });

    it("asks a host below 2.12 for no mark", async () => {
      serveWithoutPageMarks();
      const { video, callbacks } = await attachedAtEpochNine();
      draw(video, callbacks, 1, 1_000);
      emitLogicalViewport(10, 360, 640, 2);
      expect(loaderShown()).toBe(true);

      setVisibility("hidden");
      setVisibility("visible");
      act(() => {
        liveStream().emitContinuityStatus("reconnecting", "held");
        liveStream().emitContinuityStatus("open", "continued");
      });

      expect(marksAskedFor()).toEqual([]);
    });

    describe("when the mark does not help", () => {
      /** Epoch 9's first picture on screen, on a host that sent no mark. */
      async function showingUnnamedPicture(): Promise<{
        readonly video: HTMLVideoElement;
        readonly callbacks: readonly QueuedVideoFrame[];
        readonly button: HTMLElement;
      }> {
        const { video, callbacks } = await attachedAtEpochNine();
        draw(video, callbacks, 1, 1_000);
        const button = armTile();
        giveSurfaceABox(button);
        giveSurfaceABox(video);
        return { video, callbacks, button };
      }

      function pass(ms: number): void {
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      }

      /** Covered until `ms` from now, and open from then on. */
      function expectOpensAfter(ms: number): void {
        pass(ms - 1);
        expect(loaderShown()).toBe(true);
        pass(1);
        expect(loaderShown()).toBe(false);
      }

      function expectInputOpensAfter(ms: number, button: HTMLElement): void {
        pass(ms - 1);
        expect(loaderShown()).toBe(false);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        pass(1);
        expect(loaderShown()).toBe(false);
      }

      it("opens the first page of a host that sends no mark", async () => {
        const { button } = await showingUnnamedPicture();

        expectOpensAfter(MARK_SILENCE_MS);

        expectTapAt(button, 9);
      });

      it("opens a still page on the one new picture it has", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        const announcedAt = performance.now();
        draw(video, callbacks, 2, 2_000);

        expectInputOpensAfter(
          MARK_SILENCE_MS - (performance.now() - announcedAt),
          button,
        );

        expectTapAt(button, 10);
      });

      it("keeps a picture from before the epoch covered, until the next one", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);

        pass(MARK_SILENCE_MS);
        expect(loaderShown()).toBe(false);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);

        draw(video, callbacks, 2, 2_000);
        expect(loaderShown()).toBe(false);
        expectTapAt(button, 10);
      });

      it("gives a mark no picture reaches the longer limit", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        const announcedAt = performance.now();
        emitVideoMark(10, 9_000);
        draw(video, callbacks, 2, 2_000);

        expectInputOpensAfter(
          MARK_COVER_MS - (performance.now() - announcedAt),
          button,
        );

        expectTapAt(button, 10);
      });

      it("waits past the shorter limit for the picture of a mark that came", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        draw(video, callbacks, 2, 1_500);
        pass(MARK_SILENCE_MS / 2);
        emitVideoMark(10, 2_000);

        pass(MARK_SILENCE_MS / 2 + 400);
        expect(loaderShown()).toBe(false);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);

        draw(video, callbacks, 3, 2_000);
        expect(loaderShown()).toBe(false);
        expectTapAt(button, 10);
      });

      it("runs one limit through a series of epochs", async () => {
        const { video, callbacks, button } = await showingPage();
        const announcedAt = performance.now();
        for (const epoch of [10, 11, 12, 13]) {
          emitLogicalViewport(epoch, 360, 640, 2);
          if (epoch < 13) pass(MARK_SILENCE_MS / 4);
        }
        draw(video, callbacks, 2, 2_000);

        expectInputOpensAfter(
          MARK_SILENCE_MS - (performance.now() - announcedAt),
          button,
        );

        expectTapAt(button, 13);
      });

      it("waits no second time in a round without any mark", async () => {
        const { video, callbacks, button } = await showingUnnamedPicture();
        pass(MARK_SILENCE_MS);
        expect(loaderShown()).toBe(false);

        emitLogicalViewport(10, 360, 640, 2);
        expect(video.className).not.toContain("opacity-0");
        expect(loaderShown()).toBe(false);
        draw(video, callbacks, 2, 2_000);

        expect(loaderShown()).toBe(false);
        expectTapAt(button, 10);
      });

      it.each([
        { answer: "a mark", rtpTimestamp: 1_000 },
        { answer: "a mark without a timestamp", rtpTimestamp: null },
      ])(
        "waits for the next epoch's mark once the host sent $answer after all",
        async ({ rtpTimestamp }) => {
          const { video, callbacks, button } = await showingUnnamedPicture();
          pass(MARK_SILENCE_MS);
          emitVideoMark(9, rtpTimestamp);

          emitLogicalViewport(10, 360, 640, 2);
          draw(video, callbacks, 2, 1_500);
          expect(loaderShown()).toBe(false);
          clickTile(button);
          expect(pointerFrames()).toEqual([]);
          emitVideoMark(10, 2_000);
          expect(loaderShown()).toBe(false);
          draw(video, callbacks, 3, 2_000);

          expect(loaderShown()).toBe(false);
        },
      );

      it("stays open when the mark it gave up on arrives", async () => {
        const { video, callbacks, button } = await showingUnnamedPicture();
        pass(MARK_SILENCE_MS);

        emitVideoMark(9, 9_000);
        expect(loaderShown()).toBe(false);
        draw(video, callbacks, 2, 1_500);

        expect(loaderShown()).toBe(false);
        expectTapAt(button, 9);
      });

      it("keeps the next page's old picture covered after giving up on a slow one", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        pass(MARK_SILENCE_MS + 1_000);

        emitLogicalViewport(11, 360, 640, 2);
        draw(video, callbacks, 2, 1_500);
        expect(video.className).not.toContain("opacity-0");
        expect(loaderShown()).toBe(false);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        emitVideoMark(11, 2_000);
        expect(loaderShown()).toBe(false);

        draw(video, callbacks, 3, 2_000);
        expect(loaderShown()).toBe(false);
      });

      it("starts the limit afresh when a hidden document is visible again", async () => {
        const { video, callbacks, button } = await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        draw(video, callbacks, 2, 2_000);
        pass(MARK_SILENCE_MS / 2);

        setVisibility("hidden");
        pass(MARK_COVER_MS);
        expect(loaderShown()).toBe(false);
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        setVisibility("visible");

        expectInputOpensAfter(MARK_SILENCE_MS, button);
        expectTapAt(button, 10);
      });

      it("opens on a first picture that no callback reported", async () => {
        const { video } = await attachedAtEpochNine();
        act(() => {
          fireEvent.loadedData(video);
        });

        expectOpensAfter(MARK_SILENCE_MS);
      });

      it.each([
        { engine: "with timestamps", rtpTimestamp: 1_000 },
        { engine: "without timestamps", rtpTimestamp: undefined },
      ])(
        "opens on a first picture reported twice, on an engine $engine",
        async ({ rtpTimestamp }) => {
          const { video, callbacks } = await attachedAtEpochNine();
          setVideoProgress(video, 1);
          act(() => {
            fireEvent.loadedData(video);
          });
          expect(loaderShown()).toBe(true);

          draw(video, callbacks, 1, rtpTimestamp);
          emitVideoMark(9, null);

          expect(loaderShown()).toBe(false);
        },
      );

      it.each([
        { ending: "the tile is gone", end: cleanup },
        {
          ending: "the stream is lost",
          end: () => {
            act(() => {
              liveStream().emitStatus("reconnecting");
            });
          },
        },
      ])("leaves no timer behind once $ending", async ({ end }) => {
        await showingPage();
        emitLogicalViewport(10, 360, 640, 2);
        const setTimer = vi.spyOn(globalThis, "setTimeout");
        const clearTimer = vi.spyOn(globalThis, "clearTimeout");
        setVisibility("hidden");
        setVisibility("visible");
        const limits = setTimer.mock.calls.flatMap(([, ms], call) => {
          const timer: unknown = setTimer.mock.results[call].value;
          return ms === MARK_SILENCE_MS || ms === MARK_COVER_MS ? [timer] : [];
        });
        expect(limits).toHaveLength(2);

        end();

        const cleared = clearTimer.mock.calls.map(([timer]) => timer);
        expect(cleared).toEqual(expect.arrayContaining(limits));
      });
    });
  });
});

/**
 * The `inputAck` promotion end to end: the frame is parsed and dispatched by
 * the REAL `handleServerFrame`, not by calling the controller directly.
 * The DataChannel ping was swallowed by the transport before any
 * contract handler ran, and a controller-level test could never have seen it -
 * hence this one.
 */
describe("BrowserPeekTile input ack", () => {
  function textFieldFrame(overrides: Partial<TextFieldFrame>): TextFieldFrame {
    return {
      kind: "textField",
      hasBinaryPayload: false,
      documentToken: "document-1",
      targetToken: "field-1",
      mode: "mirrored",
      inputType: "textarea",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      multiline: true,
      text: "",
      windowStart: 0,
      selectionStart: 0,
      selectionEnd: 0,
      composingStart: null,
      composingEnd: null,
      rect: { x: 10, y: 20, width: 120, height: 32 },
      caret: null,
      appliedSeq: 0,
      refusedSeq: null,
      sampleSeq: 0,
      ...overrides,
    };
  }

  function mirroredEdits(
    stream: FakeStreamSession,
  ): Array<Record<string, unknown>> {
    return stream.sentFrames.filter((frame) => frame.kind === "textEdit");
  }

  function imeInput(): HTMLTextAreaElement {
    const input = screen.getByRole("textbox", { name: "Browser IME input" });
    if (!(input instanceof HTMLTextAreaElement))
      throw new Error("Browser IME input is not a textarea");
    return input;
  }

  function keyboardFrameCount(stream: FakeStreamSession): number {
    return stream.sentFrames.filter((frame) => frame.kind === "keyboard")
      .length;
  }

  function finishPhysicalPrintable(
    input: HTMLTextAreaElement,
    key: string,
    code: string,
    value: string,
  ): void {
    fireEvent(
      input,
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    fireEvent.keyUp(input, { key, code });
  }

  it("keeps mirrored edits held while live video frames continue until continuation", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);
    armTile();
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({ text: "a", selectionStart: 1, selectionEnd: 1 }),
        null,
      );
    });
    const input = imeInput();
    input.focus();

    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(mirroredEdits(stream)).toEqual([]);

    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);
    expect(mirroredEdits(stream)).toEqual([]);

    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "b" },
    ]);
    expect(mirroredEdits(stream)).toHaveLength(1);
  });

  function physicalPrintable(
    input: HTMLTextAreaElement,
    key: string,
    code: string,
    value: string,
  ): void {
    fireEvent.keyDown(input, { key, code });
    finishPhysicalPrintable(input, key, code, value);
  }

  function typeLetter(key: string, code: string): void {
    const ime = imeInput();
    fireEvent.keyDown(ime, { key, code });
    fireEvent(
      ime,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    fireEvent.keyUp(ime, { key, code });
  }

  beforeEach(() => {
    peers.length = 0;
    peekNode = freshNode();
    hookState.visible = true;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("promotes input to the channels when a host inputAck drains the mux", async () => {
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
    const stream = liveStream();
    act(() => {
      stream.emitStatus("open");
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 4 },
        null,
      );
    });

    // Armed, and typing while the channels are still down.
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    typeLetter("a", "KeyA");
    const beforeChannels = keyboardFrameCount(stream);
    expect(beforeChannels).toBeGreaterThan(0);

    // The round comes up mid-arm.
    await act(async () => {
      stream.emit(
        {
          kind: "sdpOffer",
          hasBinaryPayload: false,
          negotiationId: 1,
          sdp: "offer-1",
          iceServers: [],
        },
        null,
      );
      await Promise.resolve();
    });
    const peer = peers.at(0);
    if (peer === undefined) throw new Error("no peer was created");
    const handlers = peer.handlers;
    const reliable = fakeChannel("input-reliable");
    act(() => {
      handlers.onDataChannel(fakeChannel("input-lossy"));
      handlers.onDataChannel(reliable);
    });

    // Still the mux: the host has not said it consumed what is already there.
    typeLetter("b", "KeyB");
    expect(reliable.sends).toEqual([]);
    const beforeAck = keyboardFrameCount(stream);
    expect(beforeAck).toBeGreaterThan(beforeChannels);

    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: beforeAck - 1,
        },
        null,
      );
    });
    typeLetter("c", "KeyC");

    // Promoted mid-arm: the next key rides the channel, and the mux carries
    // that same frame under the same seq. Dedup keeps one of them.
    const channelKeys = reliable.sends.map((payload) => {
      const frame = JSON.parse(payload) as {
        readonly seq?: unknown;
        readonly key?: unknown;
        readonly type?: unknown;
      };
      return {
        seq: frame.seq,
        key: frame.key,
        type: frame.type,
      };
    });
    const copies = stream.sentFrames
      .filter((frame) => frame.kind === "keyboard")
      .slice(beforeAck);
    expect(channelKeys.length).toBeGreaterThan(0);
    expect(
      copies.map(
        (frame) =>
          `${String(frame.type)}:${String(frame.seq)}:${String(frame.key)}`,
      ),
    ).toEqual(
      channelKeys.map(
        (frame) =>
          `${String(frame.type)}:${String(frame.seq)}:${String(frame.key)}`,
      ),
    );
  });

  it("keeps the old picture and one arm through relay commit while mux input drains", async () => {
    serveRelayHandoffFrames();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    emitLogicalViewport(9, 800, 600, 1);
    const oldVideo = attachTrack(0);
    const oldStream = oldVideo.srcObject;
    giveSurfaceABox(oldVideo);
    markDecodedSize(oldVideo, 800, 600);
    Object.defineProperty(oldVideo, "readyState", {
      configurable: true,
      value: oldVideo.HAVE_CURRENT_DATA,
    });
    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 1,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
    });
    presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
    const servingChannels = openInputChannelPair(0);
    const button = armTile();
    giveSurfaceABox(button);
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: 0,
        },
        null,
      );
    });

    fireEvent.pointerDown(button, {
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 400,
      clientY: 300,
    });
    const oldChannelSends = servingChannels.reliable.sends.length;
    await act(async () => {
      stream.emit(
        {
          kind: "sdpOffer",
          hasBinaryPayload: false,
          negotiationId: 2,
          replacesNegotiationId: 1,
          sdp: "relay-offer-2",
          iceServers: [],
        },
        null,
      );
      await Promise.resolve();
    });
    const candidate = peers.at(1);
    if (candidate === undefined)
      throw new Error("candidate peer was not created");
    const reliable = fakeChannel("input-reliable");
    const lossy = fakeChannel("input-lossy");
    lossy.setOpen(false);
    const candidateStream = fakeMediaStream("track-1");
    act(() => {
      candidate.handlers.onDataChannel(lossy);
      candidate.handlers.onDataChannel(reliable);
      candidate.handlers.onStream(candidateStream);
    });
    const candidateVideo = Array.from(document.querySelectorAll("video")).find(
      (video) => video !== oldVideo,
    );
    if (candidateVideo === undefined)
      throw new Error("replacement video was not mounted");
    markDecodedSize(candidateVideo, 600, 800);
    Object.defineProperty(candidateVideo, "readyState", {
      configurable: true,
      value: candidateVideo.HAVE_CURRENT_DATA,
    });
    presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 1,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 2,
          epoch: 8,
          rtpTimestamp: null,
        },
        null,
      );
    });
    presentQueuedVideoFrame(callbacks, candidateVideo, 502, 501);
    expect(stream.sentFrames.some((frame) => frame.kind === "relayReady")).toBe(
      false,
    );

    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 2,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
    });
    markDecodedSize(candidateVideo, 800, 600);
    presentQueuedVideoFrame(callbacks, candidateVideo, 503, 501);
    expect(stream.sentFrames.some((frame) => frame.kind === "relayReady")).toBe(
      false,
    );
    lossy.setOpen(true);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayReady"),
    ).toHaveLength(1);
    expect(screen.getByTestId("browser-screencast-video")).toBe(oldVideo);
    expect(oldVideo.className).not.toContain("opacity-0");
    expect(oldVideo.srcObject).toBe(oldStream);
    expect(candidateVideo.className).toContain("opacity-0");
    expect(servingChannels.reliable.sends).toHaveLength(oldChannelSends);
    expect(reliable.sends).toEqual([]);
    expect(stream.sentFrames.some((frame) => frame.kind === "disarm")).toBe(
      false,
    );

    fireEvent.pointerUp(button, {
      pointerId: 1,
      button: 0,
      buttons: 0,
      clientX: 410,
      clientY: 300,
    });
    fireEvent.pointerDown(button, {
      pointerId: 2,
      button: 0,
      buttons: 1,
      clientX: 420,
      clientY: 300,
    });
    act(() => {
      stream.emit(
        {
          kind: "relayCommit",
          hasBinaryPayload: false,
          negotiationId: 2,
          replacesNegotiationId: 1,
          catchUpMs: 0,
        },
        null,
      );
    });
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toHaveLength(1);
    expect(screen.getByTestId("browser-screencast-video")).toBe(candidateVideo);
    expect(candidateVideo.className).not.toContain("opacity-0");
    expect(candidateVideo.srcObject).toBe(candidateStream);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toEqual([
      expect.objectContaining({ negotiationId: 2, replacesNegotiationId: 1 }),
    ]);
    expect(reliable.sends).toEqual([]);

    const lastSeq = pointerFrames().at(-1)?.seq;
    if (typeof lastSeq !== "number")
      throw new Error("expected the held press on the mux");
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: lastSeq - 1,
        },
        null,
      );
    });
    expect(reliable.sends).toEqual([]);
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq,
        },
        null,
      );
    });
    fireEvent.pointerUp(button, {
      pointerId: 2,
      button: 0,
      buttons: 0,
      clientX: 430,
      clientY: 300,
    });

    const reliablePointers = [servingChannels.reliable, reliable].flatMap(
      (channel) =>
        channel.sends.map((payload) => {
          const frame = JSON.parse(payload) as {
            readonly seq?: unknown;
            readonly armEpoch?: unknown;
            readonly type?: unknown;
          };
          return frame;
        }),
    );
    const muxPointers = pointerFrames();
    const muxSequences = new Set(
      muxPointers.flatMap((frame) =>
        typeof frame.seq === "number" ? [frame.seq] : [],
      ),
    );
    expect(reliablePointers).toHaveLength(2);
    expect(
      reliablePointers.every(
        (frame) => typeof frame.seq === "number" && muxSequences.has(frame.seq),
      ),
    ).toBe(true);
    const pointerCopies = [...muxPointers, ...reliablePointers].filter(
      (frame) => typeof frame.seq === "number",
    );
    const bySequence = new Map<number, Record<string, unknown>>();
    for (const frame of pointerCopies) {
      if (typeof frame.seq !== "number") continue;
      bySequence.set(frame.seq, frame);
    }
    const ordered = [...bySequence.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, frame]) => frame);
    expect(ordered.map((frame) => frame.type)).toEqual([
      "down",
      "up",
      "down",
      "up",
    ]);
    expect(ordered.every((frame) => frame.armEpoch === 1)).toBe(true);
    expect(stream.sentFrames.some((frame) => frame.kind === "disarm")).toBe(
      false,
    );
    expect(muxPointers.some((frame) => frame.type === "cancel")).toBe(false);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toHaveLength(1);
  });

  it.each(["epoch", "navigation"] as const)(
    "keeps the serving picture after a relay candidate is aborted by %s",
    async (change) => {
      serveRelayHandoffFrames();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      const stream = liveStream();
      await offer(1, "video");
      emitLogicalViewport(9, 800, 600, 1);
      const oldVideo = attachTrack(0);
      const oldStream = oldVideo.srcObject;
      giveSurfaceABox(oldVideo);
      markDecodedSize(oldVideo, 800, 600);
      Object.defineProperty(oldVideo, "readyState", {
        configurable: true,
        value: oldVideo.HAVE_CURRENT_DATA,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 1,
            epoch: 9,
            rtpTimestamp: null,
          },
          null,
        );
      });
      presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
      const servingGeometryFrame = callbacks.findLast(
        (queued) => queued.source === oldVideo.srcObject,
      );
      if (servingGeometryFrame === undefined)
        throw new Error("serving geometry callback was not queued");

      await act(async () => {
        stream.emit(
          {
            kind: "sdpOffer",
            hasBinaryPayload: false,
            negotiationId: 2,
            replacesNegotiationId: 1,
            sdp: "relay-offer-2",
            iceServers: [],
          },
          null,
        );
        await Promise.resolve();
      });
      const peer = peers.at(1);
      if (peer === undefined) throw new Error("candidate peer was not created");
      const channels = openInputChannelPair(1);
      act(() => {
        peer.handlers.onStream(fakeMediaStream("track-1"));
      });
      const candidateVideo = Array.from(
        document.querySelectorAll("video"),
      ).find((video) => video !== oldVideo);
      if (candidateVideo === undefined)
        throw new Error("replacement video was not mounted");
      markDecodedSize(candidateVideo, 800, 600);
      Object.defineProperty(candidateVideo, "readyState", {
        configurable: true,
        value: candidateVideo.HAVE_CURRENT_DATA,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 2,
            epoch: 8,
            rtpTimestamp: null,
          },
          null,
        );
        stream.emit(
          {
            kind: "iceCandidate",
            hasBinaryPayload: false,
            negotiationId: 2,
            candidate: "candidate:pending",
            sdpMid: "0",
            sdpMLineIndex: 0,
          },
          null,
        );
      });
      presentQueuedVideoFrame(callbacks, candidateVideo, 502, 501);
      const lateCandidateFrame = callbacks.findLast(
        (queued) => queued.source === candidateVideo.srcObject,
      );
      if (lateCandidateFrame === undefined)
        throw new Error("candidate frame callback was not queued");
      if (change === "epoch") {
        emitLogicalViewport(10, 800, 600, 1);
        act(() => {
          stream.emit(
            {
              kind: "videoMark",
              hasBinaryPayload: false,
              negotiationId: 1,
              epoch: 10,
              rtpTimestamp: null,
            },
            null,
          );
        });
        const nextFrameTime = performance.now() + 16;
        presentQueuedVideoCallback(
          oldVideo,
          servingGeometryFrame,
          nextFrameTime,
          {
            presentationTime: nextFrameTime,
            mediaTime: TEST_VIDEO_FRAME_METADATA.mediaTime + 0.016,
            presentedFrames: 2,
          },
        );
      } else {
        act(() => {
          stream.emit(
            {
              kind: "navState",
              hasBinaryPayload: false,
              url: "http://localhost:3000/replaced",
              canGoBack: true,
              canGoForward: false,
              loading: true,
            },
            null,
          );
          stream.emit(
            {
              kind: "relayCancel",
              hasBinaryPayload: false,
              negotiationId: 2,
              replacesNegotiationId: 1,
            },
            null,
          );
        });
      }

      expect(candidateVideo.srcObject).toBeNull();
      presentQueuedVideoCallback(candidateVideo, lateCandidateFrame, 503, {
        presentationTime: 502,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 2,
            epoch: 9,
            rtpTimestamp: null,
          },
          null,
        );
        stream.emit(
          {
            kind: "iceCandidate",
            hasBinaryPayload: false,
            negotiationId: 2,
            candidate: "candidate:late",
            sdpMid: "0",
            sdpMLineIndex: 0,
          },
          null,
        );
        stream.emit(
          {
            kind: "relayCommit",
            hasBinaryPayload: false,
            negotiationId: 2,
            replacesNegotiationId: 1,
            catchUpMs: 0,
          },
          null,
        );
      });
      expect(
        stream.sentFrames.some((frame) => frame.kind === "relayReady"),
      ).toBe(false);
      expect(
        stream.sentFrames.some((frame) => frame.kind === "relayPromoted"),
      ).toBe(false);
      expect(screen.getByTestId("browser-screencast-video")).toBe(oldVideo);
      if (change === "epoch")
        expect(oldVideo.className).not.toContain("opacity-0");
      expect(oldVideo.srcObject).toBe(oldStream);
      expect(peers[0]?.closed).toBe(false);
      expect(peer.closed).toBe(true);
      expect(channels.reliable.sends).toEqual([]);
    },
  );

  it("resumes buffered field edits on an involuntary same-client resubscription", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const original = liveStream();
    act(() => original.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    expect(document.activeElement).toBe(input);
    fireEvent.focus(input);

    act(() => original.emitStatus("reconnecting"));
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);

    act(() => original.emitStatus("open"));
    expect(liveStream()).toBe(original);
    expect(original.closed).toBe(false);
    const resumedArm = original.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumedArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
    });
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);
    expect(document.activeElement).toBe(input);
    act(() => {
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "b" }]);
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);
    expect(input.value).toBe("ab");
  });

  it("does not resend a sent edit on a fresh open cycle, and tells the person", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    giveSurfaceABox(image);
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    const initialArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    if (initialArm?.kind !== "arm") throw new Error("expected the initial arm");
    act(() => {
      stream.emit(
        {
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: initialArm.armEpoch,
        },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(input);

    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    expect(stream.negotiatedSchemaVersion).toEqual(CURRENT_SCREENCAST_LINE);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    expect(document.activeElement).toBe(input);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFocusReady", hasBinaryPayload: false, supported: true },
        null,
      );
    });
    expect(document.activeElement).toBe(input);
    act(() => {
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toEqual([]);
    expect(
      screen.getByText("The field changed. Some typing wasn’t sent."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it("stamps a nonprintable key queued across a retired cast, releases it, and sends a printable key typed during the drop as the field's draft", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);

    act(() => stream.emitStatus("reconnecting"));
    fireEvent.keyDown(input, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(input, { key: "ArrowLeft", code: "ArrowLeft" });
    physicalPrintable(input, "c", "KeyC", "ac");
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    const sentTyping = stream.sentFrames.filter(
      (frame) =>
        frame.kind === "keyboard" ||
        frame.kind === "textRead" ||
        frame.kind === "textEdit",
    );
    const labels: string[] = [];
    for (const frame of sentTyping) {
      if (frame.kind === "keyboard")
        labels.push(`keyboard:${String(frame.type)}:${String(frame.key)}`);
      else if (frame.kind === "textEdit")
        labels.push(`textEdit:${String(frame.text)}`);
      else labels.push("textRead");
    }
    expect(labels).toEqual([
      "keyboard:rawKeyDown:ArrowLeft",
      "keyboard:keyUp:ArrowLeft",
      "textEdit:c",
    ]);
    const resumedNonPrintableDown = sentTyping.find(
      (frame) => frame.kind === "keyboard" && frame.type === "rawKeyDown",
    );
    expect(resumedNonPrintableDown).toMatchObject({
      kind: "keyboard",
      type: "rawKeyDown",
      code: "ArrowLeft",
      castSequence: 2,
    });
    expect(
      sentTyping.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([
      {
        text: "c",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
    const keyUps = sentTyping.filter(
      (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
    );
    expect(keyUps.map((frame) => frame.code)).toEqual(["ArrowLeft"]);
    for (const keyUp of keyUps) {
      expect(keyUp).not.toHaveProperty("castSequence");
      expect(browserScreencastV26.clientFrameSchema.parse(keyUp)).toEqual(
        keyUp,
      );
    }
  });

  it("sends a physical key typed after the resume snapshot as the field's draft edit once a fresh JPEG paints", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);

    act(() => stream.emitStatus("reconnecting"));
    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });

    physicalPrintable(input, "b", "KeyB", "ab");
    const typingSent = (): string[] =>
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "keyboard" ||
        frame.kind === "textRead" ||
        frame.kind === "textEdit"
          ? [frame.kind]
          : [],
      );
    expect(typingSent()).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(typingSent()).toEqual(["textEdit"]);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([
      {
        text: "b",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
  });

  it("sends a physical key buffered behind an earlier edit as a draft edit on the resumed arm", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    // A host that takes one letter per answer, so the key is held.
    hookState.streamClient = new ScreencastLineStreamClient(true, {
      major: 2,
      minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
    });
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "",
          selectionStart: 0,
          selectionEnd: 0,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", armEpoch: 1, editSeq: 1, text: "a" },
    ]);

    physicalPrintable(input, "b", "KeyB", "ab");
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    act(() => stream.emitStatus("reconnecting"));
    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) =>
          (frame.kind === "keyboard" || frame.kind === "textRead") &&
          frame.armEpoch === 2,
      ),
    ).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      stream.sentFrames.filter(
        (frame) =>
          (frame.kind === "keyboard" || frame.kind === "textRead") &&
          frame.armEpoch === 2,
      ),
    ).toEqual([]);
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toMatchObject([
      {
        text: "b",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
  });

  it("does not resume a field tail after deliberate close and retry", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const original = liveStream();
    act(() => original.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    giveSurfaceABox(image);
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);

    act(() => original.emitStatus("closed"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const replacement = liveStream();
    expect(replacement).not.toBe(original);
    act(() => replacement.emitStatus("open"));
    paintJpeg(2, [4, 5, 6]);
    const firstReplacementImage = screencastImage();
    if (firstReplacementImage === null)
      throw new Error("expected the replacement stream picture");
    markImageComplete(firstReplacementImage);
    fireEvent.load(firstReplacementImage);
    clickTile(controls);

    const replacementArm = replacement.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(replacementArm).toMatchObject({ kind: "arm", armEpoch: 2 });
    expect(replacementArm).not.toHaveProperty("resumeField");
    act(() => {
      replacement.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      replacement.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      replacement.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(3, [7, 8, 9]);
    const replacementImage = screencastImage();
    if (replacementImage === null)
      throw new Error("expected a fresh replacement picture");
    markImageComplete(replacementImage);
    fireEvent.load(replacementImage);

    expect(
      replacement.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.text === "b",
      ),
    ).toEqual([]);
    const replacementInput = imeInput();
    replacementInput.focus();
    replacementInput.value = "ac";
    replacementInput.setSelectionRange(2, 2);
    fireEvent(
      replacementInput,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "c",
      }),
    );
    expect(
      replacement.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "c" }]);
  });

  it("retires the current field tail when its arm is revoked as stolen", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    const editsBeforeRevocation = stream.sentFrames.filter(
      (frame) => frame.kind === "textEdit",
    );
    expect(editsBeforeRevocation).toHaveLength(1);
    const framesBeforeRevocation = stream.sentFrames.length;

    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
    });
    expect(stream.sentFrames.slice(framesBeforeRevocation)).toEqual([]);
    clickTile(screencastControls());
    const resumedArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumedArm).toMatchObject({ kind: "arm", armEpoch: 2 });
    expect(resumedArm).not.toHaveProperty("resumeField");
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 0,
          sampleSeq: 2,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toEqual([]);
  });

  it("keeps mirrored edits queued until transport and host-silence holds both recover", () => {
    vi.useFakeTimers();
    let coarsePointer = false;
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: coarsePointer && query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    typeLetter("a", "KeyA");
    const sent = stream.sentFrames.filter((frame) => frame.kind === "keyboard");
    const oldestUnacked = sent.at(-1)?.seq;
    if (oldestUnacked === undefined) throw new Error("expected mux input");
    coarsePointer = true;
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(textFieldFrame({}), null);
    });
    const input = imeInput();
    expect(screen.getByRole("button", { name: "Paste" })).toBeTruthy();
    input.focus();
    expect(document.activeElement).toBe(input);
    input.value = "a";
    input.setSelectionRange(1, 1);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);
    const firstTextEditSeq = mirroredEdits(stream)[0]?.seq;
    if (typeof firstTextEditSeq !== "number")
      throw new Error("expected initial text edit mux sequence");
    act(() => {
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 1,
          controlPlaneRttMs: null,
        },
        null,
      );
      stream.emitContinuityStatus("reconnecting", "held");
      vi.advanceTimersByTime(2_000);
    });
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(input.disabled).toBe(false);
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    input.value = "abc";
    input.setSelectionRange(3, 3);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "c",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: firstTextEditSeq,
        },
        null,
      );
      stream.emitContinuityStatus("open", "continued");
    });
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 2,
          controlPlaneRttMs: null,
        },
        null,
      );
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
      { kind: "textEdit", editSeq: 2, text: "b" },
      { kind: "textEdit", editSeq: 3, text: "c" },
    ]);
    expect(mirroredEdits(stream)).toHaveLength(3);
  });

  it.each([
    ["mark missing", false],
    ["original mark retained", true],
  ] as const)(
    "reconciles a sent composition commit when reconnect reports %s: a retained mark is told, never resent",
    (_case, markRetained) => {
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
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
      const stream = liveStream();
      act(() => stream.emitStatus("open"));
      paintJpeg(1, [1, 2, 3]);
      const image = screencastImage();
      if (image === null) throw new Error("expected the initial picture");
      markImageComplete(image);
      fireEvent.load(image);
      fireEvent.focus(screencastControls());
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "cat",
            selectionStart: 3,
            selectionEnd: 3,
            composingStart: 0,
            composingEnd: 3,
            sampleSeq: 1,
          }),
          null,
        );
      });
      const input = imeInput();
      input.focus();
      fireEvent.compositionStart(input);
      fireEvent.compositionEnd(input, { data: "cat" });
      expect(mirroredEdits(stream)).toMatchObject([
        {
          kind: "textEdit",
          text: "cat",
          composing: false,
          replaceComposing: true,
          expectedSelection: null,
        },
      ]);

      act(() => stream.emitStatus("reconnecting"));
      act(() => stream.emitStatus("open"));
      const resumedArm = stream.sentFrames.findLast(
        (frame) => frame.kind === "arm",
      );
      expect(resumedArm).toMatchObject({
        kind: "arm",
        armEpoch: 2,
        resumeField: { documentToken: "document-1", targetToken: "field-1" },
      });
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "cat",
            selectionStart: 3,
            selectionEnd: 3,
            composingStart: markRetained ? 0 : null,
            composingEnd: markRetained ? 3 : null,
            appliedSeq: 0,
            sampleSeq: 0,
          }),
          null,
        );
      });
      paintJpeg(2, [4, 5, 6]);
      const resumedImage = screencastImage();
      if (resumedImage === null)
        throw new Error("expected the resumed picture");
      markImageComplete(resumedImage);
      fireEvent.load(resumedImage);

      expect(mirroredEdits(stream)).toMatchObject([
        { kind: "textEdit", armEpoch: 1, text: "cat", composing: false },
      ]);
      expect(mirroredEdits(stream)).toHaveLength(1);
      expect(input.value).toBe("cat");
      const notice = screen.queryByText(
        "The field changed. Some typing wasn’t sent.",
      );
      if (markRetained) expect(notice).not.toBeNull();
      else expect(notice).toBeNull();
    },
  );

  it("keeps a toolbar Paste as a draft while only navigation is allowed and sends it when input returns", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    const readText = vi.fn(() => Promise.resolve("pasted"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 1 },
        null,
      );
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    imeInput().focus();
    act(() => {
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 2 },
        null,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(readText).toHaveBeenCalledTimes(1);
    expect(mirroredEdits(stream)).toEqual([]);
    expect(screen.getByText("Not sent yet: “apasted”")).toBeTruthy();

    paintJpeg(2, [4, 5, 6]);
    const repainted = screencastImage();
    if (repainted === null) throw new Error("expected the repainted picture");
    markImageComplete(repainted);
    fireEvent.load(repainted);

    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", text: "pasted" },
    ]);
  });

  it("says typing is not sent yet for a deletion made while the stream is lost", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "ab",
          selectionStart: 2,
          selectionEnd: 2,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();

    act(() => stream.emitStatus("reconnecting"));
    input.value = "";
    input.setSelectionRange(0, 0);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "deleteContentBackward",
        data: null,
      }),
    );

    expect(screen.getByText("Typing not sent yet.")).toBeTruthy();
  });

  it.each(["accepted edit", "new target"] as const)(
    "reports an incompatible relative deletion for 2 seconds, through the %s that follows",
    (recovery) => {
      vi.useFakeTimers();
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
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
      const stream = liveStream();
      act(() => stream.emitStatus("open"));
      paintJpeg(1, [1, 2, 3]);
      const image = screencastImage();
      if (image === null) throw new Error("expected the initial picture");
      markImageComplete(image);
      fireEvent.load(image);
      fireEvent.focus(screencastControls());
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "ab",
            selectionStart: 2,
            selectionEnd: 2,
            sampleSeq: 1,
          }),
          null,
        );
        stream.emitContinuityStatus("reconnecting", "held");
      });
      const input = imeInput();
      input.focus();
      input.value = "a";
      input.setSelectionRange(1, 1);
      fireEvent(
        input,
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "deleteContentBackward",
          data: null,
        }),
      );
      expect(mirroredEdits(stream)).toEqual([]);

      act(() => stream.emitStatus("open"));
      const resumeArm = stream.sentFrames.findLast(
        (frame) => frame.kind === "arm",
      );
      expect(resumeArm).toMatchObject({
        kind: "arm",
        armEpoch: 2,
        resumeField: { documentToken: "document-1", targetToken: "field-1" },
      });
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "ab",
            selectionStart: 1,
            selectionEnd: 1,
            sampleSeq: 0,
          }),
          null,
        );
      });
      paintJpeg(2, [4, 5, 6]);
      const resumedImage = screencastImage();
      if (resumedImage === null)
        throw new Error("expected the resumed picture");
      markImageComplete(resumedImage);
      fireEvent.load(resumedImage);

      expect(
        screen.getByText("The field changed. Some typing wasn’t sent."),
      ).toBeTruthy();
      expect(mirroredEdits(stream)).toEqual([]);
      expect(input.value).toBe("ab");

      if (recovery === "accepted edit") {
        input.value = "aXb";
        input.setSelectionRange(2, 2);
        fireEvent(
          input,
          new InputEvent("input", {
            bubbles: true,
            cancelable: true,
            inputType: "insertText",
            data: "X",
          }),
        );
        expect(mirroredEdits(stream)).toMatchObject([
          { kind: "textEdit", editSeq: 1, text: "X" },
        ]);
      } else {
        act(() => {
          stream.emit(
            textFieldFrame({
              targetToken: "field-2",
              text: "other",
              selectionStart: 5,
              selectionEnd: 5,
              sampleSeq: 1,
            }),
            null,
          );
        });
      }
      act(() => {
        vi.advanceTimersByTime(1_999);
      });
      expect(
        screen.getByText("The field changed. Some typing wasn’t sent."),
      ).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(
        screen.queryByText("The field changed. Some typing wasn’t sent."),
      ).toBeNull();
    },
  );

  it("keeps the active arm usable after a stale revoke and a slow edit acknowledgement", () => {
    vi.useFakeTimers();
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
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
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    giveSurfaceABox(image);
    giveSurfaceABox(controls);
    fireEvent.focus(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(textFieldFrame({ sampleSeq: 1 }), null);
    });
    const input = imeInput();
    input.focus();
    physicalPrintable(input, "x", "KeyX", "x");
    expect(stream.sentFrames.some((frame) => frame.kind === "keyboard")).toBe(
      true,
    );
    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(input.disabled).toBe(false);

    clickTile(controls);
    const armTwo = stream.sentFrames.findLast((frame) => frame.kind === "arm");
    expect(armTwo).toMatchObject({ kind: "arm", armEpoch: 2 });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "x",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("x");
    input.value = "xy";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "y",
      }),
    );
    const epochTwoEdit = stream.sentFrames.findLast(
      (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
    );
    if (epochTwoEdit?.kind !== "textEdit") {
      throw new Error("expected an unacknowledged second-epoch edit");
    }
    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
      vi.advanceTimersByTime(3_000);
    });
    const beforeClick = pointerFrames().length;
    clickTile(controls);
    expect(pointerFrames().slice(beforeClick)).toMatchObject([
      { type: "down", armEpoch: 2 },
      { type: "up", armEpoch: 2 },
    ]);
  });
});

/**
 * M52: the dormant placeholder replaces the peek tile in ONE commit, and React
 * runs the outgoing tile's destroys before the incoming placeholder's creates.
 * So the frame the tile stashes on its way out lands after the placeholder has
 * already rendered - which is why the read is a `useSyncExternalStore` snapshot
 * re-check rather than a render-phase `useState` initializer.
 */
describe("useLastBrowserPeekFrame", () => {
  const M52_KEY = "peek-cache-teardown-write";
  const originalGetContext = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  const originalToDataURL = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "toDataURL",
  );

  beforeEach(() => {
    // jsdom has no canvas 2D backend; only the cache write matters here.
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => ({ drawImage: () => undefined }),
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
      configurable: true,
      value: () => "data:image/jpeg;base64,teardown",
    });
    clearLastBrowserPeekFrame(M52_KEY);
  });

  afterEach(() => {
    cleanup();
    clearLastBrowserPeekFrame(M52_KEY);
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
  });

  function OutgoingTile() {
    // The tile's `captureDormantSnapshot`: it runs in the UNMOUNT cleanup, so
    // the write lands after the placeholder below has already rendered.
    useEffect(() => {
      const video = document.createElement("video");
      Object.defineProperties(video, {
        videoWidth: { configurable: true, value: 800 },
        videoHeight: { configurable: true, value: 600 },
      });
      return () => {
        snapshotVideoFrameIntoPeekCache(M52_KEY, video, true);
      };
    }, []);
    return <div data-testid="peek-tile" />;
  }

  function DormantPlaceholder() {
    const frame = useLastBrowserPeekFrame(M52_KEY);
    return <div data-testid="peek-placeholder" data-src={frame?.src ?? ""} />;
  }

  function Swap(props: { readonly dormant: boolean }) {
    return props.dormant ? <DormantPlaceholder /> : <OutgoingTile />;
  }

  it("shows a frame written during the outgoing tile's teardown", () => {
    // Mutation: reading the cache with a render-phase `useState(() => ...)`
    // initializer instead of `useSyncExternalStore` - React runs the outgoing
    // tile's destroys AFTER the incoming placeholder renders, so the dormant
    // tile would stay blank on exactly the swap it exists for.
    const view = renderPeekTile(<Swap dormant={false} />);
    expect(getLastBrowserPeekFrame(M52_KEY)).toBeNull();

    act(() => {
      view.rerender(<Swap dormant />);
    });

    expect(screen.getByTestId("peek-placeholder").dataset.src).toBe(
      "data:image/jpeg;base64,teardown",
    );
  });
});
