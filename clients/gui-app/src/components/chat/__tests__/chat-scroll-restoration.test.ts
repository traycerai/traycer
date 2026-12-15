import { describe, expect, it } from "vitest";
import {
  captureChatFreeScrollingOffset,
  isOpeningOrdinalProjectedOut,
  openingChatPosition,
  resolveChatTimelineIsAtEnd,
  saveOpeningChatPosition,
  type ChatFreeScrollingMeasurementSource,
} from "@/components/chat/chat-scroll-restoration";
import type { OpenViewPage } from "@traycer/protocol/host/open-view";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

type PreviewChatRow = Extract<
  OpenViewPage["content"],
  { kind: "chat" }
>["rows"][number];

describe("resolveChatTimelineIsAtEnd", () => {
  it("uses only the strict live-edge signal", () => {
    expect(
      resolveChatTimelineIsAtEnd({ isNearEnd: true, isAtEnd: false }),
    ).toBe(false);
    expect(
      resolveChatTimelineIsAtEnd({ isNearEnd: false, isAtEnd: true }),
    ).toBe(true);
  });

  it("reads isAtEnd when proximity metadata is absent", () => {
    expect(resolveChatTimelineIsAtEnd({ isAtEnd: true })).toBe(true);
    expect(resolveChatTimelineIsAtEnd({ isAtEnd: false })).toBe(false);
  });

  it("returns undefined when state is undefined or both flags absent", () => {
    expect(resolveChatTimelineIsAtEnd(undefined)).toBeUndefined();
    expect(resolveChatTimelineIsAtEnd({})).toBeUndefined();
  });
});

describe("captureChatFreeScrollingOffset", () => {
  function listWith(
    position: number | undefined,
    scroll: number,
    topOffsetAdjustment: number | undefined,
  ): ChatFreeScrollingMeasurementSource {
    return {
      getState: () => ({
        positionAtIndex: (index: number) =>
          index === 0 ? position : undefined,
        scroll,
        topOffsetAdjustment,
      }),
    };
  }

  it("returns 0 when list is null or index is undefined", () => {
    expect(captureChatFreeScrollingOffset(null, 0)).toBe(0);
    expect(
      captureChatFreeScrollingOffset(listWith(100, 40, 0), undefined),
    ).toBe(0);
  });

  it("returns 0 when the row is unmeasured or non-finite", () => {
    expect(captureChatFreeScrollingOffset(listWith(undefined, 40, 0), 0)).toBe(
      0,
    );
    expect(captureChatFreeScrollingOffset(listWith(Number.NaN, 40, 0), 0)).toBe(
      0,
    );
  });

  it("captures position + topOffsetAdjustment - scroll (decision #18)", () => {
    // Content-relative position 500, header pad 40, DOM scroll 200 →
    // viewOffset that restores the same pixel is 340.
    expect(captureChatFreeScrollingOffset(listWith(500, 200, 40), 0)).toBe(
      500 + 40 - 200,
    );
  });

  it("treats a missing or non-finite topOffsetAdjustment as 0", () => {
    expect(
      captureChatFreeScrollingOffset(listWith(500, 2000, undefined), 0),
    ).toBe(500 - 2000);
    expect(
      captureChatFreeScrollingOffset(listWith(720, 360, Number.NaN), 0),
    ).toBe(720 - 360);
  });
});

describe("openingChatPosition", () => {
  const rows: readonly TranscriptListRow[] = [
    { kind: "hydrated", ordinal: 4, key: "row-four" } as TranscriptListRow,
    { kind: "hydrated", ordinal: 5, key: "row-five" } as TranscriptListRow,
  ];

  it("hands the exact opened occurrence and pixel offset to the live timeline", () => {
    expect(
      openingChatPosition({ ordinal: 5, offset: -18, follow: false }, rows),
    ).toEqual({
      mode: "free-scrolling",
      anchorIndex: 1,
      anchorMessageId: "row-five",
      anchorRowKey: "row-five",
      offset: -18,
    });
  });

  it("preserves end-follow intent and drops an occurrence absent from the live rows", () => {
    expect(
      openingChatPosition({ ordinal: 5, offset: 12, follow: true }, rows),
    ).toEqual({
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    });
    expect(
      openingChatPosition({ ordinal: 3, offset: 12, follow: false }, rows),
    ).toBeNull();
  });
});

describe("isOpeningOrdinalProjectedOut", () => {
  const skeleton = [
    skeletonEntry("m-0"),
    skeletonEntry("m-1"),
    skeletonEntry("m-2"),
  ];
  const hydratedRows: readonly TranscriptListRow[] = [
    { kind: "hydrated", ordinal: 0, key: "m-0" } as TranscriptListRow,
    { kind: "hydrated", ordinal: 2, key: "m-2" } as TranscriptListRow,
  ];
  const settledWindow = windowOf({
    rowCount: 3,
    skeleton,
    spans: [span(0, ["m-0", "m-1", "m-2"])],
    skeletonComplete: true,
    invalidated: false,
  });

  it("returns true only when the settled window covers an ordinal omitted from projected rows", () => {
    expect(isOpeningOrdinalProjectedOut(1, hydratedRows, settledWindow)).toBe(
      true,
    );
    expect(isOpeningOrdinalProjectedOut(2, hydratedRows, settledWindow)).toBe(
      false,
    );
  });

  it("returns false when the row is still a placeholder or the window is not settled/covering", () => {
    const withPlaceholder: readonly TranscriptListRow[] = [
      ...hydratedRows,
      { kind: "placeholder", ordinal: 1, key: "m-1" } as TranscriptListRow,
    ];
    expect(
      isOpeningOrdinalProjectedOut(1, withPlaceholder, settledWindow),
    ).toBe(false);
    expect(
      isOpeningOrdinalProjectedOut(
        1,
        hydratedRows,
        windowOf({
          rowCount: 3,
          skeleton,
          spans: [span(2, ["m-2"])],
          skeletonComplete: true,
          invalidated: false,
        }),
      ),
    ).toBe(false);
    expect(
      isOpeningOrdinalProjectedOut(
        1,
        hydratedRows,
        windowOf({
          rowCount: 3,
          skeleton,
          spans: [span(0, ["m-0", "m-1", "m-2"])],
          skeletonComplete: true,
          invalidated: true,
        }),
      ),
    ).toBe(false);
    expect(
      isOpeningOrdinalProjectedOut(1, hydratedRows, {
        ...settledWindow,
        unavailableRowOrdinals: [1],
      }),
    ).toBe(false);
    expect(isOpeningOrdinalProjectedOut(1, hydratedRows, null)).toBe(false);
  });
});

describe("saveOpeningChatPosition", () => {
  it.each([
    {
      locator: { kind: "block", id: "block-7" },
      openingLocator: { kind: "block", blockId: "block-7" },
    },
    {
      locator: { kind: "message", id: "message-8" },
      openingLocator: { kind: "message", messageId: "message-8" },
    },
    {
      locator: { kind: "event", id: "event-9" },
      openingLocator: { kind: "event", eventId: "event-9" },
    },
  ] as const)(
    "keeps the semantic $locator.kind anchor independent of orderKey",
    ({ locator, openingLocator }) => {
      const identity = {
        tileInstanceId: `opening-position-${locator.kind}`,
        epicId: "opening-position-epic",
        chatId: "opening-position-chat",
        hostId: "opening-position-host",
      };
      const row = {
        orderKey: "unstable-serving-order",
        rowId: "owner-row-1",
        locator,
        text: "preview row",
        truncated: false,
      } satisfies PreviewChatRow;

      saveOpeningChatPosition(identity, row, {
        follow: false,
        offset: -23,
        hostId: null,
        generation: "opening-position-generation",
      });
      expect(peekSavedChatTabState(identity)).toEqual({
        mode: "free-scrolling",
        anchorMessageId: "owner-row-1",
        anchorRowKey: "owner-row-1",
        anchorIndex: null,
        offset: -23,
        openingLocator,
        openingOccurrence: {
          hostId: null,
          target: {
            kind: "occurrence",
            generation: "opening-position-generation",
            orderKey: "unstable-serving-order",
            rowId: "owner-row-1",
          },
        },
      });

      saveOpeningChatPosition(identity, row, {
        follow: true,
        offset: 91,
        hostId: null,
        generation: "opening-position-generation",
      });
      expect(peekSavedChatTabState(identity)).toEqual({
        mode: "following-end",
        anchorMessageId: null,
        anchorRowKey: null,
        anchorIndex: null,
        offset: 0,
      });
    },
  );
});
