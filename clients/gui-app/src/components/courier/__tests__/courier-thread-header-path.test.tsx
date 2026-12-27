import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import { ThreadStartAnswerContext } from "@/components/courier/thread-start-tile-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { ThreadStart } from "@traycer/protocol/host/epic/thread-starts";
import { HEADER_BASELINE_MAIN } from "./courier-thread-header-main.fixture";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

interface HeaderCase {
  readonly name:
    | "direct"
    | "vanished-source"
    | "removed-anchor"
    | "external"
    | "non-thread";
  readonly origin: string | null;
  readonly start: ThreadStart;
  readonly external: boolean;
  readonly isThread: boolean;
}

const CASES: ReadonlyArray<HeaderCase> = [
  {
    name: "direct",
    origin: null,
    start: "unknown",
    external: false,
    isThread: true,
  },
  {
    name: "vanished-source",
    origin: "thread-gone",
    start: "unknown",
    external: false,
    isThread: true,
  },
  {
    name: "removed-anchor",
    origin: null,
    start: "removed",
    external: false,
    isThread: true,
  },
  {
    name: "external",
    origin: null,
    start: "unknown",
    external: true,
    isThread: true,
  },
  {
    name: "non-thread",
    origin: null,
    start: "unknown",
    external: false,
    isThread: false,
  },
];

function nestedRows(origin: string | null) {
  return [
    chatProjection("bot-1", {
      title: "Release helper",
      chatKind: "bot",
      hostId: "host-a",
      userId: "user-1",
      createdAt: 1,
    }),
    chatProjection("ancestor-a", {
      title: "Ancestor A",
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: 2,
    }),
    chatProjection("thread-1", {
      title: "Nested thread",
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: 3,
      originThreadId: origin,
    }),
  ];
}

function nestedMenuRows() {
  return [
    ...nestedRows("ancestor-a").slice(0, 2),
    chatProjection("thread-t", {
      title: "Thread T",
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: 3,
      originThreadId: "ancestor-a",
    }),
    chatProjection("thread-1", {
      title: "Nested thread",
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: 4,
      originThreadId: "thread-t",
    }),
  ];
}

function deepPathRows() {
  const ancestors = Array.from({ length: 5 }, (_unused, index) =>
    chatProjection(`deep-${index + 1}`, {
      title: `Ancestor ${index + 1}`,
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: index + 2,
      originThreadId: index === 0 ? null : `deep-${index}`,
      archivedAt: index === 1 ? 10 : null,
    }),
  );
  return [
    chatProjection("bot-1", {
      title: "Release helper",
      chatKind: "bot",
      hostId: "host-a",
      userId: "user-1",
      createdAt: 1,
    }),
    ...ancestors,
    chatProjection("thread-1", {
      title: "Nested thread",
      parentId: "bot-1",
      threadOf: "bot-1",
      chatKind: "thread",
      hostId: "host-a",
      userId: "user-1",
      firstMessageAt: 1,
      createdAt: 8,
      originThreadId: "deep-5",
    }),
  ];
}

function headerElement(
  ownerUserId: string | null,
  readSessionOwnerUserId: () => string | null,
) {
  return (
    <CourierThreadHeader
      taskId="task-1"
      chatId="thread-1"
      sessionHostId="host-a"
      owner={{ hostId: "host-a", userId: "user-1" }}
      instanceId="tile-1"
      live
      sessionOwnerUserId={ownerUserId}
      readSessionOwnerUserId={readSessionOwnerUserId}
    />
  );
}

function headerTree(
  session: OpenEpicStoreHandle,
  ownerUserId: string | null,
  readSessionOwnerUserId: () => string | null,
) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={session}>
        {headerElement(ownerUserId, readSessionOwnerUserId)}
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function selectedHeaderTree(session: OpenEpicStoreHandle, selected: boolean) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={session}>
        <TabBodySelectedContext.Provider value={selected}>
          {headerElement("user-1", () => "user-1")}
        </TabBodySelectedContext.Provider>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function threadTile(chatId: string, instanceId: string): EpicArtifactRef {
  return {
    id: chatId,
    instanceId,
    type: "chat",
    name: chatId,
    hostId: "host-a",
    ownerUserId: "user-1",
  };
}

function activePaneAndInstance(tabId: string): {
  readonly paneId: string;
  readonly instanceId: string | null;
} {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("missing canvas state");
  const pane = collectPanes(canvas.root).find(
    (item) => item.id === canvas.activePaneId,
  );
  if (pane === undefined) throw new Error("missing active canvas pane");
  return { paneId: pane.id, instanceId: pane.activeTabId };
}

function openCurrentLast(tabId: string): void {
  useEpicCanvasStore
    .getState()
    .openSidePaneTileInTab(tabId, threadTile("thread-1", "tile-1"));
}

function setAside(
  session: OpenEpicStoreHandle,
  chatIds: ReadonlyArray<string>,
): void {
  session.store.setState({
    chatMigration: {
      generation: "generation-1",
      seq: 1,
      result: {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: chatIds.map((chatId) => ({
          ownerUserId: "user-1",
          chatId,
        })),
        counts: {
          labelled: 0,
          unchecked: 0,
          setAside: chatIds.length,
          waiting: 0,
        },
      },
      lastFinished: null,
    },
  });
}

function baselineFor(name: HeaderCase["name"]): string {
  return HEADER_BASELINE_MAIN[name];
}

function normalizeReactIds(html: string): string {
  return html.replaceAll(/_r_[0-9a-z]+_/g, "_r_BASE_");
}

function capture(input: HeaderCase, authoritative: boolean): string {
  warmEpic("task-1", [
    chatProjection("bot-1", {
      title: "Release helper",
      chatKind: "bot",
      hostId: "host-a",
      userId: "user-1",
      createdAt: 1_700_000_000_000,
    }),
    chatProjection("thread-1", {
      title: "Rollback steps",
      ...(input.isThread
        ? { threadOf: "bot-1", chatKind: "thread" as const, parentId: "bot-1" }
        : { chatKind: "bot" as const, parentId: null }),
      hostId: "host-a",
      userId: "user-1",
      createdAt: 1_700_000_100_000,
      originThreadId: input.origin,
      ...(input.start === "removed"
        ? { anchorMessageId: "m-1", anchorAt: 1_700_000_000_000 }
        : {}),
      ...(input.external
        ? {
            external: {
              provider: "linear",
              url: "https://linear.app/x/issue/ENG-1",
              conversationId: "ENG-1",
              title: "ENG-1 Rollback",
            },
          }
        : {}),
    }),
  ]);
  const session = __getOpenEpicRegistryForTests().peek("task-1");
  if (session === null) throw new Error("missing open task fixture");
  if (authoritative)
    session.store.setState({ chatRecordListAuthoritative: true });
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={session}>
        <ThreadStartAnswerContext
          value={{ chatId: "thread-1", start: input.start, message: null }}
        >
          <CourierThreadHeader
            taskId="task-1"
            chatId="thread-1"
            sessionHostId="host-a"
            owner={{ hostId: "host-a", userId: "user-1" }}
            instanceId="tile-1"
            live
            sessionOwnerUserId="user-1"
            readSessionOwnerUserId={() => "user-1"}
          />
        </ThreadStartAnswerContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  return container.innerHTML;
}

describe("legacy header markup", () => {
  for (const authoritative of [true, false]) {
    for (const input of CASES) {
      it(`${input.name} matches main when authority is ${String(authoritative)}`, () => {
        expect(normalizeReactIds(capture(input, authoritative))).toBe(
          normalizeReactIds(baselineFor(input.name)),
        );
      });
    }
  }
});

describe("the projected header path", () => {
  it("shows no bot path or bot button when a thread stands under a worker", () => {
    warmEpic("task-1", [
      chatProjection("worker-1", {
        title: "Worker one",
        chatKind: "agent",
        hostId: "host-a",
        userId: "user-1",
        createdAt: 1,
      }),
      chatProjection("thread-1", {
        title: "Thread notes",
        threadOf: "worker-1",
        parentId: "worker-1",
        chatKind: "thread",
        hostId: "host-a",
        userId: "user-1",
        createdAt: 2,
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");

    render(headerTree(session, "user-1", () => "user-1"));

    expect(screen.getByText("Thread notes")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open Worker one" }),
    ).toBeNull();
    expect(screen.queryByText("Worker one")).toBeNull();
  });

  it("keeps today's row until the first authoritative answer, then follows the session owner", () => {
    warmEpic("task-1", nestedRows("ancestor-a"));
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    const view = render(headerTree(session, "user-1", () => "user-1"));

    expect(
      screen.queryByRole("navigation", { name: "Thread path" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open Release helper" }),
    ).toBeTruthy();

    act(() => session.store.setState({ chatRecordListAuthoritative: true }));
    expect(
      screen.getByRole("navigation", { name: "Thread path" }),
    ).toBeTruthy();

    view.rerender(headerTree(session, "other-owner", () => "other-owner"));
    expect(
      screen.queryByRole("navigation", { name: "Thread path" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open Release helper" }),
    ).toBeTruthy();
  });

  it("shows a face-only phone bot only with a folded level and hides the live title crumb", () => {
    for (const folded of [false, true] as const) {
      warmEpic("task-1", folded ? nestedMenuRows() : nestedRows("ancestor-a"));
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={session}>
            <MobileTileOpenTargetContext.Provider
              value={{ tabId: "phone-tab", slot: "primary" }}
            >
              {headerElement("user-1", () => "user-1")}
            </MobileTileOpenTargetContext.Provider>
          </EpicSessionContext>
        </QueryClientProvider>,
      );
      const nav = screen.getByRole("navigation", { name: "Thread path" });
      const current = nav.querySelector('[aria-current="page"]');
      expect(current?.classList.contains("sr-only")).toBe(true);
      expect(
        nav.querySelector('[aria-current="page"]:not(.sr-only)'),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Show 1 more thread" }) !== null,
      ).toBe(folded);
      const bot = nav.querySelector("button");
      if (bot === null) throw new Error("missing phone bot button");
      expect(bot.textContent.trim()).toBe(folded ? "" : "Release helper");
      cleanup();
      coolAllEpics();
    }
  });

  it("keeps the current phone crumb when the tile is published or its external title differs", () => {
    for (const variant of ["published", "external-title"] as const) {
      warmEpic("task-1", nestedRows("ancestor-a"));
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      if (variant === "external-title") {
        const state = session.store.getState();
        const thread = state.chats.byId["thread-1"];
        session.store.setState({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              "thread-1": {
                ...thread,
                external: {
                  provider: "linear",
                  url: "https://linear.app/x/issue/ENG-1",
                  conversationId: "ENG-1",
                  title: "External title ENG-1 Rollback",
                },
              },
            },
          },
        });
      }
      const live = variant === "external-title";
      const expectedTitle = live
        ? "External title ENG-1 Rollback"
        : "Nested thread";
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={session}>
            <MobileTileOpenTargetContext.Provider
              value={{ tabId: "phone-tab", slot: "primary" }}
            >
              <CourierThreadHeader
                taskId="task-1"
                chatId="thread-1"
                sessionHostId="host-a"
                owner={{ hostId: "host-a", userId: "user-1" }}
                instanceId="phone-thread"
                live={live}
                sessionOwnerUserId="user-1"
                readSessionOwnerUserId={() => "user-1"}
              />
            </MobileTileOpenTargetContext.Provider>
          </EpicSessionContext>
        </QueryClientProvider>,
      );
      const visibleCurrent = container.querySelector(
        '[aria-current="page"]:not(.sr-only)',
      );
      expect(visibleCurrent?.textContent).toBe(expectedTitle);
      expect(
        screen.queryByRole("button", { name: "Open in Linear" }),
      ).toBeNull();
      cleanup();
      coolAllEpics();
    }
  });

  it("updates on ancestor archive and deletion, retaining the resolved suffix", () => {
    warmEpic("task-1", [
      ...nestedRows(null).slice(0, 1),
      chatProjection("ancestor-a", {
        title: "Ancestor A",
        parentId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
        hostId: "host-a",
        userId: "user-1",
        firstMessageAt: 1,
        createdAt: 2,
      }),
      chatProjection("thread-t", {
        title: "Thread T",
        parentId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
        hostId: "host-a",
        userId: "user-1",
        firstMessageAt: 1,
        createdAt: 3,
        originThreadId: "ancestor-a",
      }),
      chatProjection("thread-1", {
        title: "Nested thread",
        parentId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
        hostId: "host-a",
        userId: "user-1",
        firstMessageAt: 1,
        createdAt: 4,
        originThreadId: "thread-t",
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    handleHostIds.set(session, "host-a");
    session.store.setState({ chatRecordListAuthoritative: true });
    const view = render(headerTree(session, "user-1", () => "user-1"));
    let nav = screen.getByRole("navigation", { name: "Thread path" });
    expect(
      within(nav).getByRole("button", { name: "Show 1 more thread" }),
    ).toBeTruthy();

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "ancestor-a": { ...state.chats.byId["ancestor-a"], archivedAt: 10 },
          },
        },
      }));
    });
    nav = screen.getByRole("navigation", { name: "Thread path" });
    expect(
      within(nav).getByRole("button", { name: "Show 1 more thread" }),
    ).toBeTruthy();

    act(() => {
      session.store.setState((state) => ({
        chats: {
          allIds: state.chats.allIds.filter((id) => id !== "ancestor-a"),
          byId: Object.fromEntries(
            Object.entries(state.chats.byId).filter(
              ([id]) => id !== "ancestor-a",
            ),
          ),
        },
      }));
    });
    view.rerender(headerTree(session, "user-1", () => "user-1"));
    nav = screen.getByRole("navigation", { name: "Thread path" });
    expect(
      within(nav).queryByRole("button", { name: "Show 1 more thread" }),
    ).toBeNull();
    expect(
      within(nav).getByRole("button", { name: "Open Thread T" }),
    ).toBeTruthy();
  });

  it("opens the bot in the bots pane while keeping the current tile in the side pane", () => {
    warmEpic("task-1", nestedRows("ancestor-a"));
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openCurrentLast(tabId);
    const before = activePaneAndInstance(tabId);
    render(headerTree(session, "user-1", () => "user-1"));

    fireEvent.click(
      screen.getByRole("button", { name: "Open Release helper" }),
    );

    const after = activePaneAndInstance(tabId);
    expect(after.paneId).not.toBe(before.paneId);
    expect(after.instanceId).not.toBe("tile-1");
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("missing canvas state");
    const bot = Object.values(canvas.tilesByInstanceId).find(
      (tile) => tile?.id === "bot-1",
    );
    expect(bot?.instanceId).toBe(after.instanceId);
    expect(
      collectPanes(canvas.root).find((pane) => pane.id === canvas.activePaneId)
        ?.role,
    ).toBe("bots");
  });

  it("vetoes a bot press when its host changes on the connected button", () => {
    warmEpic("task-1", nestedRows("ancestor-a"));
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState((state) => ({
      chatRecordListAuthoritative: true,
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          "ancestor-a": {
            ...state.chats.byId["ancestor-a"],
            hostId: null,
            userId: null,
          },
          "thread-1": {
            ...state.chats.byId["thread-1"],
            hostId: null,
            userId: null,
          },
        },
      },
    }));
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    openCurrentLast(tabId);
    const before = activePaneAndInstance(tabId);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={session}>
          <CourierThreadHeader
            taskId="task-1"
            chatId="thread-1"
            sessionHostId="host-a"
            owner={{ hostId: null, userId: null }}
            instanceId="tile-1"
            live
            sessionOwnerUserId={null}
            readSessionOwnerUserId={() => null}
          />
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    const bot = screen.getByRole("button", { name: "Open Release helper" });
    bot.addEventListener(
      "click",
      () => {
        session.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              "bot-1": { ...state.chats.byId["bot-1"], hostId: "other-host" },
            },
          },
        }));
      },
      { once: true },
    );
    fireEvent.click(bot);

    expect(activePaneAndInstance(tabId)).toEqual(before);
  });

  it("opens the source in the side pane and activates its instance", () => {
    warmEpic("task-1", nestedRows("ancestor-a"));
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, {
      ...threadTile("ancestor-a", "foreign-owner-instance"),
      ownerUserId: "other-owner",
    });
    openCurrentLast(tabId);
    const startingCanvas = useEpicCanvasStore.getState();
    render(headerTree(session, "user-1", () => "user-1"));

    fireEvent.click(screen.getByRole("button", { name: "Open Ancestor A" }));

    const after = activePaneAndInstance(tabId);
    expect(after.instanceId).not.toBe("tile-1");
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("missing canvas state");
    const source = Object.values(canvas.tilesByInstanceId).find(
      (tile) => tile?.id === "ancestor-a",
    );
    expect(source?.instanceId).toBe(after.instanceId);

    useEpicCanvasStore.setState(startingCanvas, true);
    openThread("task-1", "ancestor-a", null);
    expect(activePaneAndInstance(tabId)).toEqual(after);
  });

  it("focuses an existing folded-menu destination in its other pane", async () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
    useEpicCanvasStore
      .getState()
      .openSidePaneTileInTab(
        tabId,
        threadTile("ancestor-a", "existing-ancestor-instance"),
      );
    openCurrentLast(tabId);
    const canvasBefore = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvasBefore === undefined) throw new Error("missing canvas state");
    const destinationPane = collectPanes(canvasBefore.root).find((pane) =>
      pane.tabInstanceIds.includes("existing-ancestor-instance"),
    );
    if (destinationPane === undefined)
      throw new Error("missing existing destination pane");
    render(headerTree(session, "user-1", () => "user-1"));
    const trigger = screen.getByRole("button", { name: "Show 1 more thread" });
    const user = userEvent.setup();
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Ancestor A" }));

    expect(activePaneAndInstance(tabId)).toEqual({
      paneId: destinationPane.id,
      instanceId: "existing-ancestor-instance",
    });
  });

  it("unmounts an open folded menu while its tile is hidden and restores it closed", async () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    const view = render(selectedHeaderTree(session, true));
    const trigger = screen.getByRole("button", { name: "Show 1 more thread" });
    const user = userEvent.setup();
    await user.click(trigger);
    expect(screen.getByRole("menuitem", { name: "Ancestor A" })).toBeTruthy();

    view.rerender(selectedHeaderTree(session, false));
    expect(screen.queryByRole("menu")).toBeNull();
    view.rerender(selectedHeaderTree(session, true));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show 1 more thread" }),
    ).toBeTruthy();
  });

  it.each(["Enter", "Space", "ArrowDown"] as const)(
    "opens the folded menu with %s and Escape restores the connected trigger",
    async (key) => {
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      render(headerTree(session, "user-1", () => "user-1"));
      const trigger = screen.getByRole("button", {
        name: "Show 1 more thread",
      });
      const user = userEvent.setup();
      trigger.focus();
      await user.keyboard(key === "Space" ? " " : `{${key}}`);
      expect(screen.getByRole("menuitem", { name: "Ancestor A" })).toBeTruthy();
      await user.keyboard("{Escape}");
      expect(document.activeElement).toBe(trigger);
    },
  );

  it("closes an all-disabled folded menu with Escape and restores its trigger", async () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    handleHostIds.set(session, "host-a");
    session.store.setState({ chatRecordListAuthoritative: true });
    act(() => setAside(session, ["ancestor-a"]));
    render(headerTree(session, "user-1", () => "user-1"));
    const trigger = screen.getByRole("button", { name: "Show 1 more thread" });
    const user = userEvent.setup();
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("menuitem", { name: /Ancestor A, Couldn't be updated/ }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows a set-aside folded thread disabled with its full status and makes a set-aside source text", async () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    handleHostIds.set(session, "host-a");
    session.store.setState({ chatRecordListAuthoritative: true });
    act(() => setAside(session, ["ancestor-a"]));
    const view = render(headerTree(session, "user-1", () => "user-1"));
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show 1 more thread" }),
    );
    const folded = screen.getByRole("menuitem", {
      name: /Ancestor A, Couldn't be updated/,
    });
    expect(folded.getAttribute("aria-disabled")).toBe("true");

    act(() => setAside(session, ["ancestor-a", "thread-t"]));
    view.rerender(headerTree(session, "user-1", () => "user-1"));
    expect(screen.getByText(/Thread T/).closest("span")?.textContent).toContain(
      ", Couldn't be updated",
    );
  });

  it("shows a pending source as text with its not-ready status", () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "thread-t": { ...state.chats.byId["thread-t"], pendingMove: true },
          },
        },
      }));
    });
    render(headerTree(session, "user-1", () => "user-1"));

    expect(screen.queryByRole("button", { name: "Open Thread T" })).toBeNull();
    const source = screen.getByText("Thread T");
    expect(source.closest("span")?.textContent).toContain(", Not ready yet");
    expect(source.closest("span")?.querySelector(".sr-only")).not.toBeNull();
  });

  it("shows a pending folded ancestor as a disabled menu item with its not-ready status", async () => {
    warmEpic("task-1", nestedMenuRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    session.store.setState({ chatRecordListAuthoritative: true });
    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "ancestor-a": {
              ...state.chats.byId["ancestor-a"],
              pendingMove: true,
            },
          },
        },
      }));
    });
    render(headerTree(session, "user-1", () => "user-1"));
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show 1 more thread" }),
    );
    const item = screen.getByRole("menuitem", {
      name: /Ancestor A, Not ready yet/,
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it.each(["source", "menu"] as const)(
    "vetoes a %s press when its connected row becomes pending move",
    async (target) => {
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openCurrentLast(tabId);
      const before = activePaneAndInstance(tabId);
      render(headerTree(session, "user-1", () => "user-1"));
      let pressable: HTMLElement;
      const pendingId = target === "source" ? "thread-t" : "ancestor-a";
      if (target === "source") {
        pressable = screen.getByRole("button", { name: "Open Thread T" });
      } else {
        const user = userEvent.setup();
        await user.click(
          screen.getByRole("button", { name: "Show 1 more thread" }),
        );
        pressable = screen.getByRole("menuitem", { name: "Ancestor A" });
      }
      pressable.addEventListener(
        "click",
        () => {
          session.store.setState((state) => ({
            chats: {
              ...state.chats,
              byId: {
                ...state.chats.byId,
                [pendingId]: {
                  ...state.chats.byId[pendingId],
                  pendingMove: true,
                },
              },
            },
          }));
        },
        { once: true },
      );
      fireEvent.click(pressable);

      expect(activePaneAndInstance(tabId)).toEqual(before);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("missing canvas state");
      expect(
        Object.values(canvas.tilesByInstanceId).some(
          (tile) => tile?.id === pendingId,
        ),
      ).toBe(false);
    },
  );

  it("lists folded levels oldest first and disables only a set-aside title", async () => {
    warmEpic("task-1", deepPathRows());
    const session = __getOpenEpicRegistryForTests().peek("task-1");
    if (session === null) throw new Error("missing open task fixture");
    handleHostIds.set(session, "host-a");
    session.store.setState({ chatRecordListAuthoritative: true });
    act(() => setAside(session, ["deep-3"]));
    render(headerTree(session, "user-1", () => "user-1"));
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show 4 more threads" }),
    );
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Ancestor 1",
      "Ancestor 2",
      "Ancestor 3, Couldn't be updated",
      "Ancestor 4",
    ]);
    expect(items[1]?.getAttribute("aria-disabled")).toBeNull();
    expect(items[2]?.getAttribute("aria-disabled")).toBe("true");
  });

  it.each(["bot", "source", "menu"] as const)(
    "vetoes a %s press when a native listener changes the live session owner",
    async (target) => {
      let liveOwnerUserId: string | null = "user-1";
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openCurrentLast(tabId);
      const before = activePaneAndInstance(tabId);
      render(headerTree(session, "user-1", () => liveOwnerUserId));

      let pressable: HTMLElement;
      if (target === "bot") {
        pressable = screen.getByRole("button", { name: "Open Release helper" });
      } else if (target === "source") {
        pressable = screen.getByRole("button", { name: "Open Thread T" });
      } else {
        const user = userEvent.setup();
        await user.click(
          screen.getByRole("button", { name: "Show 1 more thread" }),
        );
        pressable = screen.getByRole("menuitem", { name: "Ancestor A" });
      }
      pressable.addEventListener(
        "click",
        () => {
          liveOwnerUserId = "other-owner";
        },
        { once: true },
      );
      fireEvent.click(pressable);

      expect(activePaneAndInstance(tabId)).toEqual(before);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("missing canvas state");
      expect(
        Object.values(canvas.tilesByInstanceId).some(
          (tile) =>
            tile?.id === "bot-1" ||
            tile?.id === "ancestor-a" ||
            tile?.id === "thread-t",
        ),
      ).toBe(false);
    },
  );

  it.each(["another owner", "another host", "removed"] as const)(
    "vetoes a connected source press after its row is %s",
    (change) => {
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openCurrentLast(tabId);
      const before = activePaneAndInstance(tabId);
      render(headerTree(session, "user-1", () => "user-1"));
      const source = screen.getByRole("button", { name: "Open Thread T" });

      source.addEventListener(
        "click",
        () => {
          session.store.setState((state) => {
            if (change === "removed") {
              return {
                chats: {
                  allIds: state.chats.allIds.filter((id) => id !== "thread-t"),
                  byId: Object.fromEntries(
                    Object.entries(state.chats.byId).filter(
                      ([id]) => id !== "thread-t",
                    ),
                  ),
                },
              };
            }
            return {
              chats: {
                ...state.chats,
                byId: {
                  ...state.chats.byId,
                  "thread-t": {
                    ...state.chats.byId["thread-t"],
                    ...(change === "another owner"
                      ? { userId: "other-owner" }
                      : { hostId: "other-host" }),
                  },
                },
              },
            };
          });
        },
        { once: true },
      );
      fireEvent.click(source);

      expect(activePaneAndInstance(tabId)).toEqual(before);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("missing canvas state");
      expect(
        Object.values(canvas.tilesByInstanceId).some(
          (tile) => tile?.id === "thread-t",
        ),
      ).toBe(false);
    },
  );

  it.each(["another owner", "another host", "removed"] as const)(
    "vetoes a folded ancestor press after its row is %s",
    async (change) => {
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      session.store.setState({ chatRecordListAuthoritative: true });
      const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openCurrentLast(tabId);
      const before = activePaneAndInstance(tabId);
      render(headerTree(session, "user-1", () => "user-1"));
      const user = userEvent.setup();
      await user.click(
        screen.getByRole("button", { name: "Show 1 more thread" }),
      );
      const menuItem = screen.getByRole("menuitem", { name: "Ancestor A" });
      menuItem.addEventListener(
        "click",
        () => {
          session.store.setState((state) => {
            if (change === "removed") {
              return {
                chats: {
                  allIds: state.chats.allIds.filter(
                    (id) => id !== "ancestor-a",
                  ),
                  byId: Object.fromEntries(
                    Object.entries(state.chats.byId).filter(
                      ([id]) => id !== "ancestor-a",
                    ),
                  ),
                },
              };
            }
            return {
              chats: {
                ...state.chats,
                byId: {
                  ...state.chats.byId,
                  "ancestor-a": {
                    ...state.chats.byId["ancestor-a"],
                    ...(change === "another owner"
                      ? { userId: "other-owner" }
                      : { hostId: "other-host" }),
                  },
                },
              },
            };
          });
        },
        { once: true },
      );
      fireEvent.click(menuItem);

      expect(activePaneAndInstance(tabId)).toEqual(before);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("missing canvas state");
      expect(
        Object.values(canvas.tilesByInstanceId).some(
          (tile) => tile?.id === "ancestor-a",
        ),
      ).toBe(false);
    },
  );

  it.each([
    { closed: "archived", opens: true },
    { closed: "set-aside", opens: false },
  ] as const)(
    "a source press when its connected row becomes $closed opens it: $opens",
    ({ closed, opens }) => {
      warmEpic("task-1", nestedMenuRows());
      const session = __getOpenEpicRegistryForTests().peek("task-1");
      if (session === null) throw new Error("missing open task fixture");
      handleHostIds.set(session, "host-a");
      session.store.setState({ chatRecordListAuthoritative: true });
      const tabId = useEpicCanvasStore.getState().openEpicTab("task-1", "Task");
      openCurrentLast(tabId);
      const before = activePaneAndInstance(tabId);
      render(headerTree(session, "user-1", () => "user-1"));
      const source = screen.getByRole("button", { name: "Open Thread T" });

      source.addEventListener(
        "click",
        () => {
          if (closed === "archived") {
            session.store.setState((state) => ({
              chats: {
                ...state.chats,
                byId: {
                  ...state.chats.byId,
                  "thread-t": {
                    ...state.chats.byId["thread-t"],
                    archivedAt: 2,
                  },
                },
              },
            }));
          } else {
            setAside(session, ["thread-t"]);
          }
        },
        { once: true },
      );
      fireEvent.click(source);

      if (!opens) expect(activePaneAndInstance(tabId)).toEqual(before);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("missing canvas state");
      expect(
        Object.values(canvas.tilesByInstanceId).some(
          (tile) => tile?.id === "thread-t",
        ),
      ).toBe(opens);
    },
  );
});
