import { expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { isTailHydrated } from "@/stores/chats/transcript-window";
import {
  answer,
  createHarness,
  focusedFrame,
  streamAt,
} from "./chat-transcript-views-harness";
import { chatOf } from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  indexChanged,
  runningActiveTurn,
  snapshot,
  turnRecord,
} from "./held-records-host-fixture";

it("keeps the 108 earlier bodies when the running reply leaves the Focused view", () => {
  const harness = createHarness("focused", true);
  try {
    const stream = streamAt(harness.session, 0);
    const { callbacks } = stream;
    const current = () => harness.handle.store.getState().transcriptWindow;
    const chat = chatOf(108, () => false);
    const turnId = "turn:running";
    const reply: RowSkeletonEntry = {
      rowId: `assistant:${turnId}`,
      role: "assistant",
      createdAt: 108,
      focusedClass: "pending",
      byteLength: 0,
      bodyDigest: "empty",
    };
    const entries = [...chat.entries, reply];
    const rowIds = entries.map((entry) => entry.rowId);
    const messages = [
      ...chat.lookup.messagesById.values(),
      turnRecord({
        turnId,
        startedAt: 108,
        messageId: "reply",
        blocks: [],
        imageState: null,
      }),
    ];
    const base = focusedFrame(
      snapshot({ rowCount: 109, tailFromOrdinal: 0, tailMessages: messages }),
    );
    const running = {
      ...base.snapshot,
      transcriptEpoch: 0,
      runStatus: "running" as const,
      activeTurn: { ...runningActiveTurn(), turnId, userMessageId: "u-107" },
    };
    answer(stream, {
      ...base,
      snapshot: {
        ...running,
        tail: { ...running.tail, rowIds },
        indexSuffix: { base: null, fromOrdinal: 0, entries, indexRevision: 2 },
      },
    });
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chunk: { epoch: 0, fromOrdinal: 0, entries, isFinal: true },
    });
    expect(current()).toMatchObject({
      indexRevision: 2,
      skeletonComplete: true,
      spans: [{ fromOrdinal: 0, rowIds }],
    });
    const prompt = current().records.messages.get("u-107");
    expect(prompt).toBeDefined();

    // The snapshot carries the held revision. The following delta explains
    // why the listed assistant row now needs no records.
    callbacks.onWindowedSnapshot({
      ...base,
      snapshot: {
        ...running,
        indexRevision: 2,
        tail: {
          fromOrdinal: 108,
          rowIds: [reply.rowId],
          messages: [],
          events: [],
        },
      },
    });
    expect(current().records.messages.get("u-107")).toBe(prompt);
    callbacks.onIndexChanged(
      indexChanged({
        epoch: 0,
        rowCount: 109,
        indexRevision: 3,
        changes: [
          {
            type: "updated",
            entries: [
              { ordinal: 108, entry: { ...reply, focusedClass: "none" } },
            ],
          },
        ],
      }),
    );
    expect(current()).toMatchObject({
      indexRevision: 3,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(current().spans).toMatchObject([
      { fromOrdinal: 0, rowIds: rowIds.slice(0, 108) },
    ]);
    expect(current().records.messages.size).toBe(108);
    expect(isTailHydrated(current())).toBe(true);
    expect(
      stream.ranges.filter((request) => request.fromOrdinal < 108),
    ).toEqual([]);

    // A second snapshot brings the updated prompt plus the hidden reply.
    // Even while the prompt is revalidated, the history stays seated.
    callbacks.onWindowedSnapshot({
      ...base,
      snapshot: {
        ...running,
        indexRevision: 3,
        tail: {
          fromOrdinal: 107,
          rowIds: rowIds.slice(107),
          messages: [messages[107]],
          events: [],
        },
      },
    });
    callbacks.onIndexChanged(
      indexChanged({
        epoch: 0,
        rowCount: 109,
        indexRevision: 4,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 107,
                entry: {
                  ...entries[107],
                  bodyDigest: "stamped",
                  byteLength: 866,
                },
              },
            ],
          },
        ],
      }),
    );
    expect(current().spans.flatMap((span) => span.rowIds)).toEqual([
      ...rowIds.slice(0, 107),
      reply.rowId,
    ]);
    expect(current().staleSpans.flatMap((span) => span.rowIds)).toEqual([
      "u-107",
    ]);
    expect(
      stream.ranges.filter((request) => request.fromOrdinal < 107),
    ).toEqual([]);
  } finally {
    harness.handle.dispose();
  }
});
