import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { MobileEpicHeaderActionsBinder } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { EpicSurfaceSheets } from "@/components/epic-tabs/epic-surface";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { hostQueryKeys } from "@/lib/query-keys";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import {
  settlement,
  type InputRequest,
} from "@/stores/chats/__tests__/request-test-support";
import { createFixtureSessionHostClient } from "./chat-tree-fixture-session";
import {
  askedQuestions,
  botRow,
  commandRequest,
  transcriptOf,
} from "./need-you-window-seed";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE WHOLE TASK WINDOW WITH OPEN REQUESTS, in real Chrome.
 *
 * The task list, a bot's chat and the task panel, or the phone's header and
 * chat below 768 px, all the app's own; the stream and the host's RPCs are
 * fakes, and every word is invented. `?open=1|5|23` is how many requests are
 * open: with more than one, some are permissions of the bot's workers. An
 * answer or a decision settles its request, as the host does.
 *
 * `window.__needYou` is what happens without the person: `reply` brings in
 * another message of the bot's, `ask` one with a new question under it, whose
 * id it returns, `askFromWorker` another request of a worker's, and
 * `settleElsewhere` is a teammate answering.
 */

const PARAMS = new URLSearchParams(window.location.search);
const OPEN = Number(PARAMS.get("open") ?? "5");
const MANY_WORKERS_FROM = 10;
const WORKER_REQUESTS =
  Number(OPEN > 1) + 2 * Number(OPEN >= MANY_WORKERS_FROM);

const OWNER_ID = FIXTURE_ORGANIZATION_OWNER_ID;
const EPIC_ID = "autumn-release";
const TAB_ID = EPIC_ID;
const HOST_ID = "fixture-host";
const BOT_ID = "release-helper";
const BOT_NAME = "Release helper";
const TILE_INSTANCE_ID = "release-helper-tile";

const PAGE_OPENED_AT = Date.now();

const WORKERS = [
  { id: "test-runner", name: "Test runner" },
  { id: "docs-writer", name: "Docs writer" },
] as const;

const fixtureErrors: string[] = [];
window.addEventListener("error", (event) => {
  fixtureErrors.push(event.message);
});
Reflect.set(window, "__needYouErrors", fixtureErrors);

if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

useAuthStore.setState({
  status: "signed-in",
  profile: { userId: OWNER_ID, userName: "Ada", email: "ada@example.com" },
  contextMetadata: { userId: OWNER_ID, username: "ada" },
});

// ── The chats and their open requests ──────────────────────────────────────

const ASKED = askedQuestions(OPEN - WORKER_REQUESTS);
const requestsByChat = new Map<string, ReadonlyArray<ChatRequest>>([
  [BOT_ID, ASKED.map((asked) => asked.request)],
  [
    "test-runner",
    WORKER_REQUESTS === 0
      ? []
      : [
          commandRequest(
            "worker-restore",
            "Restore the test shop from last night's copy",
            "shop restore --from nightly --to test-shop",
          ),
        ],
  ],
  [
    "docs-writer",
    WORKER_REQUESTS < 3
      ? []
      : [
          commandRequest(
            "worker-pictures",
            "Take new pictures of the export screen",
            "pictures capture export --pages 4",
          ),
          commandRequest(
            "worker-preview",
            "Build a preview of the help pages",
            "help build --preview",
          ),
        ],
  ],
]);

const SETTINGS = {
  ultracode: false,
  harnessId: "claude" as const,
  model: "claude-sonnet-4-5",
  permissionMode: "supervised" as const,
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular" as const,
  profileId: null,
};

function chatTitle(chatId: string): string {
  return WORKERS.find((worker) => worker.id === chatId)?.name ?? BOT_NAME;
}

const callbacksByChat = new Map<string, ChatStreamCallbacks>();

interface Reply {
  readonly at: number;
  readonly text: string;
  readonly asked: InputRequest | null;
}
const replies: Reply[] = [];
const settlements = new Map<string, ChatRequestSettlement>();

/** The question as the transcript carries it now. */
function stamped(request: InputRequest): InputRequest {
  return { ...request, settlement: settlements.get(request.id) ?? null };
}

function botMessages(): Chat["messages"] {
  const asked = ASKED.map(({ request, exchange }) => ({
    request: stamped(request),
    exchange,
  }));
  return [
    ...transcriptOf(asked, OWNER_ID, PAGE_OPENED_AT),
    ...replies.map((reply, index) =>
      botRow(
        `reply-${String(index)}`,
        reply.at,
        reply.text,
        reply.asked === null ? null : stamped(reply.asked),
      ),
    ),
  ];
}

function sendSnapshot(chatId: string, callbacks: ChatStreamCallbacks): void {
  const bot = chatId === BOT_ID;
  const messages: Chat["messages"] = bot ? botMessages() : [];
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: chatId,
        parentId: bot ? null : BOT_ID,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: chatTitle(chatId),
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: bot ? "bot" : "agent" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: { value: { version: 1, state: "new" }, revision: 1 },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      turnInProgress: false,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: {
        entries: [
          {
            workspacePath: "/fixture/garden-shop",
            mode: "local",
            worktreePath: null,
            repoIdentifier: null,
            branch: "main",
            isPrimary: true,
            isImported: false,
            setupState: "not_required",
            setupTerminalSessionId: null,
            setupExitCode: null,
            setupFailedAt: null,
            createdAt: 1,
            ownedSubmodules: [],
          },
        ],
      },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

/** The whole-chat snapshot carries no open requests: each opens on its own. */
function openRequests(chatId: string, callbacks: ChatStreamCallbacks): void {
  for (const request of requestsByChat.get(chatId) ?? []) {
    openRequest(chatId, callbacks, request);
  }
}

function openRequest(
  chatId: string,
  callbacks: ChatStreamCallbacks,
  request: ChatRequest,
): void {
  callbacks.onRequestFrame({
    kind: "requestOpened",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    request,
  });
}

/** The host's answer to this window: the ack, then the request settled. */
function accept(input: {
  readonly chatId: string;
  readonly callbacks: ChatStreamCallbacks;
  readonly action: "requestAnswer" | "requestDecide";
  readonly clientActionId: string;
  readonly requestId: string;
  readonly settled: ChatRequestSettlement;
}): void {
  const { chatId, callbacks, requestId, settled } = input;
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    clientActionId: input.clientActionId,
    action: input.action,
    status: "accepted",
    reason: null,
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
  settle({ chatId, callbacks, requestId, settled });
}

/** Settles a request for every window: it changes, then is gone. */
function settle(input: {
  readonly chatId: string;
  readonly callbacks: ChatStreamCallbacks;
  readonly requestId: string;
  readonly settled: ChatRequestSettlement;
}): void {
  const { chatId, callbacks, requestId } = input;
  const open = requestsByChat.get(chatId) ?? [];
  const request = open.find((entry) => entry.id === requestId);
  if (request === undefined) return;
  settlements.set(requestId, input.settled);
  requestsByChat.set(
    chatId,
    open.filter((entry) => entry !== request),
  );
  const ids = { hasBinaryPayload: false, epicId: EPIC_ID, chatId } as const;
  callbacks.onRequestFrame({
    kind: "requestChanged",
    ...ids,
    request: { ...request, settlement: input.settled },
  });
  callbacks.onRequestFrame({ kind: "requestClosed", ...ids, requestId });
}

const HOST_ANSWERS_MS = 250;
const heldAnswers: Array<() => void> = [];

function deliverAnswer(settle: () => void): void {
  if (PARAMS.get("answers") === "held") heldAnswers.push(settle);
  else setTimeout(settle, HOST_ANSWERS_MS);
}

function botCallbacks(): ChatStreamCallbacks {
  const callbacks = callbacksByChat.get(BOT_ID);
  if (callbacks === undefined) throw new Error("the bot's chat is not open");
  return callbacks;
}

let questions = ASKED.length;

Reflect.set(window, "__needYou", {
  settleSent: (): void => {
    for (const settle of heldAnswers.splice(0)) settle();
  },
  reply: (text: string): void => {
    replies.push({ at: Date.now(), text, asked: null });
    sendSnapshot(BOT_ID, botCallbacks());
  },
  ask: (): string => {
    questions += 1;
    const { request: single, exchange } =
      askedQuestions(questions)[questions - 1];
    // A click on a single choice sends it. Here the choices are ticked and
    // sent with the button, so an answer can stand picked and not yet sent.
    const request = {
      ...single,
      payload: {
        ...single.payload,
        fields: single.payload.fields.map((field) => ({
          ...field,
          type: "multiChoice" as const,
        })),
      },
    };
    replies.push({ at: Date.now(), text: exchange.bot, asked: request });
    requestsByChat.set(BOT_ID, [
      ...(requestsByChat.get(BOT_ID) ?? []),
      request,
    ]);
    sendSnapshot(BOT_ID, botCallbacks());
    openRequest(BOT_ID, botCallbacks(), request);
    return request.id;
  },
  askFromWorker: (chatId: string, requestId: string): void => {
    const callbacks = callbacksByChat.get(chatId);
    if (callbacks === undefined) throw new Error(`${chatId} is not open`);
    const request = commandRequest(
      requestId,
      "Clear the old copies of the test shop",
      "shop clear --copies older-than-30d",
    );
    requestsByChat.set(chatId, [
      ...(requestsByChat.get(chatId) ?? []),
      request,
    ]);
    openRequest(chatId, callbacks, request);
  },
  settleElsewhere: (requestId: string): void => {
    for (const [chatId, requests] of requestsByChat) {
      const callbacks = callbacksByChat.get(chatId);
      const open = requests.some((request) => request.id === requestId);
      if (!open || callbacks === undefined) continue;
      settle({
        chatId,
        callbacks,
        requestId,
        settled: settlement({ at: Date.now(), byName: "Sam" }),
      });
    }
  },
});

__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  callbacksByChat.set(chatId, callbacks);
  setTimeout(() => {
    sendSnapshot(chatId, callbacks);
    openRequests(chatId, callbacks);
  }, 0);
  return {
    sendAction: (frame) => {
      if (frame.kind === "requestAnswer") {
        deliverAnswer(() => {
          accept({
            chatId,
            callbacks,
            action: frame.kind,
            clientActionId: frame.clientActionId,
            requestId: frame.requestId,
            settled: settlement({
              outcome: frame.answers === null ? "skipped" : "answered",
              at: Date.now(),
              answers: frame.answers ?? [],
            }),
          });
        });
      }
      if (frame.kind === "requestDecide") {
        deliverAnswer(() => {
          accept({
            chatId,
            callbacks,
            action: frame.kind,
            clientActionId: frame.clientActionId,
            requestId: frame.requestId,
            settled: settlement({
              outcome: frame.decision === "deny" ? "denied" : "allowedOnce",
              at: Date.now(),
              note: frame.note,
            }),
          });
        });
      }
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    requestsProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

/** The bell row that tells the bot's chat which worker has a request open. */
function workerRow(chatId: string): HostNotificationFeedEntry {
  const id = `row-${chatId}`;
  return {
    id,
    updatedAt: 10,
    readAt: 10,
    kind: "request.opened",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId,
    payload: {
      kind: "agent_request",
      epicId: EPIC_ID,
      chatId,
      chatTitle: chatTitle(chatId),
      taskTitle: "Autumn release",
      requestId: `request-${chatId}`,
      requestKind: "permission",
    },
  };
}
useHostNotificationsStore.getState().applySnapshot({
  attention: { entries: [], nextCursor: null },
  recent: {
    entries: WORKERS.filter(
      (worker) => (requestsByChat.get(worker.id) ?? []).length > 0,
    ).map((worker) => workerRow(worker.id)),
    nextCursor: null,
  },
  summary: { unreadCount: 0, attentionCount: 0 },
});

// ── The task ───────────────────────────────────────────────────────────────

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(SESSION, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

function chatRecord(chatId: string) {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    title: chatTitle(chatId),
    isTitleEditedByUser: false,
    parentChatId: chatId === BOT_ID ? null : BOT_ID,
    createdAt: PAGE_OPENED_AT - 7_200_000,
    updatedAt: PAGE_OPENED_AT - 120_000,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private" as const,
    origin: "own" as const,
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    ...(chatId === BOT_ID
      ? {
          chatKind: "bot" as const,
          oldHistory: { version: 1 as const, state: "new" as const },
        }
      : { chatKind: "agent" as const }),
  };
}
SESSION.store
  .getState()
  .applyChatRecords(
    [BOT_ID, ...WORKERS.map((worker) => worker.id)].map(chatRecord),
    null,
  );
recordNegotiatedHostMethods(HOST_ID, [
  ...BRANCH_COMPUTER_METHODS,
  "epic.listChatRecords",
  "epic.listCloudChats",
]);
SESSION.store.setState({
  snapshotLoaded: true,
  chatRecordListAuthoritative: true,
  artifactRecordMode: {
    pair: "state1",
    authorityEpoch: "epoch",
    replicaGeneration: 1,
    cycle: 1,
  },
});

const OTHER_TASKS = [
  "Spring photo refresh",
  "Newsletter sign-up",
  "Faster search page",
  "Gift card checks",
  "Supplier import",
];

function taskRef(id: string, name: string): TabRef {
  useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
  return { kind: "epic", id };
}
const taskRefs = [
  taskRef(TAB_ID, "Autumn release"),
  ...OTHER_TASKS.map((name, index) => taskRef(`task-${String(index)}`, name)),
];
const BOT_NODE = {
  id: BOT_ID,
  instanceId: TILE_INSTANCE_ID,
  type: "chat" as const,
  name: BOT_NAME,
  hostId: HOST_ID,
  chatMark: { kind: "bot" as const, appearance: null },
};
useEpicCanvasStore.setState((state) => ({
  openTabOrder: taskRefs.map((ref) => ref.id),
  activeTabId: TAB_ID,
  canvasByTabId: {
    ...state.canvasByTabId,
    [TAB_ID]: {
      root: {
        kind: "pane",
        id: "pane",
        activationHistory: [TILE_INSTANCE_ID],
        previewTabId: null,
        tabInstanceIds: [TILE_INSTANCE_ID],
        activeTabId: TILE_INSTANCE_ID,
      },
      activePaneId: "pane",
      tilesByInstanceId: { [TILE_INSTANCE_ID]: BOT_NODE },
      sizesByGroupId: {},
    },
  },
}));
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useTabsStore.setState({
  version: 2,
  items: taskRefs.map((ref): StripItem => ({
    kind: "tab",
    id: tabItemId(ref),
    ref,
  })),
  activeItemId: tabItemId(taskRefs[0]),
  stripOrder: taskRefs,
  systemTabs: { history: null, settings: null },
});

// ── The host ───────────────────────────────────────────────────────────────

const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
});
const MODEL = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "claude-sonnet-4-5",
  label: "Sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
});

const queryClient = createPageQueryClient();
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
  { harnesses: [HARNESS] },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "providers.list", { native: null }),
  { providers: [], native: null },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listModels", {
    harnessId: "claude",
    workingDirectory: null,
  }),
  { harnessId: "claude", models: [MODEL] },
);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `need-you-window-${String(++requestCounter)}`,
    handlers: {
      "agent.gui.listHarnesses": () => ({ harnesses: [HARNESS] }),
      "providers.list": () => ({ providers: [], native: null }),
      "agent.gui.listModels": () => ({ harnessId: "claude", models: [MODEL] }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      "epic.listTaskHosts": () => ({ hosts: [] }),
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "worktree.listByWorkspacePaths": () => ({
        workspaces: [
          {
            workspacePath: "/fixture/garden-shop",
            isGitRepo: false,
            repoIdentifier: null,
            mainBranch: null,
            worktrees: [],
            scripts: null,
            repoBranchPrefix: { status: "absent" as const },
            resolvedAt: null,
            presence: "present" as const,
          },
        ],
        scriptsAtRefs: [],
      }),
    },
  });

/** Holds the page back until the host client can send a request. */
export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "need-you-window-session",
  bearerToken: "fixture",
  handlers: { "epic.listCloudChats": () => ({ chats: [] }) },
});

// ── The window ─────────────────────────────────────────────────────────────

export function TaskWindow(): ReactNode {
  const phone = useIsMobileViewport();
  const surface = (
    <EpicSurfaceSheets
      tabId={TAB_ID}
      sidebarSide="right"
      sidebar={
        phone ? null : (
          <EpicSidebarColumn epicId={EPIC_ID} tabId={TAB_ID} side="right" />
        )
      }
    >
      <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
    </EpicSurfaceSheets>
  );
  const slots = {
    columnRef: () => undefined,
    banners: null,
    surface: (
      <>
        <MobileEpicHeaderActionsBinder tabId={TAB_ID} />
        {surface}
        <StableTileSurfaceHost
          renderRecordBody={({ identity }) => (
            <ChatTile
              node={{ ...BOT_NODE, instanceId: identity.instanceId }}
              viewTabId={TAB_ID}
              tileId="pane"
              isActive
            />
          )}
        />
      </>
    ),
    mainTail: null,
    tail: null,
  };
  return phone ? (
    <AppColumnFrame
      {...slots}
      placement="top"
      titleBand="header"
      header={<MobileAppHeader />}
      strip={null}
    />
  ) : (
    <AppColumnFrame
      {...slots}
      placement="left"
      titleBand="none"
      header={null}
      strip={<SideTabStrip edge="left" ownsTitleBar={false} />}
    />
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <FixtureOrganizationContext>
                    <EpicSessionContext value={SESSION}>
                      <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
                        <TabHostProvider hostId={HOST_ID}>
                          <CommandPaletteRouterContext
                            value={routerAdapterFor(router)}
                          >
                            <EpicViewTabContext value={TAB_ID}>
                              <BrowserSessionsProvider epicId={EPIC_ID}>
                                <RootDndProvider>
                                  <div className="flex min-h-safe-dvh bg-canvas text-canvas-foreground">
                                    <TaskWindow />
                                  </div>
                                </RootDndProvider>
                              </BrowserSessionsProvider>
                            </EpicViewTabContext>
                          </CommandPaletteRouterContext>
                          <Toaster />
                        </TabHostProvider>
                      </EpicSessionHostClientContext>
                    </EpicSessionContext>
                  </FixtureOrganizationContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const taskRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/epics/$epicId/$tabId",
  component: () => null,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, taskRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const container = document.querySelector("#root");
if (container === null) throw new Error("page root missing");
createRoot(container).render(<RouterProvider router={router} />);
