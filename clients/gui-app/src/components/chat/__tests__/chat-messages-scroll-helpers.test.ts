import {
  localBlockTarget,
  setSegmentSource,
} from "@/stores/chats/segment-block-ids";
import { renderedRowStamp } from "../chat-rendered-tail-proof";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  streamWindowMessage,
  emptyTranscriptWindow,
} from "@/stores/chats/transcript-window";
import { describe, expect, it, vi } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { LegendListRef } from "@legendapp/list/react";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
  SubagentChildSegment,
} from "@/stores/composer/chat-store";
import {
  acceptExhaustedPersistedRestoreFallback,
  buildRowKeyToIndex,
  chatTimelineGetItemType,
  chatTimelineLocationForMessage,
  chatTimelineNavigationLandedAtLocation,
  chatTimelineNavigationSettledAtLocation,
  chatTimelineRowKeyForBlock,
  chatViewportAnchorRowIndex,
  createLandingRowLookup,
  CHAT_ARROW_SCROLL_STEP_PX,
  CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
  selectActiveUserMessageId,
  viewportActiveUserMessageId,
  viewportAnchorRowKey,
} from "@/components/chat/chat-messages-scroll-helpers";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { contentFingerprint } from "@/lib/text-hash";
import {
  captureCourierAnchorBodyInset,
  courierReplayViewOffset,
  placeChatReaderAnchor,
  readingViewOffset,
  resolveReaderAnchorNode,
  savedCourierBodyInsetFor,
  savedReaderAnchorFields,
  rememberClosedReading,
  showsClosedReading,
} from "@/components/chat/chat-reader-anchor";
import type { ChatTimelineReaderAnchorCapture } from "@/components/chat/chat-timeline-follow-latch";
import { makeMessageAt } from "./chat-message-fixtures";
import {
  makeFakeListState,
  makeUnimplementedListRef,
} from "./legend-list-ref-fixture";

function user(id: string, createdAt: number): ChatMessageModel {
  return {
    ...makeMessageAt(0, "user", createdAt),
    id,
    content: `User ${id}`,
  };
}

function assistant(id: string, createdAt: number): ChatMessageModel {
  return {
    ...makeMessageAt(0, "assistant", createdAt),
    id,
  };
}

function textSegment(id: string): Extract<MessageSegment, { kind: "text" }> {
  return { id, kind: "text", markdown: id, isStreaming: false };
}

function subagentSegment(
  id: string,
  children: ReadonlyArray<SubagentChildSegment>,
): Extract<MessageSegment, { kind: "subagent" }> {
  return {
    id,
    kind: "subagent",
    name: "reviewer",
    agentType: null,
    task: "Review the implementation",
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: null,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    toolImageResults: [],
    children,
  };
}

function a2aUser(id: string, createdAt: number): ChatMessageModel {
  return {
    ...user(id, createdAt),
    agentSenderInfo: {
      agentId: "agent-1",
      senderTitle: "Peer",
      expectReply: false,
      responseId: null,
    },
  };
}

function rowsOf(messages: ReadonlyArray<ChatMessageModel>) {
  return transcriptListRows({
    window: null,
    rendered: messages,
    splitLongTurns: true,
    oldHistory: null,
  });
}

function rowOf(message: ChatMessageModel) {
  return rowsOf([message])[0];
}

describe("buildRowKeyToIndex", () => {
  it("maps each message id to its index", () => {
    const messages = [user("a", 1), assistant("b", 2), user("c", 3)];
    const rows = rowsOf(messages);
    expect(buildRowKeyToIndex(rows).get("a")).toBe(0);
    expect(buildRowKeyToIndex(rows).get("b")).toBe(1);
    expect(buildRowKeyToIndex(rows).get("c")).toBe(2);
    expect(buildRowKeyToIndex(rows).get("missing")).toBeUndefined();
  });
});

describe("chatTimelineLocationForMessage", () => {
  it("returns navigation location with the fixed view offset", () => {
    const indexById = buildRowKeyToIndex(
      rowsOf([user("a", 1), assistant("b", 2)]),
    );
    expect(chatTimelineLocationForMessage("b", indexById, true)).toEqual({
      rowKey: "b",
      index: 1,
      viewOffset: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
      animated: true,
    });
  });

  it("returns null when the message id is unknown", () => {
    const indexById = buildRowKeyToIndex(rowsOf([user("a", 1)]));
    expect(
      chatTimelineLocationForMessage("missing", indexById, false),
    ).toBeNull();
  });
});

it("tracks a gliding block through slice moves and a new split without rescanning unchanged messages", () => {
  const first = textSegment("first");
  const card = subagentSegment("card", []);
  const turn = { ...assistant("turn", 2), segments: [first, card] };
  const messages = [user("u", 1), turn];
  const rows = rowsOf(messages);
  const find = vi.spyOn(messages, "find");
  const lookup = createLandingRowLookup(turn.id, card.id, true);
  expect(lookup(messages, buildRowKeyToIndex(rows))).toEqual({
    rowKey: "turn",
    index: 1,
  });
  expect(lookup(messages, buildRowKeyToIndex(rows.slice(1)))).toEqual({
    rowKey: "turn",
    index: 0,
  });
  expect(
    lookup(messages, buildRowKeyToIndex(rows.slice(0, 1))).index,
  ).toBeUndefined();
  expect(find).toHaveBeenCalledTimes(1);

  const streamed = [{ ...turn, segments: [first, textSegment("new"), card] }];
  expect(lookup(streamed, buildRowKeyToIndex(rowsOf(streamed)))).toEqual({
    rowKey: "turn#new",
    index: 1,
  });
});

describe("chatTimelineRowKeyForBlock", () => {
  it("resolves nested blocks to their split owner and keeps the message key on an unsplit transcript", () => {
    const message: ChatMessageModel = {
      ...assistant("turn", 2),
      segments: [
        textSegment("text-first"),
        textSegment("text-later"),
        subagentSegment("subagent-later", [textSegment("nested-block")]),
      ],
    };

    expect(
      chatTimelineRowKeyForBlock([message], message.id, "nested-block", true),
    ).toBe("turn#text-later");
    expect(
      chatTimelineRowKeyForBlock([message], message.id, "nested-block", false),
    ).toBe(message.id);
  });
});

describe("chatTimelineNavigationLandedAtLocation (Ticket 10)", () => {
  const location = {
    index: 5,
    viewOffset: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    animated: true,
  } as const;

  it("returns true when the target row sits exactly at viewOffset", () => {
    // position 900 + header 40 - scroll 892 = 48 viewOffset.
    expect(
      chatTimelineNavigationLandedAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
          topOffsetAdjustment: 40,
        },
        location,
        1,
      ),
    ).toBe(true);
  });

  it("returns false when the landing is off by more than epsilon (undershoot)", () => {
    expect(
      chatTimelineNavigationLandedAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: 200,
          topOffsetAdjustment: 40,
        },
        location,
        1,
      ),
    ).toBe(false);
  });

  it("returns false for an unmeasured row (no positionAtIndex)", () => {
    expect(
      chatTimelineNavigationLandedAtLocation(
        {
          positionAtIndex: () => undefined,
          scroll: 0,
          topOffsetAdjustment: 0,
        },
        location,
        1,
      ),
    ).toBe(false);
  });

  it("tolerates floating-point noise within epsilon", () => {
    expect(
      chatTimelineNavigationLandedAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX + 0.4,
          topOffsetAdjustment: 40,
        },
        location,
        1,
      ),
    ).toBe(true);
  });
});

describe("chatTimelineNavigationSettledAtLocation", () => {
  const location = {
    index: 5,
    viewOffset: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    animated: true,
  } as const;

  it("returns true for an exact landing within epsilon", () => {
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
          topOffsetAdjustment: 40,
        },
        2000,
        location,
        1,
      ),
    ).toBe(true);
  });

  it("accepts a landing clamped at maxScroll when the target sits beyond it", () => {
    const target = 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX;
    const maxScroll = target - 500;
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: maxScroll,
          topOffsetAdjustment: 40,
        },
        maxScroll,
        location,
        1,
      ),
    ).toBe(true);
  });

  it("rejects a landing short of maxScroll when the target sits beyond it", () => {
    const target = 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX;
    const maxScroll = target - 500;
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: maxScroll - 50,
          topOffsetAdjustment: 40,
        },
        maxScroll,
        location,
        1,
      ),
    ).toBe(false);
  });

  it("accepts a landing clamped at 0 when the target sits below it", () => {
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 10 : undefined),
          scroll: 0,
          topOffsetAdjustment: 0,
        },
        2000,
        location,
        1,
      ),
    ).toBe(true);
  });

  it("returns false when in range but off by more than epsilon", () => {
    const target = 900 + 40 - CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX;
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: (index) => (index === 5 ? 900 : undefined),
          scroll: target - 50,
          topOffsetAdjustment: 40,
        },
        target + 1000,
        location,
        1,
      ),
    ).toBe(false);
  });

  it("returns false for an unmeasured row", () => {
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: () => undefined,
          scroll: 0,
          topOffsetAdjustment: 0,
        },
        2000,
        location,
        1,
      ),
    ).toBe(false);
    expect(
      chatTimelineNavigationSettledAtLocation(
        {
          positionAtIndex: () => NaN,
          scroll: 0,
          topOffsetAdjustment: 0,
        },
        2000,
        location,
        1,
      ),
    ).toBe(false);
  });
});

describe("selectActiveUserMessageId", () => {
  const messages: ReadonlyArray<ChatMessageModel> = [
    user("u0", 1),
    assistant("a0", 2),
    user("u1", 3),
    a2aUser("a2a", 4),
    assistant("a1", 5),
    user("u2", 6),
  ];

  it("returns the last human user message when at bottom", () => {
    expect(selectActiveUserMessageId(messages, "u0", true)).toBe("u2");
  });

  it("ignores agent-to-agent role=user rows for the rail active id", () => {
    expect(selectActiveUserMessageId(messages, "a2a", false)).toBe("u1");
  });

  it("returns null when there are no human user messages", () => {
    expect(
      selectActiveUserMessageId(
        [assistant("a0", 1), a2aUser("a2a", 2)],
        null,
        true,
      ),
    ).toBeNull();
  });

  it("falls back to the last human user when viewport row is null or unknown", () => {
    expect(selectActiveUserMessageId(messages, null, false)).toBe("u2");
    expect(selectActiveUserMessageId(messages, "missing", false)).toBe("u2");
  });

  it("selects the human user at or before the viewport row", () => {
    expect(selectActiveUserMessageId(messages, "a0", false)).toBe("u0");
    expect(selectActiveUserMessageId(messages, "a1", false)).toBe("u1");
    expect(selectActiveUserMessageId(messages, "u2", false)).toBe("u2");
  });

  it("looks forward when the viewport is before any human user", () => {
    const leadingAssistant: ReadonlyArray<ChatMessageModel> = [
      assistant("lead", 0),
      user("u0", 1),
      assistant("a0", 2),
    ];
    expect(selectActiveUserMessageId(leadingAssistant, "lead", false)).toBe(
      "u0",
    );
  });
});

describe("selectActiveUserMessageId and a person's reaction", () => {
  const reaction: ChatMessageModel = {
    ...user("reaction", 4),
    structuredContent: personReactionContent({
      onMessageId: "record-1",
      onBlockId: "block-1",
      emoji: "👍",
    }),
  };
  const messages: ReadonlyArray<ChatMessageModel> = [
    user("u0", 1),
    assistant("a0", 2),
    user("u1", 3),
    reaction,
  ];

  it("is never the reaction row, at the bottom or with the viewport on it", () => {
    expect(selectActiveUserMessageId(messages, "reaction", true)).toBe("u1");
    expect(selectActiveUserMessageId(messages, "reaction", false)).toBe("u1");
    expect(selectActiveUserMessageId(messages, null, false)).toBe("u1");
  });

  it("is null when the only user row is a reaction", () => {
    expect(selectActiveUserMessageId([reaction], "reaction", true)).toBeNull();
  });
});

describe("chatViewportAnchorRowIndex + viewportActiveUserMessageId", () => {
  /** `positionAtIndex` is monotonically increasing with row index - LegendList's
   *  own measured-position contract - so a plain array lookup fakes it exactly. */
  function stateWithRowTops(rowTops: ReadonlyArray<number>, scroll: number) {
    return {
      scroll,
      positionAtIndex: (index: number) => rowTops[index],
    };
  }

  it("returns null when there are no rows or positions cannot be measured", () => {
    expect(chatViewportAnchorRowIndex({ scroll: 0 }, 0, 48)).toBeNull();
    expect(chatViewportAnchorRowIndex({ scroll: 0 }, 3, 48)).toBeNull();
  });

  it("returns the last row whose top has scrolled past the anchor line", () => {
    const state = stateWithRowTops([0, 100, 200], 0);
    // anchor at top + 48 → still inside row 0 (top 0..100)
    expect(chatViewportAnchorRowIndex(state, 3, 48)).toBe(0);
    // anchor at top + 150 → row 1 (top 100..200)
    expect(chatViewportAnchorRowIndex(state, 3, 150)).toBe(1);
    // anchor at top + 250 → row 2 (top 200..)
    expect(chatViewportAnchorRowIndex(state, 3, 250)).toBe(2);
  });

  it("resolves relative to the current scroll offset, not just the raw anchor pixel", () => {
    const state = stateWithRowTops([0, 100, 200], 100);
    // scroll=100, anchor offset 49 → target 149 → row 1
    expect(chatViewportAnchorRowIndex(state, 3, 49)).toBe(1);
  });

  it("maps the viewport row to the owning human user message", () => {
    const messages: ReadonlyArray<ChatMessageModel> = [
      user("u0", 1),
      assistant("a0", 2),
      user("u1", 3),
    ];
    const state = stateWithRowTops([0, 90, 180], 0);
    const rows = rowsOf(messages);
    // Default anchor offset is NAV_OFFSET + 1 = 49 → still row 0 (u0)
    expect(viewportActiveUserMessageId(state, rows, messages)).toBe("u0");
  });

  it("keeps the physical assistant row for scroll restoration", () => {
    const messages: ReadonlyArray<ChatMessageModel> = [
      user("u0", 1),
      assistant("a0", 2),
      user("u1", 3),
    ];
    const rows = rowsOf(messages);
    const state = stateWithRowTops([0, 90, 990], 400);

    expect(viewportAnchorRowKey(state, rows)).toBe("a0");
    expect(viewportActiveUserMessageId(state, rows, messages)).toBe("u0");
  });

  it("returns null when the list state cannot be measured", () => {
    const messages = [user("u0", 1)];
    expect(
      viewportActiveUserMessageId({ scroll: 0 }, rowsOf(messages), messages),
    ).toBeNull();
  });

  it("subtracts the header offset before comparing (decision #18 - positionAtIndex is content-relative, scroll is not)", () => {
    // Row 0 is short (position 0), row 1 starts right after it at content
    // position 10 - both fall within an 80px header, so an unadjusted
    // comparison against raw scroll=80 would spuriously pick row 1.
    const state = {
      scroll: 80,
      positionAtIndex: (index: number) => [0, 10][index],
      topOffsetAdjustment: 80,
    };
    // Content-relative target = scroll - topOffsetAdjustment + 0 = 0 -> row 0.
    expect(chatViewportAnchorRowIndex(state, 2, 0)).toBe(0);
  });

  it("returns null (not a partial-search bogus index) when a probed row is unmeasured", () => {
    // Only index 0 is measured; any probe that lands on 1 or 2 mid-search
    // must not fall back to a stale/initial result.
    const state = {
      scroll: 500,
      positionAtIndex: (index: number) => (index === 0 ? 0 : undefined),
    };
    expect(chatViewportAnchorRowIndex(state, 3, 0)).toBeNull();
  });
});

describe("chatTimelineGetItemType", () => {
  it("splits human-sent user rows from A2A agent-sent rows", () => {
    const human = user("h", 1);
    const a2a = a2aUser("a", 2);
    const humanRow = rowOf(human);
    const a2aRow = rowOf(a2a);
    expect(chatTimelineGetItemType(humanRow)).toBe("user:human");
    expect(chatTimelineGetItemType(a2aRow)).toBe("user:a2a");
    expect(chatTimelineGetItemType(rowOf(assistant("x", 3)))).toBe("assistant");
    expect(chatTimelineGetItemType(humanRow)).not.toBe(
      chatTimelineGetItemType(a2aRow),
    );
  });
});

describe("acceptExhaustedPersistedRestoreFallback", () => {
  it("clears both restore-pending gates", () => {
    const restorePersistencePendingRef = { current: true };
    const pendingMeasuredRestoreRef = {
      current: { messageId: "saved-row", viewOffset: 10_000 },
    };

    acceptExhaustedPersistedRestoreFallback(
      restorePersistencePendingRef,
      pendingMeasuredRestoreRef,
    );

    expect(restorePersistencePendingRef.current).toBe(false);
    expect(pendingMeasuredRestoreRef.current).toBeNull();
  });
});

describe("constants", () => {
  it("exposes the Chromium-matching arrow scroll step", () => {
    expect(CHAT_ARROW_SCROLL_STEP_PX).toBe(40);
  });

  it("exposes the navigation reveal offset", () => {
    expect(CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX).toBe(48);
  });
});

describe("placeChatReaderAnchor over a long turn's parts", () => {
  const turn: ChatMessageModel = {
    ...assistant("assistant:t", 2),
    segments: [
      textSegment("text-first"),
      textSegment("text-later"),
      subagentSegment("subagent-later", [textSegment("nested-block")]),
    ],
  };

  /** A capture of a reader 30px into a part, as it stood before a re-cut. */
  function captureIn(
    segmentId: string,
    blockId: string | null,
  ): ChatTimelineReaderAnchorCapture {
    const row = { rowId: turn.id, segmentId, screenTop: -12 };
    return {
      generation: 1,
      reading: {
        row,
        element: null,
        blockId,
        head: "",
        offsetInRow: 30,
        screenOffset: 18,
        rowWidth: 400,
      },
      rows: [row],
    };
  }

  function placed(capture: ChatTimelineReaderAnchorCapture) {
    const rows = rowsOf([turn]);
    return placeChatReaderAnchor(
      capture,
      { rows, listIndex: buildRowKeyToIndex(rows) },
      [turn],
      true,
    ).map(({ key, offsetInRow, screenOffset }) => ({
      key,
      offsetInRow,
      screenOffset,
    }));
  }

  it("keeps a clipped paragraph and prefers a surviving row below disappearing work to the prompt above", () => {
    const shown = [user("prompt", 1), turn, user("below", 3)];
    const drawn = rowsOf(shown);
    const captured = captureIn("text-later", "nested-block");
    if (!captured.reading) throw new Error("missing paragraph");
    const input = {
      ...captured,
      reading: { ...captured.reading, screenOffset: -13 },
      view: { index: buildRowKeyToIndex(drawn), focused: false, top: 42 },
    };
    function remap(messages: ChatMessageModel[]) {
      const rows = rowsOf(messages);
      return placeChatReaderAnchor(
        input,
        { rows, listIndex: buildRowKeyToIndex(rows), focused: true },
        messages,
        true,
      )[0];
    }
    expect(remap(shown)).toMatchObject({
      key: "assistant:t#text-later",
      screenOffset: -13,
    });
    const reply = assistant("assistant:t:part:2", 2);
    expect(remap([shown[0], reply, shown[2]])).toMatchObject({
      key: reply.id,
      screenOffset: 0,
    });
    expect(remap([shown[0], shown[2]])).toMatchObject({
      key: "below",
      screenOffset: 0,
    });
    expect(remap([shown[0]])).toMatchObject({ key: "prompt" });
  });

  it.each([0, 2])(
    "places lost piece 17 at 18 instead of the earlier piece %i",
    (first) => {
      const all = Array.from({ length: 19 }, (_, i) =>
        assistant("assistant:t:part:" + String(i), i + 1),
      );
      const row = {
        rowId: "assistant:t:part:17",
        segmentId: null,
        screenTop: -10,
      };
      const messages = [all[first], all[18]];
      const rows = rowsOf(messages);
      const capture = captureIn("old", "missing");
      if (!capture.reading) throw new Error("missing reading");
      const result = placeChatReaderAnchor(
        {
          ...capture,
          rows: [row],
          reading: { ...capture.reading, row },
          view: {
            index: buildRowKeyToIndex(rowsOf(all)),
            focused: false,
            top: 0,
          },
        },
        { rows, listIndex: buildRowKeyToIndex(rows), focused: true },
        messages,
        true,
      );
      expect(result[0]?.key).toBe("assistant:t:part:18");
    },
  );

  it.each([
    [0, 18, 18],
    [16, 19, 16],
    [2, 18, 18],
  ])(
    "finds the nearest surviving text part to 17 between %i and %i",
    (first, last, expected) => {
      const all = Array.from({ length: 20 }, (_, i) =>
        textSegment("text" + String(i)),
      );
      const capture = captureIn("text17", "text17");
      const messages = [{ ...turn, segments: [all[first], all[last]] }];
      const rows = rowsOf(messages);
      const result = placeChatReaderAnchor(
        {
          ...capture,
          view: {
            index: buildRowKeyToIndex(rowsOf([{ ...turn, segments: all }])),
            focused: false,
            top: 0,
          },
        },
        { rows, listIndex: buildRowKeyToIndex(rows), focused: true },
        messages,
        true,
      );
      expect(result[0]).toMatchObject({
        key:
          expected === first ? turn.id : turn.id + "#text" + String(expected),
        reading: null,
        offsetInRow: 0,
      });
    },
  );

  it.each([true, false])(
    "does not send missing newer work to an unrelated fold (reply %s)",
    (reply) => {
      const past = user("old", 1);
      const current = assistant("assistant:t:part:17", 30);
      const later = assistant("assistant:t:part:18", 31);
      const next = user("next", 32);
      const shown = [past, user("prompt", 29), current, later, next];
      const messages = shown.filter(
        (m) => m !== current && (reply || m !== later),
      );
      const cut = { kind: "fold", before: 10 } as const;
      const rows = transcriptListRows({
        window: null,
        rendered: messages,
        splitLongTurns: true,
        oldHistory: { cut, open: false },
      });
      expect(rows[0].kind).toBe("fold");
      const row = { rowId: current.id, segmentId: null, screenTop: -10 };
      const capture = {
        generation: 1,
        rows: [row],
        reading: null,
        view: {
          index: buildRowKeyToIndex(rowsOf(shown)),
          focused: false,
          top: 0,
        },
      };
      const result = placeChatReaderAnchor(
        capture,
        { rows, listIndex: buildRowKeyToIndex(rows), focused: true },
        messages,
        true,
      );
      expect(result[0]?.key).toBe(reply ? later.id : next.id);
    },
  );

  it("does not carry an offset into another record with the same block id after a steer", () => {
    const first = textSegment("same");
    const second = textSegment("same");
    setSegmentSource(first, "b");
    setSegmentSource(second, "m");
    const messages = [
      { ...turn, id: "assistant:t:part:0", segments: [first, second] },
    ];
    const rows = rowsOf(messages);
    const row = { rowId: turn.id, segmentId: null, screenTop: -1536 };
    const [placement] = placeChatReaderAnchor(
      {
        generation: 1,
        rows: [row],
        reading: {
          row,
          element: null,
          blockId: second.id,
          localBlockId: localBlockTarget(second),
          head: "error",
          offsetInRow: 1535,
          screenOffset: -1,
          rowWidth: 400,
        },
      },
      { rows, listIndex: buildRowKeyToIndex(rows) },
      messages,
      true,
    );
    expect(placement.offsetInRow).toBe(0);
  });

  it("keeps the offset in the row while the part still has its key", () => {
    expect(placed(captureIn("text-later", "nested-block"))).toEqual([
      { key: "assistant:t#text-later", offsetInRow: 30, screenOffset: 18 },
    ]);
  });

  it("follows the reading block into the part that draws it now, from that part's top", () => {
    expect(placed(captureIn("old-cut", "nested-block"))).toEqual([
      { key: "assistant:t#text-later", offsetInRow: 0, screenOffset: 18 },
      // The row fallback: the part is gone, so the turn's own row.
      { key: "assistant:t", offsetInRow: 0, screenOffset: -12 },
    ]);
  });

  it("resolves the captured copy of a repeated paragraph after replacement", () => {
    const row = document.createElement("div");
    row.innerHTML =
      '<div data-block-id="paragraphs"><p>Same</p><p>Same</p></div>';
    const captured = row.querySelector("p");
    if (!captured) throw new Error("missing captured paragraph");
    const block = captured.parentElement;
    if (!block) throw new Error("missing reading block");
    const replacement = block.cloneNode(true);
    block.replaceWith(replacement);
    const list = {
      getState: () => ({ indexByKey: () => 0, elementAtIndex: () => row }),
    };
    expect(
      resolveReaderAnchorNode(list, "row", {
        row: { rowId: "row", segmentId: null, screenTop: 0 },
        element: captured,
        blockId: "paragraphs",
        head: "Same",
        ...{ occurrence: 0 },
        offsetInRow: 0,
        screenOffset: 0,
        rowWidth: 400,
      }),
    ).toBe(row.querySelector("p"));
  });

  it("keeps the captured part when no painted block names the reading point", () => {
    // The messages in hand cut no part, so the segment maps to the whole turn.
    const uncut = { ...turn, segments: [textSegment("text-first")] };

    const rows = rowsOf([turn]);
    const keys = placeChatReaderAnchor(
      captureIn("text-later", null),
      { rows, listIndex: buildRowKeyToIndex(rows) },
      [uncut],
      true,
    ).map(({ key, offsetInRow }) => ({ key, offsetInRow }));

    expect(keys).toEqual([{ key: "assistant:t#text-later", offsetInRow: 30 }]);
  });

  it("places a row captured cold on the hydrated turn's own row", () => {
    // A placeholder is named by its row id alone.
    const row = { rowId: turn.id, segmentId: null, screenTop: 40 };

    expect(placed({ generation: 1, reading: null, rows: [row] })).toEqual([
      { key: "assistant:t", offsetInRow: 0, screenOffset: 40 },
    ]);
  });

  it("offers no candidate for a row the transcript no longer has", () => {
    const row = { rowId: "gone", segmentId: null, screenTop: 0 };

    expect(placed({ generation: 1, reading: null, rows: [row] })).toEqual([]);
  });
});

describe("a saved reading's paragraph", () => {
  const reading = {
    key: "row",
    blockId: "paragraphs",
    tagName: "P",
    headFingerprint: contentFingerprint("Same"),
    occurrence: 1,
    offsetInRow: 20,
    rowWidth: 400,
  };

  function placeAt(element: Element, top: number, width: number): void {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, top, width, 300),
    );
  }

  interface LaidOut {
    readonly node: HTMLDivElement;
    readonly list: LegendListRef;
    readonly paragraph: Element;
  }

  /** A viewport at 50px over one `width` row at `rowTop`, whose second copy of a
   *  repeated paragraph stands 60px down it. The list also knows a row "other"
   *  at the same place. */
  function laidOut(rowTop: number, width: number): LaidOut {
    const node = document.createElement("div");
    const row = document.createElement("div");
    row.innerHTML =
      '<div data-block-id="paragraphs"><p>Same</p><p>Same</p></div>';
    const [first, second] = row.querySelectorAll("p");
    placeAt(node, 50, width);
    placeAt(row, rowTop, width);
    placeAt(first, rowTop + 20, width);
    placeAt(second, rowTop + 60, width);
    const rowElements = new Map([
      ["row", row],
      ["other", row],
    ]);
    const list = makeUnimplementedListRef(node, () =>
      makeFakeListState({
        rowTops: new Map([
          ["row", 0],
          ["other", 0],
        ]),
        contentLength: 0,
        rowElements,
        renderedEnd: null,
        rowSizes: new Map(),
      }),
    );
    return { node, list, paragraph: second };
  }

  it("offsets a row at another width by how far the saved paragraph moved down it", () => {
    const { list } = laidOut(38, 300);

    expect(readingViewOffset(list, "row", -120, reading)).toBe(-160);
  });

  it("keeps the view offset at the width the row was read at, wherever the paragraph is", () => {
    const { list } = laidOut(38, 400);

    expect(readingViewOffset(list, "row", -120, reading)).toBe(-120);
  });

  it("keeps the view offset while the saved row is not rendered", () => {
    const { list } = laidOut(38, 300);

    expect(
      readingViewOffset(list, "unrendered", -120, {
        ...reading,
        key: "unrendered",
      }),
    ).toBe(-120);
  });

  it("keeps the view offset of a row other than the reading's", () => {
    const { list } = laidOut(38, 300);

    expect(readingViewOffset(list, "other", -120, reading)).toBe(-120);
  });

  it("finds the saved paragraph by its text once the block draws another before it", () => {
    const { list, paragraph } = laidOut(38, 300);
    const added = document.createElement("p");
    added.textContent = "Added above";
    placeAt(added, 38, 300);
    paragraph.parentElement?.prepend(added);

    expect(readingViewOffset(list, "row", -120, reading)).toBe(-160);
  });

  it("keeps the view offset when no element in the block has the saved text", () => {
    const { list } = laidOut(38, 300);

    expect(
      readingViewOffset(list, "row", -120, {
        ...reading,
        headFingerprint: contentFingerprint("Gone"),
      }),
    ).toBe(-120);
  });

  /** The fields saved at anchor `key`, for a reading captured in "row" while
   *  it stood 12px above the viewport's top, its paragraph 48px below it. */
  function savedAt(layout: LaidOut, key: string) {
    const { node, list, paragraph } = layout;
    const row = { rowId: "row", segmentId: null, screenTop: -12 };
    return savedReaderAnchorFields({
      mode: "free-scrolling",
      row: null,
      list,
      node,
      key,
      capture: {
        generation: 1,
        reading: {
          row,
          element: paragraph,
          blockId: "paragraphs",
          head: "Same",
          occurrence: 1,
          offsetInRow: 60,
          screenOffset: 48,
          rowWidth: 400,
        },
        rows: [row],
      },
    });
  }

  it("only recognizes the final close position in the same unchanged stream and layout", () => {
    const layout = laidOut(38, 400);
    const saved = {
      mode: "free-scrolling" as const,
      anchorMessageId: "row",
      anchorIndex: 0,
      offset: -12,
      ...savedAt(layout, "row"),
    };
    const view = {
      ...emptyTranscriptWindow(),
      skeletonComplete: true,
      rowCount: 10,
    };
    const dock = { inset: 40, adjustment: 0, items: [] };
    rememberClosedReading(saved, view, layout.list, dock);
    const reopened = laidOut(38, 400);
    expect(showsClosedReading(saved, view, reopened.list, dock)).toBe(true);
    expect(showsClosedReading({ ...saved }, view, reopened.list, dock)).toBe(
      false,
    );
    for (const changed of [
      { screenStream: {} },
      { rowCount: 11 },
      { rowCount: 9 },
      { indexRevision: 1 },
      { records: { ...view.records, revision: 1 } },
      { invalidated: true },
      { skeletonComplete: false },
    ])
      expect(
        showsClosedReading(saved, { ...view, ...changed }, reopened.list, dock),
      ).toBe(false);
    expect(
      showsClosedReading(saved, view, reopened.list, { ...dock, inset: 60 }),
    ).toBe(false);
    expect(showsClosedReading(saved, view, laidOut(38, 300).list, dock)).toBe(
      false,
    );
    expect(showsClosedReading(saved, view, laidOut(18, 400).list, dock)).toBe(
      false,
    );
    placeAt(reopened.paragraph, 118, 400);
    expect(showsClosedReading(saved, view, reopened.list, dock)).toBe(false);
  });

  function focusedClose() {
    const view = {
      ...windowOf({
        rowCount: 1,
        spans: [{ ...span(0, ["row"]), messages: [userMessage("row", 1000)] }],
        skeleton: [{ ...skeletonEntry("row"), role: "user" }],
        skeletonComplete: true,
        invalidated: false,
      }),
      screenStream: {},
      focused: { ruleVersion: 1 },
    };
    const model = { ...user("row", 1000), persistentMessageId: "row" };
    const item = {
      kind: "hydrated" as const,
      key: "row",
      ordinal: 0,
      model,
      part: null,
    };
    const dock = { inset: 40, adjustment: 15, items: [item] };
    const layout = laidOut(38, 400);
    const { node, paragraph } = layout;
    vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 50, 400, 250),
    );
    const block = paragraph.parentElement;
    if (!block) throw new Error("Missing paragraph block");
    block.dataset.rowKey = "row";
    block.dataset.followStamp = renderedRowStamp(model);
    const list = makeUnimplementedListRef(node, () => ({
      ...layout.list.getState(),
      data: dock.items,
      positionAtIndex: (i) => (i === 0 ? 0 : undefined),
      sizeAtIndex: () => 300,
    }));
    const saved = {
      mode: "free-scrolling" as const,
      anchorMessageId: "row",
      anchorIndex: 0,
      offset: -12,
      ...savedAt(layout, "row"),
    };
    node.scrollTop = 27;
    rememberClosedReading(saved, view, list, dock);
    expect(showsClosedReading(saved, view, list, dock)).toBe(true);
    return { saved, view, list, dock, node };
  }

  it("uses normal positioning while a visible image has no reserved size", () => {
    const { saved, view, list, dock } = focusedClose();
    const row: unknown = list.getState().elementAtIndex(0);
    if (!(row instanceof HTMLElement)) throw new Error("Missing row");
    const loading = document.createElement("span");
    loading.dataset.chatImageUnreserved = "";
    row.append(loading);
    expect(showsClosedReading(saved, view, list, dock)).toBe(false);
    const image = document.createElement("img");
    vi.spyOn(image, "complete", "get").mockReturnValue(false);
    loading.replaceWith(image);
    expect(showsClosedReading(saved, view, list, dock)).toBe(false);
    image.width = 20;
    image.height = 20;
    expect(showsClosedReading(saved, view, list, dock)).toBe(true);
  });

  it("waits when the DOM landed but the list still owes a correction", () => {
    const { saved, view, list, dock, node } = focusedClose();
    node.scrollTop -= 30;
    expect(showsClosedReading(saved, view, list, dock)).toBe(false);
  });

  it("checks the absolute target even when each relative difference is one pixel", () => {
    const { saved, view, list, dock, node } = focusedClose();
    node.scrollTop = 26;
    rememberClosedReading(saved, view, list, dock);
    node.scrollTop = 25;
    const row: unknown = list.getState().elementAtIndex(0);
    if (!(row instanceof HTMLElement)) throw new Error("Missing row");
    placeAt(row, 39, 400);
    for (const p of row.querySelectorAll("p"))
      placeAt(p, p.getBoundingClientRect().top + 1, 400);
    expect(showsClosedReading(saved, view, list, dock)).toBe(false);
  });

  it("waits for a same-height streamed replacement even at equal ledger revision", () => {
    const { saved, view, list, dock } = focusedClose();
    const changed = streamWindowMessage(
      view,
      "row",
      (message) => {
        if (message.role !== "user" || message.message.kind !== "user")
          throw new Error("Expected the saved question");
        return {
          ...message,
          message: {
            ...message.message,
            content: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "no" }] },
              ],
            },
          },
        };
      },
      null,
    ).window;
    expect(changed.records.revision).toBe(view.records.revision);
    expect(showsClosedReading(saved, changed, list, dock)).toBe(false);
  });

  it("ignores an offscreen revision but waits for changed context or a placeholder", () => {
    const { saved, view, list, dock, node } = focusedClose();
    const older = { ...view, records: { ...view.records, revision: 1 } };
    expect(showsClosedReading(saved, older, list, dock)).toBe(true);
    expect(
      showsClosedReading(
        saved,
        { ...view, skeleton: [...view.skeleton] },
        list,
        dock,
      ),
    ).toBe(false);
    expect(
      showsClosedReading(saved, { ...view, focused: null }, list, dock),
    ).toBe(false);
    const context = {
      ...view,
      spans: [
        {
          ...view.spans[0],
          rowContext: { row: { profileWalkUnprovable: true } },
        },
      ],
    };
    expect(showsClosedReading(saved, context, list, dock)).toBe(false);
    const placeholder = document.createElement("div");
    placeholder.dataset.testid = "chat-transcript-placeholder-row";
    placeAt(placeholder, 200, 400);
    node.append(placeholder);
    expect(showsClosedReading(saved, older, list, dock)).toBe(false);
  });

  it("saves the reading while the paragraph stands where it was captured", () => {
    expect(savedAt(laidOut(38, 400), "row")).toEqual({
      readerAnchorReading: { ...reading, offsetInRow: 60 },
    });
  });

  it("saves the paragraph's place in a row a reflow moved to hold it still", () => {
    const layout = laidOut(18, 300);
    placeAt(layout.paragraph, 98, 300);

    expect(savedAt(layout, "row")).toEqual({
      readerAnchorReading: { ...reading, offsetInRow: 80, rowWidth: 300 },
    });
  });

  it("saves no reading once the paragraph has moved more than 1px since the capture", () => {
    expect(savedAt(laidOut(40, 400), "row")).toEqual({});
  });

  it("saves no reading when it was captured in a row other than the anchor's", () => {
    expect(
      savedAt(laidOut(38, 400), "other").readerAnchorReading,
    ).toBeUndefined();
  });
});

describe("Courier message body inset replay", () => {
  type CourierRowKind =
    | "bubble-box"
    | "bubble-group"
    | "exchange-line"
    | "documents-line"
    | "skill-line"
    | "plain";

  interface CourierRowSpec {
    readonly key: string;
    readonly kind: CourierRowKind;
    readonly rowTop: number;
    readonly rowHeight: number;
    readonly bodyTop: number;
    readonly bodyHeight: number;
    readonly nonLineSibling: boolean;
  }

  const BODY_MARKER: Readonly<
    Record<Exclude<CourierRowKind, "plain">, readonly [string, string]>
  > = {
    "bubble-box": ["data-courier-bubble-box", ""],
    "bubble-group": ["data-courier-bubble-group", ""],
    "exchange-line": ["data-courier-exchange-line", "received"],
    "documents-line": ["data-courier-documents-line", ""],
    "skill-line": ["data-courier-skill-line", ""],
  };

  const WITH_HEADING: CourierRowSpec = {
    key: "row",
    kind: "bubble-box",
    rowTop: -44,
    rowHeight: 120,
    bodyTop: -2,
    bodyHeight: 78,
    nonLineSibling: false,
  };
  const WITHOUT_HEADING: CourierRowSpec = {
    ...WITH_HEADING,
    rowHeight: 78,
    bodyTop: -44,
  };
  const CAPTURE_BASE = {
    courierSkin: true,
    mode: "free-scrolling" as const,
    key: "row",
    outerOffset: -44,
  };

  function placeRect(element: Element, top: number, height: number): void {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, top, 400, height),
    );
  }

  function courierList(spec: CourierRowSpec): LegendListRef {
    const node = document.createElement("div");
    const row = document.createElement("div");
    if (spec.kind !== "plain") {
      const courierBox = document.createElement("div");
      courierBox.setAttribute("data-courier-row-box", "");
      const body = document.createElement("div");
      const [attr, value] = BODY_MARKER[spec.kind];
      body.setAttribute(attr, value);
      placeRect(body, spec.bodyTop, spec.bodyHeight);
      if (
        spec.kind === "exchange-line" ||
        spec.kind === "documents-line" ||
        spec.kind === "skill-line"
      ) {
        const inner = document.createElement("div");
        inner.setAttribute("data-row-key", spec.key);
        if (spec.bodyTop > spec.rowTop) {
          const day = document.createElement("span");
          day.setAttribute("data-legend-list-anchor-skip", "");
          day.textContent = "Jan 1, 1970";
          inner.append(day);
        }
        inner.append(body);
        if (spec.nonLineSibling) {
          inner.append(document.createElement("div"));
        }
        courierBox.append(inner);
      } else {
        courierBox.append(body);
      }
      row.append(courierBox);
    }
    placeRect(row, spec.rowTop, spec.rowHeight);
    return makeUnimplementedListRef(node, () =>
      makeFakeListState({
        rowTops: new Map([[spec.key, 0]]),
        contentLength: 0,
        rowElements: new Map([[spec.key, row]]),
        renderedEnd: null,
        rowSizes: new Map(),
      }),
    );
  }

  it("captures the body inset only while free-scrolling a measurable Courier row", () => {
    const withHeading = courierList(WITH_HEADING);
    const bubbleGroup = courierList({
      ...WITH_HEADING,
      kind: "bubble-group",
      bodyTop: 20,
    });

    expect(
      captureCourierAnchorBodyInset({ ...CAPTURE_BASE, list: withHeading }),
    ).toEqual({ key: "row", outerOffset: -44, insetPx: 42 });
    expect(
      captureCourierAnchorBodyInset({ ...CAPTURE_BASE, list: bubbleGroup }),
    ).toEqual({ key: "row", outerOffset: -44, insetPx: 64 });
    for (const kind of [
      "exchange-line",
      "documents-line",
      "skill-line",
    ] as const) {
      expect(
        captureCourierAnchorBodyInset({
          ...CAPTURE_BASE,
          list: courierList({ ...WITH_HEADING, kind }),
        }),
      ).toEqual({ key: "row", outerOffset: -44, insetPx: 42 });
    }
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        list: courierList({
          ...WITH_HEADING,
          kind: "exchange-line",
          nonLineSibling: true,
        }),
      }),
    ).toBeNull();
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        courierSkin: false,
        list: withHeading,
      }),
    ).toBeNull();
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        mode: "following-end",
        list: withHeading,
      }),
    ).toBeNull();
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        list: courierList({ ...WITH_HEADING, kind: "plain" }),
      }),
    ).toBeNull();
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        list: courierList({ ...WITH_HEADING, rowHeight: 0, bodyHeight: 0 }),
      }),
    ).toBeNull();
    expect(
      captureCourierAnchorBodyInset({
        ...CAPTURE_BASE,
        key: "missing",
        list: withHeading,
      }),
    ).toBeNull();
  });

  it("returns the saved body inset only on a collapsed hide matching both key and outerOffset", () => {
    const saved = { key: "row", outerOffset: -44, insetPx: 42 };

    expect(savedCourierBodyInsetFor(saved, "row", -44, true)).toBe(42);
    expect(savedCourierBodyInsetFor(saved, "row", -44, false)).toBeNull();
    expect(savedCourierBodyInsetFor(saved, "other", -44, true)).toBeNull();
    expect(savedCourierBodyInsetFor(saved, "row", -45, true)).toBeNull();
    expect(savedCourierBodyInsetFor(null, "row", -44, true)).toBeNull();
  });

  it("compensates collapsed replay for added or removed headings while leaving unchanged dividers and plain rows alone", () => {
    expect(
      courierReplayViewOffset(courierList(WITHOUT_HEADING), "row", -44, 42),
    ).toBe(-2);
    expect(
      courierReplayViewOffset(
        courierList({ ...WITHOUT_HEADING, kind: "exchange-line" }),
        "row",
        -44,
        42,
      ),
    ).toBe(-2);
    expect(
      courierReplayViewOffset(
        courierList({ ...WITH_HEADING, rowTop: -10, bodyTop: 32 }),
        "row",
        -10,
        0,
      ),
    ).toBe(-52);
    expect(
      courierReplayViewOffset(courierList(WITH_HEADING), "row", -44, 42),
    ).toBe(-44);
    expect(
      courierReplayViewOffset(
        courierList({ ...WITHOUT_HEADING, kind: "plain" }),
        "row",
        -44,
        42,
      ),
    ).toBe(-44);
    expect(
      courierReplayViewOffset(courierList(WITHOUT_HEADING), "row", -44, null),
    ).toBe(-44);
  });
});
