import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import { createRelayHandoff, type RelaySurfaces } from "../relay-handoff";
import type {
  BrowserMediaEntry,
  BrowserMediaLease,
  BrowserMediaSnapshot,
  RelayPeer,
  WebrtcSignalPort,
} from "../../tiles/webrtc-media-registry";

function stream(id: string): MediaStream {
  return { id } as MediaStream;
}

function entry(
  initial: BrowserMediaSnapshot,
  offeredStream: MediaStream,
  offeredInputReady: boolean,
) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const publish = (next: BrowserMediaSnapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const mediaEntry: BrowserMediaEntry = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    acceptOffer: (offer) => {
      publish({
        phase: "streaming",
        negotiationId: offer.negotiationId,
        stream: offeredStream,
        failureReason: null,
        mediaPathReady: true,
        inputReady: offeredInputReady,
      });
    },
    acceptRemoteCandidate: () => {},
    reportFirstDecodedFrame: () => {},
    withdrawDecodedFrame: () => {},
    setSignalingHeld: () => {},
    reportFailure: () => {},
    retireRound: () => {},
    detachPort: () => {},
    sendInput: () => true,
    getStats: () => Promise.resolve(null),
  };
  return { mediaEntry, publish };
}

function signalPort(): WebrtcSignalPort {
  return {
    sendSdpAnswer: () => {},
    sendIceCandidate: () => {},
    sendVideoPlaneState: () => {},
    sendVideoStats: () => {},
    readControlPlaneRttMs: () => null,
  };
}

function setup(candidateInputReady: boolean) {
  const port = signalPort();
  const currentStream = stream("current");
  const replacementStream = stream("replacement");
  const current = entry(
    {
      phase: "streaming",
      negotiationId: 7,
      stream: currentStream,
      failureReason: null,
      mediaPathReady: true,
      inputReady: true,
    },
    currentStream,
    true,
  );
  const next = entry(
    {
      phase: "idle",
      negotiationId: null,
      stream: null,
      failureReason: null,
      mediaPathReady: false,
      inputReady: false,
    },
    replacementStream,
    candidateInputReady,
  );
  const timeline: string[] = [];
  let pending: RelayPeer | null = null;
  const peer: RelayPeer = {
    entry: next.mediaEntry,
    cancel: () => {
      timeline.push("cancel");
      pending = null;
    },
    promote: (promoted) => {
      timeline.push("promote");
      if (promoted !== replacementStream || pending !== peer) return false;
      current.publish({
        phase: "streaming",
        negotiationId: 8,
        stream: replacementStream,
        failureReason: null,
        mediaPathReady: true,
        inputReady: true,
      });
      pending = null;
      return true;
    },
  };
  const media: BrowserMediaLease = {
    entry: current.mediaEntry,
    prepareRelay: (candidatePort, replacesNegotiationId) => {
      if (
        candidatePort !== port ||
        replacesNegotiationId !== 7 ||
        pending !== null
      )
        return null;
      pending = peer;
      next.publish({
        phase: "idle",
        negotiationId: null,
        stream: null,
        failureReason: null,
        mediaPathReady: false,
        inputReady: false,
      });
      return peer;
    },
    release: () => {},
  };
  const sent: string[] = [];
  const surfaces: RelaySurfaces[] = [];
  const serving = attachPreparedVideo(() => {});
  let epoch: number | null = 9;
  const relay = createRelayHandoff({
    media,
    port,
    send: (frame) => {
      sent.push(frame.kind);
      timeline.push(frame.kind);
    },
    servingVideo: () => serving.video,
    visible: () => true,
    viewport: () => ({ width: 1280, height: 720 }),
    epoch: () => epoch,
    adoptMark: () => timeline.push("adoptMark"),
    surfaces: (nextSurfaces) => surfaces.push(nextSurfaces),
    bindInput: () => timeline.push("bindInput"),
  });
  return {
    currentStream,
    serving,
    setCandidateInputReady: (value: boolean) => {
      next.publish({ ...next.mediaEntry.getSnapshot(), inputReady: value });
    },
    current,
    media,
    next,
    replacementStream,
    port,
    peer,
    relay,
    sent,
    surfaces,
    timeline,
    setEpoch: (value: number | null) => {
      epoch = value;
    },
  };
}

function attachPreparedVideo(
  prepare: (video: HTMLVideoElement | null) => void,
) {
  const video = document.createElement("video");
  const callbacks: VideoFrameRequestCallback[] = [];
  let paused = false;
  Object.defineProperties(video, {
    srcObject: { value: null, writable: true },
    paused: { get: () => paused },
    ended: { value: false },
    error: { value: null },
    readyState: { value: 4 },
    videoWidth: { value: 1280 },
    videoHeight: { value: 720 },
    requestVideoFrameCallback: {
      value: (callback: VideoFrameRequestCallback) => {
        callbacks.push(callback);
        return callbacks.length;
      },
    },
    cancelVideoFrameCallback: { value: vi.fn() },
    play: { value: () => Promise.resolve() },
  });
  document.body.append(video);
  prepare(video);
  const draw = (
    presentationTime: number,
    captureTime: number | undefined,
  ): void => {
    const callback = callbacks.shift();
    if (callback === undefined)
      throw new Error("no frame callback was registered");
    const metadata = {
      expectedDisplayTime: presentationTime,
      ...(captureTime === undefined ? {} : { captureTime }),
      height: 720,
      presentationTime,
      mediaTime: presentationTime,
      presentedFrames: 1,
      processingDuration: 0,
      width: 1280,
    } satisfies VideoFrameCallbackMetadata;
    callback(1, metadata);
  };
  return {
    video,
    draw,
    setPaused: (value: boolean) => {
      paused = value;
    },
  };
}

function offer(
  negotiationId: number,
): Extract<BrowserScreencastServerFrame, { kind: "sdpOffer" }> {
  return {
    kind: "sdpOffer",
    hasBinaryPayload: false,
    negotiationId,
    replacesNegotiationId: 7,
    sdp: "offer",
    iceServers: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("relay handoff", () => {
  it("promotes when the serving and candidate pictures stay static", () => {
    const harness = setup(true);

    expect(harness.relay.handle(offer(8))).toBe(true);
    expect(harness.next.mediaEntry.getSnapshot()).toMatchObject({
      negotiationId: 8,
      inputReady: true,
      stream: harness.replacementStream,
    });
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    expect(harness.sent).toEqual([]);

    expect(
      harness.relay.handle({
        kind: "videoMark",
        hasBinaryPayload: false,
        negotiationId: 7,
        epoch: 9,
        rtpTimestamp: null,
      }),
    ).toBe(false);
    expect(
      harness.relay.handle({
        kind: "videoMark",
        hasBinaryPayload: false,
        negotiationId: 8,
        epoch: 8,
        rtpTimestamp: null,
      }),
    ).toBe(true);
    expect(harness.sent).toEqual([]);

    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    expect(prepare).not.toBeNull();
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, 100);
    prepared.draw(1, 100);

    expect(harness.timeline).toEqual(["bindInput", "relayReady"]);
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    expect(prepared.video.srcObject).toBe(harness.replacementStream);

    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 0,
    });

    expect(harness.timeline).toEqual([
      "bindInput",
      "relayReady",
      "promote",
      "adoptMark",
      "relayPromoted",
      "bindInput",
    ]);
    expect(harness.surfaces.at(-1)).toEqual({ active: 1, prepare: null });
    expect(harness.current.mediaEntry.getSnapshot()).toMatchObject({
      negotiationId: 8,
      stream: harness.replacementStream,
    });
    expect(harness.sent).toEqual(["relayReady", "relayPromoted"]);
    prepared.video.remove();
  });

  it("does not promote a candidate picture 500 ms behind the serving picture", () => {
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);

    harness.serving.draw(501, undefined);
    prepared.draw(1, undefined);

    expect(harness.sent).toEqual([]);
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 0,
    });
    expect(harness.sent).toEqual(["relayCancel"]);
    expect(harness.current.mediaEntry.getSnapshot()).toMatchObject({
      negotiationId: 7,
      stream: harness.currentStream,
    });
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("waits for a fresh candidate picture when its channels open after a stale frame", () => {
    const harness = setup(false);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);

    harness.serving.draw(501, undefined);
    prepared.draw(1, undefined);
    harness.setCandidateInputReady(true);
    expect(harness.sent).toEqual([]);

    prepared.draw(501, undefined);
    expect(harness.sent).toEqual(["relayReady"]);
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("rechecks picture freshness when a ready handoff is committed later", () => {
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);

    harness.serving.draw(501, undefined);
    prepared.draw(501, undefined);
    expect(harness.sent).toEqual(["relayReady"]);
    harness.serving.draw(602, undefined);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 0,
    });

    expect(harness.sent).toEqual(["relayReady", "relayCancel"]);
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    expect(harness.current.mediaEntry.getSnapshot()).toMatchObject({
      negotiationId: 7,
      stream: harness.currentStream,
    });
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("promotes on a fresh candidate capture time before the catch-up deadline", () => {
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, 1000);
    prepared.draw(1, 0);
    expect(harness.sent).toEqual(["relayReady"]);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 1000,
    });

    for (let frame = 1; frame < 10; frame += 1) {
      prepared.draw(frame + 1, frame * 100);
      expect(harness.sent).toEqual(["relayReady"]);
    }
    prepared.draw(11, 1000);

    expect(harness.sent).toEqual(["relayReady", "relayPromoted"]);
    expect(harness.current.mediaEntry.getSnapshot()).toMatchObject({
      negotiationId: 8,
      stream: harness.replacementStream,
    });
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it.each(["serving", "candidate"] as const)(
    "promotes a valid static picture at the catch-up margin when the %s capture time is unavailable",
    (missingSide) => {
      vi.useFakeTimers();
      const harness = setup(true);
      harness.relay.handle(offer(8));
      harness.relay.handle({
        kind: "videoMark",
        hasBinaryPayload: false,
        negotiationId: 8,
        epoch: 9,
        rtpTimestamp: null,
      });
      const prepare = harness.surfaces.at(-1)?.prepare;
      if (prepare === null || prepare === undefined)
        throw new Error("replacement surface was not offered");
      const prepared = attachPreparedVideo(prepare);
      harness.serving.draw(1, missingSide === "serving" ? undefined : 100);
      prepared.draw(1, missingSide === "candidate" ? undefined : 100);
      expect(harness.sent).toEqual(["relayReady"]);
      harness.relay.handle({
        kind: "relayCommit",
        hasBinaryPayload: false,
        negotiationId: 8,
        replacesNegotiationId: 7,
        catchUpMs: 1000,
      });

      vi.advanceTimersByTime(999);
      expect(harness.sent).toEqual(["relayReady"]);
      vi.advanceTimersByTime(1);

      expect(harness.sent).toEqual(["relayReady", "relayPromoted"]);
      expect(harness.surfaces.at(-1)).toEqual({ active: 1, prepare: null });
      prepared.video.remove();
      harness.serving.video.remove();
    },
  );

  it("catches a moving candidate up before the 100 ms target", () => {
    vi.useFakeTimers();
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, 1000);
    prepared.draw(1, 900);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 100,
    });

    for (let frame = 1; frame <= 10; frame += 1) {
      vi.advanceTimersByTime(9);
      harness.serving.draw(frame + 1, 1000 + frame * 90);
      prepared.draw(frame + 1, 900 + frame * 100);
      if (frame < 10) expect(harness.sent).toEqual(["relayReady"]);
    }

    expect(harness.sent).toEqual(["relayReady", "relayPromoted"]);
    expect(vi.getTimerCount()).toBe(0);
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("cancels a static candidate that pauses before the catch-up margin", () => {
    vi.useFakeTimers();
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, undefined);
    prepared.draw(1, undefined);
    expect(harness.sent).toEqual(["relayReady"]);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 1000,
    });
    prepared.setPaused(true);
    vi.advanceTimersByTime(1000);

    expect(harness.sent).toEqual(["relayReady", "relayCancel"]);
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    expect(harness.current.mediaEntry.getSnapshot().stream).toBe(
      harness.currentStream,
    );
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("uses the committed margin after transit has already consumed catch-up time", () => {
    vi.useFakeTimers();
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, 1000);
    prepared.draw(1, 0);
    expect(harness.sent).toEqual(["relayReady"]);
    vi.advanceTimersByTime(1001);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 1000,
    });

    expect(harness.sent).toEqual(["relayReady", "relayPromoted"]);
    expect(harness.current.mediaEntry.getSnapshot().stream).toBe(
      harness.replacementStream,
    );
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("clears the catch-up timer when the host cancels after commit", () => {
    vi.useFakeTimers();
    const harness = setup(true);
    harness.relay.handle(offer(8));
    harness.relay.handle({
      kind: "videoMark",
      hasBinaryPayload: false,
      negotiationId: 8,
      epoch: 9,
      rtpTimestamp: null,
    });
    const prepare = harness.surfaces.at(-1)?.prepare;
    if (prepare === null || prepare === undefined)
      throw new Error("replacement surface was not offered");
    const prepared = attachPreparedVideo(prepare);
    harness.serving.draw(1, 1000);
    prepared.draw(1, 0);
    harness.relay.handle({
      kind: "relayCommit",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
      catchUpMs: 1000,
    });
    harness.relay.handle({
      kind: "relayCancel",
      hasBinaryPayload: false,
      negotiationId: 8,
      replacesNegotiationId: 7,
    });
    vi.advanceTimersByTime(1000);

    expect(harness.sent).toEqual(["relayReady"]);
    expect(harness.surfaces.at(-1)?.active).toBe(0);
    expect(harness.current.mediaEntry.getSnapshot().stream).toBe(
      harness.currentStream,
    );
    prepared.video.remove();
    harness.serving.video.remove();
  });

  it("cancels on a changed viewport epoch and rejects a second pending subscriber", () => {
    const harness = setup(true);
    const secondSent: string[] = [];
    const second = createRelayHandoff({
      media: harness.media,
      port: harness.port,
      send: (frame) => secondSent.push(frame.kind),
      visible: () => true,
      viewport: () => ({ width: 1280, height: 720 }),
      epoch: () => 9,
      servingVideo: () => harness.serving.video,
      adoptMark: () => {},
      surfaces: () => {},
      bindInput: () => {},
    });

    harness.relay.handle(offer(8));
    second.handle(offer(9));
    expect(secondSent).toEqual(["relayCancel"]);
    expect(harness.sent).toEqual([]);

    harness.setEpoch(10);
    harness.relay.handle({
      kind: "viewportEpoch",
      hasBinaryPayload: false,
      epoch: 10,
      logicalViewport: null,
    });

    expect(harness.sent).toEqual(["relayCancel"]);
    expect(harness.timeline).toEqual(["cancel", "relayCancel"]);
    expect(harness.surfaces.at(-1)).toEqual({ active: 0, prepare: null });
    expect(harness.current.mediaEntry.getSnapshot().stream).toBe(
      harness.currentStream,
    );
  });
});
