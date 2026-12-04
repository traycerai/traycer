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
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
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
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE CHAT TILE WHILE THE CHAT CARRIES A MIGRATION REASON, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the two transports are fakes: the chat's stream, which records the
 * frames the app sends, and the host's RPCs, which answer nothing (the model
 * catalog the composer sends with is seeded). The tile
 * decides for itself what a reason closes.
 *
 * `window.__migrationComposer` is the driver: `giveReason` writes the task's
 * migration result naming the chat, `endReason` an empty result, and `sent` lists the frames sent to the chat's stream.
 * `browser-tests/chat-migration-composer.spec.ts` types into it.
 */

type Reason = "updating" | "unchecked" | "set-aside";

interface MigrationComposerDriver {
  readonly ready: boolean;
  readonly giveReason: (reason: Reason) => void;
  readonly endReason: () => void;
  readonly sent: () => ReadonlyArray<string>;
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

function sendSnapshot(callbacks: ChatStreamCallbacks): void {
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
            timestamp: 1,
            sessionAnchor: null,
          },
        ],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
        lastDeliveredRolesDigest: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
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
  setTimeout(() => sendSnapshot(callbacks), 0);
  return {
    sendAction: (frame) => {
      sentFrames.push(frame.kind);
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    close: () => undefined,
  };
});

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: {
    streamClientFactory: noopEpicStreamClientFactory,
    laneSelection: null,
  },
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
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

const REASONS: Readonly<Record<Reason, Partial<ChatMigrationResult>>> = {
  updating: { kindlessAreUpdating: true },
  unchecked: { uncheckedChatIds: NAMED },
  "set-aside": { setAsideChatIds: NAMED },
};

let seq = 0;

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

// The chat as the task lists it: no stated kind, on the status lane's host.
// With no migration result it carries no reason.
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
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
    },
  ],
  null,
);

function giveReason(reason: Reason): void {
  setResult(REASONS[reason]);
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
    requestId: () => `chat-migration-composer-${String(++requestCounter)}`,
    handlers: {},
  });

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
                </TabHostProvider>
              </EpicSessionContext>
            </TooltipProvider>
          </LazyMotion>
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
  endReason: () => setResult({}),
  sent: () => [...sentFrames],
};
