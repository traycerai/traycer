import { describe, expect, it } from "vitest";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { rememberDrawnScreen, screenFor } from "@/stores/chats/drawn-screen";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
} from "./transcript-list-rows-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  reindexTo,
  snapshot,
  userMessage,
  OVER_ONE_FRAME,
  SAVED_ROW,
  createViewportHarnessOn,
  hostHeldAnswer,
  hostSnapshot,
  hostTranscript,
  indexChanged,
  oldTurnOf,
  oldTurnRequests,
  openAtSavedRow,
  seatedOldTurn,
  type HostTranscript,
  type ViewportHarness,
} from "./held-records-host-fixture";

/** The first changed row: past the old turn and what the reader has on screen. */
const CUT = 20;

interface Opened {
  readonly harness: ViewportHarness;
  readonly host: HostTranscript;
  /** The read of the old turn, still unanswered. */
  readonly read: ChatLoadRangeRequest;
  /** The host's transcript at epoch 2: one row after the cut is gone. */
  readonly after: HostTranscript;
}

/** A chat held at epoch 1, revision 1, with one read in flight. */
function withOpened(run: (opened: Opened) => void): void {
  const harness = createViewportHarnessOn(73);
  try {
    const host = hostTranscript("none", OVER_ONE_FRAME);
    const read = openAtSavedRow(
      {
        ...harness,
        deliverSnapshot: (frame) =>
          harness.deliverSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              indexSuffix: {
                base: null,
                indexRevision: 0,
                fromOrdinal: CUT,
                entries: host.entries.slice(CUT),
              },
            },
          }),
      },
      host,
    );
    run({
      harness,
      host,
      read,
      after: {
        ...host,
        rows: host.rows.filter((_row, ordinal) => ordinal !== CUT),
        entries: host.entries.filter((_entry, ordinal) => ordinal !== CUT),
      },
    });
  } finally {
    harness.handle.dispose();
  }
}

/** The epoch 2 snapshot that replaces the rows from the cut on. */
function bridge(
  after: HostTranscript,
  baseRevision: number,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const frame = hostSnapshot(after, 2);
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      indexRevision: 0,
      indexSuffix: {
        base: { epoch: 1, indexRevision: baseRevision },
        indexRevision: 0,
        fromOrdinal: CUT,
        entries: after.entries.slice(CUT),
      },
    },
  };
}

function windowOfStore(harness: ViewportHarness) {
  return harness.handle.store.getState().transcriptWindow;
}

describe("a snapshot that replaces only the index's suffix", () => {
  it("uses the answer to a read of the unchanged prefix, asked once", () => {
    withOpened(({ harness, host, read, after }) => {
      harness.deliverSnapshot(bridge(after, 1));
      harness.deliverSnapshot(bridge(after, 1));
      expect(windowOfStore(harness)).toMatchObject({
        epoch: 2,
        skeleton: after.entries,
        skeletonComplete: true,
        invalidated: false,
      });
      expect(oldTurnRequests(harness)).toEqual([read]);
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();

      harness.deliverRange(hostHeldAnswer(host, read));

      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(oldTurnRequests(harness)).toEqual([read]);
      expect(harness.resnapshotCount()).toBe(0);
    });
  });

  it("asks for a resnapshot at once when its predecessor was missed", () => {
    withOpened(({ harness, after }) => {
      // The host is at revision 2; the delta that took it there never came.
      harness.deliverSnapshot(bridge(after, 2));

      expect(harness.resnapshotCount()).toBe(1);
      expect(windowOfStore(harness).invalidated).toBe(true);
      expect(windowOfStore(harness).skeletonComplete).toBe(false);

      harness.deliverSnapshot(bridge(after, 2));
      expect(harness.resnapshotCount()).toBe(1);
    });
  });

  it("does not rewind when the same snapshot arrives again", () => {
    withOpened(({ harness, after }) => {
      harness.deliverSnapshot(bridge(after, 1));
      const last = after.entries.length - 1;
      const rewritten = { ...after.entries[last], bodyDigest: "rewritten" };
      harness.deliverIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: after.entries.length,
          indexRevision: 1,
          changes: [
            { type: "updated", entries: [{ ordinal: last, entry: rewritten }] },
          ],
        }),
      );

      harness.deliverSnapshot(bridge(after, 1));

      expect(windowOfStore(harness)).toMatchObject({
        epoch: 2,
        indexRevision: 1,
        skeleton: [...after.entries.slice(0, last), rewritten],
        skeletonComplete: true,
        invalidated: false,
      });
      expect(harness.resnapshotCount()).toBe(0);
    });
  });
});

/** The revision a bridge lands on once it has coalesced earlier updates. */
const TARGET_REVISION = 4;
/** A person's row ahead of the old turn, only reclassified by the updates. */
const RECLASSED = 3;

/** `bridge`, carrying updates to rows ahead of the cut. */
function updatingBridge(
  after: HostTranscript,
  updated: { ordinal: number; entry: HostTranscript["entries"][number] }[],
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const frame = bridge(after, 1);
  return {
    ...frame,
    snapshot: {
      ...frame.snapshot,
      indexRevision: TARGET_REVISION,
      indexSuffix: {
        base: { epoch: 1, indexRevision: 1 },
        indexRevision: TARGET_REVISION,
        fromOrdinal: CUT,
        entries: after.entries.slice(CUT),
        updated,
      },
    },
  };
}

/** The old turn edited at the saved row, one class changed, one row cut. */
function editedAfter(host: HostTranscript) {
  const edited = hostTranscript("slice", OVER_ONE_FRAME);
  const entries = edited.entries
    .map((entry, ordinal) =>
      ordinal === RECLASSED
        ? { ...entry, focusedClass: "drawn" as const }
        : entry,
    )
    .filter((_entry, ordinal) => ordinal !== CUT);
  const after: HostTranscript = {
    ...edited,
    rows: edited.rows.filter((_row, ordinal) => ordinal !== CUT),
    entries,
  };
  const updated = entries
    .slice(0, CUT)
    .map((entry, ordinal) => ({ ordinal, entry }))
    .filter(
      ({ ordinal, entry }) =>
        JSON.stringify(entry) !== JSON.stringify(host.entries[ordinal]),
    );
  expect(updated.map(({ ordinal }) => ordinal)).toEqual(
    expect.arrayContaining([RECLASSED, SAVED_ROW]),
  );
  return { after, updated };
}

describe("a suffix snapshot that also updates earlier rows", () => {
  it("asks again instead of seating the in-flight answer it outdates", () => {
    withOpened(({ harness, host, read }) => {
      const { after, updated } = editedAfter(host);
      harness.deliverSnapshot(updatingBridge(after, updated));
      expect(windowOfStore(harness)).toMatchObject({
        epoch: 2,
        indexRevision: TARGET_REVISION,
        skeleton: after.entries,
        skeletonComplete: true,
        invalidated: false,
      });

      harness.deliverRange(hostHeldAnswer(host, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();

      expect(oldTurnRequests(harness)).toHaveLength(2);
      harness.deliverRange(hostHeldAnswer(after, oldTurnRequests(harness)[1]));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(after));
      expect(harness.resnapshotCount()).toBe(0);
    });
  });

  it("drops a body already seated for an updated row", () => {
    withOpened(({ harness, host, read }) => {
      harness.deliverRange(hostHeldAnswer(host, read));
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      const { after, updated } = editedAfter(host);

      harness.deliverSnapshot(updatingBridge(after, updated));

      expect(seatedOldTurn(harness, SAVED_ROW)).toBeUndefined();
    });
  });

  const faults: {
    readonly fault: string;
    updatedOf(
      this: void,
      host: HostTranscript,
      after: HostTranscript,
    ): Parameters<typeof updatingBridge>[1];
  }[] = [
    {
      fault: "at the cut",
      updatedOf: (_host, after) => [
        { ordinal: CUT, entry: after.entries[CUT] },
      ],
    },
    {
      fault: "repeated",
      updatedOf: (host) => {
        const valid = { ordinal: RECLASSED, entry: host.entries[RECLASSED] };
        return [valid, valid];
      },
    },
    {
      fault: "for another row",
      updatedOf: (host) => [
        { ordinal: RECLASSED, entry: host.entries[RECLASSED + 1] },
      ],
    },
  ];

  it.each(faults)("rebuilds on an update $fault", ({ updatedOf }) => {
    withOpened(({ harness, host, after }) => {
      harness.deliverSnapshot(updatingBridge(after, updatedOf(host, after)));

      expect(harness.resnapshotCount()).toBe(1);
      expect(windowOfStore(harness).invalidated).toBe(true);
      expect(windowOfStore(harness).skeletonComplete).toBe(false);
    });
  });
});

describe("the drawn screen across a suffix snapshot", () => {
  it("does not keep a deleted row for a reset that arrives before a repaint", () => {
    withOpened(({ harness, host, after }) => {
      const identity = {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        tileInstanceId: "drawn-suffix",
      };
      const kept = host.rows[CUT - 1].rowId;
      const deleted = host.rows[CUT].rowId;
      const window = windowOfStore(harness);
      const scope = window.screenScope;
      if (scope === undefined) throw new Error("Expected a screen scope");
      const rows = transcriptListRows({
        window,
        rendered: [model(kept), model(deleted)],
        splitLongTurns: true,
        oldHistory: null,
      }).filter((row) => row.kind === "hydrated");
      rememberDrawnScreen({
        owner: scope,
        identity,
        rows,
        first: 0,
        last: rows.length - 1,
        epoch: window.epoch,
        atEnd: false,
      });
      expect(screenFor(scope, identity)?.ids).toEqual(new Set([kept, deleted]));

      harness.deliverSnapshot(bridge(after, 1));
      reindexTo(harness, after, 3);

      expect(screenFor(scope, identity)?.ids).toEqual(new Set([kept]));
    });
  });

  // Row "b" is deleted. "c" moves up, and no tail serves its body again.
  it.each([
    { layout: "a span of its own", spans: [["a"], ["b"], ["c"]] },
    { layout: "a span with a survivor", spans: [["a"], ["b", "c"]] },
  ])("retires a deleted row held in $layout", ({ spans }) => {
    withOpened(({ harness }) => {
      const identity = {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        tileInstanceId: "drawn-spans",
      };
      const ids = ["a", "b", "c"];
      const entries = ids.map((id) => ({
        ...skeletonEntry(id),
        role: "user" as const,
      }));
      const scope = windowOfStore(harness).screenScope;
      if (scope === undefined) throw new Error("Expected a screen scope");
      // Exact span boundaries, on the connection the opening frames primed.
      const window = {
        ...windowOf({
          rowCount: ids.length,
          spans: spans.map((rowIds) => ({
            ...span(ids.indexOf(rowIds[0]), rowIds),
            messages: rowIds.map((id) => userMessage(id, 1000)),
          })),
          skeleton: entries,
          skeletonComplete: true,
          invalidated: false,
        }),
        screenScope: scope,
      };
      harness.handle.store.setState({ transcriptWindow: window });
      const rows = transcriptListRows({
        window,
        rendered: ids.map(model),
        splitLongTurns: true,
        oldHistory: null,
      });
      rememberDrawnScreen({
        owner: scope,
        identity,
        rows,
        first: 0,
        last: rows.length - 1,
        epoch: window.epoch,
        atEnd: true,
      });
      expect(screenFor(scope, identity)?.ids).toEqual(new Set(ids));

      const frame = snapshot({
        rowCount: 2,
        tailFromOrdinal: 2,
        tailMessages: [],
      });
      harness.deliverSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          transcriptEpoch: 2,
          indexRevision: 0,
          indexSuffix: {
            base: { epoch: 1, indexRevision: window.indexRevision },
            indexRevision: 0,
            fromOrdinal: 1,
            entries: [entries[2]],
          },
        },
      });
      expect(windowOfStore(harness)).toMatchObject({
        epoch: 2,
        invalidated: false,
      });
      harness.deliverIndexChanged(
        indexChanged({
          epoch: 3,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "reindexed" }],
        }),
      );

      expect(screenFor(scope, identity)?.ids).toEqual(new Set(["a", "c"]));
    });
  });
});
