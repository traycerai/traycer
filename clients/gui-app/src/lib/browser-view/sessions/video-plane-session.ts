import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserMediaEntry,
  BrowserMediaSnapshot,
  WebrtcSignalPort,
  WebrtcVideoStatsSample,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import {
  mapWebrtcVideoStats,
  readVideoDecodeProgress,
  type VideoDecodeProgress,
} from "@/lib/browser-view/sessions/webrtc-video-stats";
import { createVideoFrameLatencyWindow } from "@/lib/browser-view/sessions/video-frame-latency";
import { deriveSpecDeadlineMs } from "@traycer/protocol/host-transport/rtt-deadlines";
import { VIEWER_CONTROL_PLANE_DEADLINES } from "@/lib/browser-view/sessions/control-plane-deadlines";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/**
 * `muted` + `playsInline` autoplay is allowed, but a source attached after
 * mount still needs the kick. jsdom (and any runtime without a media stack)
 * throws instead of returning a promise, which is not a plane failure.
 *
 * Lives beside the video plumbing rather than in the tile's hook, because
 * every surface that attaches a `MediaStream` to a `<video>` needs the same
 * kick - the peek tile and the PiP preview alike.
 */
export function startPlayback(element: HTMLVideoElement): void {
  try {
    const started = element.play();
    if (started instanceof Promise) void started.catch(() => {});
  } catch {
    // No media stack; the plane simply never reports a decoded frame.
  }
}

/**
 * The tile's video plane, as what a render needs to know about it: whether a
 * track exists to mount, and whether it has decoded a frame.
 *
 * The first decoded frame sets `active` and reports `videoPlaneState: "live"`.
 * The host then confirms the handoff from JPEG. Until a track is decoded,
 * its element can mount and decode invisibly beneath the current surface.
 *
 * This is the SINK half of the split `webrtc-media-registry` documents:
 * peer-level failures (track death, terminal connection state) are the
 * registry's to see and report; the first decoded frame and the
 * no-first-frame deadline are only visible from the `<video>` and are
 * reported in from here.
 *
 * The broker owns connectivity retries. A fresh subscription gives the
 * viewer a fresh attachment.
 */
export interface VideoPlaneView {
  /** Non-null from `ontrack` onwards, blank until the first decoded frame. */
  readonly media: MediaStream | null;
  /** A frame has been decoded: this plane is the tile's surface. */
  readonly active: boolean;
}

export interface VideoPlaneSession {
  /**
   * Consumes video signaling, the JPEG fallback and the DataChannel RTT reply.
   */
  readonly handleServerFrame: (frame: BrowserScreencastServerFrame) => void;
  /**
   * One decoded video frame. `metadata` is the `requestVideoFrameCallback`
   * argument, and `null` on the fallback path (a WebView with no per-frame
   * callback, where `playing`/`timeupdate` is the only decode evidence) - the
   * frame still counts for liveness, it just carries no timings. Returns
   * whether it belongs to the current media attachment.
   */
  readonly noteVideoFrame: (
    source: MediaStream,
    metadata: VideoFrameCallbackMetadata | null,
  ) => boolean;
  /** Expect a fresh page on the same surface, with the normal playback deadline. */
  readonly expectPageFrame: (source: MediaStream) => boolean;
  /** Withdraw this stream until its next usable frame or the playback deadline. */
  readonly noteIncompatibleFrame: (source: MediaStream) => boolean;
  /** Retires the peer and resets round numbering for the next attachment. */
  readonly resetAttachment: () => void;
  /** Preserve pending signaling across a continued transport subscription. */
  readonly setSignalingHeld: (held: boolean) => void;
  /** Drops the snapshot subscription and releases the registry entry. */
  readonly close: () => void;
}

/** No track, nothing decoded: the tile is on JPEG or on its loader. */
export const NO_VIDEO_VIEW: VideoPlaneView = { media: null, active: false };

/**
 * The stats cadence. Sampled only while the round is live (a
 * `negotiating` round has no inbound-rtp stats worth reading yet), and both
 * sent to the host (`WebrtcSignalPort.sendVideoStats`) and handed to
 * `onVideoStats` for the tile's debug overlay - one sample, two consumers.
 */
export const STATS_SAMPLE_INTERVAL_MS = 5_000;

export function createVideoPlaneSession(options: {
  /** One `acquireBrowserMediaEntry(...)` result; closing releases it. */
  readonly media: {
    readonly entry: BrowserMediaEntry;
    readonly release: () => void;
  };
  readonly port: WebrtcSignalPort;
  readonly onChange: (view: VideoPlaneView) => void;
  /** A prepared surface is already displaying this stream when it takes over. */
  readonly isPresentedReplacement?: (stream: MediaStream) => boolean;
  /** Latest mapped sample for the tile's debug overlay; `null` off the live round. */
  readonly onVideoStats: (sample: WebrtcVideoStatsSample | null) => void;
  /**
   * The host's measured control-plane RTT for this subscription, `null` until
   * an `rttProbe` has landed. Read when the first-frame deadline is armed.
   */
  readonly readControlPlaneRttMs: () => number | null;
}): VideoPlaneSession {
  const { media, onChange, onVideoStats, port } = options;
  const { entry } = media;
  /** Local playback identity. An on-wire ID can outlive its decoded stream. */
  let liveRound: { readonly stream: MediaStream } | null = null;
  let recovery: "page" | "size" | null = null;
  let deadlineRound: number | null = null;
  let waitingForFirstFrame = false;
  let cancelDeadline: (() => void) | null = null;
  let statsTimer: (() => void) | null = null;
  let closed = false;
  let measuredStream: MediaStream | null = null;
  let latency = createVideoFrameLatencyWindow();
  let decodeProgress: VideoDecodeProgress | null = null;
  let decodeStalls = 0;
  /**
   * The DataChannel RTT probe. One `ping` in flight at a time:
   * the screencast `pong` frame carries no correlation id, so a second
   * outstanding ping would have no way to tell which reply is which. The
   * sample reports the LAST completed round trip, which is one cadence tick
   * behind - the alternative is holding the whole 5s sample on a reply that
   * may never come.
   */
  let pingSentAt: number | null = null;
  let dataChannelRttMs: number | null = null;

  const isLive = (snapshot: BrowserMediaSnapshot): boolean =>
    snapshot.phase === "streaming" && liveRound?.stream === snapshot.stream;

  const clearDeadline = (): void => {
    cancelDeadline?.();
    cancelDeadline = null;
    deadlineRound = null;
    waitingForFirstFrame = false;
  };

  /**
   * Bound both connection setup and the first frame. Once the path opens,
   * give playback its own window so slow ICE cannot spend its decode budget.
   * Hidden documents can defer decode and presentation callbacks. A deadline
   * that expires while hidden starts a fresh window when the document returns.
   */
  const armDeadline = (): void => {
    const onVisible = (): void => {
      cancelDeadline = null;
      armDeadline();
    };
    const timer = window.setTimeout(
      () => {
        cancelDeadline = null;
        if (!isDocumentVisible()) {
          const stop = subscribeDocumentVisibility(() => {
            if (!isDocumentVisible()) return;
            stop();
            onVisible();
          });
          cancelDeadline = () => {
            stop();
          };
          return;
        }
        deadlineRound = null;
        // Only a connected media path can establish a playback failure.
        // Before the path opens, let the broker try the relay.
        if (recovery !== null) entry.reportFailure("frames-stopped");
        else
          entry.reportFailure(
            waitingForFirstFrame ? "no-first-frame" : "connection-failed",
          );
      },
      deriveSpecDeadlineMs(
        VIEWER_CONTROL_PLANE_DEADLINES.firstFrame,
        options.readControlPlaneRttMs(),
      ),
    );
    cancelDeadline = () => {
      window.clearTimeout(timer);
    };
  };

  const syncDeadline = (snapshot: BrowserMediaSnapshot): void => {
    const pending =
      (snapshot.phase === "negotiating" || snapshot.phase === "streaming") &&
      snapshot.negotiationId !== null &&
      !isLive(snapshot);
    if (!pending) {
      clearDeadline();
      return;
    }
    if (
      deadlineRound === snapshot.negotiationId &&
      (waitingForFirstFrame || !snapshot.mediaPathReady)
    ) {
      return;
    }
    clearDeadline();
    deadlineRound = snapshot.negotiationId;
    waitingForFirstFrame = snapshot.mediaPathReady;
    armDeadline();
  };

  const stopStatsTimer = (): void => {
    if (statsTimer === null) return;
    statsTimer();
    statsTimer = null;
    onVideoStats(null);
  };

  /**
   * Sends one `ping` on `input-reliable`, if the channels are up and no probe
   * is already outstanding. It rides the SAME encoding human input rides
   * (a bare wire client frame), so the host parses it on the one input path -
   * `browser-video-plane-broker.ts` admits `"ping"` alongside the input kinds
   * and the screencast plane answers it over the mux as `inputPong` (the plain
   * `pong` kind never reaches this handler: the stream transport eats it).
   */
  const probeDataChannelRtt = (): void => {
    if (pingSentAt !== null) {
      // A probe still outstanding a whole cadence later got no pong - the
      // subscriber stopped accepting frames mid-flight, or the round changed
      // under it. Abandon it so one lost reply cannot retire the measurement
      // for the life of the session, but do NOT start the replacement in the
      // same breath: the `pong` frame carries no correlation id, so a late
      // reply arriving next to a fresh ping would be credited to the wrong
      // one. Skipping a tick makes that window empty instead.
      pingSentAt = null;
      return;
    }
    if (!entry.getSnapshot().inputReady) return;
    const sent = entry.sendInput(
      "input-reliable",
      JSON.stringify({ kind: "ping", hasBinaryPayload: false }),
    );
    if (sent) pingSentAt = performance.now();
  };

  const decoderStalled = (report: RTCStatsReport | null): boolean => {
    const previous = decodeProgress;
    decodeProgress = report === null ? null : readVideoDecodeProgress(report);
    // A quiet source has no complete arriving frames. Require two consecutive
    // samples of input advancing while the decoder produces nothing.
    const stalled =
      decodeProgress !== null &&
      previous !== null &&
      decodeProgress.received > previous.received &&
      decodeProgress.decoded === previous.decoded;
    decodeStalls = stalled ? decodeStalls + 1 : 0;
    return decodeStalls >= 2;
  };

  const sampleStats = (): void => {
    if (closed) return;
    const snapshot = entry.getSnapshot();
    const sampledRound = liveRound;
    if (sampledRound === null || snapshot.negotiationId === null) return;
    const negotiationId = snapshot.negotiationId;
    // Before the stats read, not after it: the probe must fire on a tick whose
    // `getStats()` rejects (teardown overlap) too, or one such tick would
    // retire the measurement. What this sample reports is therefore the
    // PREVIOUS tick's round trip - the one-cadence lag the field documents.
    probeDataChannelRtt();
    void entry
      .getStats()
      .then((report) => {
        if (closed) return;
        // A round superseded while the read was in flight: the report describes
        // a peer that is gone, and `latency` is already the NEW round's window,
        // so publishing here would date one round's stats to the other's.
        if (liveRound !== sampledRound) return;
        if (decoderStalled(report)) {
          entry.reportFailure("frames-stopped");
          return;
        }
        const reportFields =
          report === null ? null : mapWebrtcVideoStats(report);
        const sample: WebrtcVideoStatsSample | null =
          reportFields === null
            ? null
            : {
                ...reportFields,
                ...latency.summarize(),
                dataChannelRttMs,
              };
        onVideoStats(sample);
        if (sample === null) return;
        port.sendVideoStats({ negotiationId, ...sample });
      })
      .catch(() => {
        // The interval can overlap teardown by design (it stops on the next
        // `publish()`, not synchronously with the peer closing), and
        // `getStats()` on a closed connection rejects - a skipped sample,
        // not a failure worth surfacing.
      });
  };

  const syncStatsTimer = (snapshot: BrowserMediaSnapshot): void => {
    if (!isLive(snapshot)) {
      stopStatsTimer();
      return;
    }
    if (statsTimer !== null) return;
    sampleStats();
    statsTimer = startVisibleInterval({
      tick: sampleStats,
      intervalMs: STATS_SAMPLE_INTERVAL_MS,
      fireOnShow: true,
    });
  };

  const publish = (): void => {
    if (closed) return;
    const snapshot = entry.getSnapshot();
    // A restart keeps its decoded source. A replacement (even at the same
    // signaling ID) gets its own first-frame gate and measurement window.
    if (snapshot.stream !== measuredStream) {
      if (measuredStream !== null) clearDeadline();
      measuredStream = snapshot.stream;
      recovery = null;
      liveRound =
        snapshot.stream !== null &&
        options.isPresentedReplacement?.(snapshot.stream)
          ? { stream: snapshot.stream }
          : null;
      pingSentAt = null;
      dataChannelRttMs = null;
      latency = createVideoFrameLatencyWindow();
      decodeProgress = null;
      decodeStalls = 0;
    }
    syncDeadline(snapshot);
    syncStatsTimer(snapshot);
    if (snapshot.phase === "streaming") {
      onChange({
        media: snapshot.stream,
        active: isLive(snapshot) || recovery === "page",
      });
      return;
    }
    onChange(NO_VIDEO_VIEW);
  };

  const unsubscribe = entry.subscribe(publish);
  publish();

  return {
    handleServerFrame: (frame) => {
      if (frame.kind === "captureMode" && frame.mode === "jpeg") {
        entry.retireRound(port, "jpeg");
        return;
      }
      if (frame.kind === "inputPong") {
        // Nothing else on this stream sends `ping`, so an unmatched reply is
        // impossible in practice; guarding anyway keeps a stray one from
        // minting a nonsense RTT out of a stale stamp.
        if (pingSentAt === null) return;
        dataChannelRttMs = Math.max(0, performance.now() - pingSentAt);
        pingSentAt = null;
        return;
      }
      if (frame.kind === "sdpOffer") {
        // Duplicate and superseded rounds are the registry's call: it owns the
        // round in flight, and this session is not necessarily its only viewer.
        entry.acceptOffer({
          negotiationId: frame.negotiationId,
          sdp: frame.sdp,
          port,
          iceServers: frame.iceServers,
        });
        return;
      }
      if (frame.kind !== "iceCandidate") return;
      entry.acceptRemoteCandidate({
        negotiationId: frame.negotiationId,
        candidate: frame.candidate,
        sdpMid: frame.sdpMid,
        sdpMLineIndex: frame.sdpMLineIndex,
      });
    },
    expectPageFrame: (source) => {
      if (
        closed ||
        liveRound?.stream !== source ||
        entry.getSnapshot().stream !== source
      )
        return false;
      // A live surface can still have a first-decode report queued behind
      // signaling. That report must refer to the replacement page.
      entry.withdrawDecodedFrame(port, source);
      liveRound = null;
      recovery = "page";
      publish();
      return true;
    },
    noteIncompatibleFrame: (source) => {
      if (closed || entry.getSnapshot().stream !== source) return false;
      entry.withdrawDecodedFrame(port, source);
      // Before first paint the startup deadline is already running. Later
      // mismatches get one recovery window, even on a busy stream.
      if (liveRound?.stream === source || recovery === "page") {
        liveRound = null;
        recovery = "size";
        publish();
      }
      return true;
    },
    noteVideoFrame: (source, metadata) => {
      if (closed) return false;
      const snapshot = entry.getSnapshot();
      if (
        snapshot.phase !== "streaming" ||
        snapshot.negotiationId === null ||
        snapshot.stream !== source
      ) {
        return false;
      }
      latency.note(metadata);
      // Before the `liveRound` gate: a same-id ICE restart reopens the
      // registry's per-round latch, and only a fresh `live` report cancels the
      // host's restart deadline. The latch keeps this idempotent.
      entry.reportFirstDecodedFrame();
      if (liveRound?.stream !== source) {
        recovery = null;
        liveRound = { stream: source };
        publish();
      }
      return true;
    },
    resetAttachment: () => {
      entry.retireRound(port, "attachment-lost");
    },
    setSignalingHeld: (held) => entry.setSignalingHeld(port, held),
    close: () => {
      if (closed) return;
      closed = true;
      clearDeadline();
      stopStatsTimer();
      unsubscribe();
      // The registry outlives this subscription (PiP may still hold it), but
      // the reply channel does not: without this the round keeps answering
      // into a stream nobody is reading.
      entry.detachPort(port);
      media.release();
    },
  };
}
