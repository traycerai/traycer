import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import type { ThreadOpening } from "@/components/courier/use-thread-opening";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mountWithFind,
  scene,
  scrollAwayFromEnd,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListFrames,
  setLegendListMessageRowHeightOverrides,
} from "./legend-list-test-environment";

/** Where a find starts, from what the reader sees in the real list. */

let threadOpening: ThreadOpening | null = null;
vi.mock("@/components/courier/use-thread-opening", () => ({
  useThreadOpening: (): ThreadOpening | null => threadOpening,
}));

// The rows' drawing is not the claim, and the windowed line's need a host.
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(): ReactElement {
    return <div />;
  },
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  threadOpening = null;
});

async function search(adapter: ChatFindAdapter, query: string): Promise<void> {
  act(() => {
    void adapter.search({ requestId: 1, query, matchCase: false });
  });
  await settle();
}

describe("where a find starts", () => {
  it("is the last loaded match for a reader below every loaded message", async () => {
    const loaded = [userRow(0, "kiwi", 100), userRow(1, "kiwi kiwi", 200)];
    const rowCount = 40;
    const { adapter } = mountWithFind({
      ...scene(null, loaded),
      transcriptWindow: windowOf({
        rowCount,
        spans: [
          span(
            0,
            loaded.map((row) => row.id),
          ),
        ],
        skeleton: Array.from({ length: rowCount }, (_unused, ordinal) =>
          skeletonEntry(`message-${String(ordinal)}`),
        ),
        skeletonComplete: true,
        invalidated: false,
      }),
    });
    // The chat opens at its end, among the rows it has not loaded.
    await settle();

    await search(adapter(), "kiwi");

    expect(adapter().getSnapshot()).toMatchObject({ current: 3, total: 3 });
  });

  // A thread's opening quote is counted first, above the first message.
  it.each([
    { where: "wholly in view", scrollTop: 0, current: 1 },
    { where: "partly past the top", scrollTop: 300, current: 2 },
  ])(
    "in a thread, with its first message $where, is match $current",
    async ({ scrollTop, current }) => {
      threadOpening = { title: "kiwi", message: null };
      const first = userRow(0, "kiwi", 100);
      setLegendListMessageRowHeightOverrides(new Map([[first.id, 2000]]));
      const { adapter } = mountWithFind(scene(null, [first]));
      await settle();
      await scrollAwayFromEnd();
      const scroller = screen.getByTestId("chat-messages-scroll");
      await act(async () => {
        scroller.scrollTop = scrollTop;
        fireEvent.scroll(scroller);
        await advanceLegendListFrames(1);
      });

      await search(adapter(), "kiwi");

      expect(adapter().getSnapshot()).toMatchObject({ current, total: 2 });
    },
  );
});
