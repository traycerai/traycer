import { describe, expect, it } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  applyIndexChange,
  classifyRewrittenRows,
  isTailHydrated,
  planTranscriptHydration,
  streamWindowMessage,
  transcriptHydrationGaps,
  unhydratedRowCount,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  skeletonEntry,
  span,
  windowOf,
  type SpanFixture,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

/** A Focused index that hides rows of an ended turn without moving any. */

function record(messageId: string): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: "hello" } },
    timestamp: 1000,
    sessionAnchor: null,
  });
}

function none(rowId: string): RowSkeletonEntry {
  return { ...skeletonEntry(rowId), focusedClass: "none" };
}

function seated(fromOrdinal: number, rowIds: readonly string[]): SpanFixture {
  return { ...span(fromOrdinal, rowIds), messages: rowIds.map(record) };
}

function focusedWindow(
  skeleton: readonly RowSkeletonEntry[],
  spans: readonly SpanFixture[],
): TranscriptWindow {
  return {
    ...windowOf({
      rowCount: skeleton.length,
      spans,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    focused: { ruleVersion: 1 },
  };
}

function updated(
  window: TranscriptWindow,
  entries: readonly { ordinal: number; entry: RowSkeletonEntry }[],
  activeTurnId: string | null,
): TranscriptWindow {
  return applyIndexChange(window, {
    epoch: window.epoch,
    rowCount: window.rowCount,
    indexRevision: window.indexRevision + 1,
    changes: [{ type: "updated", entries: [...entries] }],
    activeTurnId,
  });
}

describe("an index update that only changes a row's Focused class", () => {
  const ids = ["m-0", "m-1", "m-2"];
  const before = () => focusedWindow(ids.map(skeletonEntry), [seated(0, ids)]);
  const classOnly: readonly { ordinal: number; entry: RowSkeletonEntry }[] = [
    { ordinal: 1, entry: none("m-1") },
    {
      ordinal: 2,
      entry: {
        ...skeletonEntry("m-2"),
        focusedClass: "exchange",
        focusedExchangeAgentIds: ["agent-1"],
      },
    },
  ];

  it("keeps every held body and takes the new classes", () => {
    const window = before();
    const after = updated(window, classOnly, null);
    expect(after.spans.map((held) => held.rowIds)).toEqual([ids]);
    expect(after.spans.map((held) => held.messageIds)).toEqual([ids]);
    expect(after.staleSpans).toEqual([]);
    expect(after.invalidated).toBe(false);
    expect(after.epoch).toBe(window.epoch);
    expect(after.rowCount).toBe(window.rowCount);
    expect(after.skeleton.slice(1)).toEqual(
      classOnly.map((change) => change.entry),
    );
  });

  it("keeps the bodies when the turn still running settles a part of itself", () => {
    const turnIds = ["assistant:turn-1", "assistant:turn-1:part:1"];
    const window = focusedWindow(turnIds.map(skeletonEntry), [
      { ...span(0, turnIds), messages: [record("m-turn")] },
    ]);
    const after = updated(
      window,
      [{ ordinal: 0, entry: none(turnIds[0]) }],
      "turn-1",
    );
    expect(after.spans.map((held) => held.rowIds)).toEqual([turnIds]);
    expect(after.staleSpans).toEqual([]);
    expect(after.invalidated).toBe(false);
    expect(after.skeleton[0]).toEqual(none(turnIds[0]));
  });

  it("keeps the body of a message that joined the running turn when it is named and nothing of it changed", () => {
    const rowIds = ["assistant:turn-1", "m-joined", "assistant:turn-1:part:1"];
    const joined: RowSkeletonEntry = {
      ...skeletonEntry("m-joined"),
      role: "user",
      focusedClass: "pending",
    };
    const window = focusedWindow(
      [skeletonEntry(rowIds[0]), joined, skeletonEntry(rowIds[2])],
      [{ ...span(0, rowIds), messages: [record("m-joined")] }],
    );
    const again = updated(window, [{ ordinal: 1, entry: joined }], "turn-1");
    expect(again.staleSpans).toEqual([]);
    expect(planTranscriptHydration(again, null, [1])).toBeNull();
    const rewritten = { ...joined, bodyDigest: "d-rewritten" };
    const moved = updated(window, [{ ordinal: 1, entry: rewritten }], "turn-1");
    expect(planTranscriptHydration(moved, null, [1])).toEqual({
      fromOrdinal: 1,
      toOrdinal: 2,
    });
  });

  it("still asks again for a row whose body changed in the same frame", () => {
    // Rows of one time can share a turn's records, so each has its own.
    const entries = ids.map((id, ordinal) => ({
      ...skeletonEntry(id),
      createdAt: 1000 + ordinal,
    }));
    const window = focusedWindow(
      entries,
      ids.map((id, ordinal) => seated(ordinal, [id])),
    );
    const after = updated(
      window,
      [
        { ordinal: 1, entry: { ...entries[1], focusedClass: "none" } },
        { ordinal: 2, entry: { ...entries[2], bodyDigest: "d-rewritten" } },
      ],
      null,
    );
    expect(after.spans.flatMap((held) => held.rowIds)).toEqual(["m-0", "m-1"]);
    expect(planTranscriptHydration(after, null, [2])).toEqual({
      fromOrdinal: 2,
      toOrdinal: 3,
    });
  });

  it("leaves the classification of rewritten bodies as it was", () => {
    const changes = [
      {
        type: "updated" as const,
        entries: [
          {
            ordinal: 2,
            entry: { ...skeletonEntry("m-2"), bodyDigest: "d-rewritten" },
          },
        ],
      },
    ];
    expect(classifyRewrittenRows(before(), changes, null)).toEqual({
      echoed: [],
      joined: [],
      other: [2],
    });
  });
});

describe("hydration around rows Focused does not draw", () => {
  const whole = (rowCount: number) => ({ fromOrdinal: 0, toOrdinal: rowCount });
  /** Rows 1 and 3 are not drawn; nothing is held. */
  const skeleton = [
    skeletonEntry("m-0"),
    none("m-1"),
    skeletonEntry("m-2"),
    none("m-3"),
  ];
  const cold = () => focusedWindow(skeleton, []);
  const everyRow = (window: TranscriptWindow): TranscriptWindow => ({
    ...window,
    focused: null,
  });

  it("reads across a hidden row, never to or from one, and counts the others", () => {
    expect(transcriptHydrationGaps(cold(), whole(4))).toEqual([
      { fromOrdinal: 0, toOrdinal: 3 },
    ]);
    expect(
      transcriptHydrationGaps(cold(), { fromOrdinal: 1, toOrdinal: 2 }),
    ).toEqual([]);
    expect(unhydratedRowCount(cold())).toBe(2);
  });

  it("never plans a hidden row, visible or required", () => {
    const window = focusedWindow(skeleton, [seated(2, ["m-2"])]);
    const hidden = { fromOrdinal: 1, toOrdinal: 2 };
    expect(planTranscriptHydration(window, hidden, [])).toBeNull();
    expect(planTranscriptHydration(window, null, [1, 3])).toBeNull();
  });

  it("takes the last row Focused draws as the tail", () => {
    const held = focusedWindow(skeleton, [seated(2, ["m-2"])]);
    expect(isTailHydrated(held)).toBe(true);
    expect(planTranscriptHydration(held, null, [])).toBeNull();

    expect(isTailHydrated(cold())).toBe(false);
    expect(planTranscriptHydration(cold(), null, [])).toEqual({
      fromOrdinal: 0,
      toOrdinal: 3,
    });
  });

  it("counts every row in a window of every row", () => {
    const window = everyRow(cold());
    expect(transcriptHydrationGaps(window, whole(4))).toEqual([whole(4)]);
    expect(unhydratedRowCount(window)).toBe(4);
    expect(planTranscriptHydration(window, null, [])).toEqual(whole(4));
    expect(planTranscriptHydration(window, null, [1])).toEqual(whole(4));
    const held = everyRow(focusedWindow(skeleton, [seated(2, ["m-2"])]));
    expect(isTailHydrated(held)).toBe(false);
    expect(planTranscriptHydration(held, null, [])).toEqual({
      fromOrdinal: 3,
      toOrdinal: 4,
    });
  });
});

describe("a row that turns none while its record is a live one", () => {
  function turnRecord(turnId: string): Message {
    return messageSchema.parse({
      role: "assistant",
      messageId: `m-${turnId}`,
      turnId,
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [],
      startedAt: 1000,
      timestamp: 1000,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    });
  }

  function liveWindow(
    rowIds: readonly string[],
    live: Message,
  ): TranscriptWindow {
    return {
      ...windowOf({
        rowCount: rowIds.length,
        spans: [seated(0, [rowIds[0]])],
        skeleton: rowIds.map(skeletonEntry),
        skeletonComplete: true,
        invalidated: false,
        liveMessages: [live],
      }),
      focused: { ruleVersion: 1 },
    };
  }

  it("asks for nothing once its turn has ended", () => {
    const ids = ["m-0", "assistant:ended"];
    const after = updated(
      liveWindow(ids, turnRecord("ended")),
      [{ ordinal: 1, entry: none(ids[1]) }],
      null,
    );
    const all = { fromOrdinal: 0, toOrdinal: 2 };
    expect(after.spans.map((held) => held.rowIds)).toEqual([["m-0"]]);
    expect(after.staleSpans).toEqual([]);
    expect(transcriptHydrationGaps(after, all)).toEqual([]);
    expect(planTranscriptHydration(after, all, [1])).toBeNull();
  });

  it("goes on taking the running turn's writes, its other rows kept", () => {
    const ids = ["m-0", "assistant:run", "assistant:run:part:1"];
    const after = updated(
      liveWindow(ids, turnRecord("run")),
      [{ ordinal: 1, entry: none(ids[1]) }],
      "run",
    );
    expect(after.spans.map((held) => held.rowIds)).toEqual([["m-0"]]);
    expect(after.staleSpans).toEqual([]);
    expect(after.skeleton[2]).toEqual(skeletonEntry(ids[2]));
    const written = streamWindowMessage(
      after,
      "m-run",
      (message) => ({ ...message, timestamp: 2000 }),
      null,
    );
    expect(written.held).toBe(true);
    expect(written.window.liveMessages).toEqual([
      { ...turnRecord("run"), timestamp: 2000 },
    ]);
  });
});
