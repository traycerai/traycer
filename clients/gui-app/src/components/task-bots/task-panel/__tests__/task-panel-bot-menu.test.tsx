/**
 * A bot row's three-dot and context menu in the Bots panel: Edit bot,
 * New thread, Archive and Delete, plus Archive/Delete confirm-alone mounting
 * via BotSettingsDialogMount and set-aside exclusion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  archived,
  bot,
  botRow,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  setBotsListLoaded,
} from "./task-panel-bots-list-test-fixture";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

const startFreshThreadSpy = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/lib/bots-in-tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bots-in-tasks")>()),
  startFreshThread: startFreshThreadSpy,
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

const FULL_MANIFEST = {
  "epic.createChat": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
};

function entryLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

async function openMore(botId: string): Promise<void> {
  await userEvent
    .setup()
    .click(screen.getByTestId(`epic-sidebar-more-${botId}`));
}

function openContext(botId: string): void {
  fireEvent.contextMenu(
    screen.getByTestId(`task-panel-bot-menu-host-${botId}`),
    { clientX: 40, clientY: 12 },
  );
}

function markSetAside(chatId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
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
          exemptChatIds: [],
          uncheckedChatIds: [],
          setAsideChatIds: [{ ownerUserId: OWNER, chatId }],
          counts: {
            labelled: 0,
            unchecked: 0,
            setAside: 1,
            waiting: 0,
          },
        },
        lastFinished: null,
      },
    });
  });
}

beforeEach(() => {
  resetBotsListBeforeEach();
  startFreshThreadSpy.mockReset();
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, FULL_MANIFEST);
});

afterEach(() => {
  cleanupBotsListAfterEach();
  resetNegotiatedManifests();
});

describe("a bot row's three-dot and right-click menu", () => {
  it("shows the empty message only after load when no bot or archived row is listed", () => {
    mountBotsList([]);
    expect(screen.getByText("No bots in this task yet.")).toBeTruthy();

    act(() => setBotsListLoaded(false));
    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
    expect(
      screen.getByText("Loading", { selector: "span.sr-only" }),
    ).toBeTruthy();
    expect(
      screen
        .getByText("Loading", { selector: "span.sr-only" })
        .parentElement?.getAttribute("aria-busy"),
    ).toBe("true");
  });

  it("does not show the empty message while an archived row is listed", () => {
    mountBotsList([archived(bot("archived", 20))]);
    act(() =>
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All),
    );
    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
  });

  it("shows one three-dot button, with no Bot settings gear and no standalone New thread button", () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);
    const row = botRow("a");

    const more = within(row).getByTestId("epic-sidebar-more-a");
    expect(more.getAttribute("aria-label")).toBe("Bot actions for Bot a");
    expect(
      within(row).queryByRole("button", { name: "Bot settings" }),
    ).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "New thread" }),
    ).toBeNull();
    expect(within(row).getAllByRole("button")).toHaveLength(2);
  });

  it("lists Edit bot, New thread, Archive and Delete in order for the owner, in both the three-dot and right-click menus", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");
    expect(entryLabels()).toEqual([
      "Edit bot",
      "New thread",
      "Archive",
      "Delete",
    ]);
    expect(screen.getByRole("separator")).not.toBeNull();
    expect(screen.getByTestId("task-panel-bot-edit-a")).not.toBeNull();
    expect(screen.getByTestId("task-panel-bot-new-thread-a")).not.toBeNull();
    expect(screen.getByTestId("task-panel-bot-archive-a")).not.toBeNull();
    expect(screen.getByTestId("task-panel-bot-delete-a")).not.toBeNull();

    await userEvent.setup().keyboard("{Escape}");
    openContext("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "New thread",
      "Archive",
      "Delete",
    ]);
    expect(screen.getByTestId("task-panel-bot-context-edit-a")).not.toBeNull();
    expect(
      screen.getByTestId("task-panel-bot-context-new-thread-a"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("task-panel-bot-context-archive-a"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("task-panel-bot-context-delete-a"),
    ).not.toBeNull();
  });

  it("lists Edit bot and New thread only for a bot owned by someone else", async () => {
    mountBotsList([
      { ...bot("a", 20), userId: "other-user", ownedByViewer: false },
      bot("b", 10),
    ]);

    await openMore("a");

    expect(entryLabels()).toEqual(["Edit bot", "New thread"]);
    expect(screen.queryByTestId("task-panel-bot-archive-a")).toBeNull();
    expect(screen.queryByTestId("task-panel-bot-delete-a")).toBeNull();
  });

  it("omits New thread when the bot's host does not create threads", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST, {
      "epic.setChatArchived": { major: 1, minor: 1 },
      "epic.deleteChat": { major: 1, minor: 2 },
    });
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");

    expect(entryLabels()).toEqual(["Edit bot", "Archive", "Delete"]);
    expect(screen.queryByTestId("task-panel-bot-new-thread-a")).toBeNull();
  });

  it("sets the bot settings target when Edit bot is chosen", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");
    await userEvent
      .setup()
      .click(await screen.findByTestId("task-panel-bot-edit-a"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: "a",
      view: "settings",
    });
  });

  it("starts a fresh thread when New thread is chosen", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");
    await userEvent
      .setup()
      .click(await screen.findByTestId("task-panel-bot-new-thread-a"));

    expect(startFreshThreadSpy).toHaveBeenCalledTimes(1);
    expect(startFreshThreadSpy).toHaveBeenCalledWith(EPIC_ID, "a");
  });

  it("offers Archive and Delete in the confirms of the task's only bot", async () => {
    mountBotsList([bot("a", 20)]);
    const user = userEvent.setup();

    await openMore("a");
    const archive = await screen.findByTestId("task-panel-bot-archive-a");
    const del = await screen.findByTestId("task-panel-bot-delete-a");
    expect(isDisabled(archive)).toBe(false);
    expect(isDisabled(del)).toBe(false);

    await user.click(archive);
    const archiveDialog = await screen.findByRole("dialog");
    const archiveConfirm = within(archiveDialog).getByRole("button", {
      name: "Archive",
    });
    expect(isDisabled(archiveConfirm)).toBe(false);
    await user.click(
      within(archiveDialog).getByRole("button", { name: "Cancel" }),
    );

    await openMore("a");
    await user.click(await screen.findByTestId("task-panel-bot-delete-a"));
    const deleteDialog = await screen.findByRole("dialog");
    const deleteConfirm = within(deleteDialog).getByRole("button", {
      name: "Delete",
    });
    expect(isDisabled(deleteConfirm)).toBe(false);
  });

  it.each([
    {
      entry: "archive",
      view: "archive",
      heading: "Archive Bot a?",
    },
    {
      entry: "delete",
      view: "delete",
      heading: "Delete Bot a?",
    },
  ] as const)(
    "draws the $entry confirmation alone, without the settings form, when $entry is chosen",
    async ({ entry, view, heading }) => {
      mountBotsList([bot("a", 20), bot("b", 10)]);

      await openMore("a");
      await userEvent
        .setup()
        .click(await screen.findByTestId(`task-panel-bot-${entry}-a`));

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: EPIC_ID,
        botChatId: "a",
        view,
      });
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(heading)).not.toBeNull();
      expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
      expect(within(dialog).queryByLabelText("Name")).toBeNull();
    },
  );

  it("shows no three-dot button and opens no right-click menu on a set-aside bot", () => {
    mountBotsList([{ ...bot("a", 20), chatKind: undefined }]);
    markSetAside("a");

    const row = botRow("a");
    expect(row.getAttribute("data-chat-powers")).toBe("set-aside");
    expect(screen.queryByTestId("epic-sidebar-more-a")).toBeNull();

    openContext("a");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
