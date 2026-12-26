import {
  BROWSER_SCREENCAST_STUN_URL,
  type BrowserScreencastIcePairType,
  type BrowserVideoPlaneFailureReason,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewNativeTabKey } from "@traycer-clients/shared/platform/browser-view";
import {
  deriveSpecDeadlineMs,
  type ControlPlaneDeadlineSpec,
} from "@traycer/protocol/host-transport/rtt-deadlines";
import { VIEWER_CONTROL_PLANE_DEADLINES } from "@/lib/browser-view/sessions/control-plane-deadlines";
// Value import against a module that imports only TYPES back from this one, so
// the cycle is erased at compile time.
import { inboundVideoJitterMs } from "@/lib/browser-view/sessions/webrtc-video-stats";
import { compositeKey } from "./browser-view-keys";

/**
 * Module-scoped registry of the video plane's peer connections, keyed host +
 * session + tab and refcounted like `visible-tile-registry`.
 *
 * A peer connection survives moving the tile to another pane or window and
 * restarting its subscription. The tile and PiP share one track through
 * separate acquires of the same connection.
 *
 * The registry knows nothing about React, about the screencast subscription,
 * or about `<video>`. Signaling reaches it through {@link WebrtcSignalPort}
 * (handed in per negotiation round, since the round is what owns the reply
 * channel) and the DOM through {@link MediaPeerFactory}.
 *
 * Liveness split - what the registry sees vs what its consumer reports:
 *
 * - The registry detects, and reports as `videoPlaneState: "failed"` itself:
 *   the track ending or muting for good, and the peer connection reaching a
 *   terminal state. Those are peer-level facts, visible without a video sink.
 * - The consumer reports in: the first decoded frame
 *   ({@link BrowserMediaEntry.reportFirstDecodedFrame}, which is a
 *   `requestVideoFrameCallback` tick on the `<video>` the registry never
 *   sees) and any sink-level failure such as the "no offer arrived"
 *   and "no first frame" deadlines ({@link BrowserMediaEntry.reportFailure}).
 *
 * Either way the registry owns the wire report, so `videoPlaneState` always
 * carries the `negotiationId` of the round it belongs to and is emitted at
 * most once per round - the host can then ignore a late "failed" from a round
 * it already abandoned.
 */

export interface WebrtcIceCandidate {
  readonly candidate: string;
  readonly sdpMid: string | null;
  readonly sdpMLineIndex: number | null;
}

interface VideoPlaneReport {
  readonly negotiationId: number;
  readonly state: "live" | "failed";
  readonly reason: BrowserVideoPlaneFailureReason | null;
  readonly detail: string | null;
}

/**
 * The narrow seam to the screencast subscription. Production implements this
 * over `BrowserScreencastStreamClient`; tests implement it with a recorder.
 */
export interface WebrtcSignalPort {
  sendSdpAnswer(input: {
    readonly negotiationId: number;
    readonly sdp: string;
    /**
     * A12: local candidates gathered before the answer shipped, batched onto
     * this frame instead of one `iceCandidate` frame each. Empty when
     * gathering hadn't produced any yet - never omitted, so an older host
     * (which ignores the field) and a new one see the same shape either way.
     */
    readonly candidates: readonly WebrtcIceCandidate[];
  }): void;
  sendIceCandidate(
    input: { readonly negotiationId: number } & WebrtcIceCandidate,
  ): void;
  sendVideoPlaneState(input: VideoPlaneReport): void;
  sendVideoStats(
    input: { readonly negotiationId: number } & WebrtcVideoStatsSample,
  ): void;
  /**
   * The subscription's measured control-plane RTT, `null` until
   * an `rttProbe` has landed. A12's batch flush window derives from it - see
   * {@link ICE_TRICKLE_BATCH_DEADLINE}.
   */
  readControlPlaneRttMs(): number | null;
}

/** The `videoStats` wire frame's payload, minus the envelope. */
export interface WebrtcVideoStatsSample {
  readonly framesDecoded: number;
  readonly framesDropped: number;
  readonly packetsLost: number;
  readonly jitterMs: number;
  readonly roundTripTimeMs: number;
  /** The rVFC-derived timings; see `video-frame-latency.ts`. */
  readonly glassToGlassMs: number | null;
  readonly glassToGlassP95Ms: number | null;
  readonly networkPlusJitterMs: number | null;
  readonly decodeCompositeMs: number | null;
  /** DataChannel-up / mux-down `ping` round trip; null until one completes. */
  readonly dataChannelRttMs: number | null;
  readonly iceCandidatePairType: BrowserScreencastIcePairType;
}

/**
 * The input DataChannels the helper (the OFFERER) creates, so they arrive here
 * through `ondatachannel` rather than being opened from this side.
 */
export type BrowserInputChannelLabel = "input-lossy" | "input-reliable";

const INPUT_CHANNEL_LABELS: readonly BrowserInputChannelLabel[] = [
  "input-lossy",
  "input-reliable",
];

function inputChannelLabel(label: string): BrowserInputChannelLabel | null {
  return INPUT_CHANNEL_LABELS.find((known): boolean => known === label) ?? null;
}

/**
 * One inbound DataChannel, adapted the same way {@link MediaPeer} adapts the
 * connection: the registry stays testable without an `RTCDataChannel`.
 */
export interface MediaDataChannel {
  readonly label: string;
  isOpen(): boolean;
  send(payload: string): void;
  close(): void;
  /** Open/close, so the registry can republish its readiness. */
  onStateChange: (() => void) | null;
}

export interface MediaPeerHandlers {
  /** A locally gathered candidate to trickle back. */
  readonly onLocalIceCandidate: (candidate: WebrtcIceCandidate) => void;
  /**
   * A12: every local candidate has been gathered
   * (`RTCPeerConnection.iceGatheringState === "complete"`). One of the two
   * batch-flush triggers, alongside the RTT-derived deadline.
   */
  readonly onIceGatheringComplete: () => void;
  /** The remote stream, once `ontrack` delivers it. */
  readonly onStream: (stream: MediaStream) => void;
  /** ICE and DTLS established a path to the sender. */
  readonly onConnected: () => void;
  /** An inbound DataChannel (the input transport). */
  readonly onDataChannel: (channel: MediaDataChannel) => void;
  /** Track death or a terminal connection state. */
  readonly onFailure: (reason: BrowserVideoPlaneFailureReason) => void;
}

/**
 * The DOM half of a negotiation round, kept behind an interface so the
 * registry is testable in jsdom (which has no `RTCPeerConnection`) with a fake
 * rather than a patched global.
 */
export interface MediaPeer {
  /**
   * setRemoteDescription(offer) -> createAnswer -> setLocalDescription. A
   * re-offer brings `renewedServers`, which the connection gathers with from
   * here on; `null` keeps the ones it was created with.
   */
  answerOffer(
    sdp: string,
    renewedServers: readonly MediaIceServer[] | null,
  ): Promise<string>;
  addRemoteCandidate(candidate: WebrtcIceCandidate): Promise<void>;
  /**
   * Passthrough to `RTCPeerConnection.getStats()` - the registry
   * stays DOM-free otherwise, so the caller (the video-plane session) maps
   * the raw report into the wire's `videoStats` shape.
   */
  getStats(): Promise<RTCStatsReport>;
  /** Stops the received tracks and closes the connection. Idempotent. */
  close(): void;
}

/**
 * The ICE servers a round negotiates against, as the host delivered them on
 * the offer (`sdpOffer.iceServers`). Empty means the host has no TURN
 * configured, and the peer falls back to its built-in STUN literal.
 */
export type MediaIceServer = {
  readonly urls: readonly string[];
  readonly username: string | null;
  readonly credential: string | null;
};

export type MediaPeerFactory = (
  handlers: MediaPeerHandlers,
  iceServers: readonly MediaIceServer[],
) => MediaPeer;

export interface BrowserMediaSnapshot {
  readonly phase: "idle" | "negotiating" | "streaming" | "failed";
  /** The round the snapshot describes; `null` before the first offer. */
  readonly negotiationId: number | null;
  /** Stable while a round streams - hand it straight to `video.srcObject`. */
  readonly stream: MediaStream | null;
  readonly failureReason: BrowserVideoPlaneFailureReason | null;
  /** The current peer has established a media path. */
  readonly mediaPathReady: boolean;
  /**
   * Both input channels of the CURRENT round are open, so
   * {@link BrowserMediaEntry.sendInput} can carry human input. Never true for
   * a superseded round - its channels are closed on arrival or at supersede.
   */
  readonly inputReady: boolean;
}

export interface BrowserMediaEntry {
  getSnapshot(): BrowserMediaSnapshot;
  /** `useSyncExternalStore`-shaped; the snapshot identity changes on change. */
  subscribe(listener: () => void): () => void;
  /**
   * Start a round. A higher `negotiationId` supersedes the round in flight
   * (its peer is closed); a lower or equal one is ignored as stale.
   */
  acceptOffer(input: {
    readonly negotiationId: number;
    readonly sdp: string;
    readonly port: WebrtcSignalPort;
    /** Delivered on the offer; empty when the host has no TURN configured. */
    readonly iceServers: readonly MediaIceServer[];
  }): void;
  acceptRemoteCandidate(
    input: { readonly negotiationId: number } & WebrtcIceCandidate,
  ): void;
  /** First `requestVideoFrameCallback` tick - reports `"live"`. */
  reportFirstDecodedFrame(): void;
  /** A held answer or signaling resume must not advertise withdrawn pixels. */
  withdrawDecodedFrame(port: WebrtcSignalPort, source: MediaStream): void;
  /** Hold the current port's pending answer and live report until it resumes. */
  setSignalingHeld(port: WebrtcSignalPort, held: boolean): void;
  /** A sink-level failure the registry cannot observe (deadlines, decode). */
  reportFailure(reason: BrowserVideoPlaneFailureReason): void;
  /** Retires the port's round. Attachment loss also releases its ID fence. */
  retireRound(port: WebrtcSignalPort, reason: "jpeg" | "attachment-lost"): void;
  /**
   * The subscription that supplied a round's reply channel is gone. The round
   * itself survives (the media is refcounted, and another viewer may still be
   * holding it), but nothing is sent on that port again - the next offer
   * brings the port that replaces it.
   */
  detachPort(port: WebrtcSignalPort): void;
  /**
   * Sends one already-encoded client frame on the current round's channel.
   * `false` (a no-op) when the channel is absent, not open, or refuses the
   * payload - the caller falls back to the mux, which is what keeps a
   * discrete frame on exactly one transport.
   */
  sendInput(label: BrowserInputChannelLabel, payload: string): boolean;
  /**
   * The current round's raw stats report, or `null` when no round is in
   * flight (the periodic sampler skips a tick rather than throwing).
   */
  getStats(): Promise<RTCStatsReport | null>;
}

/**
 * A remount releases before it re-acquires: React runs the outgoing tree's
 * effect cleanups and the incoming tree's setups in one commit, so the count
 * dips to zero and back within a tick. Closing on the trailing edge of that
 * dip would tear down exactly the connection this registry exists to keep, so
 * the last release only schedules the close. The window is generous enough to
 * also cover a remount that straddles a state update arriving off the wire.
 */
export const RELEASE_GRACE_MS = 1_000;

/**
 * A12: how long a round's local-candidate batch waits for
 * {@link MediaPeerHandlers.onIceGatheringComplete} before shipping anyway.
 * Either trigger sends the same batch once - whichever fires first.
 *
 * Derived off the measured control-plane RTT table, not a flat
 * literal: on a fast link the window should shrink (nothing worth waiting
 * for), on a slow one it should grow with the path, same as every other
 * viewer deadline. Two round trips is the STUN gather itself - one request
 * plus response, with a second for a retry/relay hop - so it tracks the thing
 * this window is actually waiting on rather than an arbitrary multiple.
 */
const ICE_TRICKLE_BATCH_DEADLINE: ControlPlaneDeadlineSpec = {
  floorMs: 150,
  roundTrips: 2,
};
const ICE_TRICKLE_BATCH_CEILING_MS = 500;

/**
 * How many gathered candidates the `sdpAnswer` frame may carry. A pathological
 * gather (many interfaces x many relays) would otherwise ship one unbounded
 * frame; the remainder is not dropped, it trickles.
 */
const ICE_ANSWER_CANDIDATE_BATCH_MAX = 256;

function iceTrickleBatchMs(rttMs: number | null): number {
  return Math.min(
    ICE_TRICKLE_BATCH_CEILING_MS,
    deriveSpecDeadlineMs(ICE_TRICKLE_BATCH_DEADLINE, rttMs),
  );
}

/**
 * Blocker fix: `connectionState: "failed"` is potentially
 * recoverable - the host may drive a same-id ICE restart on this SAME peer
 * (see `acceptOffer`'s `===` branch) - so it must not fail the round the
 * instant it fires; that races the host's restart and always wins, tearing
 * the peer down before the restart offer can land. This is how long the
 * client waits for the connection to recover on its own before giving up and
 * reporting failure. `VIEWER_CONTROL_PLANE_DEADLINES.firstFrame` is "the
 * negotiation deadline spec" is the right bound: its floor
 * alone (no RTT reading is available at peer-creation time) already covers
 * the host's own restart window, which that same spec sizes.
 */
const CONNECTION_FAILED_GRACE_MS =
  VIEWER_CONTROL_PLANE_DEADLINES.firstFrame.floorMs;

/** One offer and its reply port. ICE restarts replace this identity. */
interface RoundOffer {
  readonly sdp: string;
  readonly port: WebrtcSignalPort;
  readonly iceServers: readonly MediaIceServer[];
}

/** State of a peer, including the offer currently using it. */
interface ActiveRound {
  readonly negotiationId: number;
  readonly peer: MediaPeer;
  offer: RoundOffer;
  /** The offer whose native answer operation can currently emit ICE events. */
  answeringOffer: RoundOffer | null;
  answerTask: Promise<void> | null;
  /** Candidates that arrived before the answer set the remote description. */
  readonly pendingCandidates: WebrtcIceCandidate[];
  /** This round's input channels, by label. */
  readonly channels: Map<BrowserInputChannelLabel, MediaDataChannel>;
  remoteReady: boolean;
  reportedLive: boolean;
  decodedFrame: "awaiting" | "decoded" | "ignored";
  reportedFailed: boolean;
  /**
   * Local candidates gathered before the answer ships (A12), batched onto
   * the `sdpAnswer` frame instead of one `iceCandidate` frame each. Emptied
   * the moment the batch flushes.
   */
  readonly localCandidateBatch: WebrtcIceCandidate[];
  /** True once the batch has shipped; every later local candidate trickles individually. */
  answerSent: boolean;
  /** True once `RTCPeerConnection.iceGatheringState` reaches `"complete"`. */
  gatheringComplete: boolean;
  /** The RTT-derived flush deadline; cleared once the batch ships or the round ends. */
  flushTimer: number | null;
  /** Known only once `answerOffer()` resolves; `null` before that. */
  flushAnswer: (() => void) | null;
}

export interface RelayPeer {
  readonly entry: BrowserMediaEntry;
  readonly cancel: () => void;
  readonly promote: (stream: MediaStream) => boolean;
}

export interface BrowserMediaLease {
  readonly entry: BrowserMediaEntry;
  readonly prepareRelay: (
    port: WebrtcSignalPort,
    replacesNegotiationId: number,
  ) => RelayPeer | null;
  readonly release: () => void;
}

interface RegistryRecord {
  readonly entry: BrowserMediaEntry;
  readonly prepareRelay: BrowserMediaLease["prepareRelay"];
  readonly dispose: () => void;
  refCount: number;
  closeTimer: number | null;
}

const records = new Map<string, RegistryRecord>();
const presenceListeners = new Set<(present: boolean) => void>();

/** Whether this window holds any media entry, i.e. a video plane may be live. */
export function hasBrowserMediaEntries(): boolean {
  return records.size > 0;
}

/**
 * Edges of {@link hasBrowserMediaEntries}: `true` when the first entry is
 * created, `false` when the last one is disposed. The desktop shell keeps the
 * window rendering unseen exactly while it is `true`
 * (`desktop-background-rendering.ts`), because the receiver must keep its
 * timers and `requestVideoFrameCallback` running while covered.
 */
export function subscribeBrowserMediaPresence(
  listener: (present: boolean) => void,
): () => void {
  presenceListeners.add(listener);
  return () => {
    presenceListeners.delete(listener);
  };
}

function notifyPresence(): void {
  const present = records.size > 0;
  for (const listener of Array.from(presenceListeners)) listener(present);
}

/**
 * Three segments, deliberately - no `instanceId`, unlike the neighbouring
 * `browserPeekFrameKey`: a runtime restart is covered by the superseding offer
 * it brings, so keying on it would only cost the media its identity.
 */
export function browserMediaKeyId(key: BrowserViewNativeTabKey): string {
  return compositeKey(key.hostId, key.sessionId, key.tabId);
}

export function acquireBrowserMediaEntry(input: {
  readonly key: BrowserViewNativeTabKey;
  readonly createPeer: MediaPeerFactory;
}): BrowserMediaLease {
  const keyId = browserMediaKeyId(input.key);
  const existing = records.get(keyId);
  const record = existing ?? createRecord(input.createPeer);
  records.set(keyId, record);
  if (existing === undefined && records.size === 1) notifyPresence();
  record.refCount += 1;
  if (record.closeTimer !== null) {
    window.clearTimeout(record.closeTimer);
    record.closeTimer = null;
  }

  let released = false;
  return {
    entry: record.entry,
    prepareRelay: record.prepareRelay,
    release: () => {
      if (released) return;
      released = true;
      record.refCount -= 1;
      if (record.refCount > 0) return;
      record.closeTimer = window.setTimeout(() => {
        if (record.refCount > 0) return;
        records.delete(keyId);
        record.dispose();
        if (records.size === 0) notifyPresence();
      }, RELEASE_GRACE_MS);
    },
  };
}

/** Live keys - the registry's only observable disposal signal, read by tests. */
export function activeBrowserMediaKeyIds(): readonly string[] {
  return [...records.keys()];
}

/** Refcounts and subscribers belong to the tab. Each peer owns its signaling,
 * timers and channels until the already playing replacement is published. */
function createRecord(createPeer: MediaPeerFactory): RegistryRecord {
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  let current = createPlayback(createPeer);
  let unsubscribe = current.entry.subscribe(notify);
  let pending: Playback | null = null;
  const cancel = (): void => {
    const previous = pending;
    pending = null;
    previous?.dispose();
  };
  return {
    refCount: 0,
    closeTimer: null,
    entry: {
      getSnapshot: () => current.entry.getSnapshot(),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      acceptOffer: (offer) => current.entry.acceptOffer(offer),
      acceptRemoteCandidate: (candidate) =>
        current.entry.acceptRemoteCandidate(candidate),
      reportFirstDecodedFrame: () => current.entry.reportFirstDecodedFrame(),
      withdrawDecodedFrame: (port, source) =>
        current.entry.withdrawDecodedFrame(port, source),
      setSignalingHeld: (port, held) =>
        current.entry.setSignalingHeld(port, held),
      reportFailure: (reason) => current.entry.reportFailure(reason),
      retireRound: (port, reason) => current.entry.retireRound(port, reason),
      detachPort: (port) => current.entry.detachPort(port),
      getStats: () => current.entry.getStats(),
      sendInput: (label, payload) => current.entry.sendInput(label, payload),
    },
    prepareRelay: (port, replacesNegotiationId) => {
      if (pending !== null || !current.owns(port, replacesNegotiationId))
        return null;
      const serving = current;
      const next = createPlayback(createPeer);
      pending = next;
      return {
        entry: next.entry,
        cancel: () => {
          if (pending === next) cancel();
        },
        promote: (stream) => {
          if (
            pending !== next ||
            current !== serving ||
            !serving.owns(port, replacesNegotiationId) ||
            !next.presented(port, stream)
          )
            return false;
          pending = null;
          unsubscribe();
          current = next;
          unsubscribe = current.entry.subscribe(notify);
          notify();
          serving.dispose();
          return true;
        },
      };
    },
    dispose: () => {
      unsubscribe();
      listeners.clear();
      cancel();
      current.dispose();
    },
  };
}

interface Playback {
  readonly entry: BrowserMediaEntry;
  readonly owns: (port: WebrtcSignalPort, id: number) => boolean;
  readonly presented: (port: WebrtcSignalPort, stream: MediaStream) => boolean;
  readonly dispose: () => void;
}

function createPlayback(createPeer: MediaPeerFactory): Playback {
  const listeners = new Set<() => void>();
  let snapshot: BrowserMediaSnapshot = {
    phase: "idle",
    negotiationId: null,
    stream: null,
    failureReason: null,
    mediaPathReady: false,
    inputReady: false,
  };

  let round: ActiveRound | null = null;
  // Owns the negotiation ID fence even after a peer has failed. When the port
  // detaches, PiP can keep the old peer but the next offer starts a new round.
  let negotiationPort: WebrtcSignalPort | null = null;
  const heldPorts = new Set<WebrtcSignalPort>();
  let heldFailure: {
    readonly port: WebrtcSignalPort;
    readonly report: VideoPlaneReport;
  } | null = null;

  const publish = (next: Partial<BrowserMediaSnapshot>): void => {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const reportLive = (): void => {
    const active = round;
    const port = negotiationPort;
    if (active === null || port === null || heldPorts.has(port)) return;
    // The answer must already be on the FIFO stream. A decoded frame can
    // arrive while signaling is held, so its proof belongs to the offer.
    if (!active.answerSent || active.reportedLive) return;
    if (active.decodedFrame !== "decoded") return;
    const offer = active.offer;
    port.sendVideoPlaneState({
      negotiationId: active.negotiationId,
      state: "live",
      reason: null,
      detail: null,
    });
    if (
      round === active &&
      active.offer === offer &&
      negotiationPort === port &&
      !heldPorts.has(port)
    ) {
      active.reportedLive = true;
    }
  };

  const closeChannels = (): void => {
    for (const channel of round?.channels.values() ?? []) {
      channel.onStateChange = null;
      channel.close();
    }
    round?.channels.clear();
  };

  const syncInputReady = (): void => {
    const channels = round?.channels;
    const openChannels = INPUT_CHANNEL_LABELS.filter(
      (label) => channels?.get(label)?.isOpen() === true,
    ).length;
    const mediaPathReady = snapshot.mediaPathReady || openChannels > 0;
    const inputReady = openChannels === INPUT_CHANNEL_LABELS.length;
    if (
      mediaPathReady !== snapshot.mediaPathReady ||
      inputReady !== snapshot.inputReady
    ) {
      publish({ mediaPathReady, inputReady });
    }
  };

  const clearFlushTimer = (active: ActiveRound): void => {
    if (active.flushTimer === null) return;
    window.clearTimeout(active.flushTimer);
    active.flushTimer = null;
  };

  const flushLocalCandidates = (active: ActiveRound): void => {
    const { offer, localCandidateBatch } = active;
    const { port } = offer;
    let sent = 0;
    for (const candidate of localCandidateBatch) {
      if (
        round !== active ||
        active.offer !== offer ||
        negotiationPort !== port ||
        heldPorts.has(port)
      ) {
        break;
      }
      port.sendIceCandidate({
        negotiationId: active.negotiationId,
        ...candidate,
      });
      if (heldPorts.has(port)) break;
      sent += 1;
    }
    if (active.offer === offer) localCandidateBatch.splice(0, sent);
  };

  const closeRound = (active: ActiveRound): void => {
    closeChannels();
    clearFlushTimer(active);
    round = null;
    active.peer.close();
  };

  const fail = (
    reason: BrowserVideoPlaneFailureReason,
    detail: string | null,
  ): void => {
    const active = round;
    if (active === null || active.reportedFailed) return;
    active.reportedFailed = true;
    const port = negotiationPort;
    if (port !== null) {
      const frame: VideoPlaneReport = {
        negotiationId: active.negotiationId,
        state: "failed",
        reason,
        detail,
      };
      if (!heldPorts.has(port)) port.sendVideoPlaneState(frame);
      if (round !== active) return;
      if (negotiationPort === port && heldPorts.has(port)) {
        heldFailure = { port, report: frame };
      }
    }
    closeRound(active);
    publish({
      phase: "failed",
      stream: null,
      failureReason: reason,
      mediaPathReady: false,
      inputReady: false,
    });
  };

  /**
   * Runs one `answerOffer` round against `started`, whether this is its
   * FIRST offer or a same-id ICE-restart re-offer on the SAME peer (blocker
   * fix: the host restarts under the SAME `negotiationId`
   * rather than minting a new one, so the round is reused, not recreated).
   * Arms the A12 batch/flush machinery fresh each call.
   */
  const negotiateRound = (started: ActiveRound, restarting: boolean): void => {
    const offer = started.offer;
    const { port, sdp, iceServers } = offer;

    const isCurrent = (): boolean =>
      round === started && started.offer === offer && negotiationPort === port;

    const answer = async (): Promise<void> => {
      if (!isCurrent()) return;
      started.answeringOffer = offer;
      try {
        const answerSdp = await started.peer.answerOffer(
          sdp,
          restarting ? iceServers : null,
        );
        if (!isCurrent()) return;
        started.remoteReady = true;
        for (const candidate of started.pendingCandidates.splice(0)) {
          void started.peer.addRemoteCandidate(candidate).catch(noop);
        }
        // A12: ship the answer with whatever local candidates have already
        // gathered, at end-of-gathering or the RTT-derived deadline -
        // whichever comes first. `onIceGatheringComplete` may already have
        // fired (gathering can finish before this promise settles), in which
        // case the flush happens immediately instead of arming the timer.
        const flush = (): void => {
          if (!isCurrent() || started.answerSent || heldPorts.has(port)) return;
          clearFlushTimer(started);
          const candidates = started.localCandidateBatch.slice(
            0,
            ICE_ANSWER_CANDIDATE_BATCH_MAX,
          );
          port.sendSdpAnswer({
            negotiationId: started.negotiationId,
            sdp: answerSdp,
            candidates,
          });
          if (!isCurrent() || heldPorts.has(port)) return;
          started.answerSent = true;
          started.flushAnswer = null;
          started.localCandidateBatch.splice(0, candidates.length);
          reportLive();
          // Whatever the cap left behind rides the trickle path the answer has
          // just opened, rather than inflating one frame without bound.
          if (isCurrent()) flushLocalCandidates(started);
        };
        started.flushAnswer = flush;
        // The restart already has an established peer. Send its answer as
        // soon as SDP is ready and trickle anything still gathering.
        if (restarting || started.gatheringComplete) {
          flush();
        } else {
          started.flushTimer = window.setTimeout(
            flush,
            iceTrickleBatchMs(port.readControlPlaneRttMs()),
          );
        }
      } catch (error: unknown) {
        if (isCurrent()) fail("answer-failed", errorText(error));
      }
    };
    // The peer's SDP setters also need ordering. Even a discarded answer
    // finishes its native work before a newer offer mutates the same peer.
    const previous = started.answerTask;
    const task = previous === null ? answer() : previous.then(answer);
    started.answerTask = task;
    void task.then(() => {
      if (started.answerTask === task) started.answerTask = null;
    });
  };

  const entry: BrowserMediaEntry = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    acceptOffer: ({ negotiationId, sdp, port, iceServers }) => {
      const currentId =
        negotiationPort === null ? null : snapshot.negotiationId;
      if (currentId !== null && negotiationId < currentId) return;
      const offer: RoundOffer = { sdp, port, iceServers };
      if (round !== null && negotiationId === currentId) {
        // Blocker fix: the staleness guard used to drop
        // this outright, silently swallowing the host's same-id ICE-restart
        // re-offer. A bit-for-bit resend of the SDP this round already
        // answered is the one degenerate case left to drop - nothing
        // changed, so there is nothing to renegotiate.
        if (sdp === round.offer.sdp) return;
        const existing = round;
        clearFlushTimer(existing);
        negotiationPort = port;
        heldFailure = null;
        existing.offer = offer;
        existing.remoteReady = false;
        // The host's restart deadline is cancelled only by a fresh `live`
        // report, so the latch must reopen for the restarted round.
        existing.reportedLive = false;
        // The old peer may still present buffered pixels until the restart's
        // answer goes out. A fresh peer has no such frames.
        existing.decodedFrame = "ignored";
        existing.answerSent = false;
        existing.gatheringComplete = false;
        existing.flushAnswer = null;
        existing.localCandidateBatch.length = 0;
        negotiateRound(existing, true);
        return;
      }
      if (
        round === null &&
        negotiationId === currentId &&
        snapshot.phase !== "failed"
      ) {
        return;
      }
      if (round !== null) closeRound(round);

      // A fresh attachment can reuse a negotiation ID. Fence callbacks by
      // peer identity so a queued event from the previous peer cannot land.
      let peer: MediaPeer | null = null;
      const ownRound = (): ActiveRound | null =>
        peer !== null && round?.peer === peer ? round : null;
      peer = createPeer(
        {
          onLocalIceCandidate: (candidate) => {
            const active = ownRound();
            if (active === null || active.answeringOffer !== active.offer)
              return;
            // Batch until the answer ships. Hold any later trickle while
            // the same logical subscription is paused.
            active.localCandidateBatch.push(candidate);
            if (active.answerSent) flushLocalCandidates(active);
          },
          onIceGatheringComplete: () => {
            const active = ownRound();
            if (active === null || active.answeringOffer !== active.offer)
              return;
            active.gatheringComplete = true;
            active.flushAnswer?.();
          },
          onStream: (stream) => {
            const active = ownRound();
            if (active === null) return;
            if (snapshot.stream !== null && snapshot.stream !== stream) {
              active.decodedFrame = "awaiting";
            }
            publish({ phase: "streaming", stream });
          },
          onConnected: () => {
            if (ownRound() === null || snapshot.mediaPathReady) return;
            publish({ mediaPathReady: true });
          },
          onDataChannel: (channel) => {
            const label = inputChannelLabel(channel.label);
            const active = ownRound();
            // A channel from a superseded round (or one nothing here reads) is
            // dropped on arrival - same discipline as a stale offer.
            if (label === null || active === null) {
              channel.close();
              return;
            }
            active.channels.set(label, channel);
            channel.onStateChange = syncInputReady;
            syncInputReady();
          },
          onFailure: (reason) => {
            if (ownRound() === null) return;
            fail(reason, null);
          },
        },
        iceServers,
      );
      const started: ActiveRound = {
        negotiationId,
        offer,
        answeringOffer: null,
        answerTask: null,
        peer,
        pendingCandidates: [],
        channels: new Map<BrowserInputChannelLabel, MediaDataChannel>(),
        remoteReady: false,
        reportedLive: false,
        decodedFrame: "awaiting",
        reportedFailed: false,
        localCandidateBatch: [],
        answerSent: false,
        gatheringComplete: false,
        flushTimer: null,
        flushAnswer: null,
      };
      round = started;
      negotiationPort = port;
      heldFailure = null;
      publish({
        phase: "negotiating",
        negotiationId,
        stream: null,
        failureReason: null,
        mediaPathReady: false,
        inputReady: false,
      });
      negotiateRound(started, false);
    },

    acceptRemoteCandidate: ({ negotiationId, ...candidate }) => {
      if (round === null || round.negotiationId !== negotiationId) return;
      if (!round.remoteReady) {
        round.pendingCandidates.push(candidate);
        return;
      }
      void round.peer.addRemoteCandidate(candidate).catch(noop);
    },

    reportFirstDecodedFrame: () => {
      if (round === null) return;
      if (round.answerSent || round.decodedFrame === "awaiting") {
        round.decodedFrame = "decoded";
      }
      reportLive();
    },

    withdrawDecodedFrame: (port, source) => {
      if (
        negotiationPort !== port ||
        snapshot.stream !== source ||
        round === null ||
        round.reportedLive ||
        round.decodedFrame !== "decoded"
      )
        return;
      round.decodedFrame = "awaiting";
    },

    setSignalingHeld: (port, held) => {
      if (held) {
        heldPorts.add(port);
        return;
      }
      if (!heldPorts.delete(port)) return;
      if (negotiationPort !== port) return;
      if (heldFailure?.port === port) {
        const pending = heldFailure;
        heldFailure = null;
        port.sendVideoPlaneState(pending.report);
        if (
          heldPorts.has(port) &&
          negotiationPort === port &&
          snapshot.phase === "failed" &&
          snapshot.negotiationId === pending.report.negotiationId
        ) {
          heldFailure = pending;
        }
        return;
      }
      const active = round;
      if (active === null) return;
      if (active.answerSent) {
        reportLive();
        flushLocalCandidates(active);
      } else {
        active.flushAnswer?.();
      }
    },

    reportFailure: (reason) => {
      fail(reason, null);
    },

    retireRound: (port, reason) => {
      if (reason === "attachment-lost") heldPorts.delete(port);
      if (negotiationPort !== port) return;
      heldFailure = null;
      if (round !== null) closeRound(round);
      if (reason === "attachment-lost") negotiationPort = null;
      publish({
        phase: "idle",
        negotiationId:
          reason === "attachment-lost" ? null : snapshot.negotiationId,
        stream: null,
        failureReason: null,
        mediaPathReady: false,
        inputReady: false,
      });
    },

    detachPort: (port) => {
      if (negotiationPort === port) negotiationPort = null;
      if (heldFailure?.port === port) heldFailure = null;
      heldPorts.delete(port);
    },

    getStats: () => round?.peer.getStats() ?? Promise.resolve(null),

    sendInput: (label, payload) => {
      // Both or neither: with only one channel up, moves would take the
      // channel while the clicks they precede took the mux, and the two
      // transports have no ordering between them.
      if (!snapshot.inputReady) return false;
      const channel = round?.channels.get(label);
      if (channel === undefined || !channel.isOpen()) return false;
      try {
        channel.send(payload);
        return true;
      } catch {
        // A channel closing mid-send throws, as does a frame it does not carry
        // (`channelCarries`); the caller re-sends on the mux.
        syncInputReady();
        return false;
      }
    },
  };

  return {
    entry,
    owns: (port, id) =>
      negotiationPort === port &&
      round?.negotiationId === id &&
      round.reportedLive &&
      !heldPorts.has(port),
    presented: (port, stream) => {
      if (
        negotiationPort !== port ||
        round === null ||
        !round.answerSent ||
        heldPorts.has(port) ||
        snapshot.stream !== stream ||
        !INPUT_CHANNEL_LABELS.every((label) =>
          round?.channels.get(label)?.isOpen(),
        )
      )
        return false;
      round.decodedFrame = "decoded";
      round.reportedLive = true;
      return true;
    },
    dispose: () => {
      closeChannels();
      if (round !== null) clearFlushTimer(round);
      round?.peer.close();
      round = null;
      listeners.clear();
    },
  };
}

/**
 * The largest frame, in UTF-8 bytes, worth sending on an input channel. Over a
 * relayed path the rig's phones drained a large message at about 28 KB/s,
 * while the socket's one-way trip is about 190 ms. So a frame over about 5 KB
 * reaches the host sooner on the socket, which carries every frame anyway, and
 * on the channel it only backs up the frames after it. Taps, keys and touch
 * moves are under 1 KiB; only text longer than a paragraph goes past this.
 */
const CHANNEL_FRAME_MAX_BYTES = 4096;

/**
 * Whether `payload` goes on the channel: within `CHANNEL_FRAME_MAX_BYTES`, and
 * within the `maxMessageSize` the two ends negotiated (`null` before the
 * transport exists, `Infinity` for no limit). The check has to happen here.
 * The spec has a send over `maxMessageSize` throw, but neither phone's engine
 * does (rig A8, Android WebView Chrome 133 and iOS 27.2 WKWebView, both at
 * 262144): each accepts it, then fails it asynchronously and closes the
 * channel, which would leave input on the socket for the rest of the round.
 * A UTF-16 code unit is at most 3 UTF-8 bytes, so only a payload that could be
 * too large is encoded to measure it.
 */
function channelCarries(
  payload: string,
  maxMessageSize: number | null,
): boolean {
  const limit = Math.min(
    CHANNEL_FRAME_MAX_BYTES,
    maxMessageSize ?? Number.POSITIVE_INFINITY,
  );
  if (payload.length * 3 <= limit) return true;
  return new TextEncoder().encode(payload).byteLength <= limit;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function noop(): void {}

/**
 * A4/F6: sizes the receiver's jitter buffer off the CURRENTLY measured
 * jitter instead of trusting Chromium's constant default (30-100ms,
 * inflated further by DERP's TCP burstiness). Re-evaluated on every
 * `getStats()` read - the existing 5s sampler in `video-plane-session.ts` -
 * rather than its own timer. `jitterBufferTarget` is absent on older
 * receivers, so it is feature-detected rather than assumed from the DOM
 * typings (which declare it unconditionally).
 */
function applyAdaptiveJitterBufferTarget(
  receiver: RTCRtpReceiver | null,
  report: RTCStatsReport,
): void {
  if (receiver === null || !("jitterBufferTarget" in receiver)) return;
  const jitterMs = inboundVideoJitterMs(report);
  if (jitterMs === null) return;
  receiver.jitterBufferTarget = Math.min(200, Math.max(0, jitterMs * 2));
}

/**
 * An actual `a=rtpmap` payload line, not just the substring "h264" appearing
 * anywhere in the SDP (a `cname`/`msid`/tool banner can legitimately contain
 * it) - the payload-type digit is what makes this a real codec offer rather
 * than a coincidence.
 */
const H264_RTPMAP_PATTERN = /a=rtpmap:\d+ h264\//i;

/**
 * A4/F6: prefers H.264 over the offer's default (VP8) ANSWERER-side, and
 * only when both ends can actually use it - this engine's
 * `RTCRtpReceiver.getCapabilities` reports H.264 decode support AND the
 * offer's SDP already carries an H.264 payload (the offerer negotiates
 * whatever its own `createOffer` puts on the wire; it does not itself
 * prefer a codec - that stays the `index.html` entry point,
 * untouched here). VP8 stays the floor otherwise: `setCodecPreferences` is
 * simply never called, so the default (VP8-first) order survives. Read
 * right after `setRemoteDescription`, before `createAnswer`, since the
 * answer is what carries the preference back to the offerer.
 */
function preferH264IfCapable(
  connection: RTCPeerConnection,
  offerSdp: string,
): void {
  if (!H264_RTPMAP_PATTERN.test(offerSdp)) return;
  const capabilities = RTCRtpReceiver.getCapabilities("video");
  if (capabilities === null) return;
  const h264Codecs = capabilities.codecs.filter(
    (codec) => codec.mimeType.toLowerCase() === "video/h264",
  );
  if (h264Codecs.length === 0) return;
  const otherCodecs = capabilities.codecs.filter(
    (codec) => codec.mimeType.toLowerCase() !== "video/h264",
  );
  for (const transceiver of connection.getTransceivers()) {
    if (transceiver.receiver.track.kind !== "video") continue;
    if (typeof transceiver.setCodecPreferences !== "function") continue;
    transceiver.setCodecPreferences([...h264Codecs, ...otherCodecs]);
  }
}

/**
 * The host-delivered set (STUN + minted TURN) takes precedence; the literal is
 * only the fallback for a host with no TURN configured - and for an older host
 * that sends no `sdpOffer.iceServers` at all.
 */
function rtcIceServers(iceServers: readonly MediaIceServer[]): RTCIceServer[] {
  if (iceServers.length === 0) return [{ urls: BROWSER_SCREENCAST_STUN_URL }];
  return iceServers.map((server) => ({
    urls: [...server.urls],
    ...(server.username === null ? {} : { username: server.username }),
    ...(server.credential === null ? {} : { credential: server.credential }),
  }));
}

/**
 * The real peer. Adapting `RTCPeerConnection` here rather than exposing it is
 * what keeps the registry above DOM-free: track-death detection, the
 * end-of-candidates sentinel and track stopping all live in this function.
 */
export function createBrowserMediaPeer(
  handlers: MediaPeerHandlers,
  iceServers: readonly MediaIceServer[],
): MediaPeer {
  const connection = new RTCPeerConnection({
    iceServers: rtcIceServers(iceServers),
  });
  let stream: MediaStream | null = null;
  /** A4/F6: the video receiver, captured here so the stats sampler can tune its `jitterBufferTarget`. */
  let videoReceiver: RTCRtpReceiver | null = null;
  /**
   * Blocker fix: armed the moment `connectionState` reads
   * "failed", cleared the moment it reads anything else. "failed" is
   * potentially recoverable - the host may drive a same-id ICE restart on
   * this SAME peer - so it must not report failure the instant it fires;
   * that races the restart and always wins. `null` while unarmed.
   */
  let connectionFailedTimer: number | null = null;

  const clearConnectionFailedTimer = (): void => {
    if (connectionFailedTimer === null) return;
    window.clearTimeout(connectionFailedTimer);
    connectionFailedTimer = null;
  };

  connection.onicecandidate = (event) => {
    const candidate = event.candidate;
    if (candidate === null) return;
    handlers.onLocalIceCandidate({
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
    });
  };
  connection.onicegatheringstatechange = () => {
    if (connection.iceGatheringState !== "complete") return;
    handlers.onIceGatheringComplete();
  };
  connection.ontrack = (event) => {
    const received = event.streams.at(0);
    if (received === undefined) return;
    event.track.onended = () => {
      handlers.onFailure("track-ended");
    };
    if (event.track.kind === "video") videoReceiver = event.receiver;
    stream = received;
    handlers.onStream(received);
  };
  connection.ondatachannel = (event) => {
    const channel = event.channel;
    const adapted: MediaDataChannel = {
      label: channel.label,
      isOpen: () => channel.readyState === "open",
      send: (payload) => {
        if (!channelCarries(payload, connection.sctp?.maxMessageSize ?? null))
          throw new TypeError("Too large for the input channel");
        channel.send(payload);
      },
      close: () => {
        channel.close();
      },
      onStateChange: null,
    };
    const notify = (): void => {
      adapted.onStateChange?.();
    };
    channel.onopen = notify;
    channel.onclose = notify;
    channel.onerror = notify;
    handlers.onDataChannel(adapted);
  };
  connection.onconnectionstatechange = () => {
    const state = connection.connectionState;
    if (state === "closed") {
      // Terminal - nothing left to restart, unlike "failed" below.
      clearConnectionFailedTimer();
      handlers.onFailure("connection-closed");
      return;
    }
    if (state !== "failed") {
      // Recovered (a same-id ICE restart landing, or a transient blip
      // clearing on its own) - the grace timer's job is done.
      clearConnectionFailedTimer();
      if (state === "connected") handlers.onConnected();
      return;
    }
    if (connectionFailedTimer !== null) return;
    connectionFailedTimer = window.setTimeout(() => {
      connectionFailedTimer = null;
      handlers.onFailure("connection-failed");
    }, CONNECTION_FAILED_GRACE_MS);
  };

  return {
    answerOffer: async (sdp, renewedServers) => {
      if (renewedServers !== null)
        connection.setConfiguration({
          iceServers: rtcIceServers(renewedServers),
        });
      await connection.setRemoteDescription({ type: "offer", sdp });
      preferH264IfCapable(connection, sdp);
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      return connection.localDescription?.sdp ?? answer.sdp ?? "";
    },
    addRemoteCandidate: (candidate) => connection.addIceCandidate(candidate),
    getStats: () => {
      // Piggybacks the existing 5s stats cadence rather than a second timer -
      // see `applyAdaptiveJitterBufferTarget`. One chain, so the caller's
      // catch owns the rejection a closing connection produces.
      return connection.getStats().then((stats) => {
        applyAdaptiveJitterBufferTarget(videoReceiver, stats);
        return stats;
      });
    },
    close: () => {
      // `close()` sets `connectionState` to "closed" without dispatching the
      // event, so nothing else disarms the grace timer: left armed it would
      // report a dead peer's failure into whatever round holds its id next.
      clearConnectionFailedTimer();
      for (const track of stream?.getTracks() ?? []) track.stop();
      stream = null;
      connection.close();
    },
  };
}
