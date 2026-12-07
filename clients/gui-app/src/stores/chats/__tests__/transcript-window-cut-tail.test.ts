import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  applyIndexChange,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * The host sends a subscriber whose index is current only the suffix of the
 * snapshot tail from the lowest row appended or updated since the revision it
 * holds, and an empty tail at `rowCount` when nothing changed. These tests seat
 * such a cut beside the full tail the host sends otherwise and assert the
 * window ends in the same state.
 */

const EPOCH = 4;
const HELD_ROWS = 6;
const CUT_FROM = 2;
const HELD_REVISION = 3;

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function userMessage(index: number, text: string): Message {
  return {
    role: "user",
    messageId: `m-${String(index)}`,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp: index,
    sessionAnchor: null,
  };
}

function skeletonEntry(index: number, digest: string): RowSkeletonEntry {
  return {
    rowId: `m-${String(index)}`,
    createdAt: 1000 + index,
    role: "user",
    byteLength: 128,
    bodyDigest: digest,
  };
}

const originalText = (index: number): string => `original ${String(index)}`;
const originalMessages = (count: number): Message[] =>
  Array.from({ length: count }, (_unused, index) =>
    userMessage(index, originalText(index)),
  );

/** The client after a re-base: the full tail over `[0, HELD_ROWS)` and the skeleton, at `HELD_REVISION`. */
function heldWindow(): TranscriptWindow {
  const seated = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: EPOCH,
      rowCount: HELD_ROWS,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        rowIds: originalMessages(HELD_ROWS).map((message) => message.messageId),
        messages: originalMessages(HELD_ROWS),
        events: [],
      },
    },
    null,
    null,
  );
  const skeletoned = applySkeletonChunk(seated, {
    epoch: EPOCH,
    fromOrdinal: 0,
    entries: Array.from({ length: HELD_ROWS }, (_unused, index) =>
      skeletonEntry(index, `d-${String(index)}`),
    ),
    isFinal: true,
  });
  return {
    ...skeletoned,
    indexRevision: HELD_REVISION,
    indexRevisionRebuilding: false,
  };
}

const CHANGED_TEXT = "changed";
const APPENDED_INDEX = HELD_ROWS;

/** What the host appended and rewrote: row `CUT_FROM` has a new body, one row is new. */
const changedRecords: Message[] = [
  userMessage(CUT_FROM, CHANGED_TEXT),
  userMessage(APPENDED_INDEX, "appended"),
];

type TailFrame = {
  readonly fromOrdinal: number;
  readonly rowIds: string[];
  readonly messages: Message[];
  readonly events: [];
};

function tailOf(from: number): TailFrame {
  const messages = [
    ...originalMessages(HELD_ROWS).filter(
      (_message, index) => index >= from && index !== CUT_FROM,
    ),
    ...changedRecords,
  ].sort((a, b) => a.timestamp - b.timestamp);
  return {
    fromOrdinal: from,
    rowIds: messages.map((message) => message.messageId),
    messages,
    events: [],
  };
}

function snapshotFrame(
  window: TranscriptWindow,
  from: number,
  rowCount: number,
  tail: TailFrame,
): TranscriptWindow {
  expect(tail.fromOrdinal).toBe(from);
  return applyWindowedSnapshot(
    window,
    { epoch: EPOCH, rowCount, indexRevision: HELD_REVISION, tail },
    null,
    null,
  );
}

function indexChanged(window: TranscriptWindow): TranscriptWindow {
  return applyIndexChange(window, {
    activeTurnId: null,
    epoch: EPOCH,
    rowCount: HELD_ROWS + 1,
    indexRevision: HELD_REVISION + 1,
    changes: [
      {
        type: "updated",
        entries: [
          { ordinal: CUT_FROM, entry: skeletonEntry(CUT_FROM, "d-new") },
        ],
      },
      { type: "appended", entries: [skeletonEntry(APPENDED_INDEX, "d-app")] },
    ],
  });
}

function seated(window: TranscriptWindow): {
  readonly spans: readonly (readonly [number, readonly string[]])[];
  readonly texts: readonly string[];
  readonly rowCount: number;
  readonly revision: number;
  readonly invalidated: boolean;
} {
  return {
    spans: window.spans.map((span) => [span.fromOrdinal, span.rowIds]),
    texts: hydratedRecords(window).messages.map((message) =>
      message.role === "user" && message.message.kind === "user"
        ? JSON.stringify(message.message.content)
        : "",
    ),
    rowCount: window.rowCount,
    revision: window.indexRevision,
    invalidated: window.invalidated,
  };
}

describe("a cut snapshot tail seats the same window as the full tail", () => {
  /** The host sends the snapshot first, then the `indexChanged` that reconciles the index. */
  const run = (from: number): TranscriptWindow =>
    indexChanged(
      snapshotFrame(heldWindow(), from, HELD_ROWS + 1, tailOf(from)),
    );

  it("an appended row and a changed row end in the same hydrated rows and records", () => {
    const cut = run(CUT_FROM);
    const full = run(0);

    // The client's own `updated` handling drops the spans of a row it was not
    // told the new digest of; it does so identically for both tails, and the
    // records stay held for every row.
    expect(seated(cut)).toEqual(seated(full));
    expect(cut.invalidated).toBe(false);
    expect(cut.rowCount).toBe(HELD_ROWS + 1);
    const texts = seated(cut).texts.join("|");
    expect(texts).toContain(originalText(0));
    expect(texts).toContain(originalText(1));
    expect(texts).toContain(CHANGED_TEXT);
    expect(texts).toContain("appended");
    expect(texts).not.toContain(originalText(CUT_FROM));
  });

  it("an empty cut at the row count leaves every held span and record in place", () => {
    const held = heldWindow();
    const result = applyWindowedSnapshot(
      held,
      {
        epoch: EPOCH,
        rowCount: HELD_ROWS,
        indexRevision: HELD_REVISION,
        tail: { fromOrdinal: HELD_ROWS, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );

    expect(result.invalidated).toBe(false);
    expect(seated(result)).toEqual(seated(held));
  });
});
