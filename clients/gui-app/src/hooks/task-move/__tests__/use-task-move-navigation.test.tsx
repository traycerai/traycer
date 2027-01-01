import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoveRemedy } from "@/lib/task-move/task-move-reason";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";

type RouterListener = (event: {
  readonly toLocation: { readonly pathname: string };
}) => void;

const harness = vi.hoisted(() => {
  const beforeNavigate = new Set<RouterListener>();
  const resolved = new Set<RouterListener>();
  const registryListeners = new Set<() => void>();
  const storeListeners = new Set<() => void>();
  let snapshotLoaded = false;
  let chatsById: Record<string, object> = {};
  let handle: {
    readonly hostId: string;
    readonly store: {
      getState: () => {
        readonly snapshotLoaded: boolean;
        readonly chats: { readonly byId: Record<string, object> };
      };
      subscribe: (listener: () => void) => () => void;
    };
  } | null = null;
  const location = { pathname: "/epics/history-task/history-tab" };
  const registry = {
    peek: (taskId: string) => (taskId === "task-history" ? handle : null),
    subscribe: (listener: () => void) => {
      registryListeners.add(listener);
      return () => registryListeners.delete(listener);
    },
  };
  return {
    beforeNavigate,
    resolved,
    registryListeners,
    storeListeners,
    registry,
    location,
    setSnapshotLoaded: (ready: boolean) => {
      snapshotLoaded = ready;
      for (const listener of [...storeListeners]) listener();
    },
    setChatsById: (rows: Record<string, object>) => {
      chatsById = rows;
    },
    mountSession: () => {
      handle = {
        hostId: "host-session",
        store: {
          getState: () => ({ snapshotLoaded, chats: { byId: chatsById } }),
          subscribe: (listener) => {
            storeListeners.add(listener);
            return () => storeListeners.delete(listener);
          },
        },
      };
      for (const listener of [...registryListeners]) listener();
    },
    unmountSession: () => {
      handle = null;
      for (const listener of [...registryListeners]) listener();
    },
    router: {
      state: { location },
      subscribe: (event: string, listener: RouterListener) => {
        const listeners =
          event === "onBeforeNavigate" ? beforeNavigate : resolved;
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    activateTabIntent: vi.fn(),
    closeSystemOverlay: vi.fn(),
    openTaskChatInPane: vi.fn(),
    showTaskPanel: vi.fn(),
    setShowWorkers: vi.fn(),
    clearSearch: vi.fn(),
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => harness.router,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: harness.activateTabIntent,
}));
vi.mock("@/lib/settings-navigation", () => ({
  closeSystemOverlay: harness.closeSystemOverlay,
}));
vi.mock("@/lib/bots-in-tasks/open-task-pane", () => ({
  openTaskChatInPane: harness.openTaskChatInPane,
}));
vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  showTaskPanel: harness.showTaskPanel,
}));
vi.mock("@/stores/task-bots/task-panel-store", () => ({
  useTaskPanelStore: {
    getState: () => ({
      setShowWorkers: harness.setShowWorkers,
      clearSearch: harness.clearSearch,
    }),
  },
}));
vi.mock("@/lib/registries/epic-session-registry", () => ({
  getOpenEpicRegistry: () => harness.registry,
}));
vi.mock("@/lib/tab-navigation/intents", () => ({
  openEpicFromListIntent: (input: unknown) => input,
}));

const { useTaskMoveNavigation } = await import("../use-task-move-navigation");

const TASK_ID = "task-history";
type ChatRemedy = Extract<MoveRemedy, { readonly chat: unknown }>;
const CHAT = {
  chatId: "chat-from-history",
  title: "Named bot from History",
  hostId: "host-owner",
  ownerUserId: "owner-user",
  isPrivate: false,
  providerId: null,
  parentChatId: null,
  chatKind: "bot" as const,
  appearance: null,
  publishedAt: null,
};

function action(label: "Open chat" | "Open bot" | "See chats"): ChatRemedy {
  return { label, chat: CHAT };
}

function openTaskTab(): string {
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTab(TASK_ID, "History task");
  harness.location.pathname = `/epics/${TASK_ID}/${tabId}`;
  return tabId;
}

function navigate(pathname: string): void {
  for (const listener of [...harness.beforeNavigate])
    listener({ toLocation: { pathname } });
  harness.location.pathname = pathname;
  for (const listener of [...harness.resolved])
    listener({ toLocation: { pathname } });
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSidebarNodeRevealStore.setState(
    useSidebarNodeRevealStore.getInitialState(),
    true,
  );
  harness.location.pathname = "/epics";
  harness.setSnapshotLoaded(false);
  harness.unmountSession();
  harness.beforeNavigate.clear();
  harness.resolved.clear();
  harness.registryListeners.clear();
  harness.storeListeners.clear();
  for (const mock of [
    harness.activateTabIntent,
    harness.closeSystemOverlay,
    harness.openTaskChatInPane,
    harness.showTaskPanel,
    harness.setShowWorkers,
    harness.clearSearch,
  ])
    mock.mockClear();
  harness.activateTabIntent.mockReturnValue(true);
  harness.setChatsById({});
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  harness.unmountSession();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSidebarNodeRevealStore.setState(
    useSidebarNodeRevealStore.getInitialState(),
    true,
  );
});

describe("task move chat remedies", () => {
  it.each([
    { label: "Open chat" as const, role: "threads" as const },
    { label: "Open bot" as const, role: "bots" as const },
  ])(
    "opens the exact History chat for $label on the ready task session",
    ({ label, role }) => {
      const view = renderHook(() =>
        useTaskMoveNavigation(TASK_ID, "History task"),
      );

      act(() => view.result.current(action(label)));
      expect(harness.closeSystemOverlay).toHaveBeenCalledOnce();
      expect(harness.activateTabIntent).toHaveBeenCalledOnce();
      const tabId = openTaskTab();
      navigate(harness.location.pathname);
      expect(harness.openTaskChatInPane).not.toHaveBeenCalled();

      act(() => harness.mountSession());
      expect(harness.openTaskChatInPane).not.toHaveBeenCalled();

      act(() => harness.setSnapshotLoaded(true));

      expect(harness.openTaskChatInPane).toHaveBeenCalledExactlyOnceWith(
        {
          taskId: TASK_ID,
          chatId: "chat-from-history",
          name: "Named bot from History",
          ownerHostId: "host-owner",
          ownerUserId: "owner-user",
          sessionHostId: "host-session",
        },
        null,
        role,
      );
      expect(useEpicCanvasStore.getState().activeTabId).toBe(tabId);
    },
  );

  it("cancels a pending chat open when navigation leaves the destination", () => {
    const view = renderHook(() =>
      useTaskMoveNavigation(TASK_ID, "History task"),
    );
    act(() => view.result.current(action("Open chat")));
    const tabId = openTaskTab();
    navigate(`/epics/${TASK_ID}/${tabId}`);
    act(() => harness.mountSession());

    navigate("/settings");
    act(() => harness.setSnapshotLoaded(true));
    expect(harness.openTaskChatInPane).not.toHaveBeenCalled();
  });

  it("reveals the named bot in an already-open task's chat list without opening its transcript", () => {
    const view = renderHook(() =>
      useTaskMoveNavigation(TASK_ID, "History task"),
    );
    const tabId = openTaskTab();
    act(() => harness.mountSession());
    harness.setChatsById({
      "chat-from-history": {
        id: "chat-from-history",
        hostId: "host-owner",
        userId: "owner-user",
      },
    });
    act(() => harness.setSnapshotLoaded(true));

    act(() => view.result.current(action("See chats")));

    expect(harness.activateTabIntent).not.toHaveBeenCalled();
    expect(harness.showTaskPanel).toHaveBeenCalledExactlyOnceWith(
      TASK_ID,
      "bots",
      "all",
    );
    expect(harness.setShowWorkers).toHaveBeenCalledExactlyOnceWith(tabId, true);
    expect(harness.clearSearch).toHaveBeenCalledExactlyOnceWith(tabId);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toMatchObject({ nodeId: "chat-from-history", localChat: true });
    expect(harness.openTaskChatInPane).not.toHaveBeenCalled();
  });

  it.each([
    { userId: "someone-else", hostId: "host-owner" },
    { userId: "owner-user", hostId: "another-host" },
    { userId: "owner-user", hostId: "host-owner", id: "another-chat" },
  ])(
    "does not reveal a See chats remedy when its loaded row differs: %#",
    (row) => {
      const view = renderHook(() =>
        useTaskMoveNavigation(TASK_ID, "History task"),
      );
      const tabId = openTaskTab();
      act(() => harness.mountSession());
      harness.setChatsById({
        "chat-from-history": {
          id: "chat-from-history",
          ...row,
        },
      });
      act(() => harness.setSnapshotLoaded(true));

      act(() => view.result.current(action("See chats")));

      expect(harness.showTaskPanel).toHaveBeenCalledExactlyOnceWith(
        TASK_ID,
        "bots",
        "all",
      );
      expect(harness.setShowWorkers).toHaveBeenCalledExactlyOnceWith(
        tabId,
        true,
      );
      expect(harness.clearSearch).toHaveBeenCalledExactlyOnceWith(tabId);
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
      ).toBeUndefined();
    },
  );

  it("does not open Bots when the task session never becomes ready", () => {
    vi.useFakeTimers();
    const view = renderHook(() =>
      useTaskMoveNavigation(TASK_ID, "History task"),
    );
    openTaskTab();
    act(() => view.result.current(action("See chats")));
    act(() => harness.mountSession());

    act(() => {
      vi.advanceTimersByTime(30_001);
    });
    act(() => harness.setSnapshotLoaded(true));

    expect(harness.showTaskPanel).not.toHaveBeenCalled();
    expect(harness.clearSearch).not.toHaveBeenCalled();
    expect(useSidebarNodeRevealStore.getState().requestsByViewTabId).toEqual(
      {},
    );
  });
});
