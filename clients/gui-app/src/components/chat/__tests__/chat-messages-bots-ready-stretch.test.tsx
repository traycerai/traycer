import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  scene,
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
});
