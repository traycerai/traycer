import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { flushSync } from "react-dom";
import type {
  BrowserMediaLease,
  RelayPeer,
  WebrtcSignalPort,
} from "../tiles/webrtc-media-registry";
import { fitsViewport } from "./decoded-video-geometry";
import type { ScreencastFrameSize } from "./screencast-input-encoding";
import { isPictureFrom } from "./video-page-marks";
import { startPlayback } from "./video-plane-session";

type Mark = Extract<BrowserScreencastServerFrame, { kind: "videoMark" }>;
type Offer = Extract<BrowserScreencastServerFrame, { kind: "sdpOffer" }>;
type Identity = {
  readonly negotiationId: number;
  readonly replacesNegotiationId: number;
};

export interface RelaySurfaces {
  readonly active: 0 | 1;
  readonly prepare: ((video: HTMLVideoElement | null) => void) | null;
}

// Both elements report presentation times on the same document clock.
// An idle page can retain its last frame while neither element advances.
const MAX_PRESENTATION_LAG_MS = 100;

interface Preparing {
  readonly serving: HTMLVideoElement;
  servingCallback: number | null;
  servingFrame: VideoFrameCallbackMetadata | null;
  readyAt: number | null;
  catchUpTimer: number | null;
  readonly ids: Identity;
  readonly peer: RelayPeer;
  readonly epoch: number;
  unsubscribe: () => void;
  video: HTMLVideoElement | null;
  stream: MediaStream | null;
  mark: Mark | null;
  frame: VideoFrameCallbackMetadata | null;
  callback: number | null;
}

/** A single attachment can offer one replacement while its original peer
 * still owns the displayed surface, input and page marks. */
export function createRelayHandoff(options: {
  readonly media: BrowserMediaLease;
  readonly port: WebrtcSignalPort;
  readonly send: (frame: BrowserScreencastClientFrame) => void;
  readonly servingVideo: () => HTMLVideoElement | null;
  readonly visible: () => boolean;
  readonly viewport: () => ScreencastFrameSize | null | undefined;
  readonly epoch: () => number | null;
  readonly adoptMark: (mark: Mark) => void;
  readonly surfaces: (surfaces: RelaySurfaces) => void;
  readonly bindInput: () => void;
}) {
  const { media, port, send } = options;
  let active: 0 | 1 = 0;
  let pending: Preparing | null = null;
  let presenting: MediaStream | null = null;
  let lastCandidate = -1;

  const release = (next: Preparing): void => {
    next.unsubscribe();
    if (next.catchUpTimer !== null) window.clearTimeout(next.catchUpTimer);
    next.catchUpTimer = null;
    if (next.servingCallback !== null)
      next.serving.cancelVideoFrameCallback(next.servingCallback);
    next.servingCallback = null;
    if (next.callback !== null)
      next.video?.cancelVideoFrameCallback(next.callback);
    next.callback = null;
  };

  const cancel = (notify: boolean): void => {
    const next = pending;
    if (next === null) return;
    pending = null;
    release(next);
    if (next.video !== null) next.video.srcObject = null;
    next.peer.cancel();
    options.surfaces({ active, prepare: null });
    if (notify)
      send({ kind: "relayCancel", hasBinaryPayload: false, ...next.ids });
    if (next.readyAt !== null) options.bindInput();
  };

  const watchServing = (next: Preparing): void => {
    const frame: VideoFrameRequestCallback = (_now, metadata) => {
      if (pending !== next) return;
      next.servingFrame = metadata;
      next.servingCallback = next.serving.requestVideoFrameCallback(frame);
    };
    next.servingCallback = next.serving.requestVideoFrameCallback(frame);
  };

  function matchesPage(
    next: Preparing,
    frame: VideoFrameCallbackMetadata,
  ): boolean {
    const { mark } = next;
    return (
      mark !== null &&
      mark.epoch === next.epoch &&
      (mark.rtpTimestamp === null ||
        frame.rtpTimestamp === undefined ||
        isPictureFrom(frame.rtpTimestamp, mark.rtpTimestamp))
    );
  }

  const validPicture = (next: Preparing): boolean => {
    const { video, stream, frame } = next;
    const viewport = options.viewport();
    return (
      stream !== null &&
      video !== null &&
      video.isConnected &&
      video.srcObject === stream &&
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      frame !== null &&
      (next.servingFrame?.presentationTime ?? 0) - frame.presentationTime <=
        MAX_PRESENTATION_LAG_MS &&
      viewport !== undefined &&
      viewport !== null &&
      fitsViewport(frame.width, frame.height, viewport) &&
      fitsViewport(video.videoWidth, video.videoHeight, viewport) &&
      matchesPage(next, frame)
    );
  };

  const canShow = (next: Preparing): boolean => {
    const snapshot = next.peer.entry.getSnapshot();
    return (
      options.visible() &&
      options.servingVideo() === next.serving &&
      options.epoch() === next.epoch &&
      media.entry.getSnapshot().negotiationId ===
        next.ids.replacesNegotiationId &&
      snapshot.inputReady &&
      snapshot.stream === next.stream &&
      validPicture(next)
    );
  };

  const check = (next: Preparing): void => {
    if (pending !== next) return;
    if (next.catchUpTimer !== null) {
      if (caughtUp(next)) promote(next);
      return;
    }
    if (next.readyAt !== null || !canShow(next)) return;
    // Reliable channel frames have ordered twins. Ready follows those twins
    // on the mux, and no channel can overtake it during the changeover.
    next.readyAt = performance.now();
    options.bindInput();
    send({ kind: "relayReady", hasBinaryPayload: false, ...next.ids });
  };

  const watch = (next: Preparing, video: HTMLVideoElement | null): void => {
    if (pending !== next) return;
    if (next.callback !== null)
      next.video?.cancelVideoFrameCallback(next.callback);
    next.callback = null;
    next.video = video;
    next.frame = null;
    if (video === null) return;
    if (typeof video.requestVideoFrameCallback !== "function") {
      cancel(true);
      return;
    }
    video.srcObject = next.stream;
    const frame: VideoFrameRequestCallback = (_now, metadata) => {
      if (pending !== next || next.video !== video) return;
      next.callback = video.requestVideoFrameCallback(frame);
      next.frame = metadata;
      check(next);
    };
    next.callback = video.requestVideoFrameCallback(frame);
    startPlayback(video);
  };

  const prepare = (offer: Offer, replacesNegotiationId: number): void => {
    const ids = { negotiationId: offer.negotiationId, replacesNegotiationId };
    const epoch = options.epoch();
    if (
      ids.negotiationId <= lastCandidate ||
      ids.negotiationId <= replacesNegotiationId ||
      pending !== null ||
      media.entry.getSnapshot().negotiationId !== replacesNegotiationId
    )
      return;
    lastCandidate = ids.negotiationId;
    const serving = options.servingVideo();
    if (
      epoch === null ||
      !options.visible() ||
      serving === null ||
      typeof serving.requestVideoFrameCallback !== "function"
    ) {
      send({ kind: "relayCancel", hasBinaryPayload: false, ...ids });
      return;
    }
    const peer = media.prepareRelay(port, replacesNegotiationId);
    if (peer === null) {
      send({ kind: "relayCancel", hasBinaryPayload: false, ...ids });
      return;
    }
    const next: Preparing = {
      serving,
      servingCallback: null,
      servingFrame: null,
      readyAt: null,
      catchUpTimer: null,
      peer,
      epoch,
      ids,
      stream: null,
      video: null,
      mark: null,
      frame: null,
      callback: null,
      unsubscribe: () => {},
    };
    pending = next;
    watchServing(next);
    next.unsubscribe = peer.entry.subscribe(() => {
      if (pending !== next) return;
      const { phase, stream, inputReady } = peer.entry.getSnapshot();
      if (
        phase === "failed" ||
        (next.readyAt !== null && !inputReady) ||
        (next.stream !== null && next.stream !== stream)
      ) {
        cancel(true);
        return;
      }
      if (stream !== null && next.stream === null) {
        next.stream = stream;
        options.surfaces({ active, prepare: (video) => watch(next, video) });
      }
      check(next);
    });
    peer.entry.acceptOffer({
      negotiationId: offer.negotiationId,
      sdp: offer.sdp,
      port,
      iceServers: offer.iceServers,
    });
  };
  // Presentation can be current even when a receiver's jitter buffer is
  // showing older source frames. WebRTC translates both capture times to
  // this document's clock. A missing timestamp cannot establish order.
  function caughtUp(next: Preparing): boolean {
    const serving = next.servingFrame?.captureTime;
    const candidate = next.frame?.captureTime;
    return (
      serving !== undefined && candidate !== undefined && candidate >= serving
    );
  }

  const commit = (next: Preparing, catchUpMs: number): void => {
    if (next.catchUpTimer !== null) return;
    if (next.readyAt === null || !canShow(next)) {
      cancel(true);
      return;
    }
    // Start at ready, not receipt of commit. Deduct both legs already
    // spent in transit. At last call a valid moving peer takes priority.
    const remaining = catchUpMs - (performance.now() - next.readyAt);
    if (remaining <= 0 || caughtUp(next)) {
      promote(next);
      return;
    }
    next.catchUpTimer = window.setTimeout(() => promote(next), remaining);
  };

  function promote(next: Preparing): void {
    if (pending !== next) return;
    const { stream, mark, video } = next;
    // A paused element retains its last frame even at HAVE_CURRENT_DATA.
    if (
      stream === null ||
      mark === null ||
      video === null ||
      video.paused ||
      video.ended ||
      video.error !== null ||
      !canShow(next)
    ) {
      cancel(true);
      return;
    }
    // Keep the keyed, already playing element. Publishing a blank stream
    // even once here would release a held gesture and cover the old page.
    flushSync(() => {
      presenting = stream;
      if (!next.peer.promote(stream)) {
        presenting = null;
        cancel(true);
        return;
      }
      pending = null;
      release(next);
      options.adoptMark(mark);
      active = active === 0 ? 1 : 0;
      options.surfaces({ active, prepare: null });
    });
    if (presenting !== stream) return;
    presenting = null;
    send({ kind: "relayPromoted", hasBinaryPayload: false, ...next.ids });
    options.bindInput();
  }

  const control = (
    frame: Extract<
      BrowserScreencastServerFrame,
      { kind: "sdpOffer" | "relayCommit" | "relayCancel" }
    >,
  ): boolean => {
    if (frame.kind === "sdpOffer") {
      if (frame.replacesNegotiationId !== undefined) {
        prepare(frame, frame.replacesNegotiationId);
        return true;
      }
      if (
        pending !== null &&
        frame.negotiationId >= pending.ids.replacesNegotiationId
      )
        cancel(true);
      return false;
    }

    if (
      pending !== null &&
      frame.negotiationId === pending.ids.negotiationId &&
      frame.replacesNegotiationId === pending.ids.replacesNegotiationId
    ) {
      if (frame.kind === "relayCommit") commit(pending, frame.catchUpMs);
      else cancel(false);
    }
    return true;
  };

  const noteMark = (frame: Mark): boolean => {
    if (pending !== null && frame.negotiationId === pending.ids.negotiationId) {
      if (frame.epoch === pending.epoch) {
        pending.mark = frame;
        check(pending);
      }
      return true;
    }
    return (
      frame.negotiationId === lastCandidate &&
      media.entry.getSnapshot().negotiationId !== frame.negotiationId
    );
  };
  return {
    isPresented: (stream: MediaStream): boolean => presenting === stream,
    muxOnly: (): boolean =>
      (pending !== null && pending.readyAt !== null) || presenting !== null,
    cancel,
    reset: (): void => {
      cancel(false);
      lastCandidate = -1;
    },
    handle: (frame: BrowserScreencastServerFrame): boolean => {
      if (
        frame.kind === "sdpOffer" ||
        frame.kind === "relayCommit" ||
        frame.kind === "relayCancel"
      )
        return control(frame);
      if (frame.kind === "videoMark") return noteMark(frame);
      if (
        frame.kind === "iceCandidate" &&
        pending !== null &&
        frame.negotiationId === pending.ids.negotiationId
      ) {
        pending.peer.entry.acceptRemoteCandidate({
          negotiationId: frame.negotiationId,
          candidate: frame.candidate,
          sdpMid: frame.sdpMid,
          sdpMLineIndex: frame.sdpMLineIndex,
        });
        return true;
      }
      if (
        (frame.kind === "captureMode" && frame.mode === "jpeg") ||
        frame.kind === "resized" ||
        (frame.kind === "viewportEpoch" &&
          pending !== null &&
          frame.epoch !== pending.epoch)
      )
        cancel(true);
      return false;
    },
  };
}
