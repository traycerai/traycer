import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ReactNode } from "react";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  MockHostMessenger,
  type MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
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
import { botSettingsDialog } from "@/components/late-parts";
import { BotSettingsWindow } from "@/components/task-bots/bot-settings-window";
import {
  createServer,
  type Server,
  NOT_CONNECTED_SLACK,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  closeBotSettings,
  openBotSettings,
  openUsageBotSettings,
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
import {
  newEmptyEpicSession,
  newEmptyEpicSessionForUser,
} from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { FakeClient } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { useBotRulesListStore } from "@/stores/task-bots/bot-rules-list-store";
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
export const TASK_ID = assistantTaskIdFor("assistant-viewer");
export const BOT_ID = "bot-settings-bot";
export const OWNER_ID = "bot-settings-owner";
export const SIBLING_ID = "bot-settings-sibling";
export const THREAD_ID = "bot-settings-thread";
export const WORKER_ID = "bot-settings-worker";
export const NEW_CHAT_ID = "bot-settings-new-chat";
export const localHostId = mockLocalHostEntry.hostId;

export const MANIFEST = {
  "epic.getChatRunSettings": { major: 4, minor: 2, supportedMajors: [4] },
  "epic.setChatAppearance": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatDescription": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.updateChatRunSettings": { major: 1, minor: 3, supportedMajors: [1] },
  "epic.renameChat": { major: 1, minor: 1, supportedMajors: [1] },
  "epic.deleteChat": { major: 1, minor: 2, supportedMajors: [1] },
  "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
};

export function botChat(overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: localHostId,
    userId: OWNER_ID,
    chatKind: "bot",
    ownedByViewer: true,
    ...overrides,
  });
}

/** Someone else's chat: the viewer is not its owner. */
export const NOT_THEIRS: Partial<ChatProjection> = {
  userId: "bot-settings-other-person",
  ownedByViewer: false,
};

/**
 * The bot, a second bot (so it is not the task's last), a thread under the bot
 * and a worker under the thread; `bot` and `thread` say what differs.
 */
export function botFamily(overrides: {
  readonly bot: Partial<ChatProjection>;
  readonly thread: Partial<ChatProjection>;
}): ReadonlyArray<ChatProjection> {
  return [
    botChat(overrides.bot),
    botChat({ id: SIBLING_ID, title: "Docs helper" }),
    chatProjection(THREAD_ID, {
      title: "Changelog thread",
      hostId: localHostId,
      userId: OWNER_ID,
      parentId: BOT_ID,
      threadOf: BOT_ID,
      chatKind: "thread",
      ...overrides.thread,
    }),
    chatProjection(WORKER_ID, {
      title: "Notes worker",
      hostId: localHostId,
      userId: OWNER_ID,
      parentId: THREAD_ID,
      parentKind: "chat",
    }),
  ];
}

export interface Scenario {
  readonly listRecords?: MockMethodHandler<
    HostRpcRegistry,
    "epic.listChatRecords"
  >;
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

export interface Mounted {
  readonly queryClient: QueryClient;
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
export function seedTask(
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
export function mountDialog(options: {
  readonly mascotWriteLands: boolean;
}): Mounted {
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

export function mountScenario(scenario: Scenario): Mounted {
  const { mascotWriteLands, chats } = scenario;
  const appearances: Array<ChatAppearance | null> = [];
  const hostId = localHostId;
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
      ...(scenario.listRecords
        ? { "epic.listChatRecords": scenario.listRecords }
        : {}),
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
      identity: { userId: OWNER_ID, username: OWNER_ID, providerHandle: null },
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
      <BotSettingsWindow
        epicId={props.epicId}
        usageActive={props.enabled ? active : false}
      />
    );
  }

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
    queryClient,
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

let viewerBefore: AuthContextMetadata | null = null;

beforeAll(() => botSettingsDialog.preload());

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

export function scenarioOf(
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

export { session, taskHosts };
