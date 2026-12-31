import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatOpeningTranscriptState } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { TopLevelSurfaceActivationProvider } from "@/components/layout/top-level-surface-activation-provider";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hasRestoredTabs } from "@/lib/has-restored-tabs";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { DraftNewRoute } from "@/routes/draft-new-route-components";
import { DraftRoute } from "@/routes/draft-route-components";
import { EpicRoute } from "@/routes/epic-tab-route-components";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emitOpeningState,
  emitOpeningText,
} from "@/stores/chats/__tests__/opening-text-frames";
import {
  indexOf,
  pagedSnapshotOf,
  rowSkeletonOf,
  type PagedChat,
} from "@/stores/chats/__tests__/paged-chat-frames";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  preloadDraftSurfaceProvider,
  preloadLandingDraftSurface,
} from "@/stores/tabs/kinds/draft";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import "@/index.css";
import { bubbleReply } from "./courier-bubble-reply";
import {
  sendableCodexHandlers,
  sendableCodexModel,
} from "./landing-sendable-host";
import { createPageQueryClient } from "./page-query-client";
import { epicPathname } from "@/lib/routes";

/**
 * A TASK THAT OPENED EARLY AND IS REFUSED: the app's own tab host, route layer,
 * task list and access coordinator, over a host whose words the spec says.
 *
 * Two tasks are open. The first one's chat has sent its text and the task's
 * bots ahead of the cloud's answer; the second one is open as ever. What the
 * host says of the first one's text next is the spec's
 * (`window.__earlyRefusal.say`), and so is the snapshot.
 *
 * `?unknownOwner`: the first registry answer is still pending when the host refuses.
 * `?last`: the refused task is the only open tab.
 * `?slowRoute`: a page the router goes to is not there until the spec lets it.
 */
const PARAMS = new URLSearchParams(window.location.search);
const unknownOwner = PARAMS.has("unknownOwner");
const USER_ID = "early-refusal-user";
const localHost = {
  hostId: "early-refusal-host",
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4343,
  systemHostName: "early-refusal-fixture",
  displayName: "early-refusal-fixture",
  availability: "available",
} as const;

interface FixtureTask {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly title: string;
  /** What its chat says: the spec looks for it on the screen. */
  readonly words: string;
}
const REFUSED: FixtureTask = {
  epicId: "epic-refused",
  tabId: "tab-refused",
  chatId: "chat-refused",
  title: "Quarterly roadmap",
  words: "The roadmap has three parts.",
};
const NEIGHBOUR: FixtureTask = {
  epicId: "epic-neighbour",
  tabId: "tab-neighbour",
  chatId: "chat-neighbour",
  title: "Release notes",
  words: "The notes list seven changes.",
};
const TASKS = PARAMS.has("last") ? [REFUSED] : [REFUSED, NEIGHBOUR];
/** The task the page opens on; the person goes to the refused one from there. */
const FIRST = PARAMS.has("last") ? REFUSED : NEIGHBOUR;

function messagesOf(task: FixtureTask): PagedChat["messages"] {
  return [
    {
      role: "user",
      messageId: `${task.chatId}-question`,
      sender: { type: "user", userId: USER_ID },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "How far is it?" }],
            },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: 100,
      sessionAnchor: null,
    },
    bubbleReply(`${task.chatId}-reply`, task.words, 101),
  ];
}

function pagedChatOf(
  task: FixtureTask,
  callbacks: ChatStreamCallbacks,
): PagedChat {
  const messages = messagesOf(task);
  const skeleton = rowSkeletonOf(task.chatId, messages);
  if ((callbacks.readFocusedIndex?.() ?? null) === null)
    return { messages, skeleton, epoch: 1, focused: false };
  const { classes } = focusedRowClasses(
    projectTranscriptRows({
      messages: [...messages],
      events: [],
      activeTurnId: null,
      chatId: task.chatId,
    }),
    [...messages],
    [],
    null,
  );
  return {
    messages,
    skeleton: skeleton.map((entry, at) => ({
      ...entry,
      focusedClass: classes[at],
    })),
    epoch: 1,
    focused: true,
  };
}

function snapshotOf(task: FixtureTask, chat: PagedChat) {
  return pagedSnapshotOf(
    {
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: task.epicId,
      chatId: task.chatId,
      snapshot: {
        pendingRequests: [],
        chat: {
          id: task.chatId,
          parentId: null,
          userId: USER_ID,
          hostId: localHost.hostId,
          title: task.title,
          createdAt: 1,
          updatedAt: 1,
          isTitleEditedByUser: false,
          settings: {
            ultracode: false,
            harnessId: "codex",
            model: sendableCodexModel.slug,
            permissionMode: "supervised",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          },
          activeSessionChain: null,
          claudePendingWakes: [],
          messages: [...chat.messages],
          events: [],
          archivedAt: null,
          pinnedUserProviderHandle: null,
        },
        access: { role: "owner", ownerUserId: USER_ID, canAct: true },
        chatRole: { kind: "bot" },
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
        worktreeBinding: { entries: [] },
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChanges: [],
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
      },
    },
    chat,
    0,
  );
}

/** `task`'s one bot, as its computer has it saved. */
function recordOf(task: FixtureTask) {
  const record = listedChatRecord({
    chatId: task.chatId,
    ownerUserId: USER_ID,
    originHostId: localHost.hostId,
    title: task.title,
    parentChatId: null,
    docResident: false,
  });
  return chatRowAhead(record, { oldHistory: { version: 1, state: "new" } });
}

/** The stream of the refused task's chat, once its tile has asked for it. */
let opening: ChatStreamCallbacks | null = null;
function openStream(): ChatStreamCallbacks {
  if (opening === null) throw new Error("the chat asked nothing yet");
  return opening;
}

function answer(task: FixtureTask, callbacks: ChatStreamCallbacks): void {
  const chat = pagedChatOf(task, callbacks);
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot(snapshotOf(task, chat));
  callbacks.onSkeletonChunk(indexOf(task, chat));
}

__setChatStreamClientFactoryForTests((epicId, _chatId, callbacks) => {
  if (epicId === REFUSED.epicId) opening = callbacks;
  setTimeout(() => {
    if (epicId === NEIGHBOUR.epicId) answer(NEIGHBOUR, callbacks);
    else callbacks.onConnectionStatus("open", null, null, null);
  }, 0);
  return {
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    focusedIndexProtocolSupported: () => true,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

// The page's connections are fakes, so nothing else tells the app that the
// chat's computer is connected.
transportEvidenceRelay.sessionEstablished(
  localHost.hostId,
  "session-early-refusal",
  "local-ws",
  null,
);

useAuthStore
  .getState()
  .setSignedIn(
    { userId: USER_ID, userName: "Owner", email: "owner@example.invalid" },
    { userId: USER_ID, username: "Owner" },
    [],
  );

// The main process grants this window every tab it claims.
setDesktopEpicOwnershipBridge(
  createDesktopWindowsBridgeForTests(
    { claims: [], releases: [], focusRequests: [], perWindowUpdates: [] },
    () => Promise.resolve({ ok: true }),
  ),
);

for (const task of TASKS) {
  const handle = openStoreForTestAtHost(
    {
      epicId: task.epicId,
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    localHost.hostId,
  );
  handleHostIds.set(handle, localHost.hostId);
  getOpenEpicRegistry().acquire(task.epicId, () => handle);
  // The computer's own records of a task are in at once; who its bots are
  // comes with the cloud's answer.
  handle.store.setState({
    snapshotLoaded: true,
    statusAuthorityEpoch: WHOLE_LIST_MODE.authorityEpoch,
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
  });
  if (task === NEIGHBOUR) listChatRecords(handle, [recordOf(task)]);
  useEpicCanvasStore
    .getState()
    .seedEpic(task.epicId, { tabId: task.tabId, name: task.title }, []);
  const instanceId = `tile-${task.chatId}`;
  const paneId = `pane-${task.chatId}`;
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [task.tabId]: {
        root: {
          kind: "pane",
          id: paneId,
          tabInstanceIds: [instanceId],
          activeTabId: instanceId,
          previewTabId: null,
          activationHistory: [instanceId],
        },
        activePaneId: paneId,
        tilesByInstanceId: {
          [instanceId]: {
            id: task.chatId,
            instanceId,
            type: "chat",
            name: task.title,
            hostId: localHost.hostId,
          },
        },
        sizesByGroupId: {},
      },
    },
  }));
}
const tabRefs = TASKS.map((task): TabRef => ({ kind: "epic", id: task.tabId }));
useTabsStore.setState({
  version: 2,
  items: tabRefs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
  stripOrder: tabRefs,
  activeItemId: tabItemId({ kind: "epic", id: FIRST.tabId }),
  systemTabs: { history: null, settings: null },
});

const SIGN_IN_TOKEN = "early-refusal-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: USER_ID },
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = "wss://pool.test.invalid/v1/session";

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
  localHost,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: new MockTraycerCli(),
});
await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "early-refusal-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

const registeredComputer = hostListItemToDirectoryEntry(
  {
    hostId: localHost.hostId,
    displayName: localHost.displayName,
    platform: "linux-x64",
    kind: "personal",
    owner: { kind: "user", id: USER_ID },
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: localHost.version,
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
  },
  runnerHost.relayBaseUrl,
);
const denial = Promise.withResolvers<void>();

const handlers: MockHandlerMap<HostRpcRegistry> = {
  ...sendableCodexHandlers,
  // Who a task's bots are is the cloud's answer, and it is still out.
  "epic.listChatRecords": ({ epicId }) =>
    epicId === REFUSED.epicId
      ? new Promise<never>(() => undefined)
      : {
          kind: "snapshot",
          listStamp: null,
          chats: [recordOf(NEIGHBOUR)],
          publicationRedirectRevision: null,
        },
  "epic.listCloudChats": () => ({ chats: [] }),
  "epic.getTaskContexts": async ({ taskIds }) => {
    if (!unknownOwner || !taskIds.includes(REFUSED.epicId))
      return { tasks: {} };
    await denial.promise;
    return {
      tasks: { [REFUSED.epicId]: { status: "unknown", reason: "denied" } },
    };
  },
  "host.notifications.indicatorState": () => ({
    epics: {},
    chats: {},
    complete: true,
    copyDelta: null,
  }),
};
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `early-refusal-${String(++requestCounter)}`,
    handlers,
  });

const queryClient = createPageQueryClient();
const windowsBridgeValue = { bridge: null, hasHydrated: true } as const;

/** Settled by the spec under `?slowRoute`: until then the router stays on its page. */
const route = Promise.withResolvers<void>();
if (!PARAMS.has("slowRoute")) route.resolve();

export function RoutedKeybindings(props: {
  readonly children: ReactNode;
}): ReactElement {
  const router = useRouter();
  return (
    <KeybindingProvider router={router}>{props.children}</KeybindingProvider>
  );
}

/** The app column of `AppShell`: the task list, the tabs, and the route over them. */
export function AppSurface(): ReactElement {
  return (
    <PrimaryFocusCoordinatorProvider>
      <RootDndProvider>
        <div className="flex h-safe-dvh bg-canvas text-canvas-foreground">
          <SideTabStrip edge="left" ownsTitleBar={false} />
          <div className="relative flex min-h-0 flex-1 overflow-clip">
            <TopLevelSurfaceActivationProvider>
              <TopLevelTabHost />
            </TopLevelSurfaceActivationProvider>
            <div className="pointer-events-none absolute inset-0 flex h-full min-h-0 flex-col [&>*]:pointer-events-auto">
              <Outlet />
            </div>
          </div>
        </div>
      </RootDndProvider>
    </PrimaryFocusCoordinatorProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ThemeProvider>
            <TooltipProvider>
              <RoutedKeybindings>
                <HostRuntimeProvider
                  registry={hostRpcRegistry}
                  messengerFactory={messengerFactory}
                  invalidator={null}
                  requestId={null}
                  remoteFetcher={() =>
                    unknownOwner
                      ? new Promise<never>(() => undefined)
                      : Promise.resolve({
                          kind: "hosts",
                          entries: [registeredComputer],
                        })
                  }
                  fallback={null}
                >
                  <WindowsBridgeContext.Provider value={windowsBridgeValue}>
                    <TabNavigationRouteBridge />
                    <NewTaskActionHost />
                    <EpicSessionControllerBridge />
                    <EpicAccessCoordinator />
                    <AppSurface />
                    <Toaster />
                  </WindowsBridgeContext.Provider>
                </HostRuntimeProvider>
              </RoutedKeybindings>
            </TooltipProvider>
          </ThemeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        beforeLoad: async () => {
          await route.promise;
          if (hasRestoredTabs()) return;
          redirect({ to: "/draft/new", replace: true, throw: true });
        },
        component: RootLandingPage,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/draft/new",
        beforeLoad: () => route.promise,
        component: DraftNewRoute,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/draft/$draftId",
        beforeLoad: () => route.promise,
        component: DraftRoute,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/task/$epicId/$tabId",
        component: EpicRoute,
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: [epicPathname(FIRST)],
    }),
  });
}

interface EarlyRefusalApi {
  /** The refused task's chat has asked the host for its text. */
  readonly asked: () => boolean;
  /** The text and the task's bots, ahead of the cloud's answer. */
  readonly sendText: () => void;
  /** What the host says of that text next. */
  readonly say: (state: ChatOpeningTranscriptState) => void;
  /** The host ends the stream, as it does once the cloud has refused. */
  readonly end: () => void;
  /** The cloud's yes: the whole snapshot. */
  readonly answer: () => void;
  /** The cloud confirms the person lost access. */
  readonly deny: () => void;
  /** The router's next page is there. */
  readonly arrive: () => void;
}

declare global {
  interface Window {
    __earlyRefusal?: EarlyRefusalApi;
  }
}

window.__earlyRefusal = {
  asked: () => opening !== null,
  sendText: () => {
    const callbacks = openStream();
    const chat = pagedChatOf(REFUSED, callbacks);
    emitOpeningText(callbacks, snapshotOf(REFUSED, chat), [recordOf(REFUSED)]);
    callbacks.onSkeletonChunk(indexOf(REFUSED, chat));
  },
  say: (state) => emitOpeningState(openStream(), REFUSED, state),
  end: () =>
    openStream().onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "EPIC_ACCESS_DENIED",
          reason: "You no longer have access to this task.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    ),
  answer: () => answer(REFUSED, openStream()),
  deny: () => denial.resolve(),
  arrive: () => route.resolve(),
};

// The app has the start page's code before anyone opens it (`warmRouteChunks`).
await Promise.all([
  preloadLandingDraftSurface(),
  preloadDraftSurfaceProvider(),
]);

const container = document.querySelector("#root");
if (container === null) throw new Error("early refusal fixture root missing");
createRoot(container).render(<RouterProvider router={buildRouter()} />);
