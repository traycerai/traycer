/**
 * A bot row's three-dot and context menu in the Bots panel: Edit bot,
 * Skills, New thread, Copy ID, Archive and Delete, plus Archive/Delete confirm-alone mounting
 * via BotSettingsDialogMount and set-aside exclusion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  setCloudChats,
  setCloudSharingDefault,
} from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import {
  ACME_PLACE,
  SkillStoreShell,
  taskBotRow,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  bot,
  botRow,
  chatAhead,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  mountBotsListAhead,
  OWNER,
  resetBotsListBeforeEach,
  thread,
} from "./task-panel-bots-list-test-fixture";

const startFreshThreadSpy = vi.hoisted(() => vi.fn());
const privacy = vi.hoisted(() => ({
  setVisibility: vi.fn(),
  toast: vi.fn(),
  collaborators: 1,
}));

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: () => assistant.task,
}));

/** The account service as the Skills entry asks it, for a signed-in person. */
const skillStore = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock(
  "@/hooks/skill-store/use-skill-store-reads",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/skill-store/use-skill-store-reads")
    >()),
    useSkillStoreViewer: () => ({
      auth: { skillsRequest: skillStore.request },
      userId: "owner-user",
    }),
  }),
);

vi.mock("sonner", () => ({
  toast: Object.assign(privacy.toast, { error: vi.fn(), success: vi.fn() }),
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
    const person = (key: string): EpicCollaboratorView => ({
      key,
      userId: key,
      displayName: key,
      email: `${key}@example.com`,
      handle: key,
      avatarUrl: null,
      role: key === "owner-user" ? "owner" : "editor",
      accessSource: "direct-user",
      teamId: null,
      teamName: null,
    });
    const directUsers = [person("owner-user")];
    for (let i = 0; i < privacy.collaborators; i += 1) {
      directUsers.push(person(`teammate-${String(i)}`));
    }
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
          chatCreateReadiness: "ready",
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
  privacy.setVisibility.mockReset().mockResolvedValue({});
  privacy.toast.mockReset();
  privacy.collaborators = 1;
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  assistant.task = false;
  cleanupBotsListAfterEach();
  resetNegotiatedManifests();
});

describe("a bot row's three-dot and right-click menu", () => {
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

  it("offers neither Archive nor Delete for the assistant's bot", async () => {
    assistant.task = true;
    mountBotsList([bot("a", 20)]);
    await openMore("a");
    expect(entryLabels()).not.toContain("Archive");
    expect(entryLabels()).not.toContain("Delete");
  });

  it("lists Edit bot, Skills, New thread, Copy ID, Archive and Delete in order for the owner, in both the three-dot and right-click menus", async () => {
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");
    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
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
      "Skills",
      "New thread",
      "Copy ID",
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

  describe("opened before the task's own list of chats is in", () => {
    const CLOSED = "Checking access…";
    const items = () => screen.getAllByRole("menuitem");
    const names = (): string[] =>
      items().map((item) => item.textContent.replace(CLOSED, "").trim());

    it.each([
      ["three-dot", openMore],
      ["right-click", (id: string) => Promise.resolve(openContext(id))],
    ])(
      "says so on every item of the %s menu, and opens each in its place when the list is in",
      async (_, open) => {
        const { answer } = mountBotsListAhead([
          chatAhead("a", {}),
          chatAhead("b", {}),
        ]);
        await open("a");
        const before = items();
        expect(names()).toEqual([
          "Edit bot",
          "Skills",
          "New thread",
          "Copy ID",
          "Archive",
          "Delete",
        ]);
        for (const item of before) {
          expect(isDisabled(item)).toBe(true);
          const reason = item.getAttribute("aria-describedby") ?? "";
          expect(document.getElementById(reason)?.textContent).toBe(CLOSED);
          fireEvent.click(item);
        }
        expect(startFreshThreadSpy).not.toHaveBeenCalled();
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
        before[4].focus();

        answer();

        expect(items()).toEqual(before);
        expect(document.activeElement).toBe(before[4]);
        expect(before.map(isDisabled)).toEqual(before.map(() => false));
        fireEvent.click(before[2]);
        expect(startFreshThreadSpy).toHaveBeenCalledWith(EPIC_ID, "a");
      },
    );

    it("does the same on a thread's menu", async () => {
      recordNegotiatedHostManifest(HOST, {
        ...FULL_MANIFEST,
        "epic.previewChatRoleChange": { major: 1, minor: 0 },
        "epic.changeChatRole": { major: 1, minor: 0 },
      });
      const { answer } = mountBotsListAhead([
        chatAhead("a", {}),
        chatAhead("th1", {
          title: "Thread th1",
          chatKind: "thread",
          threadOf: "a",
          parentChatId: "a",
          parentKind: "chat",
          starterUserId: OWNER,
        }),
      ]);
      await openMore("th1");
      const before = items();
      expect(names()).toEqual([
        "Rename",
        "Copy ID",
        "Archive",
        "Make bot…",
        "Delete",
      ]);
      expect(before.map(isDisabled)).toEqual(before.map(() => true));
      fireEvent.click(before[0]);
      const input = "task-panel-thread-rename-input-th1";
      expect(screen.queryByTestId(input)).toBeNull();

      answer();

      expect(items()).toEqual(before);
      expect(before.map(isDisabled)).toEqual(before.map(() => false));
      fireEvent.click(before[0]);
      expect(await screen.findByTestId(input)).not.toBeNull();
    });

    it("takes what the task offers besides at the next opening", async () => {
      useHierarchyHost();
      setHierarchyList([botCloud("task", {})]);
      const { answer } = mountBotsListAhead([chatAhead("a", {})]);
      await openMore("a");
      answer();
      expect(names()).not.toContain("Make private");

      await userEvent.setup().keyboard("{Escape}");
      await openMore("a");
      expect(names()).toEqual([
        "Edit bot",
        "Skills",
        "New thread",
        "Copy ID",
        "Archive",
        "Make private",
        "Delete",
      ]);
    });
  });

  it("lists Edit bot, Skills and New thread only for a bot owned by someone else", async () => {
    mountBotsList([
      { ...bot("a", 20), userId: "other-user", ownedByViewer: false },
      bot("b", 10),
    ]);

    await openMore("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
    ]);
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

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "Copy ID",
      "Archive",
      "Delete",
    ]);
    expect(screen.queryByTestId("task-panel-bot-new-thread-a")).toBeNull();
  });

  it("offers no New thread in the assistant task, and keeps Edit bot", async () => {
    assistant.task = true;
    mountBotsList([bot("a", 20), bot("b", 10)]);

    await openMore("a");

    expect(entryLabels()).toContain("Edit bot");
    expect(entryLabels()).not.toContain("New thread");
  });

  it("offers New thread once the bot's host is reached, with no chat changing", async () => {
    resetNegotiatedManifests();
    mountBotsList([bot("a", 20), bot("b", 10)]);

    act(() => {
      recordNegotiatedHostManifest(HOST, FULL_MANIFEST);
    });
    await openMore("a");

    expect(entryLabels()).toContain("New thread");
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
    expect(archiveConfirm.hasAttribute("disabled")).toBe(false);
    await user.click(
      within(archiveDialog).getByRole("button", { name: "Cancel" }),
    );

    await openMore("a");
    await user.click(await screen.findByTestId("task-panel-bot-delete-a"));
    const deleteDialog = await screen.findByRole("dialog");
    const deleteConfirm = within(deleteDialog).getByRole("button", {
      name: "Delete",
    });
    expect(deleteConfirm.hasAttribute("disabled")).toBe(false);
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

describe("a bot row's Skills entry", () => {
  const settings = {
    active: null,
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
    isOverlayActive: () => false,
  };

  /** Bots "a" and "b", which the server's search finds in the team's environment. */
  function mountBotsWithSkills(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.places = ["a", "b"].map((chatId) =>
      taskBotRow({
        taskId: EPIC_ID,
        taskName: "Task",
        chatId,
        name: `Bot ${chatId}`,
        appearance: null,
        environment: ACME_PLACE,
      }),
    );
    skillStore.request.mockImplementation(shell.request);
    setSystemTabModalApi(settings);
    mountBotsList([bot("a", 20), bot("b", 10)]);
    return shell;
  }

  /** The bot whose skills the Skills page was asked to open, with its computer, or null. */
  function askedFor(): unknown {
    const opens = useSettingsOpenIntentStore.getState().intent?.page?.opens;
    return typeof opens === "object" ? opens : null;
  }

  async function pressSkills(botId: string): Promise<void> {
    await openMore(botId);
    await userEvent
      .setup()
      .click(await screen.findByTestId(`task-panel-bot-skills-${botId}`));
  }

  afterEach(() => {
    setSystemTabModalApi(null);
    settings.openSettings.mockClear();
    skillStore.request.mockReset();
    resetSettingsOpenIntentForTests();
    useSettingsEnvironmentPickStore.setState({ pick: null });
    vi.mocked(toast.error).mockClear();
  });

  it("opens the bot's skills in Settings once the server has said where the bot is, from the right-click menu too", async () => {
    mountBotsWithSkills();

    await pressSkills("a");

    await waitFor(() => {
      expect(settings.openSettings).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ section: "skills" }),
      );
    });
    expect(askedFor()).toMatchObject({
      skillsOf: { kind: "bot", chatId: "a" },
      hostId: HOST,
    });
    expect(screen.queryByRole("menu")).toBeNull();

    openContext("b");
    await userEvent
      .setup()
      .click(screen.getByTestId("task-panel-bot-context-skills-b"));

    await waitFor(() => {
      expect(askedFor()).toMatchObject({
        skillsOf: { kind: "bot", chatId: "b" },
      });
    });
  });

  it("opens only the one pressed last of two bots, though the first is answered first", async () => {
    const shell = mountBotsWithSkills();
    const answerFirst = shell.hold("places");
    await pressSkills("a");
    await waitFor(() => {
      expect(shell.callsTo("places")).toHaveLength(1);
    });
    const answerLast = shell.hold("places");
    await pressSkills("b");
    await waitFor(() => {
      expect(shell.callsTo("places")).toHaveLength(2);
    });

    answerFirst();
    answerLast();

    await waitFor(() => {
      expect(askedFor()).toMatchObject({
        skillsOf: { kind: "bot", chatId: "b" },
      });
    });
    expect(settings.openSettings).toHaveBeenCalledOnce();
  });

  it("says it couldn't open the bot's skills, and opens nothing, when the read fails", async () => {
    const shell = mountBotsWithSkills();
    shell.failing.set("places", { kind: "no_response" });

    await pressSkills("a");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't open this bot's skills.",
      );
    });
    expect(settings.openSettings).not.toHaveBeenCalled();
    expect(askedFor()).toBeNull();
  });
});

const HIERARCHY_MANIFEST = {
  ...FULL_MANIFEST,
  "epic.listCloudChats": { major: 1, minor: 6 },
  "epic.setCloudChatVisibility": { major: 1, minor: 2 },
};

function cloudRow(
  chatId: string,
  fields: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: OWNER },
    ownerHostId: HOST,
    createdAt: 1,
    visibility: "task",
    ownVisibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: true,
    ...fields,
  };
}

function botCloud(
  visibility: "task" | "private",
  fields: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return cloudRow("a", {
    chatKind: "bot",
    visibility,
    ownVisibility: visibility,
    ...fields,
  });
}

function threadCloud(
  chatId: string,
  fields: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return cloudRow(chatId, { chatKind: "thread", threadOf: "a", ...fields });
}

function workerCloud(
  chatId: string,
  parentChatId: string,
  fields: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return cloudRow(chatId, { parentChatId, ...fields });
}

/** A 1.6 list answer for a personal task, which states the task's sharing default. */
function setHierarchyList(rows: readonly CloudChatSummaryV16[]): void {
  setCloudChats(rows);
  setCloudSharingDefault("task");
}

function useHierarchyHost(): void {
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, HIERARCHY_MANIFEST);
}

describe("a bot row's privacy entry", () => {
  it("offers Make private between Archive and Delete for a shared own bot, in both menus", async () => {
    useHierarchyHost();
    setHierarchyList([botCloud("task", {})]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");
    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Make private",
      "Delete",
    ]);
    await userEvent.setup().keyboard("{Escape}");
    openContext("a");
    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Make private",
      "Delete",
    ]);
  });

  it("offers Share with task for a private own bot", async () => {
    useHierarchyHost();
    setHierarchyList([botCloud("private", {})]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Share with task",
      "Delete",
    ]);
  });

  it("updates the Make private counts while the dialog is open and sends only on confirm", async () => {
    useHierarchyHost();
    setHierarchyList([
      botCloud("task", {}),
      threadCloud("th1", {}),
      threadCloud("th2", {}),
      workerCloud("w1", "th1", {}),
      // The other owner's rows are not in the viewer's own map.
      threadCloud("th-other", {
        visibility: "task",
        isOwnedByViewer: false,
        identity: { taskId: EPIC_ID, chatId: "th-other", ownerUserId: "x" },
      }),
    ]);
    const { view, panelTree } = mountBotsList([bot("a", 20)]);
    const user = userEvent.setup();

    await openMore("a");
    await user.click(await screen.findByTestId("task-panel-bot-privacy-a"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Make Bot a private?")).not.toBeNull();
    expect(
      within(dialog).getByText(
        "Its 2 threads and 1 worker will also become private. Collaborators keep any copies they already cloned.",
      ),
    ).not.toBeNull();
    setHierarchyList([
      botCloud("task", {}),
      threadCloud("th1", {}),
      workerCloud("w1", "th1", {}),
    ]);
    view.rerender(panelTree("visible"));

    expect(
      within(dialog).getByText(
        "Its 1 thread and 1 worker will also become private. Collaborators keep any copies they already cloned.",
      ),
    ).not.toBeNull();
    expect(privacy.setVisibility).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Make private" }),
    );

    expect(privacy.setVisibility).toHaveBeenCalledTimes(1);
    expect(privacy.setVisibility.mock.calls[0]?.[0]).toEqual({
      taskId: EPIC_ID,
      chatId: "a",
      visibility: "private",
    });
  });

  it("makes the bot private at once, with no dialog, when nothing under it is shared", async () => {
    useHierarchyHost();
    setHierarchyList([
      botCloud("task", {}),
      threadCloud("th1", { visibility: "private", ownVisibility: "private" }),
    ]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");
    await userEvent
      .setup()
      .click(await screen.findByTestId("task-panel-bot-privacy-a"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(privacy.setVisibility.mock.calls[0]?.[0]).toEqual({
      taskId: EPIC_ID,
      chatId: "a",
      visibility: "private",
    });
  });

  it("shares at once and says how many chats you made private stay private, counting a 1.x private worker", async () => {
    useHierarchyHost();
    setHierarchyList([
      botCloud("private", {}),
      threadCloud("th-own-private", {
        visibility: "private",
        ownVisibility: "private",
      }),
      threadCloud("th-open", { visibility: "private", ownVisibility: "task" }),
      workerCloud("w-old", "th-open", {
        visibility: "private",
        ownVisibility: undefined,
      }),
    ]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");
    await userEvent
      .setup()
      .click(await screen.findByTestId("task-panel-bot-privacy-a"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(privacy.setVisibility.mock.calls[0]?.[0]).toEqual({
      taskId: EPIC_ID,
      chatId: "a",
      visibility: "task",
    });
    expect(privacy.toast).toHaveBeenCalledWith(
      "1 thread and 1 worker you made private will stay private.",
    );
  });

  it("shares with no toast when nothing under the bot stays private", async () => {
    useHierarchyHost();
    setHierarchyList([
      botCloud("private", {}),
      threadCloud("th1", { visibility: "private", ownVisibility: "task" }),
    ]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");
    await userEvent
      .setup()
      .click(await screen.findByTestId("task-panel-bot-privacy-a"));

    expect(privacy.setVisibility).toHaveBeenCalledTimes(1);
    expect(privacy.toast).not.toHaveBeenCalled();
  });

  it.each([
    {
      why: "the own row states no ownVisibility",
      manifest: HIERARCHY_MANIFEST,
      row: botCloud("task", { ownVisibility: undefined }),
    },
    {
      why: "listCloudChats is below 1.6",
      manifest: {
        ...HIERARCHY_MANIFEST,
        "epic.listCloudChats": { major: 1, minor: 5 },
      },
      row: botCloud("task", {}),
    },
    {
      why: "setCloudChatVisibility is below 1.2",
      manifest: {
        ...HIERARCHY_MANIFEST,
        "epic.setCloudChatVisibility": { major: 1, minor: 1 },
      },
      row: botCloud("task", {}),
    },
  ])("offers no privacy entry when $why", async ({ manifest, row }) => {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST, manifest);
    setHierarchyList([row]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Delete",
    ]);
  });

  it("offers no privacy entry on a list that states no sharing default (a team or unsupported task)", async () => {
    useHierarchyHost();
    setCloudChats([botCloud("task", {})]);
    mountBotsList([bot("a", 20)]);

    await openMore("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
      "Archive",
      "Delete",
    ]);
  });

  it("offers no privacy entry on a bot owned by someone else", async () => {
    useHierarchyHost();
    setHierarchyList([botCloud("task", {})]);
    mountBotsList([
      { ...bot("a", 20), userId: "other-user", ownedByViewer: false },
    ]);

    await openMore("a");

    expect(entryLabels()).toEqual([
      "Edit bot",
      "Skills",
      "New thread",
      "Copy ID",
    ]);
  });
});

describe("the Private mark in the Bots panel", () => {
  it("marks a private own bot, and a thread made private under a shared bot, when others are in the task", () => {
    useHierarchyHost();
    setHierarchyList([
      botCloud("private", {}),
      botCloud("task", {
        identity: { taskId: EPIC_ID, chatId: "b", ownerUserId: OWNER },
      }),
      threadCloud("th1", {
        threadOf: "b",
        visibility: "private",
        ownVisibility: "private",
      }),
    ]);
    mountBotsList([bot("a", 20), bot("b", 10), thread("th1", "b", 5)]);

    expect(within(botRow("a")).getByTestId("private-chat-mark")).not.toBeNull();
    expect(within(botRow("b")).queryByTestId("private-chat-mark")).toBeNull();
    expect(screen.getAllByTestId("private-chat-mark")).toHaveLength(2);
  });

  it("shows no mark on a task nobody else is in, or where the row states no ownVisibility", () => {
    useHierarchyHost();
    privacy.collaborators = 0;
    setHierarchyList([botCloud("private", {})]);
    mountBotsList([bot("a", 20)]);
    expect(screen.queryByTestId("private-chat-mark")).toBeNull();
  });

  it("shows no mark on a list that states no sharing default", () => {
    useHierarchyHost();
    setCloudChats([botCloud("private", {})]);
    mountBotsList([bot("a", 20)]);
    expect(screen.queryByTestId("private-chat-mark")).toBeNull();
  });

  it("shows no mark where the row states no ownVisibility", () => {
    useHierarchyHost();
    setHierarchyList([botCloud("private", { ownVisibility: undefined })]);
    mountBotsList([bot("a", 20)]);
    expect(screen.queryByTestId("private-chat-mark")).toBeNull();
  });
});
