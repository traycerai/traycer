import { it, expect, vi } from "vitest";
import { ChatStreamClient } from "../chat-stream-client";
import {
  chatPartReader,
  type ChatPartDestination,
} from "../chat-part-receiver";
import {
  IDS,
  OPENING,
  noopCallbacks,
  StubStreamSession,
  stubClientAtVersion,
} from "./chat-stream-client-test-support";
import { encoder, parts, snapshot, range } from "./chat-part-fixture";
import type { ChatPartPurpose } from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import type { ServerFrameHandler } from "../i-stream-session";
function client(accept: boolean) {
  return withCapacity(accept, 32 * 1024 * 1024);
}
function withCapacity(accept: boolean, capacity: number) {
  const v = { major: 1, minor: 76 };
  const session = new StubStreamSession(v);
  let receive: ServerFrameHandler = () => {
    throw new Error("Not attached");
  };
  session.onServerFrame = (handler) => {
    receive = handler;
  };
  const restart = vi.fn(),
    close = vi.fn();
  const committed: string[] = [];
  const onActionAck = vi.fn();
  const commit: ChatPartDestination["commit"] = (frame, purpose, apply) => {
    if (accept) apply();
    committed.push(
      frame.kind + (purpose.type === "state" ? purpose.through : ""),
    );
    return accept;
  };
  const release = vi.fn();
  const reserveDecode = vi.fn((_size: number): (() => void) | null => release);
  const partsReader = chatPartReader(
    () => ({ ...IDS, capacity, commit, close, reserveDecode }),
    restart,
  );
  const chat = new ChatStreamClient({
    ...IDS,
    callbacks: noopCallbacks({
      parts: partsReader,
      onActionAck,
      openingTranscript: {
        wanted: () => true,
        onFrame: vi.fn(),
        onState: vi.fn(),
      },
    }),
    wsStreamClient: {
      getMethodSchemaVersion: () => v,
      subscribe: () => session,
      subscribeWithParamsProvider: (_method, provider) => {
        expect(provider(v)).toMatchObject({ parts: { attempt: 1 } });
        return session;
      },
    },
  });
  function deliver(t: ReturnFixture) {
    for (const f of t.frames)
      receive(
        {
          kind: "turnData",
          attempt: 1,
          generation: 3,
          hasBinaryPayload: true,
          packet: f.packet,
        },
        f.bytes,
      );
  }
  function signal(packet: object) {
    receive(
      {
        kind: "turnData",
        attempt: 1,
        generation: 3,
        hasBinaryPayload: false,
        packet,
      },
      null,
    );
  }
  function send(transfer: number, purpose: ChatPartPurpose, body: object) {
    deliver(
      parts(transfer, purpose, [
        {
          bytes: encoder.encode(JSON.stringify(body)),
          held: false,
          slot: transfer,
        },
      ]),
    );
  }
  function bootstrap() {
    send(1, { type: "snapshot", through: 0 }, snapshot());
  }
  return {
    chat,
    close,
    committed,
    reserveDecode,
    release,
    receive,
    onActionAck,
    restart,
    deliver,
    signal,
    send,
    bootstrap,
    controls: () => session.sent.map((f) => f.control),
  };
}
type ReturnFixture = {
  frames: readonly { packet: object; bytes: Uint8Array }[];
};
const tail = { type: "range", requestId: "range-1", at: 0 } as const;
const change = {
  kind: "skeletonChunk",
  ...IDS,
  hasBinaryPayload: false,
  chunk: { epoch: 0, fromOrdinal: 0, entries: [], isFinal: true },
};
const applied = { type: "applied", generation: 3, bootstrap: 1, through: 0 };
it("answers a lost Applied for an empty cut without committing twice", () => {
  const c = client(true);
  c.bootstrap();
  expect(c.committed).toEqual(["snapshot"]);
  expect(c.controls().at(-1)).toEqual(applied);
  c.signal({ type: "probe", bootstrap: 1, through: 0 });
  expect(c.controls().at(-1)).toEqual(applied);
  expect(
    c.controls().filter((v) => JSON.stringify(v) === JSON.stringify(applied)),
  ).toHaveLength(2);
  expect(c.committed).toEqual(["snapshot"]);
  c.chat.close();
});
it("does not send Applied when the store refuses the bootstrap", () => {
  const c = client(false);
  c.bootstrap();
  expect(c.controls()).not.toContainEqual(applied);
  expect(c.restart).toHaveBeenCalledOnce();
  expect(c.close).toHaveBeenCalledOnce();
  c.chat.close();
});
it("keeps a paused read outside the state prefix and closes a state gap in order", () => {
  const c = client(true);
  c.bootstrap();
  const pending = parts(2, tail, [
    {
      bytes: encoder.encode(JSON.stringify(range("pending"))),
      held: false,
      slot: 2,
    },
  ]);
  c.deliver({ frames: pending.frames.slice(0, 1) });
  c.send(3, { type: "state", first: 2, through: 2 }, change);
  c.send(4, { type: "range", requestId: "range-1", at: 2 }, range("future"));
  expect(c.committed).toEqual(["snapshot"]);
  c.send(5, { type: "state", first: 1, through: 1 }, change);
  expect(c.committed).toEqual([
    "snapshot",
    "skeletonChunk1",
    "skeletonChunk2",
    "range",
  ]);
  expect(c.controls()).toContainEqual({ ...applied, through: 2 });
  c.signal({ type: "cancelled", transfer: 2 });
  c.deliver({ frames: pending.frames.slice(0, 1) });
  expect(c.controls().at(-1)).toEqual({
    type: "cancelAck",
    generation: 3,
    transfer: 2,
  });
  expect(c.restart).not.toHaveBeenCalled();
  c.chat.close();
});
it("keeps a referenced definition through crossed release, a missing begin and an unrelated state change", () => {
  const c = client(true);
  c.bootstrap();
  const bytes = encoder.encode(JSON.stringify(range("held")));
  c.deliver(parts(2, tail, [{ bytes, slot: 2, held: false }]));
  const handle = { slot: 2, incarnation: 1 };
  const retired = { type: "retired", handle, lastUse: 1, pending: [3] };
  const released = { type: "released", generation: 3, handle, lastUse: 1 };
  c.signal(retired);
  c.send(4, { type: "state", first: 1, through: 1 }, change);
  expect(c.controls()).not.toContainEqual(released);
  const repeated = parts(3, { type: "range", requestId: "range-1", at: 1 }, [
    { bytes, slot: 2, held: true },
  ]);
  c.deliver(repeated);
  expect(c.committed).toEqual(["snapshot", "range", "skeletonChunk1", "range"]);
  expect(c.controls().at(-1)).toEqual(released);
  c.signal(retired);
  expect(c.controls().at(-1)).toEqual(released);
  c.deliver(repeated);
  expect(c.controls().at(-1)).toEqual({
    type: "finished",
    generation: 3,
    transfer: 3,
  });
  expect(c.committed).toHaveLength(4);
  expect(c.restart).not.toHaveBeenCalled();
  c.chat.close();
});
it("repeats a missing final fragment without exposing the prefix", () => {
  vi.useFakeTimers();
  try {
    const c = client(true);
    c.bootstrap();
    const r = parts(2, tail, [
      {
        bytes: encoder.encode(JSON.stringify(range("tail"))),
        held: false,
        slot: 2,
      },
    ]);
    c.deliver({ frames: r.frames.slice(0, -1) });
    vi.advanceTimersByTime(30001);
    expect(c.controls().at(-1)).toEqual({
      type: "repeatTransfer",
      generation: 3,
      transfer: 2,
    });
    expect(c.committed).toEqual(["snapshot"]);
    c.deliver({ frames: r.frames.slice(-1) });
    expect(c.committed).toEqual(["snapshot", "range"]);
    c.chat.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["during", "after"])(
  "delivers a rejected dismissal once %s bootstrap with no other change",
  (when) => {
    const c = client(true);
    const boot = parts(1, { type: "snapshot", through: 0 }, [
      {
        bytes: encoder.encode(JSON.stringify(snapshot())),
        slot: 1,
        held: false,
      },
    ]);
    c.deliver({ frames: boot.frames.slice(0, 1) });
    if (when === "after") c.deliver({ frames: boot.frames.slice(1) });
    const ack = {
      kind: "actionAck",
      hasBinaryPayload: false,
      ...IDS,
      clientActionId: "action-1",
      action: "dismissWaitingTrigger",
      status: "rejected",
      code: "WAITING_TRIGGER_STALE",
      reason: null,
    };
    const answer = parts(2, { type: "state", first: 1, through: 1 }, [
      { bytes: encoder.encode(JSON.stringify(ack)), slot: 2, held: false },
    ]);
    c.deliver(answer);
    if (when === "during") {
      expect(c.onActionAck).not.toHaveBeenCalled();
      c.deliver({ frames: boot.frames.slice(1) });
    }
    c.deliver(answer);
    const { wsStreamClient, session } = stubClientAtVersion({
      major: 1,
      minor: 75,
    });
    const onActionAck = vi.fn();
    const old = new ChatStreamClient({
      ...IDS,
      wsStreamClient,
      callbacks: noopCallbacks({ onActionAck }),
    });
    session.deliver(ack);
    expect(onActionAck).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(ack),
    );
    expect(c.onActionAck.mock.calls).toEqual(onActionAck.mock.calls);
    old.close();
    expect(c.controls()).toContainEqual({ ...applied, through: 1 });
    expect(c.restart).not.toHaveBeenCalled();
    c.chat.close();
  },
);
it.each([true, false])(
  "keeps sealed successors behind a predecessor, begun %s",
  (begun) => {
    vi.useFakeTimers();
    try {
      const c = client(true);
      c.bootstrap();
      const state = parts(2, { type: "state", first: 1, through: 1 }, [
        { slot: 2, bytes: encoder.encode(JSON.stringify(change)), held: false },
      ]);
      if (begun) c.deliver({ frames: state.frames.slice(0, 1) });
      c.send(3, { type: "state", first: 2, through: 2 }, change);
      vi.advanceTimersByTime(54_000);
      if (begun) c.deliver({ frames: state.frames.slice(1, 2) });
      else
        expect(c.controls()).toContainEqual({
          type: "repeatState",
          generation: 3,
          bootstrap: 1,
          next: 1,
        });
      vi.advanceTimersByTime(36_001);
      if (!begun) {
        vi.advanceTimersByTime(10_000);
        expect(c.restart).toHaveBeenCalledOnce();
      } else {
        expect(c.restart).not.toHaveBeenCalled();
        c.deliver({ frames: state.frames.slice(2) });
        expect(c.committed).toEqual([
          "snapshot",
          "skeletonChunk1",
          "skeletonChunk2",
        ]);
      }
      c.chat.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
it("repeats a lost release with no further traffic and frees space only after retirement", () => {
  vi.useFakeTimers();
  try {
    const c = withCapacity(true, 1024 * 1024);
    c.bootstrap();
    const body = range("x".repeat(550000));
    c.send(2, tail, body);
    const handle = { slot: 2, incarnation: 1 };
    const release = { type: "release", generation: 3, handle };
    expect(c.controls()).toContainEqual(release);
    const start = c.controls().length;
    vi.advanceTimersByTime(30_001);
    expect(c.controls().slice(start)).toContainEqual(release);
    for (const slot of [1, 2])
      c.signal({
        type: "retired",
        handle: { slot, incarnation: 1 },
        pending: [],
        lastUse: 0,
      });
    const end = c.controls().length;
    vi.advanceTimersByTime(500_000);
    expect(c.controls().length).toBe(end);
    c.send(3, tail, body);
    expect(c.committed).toEqual(["snapshot", "range", "range"]);
    expect(c.restart).not.toHaveBeenCalled();
    c.chat.close();
  } finally {
    vi.useRealTimers();
  }
});
it.each([true, false])(
  "starts a quiet generation after preview transfer id reuse (complete %s)",
  (complete) => {
    vi.useFakeTimers();
    try {
      const c = client(true);
      const preview = parts(1, { type: "opening", at: 7 }, [
        {
          slot: 1,
          held: false,
          bytes: encoder.encode(JSON.stringify(OPENING)),
        },
      ]);
      for (const f of complete ? preview.frames : preview.frames.slice(0, 2))
        c.receive(
          {
            kind: "turnData",
            attempt: 1,
            generation: 2,
            hasBinaryPayload: true,
            packet: f.packet,
          },
          f.bytes,
        );
      expect(c.controls()).toContainEqual(
        expect.objectContaining({ type: "receipt", generation: 2 }),
      );
      c.bootstrap();
      vi.advanceTimersByTime(100001);
      expect(c.controls()).not.toContainEqual(
        expect.objectContaining({ type: "repeatState" }),
      );
      expect(c.committed).toEqual(
        complete ? ["openingTranscript", "snapshot"] : ["snapshot"],
      );
      expect(c.restart).not.toHaveBeenCalled();
      c.chat.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
it("closes all timers before requesting one new attachment on refusal", () => {
  vi.useFakeTimers();
  try {
    const c = client(false);
    c.bootstrap();
    vi.advanceTimersByTime(150000);
    expect(c.restart).toHaveBeenCalledOnce();
    expect(c.close).toHaveBeenCalledOnce();
    c.chat.close();
  } finally {
    vi.useRealTimers();
  }
});
it("keeps a successor encoded until ordered and reserves the expanded size even for an entirely held response", () => {
  const c = client(true);
  c.bootstrap();
  const bytes = encoder.encode(JSON.stringify(change));
  c.send(2, { type: "state", first: 1, through: 1 }, change);
  const held = parts(3, { type: "state", first: 3, through: 3 }, [
    { bytes, held: true, slot: 2 },
  ]);
  c.deliver(held);
  expect(c.reserveDecode).toHaveBeenCalledTimes(2);
  c.send(4, { type: "state", first: 2, through: 2 }, change);
  expect(c.reserveDecode).toHaveBeenLastCalledWith(bytes.length);
  expect(c.release).toHaveBeenCalledTimes(4);
  c.reserveDecode.mockReturnValueOnce(null);
  c.send(5, { type: "state", first: 4, through: 4 }, change);
  expect(c.committed).toEqual([
    "snapshot",
    "skeletonChunk1",
    "skeletonChunk2",
    "skeletonChunk3",
  ]);
  expect(c.restart).toHaveBeenCalledOnce();
  c.chat.close();
});

it("recovers a seeded mix of lost, late and duplicate fragments or restarts once", () => {
  vi.useFakeTimers();
  try {
    let seed = 24791,
      complete = 0,
      restarted = 0;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let trial = 0; trial < 48; trial++) {
      const c = client(true);
      const transfers = [0, 1, 2, 3].map((i) =>
        parts(
          i + 1,
          i === 0
            ? { type: "snapshot", through: 0 }
            : { type: "state", first: i, through: i },
          [
            {
              slot: i + 1,
              held: false,
              bytes: encoder.encode(
                JSON.stringify(i === 0 ? snapshot() : change),
              ),
            },
          ],
        ),
      );
      const schedule = transfers
        .flatMap((t) => t.frames)
        .flatMap((f) =>
          random() < 0.23
            ? []
            : Array.from({ length: random() < 0.5 ? 2 : 1 }, () => ({
                f,
                at: random(),
              })),
        )
        .sort((a, b) => a.at - b.at);
      for (const item of schedule) c.deliver({ frames: [item.f] });
      vi.advanceTimersByTime(40000);
      // Retry the immutable transfer on one half of schedules. In the
      // other half a final probe must expose even a wholly lost last state.
      if (trial % 2 === 0) for (const t of transfers) c.deliver(t);
      c.signal({ type: "probe", bootstrap: 1, through: 3 });
      vi.advanceTimersByTime(300001);
      const expected = [
        "snapshot",
        "skeletonChunk1",
        "skeletonChunk2",
        "skeletonChunk3",
      ];
      expect(c.committed).toEqual(expected.slice(0, c.committed.length));
      if (c.committed.length === 4) {
        expect(c.restart).not.toHaveBeenCalled();
        expect(c.controls()).toContainEqual({ ...applied, through: 3 });
        complete++;
      } else {
        expect(c.restart).toHaveBeenCalledOnce();
        expect(c.close).toHaveBeenCalledOnce();
        restarted++;
      }
      c.chat.close();
    }
    expect(complete).toBeGreaterThanOrEqual(24);
    expect(restarted).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});
