import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type {
  OrdinalRange,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  sceneIdentity,
  scrollAwayFromEnd,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

function buildWindowAndMessages(input: {
  readonly rowCount: number;
  readonly loadedRanges: readonly (readonly [number, number])[];
}): {
  readonly window: TranscriptWindow;
  readonly messages: readonly ChatMessage[];
} {
  const { rowCount, loadedRanges } = input;
  const skeleton = Array.from({ length: rowCount }, (_, ordinal) => ({
    ...skeletonEntry(`message-${String(ordinal)}`),
    role: "user" as const,
    createdAt: 1000 + ordinal * 10,
    preview: `Message ${String(ordinal)}`,
  }));
  const messages: ChatMessage[] = [];
  const spans = loadedRanges.map(([fromOrdinal, toOrdinal]) => {
    const rowIds: string[] = [];
    for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
      const id = `message-${String(ordinal)}`;
      rowIds.push(id);
      messages.push(
        userRow(ordinal, `Message ${String(ordinal)}`, 1000 + ordinal * 10),
      );
    }
    return span(fromOrdinal, rowIds);
  });
  const window = windowOf({
    rowCount,
    spans,
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  });
  return { window, messages };
}

function rangeIncludes(range: OrdinalRange | null, ordinal: number): boolean {
  return (
    range !== null && range.fromOrdinal <= ordinal && range.toOrdinal > ordinal
  );
}

describe("ChatMessages bots view ready-stretch rendering", () => {
  it("draws zero placeholders, shows the top loading edge, and demands the cut ordinal in the bots view while Detailed view still draws the placeholder", async () => {
    const { window, messages } = buildWindowAndMessages({
      rowCount: 30,
      loadedRanges: [
        [0, 5],
        [6, 30],
      ],
    });
    const reported: (OrdinalRange | null)[] = [];
    mount({
      ...scene(null, messages),
      courierSkin: true,
      transcriptWindow: window,
      onVisibleOrdinalRangeChange: (range) => {
        reported.push(range);
      },
    });
    await settle();
    await scrollAwayFromEnd();
    await settle();

    expect(
      document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      ).length,
    ).toBe(0);
    expect(
      screen
        .getByTestId("chat-transcript-edge-above")
        .getAttribute("data-state"),
    ).toBe("loading");
    expect(reported.some((range) => rangeIncludes(range, 5))).toBe(true);

    cleanup();
    cleanUpOldHistoryEnvironment();
    installOldHistoryEnvironment();

    mount({
      ...scene(null, messages),
      courierSkin: false,
      transcriptWindow: window,
    });
    await settle();
    await scrollAwayFromEnd();
    await settle();

    expect(
      document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      ).length,
    ).toBeGreaterThan(0);
  });

  it("draws zero placeholders and demands ordinal 19 when the middle span of a 60-row chat is evicted", async () => {
    const { window, messages } = buildWindowAndMessages({
      rowCount: 60,
      loadedRanges: [
        [0, 10],
        [20, 60],
      ],
    });
    const reported: (OrdinalRange | null)[] = [];
    mount({
      ...scene(null, messages),
      courierSkin: true,
      transcriptWindow: window,
      onVisibleOrdinalRangeChange: (range) => {
        reported.push(range);
      },
    });
    await settle();
    await scrollAwayFromEnd();
    await settle();

    expect(
      document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      ).length,
    ).toBe(0);
    expect(
      screen
        .getByTestId("chat-transcript-edge-above")
        .getAttribute("data-state"),
    ).toBe("loading");
    expect(reported.some((range) => rangeIncludes(range, 19))).toBe(true);
  });

  it("jumps to the latest message and follows when End is pressed from an older stretch", async () => {
    const initial = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 35],
        [70, 100],
      ],
    });
    const view = mount({
      ...scene(null, initial.messages),
      courierSkin: true,
      transcriptWindow: initial.window,
    });
    await settle();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-16",
        blockId: null,
        requestId: 1,
      },
    });
    await settle();
    view.update({ scrollRequest: null });

    const trimmed = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 28],
        [70, 100],
      ],
    });
    view.update({
      messages: trimmed.messages,
      transcriptWindow: trimmed.window,
    });
    await settle();
    expect(rowOf("message-16")).not.toBeNull();
    expect(rowOf("message-99")).toBeNull();

    const scroller = screen.getByTestId("chat-messages-scroll");
    act(() => {
      scroller.focus();
      fireEvent.keyDown(scroller, { key: "End" });
    });
    await settle();

    expect(rowOf("message-99")).not.toBeNull();
    expect(scroller.dataset.scrollMode).toBe("following-end");
  });

  it("waits on a partial index instead of showing a saved fallback until the primary is indexed and served", async () => {
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "message-54",
      anchorIndex: 54,
      offset: 0,
      readerAnchorFallbacks: [{ key: "message-4", offset: 0 }],
    });
    const base = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 20],
        [80, 100],
      ],
    });
    const partialWindow: TranscriptWindow = {
      ...base.window,
      skeleton: base.window.skeleton.map((entry, ordinal) =>
        ordinal < 20 ? entry : undefined,
      ),
      skeletonComplete: false,
    };
    const view = mount({
      ...scene(null, base.messages),
      courierSkin: true,
      transcriptWindow: partialWindow,
    });
    await settle();

    expect(
      screen
        .getByTestId("chat-transcript-edge-above")
        .getAttribute("data-state"),
    ).toBe("loading");
    expect(rowOf("message-4")).toBeNull();
    expect(rowOf("message-19")).toBeNull();

    view.update({ transcriptWindow: base.window });
    await settle();
    expect(
      screen
        .getByTestId("chat-transcript-edge-above")
        .getAttribute("data-state"),
    ).toBe("loading");
    expect(rowOf("message-4")).toBeNull();

    const served = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 20],
        [44, 67],
        [80, 100],
      ],
    });
    view.update({
      messages: served.messages,
      transcriptWindow: served.window,
    });
    await settle();

    expect(rowOf("message-54")).not.toBeNull();
  });

  it("lands on the saved fallback stretch when the primary row is declared unavailable", async () => {
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "message-54",
      anchorIndex: 54,
      offset: 0,
      readerAnchorFallbacks: [{ key: "message-4", offset: 0 }],
    });
    const base = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 20],
        [80, 100],
      ],
    });
    const unavailableWindow: TranscriptWindow = {
      ...base.window,
      unavailableRowOrdinals: [54],
      unavailableRowIds: ["message-54"],
    };
    mount({
      ...scene(null, base.messages),
      courierSkin: true,
      transcriptWindow: unavailableWindow,
    });
    await settle();

    expect(rowOf("message-4")).not.toBeNull();
    expect(rowOf("message-99")).toBeNull();
  });

  it("reports no viewport range while hidden after a distant tail update, then republishes on reveal", async () => {
    const initial = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 35],
        [70, 100],
      ],
    });
    const reported: (OrdinalRange | null)[] = [];
    const view = mount({
      ...scene(null, initial.messages),
      courierSkin: true,
      transcriptWindow: initial.window,
      onVisibleOrdinalRangeChange: (range) => {
        reported.push(range);
      },
    });
    await settle();

    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-16",
        blockId: null,
        requestId: 2,
      },
    });
    await settle();
    view.update({ scrollRequest: null });
    await settle();

    view.update({ visible: false });
    await settle();
    reported.length = 0;

    const updatedTail = buildWindowAndMessages({
      rowCount: 100,
      loadedRanges: [
        [0, 35],
        [69, 100],
      ],
    });
    view.update({
      messages: updatedTail.messages,
      transcriptWindow: updatedTail.window,
    });
    await settle();
    expect(reported).toEqual([]);

    view.update({ visible: true });
    await settle();
    expect(reported.length).toBeGreaterThan(0);
  });
});
