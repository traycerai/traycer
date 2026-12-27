import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import * as roleChange from "@/lib/chat-role-change/change-chat-role";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { queryKeys } from "@/lib/query-keys";
import {
  ASK_METHOD,
  readSupportedChanges,
  type SupportedChanges,
} from "@/lib/chat-role-change/supported-changes";
import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import {
  roleChangeKey,
  useRoleChangeStore,
  putChange,
} from "@/lib/chat-role-change/role-change-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RoleChangeNotices } from "@/components/chat-role-change/role-change-notices";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  bot,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  botsListState,
} from "./task-panel-bots-list-test-fixture";

const assistant = vi.hoisted(() => ({ task: false }));
const pointer = vi.hoisted(() => ({ coarse: false }));
const rowHookCalls = vi.hoisted(() => new Map<string, number>());
const hostState = vi.hoisted(() => ({
  off: new Set<string>(),
  older: new Set<string>(),
}));
const privacy = vi.hoisted(() => ({
  setVisibility: vi.fn(),
  collaborators: 1,
}));

vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: () => assistant.task,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>()),
  useCoarsePointer: () => pointer.coarse,
}));

vi.mock(
  "@/hooks/epic/use-epic-chat-visibility-mutations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-visibility-mutations")
    >()),
    useEpicSetCloudChatVisibility: () => ({
      mutateAsync: privacy.setVisibility,
      isPending: false,
    }),
  }),
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);

vi.mock("@/hooks/epic/use-epic-session-host-client", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const client = {
    getActiveHostId: () => mockLocalHostEntry.hostId,
    onChange: () => () => undefined,
  };
  return { useEpicSessionHostClient: () => client };
});

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => {
    const person = (key: string) => ({
      key,
      userId: key,
      displayName: key,
      email: `${key}@example.com`,
      handle: key,
      avatarUrl: null,
      role: key === OWNER ? "owner" : "editor",
      accessSource: "direct-user",
      teamId: null,
      teamName: null,
    });
    const directUsers = [person(OWNER)];
    for (let i = 0; i < privacy.collaborators; i += 1)
      directUsers.push(person(`teammate-${String(i)}`));
    return {
      data: { directUsers, teams: [], ownerTeam: null, flatRows: directUsers },
      isError: false,
      isFetching: false,
      isLoading: false,
      error: null,
      query: { dataUpdatedAt: 0, refetch: vi.fn() },
    };
  },
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
    label: hostId === HOST ? "Studio Mac" : "Office PC",
  }),
}));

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

vi.mock(
  "@/lib/bots-in-tasks/older-computer-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/bots-in-tasks/older-computer-version")
    >()),
    useHostReportsOlderTraycer: (hostId: string) => hostState.older.has(hostId),
    useHostRunsOlderTraycer: (hostId: string) => hostState.older.has(hostId),
  }),
);

vi.mock("@/lib/chat-role-change/supported-changes", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chat-role-change/supported-changes")
  >()),
  useComputerIsOff: (hostId: string) => hostState.off.has(hostId),
}));

vi.mock("@/lib/chat-role-change/change-on-its-way", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/chat-role-change/change-on-its-way")
    >();
  return {
    ...actual,
    useChangeOnItsWay: (epicId: string, chatId: string) => {
      const key = `${epicId}:${chatId}`;
      rowHookCalls.set(key, (rowHookCalls.get(key) ?? 0) + 1);
      return actual.useChangeOnItsWay(epicId, chatId);
    },
  };
});

const MANIFEST = {
  "epic.createChat": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
  "epic.previewChatRoleChange": { major: 1, minor: 0 },
  "epic.changeChatRole": { major: 1, minor: 0 },
};

const SUPPORTED: SupportedChanges = {
  kind: "supported",
  changes: [
    { from: "agent", to: "bot" },
    { from: "agent", to: "agent" },
    { from: "bot", to: "agent" },
  ],
  undo: false,
};

function labels(): string[] {
  return screen
    .queryAllByRole("menuitem")
    .map((item) => item.textContent.trim());
}

async function openMore(id: string): Promise<void> {
  await userEvent.setup().click(screen.getByTestId(`epic-sidebar-more-${id}`));
}

function seedSupported(queryClient: QueryClient): void {
  queryClient.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, typeof ASK_METHOD>(
        HOST,
        ASK_METHOD,
        { kind: "supported", epicId: EPIC_ID },
      ),
      "user-1",
    ],
    SUPPORTED,
  );
}

beforeEach(() => {
  resetBotsListBeforeEach();
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, MANIFEST);
  hostState.off.clear();
  hostState.older.clear();
  privacy.collaborators = 1;
  privacy.setVisibility.mockReset().mockResolvedValue({});
  rowHookCalls.clear();
  assistant.task = false;
  pointer.coarse = false;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "Person" },
  });
  useRoleChangeStore.setState({
    changes: new Map(),
    headings: new Map(),
    questions: [],
  });
});

afterEach(() => {
  cleanupBotsListAfterEach();
  resetNegotiatedManifests();
});

describe("Change to… in a bot's row menu", () => {
  it("offers the change in an owned bot's menu and keeps the other entries", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session is missing");
    expect(
      readSupportedChanges(panel.queryClient, "user-1", EPIC_ID, HOST),
    ).toEqual(SUPPORTED);
    expect(wholeChatList(handle.store.getState())).not.toBeNull();
    expect(readChatPowers(handle, "target", HOST)).toBe("full");
    await openMore("target");

    expect(labels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Change to…",
      "Archive",
      "Delete",
    ]);
  });

  it("opens the anchored list from the menu and returns focus to the dots on Escape", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    await openMore("target");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Change Bot target to" }),
    ).not.toBeNull();
    const listbox = screen.getByRole("listbox", { name: "Change to" });
    expect(document.activeElement).toBe(listbox);
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "epic-sidebar-more-target",
    );
  });

  it("shows the offline entry but sends no change when pressed", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    const changeChatRole = vi.spyOn(roleChange, "changeChatRole");
    render(
      <QueryClientProvider client={panel.queryClient}>
        <HostRuntimeTestProvider>
          <>
            <Toaster />
            <RoleChangeNotices />
          </>
        </HostRuntimeTestProvider>
      </QueryClientProvider>,
    );
    hostState.off.add(HOST);
    await openMore("target");

    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));

    expect(
      screen.queryByRole("dialog", { name: /Change Bot target to/ }),
    ).toBeNull();
    expect(screen.queryByText("Change to…")).toBeNull();
    expect(
      useRoleChangeStore
        .getState()
        .changes.has(roleChangeKey("user-1", EPIC_ID, "target")),
    ).toBe(true);
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>("[data-sonner-toast]")?.textContent,
      ).toContain("Couldn't change Bot target: Studio Mac is offline."),
    );
    expect(changeChatRole).not.toHaveBeenCalled();
    expect(
      useRoleChangeStore
        .getState()
        .changes.get(roleChangeKey("user-1", EPIC_ID, "target")),
    ).toMatchObject({ kind: "refused", refusal: { hostId: HOST } });
  });

  it.each([
    {
      label: "a teammate's bot",
      target: {
        ...bot("target", 20),
        ownedByViewer: false,
        userId: "teammate",
      },
      expectedMenu: ["Edit bot", "Skills", "New thread"],
    },
    {
      label: "a bot with no stated role",
      target: { ...bot("target", 20), chatKind: undefined },
      expectedMenu: ["Edit bot", "Skills", "Archive", "Delete"],
    },
  ] satisfies ReadonlyArray<{
    readonly label: string;
    readonly target: ChatProjection;
    readonly expectedMenu: ReadonlyArray<string>;
  }>)(
    "draws $label without offering the change",
    ({ target, expectedMenu }) => {
      const panel = mountBotsList([target, bot("parent", 10)]);
      seedSupported(panel.queryClient);
      expect(
        screen
          .getAllByTestId("task-panel-bot-row")
          .some((row) => row.getAttribute("data-chat-id") === "target"),
      ).toBe(true);
      fireEvent.contextMenu(
        screen.getByTestId("task-panel-bot-menu-host-target"),
      );
      expect(labels()).toEqual(expectedMenu);
    },
  );

  it.each([
    {
      label: "an archived bot",
      target: { ...bot("target", 20), archivedAt: 5 },
    },
    {
      label: "a bot being moved",
      target: { ...bot("target", 20), pendingMove: true },
    },
  ] satisfies ReadonlyArray<{
    readonly label: string;
    readonly target: ChatProjection;
  }>)("does not draw $label", ({ target }) => {
    mountBotsList([target, bot("parent", 10)]);
    expect(
      screen
        .queryAllByTestId("task-panel-bot-row")
        .some((row) => row.getAttribute("data-chat-id") === "target"),
    ).toBe(false);
    expect(screen.queryByTestId("task-panel-bot-menu-host-target")).toBeNull();
  });

  it("does not offer the change for a set-aside bot", () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session is missing");
    act(() => {
      handle.store.setState({
        chatMigration: {
          generation: "set-aside",
          seq: 1,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [],
            setAsideChatIds: [{ ownerUserId: OWNER, chatId: "target" }],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
          },
          lastFinished: null,
        },
      });
    });
    expect(
      screen
        .getAllByTestId("task-panel-bot-row")
        .some((row) => row.getAttribute("data-chat-id") === "target"),
    ).toBe(true);
    expect(screen.queryByTestId("epic-sidebar-more-target")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    {
      label: "the assistant's bot",
      setup: () => {
        assistant.task = true;
      },
      expectedMenu: ["Edit bot", "Skills"],
    },
    {
      label: "a computer without role-change methods",
      setup: () => {
        recordNegotiatedHostManifest(HOST, {
          "epic.createChat": { major: 1, minor: 6 },
          "epic.setChatArchived": { major: 1, minor: 1 },
          "epic.deleteChat": { major: 1, minor: 2 },
          "epic.renameChat": { major: 1, minor: 1 },
        });
      },
      expectedMenu: ["Edit bot", "Skills", "New thread", "Archive", "Delete"],
    },
    {
      label: "a task whose role is not known yet",
      setup: () => {
        botsListState.permissionRole = null;
      },
      expectedMenu: ["Edit bot", "Skills", "New thread"],
    },
  ])("does not offer the change for $label", ({ setup, expectedMenu }) => {
    setup();
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    fireEvent.contextMenu(
      screen.getByTestId("task-panel-bot-menu-host-target"),
    );
    expect(labels()).toEqual(expectedMenu);
  });

  it("opens the change list from a right-click context menu", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    fireEvent.contextMenu(
      screen.getByTestId("task-panel-bot-menu-host-target"),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Change Bot target to" }),
    ).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens the change list from a touch long press", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    pointer.coarse = true;
    panel.view.rerender(panel.panelTree("visible"));
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(
        screen.getByTestId("task-panel-bot-menu-host-target"),
        {
          pointerType: "touch",
          button: 0,
          isPrimary: true,
        },
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(701);
      });
      fireEvent.pointerUp(
        screen.getByTestId("task-panel-bot-menu-host-target"),
        { pointerType: "touch", button: 0 },
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(
        screen.getByRole("dialog", { name: "Change Bot target to" }),
      ).not.toBeNull();
      vi.useRealTimers();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns focus to the dots when the row scrolls out", async () => {
    const panel = mountBotsList([
      bot("target", 300),
      ...Array.from({ length: 199 }, (_, index) =>
        bot(`other-${String(index)}`, 299 - index),
      ),
    ]);
    seedSupported(panel.queryClient);
    const menuHost = screen.getByTestId("task-panel-bot-menu-host-target");
    await openMore("target");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Find a bot" }),
    );
    taskPanelLayout.setViewport(40);
    taskPanelLayout.scrollTo(50_000);
    expect(taskPanelLayout.scrollOffset()).toBeGreaterThan(0);
    expect(screen.getAllByTestId("task-panel-bot-row").length).toBeLessThan(80);
    expect(menuHost.isConnected).toBe(true);
    expect(
      screen.getByRole("dialog", { name: "Change Bot target to" }),
    ).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "epic-sidebar-more-target",
    );
  });

  it("closes without error when its bot moves while the list is open", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    await openMore("target");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session is missing");
    const { chats, artifacts } = handle.store.getState();
    const moved = {
      ...chats,
      byId: {
        ...chats.byId,
        target: { ...chats.byId.target, parentId: "parent" },
      },
    };
    act(() =>
      handle.store.setState({
        chats: moved,
        tree: projectTreeSlice(artifacts, moved),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes without error when its bot is removed while the list is open", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    await openMore("target");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session is missing");
    const { chats, artifacts } = handle.store.getState();
    const byId = Object.fromEntries(
      Object.entries(chats.byId).filter(([chatId]) => chatId !== "target"),
    );
    const removed = {
      ...chats,
      allIds: chats.allIds.filter((chatId) => chatId !== "target"),
      byId,
    };
    act(() =>
      handle.store.setState({
        chats: removed,
        tree: projectTreeSlice(artifacts, removed),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the change entry disabled after its dots return, while other menu actions still work", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    try {
      await openMore("target");
      vi.useFakeTimers();
      act(() =>
        putChange(roleChangeKey("user-1", EPIC_ID, "target"), {
          kind: "on-its-way",
          order: 1,
          sentAt: Date.now(),
        }),
      );
      const changing = screen.getByRole("menuitem", { name: /Change to/ });
      const dots = screen.getByTestId("epic-sidebar-more-target");
      expect(changing.getAttribute("aria-disabled")).toBe("true");
      expect(changing.textContent).toContain("This chat is being changed");
      expect(screen.getByText("Changing", { exact: true })).not.toBeNull();
      expect(dots.className).toContain("opacity-0!");
      const changesWhilePending = useRoleChangeStore.getState().changes;
      fireEvent.click(changing);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useRoleChangeStore.getState().changes).toBe(changesWhilePending);

      act(() => {
        vi.advanceTimersByTime(10_001);
      });
      expect(screen.getByTestId("epic-sidebar-more-target")).not.toBeNull();
      expect(
        screen.getByTestId("epic-sidebar-more-target").className,
      ).not.toContain("opacity-0!");
      expect(
        screen
          .getByRole("menuitem", { name: /Change to/ })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      fireEvent.click(screen.getByTestId("task-panel-bot-edit-target"));
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: EPIC_ID,
        botChatId: "target",
        view: "settings",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws no other row again when a menu opens", async () => {
    taskPanelLayout.setViewport(20_000);
    const panel = mountBotsList(
      Array.from({ length: 200 }, (_, index) =>
        bot(`bot-${String(index)}`, 200 - index),
      ),
    );
    seedSupported(panel.queryClient);
    const countFor = (id: string): number =>
      rowHookCalls.get(`${EPIC_ID}:${id}`) ?? 0;
    for (let index = 0; index < 200; index += 1) {
      expect(countFor(`bot-${String(index)}`)).toBeGreaterThan(0);
    }
    const before = new Map(rowHookCalls);
    await openMore("bot-199");
    for (let index = 0; index < 199; index += 1) {
      const id = `bot-${String(index)}`;
      expect(countFor(id)).toBe(before.get(`${EPIC_ID}:${id}`));
    }
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const beforeSecondMenu = new Map(rowHookCalls);
    await openMore("bot-198");
    for (let index = 0; index < 200; index += 1) {
      const id = `bot-${String(index)}`;
      if (id === "bot-198") continue;
      expect(countFor(id)).toBe(beforeSecondMenu.get(`${EPIC_ID}:${id}`));
    }
  });

  it("closes the open list when the computer goes off", async () => {
    const panel = mountBotsList([bot("target", 20), bot("parent", 10)]);
    seedSupported(panel.queryClient);
    await openMore("target");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change to…" }));
    hostState.off.add(HOST);
    panel.view.rerender(panel.panelTree("visible"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
