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
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";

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
const HOST_ID = mockLocalHostEntry.hostId;

const MANIFEST = {
  "epic.getChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.getChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatAppearance": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.updateChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.renameChat": { major: 1, minor: 1, supportedMajors: [1] },
  "epic.deleteChat": { major: 1, minor: 2, supportedMajors: [1] },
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
      "epic.deleteChat": (request) => {
        requested.push("epic.deleteChat");
        deletes.push(request.chatId);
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
  epic.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    tree: fixtureTreeSlice(
      chats
        .filter((chat) => !scenario.notInTree.includes(chat.id))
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
  return { requested, renames, deletes };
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

/** The reason Delete bot gives for being disabled: its wrapper's tooltip. */
async function deleteBotReason(): Promise<string> {
  const button = screen.getByRole("button", { name: "Delete bot" });
  expect(button.hasAttribute("disabled")).toBe(true);
  const wrapper = button.parentElement;
  if (wrapper === null) throw new Error("Delete bot has no wrapper");
  fireEvent.focus(wrapper);
  return (await screen.findByRole("tooltip")).textContent;
}

async function openDeleteConfirm(): Promise<HTMLElement> {
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Delete bot" }));
  return screen.findByRole("dialog", { name: "Delete Release helper?" });
}

describe("a bot's Delete bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it("names the bot and what goes with it, deletes the worker, the thread and then the bot, and closes the settings", async () => {
    const mounted = mountScenario({
      mascotWriteLands: true,
      chats: ownFamily,
      notInTree: [],
      refusedDeletes: [],
    });

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText(
        "It is deleted for good, with everything that belongs to it:",
      ),
    ).toBeTruthy();
    expect(within(confirm).getByText("1 thread")).toBeTruthy();
    expect(within(confirm).getByText("1 worker it started")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
  });

  it("stops at a refused thread: the bot is not requested, the confirm stays open and says how far it got", async () => {
    const mounted = mountScenario({
      mascotWriteLands: true,
      chats: ownFamily,
      notInTree: [],
      refusedDeletes: [THREAD_ID],
    });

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
    mountScenario({
      mascotWriteLands: true,
      chats: ownFamily,
      notInTree: [],
      refusedDeletes: [],
    });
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

  it.each([
    {
      why: "the bot is someone else's",
      chats: botFamily({ bot: NOT_THEIRS, thread: {} }),
      notInTree: [] as string[],
      reason: "Only the bot's owner can delete it.",
    },
    {
      why: "a thread under the bot is someone else's",
      chats: botFamily({ bot: {}, thread: NOT_THEIRS }),
      notInTree: [] as string[],
      reason: "Someone else has a chat under this bot.",
    },
    {
      why: "it is the task's only bot",
      chats: [botChat({})],
      notInTree: [] as string[],
      reason: "A task needs at least one bot.",
    },
    {
      why: "the bot has no row in the task's tree yet",
      chats: ownFamily,
      notInTree: [BOT_ID],
      reason: "It is still loading.",
    },
  ])("is disabled, and says why, when $why", async (scenario) => {
    mountScenario({
      mascotWriteLands: true,
      chats: scenario.chats,
      notInTree: scenario.notInTree,
      refusedDeletes: [],
    });
    await screen.findByRole("dialog");

    expect(await deleteBotReason()).toBe(scenario.reason);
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
