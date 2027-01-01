import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  PLAIN_LOOK,
  signInFor,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { ReactNode } from "react";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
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
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { userEvent } from "@testing-library/user-event";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  createServer,
  opsOf,
  type Server,
  NOT_CONNECTED_SLACK,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  closeBotSettings,
  openBotConfirm,
  openBotOverSettings,
  openBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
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
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  newEmptyEpicSession,
  newEmptyEpicSessionForUser,
} from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  beginBotLeaving,
  endBotLeaving,
  useBotLeavingStore,
} from "@/stores/task-bots/bot-leaving-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { FakeClient } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  setBotConfirmSkipped,
  useBotRulesListStore,
  type BotLeaveWindow,
} from "@/stores/task-bots/bot-rules-list-store";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { useUnaskedBotLeaveStore } from "@/stores/task-bots/unasked-bot-leave-store";

/**
 * The bot settings dialog, on a host that supports the run-settings methods: a
 * bot has no memory, and its model is changed below the composer, so the dialog
 * reads and writes neither. Name, Description, Mascot, Skills, the bot's
 * Channels and who can message it are what it holds.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

const session = vi.hoisted(() => ({
  generation: 0,
  chosenSignIn: () => session.generation,
  signInCurrent: (generation: number) => generation === session.generation,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : {
          hostClient: spineRef.value,
          hostId: null,
          directory: null,
          auth: session,
        },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null, directory: null },
}));

const taskHosts = vi.hoisted(() => ({
  /** Null: the real read, which has no cloud to ask here. */
  view: null as TaskHostsView | null,
}));
vi.mock("@/hooks/epic/use-task-hosts-view", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-hosts-view")>();
  return {
    ...actual,
    useTaskHostsView: (epicId: string) => {
      const real = actual.useTaskHostsView(epicId);
      return taskHosts.view ?? real;
    },
  };
});

/** The assistant task of someone only the tests of it sign in. */
const TASK_ID = assistantTaskIdFor("assistant-viewer");
const BOT_ID = "bot-settings-bot";
const OWNER_ID = "bot-settings-owner";
const SIBLING_ID = "bot-settings-sibling";
const THREAD_ID = "bot-settings-thread";
const WORKER_ID = "bot-settings-worker";
const NEW_CHAT_ID = "bot-settings-new-chat";
const HOST_ID = mockLocalHostEntry.hostId;

const MANIFEST = {
  "epic.getChatRunSettings": { major: 4, minor: 2, supportedMajors: [4] },
  "epic.setChatAppearance": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatDescription": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.updateChatRunSettings": { major: 1, minor: 3, supportedMajors: [1] },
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
      parentKind: "chat",
    }),
  ];
}

interface Scenario {
  readonly serve?: (store: Mounted["store"]) => void;
  readonly refuseRename?: (attempt: number) => boolean;
  readonly mascotWriteLands: boolean;
  /** Whether the host applies a description write. */
  readonly descriptionWriteLands: boolean;
  /** Whether the host lists `epic.setChatDescription` at all. */
  readonly descriptionSupported: boolean;
  readonly chats: ReadonlyArray<ChatProjection>;
  /** Chats the task's tree has no row for yet. */
  readonly notInTree: ReadonlyArray<string>;
  /** Chats the host refuses to delete. */
  readonly refusedDeletes: ReadonlyArray<string>;
  /** Chats whose archive the host answers with a failure. */
  readonly failedArchives: ReadonlyArray<string>;
  /**
   * How the server answers a read of what services keep in a bot; null leaves
   * it to the connectors' fake, which has no such read.
   */
  readonly inUseRead: (() => Promise<BotConnectorSettingsResult>) | null;
  /** What else the task's page draws beside the settings dialog. */
  readonly alongside: ReactNode;
  readonly usageBot: ConnectorUsageBot | null;
  readonly usageChatList: {
    readonly snapshotLoaded: boolean;
    readonly authoritative: boolean;
    readonly failed: boolean;
  } | null;
}

interface Mounted {
  readonly connectors: Server;
  readonly setFocused: (focused: boolean) => void;
  /** The connector server's requests, where the scenario answers `inUseRead`. */
  readonly connectorRequests: BotConnectorSettingsRequest[];
  /** Every request the host received, by method, in order. */
  readonly requested: string[];
  readonly renames: string[];
  readonly appearances: Array<ChatAppearance | null>;
  /** The description of each `epic.setChatDescription` the host received, in order. */
  readonly descriptions: Array<string | null>;
  /** The chat of each `epic.deleteChat` the host received, in order. */
  readonly deletes: string[];
  /** The chat of each `epic.setChatArchived` the host received, in order. */
  readonly archives: string[];
  /** Resolves once no write of the window's is in flight. */
  readonly writesSettled: () => Promise<void>;
  readonly store: OpenedStoreForTest["store"];
  readonly viewTabId: string;
  /** Ends this task's session and publishes `writeSessionEnded`. */
  readonly endSession: () => void;
  /** Holds the host's answer to `epic.deleteChat` for `chatId`; calling the result lets it answer. */
  readonly hold: (chatId: string) => () => void;
  /** As `hold`, for the host's answer to `epic.setChatArchived`. */
  readonly holdArchive: (chatId: string) => () => void;
  /** Resolves when the mock host receives this bot's archive request. */
  readonly whenArchiveRequested: (chatId: string) => Promise<void>;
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
  return mountScenario(
    scenarioOf([botChat({})], { mascotWriteLands: options.mascotWriteLands }),
  );
}

/** Makes the answer for `chatId` wait in `holds`; the result lets it through. */
function holdIn(holds: Map<string, Promise<void>>, chatId: string): () => void {
  let release: () => void = () => undefined;
  holds.set(
    chatId,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return release;
}

function mountScenario(scenario: Scenario): Mounted {
  const { mascotWriteLands, chats } = scenario;
  const appearances: Array<ChatAppearance | null> = [];
  const hostId = HOST_ID;
  const requested: string[] = [];
  const renames: string[] = [];
  const descriptions: Array<string | null> = [];
  const deletes: string[] = [];
  const archives: string[] = [];
  const held = new Map<string, Promise<void>>();
  const heldArchives = new Map<string, Promise<void>>();
  const archiveRequestWaiters = new Map<string, () => void>();
  const archiveRequests = new Map<string, Promise<void>>();
  for (const chat of chats) {
    let notifyRequest: () => void = () => undefined;
    archiveRequests.set(
      chat.id,
      new Promise<void>((resolve) => {
        notifyRequest = resolve;
      }),
    );
    archiveRequestWaiters.set(chat.id, notifyRequest);
  }
  const record = <T,>(method: string, answer: T) => {
    return (request: unknown): T => {
      requested.push(method);
      if (method === "epic.renameChat") {
        const title = (request as { readonly title?: unknown }).title;
        if (typeof title === "string") renames.push(title);
        if (scenario.refuseRename?.(renames.length))
          throw new Error("No rename answer.");
      }
      return answer;
    };
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `bot-settings-${String(requested.length)}`,
    handlers: {
      "epic.getChatRunSettings": () => {
        requested.push("epic.getChatRunSettings");
        return new Promise<never>(() => undefined);
      },
      "epic.setChatAppearance": (request) => {
        requested.push("epic.setChatAppearance");
        appearances.push(request.appearance);
        return { updated: mascotWriteLands };
      },
      "epic.setChatDescription": (request) => {
        requested.push("epic.setChatDescription");
        descriptions.push(request.description);
        return { updated: scenario.descriptionWriteLands };
      },
      "epic.updateChatRunSettings": record("epic.updateChatRunSettings", {
        updated: true,
      }),
      "epic.renameChat": record("epic.renameChat", { updated: true }),
      "epic.setChatArchived": async (request) => {
        requested.push("epic.setChatArchived");
        archives.push(request.chatId);
        archiveRequestWaiters.get(request.chatId)?.();
        await heldArchives.get(request.chatId);
        if (scenario.failedArchives.includes(request.chatId)) {
          throw new Error("The host refused the archive.");
        }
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
  const { "epic.setChatDescription": describe, ...withoutDescription } =
    MANIFEST;
  recordNegotiatedHostManifest(
    hostId,
    scenario.descriptionSupported
      ? { ...withoutDescription, "epic.setChatDescription": describe }
      : withoutDescription,
  );
  const epic = scenario.serve
    ? newEmptyEpicSessionForUser(TASK_ID, hostId, OWNER_ID).handle
    : newEmptyEpicSession(TASK_ID, hostId).handle;
  if (scenario.serve) scenario.serve(epic.store);
  else seedTask(epic.store, chats, scenario.notInTree);
  if (scenario.usageChatList !== null) {
    epic.store.setState({
      snapshotLoaded: scenario.usageChatList.snapshotLoaded,
      chatRecordListAuthoritative: scenario.usageChatList.authoritative,
      chatRecordListFailed: scenario.usageChatList.failed,
    });
  }
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  // The bot's chat platforms: none connected, so the Channels section adds
  // no field of its own to the ones these tests hold.
  const connectors = createServer({ channels: [NOT_CONNECTED_SLACK] });
  const connectorRequests: BotConnectorSettingsRequest[] = [];
  const { inUseRead } = scenario;
  const client =
    inUseRead === null
      ? connectors.client
      : new FakeClient((request) => {
          connectorRequests.push(request);
          if (request.op === "in-use.list") return inUseRead();
          if (request.op === "in-use.remove")
            return Promise.resolve({
              kind: "ok",
              answer: { op: request.op },
            });
          const origin = connectors.client.signIn();
          return origin === null
            ? Promise.resolve({ kind: "unauthorized" })
            : connectors.client.send(request, origin);
        });
  const editor = (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        <EpicSessionContext value={epic}>
          <EpicSessionHostClientContext
            value={spine.createRequester(mockLocalHostEntry)}
          >
            <EpicViewTabContext value={viewTabId}>
              <UsageAwareBotSettingsMount
                epicId={TASK_ID}
                tabId={viewTabId}
                enabled={scenario.usageBot !== null}
              />
              {scenario.alongside}
            </EpicViewTabContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const pane = (focused: boolean) => (
    <PaneSurfaceActivityContext.Provider value={{ visible: focused, focused }}>
      {editor}
    </PaneSurfaceActivityContext.Provider>
  );
  const { rerender } = render(pane(true));
  act(() => {
    if (scenario.usageBot === null) {
      openBotSettings(TASK_ID, BOT_ID, null, null);
    } else {
      openUsageBotSettings(
        scenario.usageBot,
        "channels",
        document.createElement("button"),
      );
    }
  });
  return {
    connectors,
    setFocused: (focused) => rerender(pane(focused)),
    connectorRequests,
    requested,
    renames,
    appearances,
    descriptions,
    deletes,
    archives,
    writesSettled: () =>
      waitFor(() => {
        expect(queryClient.isMutating()).toBe(0);
      }),
    store: epic.store,
    viewTabId,
    endSession: epic.dispose,
    hold: (chatId) => holdIn(held, chatId),
    holdArchive: (chatId) => holdIn(heldArchives, chatId),
    whenArchiveRequested: (chatId) => {
      const request = archiveRequests.get(chatId);
      if (request === undefined)
        throw new Error(`no archive request is expected for ${chatId}`);
      return request;
    },
  };
}

function UsageAwareBotSettingsMount(props: {
  readonly enabled: boolean;
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const active = useEpicCanvasStore(
    (state) =>
      state.activeTabId === props.tabId &&
      state.openTabOrder.includes(props.tabId),
  );
  return (
    <BotSettingsDialogMount
      epicId={props.epicId}
      usageActive={props.enabled ? active : undefined}
    />
  );
}

let viewerBefore: AuthContextMetadata | null = null;

beforeEach(() => {
  session.generation = 0;
  closeBotSettings();
  // The bot's owner is the one looking.
  viewerBefore = useAuthStore.getState().contextMetadata;
  useAuthStore.setState({
    contextMetadata: { userId: OWNER_ID, username: "Owner" },
  });
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  taskHosts.view = null;
  cleanup();
  resetNegotiatedManifests();
  closeBotSettings();
  act(() => useEpicCanvasStore.getState().closeTabsForEpics([TASK_ID]));
  __setAgentActivityStateForTests({}, "local", null);
  useBotLeavingStore.setState({ leaving: {} });
  useUnaskedBotLeaveStore.setState({ leaves: [] });
  useBotRulesListStore.setState({ skipped: {} });
  window.localStorage.clear();
  signOut();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ contextMetadata: viewerBefore });
});

describe("a bot's settings dialog, with no Memory field", () => {
  it("draws no Memory label, box or caption", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    expect(screen.queryByText(/memory/i)).toBeNull();
    expect(screen.queryByLabelText(/memory/i)).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(2);
    expect(within(dialog).getByLabelText("Name").getAttribute("value")).toBe(
      "Release helper",
    );
  });

  it("keeps Profile fields in order and shows the Channels connection on its tab", async () => {
    // Signed in, so the Channels section draws.
    signIn(OWNER_ID);
    onTestFinished(signOut);
    const user = userEvent.setup();
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));

    // A field's heading is its label, or the caption above its controls.
    const profileHeadings = Array.from(
      dialog.querySelectorAll('label[data-slot="label"], span[id].font-medium'),
    ).map((heading) => heading.textContent.trim());
    expect(profileHeadings).toEqual([
      "Name",
      "Description",
      "Mascot",
      "Skills",
    ]);
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    expect(within(dialog).queryByText("Runs on")).toBeNull();

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    const channels = await within(dialog).findByRole("region", {
      name: "Channels",
    });
    expect(
      await within(channels).findByRole("button", { name: "Add to Slack" }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Runs on")).toBeNull();
  });

  it("lets another bot open after the bot being edited disappears from the loaded list", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const opening = useBotSettingsDialogStore.getState().target;
    act(() => {
      mounted.store.setState({ snapshotLoaded: false });
      seedTask(
        mounted.store,
        [botChat({ id: SIBLING_ID, title: "Docs helper" })],
        [],
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBe(opening);

    act(() => mounted.store.setState({ snapshotLoaded: true }));
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    act(() => {
      openBotOverSettings({
        bot: {
          taskId: TASK_ID,
          botChatId: SIBLING_ID,
          botOwnerKey: OWNER_ID,
          title: "Docs helper",
        },
        initialTab: "channels",
        triggersOn: null,
        opener: null,
        releaseAnchor: null,
      });
    });
    expect(useBotSettingsDialogStore.getState().target?.botChatId).toBe(
      SIBLING_ID,
    );
  });

  it("keeps Save off until something changes, with no read to wait on", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    const save = screen.getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });

    expect(save.hasAttribute("disabled")).toBe(false);
  });

  it("keeps the unsaved profile when its pane loses and regains focus", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const swatch = changeNameAndMascot();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Triages releases" },
    });
    const swatchName = swatch.getAttribute("aria-label");
    if (swatchName === null) throw new Error("mascot colour has no label");
    mounted.setFocused(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    mounted.setFocused(true);
    await screen.findByRole("dialog");

    expect(screen.getByLabelText("Name")).toHaveProperty(
      "value",
      "Release captain",
    );
    expect(screen.getByLabelText("Description")).toHaveProperty(
      "value",
      "Triages releases",
    );
    expect(
      screen
        .getByRole("button", { name: swatchName })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(mounted.renames).toEqual([]);
    expect(mounted.descriptions).toEqual([]);
    expect(mounted.appearances).toEqual([]);
  });

  function changeNameAndMascot(): HTMLElement {
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    // A colour the bot does not wear now.
    const swatch = screen
      .getAllByRole("button", { name: /^Mascot: / })
      .find((button) => button.getAttribute("aria-pressed") === "false");
    if (swatch === undefined) throw new Error("no other mascot colour");
    fireEvent.click(swatch);
    return swatch;
  }

  function editNameAndMascot(): void {
    changeNameAndMascot();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it("saves an edited name and mascot: the window stays open once both land, with no run-settings request and no error toast", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    editNameAndMascot();

    await expectLanded(mounted);
    expect(mounted.renames).toEqual(["Release captain"]);
    // Every request the host saw, opening included: the host supports the
    // run-settings methods, and none of them was sent.
    expect([...mounted.requested].sort()).toEqual([
      "epic.renameChat",
      "epic.setChatAppearance",
    ]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled();
  });

  it("keeps the picked mascot when the bot moves to a computer without appearance support", async () => {
    const hostId = "newer-computer";
    recordNegotiatedHostManifest(hostId, MANIFEST);
    const mounted = mountScenario(scenarioOf([botChat({ hostId })], {}));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Mascot: Blue" }));
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.renameChat": MANIFEST["epic.renameChat"],
      });
      seedTask(mounted.store, [botChat({})], []);
    });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await mounted.writesSettled();

    expect(mounted.renames).toEqual(["Release captain"]);
    expect(mounted.appearances).toEqual([]);
    await screen.findByText("Couldn't save Mascot. Save again to retry.");
    act(() => recordNegotiatedHostManifest(HOST_ID, MANIFEST));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await expectLanded(mounted);
    expect(mounted.appearances).toMatchObject([{ color: "#6aa7f5" }]);
    expect(mounted.renames).toEqual(["Release captain"]);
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

describe("the assistant task's bot with no saved look", () => {
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it.each([
    ["teal after a rename", [], "#4fc3c8"],
    ["a picked colour", ["Mascot: Blue"], "#6aa7f5"],
  ])("saves the plain parts with %s", async (_name, picks, color) => {
    signInFor("assistant-viewer");
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    expect(
      screen.getAllByRole("button", { name: /^Mascot: /, pressed: true }),
    ).toEqual([screen.getByRole("button", { name: "Mascot: Teal" })]);
    picks.forEach(press);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    press("Save");

    await expectLanded(mounted);
    expect(mounted.appearances).toMatchObject([{ ...PLAIN_LOOK, color }]);
  });

  it("has nothing to save after Reset in Customize", async () => {
    signInFor("assistant-viewer");
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    ["Mascot: Blue", "Customize", "Reset"].forEach(press);

    const save = screen.getByRole("button", { name: "Save", hidden: true });
    expect(save.hasAttribute("disabled")).toBe(true);
  });
});

describe("usage bot edit promotion", () => {
  const usageBot: ConnectorUsageBot = {
    taskId: TASK_ID,
    botOwnerKey: OWNER_ID,
    botChatId: BOT_ID,
    title: "Release helper",
  };

  it("waits for the authoritative chat list before promoting the exact bot", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: false,
          failed: false,
        },
      }),
    );

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage?.bot).toEqual(
        usageBot,
      );
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();

    act(() => mounted.store.setState({ chatRecordListAuthoritative: true }));

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: TASK_ID,
        botOwnerKey: OWNER_ID,
        botChatId: BOT_ID,
        usageTabId: mounted.viewTabId,
      });
    });
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    mounted.endSession();
  });

  it("clears a failed chat-list read", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: false,
          failed: true,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });

  it("clears a bot missing from an authoritative chat list", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({ id: SIBLING_ID, title: "Docs helper" })], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: true,
          failed: false,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });

  it("retires a pending usage edit when its tab leaves before the chat list loads", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: false,
          authoritative: false,
          failed: false,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage?.bot).toEqual(
        usageBot,
      );
    });

    act(() => useEpicCanvasStore.getState().closeTab(mounted.viewTabId));

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });
});

describe("a bot's Description field", () => {
  const STORED = "Reviews pull requests";

  function mountWith(
    chat: Partial<ChatProjection>,
    rest: Partial<Scenario>,
  ): Mounted {
    return mountScenario(scenarioOf([botChat(chat)], rest));
  }

  const field = (): HTMLTextAreaElement =>
    screen.getByLabelText("Description") as HTMLTextAreaElement;

  it("shows the stored description", async () => {
    mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    expect(field().value).toBe(STORED);
    expect(field().disabled).toBe(false);
  });

  it("saves an edit trimmed", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "  Triages issues \n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await expectLanded(mounted);
    expect(mounted.descriptions).toEqual(["Triages issues"]);
  });

  it("saves a cleared field as null", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await expectLanded(mounted);
    expect(mounted.descriptions).toEqual([null]);
  });

  it("sends no description write when the text is unchanged, even with stray spaces", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: ` ${STORED} ` } });

    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(mounted.requested).not.toContain("epic.setChatDescription");
  });

  it.each([
    {
      why: "the viewer does not own the bot",
      chat: NOT_THEIRS,
      rest: {},
    },
    {
      why: "the host does not support the method",
      chat: {},
      rest: { descriptionSupported: false },
    },
  ])("is disabled when $why", async ({ chat, rest }) => {
    mountWith({ description: STORED, ...chat }, rest);
    await screen.findByRole("dialog");

    expect(field().disabled).toBe(true);
  });

  it("keeps an edited description when the bot moves to an older computer before Save", async () => {
    const hostId = "newer-computer";
    recordNegotiatedHostManifest(hostId, MANIFEST);
    const mounted = mountWith(
      { description: STORED, hostId },
      { descriptionSupported: false },
    );
    await screen.findByRole("dialog");
    expect(field().disabled).toBe(false);
    fireEvent.change(field(), { target: { value: "Triages issues" } });
    act(() => seedTask(mounted.store, [botChat({ description: STORED })], []));
    expect(field().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Couldn't save Description. Save again to retry.");

    expect(mounted.renames).toEqual(["Release captain"]);
    expect(mounted.descriptions).toEqual([]);
    expect(field().value).toBe("Triages issues");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("stays open and says the description was not saved when the host does not apply it", async () => {
    const mounted = mountWith(
      { description: STORED },
      { descriptionWriteLands: false },
    );
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "Triages issues" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText(
        "Couldn't save Description. Save again to retry.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mounted.descriptions).toEqual(["Triages issues"]);
  });

  it("counts characters from 400 and not below", async () => {
    mountWith({}, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "a".repeat(399) } });
    expect(screen.queryByText("399/500")).toBeNull();
    expect(screen.queryByText(/^\d+\/500$/)).toBeNull();

    fireEvent.change(field(), { target: { value: "a".repeat(400) } });
    expect(screen.getByText("400/500")).toBeTruthy();
  });
});

describe("saving a new bot's name", () => {
  const name = "Moss Friend";
  const warning = "Couldn't rename it. Save again to retry.";
  const bot = {
    ...listedChatRecord({
      chatId: BOT_ID,
      ownerUserId: "env_01HZX3K7M8N9P0Q1R2S3T4V5W6",
      originHostId: HOST_ID,
      title: "",
      parentChatId: null,
      docResident: false,
    }),
    chatKind: "bot" as const,
    ownerEpoch: 0,
    publicId: null,
  };
  function push(
    store: Mounted["store"],
    revision: number,
    title: string,
    isTitleEditedByUser: boolean,
  ) {
    const { docResident: _home, evicted: _evicted, ...row } = bot;
    const delta = {
      kind: "upsert" as const,
      epicId: TASK_ID,
      record: { ...row, revision, title, isTitleEditedByUser },
    };
    store.getState().applyChatRecordDeltas([delta]);
    store.getState().applyChatRecordRefDeltas([delta], OWNER_ID);
  }
  function listBot(store: Mounted["store"], row: typeof bot) {
    store.getState().applyChatRecordRefs([row], null, true, OWNER_ID);
    store.getState().applyChatRecords([row], null);
  }
  async function editName() {
    await userEvent
      .setup()
      .click(await screen.findByRole("tab", { name: "Profile" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: name },
    });
  }
  function save() {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it.each([
    { phone: false, first: "creation" },
    { phone: true, first: "stream" },
    { phone: true, first: "creation" },
    { phone: false, first: "stream" },
  ])(
    "sends once before the list when $first arrives first (phone $phone)",
    async ({ phone, first }) => {
      setPhoneLayoutOnly(phone);
      onTestFinished(() => setPhoneLayoutOnly(false));
      signIn(OWNER_ID);
      const mounted = mountScenario(
        scenarioOf([], {
          serve(store) {
            store.getState().applyChatRecords([], null);
            const create = () =>
              store.getState().beginPendingChatCreation({
                chatId: BOT_ID,
                hostId: HOST_ID,
                ownerUserId: OWNER_ID,
                parentChatId: null,
                title: "",
                confirmedHere: true,
              });
            if (first === "creation") create();
            push(store, 1, "", false);
            if (first === "stream") create();
          },
        }),
      );
      await editName();
      expect(screen.getByRole("dialog").hasAttribute("data-bot-editor")).toBe(
        !phone,
      );
      save();
      await mounted.writesSettled();
      expect(mounted.renames).toEqual([name]);
      act(() => push(mounted.store, 2, "Best Closed Terrarium Mosses", false));
      expect(mounted.store.getState().chats.byId[BOT_ID].title).toBe(name);
      act(() => push(mounted.store, 3, name, true));
      expect(screen.queryByText(warning)).toBeNull();
      await expectLanded(mounted);
    },
  );

  async function refusedName() {
    signIn(OWNER_ID);
    const mounted = mountScenario(
      scenarioOf([], {
        serve: (store) => listBot(store, bot),
        refuseRename: (attempt) => attempt === 1,
      }),
    );
    await editName();
    save();
    await screen.findByText(warning);
    await mounted.writesSettled();
    expect(mounted.renames).toEqual([name]);
    return mounted;
  }

  it("clears the failed name as soon as the retry succeeds, even while mention names refresh", async () => {
    const mounted = await refusedName();
    const { connectors } = mounted;
    const reads = () => opsOf(connectors, "mentions.list").length;
    const before = reads();
    const gate = Promise.withResolvers<void>();
    connectors.state.mentionsGate = gate.promise;
    try {
      save();
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      expect(mounted.renames).toEqual([name, name]);
      expect(screen.queryByText(warning)).toBeNull();
    } finally {
      gate.resolve();
      await mounted.writesSettled();
    }
  });

  it("keeps a newer edit dirty when the host confirms the earlier name", async () => {
    const mounted = await refusedName();
    const field = screen.getByLabelText("Name");
    fireEvent.change(field, { target: { value: "Fern Friend" } });
    act(() => push(mounted.store, 2, name, true));
    expect(screen.queryByText(warning)).toBeNull();
    expect(field).toHaveProperty("value", "Fern Friend");
    save();
    await expectLanded(mounted);
    expect(mounted.renames).toEqual([name, "Fern Friend"]);
  });

  it("keeps only the failed description if the manual title arrives before the rename rejects", async () => {
    signIn(OWNER_ID);
    const mounted = mountScenario(
      scenarioOf([], {
        serve: (store) => listBot(store, bot),
        descriptionWriteLands: false,
        refuseRename: () => {
          push(mounted.store, 2, name, true);
          return true;
        },
      }),
    );
    await editName();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Moss tips" },
    });
    save();
    await screen.findByText("Couldn't save Description. Save again to retry.");
    expect(screen.queryByText(warning)).toBeNull();
    save();
    await mounted.writesSettled();
    expect(mounted.descriptions).toEqual(["Moss tips", "Moss tips"]);
    expect(mounted.renames).toEqual([name]);
  });

  it("ignores a manual title from another copy", async () => {
    const mounted = await refusedName();
    act(() =>
      listBot(mounted.store, {
        ...bot,
        title: name,
        isTitleEditedByUser: true,
        ownerEpoch: 1,
      }),
    );
    expect(screen.queryByText(warning)).not.toBeNull();
  });

  it("recognizes a saved name after a lost answer only when the host confirms the manual title", async () => {
    const mounted = await refusedName();
    act(() => push(mounted.store, 2, name, false));
    expect(screen.queryByText(warning)).not.toBeNull();
    act(() => push(mounted.store, 3, name, true));
    expect(screen.queryByText(warning)).toBeNull();
    await expectLanded(mounted);
    expect(mounted.renames).toEqual([name]);
  });
});

/** The window stays open with every write landed and nothing left to save. */
async function expectLanded(mounted: Mounted): Promise<void> {
  await mounted.writesSettled();
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });
  expect(screen.getByRole("dialog")).toBeTruthy();
}

/** Opens a confirm as the bot's row menu does, in place of what is open. */
function openConfirm(
  view: "archive" | "delete",
  botId: string,
  opener: HTMLElement | null,
): void {
  act(() => {
    closeBotSettings();
  });
  act(() => {
    openBotConfirm({
      taskId: TASK_ID,
      botChatId: botId,
      view,
      opener,
      releaseAnchor: null,
    });
  });
}

/** The delete confirm says why it cannot run, and Delete is off. */
function expectDeleteOff(confirm: HTMLElement, reason: string): void {
  expect(
    within(confirm).getByTestId("confirm-blocked-reason").textContent,
  ).toBe(reason);
  expect(
    within(confirm)
      .getByRole("button", { name: "Delete" })
      .hasAttribute("disabled"),
  ).toBe(true);
}

async function openDeleteConfirm(): Promise<HTMLElement> {
  openConfirm("delete", BOT_ID, null);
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
    descriptionWriteLands: true,
    descriptionSupported: true,
    chats,
    notInTree: [],
    refusedDeletes: [],
    failedArchives: [],
    inUseRead: null,
    alongside: null,
    usageBot: null,
    usageChatList: null,
    ...rest,
  };
}

describe("a bot's Archive bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  async function openArchiveConfirm(): Promise<HTMLElement> {
    openConfirm("archive", BOT_ID, null);
    return screen.findByRole("dialog", { name: "Archive Release helper?" });
  }

  it("names what goes with the bot, and archives the worker, the thread and then the bot, with no panel row for the worker", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));

    const confirm = await openArchiveConfirm();

    expect(within(confirm).getByText("Archived with it")).toBeTruthy();
    expect(within(confirm).getByText("1 thread, 1 worker")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

    await waitFor(() => {
      expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
  });

  it.each([
    { held: WORKER_ID, sent: [WORKER_ID] },
    { held: THREAD_ID, sent: [WORKER_ID, THREAD_ID] },
  ])(
    "starts no further archive phase when the sign-in ends during $held",
    async ({ held, sent }) => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const release = mounted.holdArchive(held);
      const confirm = await openArchiveConfirm();
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await mounted.whenArchiveRequested(held);
      session.generation++;
      release();
      await mounted.writesSettled();
      expect(mounted.archives).toEqual(sent);
    },
  );

  it("keeps the bot and thread when a worker refuses and leaves queued workers alone", async () => {
    const more = Array.from({ length: 5 }, (_, index) =>
      chatProjection(`extra-worker-${index}`, {
        hostId: HOST_ID,
        userId: OWNER_ID,
        parentId: THREAD_ID,
        parentKind: "chat",
      }),
    );
    const mounted = mountScenario(
      scenarioOf([...ownFamily, ...more], { failedArchives: [WORKER_ID] }),
    );
    const confirm = await openArchiveConfirm();
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

    const alert = await within(confirm).findByRole("alert");
    expect(mounted.archives).toHaveLength(4);
    expect(mounted.archives).toContain(WORKER_ID);
    expect(mounted.archives).not.toContain(THREAD_ID);
    expect(mounted.archives).not.toContain(BOT_ID);
    expect(alert.textContent).toBe(
      "Couldn't archive 3 of its workers. Release helper stays. Try again.",
    );
  });

  it("archives the task's only bot and its workers", async () => {
    const mounted = mountScenario(
      scenarioOf(
        [
          botChat({}),
          chatProjection(WORKER_ID, {
            title: "Notes worker",
            hostId: HOST_ID,
            userId: OWNER_ID,
            parentId: BOT_ID,
          }),
        ],
        {},
      ),
    );
    const release = mounted.holdArchive(BOT_ID);
    const confirm = await openArchiveConfirm();
    const archiveRequested = mounted.whenArchiveRequested(BOT_ID);
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
    await archiveRequested;
    release();
    await waitForElementToBeRemoved(confirm);
    expect(mounted.archives).toEqual([WORKER_ID, BOT_ID]);
  });
});

describe("closing a confirmation opened from a bot's row", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it.each([
    { view: "archive" as const, confirm: "Archive Release helper?" },
    { view: "delete" as const, confirm: "Delete Release helper?" },
  ])(
    "returns focus to the $view confirm's opener, on Cancel and Escape",
    async ({ view, confirm }) => {
      mountScenario(
        scenarioOf(ownFamily, {
          alongside: <button type="button">Row actions</button>,
        }),
      );
      await screen.findByRole("dialog");
      const user = userEvent.setup();
      for (const close of [
        () => user.click(screen.getByRole("button", { name: "Cancel" })),
        () => user.keyboard("{Escape}"),
      ]) {
        act(() => {
          closeBotSettings();
        });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        const opener = screen.getByRole("button", { name: "Row actions" });
        openConfirm(view, BOT_ID, opener);
        const dialog = await screen.findByRole("dialog", { name: confirm });
        await close();
        await waitFor(() => expect(dialog.isConnected).toBe(false));
        await waitFor(() => expect(document.activeElement).toBe(opener));
      }
    },
  );
});

describe("deleting a thread with workers", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  async function openThreadDelete() {
    const mounted = mountScenario(
      scenarioOf(ownFamily, {
        alongside: (
          <AgentDeleteConfirmDialog
            nodeId={THREAD_ID}
            open
            onOpenChange={() => undefined}
            title='Delete thread "Changelog thread"?'
            actionLabel="Delete thread"
            isPending={false}
            blockedReason={null}
            onConfirm={() => undefined}
          />
        ),
      }),
    );
    act(() => closeBotSettings());
    const confirm = await screen.findByRole("dialog", {
      name: 'Delete thread "Changelog thread"?',
    });
    expect(within(confirm).getByText(/the worker "Notes worker"/)).toBeTruthy();
    return { mounted, confirm };
  }

  it.each<{ change: string; thread: Partial<ChatProjection> }>([
    {
      change: "becomes a bot",
      thread: { chatKind: "bot", threadOf: undefined, parentId: null },
    },
    {
      change: "moves to another bot",
      thread: { threadOf: SIBLING_ID, parentId: SIBLING_ID },
    },
    { change: "changes owner", thread: NOT_THEIRS },
    { change: "changes computer", thread: { hostId: "another-computer" } },
  ])(
    "stops if the thread $change while its worker is being deleted",
    async ({ thread }) => {
      const { mounted, confirm } = await openThreadDelete();
      const release = mounted.hold(WORKER_ID);
      fireEvent.click(
        within(confirm).getByRole("button", { name: "Delete both" }),
      );
      await waitFor(() => expect(mounted.deletes).toEqual([WORKER_ID]));
      act(() => seedTask(mounted.store, botFamily({ bot: {}, thread }), []));
      release();
      expect((await within(confirm).findByRole("alert")).textContent).toContain(
        "Review the thread and try again.",
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    },
  );

  it("blocks a moving worker until its role settles", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(
        mounted.store,
        ownFamily.map((chat) =>
          chat.id === WORKER_ID ? { ...chat, pendingMove: true } : chat,
        ),
        [],
      ),
    );
    expect(
      within(confirm).getByText("“Notes worker” is still moving."),
    ).toBeTruthy();
    expect(
      within(confirm).getByTestId("confirm-action").hasAttribute("disabled"),
    ).toBe(true);
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
    act(() => seedTask(mounted.store, ownFamily, []));
    expect(
      within(confirm)
        .getByRole("button", { name: "Delete both" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("allows keeping a worker only after the registry confirms its computer is gone", async () => {
    signIn(OWNER_ID);
    const { mounted, confirm } = await openThreadDelete();
    const remote = "former-computer";
    const authority = mountTestSelectionAuthority({
      accountId: OWNER_ID,
      localHostId: HOST_ID,
      hosts: [
        { hostId: HOST_ID, kind: "local", teamOwned: false, route: "relay" },
      ],
      readyComputers: [HOST_ID],
    });
    act(() => {
      authority.publishRegistry(null);
      seedTask(
        mounted.store,
        ownFamily.map((chat) =>
          chat.id === WORKER_ID ? { ...chat, hostId: remote } : chat,
        ),
        [],
      );
    });
    const action = () => within(confirm).getByTestId("confirm-action");
    expect(action().hasAttribute("disabled")).toBe(true);
    act(() => {
      authority.publishRegistry([HOST_ID, remote]);
    });
    expect(action().hasAttribute("disabled")).toBe(true);
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
    act(() => {
      authority.publishRegistry([HOST_ID]);
    });
    expect(
      within(confirm).getByRole("checkbox").getAttribute("aria-checked"),
    ).toBe("false");
    expect(action().textContent).toBe("Delete thread");
    expect(action().hasAttribute("disabled")).toBe(false);
    act(() => {
      authority.publishRegistry([HOST_ID, remote]);
    });
    expect(action().hasAttribute("disabled")).toBe(true);
  });

  it("drops the focused delete action even when the single thread gains its first worker", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(
        mounted.store,
        ownFamily.filter((chat) => chat.id !== WORKER_ID),
        [],
      ),
    );
    const button = within(confirm).getByRole("button", {
      name: "Delete thread",
    });
    button.focus();
    act(() => seedTask(mounted.store, ownFamily, []));
    expect(button.isConnected).toBe(false);
    expect(mounted.deletes).toEqual([]);
  });

  it("rejects a stale press if a second worker arrived before the dialog redrew", async () => {
    const { mounted, confirm } = await openThreadDelete();
    const button = within(confirm).getByRole("button", { name: "Delete both" });
    act(() => {
      seedTask(mounted.store, [...ownFamily, newChat(THREAD_ID)], []);
      fireEvent.click(button);
    });
    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "The nested agents changed. Review the updated count and try again.",
    );
    expect(mounted.deletes).toEqual([]);
    expect(within(confirm).getByText(/1 thread and 2 workers/)).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Delete all 3" }),
    ).toBeTruthy();
  });

  it("restores the unchecked choice if a bot appears under a worker", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(mounted.store, [...ownFamily, nestedBot(WORKER_ID)], []),
    );
    const choice = within(confirm).getByRole("checkbox", {
      name: "Also delete all 2 nested agents",
    });
    expect(choice.getAttribute("aria-checked")).toBe("false");
    expect(
      within(confirm).getByRole("button", { name: "Delete thread" }),
    ).toBeTruthy();
    expect(mounted.deletes).toEqual([]);
  });

  it("stops before the thread and shows the new worker when one arrives during deletion", async () => {
    const { mounted, confirm } = await openThreadDelete();
    const release = mounted.hold(WORKER_ID);
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete both" }),
    );
    await waitFor(() => expect(mounted.deletes).toEqual([WORKER_ID]));
    const late = newChat(THREAD_ID);
    act(() => seedTask(mounted.store, [...ownFamily, late], []));
    release();
    expect((await within(confirm).findByRole("alert")).textContent).toContain(
      "Deleted 1 of 2 agents; stopped at “Changelog thread”",
    );
    expect(mounted.deletes).toEqual([WORKER_ID]);
    act(() =>
      seedTask(
        mounted.store,
        [...ownFamily.filter((chat) => chat.id !== WORKER_ID), late],
        [],
      ),
    );
    expect(within(confirm).getByText(/the worker "New helper"/)).toBeTruthy();
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
  });
});

describe("a bot's Delete bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it("names what goes with the bot, deletes the worker, the thread and then the bot, and closes the confirm", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));

    const confirm = await openDeleteConfirm();

    expect(within(confirm).getByText("Deleted with it")).toBeTruthy();
    expect(
      within(confirm).getByText("Chat history, 1 thread, 1 worker"),
    ).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
  });

  it("says a destroyed sandbox leaves nothing to remove there, and still deletes", async () => {
    taskHosts.view = {
      kind: "hosts",
      hosts: [
        {
          hostId: HOST_ID,
          label: "build-box",
          principal: { kind: "user", id: OWNER_ID },
          reach: "same_principal",
          sandboxEnd: {
            state: "destroyed",
            destroyedAt: 1,
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      ],
    };
    const mounted = mountScenario(scenarioOf([botChat({})], {}));

    const confirm = await openDeleteConfirm();

    expect(confirm.textContent).toContain(
      "Its sandbox is already destroyed, so nothing is left to remove there. This can't be undone.",
    );
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(mounted.deletes).toEqual([BOT_ID]);
    });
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
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay-refused",
          },
        ],
      });
    });

    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().leases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostId: HOST_ID, status: "connecting" }),
      ]),
    );
    expect(useSelectionAuthorityStore.getState().returnWatchHostIds).toContain(
      HOST_ID,
    );

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText(
        "“Notes worker” is on a computer that isn't available. Wait for it to connect.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {
      why: "a thread under the bot is someone else's",
      chats: botFamily({ bot: {}, thread: NOT_THEIRS }),
      notInTree: [] as string[],
      reason: "Someone else has a chat under this bot.",
    },
    {
      why: "the bot has no row in the task's tree yet",
      chats: ownFamily,
      notInTree: [BOT_ID],
      reason: "It is still loading.",
    },
    {
      why: "another bot is directly under it",
      chats: [...ownFamily, nestedBot(BOT_ID)],
      notInTree: [] as string[],
      reason: "Another bot is under this one.",
    },
    {
      why: "another bot is under its worker",
      chats: [...ownFamily, nestedBot(WORKER_ID)],
      notInTree: [] as string[],
      reason: "Another bot is under this one.",
    },
  ])("is off, with the confirm saying why, when $why", async (row) => {
    const mounted = mountScenario(
      scenarioOf(row.chats, { notInTree: row.notInTree }),
    );

    const confirm = await openDeleteConfirm();

    expectDeleteOff(confirm, row.reason);
    expect(mounted.deletes).toEqual([]);
  });

  it("deletes the task's only bot", async () => {
    const mounted = mountScenario(scenarioOf([botChat({})], {}));
    const confirm = await openDeleteConfirm();

    expect(
      within(confirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitForElementToBeRemoved(confirm);
    expect(mounted.deletes).toEqual([BOT_ID]);
  });

  it("releases an archived bot when its task session ends before the archive arrives", async () => {
    const first = mountScenario(scenarioOf([botChat({})], {}));
    const releaseFirstArchive = first.holdArchive(BOT_ID);
    openConfirm("archive", BOT_ID, null);
    const firstConfirm = await screen.findByRole("dialog", {
      name: "Archive Release helper?",
    });
    const firstArchiveRequested = first.whenArchiveRequested(BOT_ID);
    fireEvent.click(
      within(firstConfirm).getByRole("button", { name: "Archive" }),
    );
    await firstArchiveRequested;
    releaseFirstArchive();
    await waitForElementToBeRemoved(firstConfirm);

    expect(useBotLeavingStore.getState().leaving).toEqual({
      [`${TASK_ID}\u0000${BOT_ID}`]: "archive",
    });
    first.endSession();
    expect(useBotLeavingStore.getState().leaving).toEqual({});

    cleanup();
    closeBotSettings();
    const reopened = mountScenario(scenarioOf([botChat({})], {}));
    const deleteConfirm = await openDeleteConfirm();
    expect(
      within(deleteConfirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(false);

    openConfirm("archive", BOT_ID, null);
    const secondConfirm = await screen.findByRole("dialog", {
      name: "Archive Release helper?",
    });
    const secondArchiveRequested = reopened.whenArchiveRequested(BOT_ID);
    fireEvent.click(
      within(secondConfirm).getByRole("button", { name: "Archive" }),
    );
    await secondArchiveRequested;
    await waitForElementToBeRemoved(secondConfirm);
    expect(reopened.archives).toEqual([BOT_ID]);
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

  it("is off while a delete of the bot runs, even in a reopened confirm, and each chat is requested once", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));
    const { release } = await pressDeleteHolding(mounted, WORKER_ID);

    act(() => {
      closeBotSettings();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const reopened = await openDeleteConfirm();

    expectDeleteOff(reopened, "It is being deleted.");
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
      const confirm = await openDeleteConfirm();

      expectDeleteOff(confirm, "“New helper” is still being created.");

      act(() => {
        seedTask(
          mounted.store,
          [...pair, { ...newChat(BOT_ID), chatKind: "bot" }],
          [],
        );
        mounted.store.setState((state) => pendingCreation(state, []));
      });

      expectDeleteOff(confirm, "Another bot is under this one.");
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

  describe("when a bot is already leaving", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    it("refuses an Archive confirmation when that same bot starts deleting", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      // Before the form redraws: the press itself has to ask again.
      act(() => {
        beginBotLeaving(TASK_ID, SIBLING_ID, "delete");
        fireEvent.click(
          within(confirm).getByRole("button", { name: "Archive" }),
        );
      });

      expect(
        await screen.findByText(
          "Docs helper is already being deleted or archived.",
        ),
      ).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      endBotLeaving(TASK_ID, SIBLING_ID);
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await waitForElementToBeRemoved(confirm);
      expect(mounted.archives).toEqual([SIBLING_ID]);
    });

    it("allows an independent bot to archive", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });
    });
  });

  describe("while a bot is being archived", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    /** Presses Archive in the Docs helper's confirm. */
    async function archiveDocsHelper(): Promise<HTMLElement> {
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      return confirm;
    }

    const projectArchived = (mounted: Mounted): void => {
      act(() => {
        seedTask(mounted.store, [pair[0], { ...pair[1], archivedAt: 1 }], []);
      });
    };

    async function expectOtherBotAvailable(): Promise<void> {
      const deletion = await openDeleteConfirm();
      expect(
        within(deletion)
          .getByRole("button", { name: "Delete" })
          .hasAttribute("disabled"),
      ).toBe(false);
      openConfirm("archive", BOT_ID, null);
      const archive = await screen.findByRole("dialog", {
        name: "Archive Release helper?",
      });
      expect(
        within(archive)
          .getByRole("button", { name: "Archive" })
          .hasAttribute("disabled"),
      ).toBe(false);
    }

    it("keeps another bot available while this bot is being archived", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      const release = mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      await expectOtherBotAvailable();

      release();
      projectArchived(mounted);

      await waitFor(() => {
        expect(useBotLeavingStore.getState().leaving).toEqual({});
      });
      await expectOtherBotAvailable();
    });

    it("keeps the archived bot recorded as leaving until the task shows it archived", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      const release = mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      release();
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(useBotLeavingStore.getState().leaving).toEqual({
        [`${TASK_ID}\u0000${SIBLING_ID}`]: "archive",
      });
      await expectOtherBotAvailable();

      projectArchived(mounted);

      await waitFor(() => {
        expect(useBotLeavingStore.getState().leaving).toEqual({});
      });
    });

    it("releases the same bot after the host fails its archive", async () => {
      const failedArchives = [SIBLING_ID];
      const mounted = mountScenario(scenarioOf(pair, { failedArchives }));
      const release = mounted.holdArchive(SIBLING_ID);
      const confirm = await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });
      expect(Object.keys(useBotLeavingStore.getState().leaving)).toHaveLength(
        1,
      );

      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Couldn't archive Docs helper. Docs helper stays. Try again.",
      );
      expect(useBotLeavingStore.getState().leaving).toEqual({});
      failedArchives.length = 0;
      openConfirm("archive", SIBLING_ID, null);
      const retryConfirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });
      fireEvent.click(
        within(retryConfirm).getByRole("button", { name: "Archive" }),
      );
      await waitForElementToBeRemoved(retryConfirm);
      expect(mounted.archives).toEqual([SIBLING_ID, SIBLING_ID]);
    });

    it("refuses an Archive when another bot came to sit under the bot after the confirm opened, and stops and archives nothing", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", BOT_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Release helper?",
      });

      act(() => {
        seedTask(mounted.store, [...pair, nestedBot(BOT_ID)], []);
      });
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Another bot is under this one. Release helper stays.",
      );
      expect(mounted.requested).toEqual([]);
      act(() => seedTask(mounted.store, pair, []));
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await waitForElementToBeRemoved(confirm);
      expect(mounted.archives).toEqual([BOT_ID]);
    });

    it("keeps a bot deleted under a thread recorded as leaving when the run stops at the thread, until the task drops it", async () => {
      // A bot filed under a thread of the surviving bot. The thread's nested
      // delete takes the bot first.
      const other = botChat({ id: SIBLING_ID, title: "Docs helper" });
      const thread = chatProjection(THREAD_ID, {
        title: "Changelog thread",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "thread",
        parentId: SIBLING_ID,
        threadOf: SIBLING_ID,
      });
      const botUnderThread = botChat({ parentId: THREAD_ID });
      const mounted = mountScenario(
        scenarioOf([other, thread, botUnderThread], {
          refusedDeletes: [THREAD_ID],
          alongside: (
            <AgentDeleteConfirmDialog
              nodeId={THREAD_ID}
              open
              onOpenChange={() => undefined}
              title='Delete agent "Changelog thread"?'
              actionLabel="Delete"
              isPending={false}
              blockedReason={null}
              onConfirm={() => undefined}
            />
          ),
        }),
      );
      act(() => {
        closeBotSettings();
      });
      const confirm = await screen.findByRole("dialog", {
        name: 'Delete agent "Changelog thread"?',
      });
      fireEvent.click(
        within(confirm).getByRole("checkbox", {
          name: "Also delete all 1 nested agent",
        }),
      );
      fireEvent.click(
        within(confirm).getByRole("button", { name: "Delete both" }),
      );

      // The bot's delete went through; the thread's was refused.
      expect(
        await within(confirm).findByText(
          /stopped at “Changelog thread”: Deletion was refused\./,
        ),
      ).toBeTruthy();
      expect(mounted.deletes).toEqual([BOT_ID, THREAD_ID]);
      const leavingKey = `${TASK_ID}\u0000${BOT_ID}`;
      expect(useBotLeavingStore.getState().leaving).toEqual({
        [leavingKey]: "delete",
      });

      expectDeleteOff(await openDeleteConfirm(), "It is being deleted.");
      expect(mounted.deletes).toEqual([BOT_ID, THREAD_ID]);
      expect(mounted.archives).toEqual([]);

      act(() => {
        seedTask(mounted.store, [other, thread], []);
      });

      expect(useBotLeavingStore.getState().leaving).toEqual({});
    });

    it("says the bot is being archived when its delete confirm is opened", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      openConfirm("delete", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Delete Docs helper?",
      });

      expectDeleteOff(confirm, "It is being archived.");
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

describe("a press on Archive or Delete bot with no window", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });
  const THIRD_ID = "bot-settings-third";
  const UNREAD = "Couldn't check its triggers.";
  const listed: BotConnectorSettingsResult = {
    kind: "ok",
    answer: {
      op: "in-use.list",
      items: [
        {
          botChatId: BOT_ID,
          provider: "webhook",
          bindingId: "rule-1",
          name: "Alerts",
          kind: "trigger",
        },
      ],
    },
  };

  const removalsOf = (mounted: Mounted) =>
    mounted.connectorRequests.filter(
      (request) => request.op === "in-use.remove",
    );

  /** As `openConfirm`, with nothing closed first: a press beside what is up. */
  function press(view: BotLeaveWindow, botId: string): void {
    act(() => {
      openBotConfirm({
        taskId: TASK_ID,
        botChatId: botId,
        view,
        opener: null,
        releaseAnchor: null,
      });
    });
  }

  async function mountClosed(rest: Partial<Scenario>): Promise<Mounted> {
    const mounted = mountScenario(scenarioOf(ownFamily, rest));
    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return mounted;
  }

  it("archives each of two bots once, and lets another bot's settings open meanwhile", async () => {
    signIn(OWNER_ID);
    setBotConfirmSkipped(OWNER_ID, "archive", true);
    const answer: { release: () => void } = { release: () => undefined };
    const held = new Promise<void>((resolve) => {
      answer.release = resolve;
    });
    const mounted = mountScenario(
      scenarioOf(
        [...ownFamily, botChat({ id: THIRD_ID, title: "Ops helper" })],
        { inUseRead: () => held.then(() => listed) },
      ),
    );
    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    press("archive", BOT_ID);
    press("archive", BOT_ID);
    press("archive", SIBLING_ID);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openBotSettings(TASK_ID, THIRD_ID, null, null));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(mounted.archives).toEqual([]);

    await act(() => {
      answer.release();
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(useUnaskedBotLeaveStore.getState().leaves).toEqual([]);
    });
    expect([...mounted.archives].sort()).toEqual(
      [BOT_ID, SIBLING_ID, THREAD_ID, WORKER_ID].sort(),
    );
    expect(removalsOf(mounted)).toHaveLength(2);
    expect(useBotSettingsDialogStore.getState().target?.botChatId).toBe(
      THIRD_ID,
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it.each([
    {
      name: "never answers",
      signedIn: true,
      reads: 1,
    },
    { name: "never starts", signedIn: false, reads: 0 },
  ])(
    "archives after ten seconds where the read $name, and removes nothing",
    async ({ signedIn, reads }) => {
      if (signedIn) signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, "archive", true);
      const mounted = await mountClosed({
        inUseRead: () => new Promise<never>(() => undefined),
      });
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      press("archive", BOT_ID);
      await act(() => vi.advanceTimersByTimeAsync(9_900));
      expect(mounted.archives).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(200));
      vi.useRealTimers();

      await waitFor(() => {
        expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
      });
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(UNREAD);
      });
      expect(
        mounted.connectorRequests.filter(({ op }) => op === "in-use.list"),
      ).toHaveLength(reads);
      expect(removalsOf(mounted)).toEqual([]);
    },
  );

  it("keeps a press while its task still loads, and ends it once the bot isn't there", async () => {
    signIn(OWNER_ID);
    setBotConfirmSkipped(OWNER_ID, "archive", true);
    const mounted = await mountClosed({
      inUseRead: () => Promise.resolve(listed),
    });
    const { chats } = mounted.store.getState();
    const leaves = () => useUnaskedBotLeaveStore.getState().leaves;
    const load = (part: Partial<OpenEpicState>) => {
      act(() => mounted.store.setState(part));
    };
    load({
      chats: { ...chats, byId: {}, allIds: [] },
      chatRecordListAuthoritative: false,
      snapshotLoaded: false,
      permissionRole: null,
      confirmedPermissionRole: null,
    });

    press("archive", BOT_ID);
    expect(leaves()).toHaveLength(1);
    load({ chats, chatRecordListAuthoritative: true });
    expect(leaves()).toHaveLength(1);
    expect(mounted.archives).toEqual([]);
    load({ permissionRole: "owner", snapshotLoaded: true });
    await waitFor(() => {
      expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
    await waitFor(() => expect(leaves()).toEqual([]));

    load({ chats: { ...chats, byId: {}, allIds: [] } });
    press("archive", SIBLING_ID);
    expect(leaves()).toEqual([]);
  });

  it.each([
    { skipped: "archive" as const, asked: "delete" as const, name: "Delete" },
    { skipped: "delete" as const, asked: "archive" as const, name: "Archive" },
  ])(
    "still asks before $asked for a person who skips only the $skipped window",
    async ({ skipped, asked, name }) => {
      signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, skipped, true);
      const mounted = await mountClosed({
        inUseRead: () => Promise.resolve(listed),
      });

      press(asked, BOT_ID);
      expect(
        await screen.findByRole("dialog", { name: `${name} Release helper?` }),
      ).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      expect(mounted.deletes).toEqual([]);

      act(() => closeBotSettings());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      press(skipped, BOT_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => {
        expect(
          skipped === "archive" ? mounted.archives : mounted.deletes,
        ).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
      });
    },
  );

  it.each(["archive" as const, "delete" as const])(
    "asks before %s again once the person's switch is back on",
    async (view) => {
      signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, view, true);
      setBotConfirmSkipped(OWNER_ID, view, false);
      const mounted = await mountClosed({});
      press(view, BOT_ID);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      expect(mounted.deletes).toEqual([]);
    },
  );

  it.each(["archive" as const, "delete" as const])(
    "asks before %s where only the old choice for both windows is stored",
    async (view) => {
      localStorage.setItem(
        persistKey(STORE_KEYS.botRulesListHidden),
        JSON.stringify({
          state: { seen: { [`${OWNER_ID}\u0000archive-and-delete`]: 1 } },
          version: CURRENT_PERSIST_VERSION,
        }),
      );
      await useBotRulesListStore.persist.rehydrate();
      await mountClosed({});
      press(view, BOT_ID);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(useUnaskedBotLeaveStore.getState().leaves).toEqual([]);
    },
  );
});
