import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { expect, it, vi } from "vitest";
import { openChatSubscribeWindowedServerFrameSchemaV183 } from "@traycer/protocol/host/agent/gui/subscribe";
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
  userMessage,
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
      indexRevision: 1,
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
  const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse({
    ...original,
    snapshot: {
      ...original.snapshot,
      recordIndexRevision: 1,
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
    // The same-stream handoff names the formerly live owner as settled.
    deliver({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        turns: [{ ...group("a"), terminal: true }, second],
      },
    });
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

function indexPart(revision: number, ids: string[]) {
  return {
    ...base,
    kind: "skeletonChunk" as const,
    chunk: {
      epoch: 1,
      recordIndexRevision: revision,
      fromOrdinal: 0,
      entries: ids.map((id) => ({
        rowId: "assistant:" + id,
        role: "assistant" as const,
        createdAt: 1,
        byteLength: 64,
        bodyDigest: id,
      })),
      isFinal: true,
    },
  };
}

it("freezes both turns before a restarted index orders them at a lower revision", () => {
  const { handle, callbacks, deliver } = store();
  const window = () => handle.store.getState().transcriptWindow;
  try {
    const first = group("a");
    first.placement.indexRevision = 90;
    const second = group("b");
    second.turnId = "t/second";
    second.order = [{ kind: "message", id: "y", tag: "b" }];
    second.placement.indexRevision = 90;
    second.placement.rows = [
      { rowId: "assistant:second", ordinal: 1, hidden: false, context: {} },
    ];
    const frame = opening();
    deliver({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        rowCount: 2,
        turns: [first, second],
        recordIndexRevision: 90,
        tail: {
          fromOrdinal: 0,
          messages: [
            assistantMessage("x", 1),
            assistantWithBlocks("y", 4, "second", []),
          ],
          events: [],
          recordTags: { messages: { x: "a", y: "b" }, events: {} },
        },
      },
    });
    callbacks.onSkeletonChunk(indexPart(90, ["turn-1", "second"]));
    const generation = window().recordGeneration;
    const order = () => window().turnLayout?.rows.map((row) => row.turnId);
    expect(order()).toEqual([turnId, "t/second"]);
    callbacks.onSubscribeAttempt?.();
    expect(window().turns?.frozen.size).toBe(2);
    deliver({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        rowCount: 2,
        turns: [],
        activeTurn: null,
        runStatus: "idle",
        liveTurnIds: [],
        recordIndexRevision: 1,
        tail: { ...empty, fromOrdinal: 2 },
      },
    });
    expect(window().recordGeneration).not.toBe(generation);
    expect(window().indexRevision).toBe(1);
    callbacks.onSkeletonChunk(indexPart(2, ["second", "turn-1"]));
    expect(window().recordParts?.at(-1)?.revision).toBe(2);
    expect(order()).toEqual(["t/second", turnId]);
  } finally {
    handle.dispose();
  }
});

it("freezes the picture and renews the subscription when an index part runs backwards", () => {
  const { handle, callbacks, freshSubscriptions } = store();
  try {
    const before = handle.store.getState().messages[0];
    callbacks.onSkeletonChunk(indexPart(0, ["turn-1"]));
    expect(freshSubscriptions()).toBe(1);
    const state = handle.store.getState();
    expect(state.transcriptWindow.turns?.frozen.has(turnId)).toBe(true);
    expect(state.messages[0]).toBe(before);
  } finally {
    handle.dispose();
  }
});

it.each(["detailed", "focused"])(
  "discards only missing rows of a complete replacement index in %s",
  (view) => {
    const harness = createWindowedHarness();
    const callbacks = harness.callbacks();
    const store = harness.handle.store;
    const window = () => store.getState().transcriptWindow;
    const rows = () => window().turnLayout?.rows.map((r) => r.rowId);
    const original = opening();
    const index =
      view === "focused"
        ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
        : {};
    function attach(ids: string[], from: number, revision: number) {
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      callbacks.onSubscribeAttempt?.();
      callbacks.onConnectionStatus("open", null, null, null);
      const tail = ids.slice(from);
      const turns = tail.map((id, i): TurnManifest => ({
        ...group("v"),
        turnId: "t/" + id,
        order: [{ kind: "message", id, tag: "v" }],
        placement: {
          epoch: 1,
          indexRevision: revision,
          rows: [
            {
              rowId: "assistant:" + id,
              ordinal: from + i,
              hidden: false,
              context: {},
            },
          ],
        },
      }));
      callbacks.onRecordFrame?.({
        ...original,
        snapshot: {
          ...original.snapshot,
          ...index,
          activeTurn: null,
          runStatus: "idle",
          rowCount: ids.length,
          recordIndexRevision: revision,
          turns,
          liveTurnIds: [],
          tail: {
            ...empty,
            fromOrdinal: from,
            messages: tail.map((id) =>
              assistantWithBlocks(id, 4, id, [
                {
                  type: "text",
                  blockId: id + "-text",
                  timestamp: 4,
                  text: id,
                  status: "completed",
                  providerNotice: null,
                },
              ]),
            ),
            recordTags: {
              messages: Object.fromEntries(tail.map((id) => [id, "v"])),
              events: {},
            },
          },
        },
      });
    }
    function check(ids: string[]) {
      expect(window().skeletonComplete).toBe(true);
      expect(rows()).toEqual(ids.map((id) => "assistant:" + id));
      expect(store.getState().messages.map((m) => m.messageId)).toEqual(ids);
    }
    try {
      attach(["x", "y"], 0, 90);
      callbacks.onSkeletonChunk(indexPart(90, ["x", "y"]));
      check(["x", "y"]);
      attach(["x"], 0, 1);
      expect(rows()).toContain("assistant:y");
      callbacks.onSkeletonChunk(indexPart(1, ["x"]));
      check(["x"]);
      expect(window().turns?.frozen.size).toBe(0);
      expect(
        harness.turnRequests.some(
          (f) => f.kind === "readTurn" && f.request.turnId === "t/y",
        ),
      ).toBe(false);
      attach(["x", "y", "z", "w"], 0, 2);
      callbacks.onSkeletonChunk(indexPart(2, ["x", "y", "z", "w"]));
      attach(["x", "w"], 2, 1);
      const part = indexPart(1, ["x"]);
      callbacks.onSkeletonChunk({
        ...part,
        chunk: { ...part.chunk, isFinal: false },
      });
      expect(rows()).toHaveLength(4);
      const end = indexPart(1, ["w"]);
      callbacks.onSkeletonChunk({
        ...end,
        chunk: { ...end.chunk, fromOrdinal: 1 },
      });
      check(["x", "w"]);
      attach([], 0, 1);
      callbacks.onSkeletonChunk(indexPart(1, []));
      check([]);
      let seed = 4871;
      function next() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed;
      }
      const universe = ["a", "b", "c", "d", "e", "f", "g", "h"];
      for (let i = 0; i < 32; i++) {
        const ids = universe.filter(() => next() % 3 !== 0);
        for (let j = ids.length - 1; j > 0; j--) {
          const k = next() % (j + 1);
          [ids[k], ids[j]] = [ids[j], ids[k]];
        }
        const revision = next() % 40;
        attach(ids, 0, revision);
        callbacks.onSkeletonChunk(indexPart(revision, ids));
        check(ids);
      }
    } finally {
      harness.handle.dispose();
    }
  },
);
it("keeps an unindexed append while the final chunk is ahead of index replay", () => {
  const { deliver, callbacks, handle } = store();
  try {
    const extra = group("z");
    extra.turnId = "t/next";
    extra.order = [{ kind: "message", id: "z", tag: "z" }];
    extra.placement = {
      epoch: 1,
      indexRevision: 2,
      rows: [
        { rowId: "assistant:next", ordinal: 1, hidden: false, context: {} },
      ],
    };
    deliver({
      ...manifest(extra),
      bodies: {
        messages: [assistantWithBlocks("z", 5, "next", [])],
        events: [],
        recordTags: { messages: { z: "z" }, events: {} },
      },
    });
    callbacks.onSkeletonChunk(indexPart(2, ["turn-1"]));
    const w = handle.store.getState().transcriptWindow;
    expect(w.skeletonComplete).toBe(true);
    expect(w.rowCount).toBe(1);
    expect(w.records.messages.has("z")).toBe(true);
  } finally {
    handle.dispose();
  }
});

it("retires only the missing slice of a retained owner", () => {
  const { deliver, callbacks, handle } = store();
  try {
    const t = group("a");
    t.placement.rows.push({
      rowId: "assistant:turn-1:part:1",
      ordinal: 1,
      hidden: false,
      context: {},
    });
    const first = opening();
    deliver({
      ...first,
      snapshot: { ...first.snapshot, rowCount: 2, turns: [t] },
    });
    callbacks.onSkeletonChunk(indexPart(1, ["turn-1", "turn-1:part:1"]));
    callbacks.onSubscribeAttempt?.();
    deliver({
      ...first,
      snapshot: {
        ...first.snapshot,
        activeTurn: null,
        runStatus: "idle",
        turns: [],
        liveTurnIds: [],
        tail: { ...empty, fromOrdinal: 1 },
      },
    });
    callbacks.onSkeletonChunk(indexPart(1, ["turn-1"]));
    const window = handle.store.getState().transcriptWindow;
    expect(window.turnLayout?.rows.map((r) => r.rowId)).toEqual([
      "assistant:turn-1",
    ]);
    expect(window.records.messages.has("x")).toBe(true);
  } finally {
    handle.dispose();
  }
});

function reconnectDuringSteer(
  focused: boolean,
  parts: number,
  appends: number,
) {
  const { handle, callbacks, turnRequests, deliver } = store();
  const window = () => handle.store.getState().transcriptWindow;
  const initial = opening();
  const view = focused
    ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
    : {};
  const oldId = "assistant:turn-1";
  const rows = Array.from({ length: parts * 2 - 1 }, (_, i) =>
    i % 2 === 0 ? oldId + ":part:" + i / 2 : "prompt-" + i,
  );
  const split = group("new");
  split.placement.rows = rows.map((rowId, i) => ({
    rowId,
    ordinal: i + 1,
    hidden: false,
    context: {},
  }));
  const messages = rows.map((row, i) =>
    i % 2
      ? userMessage(row, i + 2)
      : assistantMessage(i === 0 ? "x" : "part-" + i, i + 2),
  );
  split.order = messages.map(({ messageId }) => ({
    kind: "message",
    id: messageId,
    tag: "new",
  }));
  const ids = ["question", ...rows, "reaction-a", "reaction-b"];
  const chunk = indexPart(1, ids);
  const entries = chunk.chunk.entries.map((e, i) => ({
    ...e,
    rowId: ids[i],
    role: ids[i].startsWith("assistant:")
      ? ("assistant" as const)
      : ("user" as const),
  }));
  try {
    deliver({ ...initial, snapshot: { ...initial.snapshot, ...view } });
    callbacks.onSkeletonChunk(indexPart(1, ["turn-1"]));
    const before = window().records.messages.get("x")?.record;
    expect(before).toBeDefined();
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onSubscribeAttempt?.();
    callbacks.onConnectionStatus("open", null, null, null);
    deliver({
      ...initial,
      snapshot: {
        ...initial.snapshot,
        ...view,
        rowCount: ids.length,
        turns: [],
        liveTurnIds: [],
        activeTurn: null,
        runStatus: "idle",
        tail: { ...empty, fromOrdinal: ids.length },
      },
    });
    handle.store.getState().reportVisibleTranscriptRange({
      fromOrdinal: 1,
      toOrdinal: rows.length + 1,
    });
    const notice = openChatSubscribeWindowedServerFrameSchemaV183.parse(
      manifest(split),
    );
    if (notice.kind !== "turn") throw new Error("Expected turn");
    deliver(notice);
    callbacks.onSkeletonChunk({ ...chunk, chunk: { ...chunk.chunk, entries } });
    for (let i = 1; i <= appends; i++) {
      callbacks.onIndexChanged({
        ...base,
        kind: "indexChanged",
        epoch: 1,
        rowCount: ids.length + i,
        indexRevision: 1 + i,
        changes: [
          {
            type: "appended",
            entries: [{ ...entries[0], rowId: "other-" + i }],
          },
        ],
      });
      handle.store.getState().askAgainForMissingRows();
      expect(
        window().turns?.targets?.get(turnId)?.manifest.placement.rows,
      ).toEqual(split.placement.rows);
      expect(window().records.messages.get("x")?.record).toBe(before);
      expect(window().turnLayout?.rows.map((r) => r.rowId)).toEqual([oldId]);
    }
    expect(
      turnRequests
        .filter(
          (r) =>
            (r.kind === "readTurn" ? r.request.turnId : r.turnId) === turnId,
        )
        .map((r) => r.kind),
    ).toEqual(["readTurn"]);
    split.placement.indexRevision = 1 + appends;
    deliver({
      ...manifest(split),
      bodies: {
        messages,
        events: [],
        recordTags: {
          messages: Object.fromEntries(
            messages.map((m) => [m.messageId, "new"]),
          ),
          events: {},
        },
      },
    });
    expect(window().turnLayout?.rows.map((r) => r.rowId)).toEqual(rows);
    expect(window().turns?.frozen.has(turnId)).toBe(false);
  } finally {
    handle.dispose();
  }
}

it.each([false, true])(
  "keeps the old body and the read for a staged steer across an unrelated append, focused=%s",
  (focused) => {
    reconnectDuringSteer(focused, 2, 1);
  },
);

it("publishes each split atomically across randomized reconnects, steers and intervening appends", () => {
  let seed = 213;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 16; i++)
    reconnectDuringSteer(next() % 2 === 0, 2 + (next() % 4), 1 + (next() % 5));
});

it.each(["range", "turn"])(
  "does not let an old %s denial mark a newer missing version",
  (kind) => {
    const h = createWindowedHarness();
    try {
      const callbacks = h.callbacks();
      const deliver = callbacks.onRecordFrame;
      if (!deliver) throw new Error("Missing record stream");
      const first = opening();
      const orig = group("a");
      deliver({
        ...first,
        snapshot: {
          ...first.snapshot,
          turns: [orig],
          tail: { ...empty, fromOrdinal: 1 },
        },
      });
      callbacks.onSkeletonChunk(indexPart(1, ["turn-1"]));
      const read = h.turnRequests.find((f) => f.kind === "readTurn");
      if (!read) throw new Error("Expected turn request");
      const id = "assistant:turn-1";
      const older = openChatSubscribeWindowedServerFrameSchemaV183.parse(
        kind === "range"
          ? {
              ...base,
              kind: "range",
              range: {
                requestId: h.lastRangeRequestId(),
                epoch: 1,
                fromOrdinal: 0,
                rowIds: [id],
                incompleteRowIds: [id],
                ...empty,
                rowContext: {},
                reachedStart: true,
                reachedEnd: true,
              },
            }
          : {
              ...manifest(orig),
              answer: {
                requestId: read.request.requestId,
                turnId,
                status: "unavailable",
                unchanged: [],
                unavailable: [{ kind: "message", id: "x" }],
              },
            },
      );
      if (older.kind !== "range" && older.kind !== "turn")
        throw new Error("Expected read answer");
      callbacks.onIndexChanged({
        ...base,
        kind: "indexChanged",
        epoch: 1,
        rowCount: 1,
        indexRevision: 2,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 0,
                entry: {
                  ...indexPart(2, ["turn-1"]).chunk.entries[0],
                  bodyDigest: "newer",
                },
              },
            ],
          },
        ],
      });
      const newer = group("b");
      newer.placement.indexRevision = 2;
      deliver(manifest(newer));
      deliver(older);
      const window = h.handle.store.getState().transcriptWindow;
      expect(window.turns?.targets?.get(turnId)?.missing).toEqual(newer.order);
      expect(window.unavailableRowIds).toEqual([]);
      expect(window.unavailableRowOrdinals).toEqual([]);
    } finally {
      h.handle.dispose();
    }
  },
);

it.each(["turn", "snapshot"])(
  "keeps the picture and asks once for a baseline after conflicting rows in a %s",
  (kind) => {
    const { deliver, handle, resnapshotCount } = store();
    try {
      const before = handle.store.getState().messages[0];
      const turns = [
        group("a"),
        {
          ...group("b"),
          turnId: "t/other",
          order: [{ kind: "message" as const, id: "other", tag: "b" }],
        },
      ];
      const first = opening();
      const invalid =
        kind === "turn"
          ? manifest(...turns)
          : { ...first, snapshot: { ...first.snapshot, turns } };
      deliver(invalid);
      deliver(invalid);
      expect(handle.store.getState().messages).toEqual([before]);
      expect(resnapshotCount()).toBe(1);
      deliver(first);
      deliver(delta);
      expect(handle.store.getState().messages).toMatchObject([
        { blocks: [{ text: "hello" }] },
      ]);
    } finally {
      handle.dispose();
    }
  },
);

it("keeps the predecessor until a delayed renamed owner takes its seat even across a later index change", () => {
  const { deliver, handle, callbacks, turnRequests } = store();
  try {
    const first = opening();
    const next = {
      ...group("b"),
      turnId: "t/real",
      placement: {
        epoch: 1,
        indexRevision: 2,
        rows: [
          { rowId: "assistant:real", ordinal: 0, hidden: false, context: {} },
        ],
      },
    };
    const before = handle.store.getState().messages[0];
    const picture = () => handle.store.getState().transcriptWindow;
    deliver({
      ...first,
      snapshot: {
        ...first.snapshot,
        turns: [next],
        liveTurnIds: [next.turnId],
        recordIndexRevision: 2,
        activeTurn: runningTurn("real"),
        tail: { ...empty, fromOrdinal: 1 },
      },
    });
    callbacks.onSkeletonChunk(indexPart(2, ["real"]));
    callbacks.onIndexChanged({
      ...base,
      kind: "indexChanged",
      epoch: 1,
      rowCount: 2,
      indexRevision: 3,
      changes: [
        { type: "appended", entries: indexPart(3, ["other"]).chunk.entries },
      ],
    });
    expect(handle.store.getState().messages[0]).toBe(before);
    expect(picture().turns?.frozen.has(turnId)).toBe(true);
    expect(turnRequests.some((f) => f.kind === "releaseTurn")).toBe(false);
    deliver({
      ...manifest({
        ...next,
        placement: { ...next.placement, indexRevision: 3 },
      }),
      bodies: {
        ...empty,
        messages: [assistantWithBlocks("x", 2, "real", [])],
        recordTags: { messages: { x: "b" }, events: {} },
      },
    });
    expect([...(picture().turns?.published.keys() ?? [])]).toEqual([
      next.turnId,
    ]);
    expect(handle.store.getState().messages).toMatchObject([
      { messageId: "x", turnId: "real" },
    ]);
  } finally {
    handle.dispose();
  }
});

it("keeps 500 omitted settled owners proven across an epoch change and repositions them by row ID", () => {
  const harness = createWindowedHarness();
  const callbacks = harness.callbacks();
  const deliver = callbacks.onRecordFrame;
  if (!deliver) throw new Error("Missing record stream");
  try {
    const first = opening();
    const ids = Array.from({ length: 500 }, (_, i) => "old-" + i);
    const history = ids.map((id, ordinal) => ({
      ...group("a"),
      turnId: "t/" + id,
      terminal: true,
      order: [{ kind: "message" as const, id, tag: "a" }],
      placement: {
        epoch: 1,
        indexRevision: 1,
        rows: [
          { rowId: "assistant:" + id, ordinal, hidden: false, context: {} },
        ],
      },
    }));
    const current = group("a");
    current.placement.rows[0].ordinal = ids.length;
    const rowCount = ids.length + 1;
    const messages = [
      ...ids.map((id) => assistantWithBlocks(id, 1, id, [])),
      assistantMessage("x", 1),
    ];
    deliver({
      ...first,
      snapshot: {
        ...first.snapshot,
        rowCount,
        turns: [...history, current],
        tail: {
          ...empty,
          fromOrdinal: 0,
          messages,
          recordTags: {
            messages: Object.fromEntries(
              messages.map((m) => [m.messageId, "a"]),
            ),
            events: {},
          },
        },
      },
    });
    callbacks.onSkeletonChunk(indexPart(1, [...ids, "turn-1"]));
    const w = () => harness.handle.store.getState().transcriptWindow;
    const previous = w().turns?.published;
    const running = {
      ...current,
      placement: { ...current.placement, epoch: 2, indexRevision: 0 },
    };
    deliver({
      ...first,
      snapshot: {
        ...first.snapshot,
        transcriptEpoch: 2,
        recordIndexRevision: 0,
        rowCount,
        turns: [running],
        tail: { ...first.snapshot.tail, fromOrdinal: ids.length },
      },
    });
    const reversed = [...ids].reverse();
    const part = indexPart(0, [...reversed, "turn-1"]);
    callbacks.onSkeletonChunk({ ...part, chunk: { ...part.chunk, epoch: 2 } });
    harness.handle.store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: rowCount });
    expect(w().turns?.frozen.size).toBe(0);
    expect(w().turnLayout?.rows.map((r) => r.turnId)).toEqual([
      ...reversed.map((id) => "t/" + id),
      turnId,
    ]);
    for (const t of history)
      expect(w().turns?.published.get(t.turnId)).toBe(previous?.get(t.turnId));
    expect(harness.turnRequests).toEqual([]);
  } finally {
    harness.handle.dispose();
  }
});

it.each(["snapshot", "turn"])(
  "stops retrying after a conflicting answer, accepts a fitting %s, and lets a new conflict ask again",
  (kind) => {
    vi.useFakeTimers();
    const { deliver, callbacks, handle, resnapshotCount } = store();
    try {
      callbacks.onSkeletonChunk(indexPart(1, ["turn-1"]));
      const before = handle.store.getState().messages[0];
      const conflict = manifest(group("a"), {
        ...group("b"),
        turnId: "t/other",
        order: [{ kind: "message", id: "y", tag: "b" }],
      });
      const first = opening();
      const answer = {
        ...first,
        snapshot: { ...first.snapshot, turns: conflict.turns },
      };
      deliver(conflict);
      expect(resnapshotCount()).toBe(1);
      for (let i = 0; i < 4; i++) {
        deliver(answer);
        vi.advanceTimersByTime(30000);
        expect(handle.store.getState().messages[0]).toBe(before);
        expect(resnapshotCount()).toBe(1);
      }
      if (kind === "snapshot") deliver(first);
      else deliver({ ...manifest(group("a")), bodies: first.snapshot.tail });
      deliver(delta);
      expect(handle.store.getState().messages).toMatchObject([
        { blocks: [{ text: "hello" }] },
      ]);
      vi.advanceTimersByTime(30000);
      expect(resnapshotCount()).toBe(1);
      deliver(conflict);
      expect(resnapshotCount()).toBe(2);
      vi.advanceTimersByTime(30000);
      expect(resnapshotCount()).toBe(3);
    } finally {
      handle.dispose();
      vi.useRealTimers();
    }
  },
);

it.each(["detailed", "focused"])(
  "does not reread an answered steer while its previous owner is missing in %s",
  (view) => {
    const h = createWindowedHarness();
    const state = () => h.handle.store.getState();
    const { onRecordFrame: deliver, ...callbacks } = h.callbacks();
    if (!deliver) throw new Error("Missing record handler");
    const prompt = userMessage("prompt", 2);
    const first = opening();
    const viewInfo =
      view === "focused"
        ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
        : {};
    const previous: TurnManifest = {
      ...group("old"),
      turnId: "m/prompt",
      terminal: true,
      order: [{ kind: "message", id: "prompt", tag: "old" }],
      placement: {
        epoch: 1,
        indexRevision: 1,
        rows: [{ rowId: "prompt", ordinal: 0, hidden: false, context: {} }],
      },
    };
    const rows = [
      "assistant:turn-1:part:0",
      "prompt",
      "assistant:turn-1:part:1",
    ];
    const split = group("new");
    split.placement.rows = rows.map((rowId, ordinal) => ({
      rowId,
      ordinal,
      hidden: false,
      context: {},
    }));
    const messages = [
      assistantMessage("x", 1),
      prompt,
      assistantMessage("y", 3),
    ];
    split.order = messages.map((m) => ({
      kind: "message",
      id: m.messageId,
      tag: "new",
    }));
    try {
      deliver({
        ...first,
        snapshot: {
          ...first.snapshot,
          ...viewInfo,
          runStatus: "idle",
          activeTurn: null,
          turns: [previous],
          liveTurnIds: [],
          tail: {
            ...empty,
            fromOrdinal: 0,
            messages: [prompt],
            recordTags: { messages: { prompt: "old" }, events: {} },
          },
        },
      });
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      callbacks.onSubscribeAttempt?.();
      callbacks.onConnectionStatus("open", null, null, null);
      deliver({
        ...first,
        snapshot: {
          ...first.snapshot,
          ...viewInfo,
          rowCount: 3,
          turns: [split],
          tail: { ...empty, fromOrdinal: 3 },
        },
      });
      const part = indexPart(1, rows);
      const entries = part.chunk.entries.map((entry, i) => ({
        ...entry,
        rowId: rows[i],
        role: i === 1 ? ("user" as const) : ("assistant" as const),
      }));
      callbacks.onSkeletonChunk({ ...part, chunk: { ...part.chunk, entries } });
      state().reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 3 });
      const check = h.turnRequests.find(
        (frame) =>
          frame.kind === "readTurn" && frame.request.turnId === previous.turnId,
      );
      if (check?.kind !== "readTurn")
        throw new Error("Expected a read of the previous owner");
      const count = h.rangeRequests.length;
      expect(h.rangeRequests.at(-1)?.fromOrdinal).toBe(0);
      const bodies = {
        messages,
        events: [],
        recordTags: {
          messages: { x: "new", prompt: "new", y: "new" },
          events: {},
        },
      };
      deliver({
        ...base,
        kind: "range",
        range: {
          ...bodies,
          requestId: h.lastRangeRequestId(),
          epoch: 1,
          fromOrdinal: 0,
          rowIds: rows,
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
      });
      for (let i = 0; i < 5; i++) state().askAgainForMissingRows();
      const turns = state().transcriptWindow.turns;
      expect(turns?.targets?.get(turnId)?.missing).toEqual([]);
      expect(turns?.linked.get(turnId)?.has(previous.turnId)).toBe(true);
      expect(state().messages.map((m) => m.messageId)).toEqual(["prompt"]);
      expect(h.rangeRequests).toHaveLength(count);
      const removed: TurnManifest = {
        ...previous,
        state: "removed",
        order: [],
        placement: { ...previous.placement, rows: [] },
      };
      deliver({
        ...manifest(removed),
        answer: {
          requestId: check.request.requestId,
          turnId: previous.turnId,
          status: "ok",
          unchanged: [],
          unavailable: [],
        },
      });
      expect(state().messages.map((m) => m.messageId)).toEqual([
        "x",
        "prompt",
        "y",
      ]);
    } finally {
      h.handle.dispose();
    }
  },
);
