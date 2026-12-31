import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH,
  CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS,
  type ChatTurnMinimapItem,
  chatTurnMinimapItems,
  createChatTurnMinimapItemsCache,
  compactChatTurnMinimapPreview,
  resolveChatTurnMinimapCurrentIndex,
  resolveChatTurnMinimapHitStripWidth,
  resolveChatTurnMinimapTopStyle,
  shouldRunChatTurnMinimapRail,
} from "@/components/chat/chat-turn-minimap-logic";
import {
  assistantModel,
  skeletonEntry,
  userModel,
  windowWith,
} from "@/components/chat/__tests__/chat-turn-minimap-test-fixtures";
import {
  WEBHOOK_REQUEST,
  webhookRow,
} from "@/components/chat/__tests__/webhook-chat-fixtures";
import {
  DENSE_INDEX,
  DENSE_INDEX_UNLOADED_NONE,
  focusedListRows,
  WHOLE_INDEX,
  type FocusedIndexChat,
} from "@/components/courier/__tests__/courier-focused-index-fixture";
import { MINIMAP_TRACK_END_HIT_PADDING } from "@/components/minimap/minimap-track-geometry";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { ROW_SKELETON_PREVIEW_MAX_CHARS } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

function hydrated(model: ChatMessageModel): TranscriptListRow {
  return {
    kind: "hydrated",
    key: model.id,
    ordinal: null,
    model,
    part: null,
  };
}

/**
 * What `transcriptListRows` produces for a window whose assistant row is
 * streaming: a new array whose hydrated row carries a NEW model object per
 * token, beside a placeholder whose identity the skeleton cache holds stable.
 */
function listRowsFor(
  window: TranscriptWindow,
  assistantContent: string,
): ReadonlyArray<TranscriptListRow> {
  return transcriptListRows({
    splitLongTurns: true,
    oldHistory: null,
    window,
    rendered: [assistantModel("r-1", assistantContent)],
  });
}

const TURNS = [
  { rowIndex: 0, endRowIndex: 1 },
  { rowIndex: 2, endRowIndex: 3 },
  { rowIndex: 4, endRowIndex: 5 },
] as const;
const POSITIONS = [0, 100, 300, 400, 700, 800] as const;

function currentAt(scroll: number, scrollLength: number): number | null {
  return resolveChatTurnMinimapCurrentIndex(
    {
      scroll,
      scrollLength,
      positionAtIndex: (index) => POSITIONS[index],
      sizeAtIndex: () => 100,
      atEnd: false,
    },
    TURNS,
  );
}

// A channel's tail: three one-line queries, each over a reply, the last reply
// long. Scrolled to the end, the viewport holds the second and third queries
// in full above the long last reply.
const TAIL_ROW_TOPS = [0, 80, 600, 680, 900, 980] as const;
const TAIL_ROW_SIZES = [80, 520, 80, 220, 80, 420] as const;
const TAIL_VIEWPORT = 820;
const TAIL_END_SCROLL = 1400 - TAIL_VIEWPORT;

function tailCurrentAt(atEnd: boolean): number | null {
  return resolveChatTurnMinimapCurrentIndex(
    {
      scroll: TAIL_END_SCROLL,
      scrollLength: TAIL_VIEWPORT,
      positionAtIndex: (index) => TAIL_ROW_TOPS[index],
      sizeAtIndex: (index) => TAIL_ROW_SIZES[index],
      atEnd,
    },
    TURNS,
  );
}

describe("chat turn minimap logic", () => {
  it("marks the last turn at the end, over queries visible above its reply", () => {
    expect(tailCurrentAt(true)).toBe(2);
  });

  it("takes the end from the timeline's signal, not the geometry", () => {
    // The same pixels without the signal keep the query rule's answer.
    expect(tailCurrentAt(false)).toBe(1);
  });

  it("uses the user query whose full turn occupies most of the viewport", () => {
    expect(currentAt(330, 300)).toBe(1);
    expect(currentAt(720, 70)).toBe(2);
  });

  it("highlights a visible user query over the previous reply", () => {
    expect(currentAt(500, 250)).toBe(2);
  });

  it("keeps the earlier query on an equal visibility tie", () => {
    expect(currentAt(0, 400)).toBe(0);
  });

  it("falls back to the nearest user query when no turn intersects", () => {
    expect(currentAt(-200, 50)).toBe(0);
  });

  it("uses transcript padding for a compact rail in tiled panes", () => {
    expect(
      resolveChatTurnMinimapHitStripWidth({
        rootFontSize: 15,
        viewportWidth: 720,
        contentMaxWidth: 48 * 15,
      }),
    ).toBe(22);
    expect(
      resolveChatTurnMinimapHitStripWidth({
        rootFontSize: 15,
        viewportWidth: 1200,
        contentMaxWidth: 48 * 15,
      }),
    ).toBe(CHAT_TURN_MINIMAP_HIT_STRIP_MAX_WIDTH);
  });

  it("leaves only the padding gutter beside a wide column that fills the tile", () => {
    expect(
      resolveChatTurnMinimapHitStripWidth({
        rootFontSize: 16,
        viewportWidth: 1280,
        contentMaxWidth: 1256,
      }),
    ).toBe(24);
  });

  it("keeps endpoint markers inside the hit target", () => {
    expect(resolveChatTurnMinimapTopStyle(0, 3)).toBe(
      `calc(0% + ${MINIMAP_TRACK_END_HIT_PADDING}px)`,
    );
    expect(resolveChatTurnMinimapTopStyle(2, 3)).toBe(
      `calc(100% - ${MINIMAP_TRACK_END_HIT_PADDING}px)`,
    );
  });

  it("uses a short, whitespace-collapsed query label", () => {
    expect(compactChatTurnMinimapPreview("  A\n\n useful   query ")).toBe(
      "A useful query",
    );
  });

  // The skeleton ships one char past the minimap's budget so the compactor
  // can see a 201st character and know to append "…" (row-skeleton.ts's
  // ROW_SKELETON_PREVIEW_MAX_CHARS doc). If the minimap cap ever rises to
  // meet or pass the protocol cap, every long user turn silently loses its
  // truncation ellipsis.
  it("stays strictly below the protocol row-skeleton preview cap", () => {
    expect(CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS).toBeLessThan(
      ROW_SKELETON_PREVIEW_MAX_CHARS,
    );
  });
});

/**
 * The rail's derive is a whole-transcript scan plus a per-turn allocation and
 * preview compaction. `rows` is rebuilt on every streaming token, so keying the
 * derive on it ran all of that dozens of times a second - O(history) work in
 * the structure that exists to make long chats cheap.
 *
 * A block delta folds into `messages` and never touches the `TranscriptWindow`
 * (`applyBufferedDeltas`), so the window is the identity that survives exactly
 * that churn. These pin the derive to it.
 *
 * The assertions are on REFERENTIAL identity, deliberately: a `toEqual` here
 * passes against the bug, because re-deriving produces an equal answer. Only
 * "the same array came back" says the scan did not run.
 */
describe("chatTurnMinimapItems caching", () => {
  const skeleton: ReadonlyArray<RowSkeletonEntry> = [
    skeletonEntry("r-0", "user", "first question"),
    skeletonEntry("r-1", "assistant", null),
  ];

  it("does not re-derive across a pure block delta", () => {
    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith(skeleton);
    // The streaming assistant row: same row, new model object per token, so a
    // NEW `rows` array each time - which is what `transcriptListRows` produces.
    const rowsBefore = listRowsFor(window, "the reply so f");
    const rowsAfter = listRowsFor(window, "the reply so far");
    expect(rowsAfter).not.toBe(rowsBefore);

    const first = chatTurnMinimapItems({
      rows: rowsBefore,
      window,
      teammateChat: false,
      cache,
    });
    const second = chatTurnMinimapItems({
      rows: rowsAfter,
      window,
      teammateChat: false,
      cache,
    });

    expect(second).toBe(first);
    expect(first.map((item) => item.messageId)).toEqual(["r-0"]);
  });

  it("re-derives when the index changes", () => {
    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith(skeleton);
    const first = chatTurnMinimapItems({
      rows: listRowsFor(window, "reply"),
      window,
      teammateChat: false,
      cache,
    });
    // An `updated` index delta rebuilds the window - here the first turn's
    // preview was edited.
    const edited = windowWith([
      skeletonEntry("r-0", "user", "edited question"),
      skeletonEntry("r-1", "assistant", null),
    ]);
    const second = chatTurnMinimapItems({
      rows: listRowsFor(edited, "reply"),
      window: edited,
      teammateChat: false,
      cache,
    });

    expect(second).not.toBe(first);
    expect(second.map((item) => item.label)).toEqual(["edited question"]);
  });

  it("re-derives when an unplaced row is appended", () => {
    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith(skeleton);
    const first = chatTurnMinimapItems({
      rows: listRowsFor(window, "reply"),
      window,
      teammateChat: false,
      cache,
    });
    // A pending send: a human turn the index has not placed yet. Same window,
    // so only the unplaced tail can report it.
    const withPending = [
      ...listRowsFor(window, "reply"),
      {
        kind: "hydrated" as const,
        key: "pending-1",
        ordinal: null,
        model: userModel("pending-1", "a new question"),
        part: null,
      },
    ];
    const second = chatTurnMinimapItems({
      rows: withPending,
      window,
      teammateChat: false,
      cache,
    });

    expect(second).not.toBe(first);
    expect(second.map((item) => item.messageId)).toEqual(["r-0", "pending-1"]);
  });

  it("re-derives when a PLACED row is dropped by renderer suppression", () => {
    const cache = createChatTurnMinimapItemsCache();
    // The case the trailing-unplaced key cannot see. `rendered` is post-filter:
    // the pinned-todo pass drops an assistant row whose only segments were
    // lifted into the dock, and that decision comes from the live turn - so it
    // flips per token while the window's identity holds still.
    //
    // Reusing the derive here is not a stale label, it is a stale INDEX: the
    // items cache list positions, so every turn below the omitted row would
    // scroll to the wrong place.
    const window = windowWith(skeleton);
    const rows = listRowsFor(window, "reply");
    const first = chatTurnMinimapItems({
      rows,
      window,
      teammateChat: false,
      cache,
    });

    // Same window, same trailing unplaced run (there is none) - only the
    // assistant row has gone.
    const suppressed = rows.filter((row) => row.key !== "r-1");
    expect(suppressed.length).toBe(rows.length - 1);

    const second = chatTurnMinimapItems({
      rows: suppressed,
      window,
      teammateChat: false,
      cache,
    });

    expect(second).not.toBe(first);
  });
});

/** A message another member typed in Traycer. */
function teammateModel(id: string, content: string): ChatMessageModel {
  return { ...userModel(id, content), senderUserId: "user-grace" };
}

describe("chatTurnMinimapItems and who typed a message", () => {
  const labels = (items: ReadonlyArray<ChatTurnMinimapItem>) =>
    items.map((item) => item.label);

  it("leaves out a teammate's loaded message, and covers it with the turn before", () => {
    const items = chatTurnMinimapItems({
      rows: [
        hydrated(userModel("mine-1", "Ship the rail")),
        hydrated(assistantModel("reply-1", "On it")),
        hydrated(teammateModel("theirs", "Add a test")),
        hydrated(userModel("mine-2", "")),
      ],
      window: null,
      teammateChat: false,
      cache: createChatTurnMinimapItemsCache(),
    });

    expect(
      items.map(({ label, rowIndex, endRowIndex }) => ({
        label,
        rowIndex,
        endRowIndex,
      })),
    ).toEqual([
      { label: "Ship the rail", rowIndex: 0, endRowIndex: 2 },
      { label: "Untitled message", rowIndex: 3, endRowIndex: 3 },
    ]);
  });

  it("counts an unloaded message as the viewer's, except in a teammate's chat", () => {
    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith([
      skeletonEntry("r-0", "user", "first question"),
      skeletonEntry("r-1", "assistant", null),
    ]);
    const rows = [
      ...listRowsFor(window, "reply"),
      hydrated(userModel("pending-1", "a new question")),
    ];
    const list = (teammateChat: boolean) =>
      labels(chatTurnMinimapItems({ rows, window, teammateChat, cache }));

    expect(list(false)).toEqual(["first question", "a new question"]);
    expect(list(true)).toEqual(["a new question"]);
  });

  it("lists the viewer's messages once their profile loads, on the same window, and still keeps a token's derive", () => {
    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith([
      skeletonEntry("r-0", "user", "first question"),
      skeletonEntry("r-1", "assistant", null),
    ]);
    // Without a profile every person's id is another person's.
    const list = (senderUserId: string | undefined, reply: string) => {
      const [, assistant] = listRowsFor(window, reply);
      const model = userModel("r-0", "first question");
      const post: TranscriptListRow = {
        kind: "hydrated",
        key: "r-0",
        ordinal: 0,
        model: senderUserId === undefined ? model : { ...model, senderUserId },
        part: null,
      };
      return chatTurnMinimapItems({
        rows: [post, assistant],
        window,
        teammateChat: false,
        cache,
      });
    };

    expect(list("user-ada", "the reply so f")).toEqual([]);
    const loaded = list(undefined, "the reply so far");
    expect(labels(loaded)).toEqual(["first question"]);
    expect(list(undefined, "the reply so far, and")).toBe(loaded);
  });
});

/**
 * The rail's geometry effect measures the transcript container, which forces a
 * layout while the virtualized list is measuring its own rows - so the gate
 * that decides whether it runs at all is worth pinning on its own. It lost its
 * only direct coverage when the old overlay suite went.
 */
describe("shouldRunChatTurnMinimapRail", () => {
  it.each([
    {
      name: "runs where the rail can actually paint",
      input: { shown: true, coarsePointer: false, mobileViewport: false },
      expected: true,
    },
    {
      name: "stands down for a touch pointer, which never hovers it",
      input: { shown: true, coarsePointer: true, mobileViewport: false },
      expected: false,
    },
    {
      name: "stands down below the breakpoint that hides it",
      input: { shown: true, coarsePointer: false, mobileViewport: true },
      expected: false,
    },
    {
      name: "stands down when the layout hides the minimap",
      input: { shown: false, coarsePointer: false, mobileViewport: false },
      expected: false,
    },
  ] as const)("$name", ({ input, expected }) => {
    expect(shouldRunChatTurnMinimapRail(input)).toBe(expected);
  });
});

describe("chatTurnMinimapItems and a person's reaction", () => {
  const reactionModel: ChatMessageModel = {
    ...userModel("reaction-row", "👍"),
    structuredContent: personReactionContent({
      onMessageId: "record-1",
      onBlockId: "block-1",
      emoji: "👍",
    }),
  };

  it("lists a person's typed messages and neither a loaded reaction row nor a reaction entry", () => {
    const rows: ReadonlyArray<TranscriptListRow> = [
      {
        kind: "hydrated",
        key: "typed-1",
        ordinal: 0,
        model: userModel("typed-1", "first question"),
        part: null,
      },
      {
        kind: "hydrated",
        key: reactionModel.id,
        ordinal: 1,
        model: reactionModel,
        part: null,
      },
      {
        kind: "placeholder",
        key: "reaction-entry",
        ordinal: 2,
        entry: {
          ...skeletonEntry("reaction-entry", "user", null),
          personReaction: true,
        },
        provenance: "index",
      },
      {
        kind: "placeholder",
        key: "typed-2",
        ordinal: 3,
        entry: skeletonEntry("typed-2", "user", "second question"),
        provenance: "index",
      },
    ];

    const items = chatTurnMinimapItems({
      rows,
      window: null,
      teammateChat: false,
      cache: createChatTurnMinimapItemsCache(),
    });

    expect(items.map((item) => item.messageId)).toEqual(["typed-1", "typed-2"]);
  });
});

describe("chatTurnMinimapItems and what a service sent", () => {
  type External = NonNullable<ChatMessageModel["externalMessage"]>;

  const triggerEvent: External = {
    sender: { displayName: "Ada", provider: "github" },
    replyable: false,
    late: false,
    event: {
      title: "Issue opened",
      url: null,
      reference: "#7",
      facts: ["Issue #7"],
      triggers: [],
      batch: null,
    },
  };

  const personInService: External = {
    sender: { displayName: "Grace", provider: "slack" },
    replyable: true,
    late: false,
  };

  const olderSlackMessage: NonNullable<ChatMessageModel["slackMessage"]> = {
    kind: "slack",
    content: { type: "doc", content: [] },
    author: {
      displayName: "Grace",
      slackUserId: "U1",
      traycerUserId: null,
    },
    ts: "1.000100",
    trigger: "mention",
    followUp: false,
    omitted: [],
  };

  function placeholder(entry: RowSkeletonEntry): TranscriptListRow {
    return {
      kind: "placeholder",
      key: entry.rowId,
      ordinal: 0,
      entry,
      provenance: "index",
    };
  }

  function unloaded(id: string, external: External): TranscriptListRow {
    const outside = outsideArrival(external, id, "unknown");
    if (outside === null) throw new Error("The message has no arrival");
    return placeholder({ ...skeletonEntry(id, "user", id), outside });
  }

  it("leaves out everything a service sent, what people write there included, loaded or not", () => {
    const request = webhookRow(WEBHOOK_REQUEST, 1);
    if (request.externalMessage === undefined)
      throw new Error("The webhook row has no outside message");
    const items = chatTurnMinimapItems({
      rows: [
        hydrated(userModel("typed-1", "first question")),
        hydrated({ ...request, id: "webhook-loaded" }),
        hydrated({
          ...userModel("event-loaded", "Issue opened"),
          externalMessage: triggerEvent,
        }),
        unloaded("webhook-unloaded", request.externalMessage),
        unloaded("event-unloaded", triggerEvent),
        hydrated({
          ...userModel("notice-loaded", "Slack is back"),
          externalMessage: {
            sender: { displayName: null, provider: "slack" },
            replyable: false,
            late: false,
            note: { kind: "missed", from: 1, to: 2 },
          },
        }),
        hydrated({
          ...userModel("person-loaded", "Hello from Slack"),
          externalMessage: personInService,
        }),
        unloaded("person-unloaded", personInService),
        hydrated({
          ...userModel("slack-loaded", "An older Slack message"),
          slackMessage: olderSlackMessage,
        }),
        placeholder(skeletonEntry("typed-2", "user", "second question")),
        placeholder({
          ...skeletonEntry("notice-unloaded", "user", "Slack is back"),
          outside: { kind: "end" },
        }),
      ],
      window: null,
      teammateChat: false,
      cache: createChatTurnMinimapItemsCache(),
    });

    expect(
      items.map(({ messageId, rowIndex, endRowIndex }) => ({
        messageId,
        rowIndex,
        endRowIndex,
      })),
    ).toEqual([
      { messageId: "typed-1", rowIndex: 0, endRowIndex: 8 },
      { messageId: "typed-2", rowIndex: 9, endRowIndex: 10 },
    ]);
  });
});

describe("chatTurnMinimapItems incremental rebuilds", () => {
  function placeholderRow(
    rowId: string,
    ordinal: number,
    role: "user" | "assistant",
    preview: string | null,
  ): TranscriptListRow {
    return {
      kind: "placeholder",
      key: rowId,
      ordinal,
      entry: skeletonEntry(rowId, role, preview),
      provenance: "index",
    };
  }

  function freshDerive(
    rows: ReadonlyArray<TranscriptListRow>,
  ): ReadonlyArray<ChatTurnMinimapItem> {
    return chatTurnMinimapItems({
      rows,
      window: null,
      teammateChat: false,
      cache: createChatTurnMinimapItemsCache(),
    });
  }

  function turnPairs(turnCount: number): TranscriptListRow[] {
    const rows: TranscriptListRow[] = [];
    for (let turn = 0; turn < turnCount; turn += 1) {
      const userOrdinal = turn * 2;
      rows.push(
        placeholderRow(
          `u-${String(turn)}`,
          userOrdinal,
          "user",
          `question number ${String(turn)}`,
        ),
        placeholderRow(`a-${String(turn)}`, userOrdinal + 1, "assistant", null),
      );
    }
    return rows;
  }

  it("rebuilds only the one changed turn per new window", () => {
    const turnCount = 200;
    const windows = 10;
    const cache = createChatTurnMinimapItemsCache();
    let rows = turnPairs(turnCount);

    let previous = chatTurnMinimapItems({
      rows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });
    const seen = new Set<ChatTurnMinimapItem>(previous);
    const initialCount = seen.size;
    expect(initialCount).toBe(turnCount);

    for (let step = 0; step < windows; step += 1) {
      const changedTurn = step * 19;
      const changedRowIndex = changedTurn * 2;
      const nextRows = rows.slice();
      nextRows[changedRowIndex] = placeholderRow(
        `u-${String(changedTurn)}`,
        changedRowIndex,
        "user",
        `edited question ${String(changedTurn)} step ${String(step)}`,
      );

      const next = chatTurnMinimapItems({
        rows: nextRows,
        window: windowWith([]),
        teammateChat: false,
        cache,
      });

      for (const item of next) {
        seen.add(item);
      }

      for (let i = 0; i < turnCount; i += 1) {
        if (i === changedTurn) {
          expect(next[i]).not.toBe(previous[i]);
        } else {
          expect(next[i]).toBe(previous[i]);
        }
      }
      expect(next).toEqual(freshDerive(nextRows));

      previous = next;
      rows = nextRows;
    }

    expect(seen.size - initialCount).toBeLessThanOrEqual(windows);
  });

  it("returns the same array under a new window when no turn changed", () => {
    const cache = createChatTurnMinimapItemsCache();
    const baseUserRows: ReadonlyArray<TranscriptListRow> = [
      placeholderRow("u-0", 0, "user", "first question"),
      placeholderRow("a-0", 1, "assistant", null),
      placeholderRow("u-1", 2, "user", "second question"),
    ];
    const streamingRow = (content: string): TranscriptListRow => ({
      kind: "hydrated",
      key: "a-1",
      ordinal: 3,
      model: assistantModel("a-1", content),
      part: null,
    });

    const first = chatTurnMinimapItems({
      rows: [...baseUserRows, streamingRow("streaming reply")],
      window: windowWith([]),
      teammateChat: false,
      cache,
    });
    const second = chatTurnMinimapItems({
      rows: [
        ...baseUserRows,
        streamingRow("streaming reply with another chunk appended"),
      ],
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(second).toBe(first);
  });

  it("recomputes shifted row spans and keeps the unshifted turn's item", () => {
    const cache = createChatTurnMinimapItemsCache();
    const baseRows = turnPairs(3);
    const before = chatTurnMinimapItems({
      rows: baseRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    // Insert a non-human row inside turn 1's span: turn 0 holds its span,
    // turn 1's endRowIndex grows, and turn 2 shifts down by one row.
    const insertedRows: ReadonlyArray<TranscriptListRow> = [
      baseRows[0],
      baseRows[1],
      baseRows[2],
      baseRows[3],
      placeholderRow("a-extra", 4, "assistant", null),
      baseRows[4],
      baseRows[5],
    ];
    const afterInsert = chatTurnMinimapItems({
      rows: insertedRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(afterInsert).toEqual(freshDerive(insertedRows));
    expect(afterInsert[0]).toBe(before[0]);

    // Removing the extra non-human row shifts turns 1 and 2 back.
    const afterRemove = chatTurnMinimapItems({
      rows: baseRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(afterRemove).toEqual(freshDerive(baseRows));
    expect(afterRemove[0]).toBe(before[0]);
  });

  it("forgets a turn that leaves the rows and rebuilds it when it returns", () => {
    const cache = createChatTurnMinimapItemsCache();
    const fullRows = turnPairs(3);
    const initial = chatTurnMinimapItems({
      rows: fullRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    const withoutLastTurn = fullRows.slice(0, 4);
    const afterDrop = chatTurnMinimapItems({
      rows: withoutLastTurn,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(afterDrop).toEqual(freshDerive(withoutLastTurn));
    expect(afterDrop[0]).toBe(initial[0]);
    expect(afterDrop[1]).toBe(initial[1]);

    const afterRestore = chatTurnMinimapItems({
      rows: fullRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(afterRestore).toEqual(freshDerive(fullRows));
    expect(afterRestore[0]).toBe(initial[0]);
    expect(afterRestore[1]).toBe(initial[1]);
    expect(afterRestore[2]).not.toBe(initial[2]);
  });

  it("skips scanning placed human rows on a same-window streaming token", () => {
    function countingEntry(
      base: RowSkeletonEntry,
      onRead: () => void,
    ): RowSkeletonEntry {
      const entry: RowSkeletonEntry = { ...base };
      const { preview, role } = base;
      Object.defineProperty(entry, "role", {
        enumerable: true,
        get: () => {
          onRead();
          return role;
        },
      });
      Object.defineProperty(entry, "preview", {
        enumerable: true,
        get: () => {
          onRead();
          return preview;
        },
      });
      return entry;
    }

    let reads = 0;
    const placedRows: ReadonlyArray<TranscriptListRow> = [
      {
        kind: "placeholder",
        key: "u-0",
        ordinal: 0,
        entry: countingEntry(
          skeletonEntry("u-0", "user", "first question"),
          () => {
            reads += 1;
          },
        ),
        provenance: "index",
      },
      placeholderRow("a-0", 1, "assistant", null),
      {
        kind: "placeholder",
        key: "u-1",
        ordinal: 2,
        entry: countingEntry(
          skeletonEntry("u-1", "user", "second question"),
          () => {
            reads += 1;
          },
        ),
        provenance: "index",
      },
    ];
    const streamingRow = (content: string): TranscriptListRow => ({
      kind: "hydrated",
      key: "a-live",
      ordinal: null,
      model: assistantModel("a-live", content),
      part: null,
    });

    const cache = createChatTurnMinimapItemsCache();
    const window = windowWith([]);
    const first = chatTurnMinimapItems({
      rows: [...placedRows, streamingRow("partial reply")],
      window,
      teammateChat: false,
      cache,
    });
    expect(reads).toBeGreaterThan(0);

    reads = 0;
    const second = chatTurnMinimapItems({
      rows: [...placedRows, streamingRow("partial reply with next token")],
      window,
      teammateChat: false,
      cache,
    });

    expect(reads).toBe(0);
    expect(second).toBe(first);
  });

  it("keeps the same array when a new window only changes whitespace in a turn", () => {
    const cache = createChatTurnMinimapItemsCache();
    const first = chatTurnMinimapItems({
      rows: [
        placeholderRow("u-0", 0, "user", "first   question\n\n"),
        placeholderRow("a-0", 1, "assistant", null),
      ],
      window: windowWith([]),
      teammateChat: false,
      cache,
    });
    const second = chatTurnMinimapItems({
      rows: [
        placeholderRow("u-0", 0, "user", "first question"),
        placeholderRow("a-0", 1, "assistant", null),
      ],
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(second).toBe(first);
  });

  it("keeps the same array when a cold row hydrates with a body whose compacted label matches its preview", () => {
    const fullBody = `${"word ".repeat(50)}trailing body past the skeleton cap`;
    const skeletonPreview = fullBody.slice(0, ROW_SKELETON_PREVIEW_MAX_CHARS);
    const cache = createChatTurnMinimapItemsCache();

    const cold = chatTurnMinimapItems({
      rows: [
        placeholderRow("u-0", 0, "user", skeletonPreview),
        placeholderRow("a-0", 1, "assistant", null),
      ],
      window: windowWith([]),
      teammateChat: false,
      cache,
    });
    const hydratedRows: ReadonlyArray<TranscriptListRow> = [
      {
        kind: "hydrated",
        key: "u-0",
        ordinal: 0,
        model: userModel("u-0", fullBody),
        part: null,
      },
      placeholderRow("a-0", 1, "assistant", null),
    ];
    const loaded = chatTurnMinimapItems({
      rows: hydratedRows,
      window: windowWith([]),
      teammateChat: false,
      cache,
    });

    expect(loaded).toBe(cold);
  });
});

describe("chatTurnMinimapItems over a window of the Focused index", () => {
  function itemsOf(chat: FocusedIndexChat): ReadonlyArray<ChatTurnMinimapItem> {
    return chatTurnMinimapItems({
      rows: focusedListRows(chat),
      window: chat.window,
      teammateChat: false,
      cache: createChatTurnMinimapItemsCache(),
    });
  }

  it("lists the turns a window of every row lists, at the same row indexes", () => {
    const items = itemsOf(DENSE_INDEX);

    expect(items.map((item) => item.label)).toEqual([
      "Message p0",
      "Message p3",
      "Message p7",
      "Message p9",
      "Message p11",
    ]);
    expect(items.map((item) => item.rowIndex)).toEqual([0, 2, 4, 5, 7]);
    expect(items).toEqual(itemsOf(WHOLE_INDEX));
  });

  it("gives no row to a listed entry of class none that is not loaded", () => {
    expect(itemsOf(DENSE_INDEX_UNLOADED_NONE)).toEqual(itemsOf(WHOLE_INDEX));
  });
});
