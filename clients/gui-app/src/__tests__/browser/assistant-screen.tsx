import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import * as Y from "yjs";
import type { ArtifactStreamClientFactory } from "@traycer-clients/shared/epic-lanes";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { PersistentBrowserGuestHost } from "@/components/epic-canvas/browser-guest/persistent-browser-guest-host";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TileFindOwnerBridge } from "@/components/epic-canvas/tile-find/tile-find-owner-bridge";
import { DiffWorkerPoolProvider } from "@/components/diff-worker-pool-provider";
import { EpicSurface } from "@/components/epic-tabs/epic-surface";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { Toaster } from "@/components/ui/sonner";
import { useHostBinding } from "@/lib/host";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { hostQueryKeys } from "@/lib/query-keys";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  createLaneSessionDriver,
  answeringWorkspaceContext,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { createFixtureMessengerFactory } from "./chat-tree-fixture-session";
import { bubbleReply } from "./courier-bubble-reply";
import {
  BRIDGE_SESSION_ID,
  BRIDGE_TAB_ID,
  BRIDGE_TAB_URL,
  OneTabBrowserBridge,
} from "./one-tab-browser-bridge";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";

/**
 * THE ASSISTANT'S TASK: the real `EpicSurface` beside the plane that hosts chats
 * outside their pane, as the app mounts them. The task holds the bot "Tracy",
 * one working worker of it, and a markdown artifact; Tracy's chat has a changed
 * file. Only the host is fake: the chat streams, the lanes and the RPCs.
 *
 * `?follow=plan` starts on the task's address naming the plan, as a followed
 * link does, `?savedSplit=1` restores a saved layout with a second tile beside the chat,
 * `?phone=1` is the installed phone app with its header, `?theme=dark` draws it
 * dark. `?browser=primary` is the desktop app with a page open in the task's
 * browser: Tracy's last reply links to it and the worker's chat has a row for
 * it. `?browser=isolated` has it in a private browser, and `?task=ordinary`
 * shows it in a pane beside the chat of a task that is not Tracy's.
 */
const PARAMS = new URLSearchParams(window.location.search);
const PHONE = PARAMS.get("phone") === "1";
const SAVED_SPLIT = PARAMS.get("savedSplit") === "1";
const ORDINARY = PARAMS.get("task") === "ordinary";
const BROWSER = PARAMS.get("browser");
// The installed app's stylesheet has no desktop breakpoints.
await (PHONE
  ? import("../../../../mobile/src/web/index.native.css")
  : import("@/index.css"));
if (PARAMS.get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}

const USER_ID = "assistant-screen-owner";
const HOST_ID = "assistant-screen-host";
const EPIC_ID = ORDINARY ? "ordinary-task" : assistantTaskIdFor(USER_ID);
const TAB_ID = "assistant-screen-tab";
const BOT_ID = "tracy-bot";
const WORKER_ID = "release-worker";
const ARTIFACT_ID = "release-plan";
const ARTIFACT_PATH = `epics/${EPIC_ID}/artifacts/${ARTIFACT_ID}/index.md`;
const STARTED_AT = Date.parse("2026-12-20T12:30:00Z");
const DEPLOY_FILE = "/work/shop/scripts/deploy.sh";

if (PHONE) {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
}
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: USER_ID,
    userName: USER_ID,
    email: `${USER_ID}@test.dev`,
  },
  contextMetadata: { userId: USER_ID, username: USER_ID },
});

function bodyDoc(): Y.Doc {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
  const block = (name: string, text: string): Y.XmlElement => {
    const element = new Y.XmlElement(name);
    element.insert(0, [new Y.XmlText(text)]);
    return element;
  };
  const blocks: Y.XmlElement[] = [
    block("heading", "Release plan for Tuesday"),
    block(
      "paragraph",
      "The billing rollout ships once the invoices index has finished building. Everything below is in the order it happens.",
    ),
  ];
  for (let step = 1; step <= 14; step += 1) {
    blocks.push(
      block(
        "paragraph",
        `Step ${String(step)}. Check the payment queue has drained, pause the worker, deploy the billing service and watch the error rate for ten minutes before going on.`,
      ),
    );
  }
  fragment.insert(0, blocks);
  return doc;
}

const artifactStreamClientFactory: ArtifactStreamClientFactory = (request) => {
  const doc = bodyDoc();
  queueMicrotask(() => {
    request.callbacks.onConnectionStatus("open", null, null, null);
    request.callbacks.onDoc(
      {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: request.authorityEpoch,
        artifactId: request.artifactId,
        docGuid: doc.guid,
        stateVectorBase64: btoa(
          String.fromCharCode(...Y.encodeStateVector(doc)),
        ),
      },
      Y.encodeStateAsUpdate(doc),
    );
  });
  return {
    applyUpdate: () => undefined,
    awareness: () => undefined,
    close: () => undefined,
  };
};

const lanes = createLaneSessionDriver({
  unaries: answeringWorkspaceContext(
    emptyWorkspaceContext({
      epicId: EPIC_ID,
      title: "Tracy",
      permissionRole: "owner",
    }),
  ),
  onLanesOpened: null,
});
const session = openStoreForTestAtHost(
  {
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: {
      laneSelection: {
        ...lanes.factories.laneSelection,
        artifactStreamClientFactory,
      },
    },
    writeCommand: null,
  },
  HOST_ID,
);
handleHostIds.set(session, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => session);
lanes.serve(
  laneTask({
    title: "Tracy",
    permissionRole: "owner",
    artifactRecords: [
      laneArtifactRecord({
        id: ARTIFACT_ID,
        kind: "spec",
        title: "Release plan",
        parentId: null,
        revision: 1,
      }),
    ],
  }),
);
function chatRecord(
  chatId: string,
  title: string,
  parentChatId: string | null,
) {
  return listedChatRecord({
    chatId,
    title,
    parentChatId,
    ownerUserId: USER_ID,
    originHostId: HOST_ID,
    docResident: false,
  });
}
session.store.getState().applyChatRecords(
  [
    { ...chatRecord(BOT_ID, "Tracy", null), chatKind: "bot" },
    {
      ...chatRecord(WORKER_ID, "Release checks", BOT_ID),
      chatKind: "agent",
    },
  ],
  null,
);
session.store.getState().markChatRecordListAuthoritative();

const WORKING = new Set([WORKER_ID]);
useAgentActivityStore.setState((state) => {
  const next = new Map(state.byHost);
  next.set(HOST_ID, {
    servedBy: null,
    connectionStatus: "open",
    cloudSyncStatus: null,
    byEpic: new Map([
      [EPIC_ID, { working: WORKING, turn: WORKING, doing: new Map() }],
    ]),
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
  return { byHost: next };
});

function tile(
  id: string,
  type: "chat" | "spec",
  name: string,
): EpicCanvasTileRef {
  return { id, instanceId: `${id}-instance`, type, name, hostId: HOST_ID };
}
const BOT_TILE = tile(BOT_ID, "chat", "Tracy");
const BROWSER_TILE = makeBrowserSessionTileRef({
  hostId: HOST_ID,
  sessionId: BRIDGE_SESSION_ID,
  tabId: BRIDGE_TAB_ID,
});
const SIDE_TILE = ORDINARY
  ? BROWSER_TILE
  : tile(ARTIFACT_ID, "spec", "Release plan");
const SPLIT = SAVED_SPLIT || ORDINARY;
function pane(id: string, ref: EpicCanvasTileRef) {
  return {
    kind: "pane" as const,
    id,
    tabInstanceIds: [ref.instanceId],
    activeTabId: ref.instanceId,
    previewTabId: null,
    activationHistory: [ref.instanceId],
  };
}
const tabRef = { kind: "epic" as const, id: TAB_ID };
useTabsStore.setState({
  items: [{ kind: "tab", id: "assistant-screen-item", ref: tabRef }],
  activeItemId: "assistant-screen-item",
  stripOrder: [tabRef],
});
useEpicCanvasStore.setState({
  tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Tracy" } },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
  canvasByTabId: {
    [TAB_ID]: {
      root: SPLIT
        ? {
            kind: "group",
            id: "assistant-split",
            direction: "horizontal",
            children: [
              pane("assistant-main", BOT_TILE),
              pane("assistant-side", SIDE_TILE),
            ],
          }
        : pane("assistant-main", BOT_TILE),
      activePaneId: "assistant-main",
      tilesByInstanceId: Object.fromEntries(
        (SPLIT ? [BOT_TILE, SIDE_TILE] : [BOT_TILE]).map((ref) => [
          ref.instanceId,
          ref,
        ]),
      ),
      sizesByGroupId: {},
    },
  },
});

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: USER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  });
}

function agentText(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return messageSchema.parse({
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `${messageId}-text`,
        status: "completed",
        timestamp,
        text,
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: `${messageId}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

/** The row a chat shows for a browser its turn opened. */
function browserRow(timestamp: number): Chat["messages"][number] {
  return messageSchema.parse({
    ...agentText("browser-row", "", timestamp),
    blocks: [
      {
        type: "text",
        blockId: "browser-row-text",
        status: "completed",
        timestamp,
        text: "Opened a browser.",
        browserSession: {
          hostId: HOST_ID,
          sessionId: BRIDGE_SESSION_ID,
          tabId: BRIDGE_TAB_ID,
          profile: "primary",
        },
      },
    ],
  });
}

function botMessages(): Chat["messages"] {
  const messages: Chat["messages"] = [];
  const exchange = (key: string, ask: string, reply: string, turn: number) => {
    const at = STARTED_AT + turn * 60_000;
    messages.push(
      userMessage(`ask-${key}`, ask, at),
      bubbleReply(`reply-${key}`, reply, at + 1_000),
    );
  };
  for (let turn = 1; turn <= 16; turn += 1) {
    // In the middle of the thread, so the chat can rest away from both ends.
    if (turn === 9) {
      exchange(
        "plan",
        "Where is the plan?",
        `It is in the [release plan](${ARTIFACT_PATH}), and the script it runs is [deploy.sh](${DEPLOY_FILE}).`,
        turn - 0.5,
      );
    }
    exchange(
      String(turn),
      `How is release item ${String(turn)} going?`,
      `Item ${String(turn)} is on track. The checks passed this morning and nothing is waiting on you.`,
      turn,
    );
  }
  if (BROWSER !== null) {
    exchange(
      "browser",
      "Where is the guide?",
      `Here is the [rollout guide](${BRIDGE_TAB_URL}). The [old guide](https://old.example.test/) is gone.`,
      17,
    );
  }
  return messages;
}

function workerMessages(): Chat["messages"] {
  return [
    userMessage("worker-ask", "Check the release before Tuesday.", STARTED_AT),
    agentText(
      "worker-reply",
      `The queue is drained and the index is built. I wrote the steps into the [rollback section of the plan](${ARTIFACT_PATH}).`,
      STARTED_AT + 1_000,
    ),
    ...(BROWSER === null ? [] : [browserRow(STARTED_AT + 2_000)]),
  ];
}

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

function sendSnapshot(chatId: string, callbacks: ChatStreamCallbacks): void {
  const isBot = chatId === BOT_ID;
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
        parentId: isBot ? null : BOT_ID,
        userId: USER_ID,
        hostId: HOST_ID,
        title: isBot ? "Tracy" : "Release checks",
        createdAt: STARTED_AT,
        updatedAt: STARTED_AT + 4_000_000,
        isTitleEditedByUser: false,
        settings: SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: isBot ? botMessages() : workerMessages(),
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: USER_ID, canAct: true },
      chatRole: { kind: isBot ? "bot" : "agent" },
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
      worktreeBinding: { entries: [], workspaceMode: "folderless" },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: isBot
        ? [
            {
              filePath: DEPLOY_FILE,
              operation: "edit",
              diffSource: "snapshot",
              beforeContent:
                "#!/bin/sh\nset -e\n./build.sh\n./migrate.sh\n./ship.sh billing\n",
              afterContent:
                "#!/bin/sh\nset -eu\n./build.sh\n./drain-queue.sh payments\n./migrate.sh\n./ship.sh billing\n",
              reason: "snapshot",
              undoable: true,
            },
          ]
        : [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

const sentActions: Array<{ readonly chatId: string; readonly kind: string }> =
  [];
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  setTimeout(() => sendSnapshot(chatId, callbacks), 0);
  return {
    sendAction: (action) => {
      sentActions.push({ chatId, kind: action.kind });
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

declare global {
  interface Window {
    __assistantScreenProbe?: {
      readonly sent: () => ReadonlyArray<{
        readonly chatId: string;
        readonly kind: string;
      }>;
    };
  }
}
window.__assistantScreenProbe = { sent: () => sentActions };

const queryClient = createPageQueryClient();
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
  {
    harnesses: [
      guiHarnessOptionSchema.parse({
        id: "claude",
        label: "Claude",
        available: true,
        error: null,
        modes: ["gui"],
        requiresApiKey: false,
      }),
    ],
  },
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
  {
    harnessId: "claude",
    models: [
      guiAgentModelOptionSchema.parse({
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
      }),
    ],
  },
);

class FixtureRunnerHost extends MockRunnerHost {
  override readonly browserView =
    BROWSER === "primary" || BROWSER === "isolated"
      ? new OneTabBrowserBridge(HOST_ID, BROWSER)
      : null;
}

const runnerHost = new FixtureRunnerHost({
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
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "assistant-screen",
  extra: {
    "epic.readThreadStarts": () => ({ threads: [] }),
    "epic.listCommentThreads": () => ({ threads: [] }),
    // Every artifact link here is the one plan.
    "epic.resolveArtifactByPath": () => ({
      artifact: { artifactId: ARTIFACT_ID, kind: "spec" },
    }),
  },
});

/** Holds the task back until the host client has its request context. */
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

/** The app's own keys, and the find bar's owner, as the app root mounts them. */
export function AppKeys(props: { readonly children: ReactNode }): ReactNode {
  const router = useRouter();
  return (
    <KeybindingProvider router={router}>
      <TileFindOwnerBridge />
      {props.children}
    </KeybindingProvider>
  );
}

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <PersistentBrowserGuestHost />
      <ThemeProvider>
        <DiffWorkerPoolProvider>
          <RequestContext>
            <AppKeys>
              <EpicSessionControllerBridge />
              <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                {PHONE ? <MobileAppHeader /> : null}
                <div className="relative flex min-h-0 min-w-0 flex-1 overflow-clip">
                  <SnapshotLoadingProvider
                    value={{ snapshotLoaded: true, snapshotFetchError: null }}
                  >
                    <div className="task-ground-scope canvas-token-scope absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-clip">
                      <EpicSurface epicId={EPIC_ID} tabId={TAB_ID} />
                    </div>
                    <TabHostProvider hostId={HOST_ID}>
                      <StableTileSurfaceHost
                        renderRecordBody={renderHostedChatSurfaceBody}
                      />
                    </TabHostProvider>
                  </SnapshotLoadingProvider>
                </div>
              </div>
              <Toaster />
            </AppKeys>
          </RequestContext>
        </DiffWorkerPoolProvider>
      </ThemeProvider>
    </FixtureProviders>
  );
}

const TASK_ADDRESS = `/epics/${EPIC_ID}/${TAB_ID}`;
const FIRST_ENTRY =
  PARAMS.get("follow") === "plan"
    ? `${TASK_ADDRESS}?focusArtifactId=${ARTIFACT_ID}&focusedAt=1`
    : TASK_ADDRESS;
const rootRoute = createRootRoute({ component: Page });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      validateSearch: normalizeEpicFocusSearch,
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({
    initialEntries: [FIRST_ENTRY],
  }),
});
const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<RouterProvider router={router} />);
