import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  useAuthStore,
  type AuthContextMetadata,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  beginBotDelete,
  useBotDeleteStore,
} from "@/stores/task-bots/bot-delete-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * The bot settings dialog, on a host that supports the old Memory methods and
 * the run-settings methods: a bot has no memory any more, and its model is
 * changed below the composer, so the dialog reads and writes neither. Name,
 * Mascot and Slack are what it holds.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

const TASK_ID = "bot-settings-task";
const BOT_ID = "bot-settings-bot";
const OWNER_ID = "bot-settings-owner";
const SIBLING_ID = "bot-settings-sibling";
const THREAD_ID = "bot-settings-thread";
const WORKER_ID = "bot-settings-worker";
const NEW_CHAT_ID = "bot-settings-new-chat";
const HOST_ID = mockLocalHostEntry.hostId;

const MANIFEST = {
  "epic.getChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.getChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatAppearance": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.updateChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.renameChat": { major: 1, minor: 1, supportedMajors: [1] },
  "epic.deleteChat": { major: 1, minor: 2, supportedMajors: [1] },
  "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
};

function botChat(overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    ownedByViewer: true,
    ...overrides,
  });
}

/** Someone else's chat: the viewer is not its owner. */
const NOT_THEIRS: Partial<ChatProjection> = {
  userId: "bot-settings-other-person",
  ownedByViewer: false,
};

/**
 * The bot, a second bot (so it is not the task's last), a thread under the bot
 * and a worker under the thread; `bot` and `thread` say what differs.
 */
function botFamily(overrides: {
  readonly bot: Partial<ChatProjection>;
  readonly thread: Partial<ChatProjection>;
}): ReadonlyArray<ChatProjection> {
  return [
    botChat(overrides.bot),
    botChat({ id: SIBLING_ID, title: "Docs helper" }),
    chatProjection(THREAD_ID, {
      title: "Changelog thread",
      hostId: HOST_ID,
      userId: OWNER_ID,
      parentId: BOT_ID,
      threadOf: BOT_ID,
      chatKind: "thread",
      ...overrides.thread,
    }),
    chatProjection(WORKER_ID, {
      title: "Notes worker",
      hostId: HOST_ID,
      userId: OWNER_ID,
      parentId: THREAD_ID,
    }),
  ];
}

interface Scenario {
  readonly mascotWriteLands: boolean;
  readonly chats: ReadonlyArray<ChatProjection>;
  /** Chats the task's tree has no row for yet. */
  readonly notInTree: ReadonlyArray<string>;
  /** Chats the host refuses to delete. */
  readonly refusedDeletes: ReadonlyArray<string>;
}

interface Mounted {
  /** Every request the host received, by method, in order. */
  readonly requested: string[];
  readonly renames: string[];
  /** The chat of each `epic.deleteChat` the host received, in order. */
  readonly deletes: string[];
  /** The chat of each `epic.setChatArchived` the host received, in order. */
  readonly archives: string[];
  readonly store: OpenedStoreForTest["store"];
  /** Holds the host's answer to `epic.deleteChat` for `chatId`; calling the result lets it answer. */
  readonly hold: (chatId: string) => () => void;
}

/** The task's chats and tree, as the projector would leave them. */
function seedTask(
  store: OpenedStoreForTest["store"],
  chats: ReadonlyArray<ChatProjection>,
  notInTree: ReadonlyArray<string>,
): void {
  store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    tree: fixtureTreeSlice(
      chats
        .filter((chat) => !notInTree.includes(chat.id))
        .map((chat) => ({
          id: chat.id,
          parentId: chat.parentId,
          title: chat.title,
          type: "chat",
          createdAt: 0,
          updatedAt: 0,
        })),
    ),
    chatRecordListAuthoritative: true,
  });
}

/** A task with the one bot, and nothing under it. */
function mountDialog(options: { readonly mascotWriteLands: boolean }): Mounted {
  return mountScenario({
    mascotWriteLands: options.mascotWriteLands,
    chats: [botChat({})],
    notInTree: [],
    refusedDeletes: [],
  });
}

function mountScenario(scenario: Scenario): Mounted {
  const { mascotWriteLands, chats } = scenario;
  const hostId = HOST_ID;
  const requested: string[] = [];
  const renames: string[] = [];
  const deletes: string[] = [];
  const archives: string[] = [];
  const held = new Map<string, Promise<void>>();
  const record = <T,>(method: string, answer: T) => {
    return (request: unknown): T => {
      requested.push(method);
      if (method === "epic.renameChat") {
        const title = (request as { readonly title?: unknown }).title;
        if (typeof title === "string") renames.push(title);
      }
      return answer;
    };
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `bot-settings-${String(requested.length)}`,
    handlers: {
      // A read that never answers: nothing in the dialog may wait on it.
      "epic.getChatMemory": () => {
        requested.push("epic.getChatMemory");
        return new Promise<never>(() => undefined);
      },
      "epic.setChatMemory": record("epic.setChatMemory", { updated: true }),
      "epic.getChatRunSettings": () => {
        requested.push("epic.getChatRunSettings");
        return new Promise<never>(() => undefined);
      },
      "epic.setChatAppearance": record("epic.setChatAppearance", {
        updated: mascotWriteLands,
      }),
      "epic.updateChatRunSettings": record("epic.updateChatRunSettings", {
        updated: true,
      }),
      "epic.renameChat": record("epic.renameChat", { updated: true }),
      "epic.setChatArchived": (request) => {
        requested.push("epic.setChatArchived");
        archives.push(request.chatId);
        return { updated: true, outcome: "applied" };
      },
      "epic.deleteChat": async (request) => {
        requested.push("epic.deleteChat");
        deletes.push(request.chatId);
        await held.get(request.chatId);
        return {
          deleted: !scenario.refusedDeletes.includes(request.chatId),
          publicationChatId: null,
          outcome: "applied",
        };
      },
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "bot-settings-token",
    }),
  );
  spineRef.value = spine;
  recordNegotiatedHostManifest(hostId, MANIFEST);
  const epic = newEmptyEpicSession(TASK_ID, hostId);
  seedTask(epic.store, chats, scenario.notInTree);
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={epic}>
        <EpicSessionHostClientContext
          value={spine.createRequester(mockLocalHostEntry)}
        >
          <EpicViewTabContext value={viewTabId}>
            <BotSettingsDialogMount epicId={TASK_ID} />
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  act(() => {
    openBotSettings(TASK_ID, BOT_ID);
  });
  return {
    requested,
    renames,
    deletes,
    archives,
    store: epic.store,
    hold: (chatId) => {
      let release: () => void = () => undefined;
      held.set(
        chatId,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
  };
}

let viewerBefore: AuthContextMetadata | null = null;

beforeEach(() => {
  closeBotSettings();
  // The old memory read needs a viewer: with none, it never ran, whether or not
  // the dialog still asked for it. The bot's owner is the one looking.
  viewerBefore = useAuthStore.getState().contextMetadata;
  useAuthStore.setState({
    contextMetadata: { userId: OWNER_ID, username: "Owner" },
  });
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  cleanup();
  closeBotSettings();
  __setAgentActivityStateForTests({}, "local", null);
  useBotDeleteStore.setState({ deleting: {} });
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ contextMetadata: viewerBefore });
});

describe("a bot's settings dialog, on a host that supports the Memory methods", () => {
  it("draws no Memory label, box or caption", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    expect(screen.queryByText(/memory/i)).toBeNull();
    expect(screen.queryByLabelText(/memory/i)).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(1);
    expect(within(dialog).getByRole("textbox").getAttribute("value")).toBe(
      "Release helper",
    );
  });

  it("holds Name, Mascot and Slack, in that order, and no other field", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const dialog = screen.getByRole("dialog");

    // A field's heading is its label, or the caption above its controls.
    const headings = Array.from(
      dialog.querySelectorAll('label[data-slot="label"], span[id].font-medium'),
    ).map((heading) => heading.textContent.trim());
    expect(headings).toEqual(["Name", "Mascot", "Slack"]);
    expect(within(dialog).queryByText("Runs on")).toBeNull();
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
  });

  it("enables Save at once, with no read to wait on", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    const save = screen.getByRole("button", { name: "Save" });

    expect(save.hasAttribute("disabled")).toBe(false);
  });

  function editNameAndMascot(): void {
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    // A colour the bot does not wear now.
    const swatch = screen
      .getAllByRole("button", { name: /^Mascot: / })
      .find((button) => button.getAttribute("aria-pressed") === "false");
    if (swatch === undefined) throw new Error("no other mascot colour");
    fireEvent.click(swatch);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it("saves an edited name and mascot: the dialog closes once both land, with no memory or run-settings request and no error toast", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    editNameAndMascot();

    // The dialog closes only when every write has landed.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.renames).toEqual(["Release captain"]);
    // Every request the host saw, opening included: the host supports the
    // memory and run-settings methods, and none of them was sent.
    expect([...mounted.requested].sort()).toEqual([
      "epic.renameChat",
      "epic.setChatAppearance",
    ]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled();
  });

  it("stays open and says the mascot was not saved when the host does not apply it", async () => {
    const mounted = mountDialog({ mascotWriteLands: false });
    await screen.findByRole("dialog");

    editNameAndMascot();

    expect(
      await screen.findByText("Couldn't save Mascot. Save again to retry."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mounted.requested).toContain("epic.setChatAppearance");
  });
});

/** Delete bot is off, and the form's note (`note`) says why and is what describes the button. */
function expectDeleteBotOff(note: string): void {
  const button = screen.getByRole("button", { name: "Delete bot" });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(button.getAttribute("aria-describedby")).toBe(
    screen.getByText(note).id,
  );
}

async function openDeleteConfirm(): Promise<HTMLElement> {
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Delete bot" }));
  return screen.findByRole("dialog", { name: "Delete Release helper?" });
}

/** Presses Delete in the confirm while the host holds its answer for `chatId`, the first it is asked. */
async function pressDeleteHolding(
  mounted: Mounted,
  chatId: string,
): Promise<{ readonly confirm: HTMLElement; readonly release: () => void }> {
  const release = mounted.hold(chatId);
  const confirm = await openDeleteConfirm();
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    expect(mounted.deletes).toEqual([chatId]);
  });
  return { confirm, release };
}

/** A chat just created under `parentId`, its record not landed: no kind yet. */
function newChat(parentId: string): ChatProjection {
  return chatProjection(NEW_CHAT_ID, {
    title: "New helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    parentId,
  });
}

const pendingCreation = (
  state: OpenEpicState,
  pendingChatIds: readonly string[],
) => ({
  recordStandIns: { ...state.recordStandIns, pendingChatIds },
});

/** A second bot, filed under `parentId`. */
function nestedBot(parentId: string): ChatProjection {
  return botChat({
    id: "bot-settings-nested",
    title: "Inner helper",
    parentId,
  });
}

function scenarioOf(
  chats: ReadonlyArray<ChatProjection>,
  rest: Partial<Scenario>,
): Scenario {
  return {
    mascotWriteLands: true,
    chats,
    notInTree: [],
    refusedDeletes: [],
    ...rest,
  };
}

describe("a bot's Delete bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it("names what goes with the bot, deletes the worker, the thread and then the bot, and closes the settings", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText(
        "It is deleted for good, with its 1 thread and 1 worker. This can't be undone.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
  });

  it("stops at a refused thread: the bot is not requested, the confirm stays open and says how far it got", async () => {
    const mounted = mountScenario(
      scenarioOf(ownFamily, { refusedDeletes: [THREAD_ID] }),
    );

    const confirm = await openDeleteConfirm();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "Deleted 1 of 3 agents; stopped at “Changelog thread”: Deletion was refused.",
    );
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID]);
    expect(
      screen.queryByRole("dialog", { name: "Delete Release helper?" }),
    ).not.toBeNull();
  });

  it("is blocked while a chat under the bot is working", async () => {
    mountScenario(scenarioOf(ownFamily, {}));
    act(() => {
      __setAgentActivityStateForTests(
        { [TASK_ID]: { working: [WORKER_ID], turn: [] } },
        "local",
        null,
      );
    });

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText("“Notes worker” is working. Stop it first."),
    ).toBeTruthy();
    expect(
      within(confirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("is blocked while a thread is still moving", async () => {
    mountScenario(
      scenarioOf(botFamily({ bot: {}, thread: { pendingMove: true } }), {}),
    );

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText("“Changelog thread” is still moving."),
    ).toBeTruthy();
  });

  it("is blocked while a chat is on a computer that cannot take the delete, when Traycer cloud serves", async () => {
    mountScenario(scenarioOf(ownFamily, {}));
    act(() => {
      useSelectionAuthorityStore.setState({
        servingPeer: { kind: "pool" },
        leases: [{ hostId: HOST_ID, status: "connecting", dead: null }],
        returnWatchHostIds: [HOST_ID],
      });
    });

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText(
        "“Notes worker” is on a computer that isn't available. Wait for it to connect.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {
      why: "the bot is someone else's",
      chats: botFamily({ bot: NOT_THEIRS, thread: {} }),
      notInTree: [] as string[],
      note: "Delete bot: Only the bot's owner can delete it.",
    },
    {
      why: "a thread under the bot is someone else's",
      chats: botFamily({ bot: {}, thread: NOT_THEIRS }),
      notInTree: [] as string[],
      note: "Delete bot: Someone else has a chat under this bot.",
    },
    {
      why: "it is the task's only bot",
      chats: [botChat({})],
      notInTree: [] as string[],
      note: "A task needs at least one bot.",
    },
    {
      why: "the bot has no row in the task's tree yet",
      chats: ownFamily,
      notInTree: [BOT_ID],
      note: "Delete bot: It is still loading.",
    },
    {
      why: "another bot is directly under it",
      chats: [...ownFamily, nestedBot(BOT_ID)],
      notInTree: [] as string[],
      note: "Delete bot: Another bot is under this one.",
    },
    {
      why: "another bot is under its worker",
      chats: [...ownFamily, nestedBot(WORKER_ID)],
      notInTree: [] as string[],
      note: "Delete bot: Another bot is under this one.",
    },
  ])("is off, with the form's note saying why, when $why", async (row) => {
    const mounted = mountScenario(
      scenarioOf(row.chats, { notInTree: row.notInTree }),
    );
    await screen.findByRole("dialog");

    expectDeleteBotOff(row.note);
    expect(mounted.deletes).toEqual([]);
  });

  it("turns Archive and Delete off, with the task's last-bot note, when the only other bot is a provisional stand-in", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));
    act(() => {
      mounted.store.setState((state) => ({
        recordStandIns: {
          ...state.recordStandIns,
          provisionalChatSourceHosts: { [SIBLING_ID]: HOST_ID },
        },
      }));
    });
    await screen.findByRole("dialog");

    const note = "A task needs at least one bot.";
    expectDeleteBotOff(note);
    const archive = screen.getByRole("button", { name: "Archive bot" });
    expect(archive.hasAttribute("disabled")).toBe(true);
    expect(archive.getAttribute("aria-describedby")).toBe(
      screen.getByText(note).id,
    );
    fireEvent.click(archive);
    expect(mounted.requested).toEqual([]);
  });

  it("stops before the thread when the only other bot is archived while the worker's delete is in flight", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));
    const { confirm, release } = await pressDeleteHolding(mounted, WORKER_ID);

    act(() => {
      mounted.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [SIBLING_ID]: { ...state.chats.byId[SIBLING_ID], archivedAt: 1 },
          },
        },
      }));
    });
    release();

    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "Deleted 1 of 3 agents; stopped at “Changelog thread”: “Release helper” is the task's last bot. A task needs at least one bot.",
    );
    expect(mounted.deletes).toEqual([WORKER_ID]);
  });

  it.each([
    {
      what: "the thread is moved under another bot",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.map((chat) =>
          chat.id === THREAD_ID ? { ...chat, parentId: SIBLING_ID } : chat,
        ),
      reason: "One of its threads is under another chat.",
    },
    {
      what: "the thread is removed",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.filter((chat) => chat.id !== THREAD_ID),
      reason: "Its threads or workers changed. Review them and try again.",
    },
    {
      what: "the thread stops being the viewer's",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.map((chat) =>
          chat.id === THREAD_ID ? { ...chat, ...NOT_THEIRS } : chat,
        ),
      reason: "Someone else has a chat under this bot.",
    },
  ])(
    "stops before the next request when $what while the worker's delete is in flight",
    async ({ change, reason }) => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const { confirm, release } = await pressDeleteHolding(mounted, WORKER_ID);

      act(() => {
        seedTask(mounted.store, change(ownFamily), []);
      });
      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        `Deleted 1 of 3 agents; stopped at “Changelog thread”: ${reason}`,
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    },
  );

  it("is off while a delete of the bot runs, even in a reopened dialog, and each chat is requested once", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));
    const { release } = await pressDeleteHolding(mounted, WORKER_ID);

    act(() => {
      closeBotSettings();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      openBotSettings(TASK_ID, BOT_ID);
    });
    await screen.findByRole("dialog");

    expectDeleteBotOff("Delete bot: It is being deleted.");
    release();

    await waitFor(() => {
      expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
  });
  describe("while a chat under the bot is still being created", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    it("is off until its record lands, and then because it is a bot under this one", async () => {
      const mounted = mountScenario(scenarioOf([...pair, newChat(BOT_ID)], {}));
      act(() => {
        mounted.store.setState((state) =>
          pendingCreation(state, [NEW_CHAT_ID]),
        );
      });
      await screen.findByRole("dialog");

      expectDeleteBotOff("Delete bot: “New helper” is still being created.");

      act(() => {
        seedTask(
          mounted.store,
          [...pair, { ...newChat(BOT_ID), chatKind: "bot" }],
          [],
        );
        mounted.store.setState((state) => pendingCreation(state, []));
      });

      expectDeleteBotOff("Delete bot: Another bot is under this one.");
      expect(mounted.deletes).toEqual([]);
    });

    it("stops the delete before the next request when one starts under the thread", async () => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const { confirm, release } = await pressDeleteHolding(mounted, WORKER_ID);

      act(() => {
        seedTask(mounted.store, [...ownFamily, newChat(THREAD_ID)], []);
        mounted.store.setState((state) =>
          pendingCreation(state, [NEW_CHAT_ID]),
        );
      });
      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Deleted 1 of 3 agents; stopped at “Changelog thread”: “New helper” is still being created.",
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    });
  });

  describe("while another bot's delete is running", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    it("turns the other bot's Archive off, and its settings say the task needs a bot", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      const { release } = await pressDeleteHolding(mounted, BOT_ID);

      act(() => {
        closeBotSettings();
      });
      act(() => {
        openBotSettings(TASK_ID, SIBLING_ID);
      });
      await screen.findByRole("dialog");

      expectDeleteBotOff("A task needs at least one bot.");
      const archive = screen.getByRole("button", { name: "Archive bot" });
      expect(archive.hasAttribute("disabled")).toBe(true);
      expect(archive.getAttribute("aria-describedby")).toBe(
        screen.getByText("A task needs at least one bot.").id,
      );
      fireEvent.click(archive);
      release();

      await waitFor(() => {
        expect(useBotDeleteStore.getState().deleting).toEqual({});
      });
      expect(mounted.deletes).toEqual([BOT_ID]);
      expect(mounted.archives).toEqual([]);
    });

    it("refuses an Archive already open when the delete starts, and archives nothing", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      act(() => {
        closeBotSettings();
      });
      act(() => {
        openBotSettings(TASK_ID, SIBLING_ID);
      });
      await screen.findByRole("dialog");
      fireEvent.click(screen.getByRole("button", { name: "Archive bot" }));
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      // Before the form redraws: the press itself has to ask again.
      act(() => {
        beginBotDelete(TASK_ID, BOT_ID);
        fireEvent.click(
          within(confirm).getByRole("button", { name: "Archive" }),
        );
      });

      expect(
        await screen.findByText(
          "A task needs at least one bot. Docs helper stays.",
        ),
      ).toBeTruthy();
      expect(mounted.archives).toEqual([]);
    });

    it("archives the other bot when no delete is running, which is what the refusals above withhold", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      act(() => {
        closeBotSettings();
      });
      act(() => {
        openBotSettings(TASK_ID, SIBLING_ID);
      });
      await screen.findByRole("dialog");
      fireEvent.click(screen.getByRole("button", { name: "Archive bot" }));
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });
    });
  });
});

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));
