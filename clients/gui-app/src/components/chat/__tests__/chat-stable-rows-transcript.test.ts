import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  computeStableTranscriptListRows,
  didTranscriptListKeySequenceChange,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  isTranscriptListRowUnchanged,
  indexTranscriptRows,
  type IndexedTranscriptRows,
} from "@/components/chat/chat-stable-rows";
import {
  OLD_HISTORY_FOLD_KEY,
  transcriptListRows,
  unplacedRowKey,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  applyIndexChange,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

function model(id: string, content: string): ChatMessageModel {
  return {
    id,
    role: "assistant",
    content,
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1000,
    completedAt: null,
    stopped: null,
    persistentMessageId: id,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function placeholder(
  key: string,
  ordinal: number,
  entry: RowSkeletonEntry | null,
): TranscriptListRow {
  return { kind: "placeholder", key, ordinal, entry, provenance: "index" };
}

function hydrated(
  key: string,
  ordinal: number,
  message: ChatMessageModel,
): Extract<TranscriptListRow, { kind: "hydrated" }> {
  return { kind: "hydrated", key, ordinal, model: message, part: null };
}

describe("stable transcript list rows", () => {
  it("returns the previous state object for identical input arrays", () => {
    const rows: readonly TranscriptListRow[] = [
      hydrated("a", 0, model("a", "same")),
    ];
    const previous = computeStableTranscriptListRows(
      rows,
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );

    expect(computeStableTranscriptListRows(rows, previous)).toBe(previous);
  });

  it("removes a duplicate even when both slots held the same row object", () => {
    const row = placeholder("a", 0, null);
    const previous = computeStableTranscriptListRows(
      [row, row],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows([row], previous);
    expect(next.result).toHaveLength(1);
    expect(next.result[0]).toBe(row);
    expect(next.byKey.get(row.key)).toBe(0);
  });

  it("reuses a placeholder row when its entry reference is unchanged", () => {
    const entry: RowSkeletonEntry = {
      rowId: "p",
      createdAt: 1000,
      role: "assistant",
      byteLength: 16,
      bodyDigest: "d0",
    };
    const previous = computeStableTranscriptListRows(
      [placeholder("p", 0, entry)],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [placeholder("p", 0, entry)],
      previous,
    );

    expect(next.result[0]).toBe(previous.result[0]);
  });

  it("does not reuse a placeholder whose entry arrived", () => {
    // A skeleton chunk landing under a rendered placeholder moves `entry` from
    // `null` to a delivered one. Nothing about the row's KEY changes, so a
    // reuse rule keyed on identity alone would hold the old element - and the
    // placeholder's height is derived from `byteLength`, so the row would keep
    // the 120px "nothing known" guess for a row the skeleton now describes.
    const previous = computeStableTranscriptListRows(
      [placeholder("r-1", 1, null)],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [
        placeholder("r-1", 1, {
          rowId: "r-1",
          createdAt: 1000,
          role: "assistant",
          byteLength: 65_536,
          bodyDigest: "d1",
        }),
      ],
      previous,
    );

    expect(next.result[0]).not.toBe(previous.result[0]);
  });

  it("does not reuse a row when it changes from placeholder to hydrated", () => {
    const entry: RowSkeletonEntry = {
      rowId: "r-1",
      createdAt: 1000,
      role: "assistant",
      byteLength: 16,
      bodyDigest: "d2",
    };
    const previous = computeStableTranscriptListRows(
      [placeholder("r-1", 1, entry)],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [hydrated("r-1", 1, model("r-1", "body"))],
      previous,
    );

    expect(next.result[0]).not.toBe(previous.result[0]);
    expect(next.result[0].kind).toBe("hydrated");
  });

  it("updates only a hydrated row whose message content changed", () => {
    const unchanged = model("b", "same");
    const previous = computeStableTranscriptListRows(
      [hydrated("a", 0, model("a", "old")), hydrated("b", 1, unchanged)],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [hydrated("a", 0, model("a", "new")), hydrated("b", 1, unchanged)],
      previous,
    );

    expect(next.result[0]).not.toBe(previous.result[0]);
    expect(next.result[1]).toBe(previous.result[1]);
  });

  it("reuses a split row when a newly allocated part descriptor has equal values", () => {
    const message = model("turn", "");
    const row = {
      ...hydrated("turn", 2, message),
      part: { index: 0, count: 2 },
    };
    const previous = computeStableTranscriptListRows(
      [row],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [{ ...row, part: { index: 0, count: 2 } }],
      previous,
    );

    // The same list item is handed back through structural sharing; part
    // descriptor identity is not a cache contract.
    expect(next.result[0]).toBe(previous.result[0]);
  });

  it("does not reuse a split row whose part index changed under its key", () => {
    const message = model("turn", "");
    const previous = computeStableTranscriptListRows(
      [
        {
          ...hydrated("turn#text-1", 2, message),
          part: { index: 1, count: 2 },
        },
      ],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [
        {
          ...hydrated("turn#text-1", 2, message),
          part: { index: 0, count: 2 },
        },
      ],
      previous,
    );

    expect(next.result[0]).not.toBe(previous.result[0]);
  });

  it("does not reuse a split row whose part count changed", () => {
    const message = model("turn", "");
    const previous = computeStableTranscriptListRows(
      [{ ...hydrated("turn", 2, message), part: { index: 0, count: 2 } }],
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const next = computeStableTranscriptListRows(
      [{ ...hydrated("turn", 2, message), part: { index: 0, count: 3 } }],
      previous,
    );

    expect(next.result[0]).not.toBe(previous.result[0]);
  });
});

it("matches a fresh key lookup and row-by-row sharing across moves, splits, folds and eviction", () => {
  const turn = model("turn", "reply");
  const header = {
    kind: "fold",
    key: OLD_HISTORY_FOLD_KEY,
    open: false,
    ordinal: null,
    ordinalEnd: 2,
    messageCount: 2,
  } as const;
  const first = hydrated("turn", 2, turn);
  const second = {
    ...hydrated("turn#part", 2, turn),
    part: { index: 1, count: 2 },
  };
  const split = { ...first, part: { index: 0, count: 2 } };
  const older = placeholder("older", 0, null);
  const body = hydrated("older", 0, model("older", "loaded"));
  const newer = placeholder("newer", 1, null);
  const steps: readonly (readonly TranscriptListRow[])[] = [
    [older, newer, first],
    [{ ...older }, { ...newer }, { ...first }],
    [body, { ...newer }, first],
    [{ ...newer }, { ...body }, first],
    [newer, body, split, second],
    [header, split, second],
    [{ ...header, open: true }, newer, body, split, { ...second }],
    [newer, body, first],
    [newer, body],
    [],
    [{ ...body }],
    // Distinct but equivalent candidates. The fresh lookup selects the
    // second object even for a hit at the first position.
    [newer, { ...newer }],
    [{ ...newer }],
  ];
  let previous = EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE;
  let indexed: IndexedTranscriptRows | undefined;
  for (const input of steps) {
    const byKey = new Map(previous.result.map((row) => [row.key, row]));
    const expected = input.map((row) => {
      const old = byKey.get(row.key);
      return old !== undefined && isTranscriptListRowUnchanged(old, row)
        ? old
        : row;
    });
    const positions = new Map(input.map((row, i) => [row.key, i]));
    indexed = indexTranscriptRows(input, indexed);
    const next = computeStableTranscriptListRows(indexed, previous);
    expect(next.byKey).toBe(indexed.byKey);
    expect(next.byKey).toEqual(positions);
    const sameKeys =
      previous.result.length === input.length &&
      input.every((row, i) => previous.result[i].key === row.key);
    expect(next.byKey === previous.byKey).toBe(sameKeys);
    const sameRows =
      sameKeys && expected.every((row, i) => previous.result[i] === row);
    expect(next.result === previous.result).toBe(sameRows);
    expect(next.result).toHaveLength(expected.length);
    expected.forEach((row, i) => expect(next.result[i]).toBe(row));
    const changed =
      previous.result.length > 0 &&
      (!sameKeys ||
        input.some((row, i) => row.kind !== previous.result[i].kind));
    expect(
      didTranscriptListKeySequenceChange(previous.result, next.result),
    ).toBe(changed);
    previous = next;
  }
});

describe("transcript list key sequence", () => {
  const rows: readonly TranscriptListRow[] = [
    hydrated("a", 0, model("a", "old")),
    hydrated("b", 1, model("b", "same")),
  ];

  it("detects a same-key hydration and a reorder but ignores content changes", () => {
    expect(
      didTranscriptListKeySequenceChange(rows, [
        placeholder("a", 0, null),
        rows[1],
      ]),
    ).toBe(true);
    expect(didTranscriptListKeySequenceChange(rows, [rows[1], rows[0]])).toBe(
      true,
    );
    expect(
      didTranscriptListKeySequenceChange(rows, [
        hydrated("a", 0, model("a", "new")),
        rows[1],
      ]),
    ).toBe(false);
  });

  it("treats an undefined committed baseline as unchanged", () => {
    expect(didTranscriptListKeySequenceChange(undefined, rows)).toBe(false);
  });
});

describe("stable rows across a send's void", () => {
  function entries(rowIds: readonly string[]): RowSkeletonEntry[] {
    return rowIds.map((rowId, index) => ({
      rowId,
      createdAt: 1000 + index,
      role: index % 2 === 0 ? "user" : "assistant",
      byteLength: 64 << index,
      bodyDigest: `d-${rowId}`,
    }));
  }

  function skeletonChunk(
    window: TranscriptWindow,
    rowIds: readonly string[],
  ): TranscriptWindow {
    return applySkeletonChunk(window, {
      epoch: window.epoch,
      fromOrdinal: 0,
      entries: entries(rowIds),
      isFinal: true,
    });
  }

  function opened(rowIds: readonly string[]): TranscriptWindow {
    const seeded = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: 1,
        rowCount: rowIds.length,
        indexRevision: null,
        tail: { fromOrdinal: rowIds.length, messages: [], events: [] },
      },
      null,
      null,
    );
    return skeletonChunk(seeded, rowIds);
  }

  it("changes the committed key sequence only by the row the send appended", () => {
    const before = opened(["a", "b", "c"]);
    const held = computeStableTranscriptListRows(
      transcriptListRows({
        window: before,
        rendered: [],
        splitLongTurns: true,
        oldHistory: null,
      }),
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const committed = held.result.map(({ key, kind }) => ({ key, kind }));

    const voided = applyIndexChange(before, {
      activeTurnId: null,
      epoch: 2,
      rowCount: 4,
      indexRevision: 1,
      changes: [{ type: "reindexed" }],
    });
    const throughVoid = computeStableTranscriptListRows(
      transcriptListRows({
        window: voided,
        rendered: [],
        splitLongTurns: true,
        oldHistory: null,
      }),
      held,
    );
    expect(throughVoid.result.map(({ key, kind }) => ({ key, kind }))).toEqual([
      ...committed,
      { key: unplacedRowKey(3), kind: "placeholder" },
    ]);
    // The same descriptor under the same key, now marked as the carry's.
    throughVoid.result.slice(0, 3).forEach((row, ordinal) => {
      const prior = held.result[ordinal];
      expect(row.kind === "placeholder" ? row.entry : null).toBe(
        prior.kind === "placeholder" ? prior.entry : undefined,
      );
      expect(row).toMatchObject({ provenance: "carried" });
    });

    const replaced = computeStableTranscriptListRows(
      transcriptListRows({
        splitLongTurns: true,
        oldHistory: null,
        window: skeletonChunk(voided, ["a", "b", "c", "d"]),
        rendered: [],
      }),
      throughVoid,
    );
    expect(replaced.result.map(({ key, kind }) => ({ key, kind }))).toEqual([
      ...committed,
      { key: "d", kind: "placeholder" },
    ]);
    // Authority replaced the carried entry under the same key and position,
    // so the row re-renders in place rather than remounting elsewhere.
    const carried = throughVoid.result[1];
    const authoritative = replaced.result[1];
    expect(carried).toMatchObject({ key: "b", provenance: "carried" });
    expect(authoritative).toMatchObject({ key: "b", provenance: "index" });
    expect(authoritative).not.toBe(carried);
  });
});
