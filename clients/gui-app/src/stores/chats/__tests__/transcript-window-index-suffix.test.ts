import { describe, expect, it } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatIndexChange } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  windowInIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * A snapshot's `indexSuffix` moves a held list to the host's next one without a
 * full skeleton stream. Whatever frames are lost on the way, a window either
 * holds exactly the list a fresh subscription would, or asks to be rebuilt.
 */

interface Row {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly createdAt: number;
  revision: number;
  hidden: boolean;
}

interface Version {
  readonly epoch: number;
  readonly indexRevision: number;
}

interface View extends Version {
  readonly focused: boolean;
  readonly list: readonly RowSkeletonEntry[];
}

interface IndexSuffix {
  readonly fromOrdinal: number;
  readonly indexRevision: number;
  readonly entries: RowSkeletonEntry[];
  readonly base: Version | null;
}

type Frame =
  | { readonly type: "delta"; readonly changes: ChatIndexChange[] }
  | { readonly type: "bridge"; readonly suffix: IndexSuffix };

interface Subscriber {
  readonly view: 0 | 1;
  window: TranscriptWindow;
}

type SnapshotInput = Parameters<typeof applyWindowedSnapshot>[1];

interface Random {
  below(limit: number): number;
  chance(probability: number): boolean;
}

/** mulberry32: a failing seed replays exactly. */
function seeded(seed: number): Random {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (limit) => Math.floor(next() * limit),
    chance: (probability) => next() < probability,
  };
}

function userMessage(messageId: string): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: messageId } },
    timestamp: 1000,
    sessionAnchor: null,
  });
}

/** One change to the host's rows: turns, steers, splits, shrinks, edits. */
function mutate(rows: Row[], random: Random, serial: number): void {
  const row = (id: string, role: Row["role"], createdAt: number): Row => ({
    id,
    role,
    createdAt,
    revision: 0,
    hidden: random.chance(0.2),
  });
  const at = random.below(rows.length + 1);
  const target = rows.at(random.below(rows.length + 1));
  const action = rows.length > 30 ? 3 : random.below(7);
  if (action === 0 || target === undefined) {
    rows.push(
      row(`u-${serial}`, "user", serial),
      row(`assistant:t${serial}`, "assistant", serial),
    );
  } else if (action === 1) {
    rows.splice(at, 0, row(`steer-${serial}`, "user", serial));
  } else if (action === 2) {
    const turn = rows.find((held) => held.role === "assistant");
    if (turn === undefined) return;
    rows.splice(
      rows.indexOf(turn) + 1,
      0,
      row(`steer-${serial}`, "user", serial),
      row(`${turn.id}:part:${serial}`, "assistant", turn.createdAt),
    );
  } else if (action === 3) {
    if (random.chance(0.5)) rows.splice(at);
    else rows.splice(at, 1 + random.below(3));
  } else if (action === 4) {
    target.hidden = !target.hidden;
  } else {
    target.revision += 1;
  }
}

/** A Focused list leaves hidden rows out, but never drops one it has listed. */
function listOf(rows: readonly Row[], view: View): RowSkeletonEntry[] {
  const listed = new Set(view.list.map((entry) => entry.rowId));
  return rows
    .filter((row) => !view.focused || !row.hidden || listed.has(row.id))
    .map((row) => {
      const entry: RowSkeletonEntry = {
        rowId: row.id,
        createdAt: row.createdAt,
        role: row.role,
        byteLength: 32,
        bodyDigest: `${row.id}@${row.revision}`,
      };
      if (!view.focused) return entry;
      return { ...entry, focusedClass: row.hidden ? "none" : "drawn" };
    });
}

function same(a: RowSkeletonEntry, b: RowSkeletonEntry | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Appends and in-place updates are a delta; anything that moves a row is not. */
function publish(
  view: View,
  list: RowSkeletonEntry[],
  random: Random,
): { readonly view: View; readonly frame: Frame } | null {
  const before = view.list;
  const firstChange = list.findIndex((entry, i) => !same(entry, before[i]));
  if (firstChange === -1 && list.length === before.length) return null;
  if (before.every((entry, i) => entry.rowId === list[i]?.rowId)) {
    const updated = list
      .slice(0, before.length)
      .map((entry, ordinal) => ({ ordinal, entry }))
      .filter(({ ordinal, entry }) => !same(entry, before[ordinal]));
    const changes: ChatIndexChange[] = [];
    if (updated.length > 0) {
      changes.push({ type: "updated", entries: updated });
    }
    if (list.length > before.length) {
      changes.push({ type: "appended", entries: list.slice(before.length) });
    }
    return {
      view: { ...view, list, indexRevision: view.indexRevision + 1 },
      frame: { type: "delta", changes },
    };
  }
  const divergence = firstChange === -1 ? list.length : firstChange;
  // A host may resend unchanged rows below the first difference.
  const fromOrdinal = divergence - random.below(Math.min(divergence, 3) + 1);
  const next: View = {
    ...view,
    list,
    epoch: view.epoch + 1,
    indexRevision: random.below(3),
  };
  return {
    view: next,
    frame: {
      type: "bridge",
      suffix: {
        fromOrdinal,
        indexRevision: next.indexRevision,
        entries: list.slice(fromOrdinal),
        base: { epoch: view.epoch, indexRevision: view.indexRevision },
      },
    },
  };
}

function inIndexOf(window: TranscriptWindow, view: View): TranscriptWindow {
  return windowInIndex(window, view.focused ? { ruleVersion: 1 } : undefined);
}

function snapshot(
  window: TranscriptWindow,
  view: View,
  indexRevision: number | null,
  indexSuffix: IndexSuffix | undefined,
): TranscriptWindow {
  const rowCount = view.list.length;
  const last = view.list.at(-1);
  const seatsTail =
    indexSuffix !== undefined &&
    indexSuffix.base !== null &&
    last?.role === "user" &&
    last.focusedClass !== "none";
  const input: SnapshotInput & {
    readonly indexSuffix: IndexSuffix | undefined;
  } = {
    epoch: view.epoch,
    rowCount,
    indexRevision,
    tail: seatsTail
      ? {
          fromOrdinal: rowCount - 1,
          rowIds: [last.rowId],
          messages: [userMessage(last.rowId)],
          events: [],
        }
      : { fromOrdinal: rowCount, messages: [], events: [] },
    indexSuffix,
  };
  return applyWindowedSnapshot(inIndexOf(window, view), input, null, null);
}

/** A full stream, announced with the rows from `primeFrom` for display only. */
function rebuild(
  window: TranscriptWindow,
  view: View,
  primeFrom: number,
): TranscriptWindow {
  const announced = snapshot(window, view, null, {
    fromOrdinal: primeFrom,
    indexRevision: view.indexRevision,
    entries: view.list.slice(primeFrom),
    base: null,
  });
  expect(announced.skeletonComplete).toBe(false);
  expect(announced.invalidated).toBe(false);
  const half = Math.floor(view.list.length / 2);
  const first = applySkeletonChunk(announced, {
    epoch: view.epoch,
    fromOrdinal: 0,
    entries: view.list.slice(0, half),
    isFinal: false,
  });
  const streamed = applySkeletonChunk(first, {
    epoch: view.epoch,
    fromOrdinal: half,
    entries: view.list.slice(half),
    isFinal: true,
  });
  return snapshot(streamed, view, view.indexRevision, undefined);
}

function indexOf(window: TranscriptWindow) {
  return {
    focused: window.focused,
    epoch: window.epoch,
    indexRevision: window.indexRevision,
    rowCount: window.rowCount,
    skeleton: window.skeleton,
    skeletonComplete: window.skeletonComplete,
    invalidated: window.invalidated,
  };
}

/** Load a short run of user rows, so there are bodies for a bridge to keep. */
function hydrate(
  window: TranscriptWindow,
  view: View,
  random: Random,
): TranscriptWindow {
  const fromOrdinal = random.below(view.list.length);
  const run = view.list.slice(fromOrdinal, fromOrdinal + 1 + random.below(3));
  const end = run.findIndex(
    (entry) => entry.role !== "user" || entry.focusedClass === "none",
  );
  const rowIds = run
    .slice(0, end === -1 ? run.length : end)
    .map((entry) => entry.rowId);
  if (rowIds.length === 0) return window;
  return applyRangeResponse(
    window,
    {
      requestId: "range",
      epoch: view.epoch,
      fromOrdinal,
      rowIds,
      messages: rowIds.map(userMessage),
      events: [],
      rowContext: {},
      reachedStart: fromOrdinal === 0,
      reachedEnd: fromOrdinal + rowIds.length === view.list.length,
    },
    null,
    null,
  );
}

function heldBelow(window: TranscriptWindow, ordinal: number): string[] {
  return window.spans.flatMap((span) =>
    span.rowIds
      .map((rowId, i) => ({ rowId, at: span.fromOrdinal + i }))
      .filter(({ at }) => at < ordinal)
      .map(({ rowId, at }) => `${at}:${rowId}`),
  );
}

/** For a bridge taken without a rebuild, how many held rows it had to keep. */
function deliver(
  subscriber: Subscriber,
  before: View,
  { view, frame }: { view: View; frame: Frame },
  random: Random,
): number | null {
  const held = subscriber.window;
  const inSync =
    held.epoch === before.epoch && held.indexRevision === before.indexRevision;
  let wrongBase = false;
  if (frame.type === "delta") {
    subscriber.window = applyIndexChange(held, {
      epoch: view.epoch,
      rowCount: view.list.length,
      indexRevision: view.indexRevision,
      changes: frame.changes,
      activeTurnId: null,
    });
  } else {
    wrongBase = random.chance(0.1);
    const base = random.chance(0.5)
      ? { epoch: before.epoch - 1, indexRevision: before.indexRevision }
      : { epoch: before.epoch, indexRevision: before.indexRevision + 1 };
    subscriber.window = snapshot(
      held,
      view,
      view.indexRevision,
      wrongBase ? { ...frame.suffix, base } : frame.suffix,
    );
  }
  expect(subscriber.window.invalidated).toBe(!inSync || wrongBase);
  if (subscriber.window.invalidated) {
    subscriber.window.skeleton.forEach((entry, ordinal) => {
      if (entry !== undefined) expect(entry).toEqual(view.list[ordinal]);
    });
    return null;
  }
  if (frame.type === "delta") return null;
  const kept = heldBelow(held, frame.suffix.fromOrdinal);
  expect(heldBelow(subscriber.window, frame.suffix.fromOrdinal)).toEqual(
    expect.arrayContaining(kept),
  );
  const bodies = hydratedRecords(subscriber.window).messages.map(
    (message) => message.messageId,
  );
  expect(bodies).toEqual(
    expect.arrayContaining(kept.map((key) => key.slice(key.indexOf(":") + 1))),
  );
  return kept.length;
}

function exerciseRead(
  subscribers: Subscriber[],
  views: View[],
  random: Random,
): void {
  const chosen = subscribers[random.below(subscribers.length)];
  const view = views[chosen.view];
  // Bodies and reconnects are asked of the list the subscriber is on.
  if (chosen.window.epoch !== view.epoch) return;
  if (random.chance(0.05)) {
    chosen.window = rebuild(
      chosen.window,
      view,
      random.below(view.list.length + 1),
    );
  } else if (
    chosen.window.indexRevision === view.indexRevision &&
    view.list.length > 0
  ) {
    chosen.window = hydrate(chosen.window, view, random);
  }
}

describe("applying a snapshot's index suffix", () => {
  it("reuses a surviving row object when a suffix insertion moves it past the old tail", () => {
    const before: View = {
      focused: false,
      epoch: 1,
      indexRevision: 1,
      list: [
        {
          rowId: "A",
          createdAt: 1,
          role: "user",
          byteLength: 32,
          bodyDigest: "a",
        },
        {
          rowId: "B",
          createdAt: 2,
          role: "user",
          byteLength: 32,
          bodyDigest: "b",
        },
      ],
    };
    const initial = rebuild(emptyTranscriptWindow(), before, 0);
    const priorB = initial.skeleton[1];
    if (priorB === undefined) throw new Error("expected B in the prior index");
    const after: View = {
      focused: false,
      epoch: 2,
      indexRevision: 2,
      list: [
        before.list[0],
        {
          rowId: "X",
          createdAt: 3,
          role: "user",
          byteLength: 32,
          bodyDigest: "x",
        },
        { ...priorB },
      ],
    };

    const moved = snapshot(initial, after, 2, {
      base: { epoch: 1, indexRevision: 1 },
      indexRevision: 2,
      fromOrdinal: 1,
      entries: after.list.slice(1),
    });

    expect(moved.skeleton.map((entry) => entry?.rowId)).toEqual([
      "A",
      "X",
      "B",
    ]);
    expect(moved.skeleton[2]).toBe(priorB);

    const primed = snapshot(initial, after, null, {
      base: null,
      indexRevision: 2,
      fromOrdinal: 1,
      entries: after.list.slice(1),
    });
    expect(primed.carriedSkeleton.map((entry) => entry?.rowId)).toEqual([
      "A",
      "X",
      "B",
    ]);
    expect(primed.carriedSkeleton[2]).toBe(priorB);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    "matches a fresh subscription after random history (seed %i)",
    (seed) => {
      const random = seeded(seed);
      const rows: Row[] = [];
      const empty = (focused: boolean): View => ({
        focused,
        epoch: 1,
        indexRevision: 0,
        list: [],
      });
      const views: [View, View] = [empty(false), empty(true)];
      const subscribers = ([0, 1, 0, 1] as const).map((view): Subscriber => ({
        view,
        window: rebuild(emptyTranscriptWindow(), views[view], 0),
      }));
      const lastBridge: ({ view: View; suffix: IndexSuffix } | undefined)[] = [
        undefined,
        undefined,
      ];
      let bridged = 0;
      let keptRows = 0;

      for (let step = 1; step <= 500; step += 1) {
        mutate(rows, random, step);
        for (const index of [0, 1] as const) {
          const before = views[index];
          const published = publish(before, listOf(rows, before), random);
          if (published === null) continue;
          const { view, frame } = published;
          views[index] = view;
          const fresh = rebuild(emptyTranscriptWindow(), view, 0);
          for (const subscriber of subscribers) {
            // A dropped frame is only noticed by a later one.
            if (subscriber.view !== index || random.chance(0.08)) continue;
            const kept = deliver(subscriber, before, published, random);
            if (kept !== null) {
              bridged += 1;
              keptRows += kept;
            }
            if (subscriber.window.invalidated) {
              subscriber.window = rebuild(subscriber.window, view, 0);
            }
            expect(indexOf(subscriber.window)).toEqual(indexOf(fresh));
          }
          const previous = lastBridge[index];
          const late = subscribers[index];
          // A bridge redelivered after the window left its epoch changes nothing.
          if (
            previous !== undefined &&
            previous.view.epoch < late.window.epoch
          ) {
            expect(
              snapshot(
                late.window,
                previous.view,
                previous.suffix.indexRevision,
                previous.suffix,
              ),
            ).toBe(late.window);
          }
          if (frame.type === "bridge") {
            lastBridge[index] = { view, suffix: frame.suffix };
          }
        }

        exerciseRead(subscribers, views, random);
      }

      // Aux snapshots expose whatever a last dropped frame left behind.
      for (const subscriber of subscribers) {
        const view = views[subscriber.view];
        const inSync =
          subscriber.window.epoch === view.epoch &&
          subscriber.window.indexRevision === view.indexRevision;
        subscriber.window = snapshot(
          subscriber.window,
          view,
          view.indexRevision,
          undefined,
        );
        if (!inSync) {
          expect(
            subscriber.window.invalidated ||
              !subscriber.window.skeletonComplete,
          ).toBe(true);
          subscriber.window = rebuild(subscriber.window, view, 0);
        }
        expect(indexOf(subscriber.window)).toEqual(
          indexOf(rebuild(emptyTranscriptWindow(), view, 0)),
        );
      }
      expect(bridged).toBeGreaterThan(100);
      expect(keptRows).toBeGreaterThan(0);
    },
  );
});
