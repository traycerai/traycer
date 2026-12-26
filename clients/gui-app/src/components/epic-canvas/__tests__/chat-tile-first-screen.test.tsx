/**
 * What the chat tile draws between a chat's snapshot and the rows of its first
 * screen: a Focused view keeps its loading state until they are loaded.
 */
import {
  NEWEST,
  SAVED,
  rowId,
  botChat,
  openOnNewestRow,
  loadingState,
  listRows,
  rowsOnScreen,
  placeholdersOnScreen,
  answerWhileLoading,
  answerAll,
} from "./chat-tile-first-screen-harness";
import { describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  mountedRow,
  skeletonOf,
  type PagedChat,
} from "./chat-tile-focused-jump-scene";
import { publishChats } from "./chat-tile-old-history-harness";
import {
  agentMessage,
  SIBLING,
} from "@/components/courier/__tests__/support/focused-turn-fixtures";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";

describe("a bot's chat opening with only its newest row", () => {
  it("shows the loading state until the first screen is loaded, then the list with no placeholder", async () => {
    const chat = botChat(true);
    const stream = await openOnNewestRow(chat);

    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);

    const answered = answerWhileLoading(stream, chat);

    expect(placeholdersOnScreen()).toBe(0);
    await settleLegendList();

    expect(answered).toContain(NEWEST - 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(NEWEST - 1), rowId(NEWEST)]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("asks from a saved place and shows the loading state until those rows are loaded", async () => {
    const place = {
      tileInstanceId: `courier:${CHAT_ARTIFACT.instanceId}`,
      epicId: EPIC_ID,
      chatId: `courier:${CHAT_ARTIFACT.id}`,
      hostId: CHAT_ARTIFACT.hostId,
    };
    saveChatTabState({
      identity: place,
      mode: "free-scrolling",
      anchorMessageId: rowId(SAVED),
      anchorRowKey: rowId(SAVED),
      anchorIndex: SAVED,
      offset: 0,
    });
    const chat = botChat(true);
    const stream = await openOnNewestRow(chat);

    expect(loadingState()).not.toBeNull();
    expect(stream.rangeRequests[0]?.fromOrdinal).toBe(SAVED);

    const answered = answerWhileLoading(stream, chat);

    expect(answered).toContain(SAVED + 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(SAVED), rowId(SAVED + 1)]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("waits for visible bodies in Detailed and opens with no placeholders", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);

    const chat = botChat(false);
    const stream = await openOnNewestRow(chat);
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
    expect(answerWhileLoading(stream, chat)).toContain(NEWEST - 1);
    await settleLegendList();
    expect(placeholdersOnScreen()).toBe(0);
    expect(loadingState()).toBeNull();
    expect(mountedRow(rowId(NEWEST))).not.toBeNull();
  });
});

describe("a reader who left off at another bot's message", () => {
  const FROM_SIBLING = 5;

  it.each([
    { what: "with no other row noted", noted: [] },
    { what: "with the rows below noted", noted: [6, 7, 8] },
  ])("opens there with that row loaded: $what", async ({ noted }) => {
    saveChatTabState({
      identity: {
        tileInstanceId: `courier:${CHAT_ARTIFACT.instanceId}`,
        epicId: EPIC_ID,
        chatId: `courier:${CHAT_ARTIFACT.id}`,
        hostId: CHAT_ARTIFACT.hostId,
      },
      mode: "free-scrolling",
      anchorMessageId: rowId(FROM_SIBLING),
      anchorRowKey: rowId(FROM_SIBLING),
      anchorIndex: FROM_SIBLING,
      offset: 0,
      ...(noted.length === 0
        ? {}
        : {
            readerAnchorFallbacks: noted.map((ordinal, at) => ({
              key: rowId(ordinal),
              offset: (at + 1) * 90,
            })),
          }),
    });
    const plain = botChat(true);
    const messages = plain.messages.map((message, at) =>
      at === FROM_SIBLING
        ? agentMessage(rowId(at), SIBLING, "From the sibling", 100 + at)
        : message,
    );
    const chat: PagedChat = {
      ...plain,
      messages,
      skeleton: skeletonOf(messages).map((entry) => ({
        ...entry,
        focusedClass: "drawn" as const,
      })),
    };
    const stream = await openOnNewestRow(chat);
    // The sibling is a bot of the task too, so the view draws its message.
    publishChats(
      [
        { oldHistory: { version: 1, state: "new" } },
        { chatId: SIBLING, title: "Sibling" },
      ],
      3,
    );

    const answered = answerWhileLoading(stream, chat);
    expect(answered).toContain(FROM_SIBLING);
    expect(rowsOnScreen()).toContain(rowId(FROM_SIBLING));
    await answerAll(stream, chat);
    expect(rowsOnScreen()).toContain(rowId(FROM_SIBLING));
    expect(mountedRow(rowId(FROM_SIBLING))?.getBoundingClientRect().top).toBe(
      0,
    );
  });
});
