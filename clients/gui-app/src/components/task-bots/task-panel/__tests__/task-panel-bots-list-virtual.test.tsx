import { dispatchAction } from "@/lib/keybindings/dispatch";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { useMutation } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { epicMutationKeys } from "@/lib/query-keys";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { closeBotSettings } from "../../bot-settings-dialog-store";
import { drawnByTestId } from "./bot-marks-queries";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import * as chatPowers from "@/lib/bots-in-tasks/use-chat-powers";
import * as relativeTime from "@/lib/relative-time";
import * as taskThreadState from "../task-thread-state";
import type { VirtualRowPinStore } from "../task-panel-virtual-row-pins";
import {
  archived,
  EPIC_ID,
  HOST,
  OWNER,
  bot,
  botRow,
  botRowIds,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  setShowArchived,
  setWorking,
  botsListState,
  thread,
} from "./task-panel-bots-list-test-fixture";

const capturedPins = vi.hoisted(() => ({ stores: [] as VirtualRowPinStore[] }));
vi.mock("../task-panel-virtual-row-pins", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../task-panel-virtual-row-pins")>();
  return {
    ...actual,
    createVirtualRowPinStore: () => {
      const store = actual.createVirtualRowPinStore();
      capturedPins.stores.push(store);
      return store;
    },
  };
});

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);
const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: unknown) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));
const archiveSupport = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => archiveSupport.enabled,
}));
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (ownerHostId: string | null) => ownerHostId,
  }),
);
const archiveChat = vi.hoisted(() => ({
  send: vi.fn<(input: unknown) => Promise<unknown>>(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChat: () =>
    useMutation({
      mutationKey: epicMutationKeys.setChatArchived(),
      mutationFn: archiveChat.send,
    }),
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

function PaneActivity(props: { readonly children: ReactNode }): ReactNode {
  const [focused, setFocused] = useState(true);
  const focusedRef = useRef(focused);
  const otherPane = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    focusedRef.current = focused;
    if (!focused) otherPane.current?.focus();
  }, [focused]);
  return (
    <PaneFocusProbeContext.Provider value={() => focusedRef.current}>
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        {props.children}
        <button
          ref={otherPane}
          data-testid="pane-focus-toggle"
          type="button"
          onClick={() => setFocused((current) => !current)}
        >
          Other pane
        </button>
      </PaneSurfaceActivityContext.Provider>
    </PaneFocusProbeContext.Provider>
  );
}

function approvalOf(chatId: string): HostNotificationEntryV23 {
  return {
    id: `approval-${chatId}`,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: `approval-${chatId}`,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId,
      chatTitle: "Thread",
      taskTitle: "Task",
      approvalId: `approval-${chatId}`,
    },
  };
}

function askApprovalOf(chatIds: readonly string[]): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: chatIds.map(approvalOf), nextCursor: null },
    summary: { unreadCount: chatIds.length, attentionCount: 0 },
  });
}

/** Called with the chat's id each time a bot's or a thread's own row draws. */
function spyOnDrawnRows() {
  return vi.spyOn(chatPowers, "useChatRowPowers");
}

function settingsBots(): ChatProjection[] {
  return Array.from({ length: 120 }, (_, index) =>
    bot(`settings-${String(index).padStart(3, "0")}`, 120 - index),
  );
}

it("reads the coarse-pointer rule for the row menus once per list", () => {
  const countFor = (rowCount: number): number => {
    const originalMatchMedia = window.matchMedia.bind(window);
    let subscriptions = 0;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string): MediaQueryList => {
        const media = originalMatchMedia(query);
        if (query !== "(pointer: coarse)") return media;
        const addEventListener = media.addEventListener.bind(media);
        Object.defineProperty(media, "addEventListener", {
          configurable: true,
          value: (
            type: string,
            listener: EventListenerOrEventListenerObject,
            options: boolean | AddEventListenerOptions | undefined,
          ): void => {
            if (type === "change") subscriptions += 1;
            addEventListener(type, listener, options);
          },
        });
        return media;
      },
    });
    try {
      mountBotsList(settingsBots().slice(0, rowCount));
      expect(botRowIds()).toHaveLength(rowCount);
      return subscriptions;
    } finally {
      cleanupBotsListAfterEach();
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  };

  // One list read plus one `useDragSourceDisabled` read per row: 3 and 13.
  expect(countFor(2)).toBe(3);
  expect(countFor(12)).toBe(13);
});

beforeEach(() => {
  viewport.phone = false;
  capturedPins.stores.length = 0;
  archiveSupport.enabled = true;
  resetBotsListBeforeEach();
  tileNavigation.openTile.mockReset();
  archiveChat.send.mockReset();
});

afterEach(() => {
  cleanupBotsListAfterEach();
});

function listenForFocus(element: HTMLElement) {
  let resolveFocused!: () => void;
  const whenFocused = new Promise<void>((resolve) => {
    resolveFocused = resolve;
  });
  const onFocus = () => resolveFocused();
  const dispose = () => element.removeEventListener("focus", onFocus);
  element.addEventListener("focus", onFocus, { once: true });
  onTestFinished(dispose);
  return { whenFocused, dispose };
}

function previews() {
  const canvas =
    useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId];
  if (!canvas) throw new Error("No canvas");
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.previewTabId === null
      ? []
      : [canvas.tilesByInstanceId[pane.previewTabId]?.id],
  );
}

describe("virtual Bots rows", () => {
  async function chooseStatus(
    name: "Needs you" | "Failed" | "Unread",
  ): Promise<void> {
    const user = userEvent.setup();
    if (screen.queryByRole("menu") === null) {
      await user.click(screen.getByTestId("task-panel-bots-filter"));
      await screen.findByRole("menu");
    }
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: new RegExp(`^${name} ·`) }),
    );
  }

  it("keeps status-matched threads and workers of a listed bot out of fallback links", async () => {
    botsListState.unreadReplies = new Set(["matching-thread", "worker-00"]);
    mountBotsList([
      bot("root", 100),
      thread("matching-thread", "root", 99),
      ...Array.from({ length: 51 }, (_, at) =>
        chatProjection(`worker-${String(at).padStart(2, "0")}`, {
          title: `Worker ${String(at).padStart(2, "0")}`,
          userId: OWNER,
          hostId: HOST,
          chatKind: "agent",
          parentId: "root",
          createdAt: at + 1,
          updatedAt: at + 1,
        }),
      ),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    await chooseStatus("Unread");
    await userEvent.setup().keyboard("{Escape}");

    expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
      "Thread matching-thread",
    );
    expect(
      screen.getByTestId("task-panel-bot-row").getAttribute("data-chat-id"),
    ).toBe("root");
    expect(
      screen.queryByRole("button", {
        name: /Other chat · Thread matching-thread in Bot root/,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Worker · .*Open$/ }),
    ).toBeNull();
    expect(screen.queryAllByTestId("task-panel-worker-row")).toEqual([]);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show workers of Bot root" }));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).not.toContain("worker-00");
    expect(
      screen.queryByRole("button", { name: /^Worker · .*Open$/ }),
    ).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("worker-00");
    expect(
      screen.queryByRole("button", { name: /^Worker · .*Open$/ }),
    ).toBeNull();
  });

  it("keeps the status link for a matching worker whose root is not listed", async () => {
    botsListState.unreadReplies = new Set(["unlisted-worker"]);
    mountBotsList([
      bot("quiet-root", 100),
      chatProjection("unlisted-worker", {
        title: "Unlisted worker",
        userId: OWNER,
        hostId: HOST,
        chatKind: "agent",
        parentId: "quiet-root",
        createdAt: 1,
        updatedAt: 1,
      }),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    await chooseStatus("Unread");
    await userEvent.setup().keyboard("{Escape}");

    expect(screen.queryByTestId("task-panel-bot-row")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: /Worker · Unlisted worker in Bot quiet-root/,
      }),
    ).toBeTruthy();
  });

  it.each([true, false])(
    "keeps archived workers out of the filtered tree and their fallback with Show archived %s",
    async (showArchived) => {
      botsListState.unreadReplies = new Set([
        "matching-thread",
        "live-worker",
        "archived-worker",
      ]);
      mountBotsList([
        bot("archived-worker-root", 100),
        thread("matching-thread", "archived-worker-root", 99),
        chatProjection("live-worker", {
          title: "Live worker",
          userId: OWNER,
          hostId: HOST,
          chatKind: "agent",
          parentId: "archived-worker-root",
          createdAt: 2,
          updatedAt: 2,
        }),
        archived(
          chatProjection("archived-worker", {
            title: "Archived worker",
            userId: OWNER,
            hostId: HOST,
            chatKind: "agent",
            parentId: "archived-worker-root",
            createdAt: 1,
            updatedAt: 1,
          }),
        ),
      ]);
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );
      setShowArchived(showArchived);
      await chooseStatus("Unread");
      await userEvent.setup().keyboard("{Escape}");

      expect(
        screen.getByTestId("task-panel-bot-row").getAttribute("data-chat-id"),
      ).toBe("archived-worker-root");
      const shownWorkers = screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
      expect(shownWorkers).toContain("live-worker");
      expect(shownWorkers).not.toContain("archived-worker");
      expect(
        screen.queryByRole("button", { name: /Worker · Live worker/ }),
      ).toBeNull();
      expect(
        screen.getByRole("button", {
          name: /Archived · Archived worker in Bot archived-worker-root/,
        }),
      ).toBeTruthy();
    },
  );

  it("filters each status and their union once, and restores every row when all ticks clear", async () => {
    botsListState.unreadFailures = new Set(["failed"]);
    botsListState.unreadReplies = new Set(["unread"]);
    mountBotsList([
      bot("needs", 4),
      bot("failed", 3),
      bot("unread", 2),
      bot("quiet", 1),
    ]);
    act(() => askApprovalOf(["needs"]));
    try {
      const user = userEvent.setup();
      const trigger = screen.getByTestId("task-panel-bots-filter");
      expect(trigger.getAttribute("aria-label")).toBe("Filter bots");
      const openMenu = async () => {
        if (screen.queryByRole("menu") === null) {
          await user.click(trigger);
          await screen.findByRole("menu");
        }
      };
      await openMenu();
      expect(
        screen.getByRole("menuitemcheckbox", { name: "Needs you · 1" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("menuitemcheckbox", { name: "Failed · 1" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("menuitemcheckbox", { name: "Unread · 1" }),
      ).toBeTruthy();
      expect(new Set(botRowIds())).toEqual(
        new Set(["needs", "failed", "unread", "quiet"]),
      );

      const toggle = async (status: string) => {
        await openMenu();
        await user.click(
          screen.getByRole("menuitemcheckbox", {
            name: new RegExp(`^${status} ·`),
          }),
        );
      };
      await toggle("Needs you");
      expect(botRowIds()).toEqual(["needs"]);
      expect(trigger.getAttribute("aria-label")).toBe(
        "Filter bots, 1 filter active",
      );
      await toggle("Failed");
      expect(new Set(botRowIds())).toEqual(new Set(["needs", "failed"]));
      expect(trigger.getAttribute("aria-label")).toBe(
        "Filter bots, 2 filters active",
      );
      await toggle("Unread");
      expect(new Set(botRowIds())).toEqual(
        new Set(["needs", "failed", "unread"]),
      );
      expect(trigger.getAttribute("aria-label")).toBe(
        "Filter bots, 3 filters active",
      );
      expect(
        screen
          .getByRole("menuitemradio", { name: "My threads" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(botRowIds()).toHaveLength(new Set(botRowIds()).size);
      await toggle("Failed");
      expect(new Set(botRowIds())).toEqual(new Set(["needs", "unread"]));
      await toggle("Needs you");
      await toggle("Unread");
      expect(new Set(botRowIds())).toEqual(
        new Set(["needs", "failed", "unread", "quiet"]),
      );
      expect(trigger.getAttribute("aria-label")).toBe("Filter bots");
    } finally {
      __resetHostNotificationsStoreForTests();
    }
  });

  it("keeps zero-count ticks available until both are cleared, preserving thread and archive choices", async () => {
    botsListState.unreadFailures = new Set(["failed"]);
    botsListState.unreadReplies = new Set(["unread"]);
    const mounted = mountBotsList([
      bot("failed", 3),
      bot("unread", 2),
      bot("quiet", 1),
    ]);
    const user = userEvent.setup();
    const openMenu = async () => {
      if (screen.queryByRole("menu") === null) {
        await user.click(screen.getByTestId("task-panel-bots-filter"));
        await screen.findByRole("menu");
      }
    };
    await openMenu();
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Failed · 1" }),
    );
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Unread · 1" }),
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: "All threads" }),
    );
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      screen.getByTestId("task-panel-bots-filter").getAttribute("aria-label"),
    ).toBe("Filter bots, 4 filters active");

    act(() => {
      botsListState.unreadFailures = new Set();
      botsListState.unreadReplies = new Set();
      mounted.view.rerender(mounted.panelTree("visible"));
    });
    await openMenu();
    expect(
      screen.getByRole("menuitemcheckbox", {
        name: "Failed · 0",
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitemcheckbox", {
        name: "Unread · 0",
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("No bots or threads match the filter."),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-filter").getAttribute("aria-label"),
    ).toBe("Filter bots, 4 filters active");
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Failed · 0" }),
    );
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Unread · 0" }),
    );
    expect(new Set(botRowIds())).toEqual(
      new Set(["failed", "unread", "quiet"]),
    );
    expect(
      screen.getByTestId("task-panel-bots-filter").getAttribute("aria-label"),
    ).toBe("Filter bots, 2 filters active");
    expect(
      useTaskPanelStore.getState().threadFilterByTabId[botsListState.tabId],
    ).toBe("all");
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
  });

  it("keeps the other ticked status rows when one ticked status empties", async () => {
    botsListState.unreadFailures = new Set(["failed"]);
    botsListState.unreadReplies = new Set(["unread"]);
    const mounted = mountBotsList([
      bot("failed", 3),
      bot("unread", 2),
      bot("quiet", 1),
    ]);
    await chooseStatus("Failed");
    await chooseStatus("Unread");
    act(() => {
      botsListState.unreadFailures = new Set();
      mounted.view.rerender(mounted.panelTree("visible"));
    });
    expect(botRowIds()).toEqual(["unread"]);
  });

  it("publishes the focused row pin and releases it on list unmount", () => {
    taskPanelLayout.setViewport(240);
    mountBotsList(
      Array.from({ length: 100 }, (_, index) =>
        bot(`focus-${String(index).padStart(3, "0")}`, 100 - index),
      ),
    );
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior focus row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("focus row has no virtual key");
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(false);
    const changes: boolean[] = [];
    const unsubscribe = store.subscribe(() =>
      changes.push(store.getSnapshot().has(key)),
    );
    try {
      const title = within(row).getByRole("button", { name: /^Bot focus-/ });
      act(() => title.focus());
      expect(document.activeElement).toBe(title);
      expect(changes).toContain(true);
      expect(store.getSnapshot().has(key)).toBe(true);
      cleanup();
      expect(changes).toContain(false);
      expect(store.getSnapshot().has(key)).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it("retains Settings and a pending Unarchive through Suspense, then releases pins when the list is removed", async () => {
    taskPanelLayout.setViewport(240);
    setShowArchived(true);
    let releaseUnarchive: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      releaseUnarchive = () => resolve({ updated: true, outcome: "applied" });
    });
    archiveChat.send.mockReturnValue(held);
    const { view, panelTree } = mountBotsList([
      ...settingsBots(),
      archived(bot("settings-archived", 1)),
    ]);
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    const archivedKey = "archived:settings-archived";
    let sawEmptySnapshot = false;
    const unsubscribe = store.subscribe(() => {
      const snapshot = store.getSnapshot();
      if (snapshot.size === 0) sawEmptySnapshot = true;
    });
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      unsubscribe();
      releaseUnarchive();
      closeBotSettings();
    };
    onTestFinished(cleanup);
    try {
      taskPanelLayout.scrollTo(6_000);
      const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
      const user = userEvent.setup();
      await user.click(
        within(archivedRow).getByTestId("epic-sidebar-more-settings-archived"),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Unarchive" }),
      );
      await waitFor(() => expect(archiveChat.send).toHaveBeenCalledTimes(1));
      expect(store.getSnapshot().has(archivedKey)).toBe(true);
      taskPanelLayout.scrollTo(960);
      const rows = screen.getAllByTestId("task-panel-bot-row");
      const row = rows.at(1);
      if (row === undefined) throw new Error("no interior settings row");
      const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      if (key === undefined) throw new Error("settings row has no virtual key");
      const chatId = row.dataset.chatId;
      if (chatId === undefined) throw new Error("settings row has no chat id");
      await user.click(within(row).getByTestId(`epic-sidebar-more-${chatId}`));
      await user.click(
        await screen.findByRole("menuitem", { name: "Edit bot" }),
      );
      await screen.findByRole("dialog");
      expect(archivedRow.contains(document.activeElement)).toBe(false);
      expect(store.getSnapshot().has(archivedKey)).toBe(true);
      const trigger = within(row).getByTestId(`epic-sidebar-more-${chatId}`);
      taskPanelLayout.scrollTo(4_800);
      expect(row.isConnected).toBe(true);
      const focusReturn = listenForFocus(trigger);
      try {
        await user.click(screen.getByRole("button", { name: "Close" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await focusReturn.whenFocused;
        expect(document.activeElement).toBe(trigger);
      } finally {
        focusReturn.dispose();
      }
      await user.click(trigger);
      await user.click(
        await screen.findByRole("menuitem", { name: "Edit bot" }),
      );
      const dialog = await screen.findByRole("dialog");
      expect(store.getSnapshot().has(key)).toBe(true);
      view.rerender(panelTree("suspended"));
      await screen.findByTestId("bots-suspense-fallback");
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(archivedKey)).toBe(true);
      view.rerender(panelTree("visible"));
      await waitFor(() =>
        expect(screen.queryByTestId("bots-suspense-fallback")).toBeNull(),
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(archivedKey)).toBe(true);
      sawEmptySnapshot = false;
      view.rerender(panelTree("unmounted"));
      expect(sawEmptySnapshot).toBe(true);
      expect(store.getSnapshot().size).toBe(0);
      expect(screen.getByRole("dialog")).toBe(dialog);
    } finally {
      cleanup();
    }
  });

  it("releases the Settings row after its pane loses focus and Settings closes", async () => {
    taskPanelLayout.setViewport(240);
    const { view, panelTree } = mountBotsList(settingsBots());
    view.rerender(<PaneActivity>{panelTree("visible")}</PaneActivity>);
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("settings row has no virtual key");
    const user = userEvent.setup();
    await user.click(
      within(row).getByRole("button", { name: /^Bot actions for / }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Edit bot" }));
    await screen.findByRole("dialog");
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(true);
    taskPanelLayout.scrollTo(4_800);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(row.isConnected).toBe(true);
    expect(store.getSnapshot().has(key)).toBe(true);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => closeBotSettings());
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(store.getSnapshot().has(key)).toBe(false);
  });

  it("tabs past set-aside bots to an archived one far below that cannot be unarchived now: to its name, or to its menu when it is set aside too", async () => {
    archiveSupport.enabled = false;
    taskPanelLayout.setViewport(240);
    setShowArchived(true);
    const live = Array.from({ length: 60 }, (_, index) =>
      bot(`set-aside-${String(index).padStart(2, "0")}`, 100 - index),
    );
    mountBotsList([...live, archived(bot("archived-focus", 1))]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const setAside = (chatIds: ReadonlyArray<string>): void => {
      act(() => {
        handle.store.setState({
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
                ownerUserId: OWNER,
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
      });
    };
    const add = screen.getByRole("button", { name: "Add a bot" });
    const user = userEvent.setup();

    const liveIds = live.map((chat) => chat.id);
    setAside(liveIds);
    // The rows above it are not drawn, so the list alone keeps it in reach.
    expect(botRowIds()).not.toContain("set-aside-59");
    add.focus();
    await user.tab();
    expect(document.activeElement).toBe(
      screen
        .getByTestId("task-panel-archived-bot-row")
        .querySelector('[data-slot="task-panel-bot-open"]'),
    );

    setAside([...liveIds, "archived-focus"]);
    add.focus();
    expect(botRowIds()).not.toContain("set-aside-59");
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByTestId("epic-sidebar-more-archived-focus"),
    );
  });

  it("points to unread rows beyond the viewport even when overscan mounts them", () => {
    taskPanelLayout.setViewport(240);
    const bots = Array.from({ length: 30 }, (_, index) =>
      bot(`edge-${String(index).padStart(2, "0")}`, 30 - index),
    );
    botsListState.unreadReplies = new Set(["edge-07"]);
    mountBotsList(bots);
    expect(screen.getByRole("button", { name: "↓ 1 unread" })).toBeTruthy();
    taskPanelLayout.scrollTo(288);
    expect(screen.queryByRole("button", { name: /[↑↓] 1 unread/ })).toBeNull();
    taskPanelLayout.scrollTo(576);
    expect(screen.getByRole("button", { name: "↑ 1 unread" })).toBeTruthy();
  });

  it("skips a moving chat when advancing to the next unread reply", () => {
    botsListState.unreadReplies = new Set(["moving", "available"]);
    mountBotsList([
      { ...bot("moving", 20), pendingMove: true },
      bot("available", 10),
    ]);
    act(() => {
      dispatchAction("attention.next", stubRouter);
    });
    expect(previews()).toEqual(["available"]);
  });

  it.each([
    ["all", "skippable"],
    ["worth-reading", "must-read"],
  ] as const)(
    "takes the next unread shortcut, with %s chosen, to the %s reply first",
    (highlightUnread, chatId) => {
      botsListState.skippableReplies = new Set(["skippable"]);
      botsListState.unreadReplies = new Set(["must-read"]);
      mountBotsList([bot("skippable", 20), bot("must-read", 10)]);
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });

      act(() => {
        dispatchAction("attention.unread", stubRouter);
      });

      expect(previews()).toEqual([chatId]);
    },
  );

  it.each([
    ["attention.unread", "unread"],
    ["attention.needsYou", "needs"],
  ] as const)(
    "adds a shortcut's status to the active filter when opening %s",
    async (action, chatId) => {
      botsListState.unreadFailures = new Set(["failed"]);
      botsListState.unreadReplies = new Set(["unread"]);
      mountBotsList([bot("failed", 3), bot("unread", 2), bot("needs", 1)]);
      try {
        if (action === "attention.needsYou")
          act(() => askApprovalOf(["needs"]));
        await chooseStatus("Failed");
        act(() => {
          expect(dispatchAction(action, stubRouter)).toBe(true);
        });
        expect(previews()).toEqual([chatId]);
        expect(
          screen
            .getByTestId("task-panel-bots-filter")
            .getAttribute("aria-label"),
        ).toBe("Filter bots, 2 filters active");
        expect(new Set(botRowIds())).toEqual(new Set(["failed", chatId]));
      } finally {
        __resetHostNotificationsStoreForTests();
      }
    },
  );

  it("reuses the active preview for consecutive offscreen replies", () => {
    taskPanelLayout.setViewport(240);
    botsListState.unreadReplies = new Set(["edge-00", "edge-29"]);
    mountBotsList(
      Array.from({ length: 30 }, (_, index) =>
        bot(`edge-${String(index).padStart(2, "0")}`, 30 - index),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "↓ 1 unread" }));
    expect(previews()).toEqual(["edge-29"]);
    taskPanelLayout.scrollTo(960);
    fireEvent.click(screen.getByRole("button", { name: "↑ 1 unread" }));
    expect(previews()).toEqual(["edge-00"]);
  });

  it("filters matching chats through the menu without changing archive visibility or losing parent context", async () => {
    botsListState.starters = { pending: "system", quiet: "system" };
    botsListState.unreadReplies = new Set(["pending", "archived", "worker"]);
    botsListState.unreadFailures = new Set(["failed"]);
    mountBotsList([
      bot("parent", 1),
      bot("failed", 2),
      bot("quiet-bot", 3),
      thread("pending", "parent", 4),
      thread("quiet", "parent", 5),
      archived(bot("archived", 6)),
      archived(bot("old", 2)),
      { ...bot("worker", 3), chatKind: "agent", parentId: "quiet-bot" },
    ]);
    const initial = botRowIds();
    const archiveVisibility =
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID];
    await chooseStatus("Failed");
    await chooseStatus("Unread");
    await userEvent.setup().keyboard("{Escape}");
    expect(botRowIds()).toEqual(["failed", "parent"]);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(archiveVisibility);
    expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
      "Thread pending",
    );
    expect(
      screen.getByRole("button", { name: /^Archived · Bot archived.*Open$/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Worker · Bot worker.*Open$/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Archived · Bot old.*Open$/ }),
    ).toBeNull();
    await chooseStatus("Failed");
    await chooseStatus("Unread");
    await userEvent.setup().keyboard("{Escape}");
    expect(botRowIds()).toEqual(initial);
    expect(
      screen.queryByRole("button", { name: /^Archived · Bot archived.*Open$/ }),
    ).toBeNull();
  });

  it("lists a bot-started unread thread and reveals an archived completion when Unread is selected", async () => {
    botsListState.starters = { pending: "system", quiet: "system" };
    botsListState.unreadReplies = new Set(["pending", "archived"]);
    mountBotsList([
      bot("parent", 1),
      thread("pending", "parent", 4),
      thread("quiet", "parent", 5),
      archived(bot("archived", 2)),
    ]);
    expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
      "Thread pending",
    );
    expect(
      screen.queryByRole("button", { name: /^Archived · Bot archived.*Open$/ }),
    ).toBeNull();
    await chooseStatus("Unread");
    await userEvent.setup().keyboard("{Escape}");
    expect(
      screen.getAllByRole("button", {
        name: /^Archived · Bot archived.*Open$/,
      }),
    ).toHaveLength(1);
  });

  it("bolds a bot and a thread only for their own unread replies", () => {
    botsListState.unreadReplies = new Set(["bot-unread", "thread-unread"]);
    mountBotsList([
      bot("bot-unread", 100),
      bot("bot-read", 100),
      thread("thread-unread", "bot-unread", 100),
      thread("thread-read", "bot-unread", 100),
    ]);

    const botNames = screen.getAllByTestId("task-panel-bot-row");
    const threadRows = screen.getAllByTestId("task-panel-thread-row");
    const unreadBot = botNames.find((row) =>
      row.textContent.includes("bot-unread"),
    );
    const readBot = botNames.find((row) =>
      row.textContent.includes("bot-read"),
    );
    const unreadThread = threadRows.find((row) =>
      row.textContent.includes("thread-unread"),
    );
    const readThread = threadRows.find((row) =>
      row.textContent.includes("thread-read"),
    );
    if (
      unreadBot === undefined ||
      readBot === undefined ||
      unreadThread === undefined ||
      readThread === undefined
    ) {
      throw new Error("expected bot and thread rows to be mounted");
    }
    const unreadBotName = within(unreadBot).getByRole("button", {
      name: "Bot bot-unread, unread",
    });
    const readBotName = within(readBot).getByRole("button", {
      name: "Bot bot-read",
    });
    expect(unreadBotName.className).toContain("font-bold");
    expect(within(unreadBot).getByTestId("bot-activity-word").textContent).toBe(
      "Replied",
    );
    expect(unreadBot.querySelector(".bg-info")).toBeNull();
    expect(unreadBotName.className).not.toContain("font-semibold");
    expect(readBotName.className).not.toContain("font-bold");
    expect(readBotName.className).not.toContain("font-semibold");
    expect(unreadThread.className).toContain("font-bold");
    expect(unreadThread.className).not.toContain("font-semibold");
    expect(
      unreadThread.getAttribute("aria-label") ?? unreadThread.textContent,
    ).toContain(", unread");
    expect(readThread.className).not.toContain("font-bold");
    expect(readThread.className).not.toContain("font-semibold");
  });

  it("draws only the rows of the bot whose chat was renamed", () => {
    const drawn = spyOnDrawnRows();
    try {
      const renamed = thread("renamed-thread", "one", 90);
      mountBotsList([
        bot("one", 100),
        renamed,
        bot("two", 80),
        thread("other-thread", "two", 70),
        bot("three", 60),
      ]);
      expect(botRowIds()).toHaveLength(3);
      drawn.mockClear();

      act(() => {
        __getOpenEpicRegistryForTests()
          .peek(EPIC_ID)
          ?.store.setState(({ chats }) => ({
            chats: {
              ...chats,
              byId: {
                ...chats.byId,
                [renamed.id]: { ...renamed, title: "New name" },
              },
            },
          }));
      });

      expect(screen.getByText("New name")).toBeTruthy();
      expect(new Set(drawn.mock.calls.map(([chatId]) => chatId))).toEqual(
        new Set(["one", "renamed-thread"]),
      );
    } finally {
      drawn.mockRestore();
    }
  });

  it.each(["mine", "all"] as const)(
    "draws only the rows of the bot whose thread needs attention under the filter %s",
    (filter) => {
      const drawn = spyOnDrawnRows();
      try {
        const chats = [
          bot("one", 100),
          // Started by the bot, so "mine" lists it only while it needs the person.
          thread("asking", "one", 90),
          bot("two", 80),
          thread("other-thread", "two", 70),
        ];
        botsListState.starters = {
          asking: "one",
          "other-thread": OWNER,
        };
        mountBotsList(chats);
        act(() => {
          useTaskPanelStore
            .getState()
            .setThreadFilter(botsListState.tabId, filter);
        });
        expect(screen.queryByText("Thread asking") === null).toBe(
          filter === "mine",
        );
        drawn.mockClear();

        act(() => {
          askApprovalOf(["asking"]);
        });

        expect(screen.getByText("Thread asking")).toBeTruthy();
        expect(new Set(drawn.mock.calls.map(([chatId]) => chatId))).toEqual(
          new Set(["one", "asking"]),
        );
      } finally {
        drawn.mockRestore();
        __resetHostNotificationsStoreForTests();
      }
    },
  );

  it("draws only the added bot's rows when one more chat matches the status filter", async () => {
    const drawn = spyOnDrawnRows();
    try {
      mountBotsList([
        bot("one", 100),
        thread("asking", "one", 90),
        bot("two", 80),
        thread("asks-later", "two", 70),
        bot("quiet", 60),
      ]);
      act(() => {
        askApprovalOf(["asking"]);
      });
      await chooseStatus("Needs you");
      expect(botRowIds()).toEqual(["one"]);
      drawn.mockClear();

      act(() => {
        askApprovalOf(["asking", "asks-later"]);
      });

      expect(botRowIds()).toEqual(["one", "two"]);
      expect(new Set(drawn.mock.calls.map(([chatId]) => chatId))).toEqual(
        new Set(["two", "asks-later"]),
      );
    } finally {
      drawn.mockRestore();
      __resetHostNotificationsStoreForTests();
    }
  });

  it("subscribes the bot activity, but not its mounted thread rows, to the clock", () => {
    const clock = vi.spyOn(relativeTime, "useSampledNow");
    const activity = vi.spyOn(taskThreadState, "botActivityParts");
    try {
      mountBotsList([
        bot("clock", 100),
        ...Array.from({ length: 30 }, (_, index) => ({
          ...thread(`clock-${index}`, "clock", 100 + index),
          createdAt: [29, 30][index] ?? 30 - index,
        })),
      ]);
      const rows = screen.getAllByTestId("task-panel-thread-row");
      expect(rows).toHaveLength(30);
      const own = botRow("clock");
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Idle",
      );
      expect(clock.mock.calls.length).toBeGreaterThan(0);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 1 },
            "clock-0": { lastSeenAt: 1_000 },
          },
        }));
      });
      const readCalls = clock.mock.calls.length;
      expect(readCalls).toBe(0);
      expect(readCalls).toBe(activity.mock.calls.length);
      expect(
        screen.getAllByTestId("task-panel-thread-row")[1]?.className,
      ).not.toContain("font-bold");
      expect(
        screen.getAllByTestId("task-panel-thread-row")[1]?.className,
      ).not.toContain("font-semibold");
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 2 },
            "clock-0": { lastSeenAt: 1 },
          },
        }));
      });
      expect(clock.mock.calls.length).toBe(readCalls);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Idle",
      );
      const updated = screen.getAllByTestId("task-panel-thread-row");
      expect(updated[0]?.textContent).toContain("Thread clock-1");
      expect(updated[1]?.textContent).toContain("Thread clock-0");
      expect(updated[1]?.className).not.toContain("font-bold");
      expect(updated[1]?.className).not.toContain("font-semibold");
    } finally {
      clock.mockRestore();
      activity.mockRestore();
    }
  });

  it("windows a large list and remounts a bot with its current activity", () => {
    const count = 3_594;
    taskPanelLayout.setViewport(240);
    mountBotsList(
      Array.from({ length: count }, (_, index) =>
        bot(`bulk-${String(index).padStart(4, "0")}`, count - index),
      ),
    );
    const initial = botRowIds();
    expect(initial.length).toBeGreaterThan(0);
    expect(initial.length).toBeLessThan(80);
    taskPanelLayout.scrollTo(11_000);
    const moved = botRowIds();
    expect(moved.length).toBeLessThan(80);
    expect(moved).not.toEqual(initial);
    const id = moved.find((candidate) => !initial.includes(candidate));
    if (id === undefined) throw new Error("no bot entered the viewport");
    const previous = botRow(id);
    taskPanelLayout.scrollTo(0);
    expect(previous.isConnected).toBe(false);
    setWorking([id]);
    expect(botRowIds()).not.toContain(id);
    taskPanelLayout.scrollTo(11_000);
    const remounted = botRow(id);
    expect(remounted).not.toBe(previous);
    expect(drawnByTestId(remounted, "bot-activity-word")[0]?.textContent).toBe(
      "Working",
    );
  });
});

describe('closing Bot settings opened from a row\'s "…"', () => {
  /**
   * WebKit does not focus a button a person taps, so focus sits on another
   * control when the "…" is pressed. Its pointerdown opens the menu without
   * moving focus to it, then Edit bot opens Bot settings.
   */
  async function openSettingsUnfocused(row: HTMLElement): Promise<HTMLElement> {
    const chatId = row.dataset.chatId;
    if (chatId === undefined) throw new Error("bot row has no chat id");
    const more = within(row).getByTestId(`epic-sidebar-more-${chatId}`);
    const elsewhere = screen.getByTestId("task-panel-bots-filter");
    act(() => elsewhere.focus());
    expect(document.activeElement).toBe(elsewhere);
    expect(document.activeElement).not.toBe(more);
    fireEvent.pointerDown(more, { button: 0 });
    await userEvent
      .setup()
      .click(await screen.findByRole("menuitem", { name: "Edit bot" }));
    return within(row).getByTestId(`epic-sidebar-more-${chatId}`);
  }

  const CLOSES = [
    {
      how: "the X",
      close: async (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Close" })),
    },
    {
      how: "Escape",
      close: async (user: UserEvent) => user.keyboard("{Escape}"),
    },
  ] as const;

  describe.each([
    { surface: "dialog", phone: false },
    { surface: "bottom sheet on a phone", phone: true },
  ])("as a $surface", ({ phone }) => {
    it.each(CLOSES)(
      'returns focus to the "…" that was pressed without focus on $how',
      async ({ close }) => {
        viewport.phone = phone;
        mountBotsList([bot("settings-000", 120), bot("settings-001", 119)]);
        const more = await openSettingsUnfocused(
          screen.getAllByTestId("task-panel-bot-row")[0],
        );
        await screen.findByRole("dialog");
        const focusReturn = listenForFocus(more);
        try {
          await close(userEvent.setup());
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await focusReturn.whenFocused;
          expect(document.activeElement).toBe(more);
        } finally {
          focusReturn.dispose();
        }
      },
    );
  });

  it('returns focus to the "…" of a row scrolled out of the window while Settings was open', async () => {
    taskPanelLayout.setViewport(240);
    mountBotsList(settingsBots());
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const more = await openSettingsUnfocused(row);
    await screen.findByRole("dialog");
    taskPanelLayout.scrollTo(4_800);
    expect(row.isConnected).toBe(true);
    const focusReturn = listenForFocus(more);
    try {
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await focusReturn.whenFocused;
      expect(document.activeElement).toBe(more);
    } finally {
      focusReturn.dispose();
    }
  });
});
