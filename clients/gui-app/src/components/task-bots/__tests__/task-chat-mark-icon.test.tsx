import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  OpenTaskChatMark,
  TaskChatTabIcon,
} from "@/components/task-bots/task-chat-mark-icon";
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
      worker={<span data-testid="worker-node" />}
      fallback={<span data-testid="existing-icon" />}
    />,
    { wrapper: Session },
  );
}

function live(chatId: string): TaskChatTabIdentity {
  return { chatId, ownerUserId: null, hostId: "host-a" };
}

function published(chatId: string, ownerUserId: string): TaskChatTabIdentity {
  return { chatId, ownerUserId, hostId: "host-a" };
}

const BOT = chat("bot", { chatKind: "bot" });

describe("TaskChatTabIcon", () => {
  it("draws the thread mark for a stated thread", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      live("thread"),
    );
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws a stated bot's own mascot", () => {
    renderIcon([BOT], live("bot"));
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("draws a stated bot's own mascot over a legacy threadOf", () => {
    renderIcon(
      [BOT, chat("bot-2", { chatKind: "bot", threadOf: "bot" })],
      live("bot-2"),
    );
    expect(screen.queryByTestId("bot-mascot-bot-2")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("draws the thread mark for a chat with no kind and a threadOf", () => {
    renderIcon([BOT, chat("legacy", { threadOf: "bot" })], live("legacy"));
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws its own mascot for an unlabelled top-level chat", () => {
    renderIcon([chat("plain", {})], live("plain"));
    expect(screen.queryByTestId("bot-mascot-plain")).not.toBeNull();
    expect(screen.queryByTestId("existing-icon")).toBeNull();
  });

  it("draws a bot's own mascot for a live tab whose row the viewer does not own", () => {
    renderIcon(
      [chat("team-bot", { chatKind: "bot", ownedByViewer: false })],
      live("team-bot"),
    );
    expect(screen.queryByTestId("bot-mascot-team-bot")).not.toBeNull();
  });

  it("draws the worker node, never the fallback or a mascot, for a stated agent", () => {
    renderIcon([BOT, chat("agent", { chatKind: "agent" })], live("agent"));
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("existing-icon")).toBeNull();
    expect(screen.queryByTestId("bot-mascot-agent")).toBeNull();
  });

  it("draws the worker node for a chat with no kind under another chat of the task", () => {
    renderIcon([BOT, chat("child", { parentId: "bot" })], live("child"));
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-child")).toBeNull();
  });

  it("keeps the fallback, no mascot, for an artifact's chat", () => {
    renderIcon([chat("art-chat", { parentId: "art-1" })], live("art-chat"));
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-art-chat")).toBeNull();
  });

  it("keeps the fallback, no mascot, for a chat whose parent the task has not shown yet", () => {
    renderIcon(
      [chat("orphan-child", { parentId: "not-yet" })],
      live("orphan-child"),
    );
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-orphan-child")).toBeNull();
  });

  it("keeps the existing icon with no record, then draws the mark once the record loads", () => {
    renderIcon([BOT], live("late"));
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-late")).toBeNull();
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
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("keeps the fallback, no mascot, for a collaborator's published tab that shares its id with the viewer's own bot", () => {
    renderIcon([BOT], published("bot", "user-2"));
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
  });

  it("keeps the fallback, no mascot, when the tab's host is not the record's host", () => {
    renderIcon([BOT], { chatId: "bot", ownerUserId: null, hostId: "host-b" });
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
  });

  it("draws the record's mark when the tab's host is unknown", () => {
    renderIcon([BOT], { chatId: "bot", ownerUserId: null, hostId: null });
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("draws the mark when the record's host is null", () => {
    renderIcon([chat("bot-no-host", { chatKind: "bot", hostId: null })], {
      chatId: "bot-no-host",
      ownerUserId: null,
      hostId: "host-b",
    });
    expect(screen.queryByTestId("bot-mascot-bot-no-host")).not.toBeNull();
  });

  it("draws the mark for a published copy whose owner wrote the row", () => {
    renderIcon(
      [BOT, chat("thread", { chatKind: "thread", threadOf: "bot" })],
      published("thread", OWNER_ID),
    );
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws the thread mark for an archived thread and an orphan one", () => {
    renderIcon(
      [
        chat("archived", {
          chatKind: "thread",
          threadOf: "bot",
          archivedAt: 9,
        }),
      ],
      live("archived"),
    );
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
    cleanup();
    coolAllEpics();
    renderIcon(
      [chat("orphan", { chatKind: "thread", threadOf: "gone-bot" })],
      live("orphan"),
    );
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });
});

describe("OpenTaskChatMark", () => {
  const OTHER_EPIC_ID = "epic-other-task";

  function renderMark(epicId: string | null, chatId: string): void {
    const surrounding = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    function Session(props: { readonly children: ReactNode }): ReactNode {
      return (
        <EpicSessionContext.Provider value={surrounding}>
          {props.children}
        </EpicSessionContext.Provider>
      );
    }
    render(
      <OpenTaskChatMark
        epicId={epicId}
        chat={live(chatId)}
        className="size-3.5"
        fallback={<span data-testid="existing-icon" />}
      />,
      { wrapper: Session },
    );
  }

  const KINDS: ReadonlyArray<ChatProjection> = [
    BOT,
    chat("thread", { chatKind: "thread", threadOf: "bot" }),
    chat("worker", { chatKind: "agent", parentId: "bot" }),
  ];

  function warmOther(): void {
    warmEpic(OTHER_EPIC_ID, KINDS);
  }

  function expectMarks(): void {
    expect(screen.queryByTestId("existing-icon")).toBeNull();
  }

  it.each([
    ["bot", "bot-mascot-bot"],
    ["thread", "thread-mark"],
    ["worker", "worker-mark"],
  ])("draws a %s's mark for the surrounding task", (chatId, testId) => {
    warmEpic(EPIC_ID, KINDS);
    renderMark(EPIC_ID, chatId);
    expect(screen.queryByTestId(testId)).not.toBeNull();
    expectMarks();
  });

  it.each([
    ["bot", "bot-mascot-bot"],
    ["thread", "thread-mark"],
    ["worker", "worker-mark"],
  ])(
    "draws a %s's mark for another task open in this window",
    (chatId, testId) => {
      warmEpic(EPIC_ID, []);
      warmOther();
      renderMark(OTHER_EPIC_ID, chatId);
      expect(screen.queryByTestId(testId)).not.toBeNull();
      expectMarks();
    },
  );

  it("follows another task as it opens and closes", () => {
    warmEpic(EPIC_ID, []);
    renderMark(OTHER_EPIC_ID, "bot");
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    act(() => {
      warmOther();
    });
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
  });

  it("keeps the fallback for no task, never borrowing the surrounding task's chat of that id", () => {
    warmEpic(EPIC_ID, KINDS);
    renderMark(null, "bot");
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
  });

  it("keeps the fallback for a closed task, never borrowing the surrounding task's chat of that id", () => {
    warmEpic(EPIC_ID, KINDS);
    renderMark("epic-closed-task", "bot");
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
  });
});
