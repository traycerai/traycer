import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// What opens a chat with no stated kind as a conversation, beyond the basic
// split of `use-is-courier-chat.test.tsx`: only a stated kind or thread
// origin, this window's own creation, or a team computer's keeping, never the
// chat's position, its host, or the host's migration answer.

const EPIC_ID = "epic-courier-kindless";
const HOST = "host-a";
const CHAT = "chat-1";
const BOT = "bot-1";

afterEach(() => {
  cleanup();
  forgetChatCreatedHere(CHAT);
  coolAllEpics();
});

function Probe(): string {
  return useIsCourierChat(CHAT) ? "conversation" : "classic";
}

function warm(chats: ReadonlyArray<ChatProjection>) {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return handle;
}

/** The view the chat opens in beside a labelled bot of the task. */
function viewOf(chat: Partial<ChatProjection>): string | null {
  const handle = warm([
    chatProjection(BOT, { hostId: HOST, chatKind: "bot" }),
    chatProjection(CHAT, { hostId: HOST, ...chat }),
  ]);
  const { container } = render(
    <EpicSessionContext value={handle}>
      <Probe />
    </EpicSessionContext>,
  );
  return container.textContent;
}

describe("a chat with no stated kind", () => {
  it("opens in the classic view whether it is listed under a bot or on its own", () => {
    expect(viewOf({ parentId: null })).toBe("classic");
    cleanup();
    coolAllEpics();
    expect(viewOf({ parentId: BOT })).toBe("classic");
  });

  it("opens in the classic view on another computer than the task's own", () => {
    expect(viewOf({ hostId: "host-b" })).toBe("classic");
  });

  it("opens as a conversation when its row states a thread origin, with no kind", () => {
    expect(viewOf({ parentId: BOT, threadOf: BOT })).toBe("conversation");
  });

  it("opens as a conversation when a team computer owns it on another computer, as it did before", () => {
    expect(viewOf({ userId: "env_team", hostId: "host-b" })).toBe(
      "conversation",
    );
  });

  it("opens as a conversation when its row states a thread kind, on another computer too", () => {
    expect(viewOf({ chatKind: "thread", hostId: "host-b" })).toBe(
      "conversation",
    );
  });

  it("changes view as its own host states its kind, and as this window stops owning it", () => {
    const handle = warm([
      chatProjection(BOT, { hostId: HOST, chatKind: "bot" }),
      chatProjection(CHAT, { hostId: HOST }),
    ]);
    const { container } = render(
      <EpicSessionContext value={handle}>
        <Probe />
      </EpicSessionContext>,
    );
    expect(container.textContent).toBe("classic");

    act(() => {
      noteChatCreatedHere(CHAT);
    });
    expect(container.textContent).toBe("conversation");

    act(() => {
      forgetChatCreatedHere(CHAT);
    });
    expect(container.textContent).toBe("classic");

    const { chats } = handle.store.getState();
    act(() => {
      handle.store.setState({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            [CHAT]: { ...chats.byId[CHAT], chatKind: "bot" },
          },
        },
      });
    });
    expect(container.textContent).toBe("conversation");
  });
});
