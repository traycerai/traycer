import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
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
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { QUESTION } from "./chat-interview-fixture";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { Toaster } from "@/components/ui/sonner";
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
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE CHAT TILE WHILE THE CHAT CARRIES A MIGRATION REASON, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the two transports are fakes: the chat's stream, which records the
 * frames the app sends, and the host's RPCs, which this page needs none of. The model
 * catalog the composer sends with is seeded. The host serves Try again and
 * reporting is available. The tile decides for itself what a reason closes.
 *
 * `window.__migrationComposer` is the driver: the chat starts with no stated
 * kind and noted as created here so it is open at load; `giveReason` drops
 * that note and writes the task's migration result naming the kindless chat,
 * `endReason` labels it a bot with no reason, and `sent` lists the frames sent
 * to the chat's stream. `browser-tests/chat-migration-composer.spec.ts` types
 * into it and takes the pictures of its screens.
 */

type Reason = "updating" | "unchecked" | "set-aside";

interface MigrationComposerDriver {
  readonly ready: boolean;
  readonly giveReason: (reason: Reason) => void;
  readonly endReason: () => void;
  readonly sent: () => ReadonlyArray<string>;
  /** The chat's running turn asks a question, drawn in full (Detailed view). */
  readonly askQuestion: () => void;
  /** The chat's record comes to state that it is an agent's. */
  readonly labelAgent: () => void;
  readonly setDarkTheme: () => void;
}

declare global {
  interface Window {
    __migrationComposer?: MigrationComposerDriver;
  }
}

const EPIC_ID = "epic-migration-composer";
const CHAT_ID = "chat-migration-composer";
const OWNER_ID = "owner-migration-composer";
const HOST_ID = "host-migration-composer";

const sentFrames: string[] = [];
type SendFrame = Extract<ChatSubscribeClientFrame, { kind: "send" }>;
const sends: SendFrame[] = [];
const accepted: Chat["messages"][number][] = [];
function liveStream(): ChatStreamCallbacks {
  if (!stream) throw new Error("No stream");
  return stream;
}
const reconnectProbe = {
  lose: () => liveStream().onConnectionStatus("reconnecting", null, null, null),
  reconnect: () => sendSnapshot(liveStream(), false),
  sent: () =>
    sends.map((frame) => ({
      id: frame.messageId,
      text: extractPlainTextFromComposerJSONContent(frame.content),
      pictures: collectImageAtoms(frame.content).length,
    })),
  accept: (index: number, via: "snapshot" | "event") => {
    const frame = sends[index];
    if (frame.sender.type !== "user") throw new Error("Expected a user send");
    const message = {
      role: "user" as const,
      messageId: frame.messageId,
      sender: frame.sender,
      message: {
        kind: "user" as const,
        content: frame.content,
        browserAnnotations: frame.browserAnnotations,
      },
      timestamp: Date.now(),
      sessionAnchor: null,
    };
    accepted.push(message);
    if (via === "snapshot") return sendSnapshot(liveStream(), false);
    liveStream().onMessageAccepted({
      kind: "messageAccepted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      message,
    });
  },
  ack: (index: number) => {
    liveStream().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      clientActionId: sends[index].clientActionId,
      action: "send",
      status: "accepted",
      code: null,
      reason: null,
      token: null,
      backgroundStopTaskIds: [],
    });
  },
};
declare global {
  interface Window {
    __reconnectOrder: typeof reconnectProbe;
  }
}
window.__reconnectOrder = reconnectProbe;
/** When the transcript's message was written. */
const SENT_AT = Date.UTC(2026, 11, 4, 9, 30);
let stream: ChatStreamCallbacks | null = null;

function sendSnapshot(callbacks: ChatStreamCallbacks, asking: boolean): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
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
          ...accepted,
          ...(asking ? [QUESTION] : []),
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
      runStatus: asking ? "running" : "idle",
      turnInProgress: asking,
      sendWouldQueue: asking,
      activeTurn: asking
        ? {
            agentMode: "regular",
            sameTurnSteeringSupported: true,
            turnId: "turn-1",
            status: "running",
            harnessId: "claude",
            model: "claude-sonnet-4-5",
            profileId: null,
            userMessageId: "message-1",
            startedAt: 1,
            updatedAt: 1,
            reasoningEffort: null,
            serviceTier: null,
          }
        : null,
      pendingApprovals: [],
      pendingRequests: [],
      pendingInterviews: asking
        ? [{ blockId: "question-1", requestedAt: 3 }]
        : [],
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
  setTimeout(() => sendSnapshot(callbacks, false), 0);
  return {
    sendAction: (frame) => {
      sentFrames.push(frame.kind);
      if (frame.kind === "send") sends.push(frame);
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

const NAMED = [{ ownerUserId: OWNER_ID, chatId: CHAT_ID }];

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

const REASONS: Readonly<Record<Reason, Partial<ChatMigrationResult>>> = {
  updating: { kindlessAreUpdating: true },
  unchecked: {
    uncheckedChatIds: [
      { ownerUserId: OWNER_ID, chatId: CHAT_ID, reason: "unreachable" },
    ],
  },
  "set-aside": { setAsideChatIds: NAMED },
};

let seq = 0;
let revision = 0;

function setResult(result: Partial<ChatMigrationResult>): void {
  seq += 1;
  SESSION.store.setState({
    chatMigration: {
      generation: "migration-composer-generation",
      seq,
      result: { ...NO_REASON, ...result },
      lastFinished: null,
    },
  });
}

function listChat(chatKind: "bot" | "agent" | null): void {
  revision += 1;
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
        ownerEpoch: 0,
        ...(chatKind === null
          ? {}
          : { chatKind, oldHistory: { version: 1, state: "unfolded" } }),
      },
    ],
    null,
  );
}

function endReason(): void {
  listChat("bot");
  setResult({});
}

listChat(null);
noteChatCreatedHere(CHAT_ID);
setResult({});

recordNegotiatedHostManifest(HOST_ID, {
  "epic.retryChatMigration": { major: 1, minor: 0 },
});
useDesktopDialogStore.setState({ reportIssueAvailable: true });

function askQuestion(): void {
  if (stream === null) throw new Error("the chat has no stream yet");
  setCourierDetailedView(CHAT_ID, true);
  sendSnapshot(stream, true);
}

const REASON_VERDICT_CODES: Readonly<
  Record<Reason, "updating" | "set-aside" | "unchecked-unreachable">
> = {
  updating: "updating",
  "set-aside": "set-aside",
  unchecked: "unchecked-unreachable",
};

const REASON_CHAT_ROLES: Readonly<Record<Reason, ChatRoleFact>> = {
  updating: { kind: "historical", historical: { state: "updating" } },
  "set-aside": { kind: "historical", historical: { state: "set-aside" } },
  unchecked: {
    kind: "historical",
    historical: { state: "unchecked", reason: "unreachable" },
  },
};

let currentChatRole: ChatRoleFact = { kind: "bot" };
let currentAccessVerdict: ChatAccessVerdict = { kind: "allowed" };
let currentPublication: ChatPublicationFact = { kind: "published" };

function setAccessState(next: {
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

function giveReason(reason: Reason): void {
  forgetChatCreatedHere(CHAT_ID);
  setResult(REASONS[reason]);
  setAccessState({
    chatRole: REASON_CHAT_ROLES[reason],
    accessVerdict: {
      kind: "refused",
      code: REASON_VERDICT_CODES[reason],
    },
    publication: {
      kind: "owed",
      reason: "unlabelled",
      disposition: "retryable",
    },
  });
}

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
  metadata: { supportsImages: true },
});

const queryClient = createPageQueryClient();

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

const SIGN_IN_TOKEN = "fixture";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: OWNER_ID },
  teamSubscriptions: [],
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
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
await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `chat-migration-composer-${String(++requestCounter)}`,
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
      createRendererContextFixture({
        bearerToken: SIGN_IN_TOKEN,
        user: fixtureUser,
      }),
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
                            instanceId: "inst-migration-composer",
                            type: "chat",
                            name: "An older chat",
                            hostId: HOST_ID,
                          }}
                          viewTabId="tab-migration-composer"
                          tileId="pane-migration-composer"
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

window.__migrationComposer = {
  ready: true,
  giveReason,
  endReason: () => {
    endReason();
    setAccessState({
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  sent: () => [...sentFrames],
  askQuestion,
  labelAgent: () => {
    listChat("agent");
    setAccessState({
      chatRole: { kind: "agent" },
      accessVerdict: { kind: "refused", code: "agent" },
      publication: { kind: "published" },
    });
  },
  setDarkTheme: () => useSettingsStore.getState().setTheme("dark"),
};
