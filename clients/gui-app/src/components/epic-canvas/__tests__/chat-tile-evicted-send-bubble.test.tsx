import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { screen, waitFor } from "@testing-library/react";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type {
  RenderedMessagesDisplayContext,
  RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { SAVED_CREATOR_USER_ID } from "./chat-tile-evicted-send-mock-state";
import {
  CHAT_ARTIFACT,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  hydrates,
  mountOnThePool,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";

/** Every list of pending rows the renderer was handed, in order. */
const rendererInputs = vi.hoisted(
  (): Array<readonly PendingUserMessage[]> => [],
);
vi.mock("@/stores/chats/rendered-messages", async (importActual) => {
  const actual =
    await importActual<typeof import("@/stores/chats/rendered-messages")>();
  return {
    ...actual,
    useRenderedMessages: (
      input: RenderedMessagesInput,
      displayContext: RenderedMessagesDisplayContext,
    ): ReadonlyArray<ChatMessage> => {
      rendererInputs.push(input.pendingUserMessages);
      return actual.useRenderedMessages(input, displayContext);
    },
  };
});

beforeAll(settleEvictedSendHostTier);
beforeEach(() => {
  resetEvictedSendFixture();
  rendererInputs.length = 0;
});
afterEach(teardownEvictedSendFixture);

/**
 * The parked send's bubble, in the bubble view (a bot's conversation). jsdom
 * does not draw a row the end-aligned conversation list gains after mount,
 * so this reads what the tile hands the renderer (`useRenderedMessages`);
 * `browser-tests/chat-send-courier-pending.spec.ts` draws the same row,
 * built and handed on by the same code, in Chrome. The other parked-send
 * files read the Detailed view for their delivery and sign-in assertions.
 */
describe("a message parked for a chat its host dropped the records of, in the bubble view", () => {
  it("is handed to the renderer as the sender's pending row before the host answers", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    expect(screen.getAllByTestId("courier-bubble-line")).not.toHaveLength(0);
    putInComposer(FIRST_TEXT);

    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });

    // Not answered yet, nothing sent: the row is the parked message's own.
    const handed = rendererInputs.at(-1) ?? [];
    expect(handed).toHaveLength(1);
    expect(textInContent(handed[0].content)).toBe(FIRST_TEXT);
    expect(handed[0].sender).toEqual({
      type: "user",
      userId: SAVED_CREATOR_USER_ID,
    });
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
  });
});
