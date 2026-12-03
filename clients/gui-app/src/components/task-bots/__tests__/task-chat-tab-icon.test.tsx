import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-tab-icon";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-tab-mark";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-tab-icon";
const OWNER_ID = "user-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { userId: OWNER_ID, ...overrides });
}

function renderIcon(
  chats: ReadonlyArray<ChatProjection>,
  tab: TaskChatTabIdentity,
): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  render(
    <TaskChatTabIcon
      tab={tab}
      fallback={<span data-testid="existing-icon" />}
    />,
    { wrapper: Session },
  );
}

function live(chatId: string): TaskChatTabIdentity {
  return { chatId, ownerUserId: null };
}

const BOT = chat("bot", { chatKind: "bot" });

describe("TaskChatTabIcon", () => {
  it("draws the thread mark for a stated thread", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      live("thread"),
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("draws a stated bot's own mascot", () => {
    renderIcon([BOT], live("bot"));
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws a stated bot's own mascot over a legacy threadOf", () => {
    renderIcon(
      [BOT, chat("bot-2", { chatKind: "bot", threadOf: "bot" })],
      live("bot-2"),
    );
    expect(screen.queryByTestId("bot-mascot-bot-2")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws the thread mark for a chat with no kind and a threadOf", () => {
    renderIcon([BOT, chat("legacy", { threadOf: "bot" })], live("legacy"));
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("keeps the existing icon for an agent", () => {
    renderIcon([BOT, chat("agent", { chatKind: "agent" })], live("agent"));
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
  });

  it("keeps the existing icon with no record, then draws the mark once the record loads", () => {
    renderIcon([BOT], live("late"));
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const late = chat("late", { chatKind: "thread", threadOf: "bot" });
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, late.id],
          byId: { ...state.chats.byId, [late.id]: late },
        },
      }));
    });
    expect(screen.queryByTestId("existing-icon")).toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("keeps the existing icon for a published tab whose owner is not the row's", () => {
    renderIcon([BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })], {
      chatId: "thread",
      ownerUserId: "user-2",
    });
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws the mark for the viewer's own published thread", () => {
    renderIcon([BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })], {
      chatId: "thread",
      ownerUserId: OWNER_ID,
    });
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("draws the mark for an archived thread and an orphan one", () => {
    renderIcon(
      [
        chat("archived", {
          chatKind: "thread",
          threadOf: "bot",
          archivedAt: 9,
        }),
        chat("orphan", { chatKind: "thread", threadOf: "gone-bot" }),
      ],
      live("archived"),
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
    cleanup();
    coolAllEpics();
    renderIcon(
      [chat("orphan", { chatKind: "thread", threadOf: "gone-bot" })],
      live("orphan"),
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });
});
