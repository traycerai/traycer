import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-mark";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-tab-icon";
const OWNER_ID = "user-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { userId: OWNER_ID, ...overrides });
}

const ARTIFACT: ArtifactProjection = {
  id: "art-1",
  kind: "spec",
  title: "Spec",
  folderName: "spec",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
};

function renderIcon(
  chats: ReadonlyArray<ChatProjection>,
  tab: TaskChatTabIdentity,
  options: { readonly lineage: boolean },
): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      artifacts: { allIds: [ARTIFACT.id], byId: { [ARTIFACT.id]: ARTIFACT } },
    });
  });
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
      lineage={options.lineage}
      worker={<span data-testid="worker-node" />}
      fallback={<span data-testid="existing-icon" />}
    />,
    { wrapper: Session },
  );
}

function live(chatId: string): TaskChatTabIdentity {
  return { chatId, ownerUserId: null };
}

const NO_LINEAGE = { lineage: false };
const LINEAGE = { lineage: true };

const BOT = chat("bot", { chatKind: "bot" });

describe("TaskChatTabIcon", () => {
  it("draws the thread mark for a stated thread", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      live("thread"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("draws a stated bot's own mascot", () => {
    renderIcon([BOT], live("bot"), NO_LINEAGE);
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws a stated bot's own mascot over a legacy threadOf", () => {
    renderIcon(
      [BOT, chat("bot-2", { chatKind: "bot", threadOf: "bot" })],
      live("bot-2"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("bot-mascot-bot-2")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws the thread mark for a chat with no kind and a threadOf", () => {
    renderIcon(
      [BOT, chat("legacy", { threadOf: "bot" })],
      live("legacy"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });

  it("draws the worker node, never the fallback or a mascot, for a stated agent", () => {
    renderIcon(
      [BOT, chat("agent", { chatKind: "agent" })],
      live("agent"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("existing-icon")).toBeNull();
    expect(screen.queryByTestId("bot-mascot-agent")).toBeNull();
  });

  it("draws the worker node for a chat with no kind under another chat of the task, with no lineage", () => {
    renderIcon(
      [BOT, chat("child", { parentId: "bot" })],
      live("child"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-child")).toBeNull();
  });

  it("draws the worker node for a stated agent the viewer does not own", () => {
    renderIcon(
      [BOT, chat("agent", { chatKind: "agent", parentId: "bot" })],
      { chatId: "agent", ownerUserId: "user-2" },
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("existing-icon")).toBeNull();
  });

  it("keeps the fallback for an unlabelled top-level chat without lineage", () => {
    renderIcon([chat("plain", {})], live("plain"), NO_LINEAGE);
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-plain")).toBeNull();
  });

  it("draws its own mascot for an unlabelled top-level chat with lineage", () => {
    renderIcon([chat("plain", {})], live("plain"), LINEAGE);
    expect(screen.queryByTestId("bot-mascot-plain")).not.toBeNull();
    expect(screen.queryByTestId("existing-icon")).toBeNull();
  });

  it("keeps the fallback, no mascot, with lineage while the row is not loaded", () => {
    renderIcon([BOT], live("late"), LINEAGE);
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-late")).toBeNull();
  });

  it("keeps the fallback, no mascot, with lineage for an artifact's chat", () => {
    renderIcon(
      [chat("art-chat", { parentId: "art-1" })],
      live("art-chat"),
      LINEAGE,
    );
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-art-chat")).toBeNull();
  });

  it("draws the thread mark, never its bot's mascot, for a thread the viewer does not own", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      { chatId: "thread", ownerUserId: "user-2" },
      LINEAGE,
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(screen.queryByTestId("bot-mascot-thread")).toBeNull();
  });

  it("keeps the existing icon with no record, then draws the mark once the record loads", () => {
    renderIcon([BOT], live("late"), NO_LINEAGE);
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
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      {
        chatId: "thread",
        ownerUserId: "user-2",
      },
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("thread-tab-mark")).toBeNull();
  });

  it("draws the mark for the viewer's own published thread", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      {
        chatId: "thread",
        ownerUserId: OWNER_ID,
      },
      NO_LINEAGE,
    );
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
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
    cleanup();
    coolAllEpics();
    renderIcon(
      [chat("orphan", { chatKind: "thread", threadOf: "gone-bot" })],
      live("orphan"),
      NO_LINEAGE,
    );
    expect(screen.queryByTestId("thread-tab-mark")).not.toBeNull();
  });
});
