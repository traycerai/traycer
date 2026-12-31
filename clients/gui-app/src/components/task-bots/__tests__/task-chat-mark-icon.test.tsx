import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { NotificationChatMark } from "@/components/notifications/notification-chat-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  OpenTaskChatMark,
  TaskChatMark,
  TaskChatTabIcon,
} from "@/components/task-bots/task-chat-mark-icon";
import {
  useTaskBotAppearances,
  type TaskBotAppearanceEntry,
} from "@/components/task-bots/use-task-chat-mark";
import * as taskChatMarkModule from "@/components/task-bots/task-chat-mark";
import { makeBotAndThreadReader } from "@/lib/bots-in-tasks/bot-and-thread-reader";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-mark";
import {
  BOT_ID,
  OWN_LOOK,
  expectSavedLook,
  mascotMarkup,
  warmTask,
  watchStoreListeners,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// Each reader made is counted, and each of its reads.
vi.mock("@/lib/bots-in-tasks/bot-and-thread-reader", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/bots-in-tasks/bot-and-thread-reader")
    >();
  return {
    ...actual,
    makeBotAndThreadReader: vi.fn((unstated: "infer" | "keep") =>
      vi.fn(actual.makeBotAndThreadReader(unstated)),
    ),
  };
});

const EPIC_ID = "epic-tab-icon";
const OWNER_ID = "user-1";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
      thread={null}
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

  it("draws the custom thread node when provided for a stated thread", () => {
    warmEpic(EPIC_ID, [
      BOT,
      chat("thread", { chatKind: "thread", threadOf: "bot" }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    render(
      <EpicSessionContext.Provider value={handle}>
        <TaskChatTabIcon
          tab={live("thread")}
          thread={<span data-testid="custom-thread-node" />}
          worker={<span data-testid="worker-node" />}
          fallback={<span data-testid="existing-icon" />}
        />
      </EpicSessionContext.Provider>,
    );
    expect(screen.queryByTestId("custom-thread-node")).not.toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("draws a stated bot's own mascot", () => {
    renderIcon([BOT], live("bot"));
    expect(screen.queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(screen.queryByTestId("thread-mark")).toBeNull();
  });

  it("keeps bot, worker and thread marks beside one another across a rerender", () => {
    const thread = chat("thread", { chatKind: "thread", threadOf: "bot" });
    const agent = chat("agent", {
      chatKind: "agent",
      parentId: "bot",
      parentKind: "chat",
    });
    warmEpic(EPIC_ID, [BOT, thread, agent]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    function Session(props: { readonly children: ReactNode }): ReactNode {
      return (
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      );
    }
    function Marks(): ReactNode {
      return (
        <div>
          <TaskChatTabIcon
            tab={live("bot")}
            thread={null}
            worker={<WorkerMark className="size-3.5" />}
            fallback={<span data-testid="bot-fallback" />}
          />
          <TaskChatTabIcon
            tab={live("thread")}
            thread={null}
            worker={<WorkerMark className="size-3.5" />}
            fallback={<span data-testid="thread-fallback" />}
          />
          <TaskChatTabIcon
            tab={live("agent")}
            thread={null}
            worker={<WorkerMark className="size-3.5" />}
            fallback={<span data-testid="agent-fallback" />}
          />
        </div>
      );
    }
    const view = render(<Marks />, { wrapper: Session });
    const firstSvg = screen.getByTestId("bot-mascot-bot").querySelector("svg");
    if (firstSvg === null) throw new Error("the bot mascot has no drawing");
    const firstPaths = [...firstSvg.querySelectorAll("path")].map((path) =>
      path.getAttribute("d"),
    );
    expect(screen.getAllByTestId("thread-mark")).toHaveLength(1);
    expect(screen.getAllByTestId("worker-mark")).toHaveLength(1);
    expect(screen.queryByTestId("bot-fallback")).toBeNull();

    view.rerender(<Marks />);

    const nextSvg = screen.getByTestId("bot-mascot-bot").querySelector("svg");
    if (nextSvg === null) throw new Error("the bot mascot has no drawing");
    expect(
      [...nextSvg.querySelectorAll("path")].map((path) =>
        path.getAttribute("d"),
      ),
    ).toEqual(firstPaths);
    expect(screen.getAllByTestId("thread-mark")).toHaveLength(1);
    expect(screen.getAllByTestId("worker-mark")).toHaveLength(1);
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
    renderIcon(
      [BOT, chat("child", { parentId: "bot", parentKind: "chat" })],
      live("child"),
    );
    expect(screen.queryByTestId("worker-node")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-child")).toBeNull();
  });

  it("keeps the fallback, no mascot, for an artifact's chat", () => {
    renderIcon(
      [chat("art-chat", { parentId: "art-1", parentKind: "artifact" })],
      live("art-chat"),
    );
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();
    expect(screen.queryByTestId("bot-mascot-art-chat")).toBeNull();
  });

  it("keeps the fallback, no mascot, for a chat whose parent the task has not shown yet", () => {
    renderIcon(
      [chat("orphan-child", { parentId: "not-yet", parentKind: "none" })],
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

describe("OpenTaskChatMark registry observation", () => {
  const FOREIGN_ID = "epic-foreign-task";
  const UNRELATED_ID = "epic-unrelated-task";
  const COUNT = 100;
  const KINDS: ReadonlyArray<ChatProjection> = [BOT];

  function watchRegistry() {
    const registry = getOpenEpicRegistry();
    const originalSubscribe = registry.subscribe.bind(registry);
    const originalPeek = registry.peek.bind(registry);
    let listeners = 0;
    let inNotification = 0;
    const listenerPeeks: string[] = [];
    const subscribe = vi
      .spyOn(registry, "subscribe")
      .mockImplementation((listener) => {
        listeners += 1;
        const stop = originalSubscribe(() => {
          inNotification += 1;
          try {
            listener();
          } finally {
            inNotification -= 1;
          }
        });
        return () => {
          listeners -= 1;
          stop();
        };
      });
    const peek = vi.spyOn(registry, "peek").mockImplementation((id) => {
      if (inNotification > 0) listenerPeeks.push(id);
      return originalPeek(id);
    });
    return {
      subscribe,
      peek,
      listeners: () => listeners,
      listenerPeeks: () => [...listenerPeeks],
      clearListenerPeeks: () => {
        listenerPeeks.length = 0;
      },
    };
  }

  function surroundingHandle(): OpenEpicStoreHandle | null {
    return __getOpenEpicRegistryForTests().peek(EPIC_ID);
  }

  function renderMarks(
    epicId: string | null,
    surrounding: OpenEpicStoreHandle | null,
  ): { commits: () => number } {
    let commits = 0;
    const marks = Array.from({ length: COUNT }, (_, index) => (
      <OpenTaskChatMark
        key={index}
        epicId={epicId}
        chat={live("bot")}
        className="size-3.5"
        fallback={<span data-testid="existing-icon" />}
      />
    ));
    render(
      <EpicSessionContext.Provider value={surrounding}>
        <Profiler
          id="marks"
          onRender={() => {
            commits += 1;
          }}
        >
          {marks}
        </Profiler>
      </EpicSessionContext.Provider>,
    );
    return { commits: () => commits };
  }

  function emitUnrelated(): void {
    act(() => {
      __getOpenEpicRegistryForTests().release(UNRELATED_ID, "discard", null);
    });
  }

  it("registers no listener and peeks nothing for 100 marks of the surrounding task", () => {
    warmEpic(EPIC_ID, KINDS);
    warmEpic(UNRELATED_ID, []);
    const surrounding = surroundingHandle();
    const watch = watchRegistry();
    renderMarks(EPIC_ID, surrounding);
    expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(COUNT);
    expect(watch.listeners()).toBe(0);
    expect(watch.peek).not.toHaveBeenCalled();
    watch.clearListenerPeeks();
    emitUnrelated();
    expect(watch.listenerPeeks()).toEqual([]);
  });

  it("registers no listener and peeks nothing for 100 marks of no task", () => {
    warmEpic(EPIC_ID, KINDS);
    warmEpic(UNRELATED_ID, []);
    const surrounding = surroundingHandle();
    const watch = watchRegistry();
    renderMarks(null, surrounding);
    expect(screen.getAllByTestId("existing-icon")).toHaveLength(COUNT);
    expect(watch.listeners()).toBe(0);
    expect(watch.peek).not.toHaveBeenCalled();
    watch.clearListenerPeeks();
    emitUnrelated();
    expect(watch.listenerPeeks()).toEqual([]);
  });

  it("shares one listener and one peek per emission across 100 marks of one foreign task", () => {
    warmEpic(EPIC_ID, []);
    warmEpic(FOREIGN_ID, KINDS);
    const surrounding = surroundingHandle();
    const watch = watchRegistry();
    renderMarks(FOREIGN_ID, surrounding);
    expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(COUNT);
    expect(watch.listeners()).toBe(1);

    watch.clearListenerPeeks();
    act(() => {
      __getOpenEpicRegistryForTests().release(FOREIGN_ID, "discard", null);
    });
    expect(watch.listenerPeeks()).toEqual([FOREIGN_ID]);
    expect(screen.getAllByTestId("existing-icon")).toHaveLength(COUNT);
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();

    act(() => {
      warmEpic(FOREIGN_ID, KINDS);
    });
    expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(COUNT);

    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
      warmEpic(FOREIGN_ID, []);
    });
    expect(screen.getAllByTestId("existing-icon")).toHaveLength(COUNT);
    expect(screen.queryByTestId("bot-mascot-bot")).toBeNull();
    expect(watch.listeners()).toBe(1);
  });

  it("does not re-render the marks when an unrelated task opens or closes", () => {
    warmEpic(EPIC_ID, []);
    warmEpic(FOREIGN_ID, KINDS);
    warmEpic(UNRELATED_ID, []);
    const surrounding = surroundingHandle();
    const watch = watchRegistry();
    const marks = renderMarks(FOREIGN_ID, surrounding);
    expect(watch.listeners()).toBe(1);
    const before = marks.commits();
    watch.clearListenerPeeks();
    emitUnrelated();
    expect(watch.listenerPeeks()).toEqual([FOREIGN_ID]);
    expect(marks.commits()).toBe(before);
    expect(screen.getAllByTestId("bot-mascot-bot")).toHaveLength(COUNT);
  });

  it("releases its only listener once all 100 marks unmount", () => {
    warmEpic(EPIC_ID, []);
    const surrounding = surroundingHandle();
    const watch = watchRegistry();
    renderMarks(FOREIGN_ID, surrounding);
    expect(watch.listeners()).toBe(1);
    cleanup();
    expect(watch.listeners()).toBe(0);
  });
});

describe("TaskChatMark bot slot sizes", () => {
  function renderSized(mascotSize: 12 | 14): HTMLElement {
    warmEpic(EPIC_ID, [BOT]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    render(
      <EpicSessionContext.Provider value={handle}>
        <OpenTaskChatMark
          epicId={EPIC_ID}
          chat={live("bot")}
          className="size-3"
          fallback={<span />}
          mascotSize={mascotSize}
        />
      </EpicSessionContext.Provider>,
    );
    return screen.getByTestId("bot-mascot-bot");
  }

  it("draws a 14px slot on a crisp 14-unit grid", () => {
    const avatar = renderSized(14);
    const svg = avatar.querySelector('svg[data-slot="bot-mascot"]');
    expect(svg?.getAttribute("viewBox")).toBe("0 0 14 14");
    expect(svg?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(avatar.className).toContain("data-[size=xs]:size-3.5");
  });

  it("scales the 14-unit grid into a 12px slot without crisp edges", () => {
    const avatar = renderSized(12);
    const svg = avatar.querySelector('svg[data-slot="bot-mascot"]');
    expect(svg?.getAttribute("viewBox")).toBe("0 0 14 14");
    expect(svg?.hasAttribute("shape-rendering")).toBe(false);
    expect(avatar.className).toContain("data-[size=xs]:size-3");
    expect(avatar.className).not.toContain("data-[size=xs]:size-3.5");
  });
});

describe("Shared open-task store observation", () => {
  const FOREIGN_ID = "epic-shared-store-foreign";
  const COUNT = 100;
  const NEW_LOOK: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#e5484d",
  };

  function hundredBots(): ReadonlyArray<ChatProjection> {
    return Array.from({ length: COUNT }, (_, index) =>
      chat(`bot-${index}`, { chatKind: "bot" }),
    );
  }

  function watchRegistryListeners(): { listeners: () => number } {
    const registry = getOpenEpicRegistry();
    const originalSubscribe = registry.subscribe.bind(registry);
    let listeners = 0;
    vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
      listeners += 1;
      const stop = originalSubscribe(listener);
      return () => {
        listeners -= 1;
        stop();
      };
    });
    return { listeners: () => listeners };
  }

  function normalizeSvg(svg: Element | null): string | undefined {
    return svg?.outerHTML.replace(/_r_[a-z0-9]+_/g, "id");
  }

  it("shares one store listener and one registry listener across 100 foreign OpenTaskChatMark rows", () => {
    const surroundingHandle = warmTask(EPIC_ID, []);
    const foreignHandle = warmTask(FOREIGN_ID, hundredBots());
    const storeWatch = watchStoreListeners(foreignHandle);
    const registryWatch = watchRegistryListeners();
    const kindSpy = vi.spyOn(taskChatMarkModule, "taskChatMarkKind");

    let allCommits = 0;
    let siblingCommits = 0;
    const rows = Array.from({ length: COUNT }, (_, index) => {
      const chatId = `bot-${index}`;
      const mark = (
        <OpenTaskChatMark
          key={chatId}
          epicId={FOREIGN_ID}
          chat={live(chatId)}
          className="size-3.5"
          fallback={<span data-testid="existing-icon" />}
        />
      );
      if (index === 1) {
        return (
          <Profiler
            key={chatId}
            id="sibling-bot-1"
            onRender={() => {
              siblingCommits += 1;
            }}
          >
            {mark}
          </Profiler>
        );
      }
      return mark;
    });

    const { unmount } = render(
      <EpicSessionContext.Provider value={surroundingHandle}>
        <Profiler
          id="foreign-open-marks"
          onRender={() => {
            allCommits += 1;
          }}
        >
          {rows}
        </Profiler>
      </EpicSessionContext.Provider>,
    );

    expect(storeWatch.listeners()).toBe(1);
    expect(registryWatch.listeners()).toBe(1);

    kindSpy.mockClear();
    const commitsBeforeUnrelated = allCommits;
    act(() => {
      foreignHandle.store.setState((s) => ({ tree: { ...s.tree } }));
    });
    expect(kindSpy).toHaveBeenCalledTimes(0);
    expect(allCommits).toBe(commitsBeforeUnrelated);

    const siblingCommitsBefore = siblingCommits;
    const updatedBot0 = chat("bot-0", {
      chatKind: "bot",
      appearance: NEW_LOOK,
    });
    act(() => {
      foreignHandle.store.setState((s) => ({
        chats: {
          allIds: s.chats.allIds,
          byId: { ...s.chats.byId, "bot-0": updatedBot0 },
        },
      }));
    });

    const bot0Svg = screen
      .getByTestId("bot-mascot-bot-0")
      .querySelector('svg[data-slot="bot-mascot"]');
    expect(bot0Svg).not.toBeNull();
    const ref = render(
      <BotMascot chatId="bot-0" appearance={NEW_LOOK} taskId={null} />,
    );
    const expectedSvg = ref.container.querySelector(
      'svg[data-slot="bot-mascot"]',
    );
    const expectedHtml = normalizeSvg(expectedSvg);
    ref.unmount();
    expect(normalizeSvg(bot0Svg)).toBe(expectedHtml);
    expect(siblingCommits).toBe(siblingCommitsBefore);

    unmount();
    expect(storeWatch.listeners()).toBe(0);
    expect(registryWatch.listeners()).toBe(0);
  });

  it("shares one store listener and zero registry listeners across 100 local TaskChatMark rows", () => {
    const localHandle = warmTask(EPIC_ID, hundredBots());
    const storeWatch = watchStoreListeners(localHandle);
    const registryWatch = watchRegistryListeners();
    const kindSpy = vi.spyOn(taskChatMarkModule, "taskChatMarkKind");

    let commits = 0;
    const rows = Array.from({ length: COUNT }, (_, index) => {
      const chatId = `bot-${index}`;
      return (
        <TaskChatMark
          key={chatId}
          chat={live(chatId)}
          className="size-3.5"
          fallback={<span data-testid="existing-icon" />}
        />
      );
    });

    const { unmount } = render(
      <EpicSessionContext.Provider value={localHandle}>
        <Profiler
          id="local-task-marks"
          onRender={() => {
            commits += 1;
          }}
        >
          {rows}
        </Profiler>
      </EpicSessionContext.Provider>,
    );

    expect(registryWatch.listeners()).toBe(0);
    expect(storeWatch.listeners()).toBe(1);

    kindSpy.mockClear();
    const commitsBeforeUnrelated = commits;
    act(() => {
      localHandle.store.setState((s) => ({ tree: { ...s.tree } }));
    });
    expect(kindSpy).toHaveBeenCalledTimes(0);
    expect(commits).toBe(commitsBeforeUnrelated);

    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });

  it("shares one store listener across 100 foreign NotificationChatMark rows", () => {
    const surroundingHandle = warmTask(EPIC_ID, []);
    const foreignHandle = warmTask(FOREIGN_ID, hundredBots());
    const storeWatch = watchStoreListeners(foreignHandle);

    const rows = Array.from({ length: COUNT }, (_, index) => {
      const chatId = `bot-${index}`;
      return (
        <NotificationChatMark
          key={chatId}
          chat={{
            epicId: FOREIGN_ID,
            chatId,
            hostId: null,
            sender: null,
          }}
          className="size-3.5"
          badge={null}
          fallback={<span />}
        />
      );
    });

    const { unmount } = render(
      <EpicSessionContext.Provider value={surroundingHandle}>
        {rows}
      </EpicSessionContext.Provider>,
    );

    expect(storeWatch.listeners()).toBe(1);

    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });
});

describe("useTaskBotAppearances", () => {
  const COUNT = 100;
  const LOOK_A: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#6aa7f5",
  };
  const LOOK_B: ChatAppearance = {
    mark: { kind: "mascot", shape: "ghost" },
    color: "#63c58e",
  };

  function mixedChats(): ReadonlyArray<ChatProjection> {
    const bots = Array.from({ length: COUNT }, (_, index) =>
      chat(`bot-${index}`, {
        chatKind: "bot",
        appearance: index === 0 ? LOOK_A : undefined,
      }),
    );
    return [
      ...bots,
      chat("thread-1", { chatKind: "thread", threadOf: "bot-0" }),
      chat("worker-1", { chatKind: "agent", parentId: "bot-0" }),
    ];
  }

  it("shares one store listener across 100 bots, omits threads and workers, stays stable on unrelated updates, and updates on appearance change", () => {
    const handle = warmTask(EPIC_ID, mixedChats());
    const storeWatch = watchStoreListeners(handle);

    const observed: Array<ReadonlyMap<string, TaskBotAppearanceEntry>> = [];
    let renders = 0;

    function Reader(): ReactNode {
      const map = useTaskBotAppearances();
      renders += 1;
      observed.push(map);
      return <span data-testid="bot-count">{map.size}</span>;
    }

    const { unmount } = render(
      <EpicSessionContext.Provider value={handle}>
        <Reader />
      </EpicSessionContext.Provider>,
    );

    expect(storeWatch.listeners()).toBe(1);
    const initialMap = observed.at(-1);
    expect(initialMap).toBeDefined();
    expect(initialMap?.size).toBe(COUNT);
    expect(initialMap?.get("bot-0")?.appearance).toEqual(LOOK_A);
    expect(initialMap?.get("bot-1")?.appearance).toBeNull();
    expect(initialMap?.has("thread-1")).toBe(false);
    expect(initialMap?.has("worker-1")).toBe(false);

    const rendersBeforeUnrelated = renders;
    act(() => {
      handle.store.setState((s) => ({ tree: { ...s.tree } }));
    });
    expect(renders).toBe(rendersBeforeUnrelated);
    expect(observed.at(-1)).toBe(initialMap);

    const renamedBot0 = chat("bot-0", {
      chatKind: "bot",
      title: "Renamed bot",
      appearance: LOOK_A,
    });
    act(() => {
      handle.store.setState((s) => ({
        chats: {
          allIds: s.chats.allIds,
          byId: { ...s.chats.byId, "bot-0": renamedBot0 },
        },
      }));
    });
    expect(renders).toBe(rendersBeforeUnrelated);
    expect(observed.at(-1)).toBe(initialMap);

    const updatedBot0 = chat("bot-0", {
      chatKind: "bot",
      title: "Renamed bot",
      appearance: LOOK_B,
    });
    act(() => {
      handle.store.setState((s) => ({
        chats: {
          allIds: s.chats.allIds,
          byId: { ...s.chats.byId, "bot-0": updatedBot0 },
        },
      }));
    });
    expect(renders).toBe(rendersBeforeUnrelated + 1);
    expect(observed.at(-1)).not.toBe(initialMap);
    expect(observed.at(-1)?.get("bot-0")?.appearance).toEqual(LOOK_B);

    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });

  it("shares the same single store listener when mounted alongside TaskChatMark rows", () => {
    const handle = warmTask(EPIC_ID, mixedChats());
    const storeWatch = watchStoreListeners(handle);

    function Reader(): ReactNode {
      const map = useTaskBotAppearances();
      return <span data-testid="bot-count">{map.size}</span>;
    }

    const { unmount } = render(
      <EpicSessionContext.Provider value={handle}>
        <Reader />
        <TaskChatMark
          chat={live("bot-0")}
          className="size-3.5"
          fallback={<span />}
        />
        <TaskChatMark
          chat={live("bot-1")}
          className="size-3.5"
          fallback={<span />}
        />
      </EpicSessionContext.Provider>,
    );

    expect(storeWatch.listeners()).toBe(1);
    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });

  /** The bot appearances of a task, as the last render read them. */
  function renderAppearances(chats: ReadonlyArray<ChatProjection>) {
    const handle = warmTask(EPIC_ID, chats);
    const latest: { map: ReadonlyMap<string, TaskBotAppearanceEntry> } = {
      map: new Map(),
    };
    const publish = (map: ReadonlyMap<string, TaskBotAppearanceEntry>) => {
      latest.map = map;
    };
    function Reader(): ReactNode {
      publish(useTaskBotAppearances());
      return null;
    }
    render(
      <EpicSessionContext.Provider value={handle}>
        <Reader />
      </EpicSessionContext.Provider>,
    );
    return { handle, latest };
  }

  it("has no entry for a chat with no kind under a parent the task does not have", () => {
    // It reads as a bot that is not settled: the parent may still arrive.
    const { latest } = renderAppearances([
      chat("bot-0", { chatKind: "bot" }),
      chat("lost", { parentId: "not-here", parentKind: "chat" }),
    ]);

    expect([...latest.map.keys()]).toEqual(["bot-0"]);
  });

  it("gets an entry for a chat once it becomes a bot", () => {
    const { handle, latest } = renderAppearances([
      chat("bot-0", { chatKind: "bot" }),
      chat("worker-1", { chatKind: "agent", parentId: "bot-0" }),
    ]);
    expect(latest.map.has("worker-1")).toBe(false);

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: state.chats.allIds,
          byId: {
            ...state.chats.byId,
            "worker-1": chat("worker-1", { chatKind: "bot" }),
          },
        },
      }));
    });

    expect([...latest.map.keys()]).toEqual(["bot-0", "worker-1"]);
  });

  it("keeps each bot's own computer", () => {
    const { latest } = renderAppearances([
      chat("bot-0", { chatKind: "bot", hostId: "host-near" }),
      chat("bot-1", { chatKind: "bot", hostId: "host-far" }),
    ]);

    expect([...latest.map].map(([id, entry]) => [id, entry.hostId])).toEqual([
      ["bot-0", "host-near"],
      ["bot-1", "host-far"],
    ]);
  });

  it("holds one table for its readers, and makes another once all have gone and one comes back", () => {
    const handle = warmTask(EPIC_ID, [chat("bot-0", { chatKind: "bot" })]);
    vi.mocked(makeBotAndThreadReader).mockClear();
    const made = () => vi.mocked(makeBotAndThreadReader).mock.results;
    const latest: { map: ReadonlyMap<string, TaskBotAppearanceEntry> } = {
      map: new Map(),
    };
    const publish = (map: ReadonlyMap<string, TaskBotAppearanceEntry>) => {
      latest.map = map;
    };
    function Reader(): ReactNode {
      publish(useTaskBotAppearances());
      return null;
    }
    // A mark keeps the task's store watched while no reader is mounted.
    const tree = (readers: ReadonlyArray<string>) => (
      <EpicSessionContext.Provider value={handle}>
        <TaskChatMark
          chat={live("bot-0")}
          className="size-3.5"
          fallback={<span />}
        />
        {readers.map((reader) => (
          <Reader key={reader} />
        ))}
      </EpicSessionContext.Provider>
    );
    const view = render(tree(["first"]));
    expect(made()).toHaveLength(1);

    view.rerender(tree(["first", "second"]));
    view.rerender(tree(["second"]));
    expect(made()).toHaveLength(1);

    view.rerender(tree([]));
    const [first] = made();
    if (first.type !== "return") throw new Error("expected a reader");
    const firstReader = vi.mocked(first.value);
    firstReader.mockClear();
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, "bot-1"],
          byId: {
            ...state.chats.byId,
            "bot-1": chat("bot-1", { chatKind: "bot" }),
          },
        },
      }));
    });
    expect(firstReader).not.toHaveBeenCalled();

    view.rerender(tree(["third"]));
    expect(made()).toHaveLength(2);
    expect([...latest.map.keys()]).toEqual(["bot-0", "bot-1"]);
  });

  it("returns an empty map with zero store listeners outside EpicSessionContext", () => {
    const handle = warmTask(EPIC_ID, mixedChats());
    const storeWatch = watchStoreListeners(handle);

    const observed: Array<ReadonlyMap<string, TaskBotAppearanceEntry>> = [];
    function Reader(): ReactNode {
      const map = useTaskBotAppearances();
      observed.push(map);
      return <span data-testid="bot-count">{map.size}</span>;
    }

    const { unmount } = render(<Reader />);
    expect(observed.at(-1)?.size).toBe(0);
    expect(storeWatch.listeners()).toBe(0);
    unmount();
    expect(storeWatch.listeners()).toBe(0);
  });
});

describe("TaskChatTabIcon for a bot that moved to another computer", () => {
  // The task still holds the bot's record on the computer it left.
  const LEFT_BEHIND = chat(BOT_ID, {
    chatKind: "bot",
    appearance: OWN_LOOK,
    hostId: "host-a",
  });
  const MOVED_TAB: TaskChatTabIdentity = {
    chatId: BOT_ID,
    ownerUserId: null,
    hostId: "host-b",
  };

  afterEach(() => {
    resetChatLiveMovesForTests();
  });

  /** The task holding `LEFT_BEHIND`, showing `tab`'s icon. */
  function renderTab(
    tab: TaskChatTabIdentity,
    queryClient: QueryClient | null,
  ): HTMLElement {
    const handle = warmTask(EPIC_ID, [LEFT_BEHIND]);
    const icon = (
      <EpicSessionContext.Provider value={handle}>
        <TaskChatTabIcon
          tab={tab}
          thread={null}
          worker={<span data-testid="worker-node" />}
          fallback={<span data-testid="existing-icon" />}
        />
      </EpicSessionContext.Provider>
    );
    return render(
      queryClient === null ? (
        icon
      ) : (
        <QueryClientProvider client={queryClient}>{icon}</QueryClientProvider>
      ),
    ).container;
  }

  function cloudRowOnNewHost(
    chatId: string,
    ownerUserId: string,
    facts: Partial<CloudChatSummaryV16>,
  ): CloudChatSummaryV16 {
    return {
      ...cloudRowOwnedBy({
        taskId: EPIC_ID,
        chatId,
        ownerUserId,
        isOwnedByViewer: ownerUserId === OWNER_ID,
        ownerHostId: "host-b",
      }),
      ...facts,
    };
  }

  function cacheCloudList(
    queryClient: QueryClient,
    row: CloudChatSummaryV16,
  ): void {
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: "host-b",
        viewerUserId: OWNER_ID,
        taskId: EPIC_ID,
      }),
      { chats: [row] },
    );
  }

  it.each([{ cached: "before" }, { cached: "after" }])(
    "draws the bot's saved look when the cloud list naming its new computer is cached $cached the tab is drawn",
    async ({ cached }) => {
      const queryClient = new QueryClient();
      const row = cloudRowOnNewHost(BOT_ID, OWNER_ID, { chatKind: "bot" });
      if (cached === "before") cacheCloudList(queryClient, row);
      const container = renderTab(MOVED_TAB, queryClient);
      if (cached === "after") {
        expect(screen.queryByTestId("existing-icon")).not.toBeNull();
        act(() => {
          cacheCloudList(queryClient, row);
        });
      }

      await waitFor(() => {
        expectSavedLook(container, "xs");
      });
    },
  );

  it("draws the saved look as soon as a live move names the new computer, with no cloud list at all", () => {
    const container = renderTab(MOVED_TAB, null);
    expect(screen.queryByTestId("existing-icon")).not.toBeNull();

    act(() => {
      beginChatLiveMove({
        epicId: EPIC_ID,
        chatId: BOT_ID,
        sourceHostId: "host-a",
        targetHostId: "host-b",
        targetLabel: null,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
    });

    expectSavedLook(container, "xs");
  });

  it.each<{
    readonly stated: string;
    readonly facts: Partial<CloudChatSummaryV16>;
    readonly drawn: string;
  }>([
    {
      stated: "a bot",
      facts: { chatKind: "bot" },
      drawn: "bot-mascot-cloud-only",
    },
    {
      stated: "a thread",
      facts: { chatKind: "thread", threadOf: BOT_ID },
      drawn: "thread-mark",
    },
    { stated: "an agent", facts: { chatKind: "agent" }, drawn: "worker-node" },
    {
      stated: "no kind, under a chat of the task",
      facts: { parentChatId: BOT_ID },
      drawn: "worker-node",
    },
    {
      stated: "no kind and no parent",
      facts: {},
      drawn: "bot-mascot-cloud-only",
    },
  ])(
    "draws a chat the task holds no record of from its cloud row, which states $stated",
    ({ facts, drawn }) => {
      const queryClient = new QueryClient();
      cacheCloudList(
        queryClient,
        cloudRowOnNewHost("cloud-only", OWNER_ID, facts),
      );

      renderTab(
        { chatId: "cloud-only", ownerUserId: null, hostId: "host-b" },
        queryClient,
      );

      expect(screen.queryByTestId(drawn)).not.toBeNull();
      expect(screen.queryByTestId("existing-icon")).toBeNull();
    },
  );

  it("never lends the viewer's saved look to a collaborator's bot that shares the id", () => {
    const queryClient = new QueryClient();
    cacheCloudList(
      queryClient,
      cloudRowOnNewHost(BOT_ID, "collaborator", { chatKind: "bot" }),
    );

    const container = renderTab(
      { ...MOVED_TAB, ownerUserId: "collaborator" },
      queryClient,
    );

    expect(
      container.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML,
    ).toBe(mascotMarkup(BOT_ID, null, "xs"));
  });
});
