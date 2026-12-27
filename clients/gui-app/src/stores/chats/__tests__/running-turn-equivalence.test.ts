import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { expect, it } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  isOrdinalSeated,
  refreshDeferredTurn,
  retireRunningRows,
  streamWindowMessage,
  type TranscriptWindow,
} from "../transcript-window";
import { holdsFirstScreen } from "../use-first-screen-loaded";
import { transcriptListRows } from "../transcript-list-rows";
import { model } from "./transcript-list-rows-fixtures";
import {
  CHAT_ID,
  runningTurnTranscript,
  hostTranscript,
  oldTurnOf,
} from "./held-records-host-fixture";
import { AT_THE_NEWEST } from "./background-transcript-fixtures";

const seed = 612071;
const turnId = "t-new";
const source = runningTurnTranscript([]).lookup.messagesById;
const base = source.get("new-turn");
if (base?.role !== "assistant") throw new Error("Missing assistant");
const steers = [...source.values()].filter((m) => m.messageId.startsWith("s-"));
const initial = {
  ...base,
  blocks: base.blocks.map((b) =>
    b.type === "text" ? { ...b, text: "hello 🌱" } : b,
  ),
};
function projection(messages: readonly Message[]) {
  const input = { messages, events: [], activeTurnId: turnId, chatId: CHAT_ID };
  return {
    rows: projectTranscriptRows(input),
    entries: buildRowSkeleton(input, () => "", null),
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

function answer(
  message: typeof initial,
  epoch: number,
  fromOrdinal: number,
  toOrdinal: number,
) {
  return rangeFor([message, ...steers], epoch, fromOrdinal, toOrdinal);
}

function rangeFor(
  messages: readonly Message[],
  epoch: number,
  fromOrdinal: number,
  toOrdinal: number,
) {
  const { rows, lookup } = projection(messages);
  const served = sliceTranscriptRange(
    rows,
    lookup,
    { fromOrdinal, toOrdinal, maxBytes: 1024 * 1024 },
    null,
  );
  return {
    requestId: "reply",
    epoch,
    fromOrdinal: served.fromOrdinal,
    rowIds: [...served.rowIds],
    incompleteRowIds: [...served.incompleteRowIds],
    messages: [...served.messages],
    events: [...served.events],
    rowContext: served.rowContext,
    reachedStart: served.reachedStart,
    reachedEnd: served.reachedEnd,
    truncatedAtOrdinal: served.truncatedAtOrdinal,
  };
}

function opened(message: typeof initial, epoch: number) {
  const { entries } = projection([message, ...steers]);
  const rowCount = entries.length;
  const window = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch,
      indexRevision: 0,
      rowCount,
      tail: { fromOrdinal: rowCount, messages: [], events: [] },
    },
    null,
    null,
  );
  const indexed = applySkeletonChunk(window, {
    epoch,
    fromOrdinal: 0,
    entries: [...entries],
    isFinal: true,
  });
  return applyRangeResponse(
    indexed,
    answer(message, epoch, 0, rowCount - 1),
    turnId,
    null,
  );
}

function presentation(window: TranscriptWindow, anchor: number) {
  const { messages, events, rowContext } = hydratedRecords(window);
  const rows = projectTranscriptRows({
    messages,
    events,
    chatId: CHAT_ID,
    activeTurnId: turnId,
  });
  const projected = rows.map((row) => model(row.rowId));
  const classes = focusedRowClasses(rows, messages, events, null).classes;
  const state = { snapshotLoaded: true, transcriptWindow: window };
  const views = (["focused", "detailed"] as const).map((index) => {
    const rendered =
      index === "detailed"
        ? projected
        : projected.filter(
            (_, i) => classes[i] === "drawn" || classes[i] === "full",
          );
    const list = transcriptListRows({
      window,
      projected,
      rendered,
      splitLongTurns: true,
      oldHistory: null,
    });
    return {
      loaded: holdsFirstScreen(state, index, AT_THE_NEWEST),
      seats: list.map((r) => [r.key, r.kind]),
      anchor: list.at(anchor)?.key,
    };
  });
  return JSON.stringify({ messages, events, rowContext, views });
}

it.each(Array.from({ length: 20 }, (_, i) => seed + i))(
  "keeps both views through 500 writes and delayed replies, seed %i",
  (start) => {
    let random = start;
    function next(n: number) {
      random = (Math.imul(1664525, random) + 1013904223) >>> 0;
      return Math.floor((random / 4294967296) * n);
    }
    let message = initial;
    let epoch = 1;
    let original = opened(initial, epoch);
    let current = opened(initial, epoch);
    let pending = answer(message, epoch, 0, 12);
    let delay = next(12);
    let kept = 0;
    for (let step = 0; step < 500; step++) {
      const i = next(7);
      const id = i === 0 ? "head" : "after-s-" + i;
      const action = next(12);
      if (action === 0) {
        epoch++;
        original = opened(message, epoch);
        current = opened(message, epoch);
      } else if (delay-- <= 0) {
        original = applyRangeResponse(original, pending, turnId, null);
        current = applyRangeResponse(current, pending, turnId, null);
        pending = answer(message, epoch, 2 * i, Math.min(12, 2 * i + next(6)));
        delay = next(12);
      } else if (action <= 3) {
        original = refreshDeferredTurn(original, turnId);
        const selective = retireRunningRows(current, turnId, { blockId: id });
        if (selective && selective.spans.length > 0) kept++;
        current = selective ?? refreshDeferredTurn(current, turnId);
      } else {
        const replacement = action === 5 ? "" : String(step) + "🌿";
        message = {
          ...message,
          blocksVersion: step + 2,
          usage:
            action === 4
              ? { inputTokens: step, outputTokens: 1, totalTokens: step + 1 }
              : message.usage,
          blocks: message.blocks.map((b) =>
            b.type === "text" && b.blockId === id
              ? {
                  ...b,
                  text: action === 6 ? b.text : replacement,
                  status:
                    action === 6
                      ? ("streaming" as const)
                      : ("completed" as const),
                }
              : b,
          ),
        };
        const { entries } = projection([message, ...steers]);
        function apply(window: TranscriptWindow) {
          const written = streamWindowMessage(
            window,
            message.messageId,
            () => message,
            null,
          ).window;
          return applyIndexChange(written, {
            epoch,
            indexRevision: window.indexRevision + 1,
            rowCount: entries.length,
            activeTurnId: turnId,
            changes: [
              {
                type: "updated",
                entries: entries.flatMap((entry, ordinal) =>
                  entry.role === "assistant" &&
                  (ordinal === 2 * i || ordinal === 12)
                    ? [{ entry, ordinal }]
                    : [],
                ),
              },
            ],
          });
        }
        original = apply(original);
        current = apply(current);
      }
      const anchor = next(13);
      const before = presentation(original, anchor);
      const after = presentation(current, anchor);
      if (before !== after) expect(after, "step " + step).toBe(before);
    }
    expect(kept).toBeGreaterThan(0);
  },
);

it("checks usage independently and hashes status, tool results and interview changes without new text", () => {
  const [first, ...rest] = initial.blocks;
  if (first.type !== "text") throw new Error("Missing text");
  const tool = toolCallBlockSchema.parse({
    type: "tool_call",
    blockId: "tool",
    status: "completed",
    timestamp: 10,
    toolName: "bash",
    error: null,
  });
  const old = oldTurnOf(hostTranscript("interview", 100));
  const question =
    old.role === "assistant" && old.blocks.find((b) => b.type === "interview");
  if (!question) throw new Error("Missing question");
  function digest(block: typeof first | typeof tool | typeof question) {
    if (!block) throw new Error("Missing block");
    return projection([{ ...initial, blocks: [block, ...rest] }, ...steers])
      .entries[0].bodyDigest;
  }
  expect(digest(first)).not.toBe(digest({ ...first, status: "streaming" }));
  expect(digest(tool)).not.toBe(digest({ ...tool, error: "failed" }));
  expect(digest(question)).not.toBe(digest({ ...question, error: "closed" }));
  const window = opened(initial, 1);
  const changed = {
    ...initial,
    usage: { inputTokens: 1, outputTokens: 3, totalTokens: 4 },
  };
  const skeleton = projection([changed, ...steers]).entries;
  expect(skeleton.at(-1)?.bodyDigest).toBe(window.skeleton.at(-1)?.bodyDigest);
  const checked = retireRunningRows({ ...window, skeleton }, turnId, {
    dropped: [],
  });
  if (!checked) throw new Error("Expected a split turn");
  expect(isOrdinalSeated(checked, 10)).toBe(true);
  expect(isOrdinalSeated(checked, 12)).toBe(false);
});

it("leaves uncertain membership, dependent children and fenced slices to shared-record recovery", () => {
  const w = opened(initial, 1);
  const row = projection([initial, ...steers]).entries[4];
  const skeleton = [...w.skeleton];
  skeleton[4] = { ...row, bodyDigest: "" };
  for (const input of [
    { ...w, skeleton },
    { ...w, skeletonComplete: false },
    { ...w, invalidated: true },
    { ...w, indexRevisionRebuilding: true },
    { ...w, passiveFollowBodyFences: new Map([[4, row.rowId]]) },
    { ...w, untrackedRetainedSiblingRows: new Set([row.rowId]) },
    { ...w, skeleton: w.skeleton.toReversed() },
    opened(
      {
        ...initial,
        blocks: initial.blocks.map((b, i) =>
          i === 4 ? { ...b, parentBlockId: "head" } : b,
        ),
      },
      1,
    ),
  ])
    expect(retireRunningRows(input, turnId, { dropped: [] })).toBeNull();
});

it.each([undefined, 1])(
  "keeps a later seated steer and slice when an older prefix arrives at version %s",
  (blocksVersion) => {
    const current = { ...initial, blocksVersion };
    const held = opened(current, 1);
    const shorter = { ...current, blocks: current.blocks.slice(0, -2) };
    const earlier = answer(shorter, 1, 2, 2);
    const seated = applyRangeResponse(
      held,
      earlier,
      { servedOnly: true, preferHeldTurnId: null },
      null,
    );
    const checked = retireRunningRows(seated, turnId, { dropped: [] });
    expect(checked).not.toBeNull();
    expect(checked?.records.messages.get(initial.messageId)?.record).toEqual(
      current,
    );
    expect(isOrdinalSeated(seated, 12)).toBe(true);
    const torn = streamWindowMessage(
      held,
      current.messageId,
      () => shorter,
      null,
    ).window;
    expect(retireRunningRows(torn, turnId, { dropped: [] })).toBeNull();
  },
);

function checkRepair(
  current: TranscriptWindow,
  split: boolean,
  blockId: string,
  random: number,
) {
  const assistant = current.records.messages.get(initial.messageId)?.record;
  if (
    assistant?.role !== "assistant" ||
    assistant.blocks.length !== (split ? 11 : 13) ||
    !assistant.blocks.some(
      (b) =>
        b.type === "text" &&
        b.blockId === blockId &&
        b.text === "edited " + random,
    )
  )
    throw new Error("lost repair for " + blockId + " at " + random);
}

// Cold answers have no live-copy preference. Retire the entire turn on the
// reference side so no fresh sibling can influence selection of its repair.
function repairSequence(start: number, split: boolean) {
  let random = start;
  function next(n: number) {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    return Math.floor((random / 4294967296) * n);
  }
  const authority = { servedOnly: true, preferHeldTurnId: null } as const;
  for (let epoch = 1; epoch <= 100; epoch++) {
    const at = next(6) * 2;
    const anchor = next(13);
    const blockId = at === 0 ? "head" : "after-s-" + at / 2;
    const version = next(3);
    const update = {
      ...initial,
      blocksVersion: version || undefined,
      usage: split
        ? initial.usage
        : { inputTokens: epoch, outputTokens: 3, totalTokens: epoch + 3 },
      blocks: initial.blocks.map((b) =>
        b.type === "text" && b.blockId === blockId
          ? { ...b, text: "edited " + random }
          : b,
      ),
    };
    const messages = split
      ? [
          { ...update, blocks: update.blocks.slice(0, 11) },
          {
            ...update,
            messageId: "new-turn:cont:2",
            blocks: update.blocks.slice(11),
          },
          ...steers,
        ]
      : [update, ...steers];
    const { entries } = projection(messages);
    let reference = opened(initial, epoch);
    let current = opened(initial, epoch);
    const delayed = answer(initial, epoch, at, at);
    const target = split ? 12 : at;
    const repair = rangeFor(messages, epoch, target, target);
    function both(step: string, fn: (w: TranscriptWindow) => TranscriptWindow) {
      reference = fn(reference);
      current = fn(current);
      const expected = presentation(reference, anchor);
      const actual = presentation(current, anchor);
      if (expected !== actual)
        expect(actual, step + " epoch " + epoch).toBe(expected);
    }
    function echo(ordinals: number[]) {
      both("index", (w) =>
        applyIndexChange(w, {
          epoch,
          indexRevision: w.indexRevision + 1,
          rowCount: entries.length,
          activeTurnId: turnId,
          changes: [
            {
              type: "updated",
              entries: ordinals.map((ordinal) => ({
                ordinal,
                entry: entries[ordinal],
              })),
            },
          ],
        }),
      );
    }
    echo(split ? [0, 2, 4, 6, 8, 10, 12] : [at]);
    both("overtaken reply", (w) =>
      applyRangeResponse(w, delayed, authority, null),
    );
    reference = refreshDeferredTurn(reference, turnId);
    current =
      retireRunningRows(current, turnId, { dropped: [] }) ??
      refreshDeferredTurn(current, turnId);
    both("repair pending", (w) => w);
    if (epoch % 3 === 0) echo([12]);
    both("served-only repair", (w) =>
      applyRangeResponse(w, repair, authority, null),
    );
    checkRepair(current, split, blockId, random);
    echo([12]);
    const old =
      version === 2 && !split ? delayed : { ...delayed, epoch: epoch - 1 };
    both("late reply", (w) => applyRangeResponse(w, old, authority, null));
    checkRepair(current, split, blockId, random);
  }
}

it.each(
  Array.from({ length: 20 }, (_, i) => [seed + 20 + i, i % 2 === 1] as const),
)("compares served-only repairs, seed %i, split %s", (start, split) =>
  repairSequence(start, split),
);
