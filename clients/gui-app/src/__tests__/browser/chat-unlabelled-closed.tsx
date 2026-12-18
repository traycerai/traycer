import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { Toaster } from "@/components/ui/sonner";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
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
import { hostQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * A CHAT WITH NO STATED KIND, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the stream (which records the frames the app sends) and the host's
 * RPCs are fakes. The chat is listed with no kind, as an older chat is, and
 * this window did not make it: its own host decides whether a person may write
 * to it. The task's status lane has given no answer yet.
 *
 * `window.__unlabelledClosed` is the driver. `browser-tests/chat-unlabelled-
 * closed.spec.ts` types into it, at desktop and phone widths.
 */

interface UnlabelledClosedDriver {
  readonly ready: boolean;
  /** The host's chat migration answer: a done run that named nothing, held. */
  readonly answer: (result: Partial<ChatMigrationResult>) => void;
  /** The status connection is lost: the lane's answer is cleared. */
  readonly clearAnswer: () => void;
  /** The chat's record comes to state the kind it was made as. */
  readonly stateKind: (kind: "bot" | "thread") => void;
  /** This window makes the chat, as a person's new chat. */
  readonly madeHere: () => void;
  /** The task's own computer is known to run an older Traycer. */
  readonly runsOlder: () => void;
  /** The same computer offers the migration's methods. */
  readonly runsCurrent: () => void;
  readonly sent: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __unlabelledClosed?: UnlabelledClosedDriver;
  }
}

const EPIC_ID = "epic-unlabelled-closed";
const CHAT_ID = "chat-unlabelled-closed";
const OWNER_ID = "owner-unlabelled-closed";
const HOST_ID = "host-unlabelled-closed";

const sentFrames: string[] = [];
/** When the transcript's message was written. */
const SENT_AT = Date.UTC(2026, 11, 4, 9, 30);

let stream: ChatStreamCallbacks | null = null;
let madeHereAccepted = false;
let currentChatRole: ChatRoleFact = { kind: "pending" };
let currentAccessVerdict: ChatAccessVerdict = {
  kind: "unavailable",
  reason: "missing-chat-facts",
};
let currentPublication: ChatPublicationFact = {
  kind: "owed",
  reason: "unlabelled",
  disposition: "retryable",
};

function emitAccessState(next: {
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict;
  readonly publication: ChatPublicationFact;
}): void {
  currentChatRole = next.chatRole;
  currentAccessVerdict = next.accessVerdict;
  currentPublication = next.publication;
  stream?.onAccessPublicationChanged({
    kind: "accessPublicationChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chatRole: currentChatRole,
    accessVerdict: currentAccessVerdict,
    publication: currentPublication,
  });
}

function sendSnapshot(callbacks: ChatStreamCallbacks): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: "An older chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [
          {
            role: "user",
            messageId: "message-1",
            sender: { type: "user", userId: OWNER_ID },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "An earlier message" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: SENT_AT,
            sessionAnchor: null,
          },
        ],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: currentChatRole,
      accessVerdict: currentAccessVerdict,
      publication: currentPublication,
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

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  stream = callbacks;
  setTimeout(() => sendSnapshot(callbacks), 0);
  return {
    sendAction: (frame) => {
      sentFrames.push(frame.kind);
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
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

const NO_REASON: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

let seq = 0;

function setResult(result: Partial<ChatMigrationResult>): void {
  seq += 1;
  SESSION.store.setState({
    chatMigration: {
      generation: "unlabelled-closed-generation",
      seq,
      result: { ...NO_REASON, ...result },
      lastFinished: null,
    },
  });
}

// The chat as the task lists it, on the status lane's host.
function listChat(chatKind: "bot" | "thread" | null, revision: number): void {
  SESSION.store.getState().applyChatRecords(
    [
      {
        chatId: CHAT_ID,
        ownerUserId: OWNER_ID,
        originHostId: HOST_ID,
        title: "An older chat",
        isTitleEditedByUser: false,
        parentChatId: null,
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        archivedAt: null,
        runSettingsSummary: null,
        revision,
        visibility: "private",
        origin: "own",
        docResident: false,
        head: null,
        evicted: false,
        pendingMove: false,
        ...(chatKind === null ? {} : { chatKind }),
      },
    ],
    null,
  );
}
listChat(null, 1);

const CURRENT_METHODS = BRANCH_COMPUTER_METHODS;
recordNegotiatedHostMethods(HOST_ID, CURRENT_METHODS);
useDesktopDialogStore.setState({ reportIssueAvailable: true });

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

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

// The mock host never reports ready, so the composer's catalog reads stay
// disabled; seed the rows they would fetch, for a model to send with.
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
    requestId: () => `chat-unlabelled-closed-${String(++requestCounter)}`,
    handlers: {},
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
          fallback={<div data-fixture-runtime-fallback />}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                        <ChatTile
                          node={{
                            id: CHAT_ID,
                            instanceId: "inst-unlabelled-closed",
                            type: "chat",
                            name: "An older chat",
                            hostId: HOST_ID,
                          }}
                          viewTabId="tab-unlabelled-closed"
                          tileId="pane-unlabelled-closed"
                          isActive
                        />
                      </div>
                      <Toaster />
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
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
createRoot(container).render(<RouterProvider router={router} />);

window.__unlabelledClosed = {
  ready: true,
  answer: (result) => {
    setResult(result);
    if (!madeHereAccepted && result.kindlessAreUpdating === true) {
      emitAccessState({
        chatRole: { kind: "historical", historical: { state: "updating" } },
        accessVerdict: { kind: "refused", code: "updating" },
        publication: {
          kind: "owed",
          reason: "unlabelled",
          disposition: "retryable",
        },
      });
    }
  },
  clearAnswer: () => {
    SESSION.store.setState({
      chatMigration: {
        generation: null,
        seq: null,
        result: null,
        lastFinished: null,
      },
    });
    if (!madeHereAccepted) {
      emitAccessState({
        chatRole: { kind: "pending" },
        accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
        publication: {
          kind: "owed",
          reason: "unlabelled",
          disposition: "retryable",
        },
      });
    }
  },
  stateKind: (kind) => {
    listChat(kind, 2);
    emitAccessState({
      chatRole: { kind },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  madeHere: () => {
    madeHereAccepted = true;
    noteChatCreatedHere(CHAT_ID);
    emitAccessState({
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  runsOlder: () => {
    recordNegotiatedHostMethods(HOST_ID, BASE_COMPUTER_METHODS);
    emitAccessState({
      chatRole: currentChatRole,
      accessVerdict: { kind: "unavailable", reason: "older-host" },
      publication: currentPublication,
    });
  },
  runsCurrent: () => {
    recordNegotiatedHostMethods(HOST_ID, CURRENT_METHODS);
    emitAccessState({
      chatRole: currentChatRole,
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  sent: () => [...sentFrames],
};
