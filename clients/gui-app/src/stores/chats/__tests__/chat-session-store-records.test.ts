import { expect, it, vi } from "vitest";
import { openChatSubscribeWindowedServerFrameSchemaV182 } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  RecordFrame,
  TurnManifest,
  TurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import {
  CHAT_ID,
  EPIC_ID,
  assistantWithBlocks,
  createHarnessWith,
  raiseActiveTurn,
  completeActiveTurn,
  assistantMessage,
  createWindowedHarness,
  runningTurn,
  windowedSnapshot,
} from "./windowed-session-fixtures";

const base = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hasBinaryPayload: false,
} as const;
const turnId = "t/turn-1";
function group(tag: string): TurnManifest {
  return {
    turnId,
    state: "present",
    order: [{ kind: "message", id: "x", tag }],
    placement: {
      epoch: 1,
      indexRevision: null,
      afterRowId: null,
      rows: [
        { rowId: "assistant:turn-1", ordinal: 0, hidden: false, context: {} },
      ],
    },
    terminal: false,
  };
}
function opening() {
  const original = windowedSnapshot({
    epoch: 1,
    rowCount: 1,
    tailFromOrdinal: 0,
    tailMessages: [assistantMessage("x", 1)],
    accumulatedFileChangeCount: 0,
  });
  const frame = openChatSubscribeWindowedServerFrameSchemaV182.parse({
    ...original,
    snapshot: {
      ...original.snapshot,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      activeTurn: runningTurn("turn-1"),
      runStatus: "running",
      turns: [group("a")],
      liveTurnIds: [turnId],
      tail: {
        ...original.snapshot.tail,
        recordTags: { messages: { x: "a" }, events: {} },
      },
    },
  });
  if (frame.kind !== "snapshot") throw new Error("Expected snapshot");
  return frame;
}

const delta: RecordFrame = {
  ...base,
  kind: "record",
  turnId,
  recordKind: "message",
  id: "x",
  from: "a",
  to: "b",
  change: {
    op: "delta",
    event: { type: "text.delta", blockId: "p", timestamp: 2, delta: "hello" },
  },
};
function store() {
  const harness = createWindowedHarness();
  const callbacks = harness.callbacks();
  const deliver = callbacks.onRecordFrame;
  if (!deliver) throw new Error("No record stream handler");
  deliver(opening());
  return { ...harness, deliver, callbacks };
}

it("writes matching content once to the tagged window and keeps control effects off the body", () => {
  const { deliver, callbacks, handle } = store();
  try {
    deliver(delta);
    const state = handle.store.getState();
    expect(state.liveAssistantMessage).toBeNull();
    expect(state.messages).toMatchObject([
      { messageId: "x", blocks: [{ text: "hello" }] },
    ]);
    expect(state.transcriptWindow.records.messages.get("x")?.record).toBe(
      state.messages[0],
    );
    if (delta.change.op !== "delta") throw new Error("Expected delta");
    callbacks.onBlockDelta({
      ...base,
      kind: "blockDelta",
      event: delta.change.event,
    });
    expect(handle.store.getState().messages).toBe(state.messages);
  } finally {
    handle.dispose();
  }
});

it("retains the old picture on loss until the published owner is ready", () => {
  const { deliver, handle } = store();
  try {
    const before = handle.store.getState().messages[0];
    const frame: TurnFrame = {
      ...base,
      kind: "turn",
      turns: [group("c")],
      answer: null,
      bodies: {
        messages: [],
        events: [],
        recordTags: { messages: {}, events: {} },
      },
    };
    deliver(frame);
    const frozen = handle.store.getState();
    expect(frozen.messages[0]).toBe(before);
    expect(frozen.transcriptWindow.turns?.frozen.has(turnId)).toBe(true);
    deliver({
      ...frame,
      bodies: {
        messages: [assistantMessage("x", 3)],
        events: [],
        recordTags: { messages: { x: "c" }, events: {} },
      },
    });
    expect(handle.store.getState().messages).toMatchObject([
      { messageId: "x", timestamp: 3 },
    ]);
  } finally {
    handle.dispose();
  }
});

const empty = {
  messages: [],
  events: [],
  recordTags: { messages: {}, events: {} },
};
function manifest(...turns: TurnManifest[]): TurnFrame {
  return { ...base, kind: "turn", turns, answer: null, bodies: empty };
}

it("checks a dropped last change outside the reconnect tail with the actual held tag", () => {
  const { deliver, handle, callbacks, turnRequests } = store();
  try {
    const before = handle.store.getState().messages[0];
    handle.store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
    const old = opening();
    const second = {
      ...group("b"),
      turnId: "t/second",
      order: [{ kind: "message" as const, id: "y", tag: "b" }],
      placement: {
        ...group("b").placement,
        rows: [
          { rowId: "assistant:second", ordinal: 1, context: {}, hidden: false },
        ],
      },
    };
    const snapshot = {
      ...old,
      snapshot: {
        ...old.snapshot,
        rowCount: 2,
        activeTurn: runningTurn("second"),
        turns: [second],
        liveTurnIds: [second.turnId],
        tail: {
          fromOrdinal: 1,
          messages: [assistantWithBlocks("y", 4, "second", [])],
          events: [],
          recordTags: { messages: { y: "b" }, events: {} },
        },
      },
    };
    deliver(snapshot);
    expect(turnRequests).toEqual([]);
    callbacks.onSubscribeAttempt?.();
    deliver(snapshot);
    const read = turnRequests.find((f) => f.kind === "readTurn");
    if (!read) throw new Error("Expected readTurn");
    expect(read.request).toMatchObject({
      turnId,
      held: [{ id: "x", tag: "a" }],
    });
    expect(
      handle.store.getState().transcriptWindow.turns?.frozen.has(turnId),
    ).toBe(true);
    expect(handle.store.getState().messages[0]).toBe(before);
    deliver({
      ...manifest({ ...group("c"), terminal: true }),
      answer: {
        turnId,
        requestId: read.request.requestId,
        status: "ok",
        unavailable: [],
        unchanged: [],
      },
      bodies: {
        messages: [assistantMessage("x", 3)],
        events: [],
        recordTags: { messages: { x: "c" }, events: {} },
      },
    });
    expect(handle.store.getState().messages.map((m) => m.timestamp)).toEqual([
      3, 4,
    ]);
    expect(handle.store.getState().transcriptWindow.turns?.frozen.size).toBe(0);
    expect(turnRequests).toHaveLength(1);
  } finally {
    handle.dispose();
  }
});

it("keeps a split behind its missing sibling, then swaps it in a single publication", () => {
  const { deliver, handle } = store();
  try {
    const seen: number[][] = [];
    handle.store.subscribe((state, prior) => {
      if (state.messages !== prior.messages)
        seen.push(state.messages.map((m) => m.timestamp));
    });
    const next = group("b");
    next.order.push({ kind: "message", id: "y", tag: "v" });
    deliver({
      ...manifest(next),
      bodies: {
        messages: [assistantMessage("y", 4)],
        events: [],
        recordTags: { messages: { y: "v" }, events: {} },
      },
    });
    expect(handle.store.getState().messages.map((m) => m.timestamp)).toEqual([
      1,
    ]);
    deliver({
      ...manifest(next),
      bodies: {
        messages: [assistantMessage("x", 3)],
        events: [],
        recordTags: { messages: { x: "b" }, events: {} },
      },
    });
    expect(
      seen.filter((values) => values[0] !== 1 || values.length !== 1),
    ).toEqual([[3, 4]]);
  } finally {
    handle.dispose();
  }
});

it("keeps the exact message across stop and revival, applying only one runtime effect", () => {
  const harness = store();
  const { deliver, handle, callbacks } = harness;
  try {
    const record = handle.store.getState().messages[0];
    completeActiveTurn(callbacks);
    deliver(manifest({ ...group("a"), terminal: true }));
    raiseActiveTurn(callbacks, "turn-1");
    deliver(manifest(group("a")));
    expect(handle.store.getState().messages[0]).toBe(record);
    deliver({
      ...delta,
      change: {
        op: "delta",
        event: {
          type: "error",
          blockId: "failure",
          timestamp: 4,
          message: "Sign in",
          recoverable: true,
          code: "auth",
        },
      },
    });
    expect(harness.providerAuthNudgeCount()).toBe(1);
    expect(handle.store.getState().liveAssistantMessage).toBeNull();
  } finally {
    handle.dispose();
  }
});

it("drops both records and read authority on access refusal", () => {
  const { handle, callbacks, deliver } = store();
  try {
    callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "EPIC_ACCESS_DENIED",
          reason: "removed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
    deliver(delta);
    deliver(opening());
    expect(handle.store.getState().messages).toEqual([]);
    expect(handle.store.getState().transcriptWindow.turns).toBeUndefined();
  } finally {
    handle.dispose();
  }
});

it("installs every intermediate ledger change but notifies once per flush", () => {
  const flush = vi.fn();
  const h = createHarnessWith({
    register: (input) => {
      flush.mockImplementation(input.flush);
      return {
        requestFlush: () => {},
        setVisible: () => {},
        unregister: () => {},
      };
    },
  });
  try {
    const deliver = h.callbacks().onRecordFrame;
    if (!deliver) throw new Error("Expected record handler");
    deliver(opening());
    const changes: string[][] = [];
    h.handle.store.subscribe((state, prior) => {
      if (state.messages !== prior.messages)
        changes.push(state.messages.map((m) => m.messageId));
    });
    deliver(delta);
    deliver({ ...delta, from: "b", to: "c" });
    expect(changes).toEqual([]);
    flush();
    expect(changes).toEqual([["x"]]);
    const state = h.handle.store.getState();
    expect(state.messages).toMatchObject([
      { blocks: [{ text: "hellohello" }] },
    ]);
    expect(state.transcriptWindow.records.messages.get("x")?.record).toBe(
      state.messages[0],
    );
  } finally {
    h.handle.dispose();
  }
});
it("leaves the legacy live fallback intact on the previous minor", () => {
  const h = createWindowedHarness();
  try {
    const callbacks = h.callbacks();
    const legacy = windowedSnapshot({
      epoch: 1,
      rowCount: 0,
      tailFromOrdinal: 0,
      tailMessages: [],
      accumulatedFileChangeCount: 0,
    });
    callbacks.onWindowedSnapshot(legacy);
    raiseActiveTurn(callbacks, "turn-1");
    if (delta.change.op !== "delta") throw new Error("Expected text");
    callbacks.onBlockDelta({
      ...base,
      kind: "blockDelta",
      event: delta.change.event,
    });
    const state = h.handle.store.getState();
    expect(state.liveAssistantMessage?.blocks).toMatchObject([
      { text: "hello" },
    ]);
    expect(state.transcriptWindow.turns).toBeUndefined();
    expect(h.turnRequests).toHaveLength(0);
  } finally {
    h.handle.dispose();
  }
});

it("holds one pending read through a relink, retries a refused send on open and invalidates on resubscribe", () => {
  const h = createWindowedHarness();
  h.writable = false;
  try {
    const callbacks = h.callbacks();
    const deliver = callbacks.onRecordFrame;
    if (!deliver) throw new Error("No record handler");
    deliver(opening());
    deliver(manifest(group("b")));
    expect(h.turnRequests).toHaveLength(1);
    h.writable = true;
    callbacks.onConnectionStatus("open", null, null, null);
    expect(h.turnRequests).toHaveLength(2);
    callbacks.onConnectionStatus("reconnecting", null, null, "held");
    callbacks.onConnectionStatus("open", null, null, "continued");
    expect(h.turnRequests).toHaveLength(2);
    const before = h.handle.store.getState().messages[0];
    callbacks.onSubscribeAttempt?.();
    deliver(delta);
    expect(h.handle.store.getState().messages[0]).toBe(before);
    expect(
      h.handle.store.getState().transcriptWindow.turns?.frozen.has(turnId),
    ).toBe(true);
    deliver(opening());
    expect(h.handle.store.getState().transcriptWindow.turns?.frozen.size).toBe(
      0,
    );
  } finally {
    h.handle.dispose();
  }
});

it("uses a late range only as an offer for the named tag", () => {
  const h = createWindowedHarness();
  try {
    const deliver = h.callbacks().onRecordFrame;
    if (!deliver) throw new Error("No record handler");
    const first = opening();
    deliver({
      ...first,
      snapshot: { ...first.snapshot, tail: { ...empty, fromOrdinal: 1 } },
    });
    const requestId = h.lastRangeRequestId();
    deliver({
      ...manifest(group("b")),
      bodies: {
        ...empty,
        messages: [assistantMessage("x", 2)],
        recordTags: { messages: { x: "b" }, events: {} },
      },
    });
    const current = h.handle.store.getState().messages[0];
    expect(current.timestamp).toBe(2);
    deliver({
      ...base,
      kind: "range",
      range: {
        requestId,
        epoch: 1,
        fromOrdinal: 0,
        rowIds: ["assistant:turn-1"],
        messages: [assistantMessage("x", 1)],
        events: [],
        recordTags: { messages: { x: "a" }, events: {} },
        rowContext: {},
        reachedStart: true,
        reachedEnd: true,
      },
    });
    expect(h.handle.store.getState().messages[0]).toBe(current);
    expect(
      h.handle.store.getState().transcriptWindow.records.messages.get("x")?.tag,
    ).toBe("b");
    expect(h.resnapshotCount()).toBe(0);
  } finally {
    h.handle.dispose();
  }
});

it.each(["snapshot", "turn"])(
  "rejects an anchor cycle within one %s and asks again without painting it",
  (kind) => {
    const h = store();
    try {
      const left = group("b"),
        right = group("v");
      right.turnId = "t/second";
      right.order = [{ kind: "message", id: "y", tag: "v" }];
      left.placement.afterRowId = "assistant:second";
      left.placement.rows[0].ordinal = null;
      right.placement.afterRowId = "assistant:turn-1";
      right.placement.rows = [
        {
          rowId: "assistant:second",
          ordinal: null,
          hidden: false,
          context: {},
        },
      ];
      const turns = [left, right];
      const first = opening();
      const bodies = {
        messages: [
          assistantMessage("x", 2),
          assistantWithBlocks("y", 3, "second", []),
        ],
        events: [],
        recordTags: { messages: { x: "b", y: "v" }, events: {} },
      };
      const before = h.handle.store.getState().messages[0];
      const bad =
        kind === "turn"
          ? { ...manifest(...turns), bodies }
          : {
              ...first,
              snapshot: {
                ...first.snapshot,
                turns,
                liveTurnIds: turns.map((t) => t.turnId),
                tail: { ...bodies, fromOrdinal: 0 },
              },
            };
      h.deliver(bad);
      h.deliver(bad);
      expect(h.resnapshotCount()).toBe(1);
      expect(h.handle.store.getState().messages).toEqual([before]);
      h.deliver(first);
      expect(
        h.handle.store.getState().transcriptWindow.turns?.frozen.size,
      ).toBe(0);
    } finally {
      h.handle.dispose();
    }
  },
);
