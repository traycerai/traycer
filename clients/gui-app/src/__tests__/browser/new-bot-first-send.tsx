import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createStore, useStore } from "zustand";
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
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { createPageQueryClient } from "./page-query-client";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  useFrontBotChatId,
  useOpenTaskBots,
} from "@/components/task-bots/task-panel/use-task-bots";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import { TileHostBinding } from "@/components/epic-canvas/renderers/tile-host-binding";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
  getOpenEpicRegistry,
  handleHostIds,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";
import { createChatDraft } from "@/stores/task-bots/chat-draft-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A NEW BOT TAB'S FIRST SEND, in real Chrome.
 *
 * Mounts the real draft tile and, once its tab turns into the chat, the real
 * chat through the surface host, over the real draft, canvas, task and chat
 * session stores. The host's answers and the chat's stream are fakes, each
 * given when the spec asks (`window.__newBotProbe`).
 */

/**
 * "still-connecting" is past the deadline with a server still being tried,
 * "ended" is the failure whose card has Retry.
 */
type TaskSessionState = "ready" | "establishing" | "still-connecting" | "ended";

interface NewBotProbe {
  readonly createRequested: () => boolean;
  readonly answerCreate: () => void;
  readonly refuseCreate: () => void;
  readonly streamConnected: () => boolean;
  readonly deliverFirstSnapshot: () => void;
  /** The chat draws the message from its own records, not as just sent. */
  readonly openingRetired: () => boolean;
  /** The bot's turn ends. */
  readonly finishTurn: () => void;
  /** Closes the bot's tab and opens its chat again, as an ordinary chat. */
  readonly reopenChat: () => void;
  /** Opens a second chat of the task beside the bot's, live and idle. */
  readonly openChatBeside: () => void;
  /** The state of the task's connection to its computer. */
  readonly setTaskSession: (session: TaskSessionState) => void;
  /** The chats' computer has a folder for them, which a next message needs. */
  readonly linkFolder: () => void;
  /** The kind of every action the chats sent their host, in order. */
  readonly actionsSent: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __newBotProbe?: NewBotProbe;
  }
}

const EPIC_ID = "epic-new-bot-first-send";
const HOST_ID = "host-new-bot-first-send";
const DRAFT_INSTANCE_ID = "inst-new-bot-first-send";
const USER = createAuthenticatedUserFixture(undefined);
const OWNER_ID = USER.user.id;

const RUN_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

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

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});
useComposerRunSettingsStore
  .getState()
  .setEpicRunSettings(EPIC_ID, HOST_ID, RUN_SETTINGS, Date.now());

const BESIDE_CHAT_ID = "chat-beside";
let linkedFolders: WorktreeBinding["entries"] = [];
const liveCallbacks = new Map<string, ChatStreamCallbacks>();
const actionsSent: string[] = [];
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  liveCallbacks.set(chatId, callbacks);
  if (chatId === BESIDE_CHAT_ID)
    queueMicrotask(() => deliverSnapshot(chatId, "Beside", [], "idle"));
  return {
    sendAction: (frame) => {
      actionsSent.push(frame.kind);
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({ snapshotLoaded: true, permissionRole: "owner" });
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

let createRequest: CreateChatRequestV18 | null = null;
let createAnswer = Promise.withResolvers<CreateChatResponseV18>();

function firstMessage(request: CreateChatRequestV18): Chat["messages"] {
  const { initialMessage } = request;
  if (initialMessage === null || initialMessage === undefined) return [];
  return [
    {
      role: "user",
      messageId: initialMessage.messageId,
      sender: { type: "user", userId: OWNER_ID },
      message: {
        kind: "user",
        content: initialMessage.content,
        browserAnnotations: [],
      },
      timestamp: Date.now(),
      sessionAnchor: null,
    },
  ];
}

function deliverBotSnapshot(runStatus: "running" | "idle"): void {
  if (createRequest === null)
    throw new Error("the new bot's chat is not open yet");
  const { chatId, title } = createRequest;
  deliverSnapshot(chatId, title, firstMessage(createRequest), runStatus);
}

function deliverSnapshot(
  chatId: string,
  title: string,
  messages: Chat["messages"],
  runStatus: "running" | "idle",
): void {
  const callbacks = liveCallbacks.get(chatId);
  if (callbacks === undefined) throw new Error(`${title} is not open yet`);
  const now = Date.now();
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
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title,
        createdAt: now,
        updatedAt: now,
        isTitleEditedByUser: false,
        settings: RUN_SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus,
      turnInProgress: runStatus === "running",
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: { entries: linkedFolders },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 9, supportedMajors: [1] },
  "drafts.putBlob": { major: 1, minor: 2, supportedMajors: [1] },
});

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: MINIMUM_HOST_VERSION,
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
    requestId: () => `new-bot-first-send-${String(++requestCounter)}`,
    handlers: {
      "agent.gui.listHarnesses": () => ({ harnesses: [HARNESS] }),
      "agent.gui.listModels": () => ({
        harnessId: "claude",
        models: [MODEL],
      }),
      "providers.list": () => ({ providers: [], native: null }),
      "worktree.listBindingsForEpic": () => ({ rows: [], folderlessCwd: null }),
      "epic.createChat": (request) => {
        createRequest = request;
        return createAnswer.promise;
      },
    },
  });

export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture", user: USER }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

const draft = await createChatDraft(
  {
    userId: OWNER_ID,
    epicId: EPIC_ID,
    hostId: HOST_ID,
    thread: null,
    fork: null,
    anchorTitle: null,
    anchorText: null,
    startMessage: null,
  },
  null,
);
const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
useEpicCanvasStore.getState().prepareOpenBotsPaneTileFocusTarget(VIEW_TAB_ID, {
  type: "chat-draft",
  id: draft.id,
  instanceId: DRAFT_INSTANCE_ID,
  hostId: HOST_ID,
  name: "New bot",
});

const noop = (): void => undefined;
const KEYBINDING_ROUTER: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: noop,
  navigateSettings: noop,
  navigateToEpic: noop,
  navigateToEpicTab: noop,
  navigateToEpicList: noop,
  navigateSettingsSection: noop,
  navigateToTabIntent: noop,
  goBack: noop,
  goForward: noop,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

const taskSession = createStore<{ readonly state: TaskSessionState }>(() => ({
  state: "ready",
}));

/** The page draws the whole task around its panes, as `EpicShell` does. */
const WHOLE_TASK = new URLSearchParams(window.location.search).has("shell");

/** The task in its shell, its session in the state the spec puts it. */
export function TaskInShell(): ReactNode {
  const state = useStore(taskSession, (session) => session.state);
  const presentation = useMemo<EpicSessionPresentation>(() => {
    const common = {
      targetHostId: HOST_ID,
      originalHostId: null,
      retry: () => taskSession.setState({ state: "establishing" }),
      openOnOriginalHost: () => undefined,
    };
    if (state === "still-connecting")
      return { ...common, kind: "failed", successorPending: true };
    return { ...common, kind: state === "ended" ? "failed" : state };
  }, [state]);
  return (
    <CommandPaletteRouterContext value={KEYBINDING_ROUTER}>
      <EpicSessionPresentationContext value={presentation}>
        <div className="flex h-full flex-col">
          <EpicShell epicId={EPIC_ID} tabId={VIEW_TAB_ID} active />
        </div>
        <Toaster />
      </EpicSessionPresentationContext>
    </CommandPaletteRouterContext>
  );
}

function reopenChat(): void {
  const { canvasByTabId, prepareCloseCanvasTabFocusTarget, openTileInTab } =
    useEpicCanvasStore.getState();
  const root = canvasByTabId[VIEW_TAB_ID]?.root;
  if (createRequest === null || root?.kind !== "pane")
    throw new Error("the new bot's chat is not open yet");
  if (root.activeTabId !== null)
    prepareCloseCanvasTabFocusTarget(VIEW_TAB_ID, root.id, root.activeTabId);
  openTileInTab(VIEW_TAB_ID, {
    type: "chat",
    id: createRequest.chatId,
    instanceId: "inst-reopened-chat",
    hostId: HOST_ID,
    name: "Reopened",
  });
}

function openChatBeside(): void {
  beginPendingChatCreation(EPIC_ID, {
    chatId: BESIDE_CHAT_ID,
    hostId: HOST_ID,
    parentChatId: null,
    title: "Beside",
    ownerUserId: OWNER_ID,
    harnessId: "claude",
  });
  const { canvasByTabId, splitPaneWithNode } = useEpicCanvasStore.getState();
  const [pane] = collectPanes(canvasByTabId[VIEW_TAB_ID]?.root ?? null);
  splitPaneWithNode(VIEW_TAB_ID, pane.id, "right", {
    type: "chat",
    id: BESIDE_CHAT_ID,
    instanceId: "inst-beside-chat",
    hostId: HOST_ID,
    name: "Beside",
  });
}

/** The tab the pane shows: the draft's, then the chat's in its place. */
export function ShownTile(): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (canvas === undefined || canvas.root?.kind !== "pane") return null;
  const pane = canvas.root;
  const node =
    pane.activeTabId === null
      ? undefined
      : canvas.tilesByInstanceId[pane.activeTabId];
  if (node === undefined) return null;
  if (node.type === "chat-draft")
    return (
      <TileHostBinding node={node}>
        {(hostId) => (
          <TabHostProvider hostId={hostId}>
            <ChatDraftTile node={node} epicId={EPIC_ID} isActive />
          </TabHostProvider>
        )}
      </TileHostBinding>
    );
  return (
    <TileSurfaceSlot
      node={node}
      epicId={EPIC_ID}
      paneId={pane.id}
      viewTabId={VIEW_TAB_ID}
      tabSelected
      canvasPaneActive
    />
  );
}

/** The task's Bots list, as its column draws it. */
export function BotsList(): ReactNode {
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={VIEW_TAB_ID}
      sessionHostId={HOST_ID}
      bots={useOpenTaskBots(EPIC_ID)}
      frontBotId={useFrontBotChatId(VIEW_TAB_ID)}
    />
  );
}

const queryClient = createPageQueryClient();
const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");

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
          fallback={null}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      <div className="task-ground-scope canvas-token-scope relative flex h-safe-dvh w-full bg-canvas text-foreground">
                        <aside className="w-1/4 overflow-y-auto px-2 max-md:hidden">
                          <SnapshotLoadingProvider
                            value={{
                              snapshotLoaded: true,
                              snapshotFetchError: null,
                            }}
                          >
                            <EpicViewTabContext value={VIEW_TAB_ID}>
                              <BotsList />
                            </EpicViewTabContext>
                          </SnapshotLoadingProvider>
                        </aside>
                        <div className="relative h-full min-w-0 flex-1">
                          {WHOLE_TASK ? <TaskInShell /> : <ShownTile />}
                        </div>
                        <StableTileSurfaceHost
                          renderRecordBody={renderHostedChatSurfaceBody}
                        />
                      </div>
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});

const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

createRoot(container).render(<RouterProvider router={router} />);

window.__newBotProbe = {
  createRequested: () => createRequest !== null,
  answerCreate: () => {
    if (createRequest === null) throw new Error("no create to answer");
    createAnswer.resolve({
      chatId: createRequest.chatId,
      resolution: "created",
      initialTurnStarted: false,
    });
  },
  refuseCreate: () => {
    const refused = createAnswer;
    createAnswer = Promise.withResolvers<CreateChatResponseV18>();
    if (createRequest === null) throw new Error("no create to refuse");
    refused.resolve({
      chatId: createRequest.chatId,
      refusal: {
        kind: "local-store-unavailable",
        message: "The store is closed.",
        remedy: "Reopen it.",
      },
    });
    createRequest = null;
  },
  streamConnected: () =>
    createRequest !== null && liveCallbacks.has(createRequest.chatId),
  deliverFirstSnapshot: () => deliverBotSnapshot("running"),
  finishTurn: () => deliverBotSnapshot("idle"),
  openingRetired: () =>
    useInitialChatHandoffStore.getState().sentDrafts.size === 0,
  reopenChat,
  openChatBeside,
  setTaskSession: (state) => taskSession.setState({ state }),
  linkFolder: () => {
    linkedFolders = [
      {
        workspacePath: "/fixture/project",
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
    ];
  },
  actionsSent: () => actionsSent,
};
