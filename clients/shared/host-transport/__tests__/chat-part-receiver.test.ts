import { it, expect, vi } from "vitest";
import { beginHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { framedSize } from "../chat-part-decoder";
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
  const times: number[] = [];
  const record = () => {
    times.push(Date.now());
  };
  const onBlockDelta = vi.fn(record);
  const onActionAck = vi.fn(record);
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
      onBlockDelta,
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
  const sendControl = session.sendClientFrame.bind(session);
  session.sendClientFrame = (frame) => {
    if (frame.kind === "turnControl") sendControl(frame);
    else beginHostDispatch(frame);
  };
  const submitStop = () =>
    chat.sendAction({
      ...IDS,
      kind: "stop",
      hasBinaryPayload: false,
      turnId: null,
      clientActionId: "stop-1",
    });
  const submitDismiss = (clientActionId: string) =>
    chat.sendAction({
      ...IDS,
      kind: "dismissWaitingTrigger",
      hasBinaryPayload: false,
      blockId: "waiting",
      clientActionId,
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
    submitDismiss,
    submitStop,
    close,
    committed,
    reserveDecode,
    release,
    receive,
    times,
    onBlockDelta,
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
    c.submitDismiss("action-1");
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

const stopFrame = {
  kind: "actionAck",
  ...IDS,
  hasBinaryPayload: false,
  clientActionId: "stop-1",
  action: "stop",
  status: "accepted",
  code: null,
  reason: null,
};
function delta(timestamp: number) {
  return {
    kind: "blockDelta",
    ...IDS,
    hasBinaryPayload: false,
    event: { type: "text.delta", blockId: "live", timestamp, delta: "a" },
  };
}
function small(through: number, body: object) {
  const bytes = encoder.encode(JSON.stringify(body));
  return {
    packet: {
      type: "effect" as const,
      through,
      length: bytes.length,
      ...(body === stopFrame ? { settlement: true as const } : {}),
    },
    bytes,
  };
}
function stallReads(c: RelayClient) {
  for (const transfer of [2, 3]) {
    const read = parts(transfer, { ...tail, requestId: "read-" + transfer }, [
      {
        bytes: encoder.encode(JSON.stringify(change)),
        slot: transfer,
        held: false,
      },
    ]);
    c.deliver({ frames: read.frames.slice(0, 1) });
  }
}
interface RelayClient {
  deliver: (t: ReturnFixture) => void;
}
it("remembers the last issued small frame and requests the next gap immediately", () => {
  const c = client(true);
  c.bootstrap();
  const frames = Array.from({ length: 69 }, (_, i) => small(i + 1, delta(i)));
  c.deliver({ frames: [frames[0], ...frames.slice(2)] });
  expect(c.committed).toHaveLength(2);
  c.deliver({ frames: [frames[1]] });
  expect(c.controls().at(-1)).toMatchObject({ type: "repeatState", next: 67 });
  expect(c.committed).toHaveLength(67);
  c.deliver({ frames: frames.slice(66) });
  c.deliver({ frames });
  expect(c.onBlockDelta).toHaveBeenCalledTimes(69);
  expect(c.controls().at(-1)).toEqual({ ...applied, through: 69 });
  c.chat.close();
});
it("rejects a different representation behind a hole", () => {
  const c = client(true);
  c.bootstrap();
  c.deliver({ frames: [small(2, delta(2))] });
  c.send(2, { type: "state", first: 2, through: 2 }, change);
  expect(c.restart).toHaveBeenCalledOnce();
  expect(c.committed).toEqual(["snapshot"]);
  c.chat.close();
});
it("does not spend the missing small predecessor's room on a full successor", () => {
  const c = client(true);
  c.bootstrap();
  const first = parts(2, { type: "state", first: 2, through: 2 }, [
    { bytes: encoder.encode(JSON.stringify(change)), slot: 2, held: false },
  ]).frames[0];
  if (!first.packet.begin) throw Error("missing begin");
  const full = {
    ...first,
    packet: {
      ...first.packet,
      begin: { ...first.packet.begin, bytes: MAX_HEAD - 65536 },
    },
  };
  c.deliver({ frames: [full] });
  expect(c.controls().at(-1)).toMatchObject({ type: "repeatState", next: 1 });
  c.deliver({ frames: [small(1, delta(1))] });
  expect(c.controls().at(-1)).toMatchObject({ type: "repeatState", next: 2 });
  c.deliver({ frames: [full] });
  expect(c.controls().at(-1)).toMatchObject({ type: "receipt", transfer: 2 });
  c.chat.close();
});
// Inject identical ordinary and parts frames at the same modeled one-way
// delivery times. No acknowledgement is returned to the small sender.
for (const rtt of [150, 1000])
  it.each([30, 50, 60])("relay at " + rtt + "ms and %i Hz", (rate) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const c = client(true),
        ordinary = client(true);
      c.bootstrap();
      c.submitStop();
      stallReads(c);
      ordinary.receive(snapshot(), null);
      const offered: number[] = [];
      let peak = 0,
        backlog = 0;
      for (let i = 0; i <= rate; i++) {
        const at = Math.round((i * 1000) / rate);
        offered.push(at);
        peak = Math.max(peak, offered.filter((t) => t > at - 150).length);
        vi.advanceTimersByTime(at + rtt / 2 - Date.now());
        const body = i === rate ? stopFrame : delta(at);
        ordinary.receive(body, null);
        c.deliver({ frames: [small(i + 1, body)] });
        backlog = Math.max(
          backlog,
          ordinary.onBlockDelta.mock.calls.length -
            c.onBlockDelta.mock.calls.length,
        );
        expect(c.controls().at(-1)).toEqual({ ...applied, through: i + 1 });
      }
      expect(c.onBlockDelta).toHaveBeenCalledTimes(rate);
      expect(backlog).toBe(0);
      expect(c.times).toEqual(ordinary.times);
      expect(c.times.at(-1)).toBe(1000 + rtt / 2);
      expect(c.onActionAck).toHaveBeenCalledOnce();
      expect(peak).toBe(Math.ceil(rate * 0.15));
      c.chat.close();
      ordinary.chat.close();
    } finally {
      vi.useRealTimers();
    }
  });
function fullDelta(seq: number) {
  const body = delta(seq);
  const size = () => {
    const { packet, bytes } = small(seq, body);
    return framedSize(
      {
        kind: "turnData",
        attempt: 1,
        generation: 3,
        hasBinaryPayload: true,
        packet,
      },
      bytes,
    );
  };
  body.event.delta = "x".repeat(65000);
  body.event.delta += "x".repeat(65536 - size());
  expect(size()).toBe(65536);
  return body;
}
for (const rtt of [150, 1000])
  it.each([16, 64])(
    "commits %i unacknowledged effects plus Stop at " + rtt + " ms",
    (count) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(0);
        const c = client(true),
          ordinary = client(true);
        c.bootstrap();
        c.submitStop();
        stallReads(c);
        ordinary.receive(snapshot(), null);
        vi.advanceTimersByTime(rtt / 2);
        for (let i = 1; i <= count; i++) {
          const d = count === 16 ? fullDelta(i) : delta(i);
          ordinary.receive(d, null);
          c.deliver({ frames: [small(i, d)] });
        }
        ordinary.receive(stopFrame, null);
        c.deliver({ frames: [small(count + 1, stopFrame)] });
        expect(c.onBlockDelta).toHaveBeenCalledTimes(count);
        expect(c.onActionAck).toHaveBeenCalledOnce();
        expect(c.times).toEqual(ordinary.times);
        expect(c.times.at(-1)).toBe(rtt / 2);
        c.chat.close();
        ordinary.chat.close();
      } finally {
        vi.useRealTimers();
      }
    },
  );
it("waits for a stalled ordered predecessor without waiting for a return trip", () => {
  const c = client(true);
  c.bootstrap();
  c.submitStop();
  stallReads(c);
  const head = parts(4, { type: "state", first: 1, through: 1 }, [
    { bytes: encoder.encode(JSON.stringify(delta(0))), slot: 4, held: false },
  ]);
  c.deliver({ frames: head.frames.slice(0, 1) });
  const stop = small(2, stopFrame);
  c.deliver({ frames: [stop, stop] });
  expect(c.onActionAck).not.toHaveBeenCalled();
  c.deliver({ frames: head.frames.slice(1) });
  c.deliver({ frames: [stop] });
  expect(c.onActionAck).toHaveBeenCalledOnce();
  expect(c.controls().at(-1)).toEqual({ ...applied, through: 2 });
  c.chat.close();
});

// Measure delivery after the last predecessor byte leaves the serializer.
const MAX_HEAD = 6 * 1024 * 1024 - 65536 - 1024;
function exactBody(seq: number, size: number) {
  const body = delta(seq);
  body.event.delta = "";
  body.event.delta = "x".repeat(
    size - encoder.encode(JSON.stringify(body)).length,
  );
  expect(encoder.encode(JSON.stringify(body))).toHaveLength(size);
  return body;
}
function sizedHead(size: number) {
  const make = (n: number) =>
    parts(4, { type: "state", first: 1, through: 1 }, [
      {
        bytes: encoder.encode(JSON.stringify(delta(0)).padEnd(n)),
        slot: 4,
        held: false,
      },
    ]);
  const trial = make(size);
  const head = make(size - (trial.begin.bytes - size) - 65536);
  expect(head.begin.bytes + 65536).toBe(size);
  return head;
}

for (const rtt of [150, 1000])
  it.each([MAX_HEAD, MAX_HEAD + 1, MAX_HEAD - 6 * 65536])(
    "compares relay Stop behind %i bytes at " + rtt + " ms",
    (size) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(0);
        const c = client(true),
          ordinary = client(true);
        const legacy = size > MAX_HEAD;
        const count = size < MAX_HEAD ? 6 : 0;
        ordinary.receive(snapshot(), null);
        const head = sizedHead(size);
        if (legacy) c.receive(snapshot(), null);
        else {
          c.bootstrap();
          c.submitStop();
          stallReads(c);
          c.deliver({ frames: head.frames.slice(0, -1) });
          // Arrival out of order before the last fragment, no Applied feedback.
          for (let i = 0; i < count; i++)
            c.deliver({ frames: [small(2 + i, delta(i))] });
          c.deliver({ frames: [small(count + 2, stopFrame)] });
          expect(c.onActionAck).not.toHaveBeenCalled();
        }
        vi.advanceTimersByTime(rtt / 2);
        const body = legacy ? exactBody(0, size) : delta(0);
        ordinary.receive(body, null);
        for (let i = 0; i < count; i++) ordinary.receive(delta(i), null);
        ordinary.receive(stopFrame, null);
        if (legacy) {
          c.receive(body, null);
          c.receive(stopFrame, null);
        } else c.deliver({ frames: head.frames.slice(-1) });
        expect(c.onActionAck).toHaveBeenCalledOnce();
        expect(c.times).toEqual(ordinary.times);
        expect(c.times.at(-1)).toBe(rtt / 2);
        expect(c.restart).not.toHaveBeenCalled();
        c.chat.close();
        ordinary.chat.close();
      } finally {
        vi.useRealTimers();
      }
    },
  );

// The terminal fallback takes a full extra round trip after binding even when
// reconnect and snapshot preparation themselves cost no time.
it.each([150, 1000])(
  "measures bound overflow via reattachment at %i ms",
  (rtt) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const ordinary = client(true),
        c = client(true);
      ordinary.receive(snapshot(), null);
      c.bootstrap();
      stallReads(c);
      for (let i = 1; i <= 3; i++) {
        ordinary.receive(delta(i), null);
        c.deliver({ frames: [small(i, delta(i))] });
      }
      const body = exactBody(4, MAX_HEAD + 1);
      vi.advanceTimersByTime(rtt / 2);
      ordinary.receive(body, null);
      ordinary.receive(stopFrame, null);
      c.signal({ type: "capacityExceeded", bootstrap: 1, cut: 4, through: 3 });
      expect(c.restart).toHaveBeenCalledOnce();
      const reopened = client(true);
      vi.advanceTimersByTime(rtt);
      reopened.receive(snapshot(), null);
      reopened.receive(body, null);
      reopened.receive(stopFrame, null);
      expect(reopened.times.at(-1)).toBe(1.5 * rtt);
      expect(ordinary.times.at(-1)).toBe(rtt / 2);
      ordinary.chat.close();
      c.chat.close();
      reopened.chat.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["framing", "expanded", "understated"] as const)(
  "rejects %s overhead before any ordered effect",
  (kind) => {
    const c = client(true);
    c.bootstrap();
    const head = parts(2, { type: "state", first: 1, through: 1 }, [
      { bytes: encoder.encode(JSON.stringify(delta(1))), slot: 2, held: false },
    ]);
    const begin = {
      ...head.begin,
      framingBytes: kind === "understated" ? 1 : 65536,
    };
    if (kind === "framing") begin.bytes = MAX_HEAD;
    if (kind === "expanded") begin.projectedBytes = MAX_HEAD;
    const [first, ...rest] = head.frames;
    c.deliver({
      frames: [{ ...first, packet: { ...first.packet, begin } }, ...rest],
    });
    expect(c.restart).toHaveBeenCalledOnce();
    expect(c.committed).toEqual(["snapshot"]);
    c.chat.close();
  },
);
it("refuses the inverse representation change during a transfer", () => {
  const c = client(true);
  c.bootstrap();
  const head = parts(2, { type: "state", first: 1, through: 1 }, [
    { bytes: encoder.encode(JSON.stringify(delta(1))), slot: 2, held: false },
  ]);
  c.deliver({
    frames: [head.frames[0], small(1, delta(1)), ...head.frames.slice(1)],
  });
  expect(c.restart).toHaveBeenCalledOnce();
  expect(c.committed).toEqual(["snapshot"]);
  c.chat.close();
});
it.each([false, true])(
  "fences the old generation and settles a refusal exactly once, previously committed %s",
  (committed) => {
    const c = client(true);
    c.bootstrap();
    const ack = {
      ...stopFrame,
      clientActionId: "refused-53",
      action: "dismissWaitingTrigger",
      status: "rejected",
      code: "WAITING_TRIGGER_STALE",
    };
    c.submitDismiss("refused-53");
    const through = committed ? 53 : 52;
    c.deliver({
      frames: Array.from({ length: 52 }, (_, i) => small(i + 1, delta(i + 1))),
    });
    if (committed) c.deliver({ frames: [small(53, ack), small(53, ack)] });
    expect(c.controls().at(-1)).toEqual({ ...applied, through });
    const terminal = {
      type: "capacityExceeded",
      bootstrap: 1,
      cut: 54,
      through,
    };
    c.signal(terminal);
    c.signal(terminal);
    expect(c.restart).toHaveBeenCalledOnce();
    const fresh = client(true);
    fresh.receive(snapshot(), null);
    c.deliver({ frames: [small(53, ack), small(54, delta(54))] });
    if (!committed) fresh.receive(ack, null);
    fresh.receive(delta(54), null);
    expect(c.onBlockDelta).toHaveBeenCalledTimes(52);
    expect(fresh.onBlockDelta).toHaveBeenCalledOnce();
    expect(c.onActionAck).toHaveBeenCalledTimes(committed ? 1 : 0);
    expect(fresh.onActionAck).toHaveBeenCalledTimes(committed ? 0 : 1);
    const observed = committed ? c : fresh;
    expect(observed.onActionAck).toHaveBeenCalledWith(
      expect.objectContaining(ack),
    );
    c.chat.close();
    fresh.chat.close();
  },
);

it("keeps the settlement already waiting for a missing maximum head", () => {
  const c = client(true);
  c.bootstrap();
  c.submitStop();
  stallReads(c);
  const stop = small(2, stopFrame);
  c.deliver({ frames: [stop, stop] });
  expect(c.onActionAck).not.toHaveBeenCalled();
  c.deliver(sizedHead(MAX_HEAD));
  expect(c.onActionAck).toHaveBeenCalledOnce();
  expect(c.controls().at(-1)).toEqual({ ...applied, through: 2 });
  expect(c.restart).not.toHaveBeenCalled();
  c.chat.close();
});
it.each([false, true])(
  "refuses a second fragmented owner before receipt, committed %s",
  (committed) => {
    const c = client(true);
    c.bootstrap();
    const first = parts(2, { type: "state", first: 1, through: 1 }, [
      { slot: 2, bytes: encoder.encode(JSON.stringify(delta(1))), held: false },
    ]);
    c.deliver({ frames: committed ? first.frames : first.frames.slice(0, 1) });
    const before = c.controls().length;
    c.send(3, { type: "state", first: 1, through: 1 }, delta(2));
    expect(c.restart).toHaveBeenCalledOnce();
    expect(c.controls().slice(before)).not.toContainEqual(
      expect.objectContaining({ transfer: 3 }),
    );
    expect(c.onBlockDelta).toHaveBeenCalledTimes(committed ? 1 : 0);
    c.chat.close();
  },
);

it("fences a lost read begin and distinguishes an installed predecessor on cancel", () => {
  const c = client(true);
  c.bootstrap();
  const fence = {
    type: "fenceRead",
    lane: "foreground",
    order: 1,
    transfer: 2,
  };
  c.signal(fence);
  c.signal(fence);
  expect(c.controls().at(-1)).toMatchObject({
    type: "readFenced",
    transfer: 2,
    installed: "absent",
  });
  function answer(order: number) {
    const requestId = "3-foreground-" + order;
    const body = range(requestId);
    c.send(
      order + 1,
      { ...tail, requestId },
      { ...body, range: { ...body.range, requestId } },
    );
  }
  answer(1);
  expect(c.committed).toEqual(["snapshot"]);
  answer(2);
  c.signal({ ...fence, transfer: 3, order: 2 });
  expect(c.controls().at(-1)).toMatchObject({
    type: "readFenced",
    transfer: 3,
    installed: "installed",
  });
  const before = c.controls().length;
  c.signal({ ...fence, transfer: 3, lane: "background", order: 8 });
  expect(c.controls()).toHaveLength(before);
  c.signal({ type: "cancelled", transfer: 3 });
  expect(c.controls().at(-1)).toMatchObject({ type: "finished", transfer: 3 });
  expect(c.committed).toEqual(["snapshot", "range"]);
  c.chat.close();
});
