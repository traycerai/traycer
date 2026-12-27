import { describe, expect, it } from "vitest";
import {
  appendLiveRecords,
  applyIndexChange,
  applyWindowedSnapshot,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { userMessage } from "./held-records-host-fixture";
import { skeletonEntry, span, windowOf } from "./transcript-list-rows-fixtures";

/**
 * A bridge that shortens the list deletes the rows past its end, along with
 * every copy of them the window holds, whether or not its tail serves a row.
 */

const TAILS = [
  { tail: "empty", fromOrdinal: 1 },
  // The last row is over the inline budget, so nothing of it is sent.
  { tail: "omitted", fromOrdinal: 0 },
];

/** Epoch 2 is the single row `a`: everything from ordinal 1 on is gone. */
function cutToFirstRow(
  window: TranscriptWindow,
  tailFromOrdinal: number,
): TranscriptWindow {
  return applyWindowedSnapshot(
    window,
    {
      epoch: 2,
      rowCount: 1,
      indexRevision: 0,
      indexSuffix: {
        base: { epoch: 1, indexRevision: window.indexRevision },
        indexRevision: 0,
        fromOrdinal: 1,
        entries: [],
      },
      tail: { fromOrdinal: tailFromOrdinal, messages: [], events: [] },
    },
    null,
    null,
  );
}

function heldIds(window: TranscriptWindow): string[] {
  return hydratedRecords(window).messages.map((message) => message.messageId);
}

describe.each(TAILS)("a bridge with an $tail tail", ({ fromOrdinal }) => {
  it("retires a deleted row's accepted send, and keeps one never indexed", () => {
    const accepted = appendLiveRecords(
      windowOf({
        rowCount: 1,
        spans: [],
        skeleton: [skeletonEntry("a")],
        skeletonComplete: true,
        invalidated: false,
      }),
      {
        messages: [userMessage("indexed", 1001), userMessage("unnamed", 1002)],
        events: [],
      },
    );
    const appended = applyIndexChange(accepted, {
      epoch: 1,
      rowCount: 2,
      indexRevision: 2,
      changes: [
        {
          type: "appended",
          entries: [{ ...skeletonEntry("indexed"), role: "user" }],
        },
      ],
      activeTurnId: null,
    });
    expect(heldIds(appended)).toEqual(["indexed", "unnamed"]);

    const after = cutToFirstRow(appended, fromOrdinal);

    expect(after).toMatchObject({ rowCount: 1, invalidated: false });
    expect(heldIds(after)).toEqual(["unnamed"]);
  });

  it("forgets the body of a deleted row it had loaded", () => {
    const loaded = windowOf({
      rowCount: 2,
      spans: [{ ...span(1, ["b"]), messages: [userMessage("b", 1001)] }],
      skeleton: [skeletonEntry("a"), { ...skeletonEntry("b"), role: "user" }],
      skeletonComplete: true,
      invalidated: false,
    });
    expect(heldIds(loaded)).toEqual(["b"]);

    const after = cutToFirstRow(loaded, fromOrdinal);

    expect(after).toMatchObject({ rowCount: 1, invalidated: false });
    expect(heldIds(after)).toEqual([]);
  });
});

const MOVED = "assistant:t-moved";
const REMOVED = "assistant:t-removed";
const KEPT = "assistant:t-kept";
const GONE = "assistant:t-gone";

/** One retained text prefix, drawn by `rows`. */
function retained(turnId: string, rows: ReadonlyMap<number, string>) {
  return {
    turnId,
    prefixes: [{ blockId: "text", length: 1, fingerprint: "prefix", rows }],
  };
}

describe.each([
  { tail: "empty", tailFromOrdinal: 3 },
  { tail: "omitted", tailFromOrdinal: 0 },
])("body evidence past the cut, $tail tail", ({ tailFromOrdinal }) => {
  it("follows the rows that moved and drops the ones that were deleted", () => {
    const before: TranscriptWindow = {
      ...windowOf({
        rowCount: 5,
        spans: [],
        skeleton: ["a", REMOVED, MOVED, KEPT, GONE].map(skeletonEntry),
        skeletonComplete: true,
        invalidated: false,
      }),
      passiveFollowBodyFences: new Map([
        [1, REMOVED],
        [2, MOVED],
      ]),
      retainedAssistantSiblings: new Map([
        [
          "m-kept",
          retained(
            "t-kept",
            new Map([
              [3, KEPT],
              [4, GONE],
            ]),
          ),
        ],
        ["m-gone", retained("t-gone", new Map([[4, GONE]]))],
      ]),
      untrackedRetainedSiblingRows: new Set([KEPT, GONE]),
    };

    const after = applyWindowedSnapshot(
      before,
      {
        epoch: 2,
        rowCount: 3,
        indexRevision: 0,
        indexSuffix: {
          base: { epoch: 1, indexRevision: before.indexRevision },
          indexRevision: 0,
          fromOrdinal: 1,
          entries: [MOVED, KEPT].map(skeletonEntry),
        },
        tail: { fromOrdinal: tailFromOrdinal, messages: [], events: [] },
      },
      null,
      null,
    );

    expect(after.invalidated).toBe(false);
    expect(after.retainedAssistantSiblings).toEqual(
      new Map([["m-kept", retained("t-kept", new Map([[2, KEPT]]))]]),
    );
    expect(after.untrackedRetainedSiblingRows).toEqual(new Set([KEPT]));
    // A retained sibling's row is fenced until a serve proves its body.
    expect(after.passiveFollowBodyFences).toEqual(
      new Map([
        [1, MOVED],
        [2, KEPT],
      ]),
    );
  });
});
