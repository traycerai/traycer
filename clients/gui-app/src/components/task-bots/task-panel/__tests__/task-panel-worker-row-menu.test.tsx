import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  archived,
  bot,
  botRowIds,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  setBackground,
  setShowArchived,
  setWorking,
  TEAMMATE,
  thread,
  worker,
} from "./task-panel-bots-list-test-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { setAsideChats, setConnection } from "./open-task-state";
import { SET_CLOUD_CHAT_VISIBILITY_METHOD } from "@/hooks/epic/use-chat-sharing-support";
import { takeComposerMention } from "@/lib/composer/composer-mention-request";

/**
 * A worker row's "…" and right-click menu in the Bots panel, over the real
 * panel and a seeded task.
 */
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
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));
const sends = vi.hoisted(() => ({
  rename: vi.fn<(input: unknown) => Promise<unknown>>(),
  deleteChat: vi.fn<(input: unknown) => Promise<unknown>>(),
  stop: vi.fn<(input: unknown) => Promise<unknown>>(),
  /** Times a row has asked for the stop mutation. */
  stopReads: vi.fn<() => void>(),
}));
vi.mock("@/hooks/agent/use-stop-agent-on-host", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    useStopAgentOnHost: () => {
      sends.stopReads();
      return useMutation({ mutationFn: sends.stop, retry: false });
    },
  };
});
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-mutations")
    >()),
    useEpicRenameChat: () => ({ mutateAsync: sends.rename, isPending: false }),
    useEpicDeleteChat: () =>
      useMutation({ mutationFn: sends.deleteChat, retry: false }),
  };
});
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));

const SEED = [
  bot("botA", 900),
  thread("th1", "botA", 760),
  worker("w1", "botA", 800),
  worker("w2", "th1", 750),
];

/** The person's own chat as the cloud lists it, not yet shared. */
function published(chatId: string) {
  return {
    ...TEAMMATE,
    identity: { taskId: EPIC_ID, chatId, ownerUserId: OWNER },
    ownerHostId: HOST,
    visibility: "private" as const,
    isOwnedByViewer: true,
    chatKind: "thread" as const,
  };
}

const MANAGE_METHODS = {
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
  "epic.previewChatRoleChange": { major: 1, minor: 0 },
  "epic.changeChatRole": { major: 1, minor: 0 },
  [SET_CLOUD_CHAT_VISIBILITY_METHOD]: { major: 1, minor: 1 },
};

beforeEach(() => {
  resetBotsListBeforeEach();
  botsListState.hostRuntime = true;
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, MANAGE_METHODS);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: OWNER },
  });
  sends.rename.mockReset().mockResolvedValue({});
  sends.stop.mockReset().mockResolvedValue({});
  sends.stopReads.mockReset();
  sends.deleteChat
    .mockReset()
    .mockResolvedValue({ deleted: true, publicationChatId: null });
});
afterEach(() => {
  cleanupBotsListAfterEach();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function setShowWorkers(on: boolean): void {
  act(() => {
    useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, on);
  });
}

/** The rows' "…" buttons, by the name each is announced with. */
function menuNames(): string[] {
  return [...document.querySelectorAll("[data-row-menu-trigger]")].map(
    (trigger) => trigger.getAttribute("aria-label") ?? "",
  );
}

describe("the Bots list with Show workers off", () => {
  it("draws no worker row and no worker menu, also after Show workers was on", () => {
    mountBotsList(SEED);
    const botsBefore = botRowIds();
    const menusBefore = menuNames();

    expect(botsBefore).toEqual(["botA"]);
    expect(menusBefore.filter((name) => name.includes("Worker"))).toEqual([]);
    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();

    setShowWorkers(true);
    expect(screen.getAllByTestId("task-panel-worker-row")).not.toHaveLength(0);
    setShowWorkers(false);

    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
    expect(botRowIds()).toEqual(botsBefore);
    expect(menuNames()).toEqual(menusBefore);
  });
});

type MenuKind = "more" | "context";

/** The list with Show workers on, over `chats`, its computer able to change roles. */
function mountWorkers(chats: Parameters<typeof mountBotsList>[0]): void {
  const { queryClient } = mountBotsList(chats);
  queryClient.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, "epic.previewChatRoleChange">(
        HOST,
        "epic.previewChatRoleChange",
        { kind: "supported", epicId: EPIC_ID },
      ),
      OWNER,
    ],
    {
      kind: "supported",
      changes: [
        { from: "agent", to: "thread" },
        { from: "agent", to: "bot" },
      ],
      undo: true,
    } satisfies PreviewChatRoleChangeResponse,
  );
  setShowWorkers(true);
}

async function openMenu(kind: MenuKind, chatId: string): Promise<void> {
  if (kind === "more") {
    await userEvent
      .setup()
      .click(screen.getByTestId(`epic-sidebar-more-${chatId}`));
    return;
  }
  fireEvent.contextMenu(
    screen.getByTestId(`task-panel-worker-menu-host-${chatId}`),
    { clientX: 40, clientY: 12 },
  );
}

function entryLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

/** A disabled entry's name ends with its reason. */
function entry(name: string): HTMLElement {
  return screen.getByRole("menuitem", { name: new RegExp(`^${name}`) });
}

const RESTING = [
  "Message Bot botA",
  "Rename",
  "Copy ID",
  "Archive",
  "Make thread…",
  "Make bot…",
  "Delete",
];

describe.each<MenuKind>(["more", "context"])(
  "a worker row's menu from %s",
  (kind) => {
    it("lists a resting worker's entries in order", async () => {
      mountWorkers(SEED);
      await openMenu(kind, "w1");

      expect(entryLabels()).toEqual(RESTING);
    });

    it("leads with Stop and disables Archive while the worker works", async () => {
      mountWorkers(SEED);
      setWorking(["w1"]);
      await openMenu(kind, "w1");

      expect(entryLabels()).toEqual([
        "Stop",
        "Message Bot botA",
        "Rename",
        "Copy ID",
        expect.stringMatching(/^Archive/),
        "Make thread…",
        "Make bot…",
        "Delete",
      ]);
      expect(entry("Archive").getAttribute("aria-disabled")).toBe("true");
      expect(entry("Archive").textContent).toContain(
        "Can't archive while this worker is working.",
      );
    });

    it("leaves the bot's message box the chip and keeps focus off the row", async () => {
      mountWorkers(SEED);
      await openMenu(kind, "w1");
      await userEvent.setup().click(entry("Message Bot botA"));

      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(
        takeComposerMention({ epicId: EPIC_ID, chatId: "botA" }),
      ).not.toBeNull();
      expect(document.activeElement).not.toBe(
        screen.getByTestId("epic-sidebar-more-w1"),
      );
    });
  },
);

describe("a worker row's menu", () => {
  it("offers sharing on a thread's row and none on a worker's", async () => {
    setCloudChats([published("th1"), published("w1")]);
    mountWorkers(SEED);
    await openMenu("more", "th1");
    expect(entryLabels()).toContain("Share with task");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await openMenu("more", "w1");
    expect(entryLabels()).toEqual(RESTING);
  });

  it("offers no Make thread where the worker has no thread place", async () => {
    mountWorkers([
      bot("botA", 900),
      archived(bot("botB", 500)),
      worker("w3", "botB", 400),
    ]);
    setShowArchived(true);
    await openMenu("more", "w3");

    expect(entryLabels()).toContain("Make bot…");
    expect(entryLabels()).not.toContain("Make thread…");
  });

  it("offers Unarchive, not Archive, on an archived listed worker", async () => {
    mountWorkers([bot("botA", 900), archived(worker("w1", "botA", 800))]);
    setShowArchived(true);
    await openMenu("more", "w1");

    expect(entryLabels()).toContain("Unarchive");
    expect(entryLabels()).not.toContain("Archive");
  });

  it("opens the dialog that makes the worker a bot", async () => {
    mountWorkers(SEED);
    await openMenu("more", "w1");
    await userEvent.setup().click(entry("Make bot…"));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Make bot" }),
    ).toBeTruthy();
  });

  it("opens the dialog that makes the worker a thread of its bot", async () => {
    mountWorkers(SEED);
    await openMenu("more", "w1");
    await userEvent.setup().click(entry("Make thread…"));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Make thread" }),
    ).toBeTruthy();
    expect(dialog.textContent).toContain("Bot botA");
  });

  it("renames inline and sends the new title", async () => {
    mountWorkers(SEED);
    await openMenu("more", "w1");
    const user = userEvent.setup();
    await user.click(entry("Rename"));

    const input = await screen.findByTestId(
      "task-panel-worker-rename-input-w1",
    );
    await user.clear(input);
    await user.type(input, "Renamed worker{Enter}");

    await waitFor(() => expect(sends.rename).toHaveBeenCalledTimes(1));
    expect(sends.rename).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: "w1",
      title: "Renamed worker",
      hostId: HOST,
    });
  });

  it("confirms Delete in a worker's words, with the button enabled", async () => {
    mountWorkers(SEED);
    await openMenu("more", "w1");
    const user = userEvent.setup();
    await user.click(entry("Delete"));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain('Delete worker "Worker w1"?');
    const confirm = within(dialog).getByRole("button", {
      name: "Delete worker",
    });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    await user.click(confirm);

    await waitFor(() => expect(sends.deleteChat).toHaveBeenCalledTimes(1));
    expect(sends.deleteChat.mock.calls[0]?.[0]).toEqual({
      epicId: EPIC_ID,
      chatId: "w1",
      hostId: HOST,
    });
  });

  it("offers no Stop to a worker working only in the background", async () => {
    mountWorkers(SEED);
    setBackground(["w1"]);
    await openMenu("more", "w1");

    expect(entryLabels()).not.toContain("Stop");
    expect(entry("Archive").getAttribute("aria-disabled")).toBe("true");
  });

  it("stops only the worker, on its own computer, when nothing under it works", async () => {
    mountWorkers(SEED);
    setWorking(["w1"]);
    await openMenu("more", "w1");
    await userEvent.setup().click(entry("Stop"));

    await waitFor(() => expect(sends.stop).toHaveBeenCalledTimes(1));
    expect(sends.stop.mock.calls[0]?.[0]).toEqual({
      hostId: HOST,
      epicId: EPIC_ID,
      agentId: "w1",
      cascade: false,
    });
    expect(screen.queryByTestId("stop-children-dialog")).toBeNull();
  });

  it.each([
    { button: "Stop all", cascade: true },
    { button: "Only this worker", cascade: false },
  ])(
    "asks about a working worker underneath, and $button sends cascade $cascade",
    async ({ button, cascade }) => {
      mountWorkers([...SEED, worker("w5", "w1", 700)]);
      setWorking(["w1", "w5"]);
      await openMenu("more", "w1");
      const user = userEvent.setup();
      await user.click(entry("Stop"));

      const dialog = await screen.findByTestId("stop-children-dialog");
      expect(sends.stop).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole("button", { name: button }));

      await waitFor(() => expect(sends.stop).toHaveBeenCalledTimes(1));
      expect(sends.stop.mock.calls[0]?.[0]).toEqual({
        hostId: HOST,
        epicId: EPIC_ID,
        agentId: "w1",
        cascade,
      });
    },
  );

  it("sends nothing when the question about workers underneath is cancelled", async () => {
    mountWorkers([...SEED, worker("w5", "w1", 700)]);
    setWorking(["w1", "w5"]);
    await openMenu("more", "w1");
    const user = userEvent.setup();
    await user.click(entry("Stop"));

    const dialog = await screen.findByTestId("stop-children-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByTestId("stop-children-dialog")).toBeNull(),
    );
    expect(sends.stop).not.toHaveBeenCalled();
  });

  it("drops the question about workers underneath when the task's connection closes", async () => {
    mountWorkers([...SEED, worker("w5", "w1", 700)]);
    setWorking(["w1", "w5"]);
    await openMenu("more", "w1");
    await userEvent.setup().click(entry("Stop"));
    await screen.findByTestId("stop-children-dialog");

    setConnection(EPIC_ID, "closed");
    await waitFor(() =>
      expect(screen.queryByTestId("stop-children-dialog")).toBeNull(),
    );
    setConnection(EPIC_ID, "open");

    expect(screen.queryByTestId("stop-children-dialog")).toBeNull();
    expect(sends.stop).not.toHaveBeenCalled();
  });

  it("offers no Stop and no role on another person's worker", async () => {
    mountWorkers([
      bot("botA", 900),
      {
        ...worker("w1", "botA", 800),
        userId: "teammate",
        ownedByViewer: false,
      },
    ]);
    setWorking(["w1"]);
    await openMenu("more", "w1");

    expect(entryLabels()).not.toContain("Stop");
    expect(entryLabels()).not.toContain("Make thread…");
    expect(entryLabels()).not.toContain("Make bot…");
  });

  it("gives a set-aside worker no menu", () => {
    mountWorkers(SEED);
    expect(screen.getByTestId("epic-sidebar-more-w1")).toBeTruthy();
    const rows = screen.getAllByTestId("task-panel-worker-row").length;
    setAsideChats(EPIC_ID, OWNER, ["w1"]);

    expect(screen.queryByTestId("epic-sidebar-more-w1")).toBeNull();
    expect(screen.queryByTestId("task-panel-worker-menu-host-w1")).toBeNull();
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(rows);
  });

  it("works out no entry until a menu is open", async () => {
    mountWorkers(SEED);

    expect(sends.stopReads).not.toHaveBeenCalled();
    await openMenu("more", "w1");
    expect(sends.stopReads).toHaveBeenCalled();
  });

  it.each([
    {
      under: [worker("w5", "w1", 700)],
      says: 'This will delete the worker and the worker it started, "Worker w5".',
      button: "Delete both",
    },
    {
      under: [worker("w5", "w1", 700), worker("w6", "w1", 690)],
      says: "This will delete 1 worker and the 2 workers it started.",
      button: "Delete all 3",
    },
  ])(
    "confirms Delete over the workers it started with $button",
    async ({ under, says, button }) => {
      mountWorkers([...SEED, ...under]);
      await openMenu("more", "w1");
      await userEvent.setup().click(entry("Delete"));

      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(says);
      expect(within(dialog).getByRole("button", { name: button })).toBeTruthy();
    },
  );
});

it.each([
  { kind: "thread", id: "th1" },
  { kind: "worker", id: "w1" },
])(
  "cancels a $kind rename when the session goes away",
  async ({ kind, id }) => {
    botsListState.starters = { th1: OWNER };
    const { view, panelTree } = mountBotsList(SEED);
    setShowWorkers(kind === "worker");
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error("Expected an open task");
    const user = userEvent.setup();
    const key = `task-panel-${kind}-rename-input-${id}`;
    const startRename = async () => {
      await openMenu("more", id);
      await user.click(entry("Rename"));
      return screen.findByTestId(key);
    };
    const input = await startRename();
    await user.clear(input);
    await user.type(input, "Unfinished");

    view.rerender(panelTree("without-session"));
    expect(screen.queryByTestId(key)).toBeNull();
    act(() => {
      session.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            [id]: { ...chats.byId[id], title: "Changed elsewhere" },
          },
        },
      }));
    });
    view.rerender(panelTree("visible"));
    expect(screen.getByText("Changed elsewhere")).toBeTruthy();
    expect(sends.rename).not.toHaveBeenCalled();

    const fresh = await startRename();
    expect(fresh.getAttribute("value")).toBe("Changed elsewhere");
    await user.clear(fresh);
    await user.type(fresh, "Saved{Enter}");
    await waitFor(() => expect(sends.rename).toHaveBeenCalledTimes(1));
    expect(sends.rename).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: id,
      hostId: HOST,
      title: "Saved",
    });
  },
);
