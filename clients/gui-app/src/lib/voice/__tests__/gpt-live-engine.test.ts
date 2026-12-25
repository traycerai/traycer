import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  VoiceEngineError,
  type VoiceEngine,
  type VoiceEngineConnectInput,
  type VoiceEngineEvents,
} from "../engine";
import {
  SESSION_STARTED_TIMEOUT_MS,
  createGptLiveEngine,
  type GptLiveDataChannel,
  type GptLivePeer,
} from "../gpt-live-engine";

interface FakeChannel extends GptLiveDataChannel {
  readyState: RTCDataChannelState;
  send: Mock<(data: string) => void>;
}

interface FakePeer extends GptLivePeer {
  connectionState: RTCPeerConnectionState;
  setRemoteDescription: Mock<() => Promise<void>>;
  close: Mock<() => void>;
}

function setup() {
  const channel: FakeChannel = {
    readyState: "open",
    send: vi.fn<(data: string) => void>(),
    onmessage: null,
    onclose: null,
  };
  const peer: FakePeer = {
    iceGatheringState: "complete",
    connectionState: "connected",
    localDescription: { sdp: "local-offer" },
    ontrack: null,
    onconnectionstatechange: null,
    createDataChannel: () => channel,
    addTrack: () => undefined,
    createOffer: () => Promise.resolve({ type: "offer", sdp: "raw-offer" }),
    setLocalDescription: () => Promise.resolve(),
    setRemoteDescription: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    close: vi.fn<() => void>(),
  };
  const events = {
    onInputTranscriptDelta:
      vi.fn<VoiceEngineEvents["onInputTranscriptDelta"]>(),
    onOutputTranscriptDelta:
      vi.fn<VoiceEngineEvents["onOutputTranscriptDelta"]>(),
    onDelegationCreated: vi.fn<VoiceEngineEvents["onDelegationCreated"]>(),
    onAppendRefused: vi.fn<VoiceEngineEvents["onAppendRefused"]>(),
    onUsage: vi.fn<VoiceEngineEvents["onUsage"]>(),
    onClosed: vi.fn<VoiceEngineEvents["onClosed"]>(),
  };
  const engine = createGptLiveEngine({
    createPeer: () => peer,
  });
  const exchangeSdp = vi.fn<(offer: string) => Promise<string>>(() =>
    Promise.resolve("the-answer"),
  );
  const push = (event: Record<string, unknown>): void => {
    channel.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  };
  const connect = async (): Promise<void> => {
    const connecting = engine.connect({
      micTrack: { kind: "audio" } as MediaStreamTrack,
      exchangeSdp,
      onRemoteAudio: () => undefined,
      events,
    });
    // Let the offer exchange reach the wait for `session.started`.
    await vi.waitFor(() => {
      expect(peer.setRemoteDescription).toHaveBeenCalled();
    });
    push({ type: "session.started" });
    await connecting;
  };
  return { engine, channel, peer, events, exchangeSdp, push, connect };
}

describe("createGptLiveEngine", () => {
  it("exchanges the offer and resolves connect on session.started", async () => {
    const { exchangeSdp, peer, connect } = setup();

    await connect();

    expect(exchangeSdp).toHaveBeenCalledWith("local-offer");
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({
      type: "answer",
      sdp: "the-answer",
    });
  });

  it("delivers transcript deltas, delegations and usage to the events", async () => {
    const { events, push, connect } = setup();
    await connect();

    push({
      type: "session.input_transcript.delta",
      delta: "hel",
      start_ms: 1_200,
      end_ms: 1_500,
    });
    push({
      type: "session.output_transcript.delta",
      delta: "hi",
      start_ms: 2_000,
      end_ms: 2_400,
    });
    push({ type: "session.delegation.created", delegation: { id: "d-1" } });
    push({
      type: "session.usage.updated",
      usage: { seconds: 12 },
      context_window: { usage_ratio: 0.4 },
    });

    // The person's words by when they began, the voice's by when they ended.
    expect(events.onInputTranscriptDelta).toHaveBeenCalledWith("hel", 1_200);
    expect(events.onOutputTranscriptDelta).toHaveBeenCalledWith("hi", 2_400);
    expect(events.onDelegationCreated).toHaveBeenCalledWith("d-1");
    expect(events.onUsage).toHaveBeenCalledWith({
      seconds: 12,
      contextUsageRatio: 0.4,
    });
  });

  it("gives no time for a transcript the vendor did not time", async () => {
    const { events, push, connect } = setup();
    await connect();

    push({ type: "session.input_transcript.delta", delta: "hel" });
    push({ type: "session.output_transcript.delta", delta: "hi" });

    expect(events.onInputTranscriptDelta).toHaveBeenCalledWith("hel", null);
    expect(events.onOutputTranscriptDelta).toHaveBeenCalledWith("hi", null);
  });

  it("sends commentary to be read word for word, under the delegation id and an id of its own", async () => {
    const { engine, channel, connect } = setup();
    await connect();

    const first = engine.appendCommentary("it is done", "d-1");
    const second = engine.appendCommentary("and tested", null);

    expect(second).not.toBe(first);
    expect(
      channel.send.mock.calls.map(([data]): unknown => JSON.parse(data)),
    ).toEqual([
      {
        type: "session.commentary.append",
        event_id: first,
        delegation_id: "d-1",
        content: "Read aloud, word for word: it is done",
      },
      {
        type: "session.commentary.append",
        event_id: second,
        delegation_id: null,
        content: "Read aloud, word for word: and tested",
      },
    ]);
  });

  it("reports an error that names an append as that append refused, and no other error", async () => {
    const { events, push, connect } = setup();
    await connect();

    push({ type: "error", error: { code: "too_long" } });
    expect(events.onAppendRefused).not.toHaveBeenCalled();
    push({
      type: "error",
      error: { code: "too_long", client_event_id: "append_7" },
    });

    expect(events.onAppendRefused.mock.calls).toEqual([["append_7"]]);
  });

  it("close sends session.close and reports the app close once on session.closed", async () => {
    const { engine, channel, peer, events, push, connect } = setup();
    await connect();

    void engine.close();
    expect(JSON.parse(channel.send.mock.calls[0]?.[0] ?? "")).toEqual({
      type: "session.close",
    });
    expect(events.onClosed).not.toHaveBeenCalled();

    push({ type: "session.closed" });
    push({ type: "session.closed" });

    expect(events.onClosed).toHaveBeenCalledTimes(1);
    expect(events.onClosed).toHaveBeenCalledWith("app");
    expect(peer.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { when: "under a live peer", closing: false, reason: "connection" },
    { when: "during the app's own close", closing: true, reason: "app" },
  ])(
    "reports $reason and closes the peer when the channel closes $when",
    async ({ closing, reason }) => {
      const { engine, channel, peer, events, connect } = setup();
      await connect();
      if (closing) void engine.close();

      channel.onclose?.(new Event("close"));

      expect(events.onClosed.mock.calls).toEqual([[reason]]);
      expect(peer.close).toHaveBeenCalledTimes(1);
    },
  );

  it("reports a vendor-initiated close as vendor", async () => {
    const { events, push, connect } = setup();
    await connect();

    push({ type: "session.closed" });

    expect(events.onClosed).toHaveBeenCalledWith("vendor");
  });

  it("rejects connect and reports failed when the exchange fails", async () => {
    const { engine, events, exchangeSdp } = setup();
    exchangeSdp.mockRejectedValueOnce(new Error("402"));

    await expect(
      engine.connect({
        micTrack: { kind: "audio" } as MediaStreamTrack,
        exchangeSdp,
        onRemoteAudio: () => undefined,
        events,
      }),
    ).rejects.toThrow("402");
    expect(events.onClosed).toHaveBeenCalledWith("failed");
  });
});

/** What a held step and its ending need of {@link setup}. */
interface Setup {
  readonly engine: VoiceEngine;
  readonly channel: FakeChannel;
  readonly peer: FakePeer;
  readonly exchangeSdp: (offer: string) => Promise<string>;
}

/** Lets every already-settled promise continuation run. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function connectInput(
  events: VoiceEngineEvents,
  exchangeSdp: (offer: string) => Promise<string>,
): VoiceEngineConnectInput {
  return {
    micTrack: { kind: "audio" } as MediaStreamTrack,
    exchangeSdp,
    onRemoteAudio: () => undefined,
    events,
  };
}

describe("createGptLiveEngine lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports app, not connection, when the peer fails while the app's close is pending", async () => {
    const t = setup();
    await t.connect();

    void t.engine.close();
    t.peer.connectionState = "failed";
    t.peer.onconnectionstatechange?.(new Event("connectionstatechange"));

    expect(t.events.onClosed).toHaveBeenCalledTimes(1);
    expect(t.events.onClosed).toHaveBeenCalledWith("app");
  });

  it("resolves close only after session.closed, with onClosed already fired", async () => {
    const t = setup();
    await t.connect();
    const order: string[] = [];
    t.events.onClosed.mockImplementation(() => order.push("closed"));

    const closing = t.engine.close().then(() => order.push("resolved"));
    await Promise.resolve();
    expect(order).toEqual([]);

    t.push({ type: "session.closed" });
    await closing;

    expect(order).toEqual(["closed", "resolved"]);
    expect(t.peer.close).toHaveBeenCalledTimes(1);
  });

  it("resolves close after the two second fallback when the vendor never confirms", async () => {
    vi.useFakeTimers();
    const t = setup();
    const connecting = t.engine.connect(connectInput(t.events, t.exchangeSdp));
    await flush();
    t.push({ type: "session.started" });
    await connecting;
    const order: string[] = [];
    t.events.onClosed.mockImplementation(() => order.push("closed"));

    const closing = t.engine.close().then(() => order.push("resolved"));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(order).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(order).toEqual(["closed", "resolved"]);
    expect(t.events.onClosed).toHaveBeenCalledWith("app");
  });

  it("does not start a session whose session.started comes after its close was sent", async () => {
    vi.useFakeTimers();
    const t = setup();
    const outcome = t.engine
      .connect(connectInput(t.events, t.exchangeSdp))
      .then(
        () => "resolved",
        (error: unknown) => error,
      );
    await flush();
    expect(t.peer.setRemoteDescription).toHaveBeenCalled();

    const closing = t.engine.close();
    t.push({ type: "session.started" });
    // A session that had started would have resolved `connect` by now.
    await flush();
    t.push({ type: "session.closed" });
    await closing;

    expect(await outcome).toBeInstanceOf(VoiceEngineError);
    expect(t.events.onClosed.mock.calls).toEqual([["app"]]);
  });

  /** A handshake step held out, and what it does once the engine is gone. */
  interface HeldStep {
    readonly exchange: (offer: string) => Promise<string>;
    readonly settleLate: () => void;
  }

  it.each([
    {
      step: "createOffer",
      ending: "the peer fails",
      reason: "failed",
      hold: (t: Setup, reached: () => void): HeldStep => {
        const held = Promise.withResolvers<RTCSessionDescriptionInit>();
        t.peer.createOffer = () => {
          reached();
          return held.promise;
        };
        return {
          exchange: t.exchangeSdp,
          settleLate: () => held.reject(new Error("the offer failed late")),
        };
      },
      end: (t: Setup): void => {
        t.peer.connectionState = "failed";
        t.peer.onconnectionstatechange?.(new Event("connectionstatechange"));
      },
    },
    {
      step: "exchangeSdp",
      ending: "the app closes",
      reason: "app",
      hold: (t: Setup, reached: () => void): HeldStep => {
        // With the channel not open yet, a close has nothing to wait for.
        t.channel.readyState = "connecting";
        const held = Promise.withResolvers<string>();
        return {
          exchange: () => {
            reached();
            return held.promise;
          },
          settleLate: () => held.resolve("late-answer"),
        };
      },
      end: (t: Setup): void => {
        void t.engine.close();
      },
    },
  ])(
    "rejects connect at once when $ending with $step still out, and the step changes nothing later",
    async ({ hold, end, reason }) => {
      const unhandled: unknown[] = [];
      const own = new Error("the test's own rejection");
      const ownArrived = Promise.withResolvers<void>();
      const onUnhandled = (rejection: unknown): void => {
        unhandled.push(rejection);
        if (rejection === own) ownArrived.resolve();
      };
      // The runner's own listeners would fail the run on the rejection below.
      const runnersListeners = process.listeners("unhandledRejection");
      process.removeAllListeners("unhandledRejection");
      process.on("unhandledRejection", onUnhandled);
      try {
        const t = setup();
        const reached = Promise.withResolvers<void>();
        const held = hold(t, () => reached.resolve());
        const outcome = t.engine
          .connect(connectInput(t.events, held.exchange))
          .then(
            () => "resolved",
            (error: unknown) => error,
          );
        await reached.promise;

        end(t);
        expect(await outcome).toBeInstanceOf(VoiceEngineError);
        held.settleLate();
        // Rejections are reported in order: with this one here, any the engine
        // left has arrived.
        void Promise.reject(own);
        await ownArrived.promise;

        expect(unhandled).toEqual([own]);
        expect(t.events.onClosed.mock.calls).toEqual([[reason]]);
        expect(t.peer.setRemoteDescription).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", onUnhandled);
        for (const listener of runnersListeners) {
          process.on("unhandledRejection", listener);
        }
      }
    },
  );

  it("rejects connect and reports failed when session.started never arrives", async () => {
    vi.useFakeTimers();
    const t = setup();
    const outcome = t.engine
      .connect(connectInput(t.events, t.exchangeSdp))
      .then(
        () => "resolved",
        (error: unknown) => error,
      );
    await flush();
    expect(t.peer.setRemoteDescription).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SESSION_STARTED_TIMEOUT_MS - 1);
    expect(t.events.onClosed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(Error);
    expect(t.events.onClosed).toHaveBeenCalledTimes(1);
    expect(t.events.onClosed).toHaveBeenCalledWith("failed");
    expect(t.peer.close).toHaveBeenCalled();
  });

  it("delivers onClosed(failed) before connect rejects with the exchange's error as EXCHANGE_FAILED", async () => {
    const t = setup();
    const order: string[] = [];
    t.events.onClosed.mockImplementation((reason) =>
      order.push(`closed:${reason}`),
    );
    t.exchangeSdp.mockRejectedValueOnce(new Error("402"));

    const failure = await t.engine
      .connect(connectInput(t.events, t.exchangeSdp))
      .then(
        () => null,
        (error: unknown) => {
          order.push("rejected");
          return error;
        },
      );

    expect(order).toEqual(["closed:failed", "rejected"]);
    expect(failure).toBeInstanceOf(VoiceEngineError);
    expect(failure).toMatchObject({ code: "EXCHANGE_FAILED", message: "402" });
  });
});
