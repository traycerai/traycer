import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  CUT_AT,
  HOST,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
  sceneIdentity,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { advanceLegendListTime } from "./legend-list-test-environment";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));

// The rows' own drawing is not the claim here, and the windowed line's rows
// need a host connection the real ones read.
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(props: {
    message: ChatMessage;
  }): ReactElement {
    return <div data-testid={`mock-message-${props.message.id}`} />;
  },
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/**
 * An old chat long enough to scroll: twenty old rows, then her first message
 * since (`message-20`, the cut) and ten bubble rows after it.
 */
const OLD_COUNT = 20;
const HER_ROW = `message-${String(OLD_COUNT)}`;
const FOLDED_AT_HER_ROW: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_ROW,
  at: CUT_AT,
};

function transcript(): readonly ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let index = 0; index < OLD_COUNT; index += 1) {
    rows.push(
      index % 2 === 0
        ? userRow(index, `Old question ${String(index)}`, 100 + index)
        : proseRow(index, `Old answer ${String(index)}`, 100 + index, false),
    );
  }
  rows.push(userRow(OLD_COUNT, "Her first message since", CUT_AT));
  for (let index = OLD_COUNT + 1; index < OLD_COUNT + 11; index += 1) {
    rows.push(
      index % 2 === 0
        ? userRow(index, `New question ${String(index)}`, CUT_AT + index)
        : bubbleRow(index, `New reply ${String(index)}`, CUT_AT + index, false),
    );
  }
  return rows;
}

const ROWS = transcript();

/** The windowed line with the skeleton complete: the old rows are named, not held. */
function windowedWithOldRowsCold(): TranscriptWindow {
  return windowOf({
    rowCount: ROWS.length,
    spans: [
      span(
        OLD_COUNT,
        ROWS.slice(OLD_COUNT).map((row) => row.id),
      ),
    ],
    skeleton: ROWS.map((row) => ({
      ...skeletonEntry(row.id),
      createdAt: row.createdAt,
    })),
    skeletonComplete: true,
    invalidated: false,
  });
}

function savePositionOn(
  messageId: string,
  index: number,
  hostId: string | null,
): void {
  saveChatTabState({
    identity: sceneIdentity(hostId),
    mode: "free-scrolling",
    anchorMessageId: messageId,
    anchorIndex: index,
    offset: -12,
  });
}

function scroller(): HTMLElement {
  return screen.getByTestId("chat-messages-scroll");
}

async function letTheRestoreRun(): Promise<void> {
  await settle();
  await settle();
  await act(async () => {
    await advanceLegendListTime(1_500);
  });
}

describe("reopening an old chat whose saved place is in the closed fold", () => {
  it("sets the reader down on the fold, not at the end, on a windowed transcript with a complete skeleton", async () => {
    savePositionOn("message-12", 12, null);

    mount({
      ...scene(FOLDED_AT_HER_ROW, ROWS.slice(OLD_COUNT)),
      transcriptWindow: windowedWithOldRowsCold(),
    });
    await letTheRestoreRun();

    expect(foldToggle().getAttribute("data-state")).toBe("closed");
    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);
  });

  it("stops waiting for the row on the legacy line, so opening the fold afterwards does not jump to it", async () => {
    savePositionOn("message-12", 12, HOST);

    mount(scene(FOLDED_AT_HER_ROW, ROWS));
    await letTheRestoreRun();
    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);

    fireEvent.click(foldToggle());
    await letTheRestoreRun();

    expect(foldToggle().getAttribute("data-state")).toBe("open");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);
  });

  it("still restores a saved place below the cut to its row", async () => {
    savePositionOn("message-25", 6, HOST);

    mount(scene(FOLDED_AT_HER_ROW, ROWS));
    await letTheRestoreRun();

    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeGreaterThan(400);
  });

  it("still restores a saved place below the cut to its row on the windowed line", async () => {
    savePositionOn("message-25", 6, null);

    mount({
      ...scene(FOLDED_AT_HER_ROW, ROWS.slice(OLD_COUNT)),
      transcriptWindow: windowedWithOldRowsCold(),
    });
    await letTheRestoreRun();

    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeGreaterThan(400);
  });
});
