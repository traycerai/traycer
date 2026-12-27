import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { afterEach, expect, it, vi } from "vitest";
import { isOrdinalSeated } from "../transcript-window";
import {
  answer,
  oneRow,
  focusedFrame,
  viewsOf,
  createHarness,
  streamAt,
  type Harness,
  type FakeStream,
} from "./chat-transcript-views-harness";
import { askAt } from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  hostAnswer,
  hostSkeleton,
  hostSnapshot,
  indexChanged,
  runningTurnTranscript,
  runningTurnOfSize,
  runningActiveTurn,
  type HostTranscript,
  userMessage,
} from "./held-records-host-fixture";

const host = runningTurnTranscript([]);
const harnesses: Harness[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
});

function opening(source: HostTranscript) {
  const harness = createHarness("detailed", false);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  const { callbacks } = stream;
  const state = harness.handle.store.getState;
  const snapshot = hostSnapshot(source, 1);
  function auxiliary(indexRevision: number, rowCount: number) {
    callbacks.onWindowedSnapshot({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        indexRevision,
        rowCount,
        tail: { ...snapshot.snapshot.tail, fromOrdinal: rowCount },
      },
    });
  }
  answer(stream, {
    ...snapshot,
    snapshot: { ...snapshot.snapshot, indexRevision: 0 },
  });
  callbacks.onSkeletonChunk(
    hostSkeleton(source, 1, { fromOrdinal: 0, toOrdinal: 54 }),
  );
  function delta(blockId: string) {
    callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: { type: "text.delta", blockId, timestamp: 101, delta: "more" },
    });
  }
  function append(indexRevision: number) {
    const rowCount = 54 + indexRevision;
    callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        indexRevision,
        rowCount,
        changes: [
          {
            type: "appended",
            entries: [{ ...source.entries[0], rowId: "new-" + indexRevision }],
          },
        ],
      }),
    );
  }
  const seated = (ordinal: number) =>
    isOrdinalSeated(state().transcriptWindow, ordinal);
  const reply = () =>
    callbacks.onRange(hostAnswer(source, askAt(stream, -1), 1));
  reply();
  return { stream, state, callbacks, delta, append, auxiliary, seated, reply };
}

function changeAt47(callbacks: FakeStream["callbacks"]) {
  callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 1,
      rowCount: 54,
      changes: [
        {
          type: "updated",
          entries: [
            {
              ordinal: 47,
              entry: {
                ...host.entries[47],
                bodyDigest: host.entries[49].bodyDigest,
              },
            },
          ],
        },
      ],
    }),
  );
}

it("keeps unchanged slices of a cold reply that an index echo overtook", () => {
  const { stream, callbacks, reply, seated, state } = opening(host);
  expect(askAt(stream, -1)).toMatchObject({ toOrdinal: 53 });
  changeAt47(callbacks);
  reply();
  expect([45, 47, 49].map(seated)).toEqual([true, false, true]);
  state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 51 });
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 47, toOrdinal: 47 });
});

it("retires both deferred writes before either echo, leaving the intervening slice seated", () => {
  const { append, auxiliary, delta, reply, seated } = opening(host);
  reply();
  expect([43, 45, 47].map(seated)).toEqual([true, true, true]);
  append(1);
  auxiliary(1, 55);
  delta("after-s-1");
  delta("after-s-3");
  expect([43, 45, 47].map(seated)).toEqual([false, true, false]);
});

it("does not certify an old reply while the write's echo is missing", () => {
  const { delta, reply, seated } = opening(host);
  delta("after-s-3");
  reply();
  expect(seated(47)).toBe(false);
});

it("keeps visible siblings of an oversized turn during a deferred write", () => {
  const { append, auxiliary, delta, reply, seated, state, stream, callbacks } =
    opening(runningTurnOfSize([], 20 * 1024 * 1024));
  state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 54 });
  reply();
  expect(state().transcriptWindow.hydratedBytes).toBeGreaterThan(
    20 * 1024 * 1024,
  );
  expect([43, 45, 47].map(seated)).toEqual([true, true, true]);
  append(1);
  const request = askAt(stream, -1);
  auxiliary(1, 55);
  delta("after-s-3");
  expect([43, 45, 47].map(seated)).toEqual([true, true, false]);
  const tail = hostAnswer(
    host,
    { ...request, fromOrdinal: 0, toOrdinal: 0 },
    1,
  );
  callbacks.onRange({
    ...tail,
    range: {
      ...tail.range,
      fromOrdinal: 54,
      rowIds: ["new-1"],
      messages: tail.range.messages.map((m) => ({ ...m, messageId: "new-1" })),
      reachedStart: false,
      reachedEnd: true,
    },
  });
  expect([43, 45].map(seated)).toEqual([true, true]);
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 47, toOrdinal: 47 });
});

function readingWithPendingRepair() {
  const { state, stream, callbacks, reply } = opening(host);
  changeAt47(callbacks);
  reply();
  state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 54 });
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 47, toOrdinal: 47 });
  const count = stream.ranges.length;
  callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 2,
      rowCount: 55,
      changes: [
        {
          type: "appended",
          entries: [{ ...host.entries[52], rowId: "next-steer" }],
        },
      ],
    }),
  );
  expect(stream.ranges).toHaveLength(count);
  return { reply, state, stream };
}

it("lets a click on the new tail pass the lost visible repair", () => {
  const { state, stream } = readingWithPendingRepair();
  state().requestTranscriptOrdinal(54);
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 54, toOrdinal: 54 });
});

it("waits for a visible repair in the same running turn when the tail grows", () => {
  const { reply, stream } = readingWithPendingRepair();
  reply();
  expect(askAt(stream, -1)).toMatchObject({ fromOrdinal: 54, toOrdinal: 54 });
});

// A later live user is already seated, so a jump can request one earlier
// slice independently of a second read of the same cold assistant.
function coldSiblings() {
  const harness = createHarness("detailed", false);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  const { callbacks } = stream;
  const state = harness.handle.store.getState;
  const snapshot = hostSnapshot(host, 1);
  const user = userMessage("tail", 100);
  answer(stream, {
    ...snapshot,
    snapshot: {
      ...snapshot.snapshot,
      indexRevision: 0,
      rowCount: 55,
      tail: {
        fromOrdinal: 54,
        rowIds: [user.messageId],
        messages: [user],
        events: [],
      },
    },
  });
  const skeleton = hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: 54 });
  callbacks.onSkeletonChunk({
    ...skeleton,
    chunk: {
      ...skeleton.chunk,
      entries: [
        ...host.entries,
        { ...host.entries[0], rowId: user.messageId, createdAt: 100 },
      ],
    },
  });
  const request = (ordinal: number) => {
    state().requestTranscriptOrdinal(ordinal);
    const read = askAt(stream, -1);
    expect(read).toMatchObject({ fromOrdinal: ordinal, toOrdinal: ordinal });
    return hostAnswer(host, read, 1);
  };
  let indexRevision = 0;
  function echo(changed: number) {
    callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        indexRevision: ++indexRevision,
        rowCount: 55,
        changes: [
          {
            type: "updated",
            entries: [43, 47].map((ordinal) => ({
              ordinal,
              entry:
                ordinal === changed
                  ? {
                      ...host.entries[ordinal],
                      bodyDigest: host.entries[49].bodyDigest,
                    }
                  : host.entries[ordinal],
            })),
          },
        ],
      }),
    );
  }
  return { request, echo, state, callbacks, stream };
}

it("keeps the seated end of a running turn after a cold echo overtakes two reads", () => {
  const { request, echo, callbacks, state } = coldSiblings();
  const early = request(43);
  const last = request(53);
  echo(47);
  callbacks.onRange(last);
  expect(isOrdinalSeated(state().transcriptWindow, 53)).toBe(true);
  callbacks.onRange({
    ...early,
    range: {
      ...early.range,
      messages: early.range.messages
        .filter((m) => m.messageId !== "s-6")
        .map((m) =>
          m.role === "assistant" ? { ...m, blocks: m.blocks.slice(0, -2) } : m,
        ),
    },
  });
  const window = state().transcriptWindow;
  expect(isOrdinalSeated(window, 53)).toBe(true);
  const assistant = window.records.messages.get("new-turn")?.record;
  expect(
    assistant?.role === "assistant" && assistant.blocks.at(-1)?.blockId,
  ).toBe("after-s-6");
});

it("charges the three actual sibling repairs when successive replies expose a different gap", () => {
  const { request, echo, callbacks, state, stream } = coldSiblings();
  const early = request(43);
  const later = request(47);
  echo(43);
  callbacks.onRange(later);
  state().requestTranscriptOrdinal(null);
  state().reportVisibleTranscriptRange({ fromOrdinal: 47, toOrdinal: 48 });
  echo(47);
  callbacks.onRange(early);
  for (const ordinal of [47, 43, 47]) {
    const read = askAt(stream, -1);
    expect(read).toMatchObject({ fromOrdinal: ordinal, toOrdinal: ordinal });
    const other = ordinal === 47 ? 43 : 47;
    state().reportVisibleTranscriptRange({
      fromOrdinal: other,
      toOrdinal: other + 1,
    });
    echo(other);
    callbacks.onRange(hostAnswer(host, read, 1));
  }
  expect(stream.ranges.map((r) => r.fromOrdinal)).toEqual([43, 47, 47, 43, 47]);
});

function backgroundFollow() {
  const harness = createHarness("detailed", true);
  harnesses.push(harness);
  answer(streamAt(harness.session, 0), oneRow("start", 1));
  const views = viewsOf(harness);
  views.openBehind("focused");
  const stream = streamAt(harness.beside, 0);
  const frame = focusedFrame(hostSnapshot(host, 1));
  answer(stream, {
    ...frame,
    snapshot: { ...frame.snapshot, indexRevision: 0 },
  });
  const read = askAt(stream, -1);
  expect(read.toOrdinal).toBe(53);
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(host, 1, { fromOrdinal: 0, toOrdinal: 51 }),
  );
  function classify(indexRevision: number) {
    stream.callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        indexRevision,
        rowCount: 54,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 53,
                entry: { ...host.entries[53], focusedClass: "none" },
              },
            ],
          },
        ],
      }),
    );
  }
  classify(1);
  return { stream, views, read, classify };
}

it("keeps an overlapping background tail while the partial index hides the last slice", () => {
  const { stream, read } = backgroundFollow();
  expect(stream.ranges).toHaveLength(1);
  stream.callbacks.onRange(hostAnswer(host, read, 1));
  expect(stream.ranges.length).toBeGreaterThan(1);
});

it("requests the uncovered opening immediately on selecting the background view", () => {
  const { stream, views } = backgroundFollow();
  expect(stream.ranges).toHaveLength(1);
  views.open("focused");
  expect(askAt(stream, -1).toOrdinal).toBe(52);
});

it("keeps the original deadline across repeated classifications and replans after a lost background read", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { stream, classify, read } = backgroundFollow();
    vi.advanceTimersByTime(12_000);
    classify(2);
    vi.advanceTimersByTime(17_999);
    classify(3);
    expect(stream.ranges).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, -1).requestId).not.toBe(read.requestId);
    expect(askAt(stream, -1).toOrdinal).toBe(52);
  } finally {
    vi.useRealTimers();
  }
});

it("lets a new writer on the same connection get its own read", () => {
  const { stream, classify } = backgroundFollow();
  stream.callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hasBinaryPayload: false,
    runStatus: "running",
    activeTurn: { ...runningActiveTurn(), turnId: "other" },
  });
  classify(2);
  expect(stream.ranges).toHaveLength(2);
});

it("keeps an overlapping background read when a new slice crosses an index gap", () => {
  const { stream, read } = backgroundFollow();
  const entry = {
    ...host.entries[53],
    rowId: "assistant:t-new:part:7",
    focusedClass: "drawn" as const,
  };
  stream.callbacks.onIndexChanged(
    indexChanged({
      epoch: 1,
      indexRevision: 2,
      rowCount: 55,
      changes: [{ type: "appended", entries: [entry] }],
    }),
  );
  expect(stream.ranges).toHaveLength(1);
  stream.callbacks.onRange(hostAnswer(host, read, 1));
  expect(askAt(stream, -1).toOrdinal).toBe(54);
});

it("replans the opening on a complete index before a held partial read returns", () => {
  const { stream } = backgroundFollow();
  expect(stream.ranges).toHaveLength(1);
  const chunk = hostSkeleton(host, 1, { fromOrdinal: 51, toOrdinal: 54 });
  stream.callbacks.onSkeletonChunk({
    ...chunk,
    chunk: {
      ...chunk.chunk,
      entries: chunk.chunk.entries.map((entry, i) =>
        i === 2 ? { ...entry, focusedClass: "none" } : entry,
      ),
    },
  });
  expect(askAt(stream, -1).toOrdinal).toBe(52);
});

function repairHost(split: boolean, blocksVersion: number | undefined) {
  const messages = Array.from(host.lookup.messagesById.values()).flatMap(
    (m): Message[] => {
      if (m.role !== "assistant") return [m];
      const next = {
        ...m,
        blocksVersion,
        usage: split
          ? m.usage
          : { inputTokens: 2, outputTokens: 4, totalTokens: 6 },
        blocks: m.blocks.map((b) =>
          b.type === "text" && b.blockId === "after-s-3"
            ? { ...b, text: "s-3more" }
            : b,
        ),
      };
      return split
        ? [
            { ...next, blocks: next.blocks.slice(0, 11) },
            {
              ...next,
              messageId: "new-turn:cont:2",
              blocks: next.blocks.slice(11),
            },
          ]
        : [next];
    },
  );
  const input = {
    messages,
    events: [],
    activeTurnId: "t-new",
    chatId: CHAT_ID,
  };
  return {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

it.each([
  { split: false, version: 2 },
  { split: false, version: 1 },
  { split: false, version: undefined },
  { split: true, version: 2 },
  { split: true, version: 1 },
  { split: true, version: undefined },
])(
  "installs a repair before the usage echo for a sibling (split $split, version $version)",
  ({ split, version }) => {
    const { stream, state, callbacks, reply, seated } = opening(host);
    const repair = repairHost(split, version);
    function change(indexRevision: number, ordinals: number[]) {
      callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          indexRevision,
          rowCount: 54,
          changes: [
            {
              type: "updated",
              entries: ordinals.map((ordinal) => ({
                ordinal,
                entry: repair.entries[ordinal],
              })),
            },
          ],
        }),
      );
    }
    change(1, split ? [41, 43, 45, 47, 49, 51, 53] : [47]);
    reply();
    state().reportVisibleTranscriptRange({ fromOrdinal: 43, toOrdinal: 54 });
    expect(seated(47)).toBe(false);
    const read = askAt(stream, -1);
    const target = split ? 53 : 47;
    expect(read).toMatchObject({ fromOrdinal: target, toOrdinal: target });
    const count = stream.ranges.length;
    callbacks.onRange(hostAnswer(repair, read, 1));
    function check() {
      const messages = state().messages;
      const blocks = messages.flatMap((m) =>
        m.role === "assistant" ? m.blocks : [],
      );
      expect(blocks.filter((b) => b.blockId === "after-s-3")).toMatchObject([
        { text: "s-3more" },
      ]);
      expect(blocks.filter((b) => b.blockId === "after-s-6")).toHaveLength(1);
      expect(
        blocks.filter((b) => b.type === "steer" && b.messageId === "s-6"),
      ).toHaveLength(1);
      const entries = buildRowSkeleton(
        { messages, events: [], activeTurnId: "t-new", chatId: CHAT_ID },
        () => "",
        null,
      );
      const entry = entries.find((e) => e.rowId === repair.entries[47].rowId);
      expect(entry?.bodyDigest).toBe(repair.entries[47].bodyDigest);
      expect(seated(target)).toBe(true);
      expect(
        stream.ranges.slice(count).filter((r) => r.fromOrdinal === target),
      ).toHaveLength(0);
    }
    check();
    if (!split) change(2, [53]);
    check();
  },
);
