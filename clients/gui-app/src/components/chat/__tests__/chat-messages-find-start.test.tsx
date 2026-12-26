import type * as LegendListModule from "@legendapp/list/react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import type { ThreadOpening } from "@/components/courier/use-thread-opening";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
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
  sceneIdentity,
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

// Which rows the list is given is otherwise out of sight: it draws only some.
let listData: readonly unknown[] = [];
vi.mock("@legendapp/list/react", async (importOriginal) => {
  const actual = await importOriginal<typeof LegendListModule>();
  const RecordingLegendList: typeof actual.LegendList = (props) => {
    listData = props.data ?? [];
    return <actual.LegendList {...props} />;
  };
  return { ...actual, LegendList: RecordingLegendList };
});

function listRowKeys(): unknown[] {
  return listData.map((row) =>
    typeof row === "object" && row !== null && "key" in row ? row.key : null,
  );
}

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

  it("is the first loaded match for a reader whose part of a long chat has none loaded", async () => {
    const loaded = [
      userRow(37, "kiwi", 100),
      userRow(38, "kiwi", 200),
      userRow(39, "kiwi", 300),
    ];
    const rowCount = 40;
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "message-5",
      anchorIndex: 5,
      offset: 0,
    });
    const { adapter } = mountWithFind({
      ...scene(null, loaded),
      // Small enough that the list holds only part of the chat.
      heightCap: 1_500,
      transcriptWindow: windowOf({
        rowCount,
        spans: [
          span(
            37,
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
    await settle();
    expect(listRowKeys()).toContain("message-5");
    for (const row of loaded) {
      expect(listRowKeys()).not.toContain(row.id);
    }

    await search(adapter(), "kiwi");

    expect(adapter().getSnapshot()).toMatchObject({ current: 1, total: 3 });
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
