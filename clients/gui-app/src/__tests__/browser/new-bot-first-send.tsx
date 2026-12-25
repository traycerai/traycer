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
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatMessageDeliveryV169 } from "@traycer/protocol/host/agent/gui/message-delivery";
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
import { bubbleReply } from "./courier-bubble-reply";
import { createPageQueryClient } from "./page-query-client";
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
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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

interface NewBotProbe {
  readonly createRequested: () => boolean;
  /** What the message box held when the request was on the wire. */
  readonly boxAtRequest: () => string | null;
  readonly answerCreate: () => void;
  readonly refuseCreate: () => void;
  readonly streamConnected: () => boolean;
  /** The computer has the message, and the page follows its first turn. */
  readonly delivered: () => boolean;
  /** The computer reports the bot's first turn as started, then as over. */
  readonly runWholeTurn: () => void;
  /** The same, in the step after the one that delivers the message. */
  readonly runWholeTurnOnceDelivered: () => void;
  readonly deliverFirstSnapshot: () => void;
  /** The same chat, longer by one message for each text. */
  readonly deliverMoreMessages: (texts: ReadonlyArray<string>) => void;
  /** The same chat with the bot's reply to its first message. */
  readonly deliverReply: (text: string) => void;
  /** The chat once its first message was stopped before any reply. */
  readonly deliverStopped: () => void;
  /** The chat draws the message from its own records, not as just sent. */
  readonly openingRetired: () => boolean;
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

let liveCallbacks: ChatStreamCallbacks | null = null;
__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  liveCallbacks = callbacks;
  return {
    sendAction: () => undefined,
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
SESSION.store.setState({ snapshotLoaded: true });
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

/**
 * How many steps the app's own connection takes, at least, from a call to the
 * wire: it reads the sign-in and the session before it writes. None of them
 * waits for anything outside the page.
 */
const CONNECTION_STEPS = 20;

let boxAtRequest: string | null = null;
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

function moreMessages(texts: ReadonlyArray<string>): Chat["messages"] {
  return texts.map((text, index) => ({
    role: "user",
    messageId: `message-more-${String(index)}`,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp: Date.now(),
    sessionAnchor: null,
  }));
}

function deliverSnapshot(later: Chat["messages"]): void {
  if (createRequest === null) throw new Error("no bot was asked for");
  deliverChat([...firstMessage(createRequest), ...later], null);
}

function deliverStopped(): void {
  const stopped = createRequest?.initialMessage ?? null;
  if (stopped === null) throw new Error("no first message to stop");
  deliverChat([], {
    messageId: stopped.messageId,
    senderUserId: OWNER_ID,
    worktreeIntent: null,
    revision: 2,
    state: {
      phase: "withdrawn",
      code: "MESSAGE_START_INTERRUPTED",
      reason: "Stopped",
      missingHashes: [],
      restore: { content: stopped.content },
      restoreClaimed: false,
    },
  });
}

/** The chat with these messages: at work, unless its first was withdrawn. */
function deliverChat(
  messages: Chat["messages"],
  withdrawn: ChatMessageDeliveryV169 | null,
): void {
  if (createRequest === null || liveCallbacks === null)
    throw new Error("the new bot's chat is not open yet");
  const now = Date.now();
  liveCallbacks.onConnectionStatus("open", null, null, null);
  liveCallbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: createRequest.chatId,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: createRequest.chatId,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: createRequest.title,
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
      messageDelivery: withdrawn,
      runStatus: withdrawn === null ? "running" : "idle",
      turnInProgress: withdrawn === null,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: { entries: [] },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

function reportWorking(working: ReadonlySet<string>): void {
  useAgentActivityStore.setState((state) => ({
    byHost: new Map(state.byHost).set(HOST_ID, {
      servedBy: null,
      connectionStatus: "open",
      cloudSyncStatus: null,
      byEpic: new Map([
        [EPIC_ID, { working, turn: working, doing: new Map() }],
      ]),
      stateFrameSeenThisEpoch: true,
      settled: true,
    }),
  }));
}

function runWholeTurn(): void {
  if (createRequest === null) throw new Error("no bot to run a turn");
  reportWorking(new Set([createRequest.chatId]));
  reportWorking(new Set());
}

function delivered(): boolean {
  const { sentDrafts } = useInitialChatHandoffStore.getState();
  return [...sentDrafts.values()].some((sent) => sent.status === "sending");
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
      "epic.createChat": async (request) => {
        for (let step = 0; step < CONNECTION_STEPS; step += 1)
          await Promise.resolve();
        boxAtRequest =
          document.querySelector("[data-chat-composer] [contenteditable=true]")
            ?.textContent ?? null;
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
                          <ShownTile />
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
  boxAtRequest: () => boxAtRequest,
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
  streamConnected: () => liveCallbacks !== null,
  delivered,
  runWholeTurn,
  runWholeTurnOnceDelivered: () => {
    const stop = useInitialChatHandoffStore.subscribe(() => {
      if (!delivered()) return;
      stop();
      queueMicrotask(runWholeTurn);
    });
  },
  deliverFirstSnapshot: () => deliverSnapshot([]),
  deliverMoreMessages: (texts) => deliverSnapshot(moreMessages(texts)),
  deliverReply: (text) =>
    // After the first message, which the snapshot stamps as it is delivered.
    deliverSnapshot([bubbleReply("message-reply", text, Date.now() + 1_000)]),
  deliverStopped,
  openingRetired: () =>
    useInitialChatHandoffStore.getState().sentDrafts.size === 0,
};
