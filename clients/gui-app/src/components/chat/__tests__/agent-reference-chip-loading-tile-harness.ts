/**
 * A chip for an agent whose tile is open in the visible header but shows no
 * current baseline (loading, reconnecting, or not mounted) selects that tile at
 * once, and judges what it then shows against the agent the chip named.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { TestRouterProvider } from "@/__tests__/with-test-router";

import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";

/** The task a case makes the person's assistant task; `null` for none. */
const assistantTask = vi.hoisted((): { epicId: string | null } => ({
  epicId: null,
}));

vi.mock("@/hooks/epic/use-is-assistant-task", () => ({
  useAssistantTaskId: () => assistantTask.epicId,
  readAssistantTaskId: () => assistantTask.epicId,
  useIsAssistantTask: (epicId: string | null) =>
    epicId !== null && epicId === assistantTask.epicId,
}));

/** The jsdom setup file's coreless worker, put back in `afterEach`. */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async () => {
    const { BrowserSessionsContext } =
      await import("@/components/epic-canvas/renderers/browser-sessions-context");
    const state: BrowserSessionsState = {
      hostId: "host-test",
      lifecycle: "connecting",
      inventoryReady: false,
      canMaterializeElectron: false,
      remoteDesktopAcceptance: null,
      remoteDesktopPlacementPending: false,
      reopenTabHere: null,
      openTabOnWindow: () => Promise.reject(new Error("not used")),
      prepareOpenTabOnWindow: () => {
        throw new Error("not used");
      },
      connectionGeneration: 0,
      items: [],
      viewports: {},
      setViewport: () => Promise.reject(new Error("not used")),
      reportViewport: () => undefined,
      errorMessage: null,
      retry: () => undefined,
      openTab: () => Promise.reject(new Error("not used")),
      prepareOpenTab: () => {
        throw new Error("not used");
      },
      closeTab: () => Promise.reject(new Error("not used")),
      attachTab: () => Promise.reject(new Error("not used")),
      moveTab: () => Promise.reject(new Error("not used")),
    };
    return {
      BrowserSessionsProvider: (props: { readonly children: ReactNode }) =>
        createElement(
          BrowserSessionsContext.Provider,
          { value: state },
          props.children,
        ),
      // One ambient stream here, so the per-host boundaries pass through.
      BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
        props.children,
      BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
        createElement(
          BrowserSessionsContext.Provider,
          { value: state },
          props.children,
        ),
      BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
        props.children,
    };
  },
);

const activeHostEntry = vi.hoisted(() => ({
  hostId: "default-host",
  label: "Default host",
  kind: "mock" as const,
  websocketUrl: "ws://default-host.test/stream",
  version: null,
  transportDialability: "dialable" as const,
}));

const activeHostClient = vi.hoisted(() => {
  const client = {
    // Answers with the same entry `resolveHostById` does.
    getActiveHost: () => activeHostEntry,
    getActiveHostId: () => "default-host",
    getRequestContext: () => null,
    getRequestContextUserId: () => null,
    onChange: () => () => undefined,
    request: (method: string) =>
      method === "agent.resolveReference"
        ? Promise.resolve(
            referencedAgent({
              taskId: TASK,
              chatId: CHAT,
              publicId: AGENT_ID,
              ownerHostId: HOST,
              ownerUserId: OWNER,
            }),
          )
        : Promise.resolve({}),
    resolveHostById: (hostId: string) =>
      hostId === activeHostEntry.hostId ? activeHostEntry : null,
    // Returns itself, which holds only while this fixture has one host.
    createRequesterForHostId: (): unknown => null,
  };
  client.createRequesterForHostId = () => client;
  return client;
});

// Hoisted: the hooks that read it need one stable object across renders.
const hostDirectory = vi.hoisted(() => ({
  getLocalEntry: () => null,
  getLocalHostId: () => null,
  findById: (hostId: string) =>
    hostId === activeHostEntry.hostId ? activeHostEntry : null,
  onChange: () => ({ dispose: () => undefined }),
}));

// No socket is opened; the task's stream is driven at the worker seam.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useSharedSessionAttempt: () => settleSession,
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

// Spread the real module: a whole-app render reaches host hooks not listed
// here, and a factory that omits one throws on access.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { NO_CONNECTOR_ACCOUNT } =
    await import("@/components/epic-canvas/__tests__/chat-tile-queue-edit-captures");
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({
      hostClient: activeHostClient,
      directory: hostDirectory,
      auth: NO_CONNECTOR_ACCOUNT,
    }),
    useHostClient: () => activeHostClient,
    useHostDirectory: () => hostDirectory,
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { NO_CONNECTOR_ACCOUNT } =
    await import("@/components/epic-canvas/__tests__/chat-tile-queue-edit-captures");
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({
      hostClient: activeHostClient,
      directory: hostDirectory,
      auth: NO_CONNECTOR_ACCOUNT,
    }),
    useHostClient: () => activeHostClient,
    // A separate export from `useHostClient`; the real one needs a provider.
    useHostRuntimeClient: () => activeHostClient,
    useOptionalHostClient: () => referenceClient,
    useHostDirectory: () => hostDirectory,
  };
});

// `EpicSessionProvider` resolves its host through the selection authority's
// derived pointer; this answers the id `activeHostClient` does, so both scopes
// agree.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "default-host",
  useDerivedEffectiveHostId: () => "default-host",
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
  isListedHostOffline: () => false,
  useHostReachability: (hostId: string) => {
    return { status: "reachable" as const, hostLabel: hostId };
  },
  resolvedHostLabel: (r: {
    readonly status: string;
    readonly hostLabel: string;
  }) => (r.status === "checking" ? null : r.hostLabel),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({ data: undefined, fetchStatus: "idle" });
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock("@/hooks/agent/use-terminal-tile-bootstrap", () => ({
  TerminalXtermHost: () => null,
  useTerminalTileBootstrap: () => ({
    handle: null,
    createError: null,
    createIsError: false,
    createIsSuccess: false,
    hostHasSession: false,
    hostSessionExited: false,
    reportMeasuredGrid: () => undefined,
    retry: () => undefined,
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-session-recovery", () => ({
  useTerminalSessionRecovery: () => ({
    recoverNonce: 0,
    recoveryExhausted: false,
    onManualReconnect: () => undefined,
    onSessionHealthy: () => undefined,
    onSessionLost: () => undefined,
  }),
}));

import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { AgentReferenceChip } from "@/components/chat/agent-reference-chip";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  answerListWith,
  AGENT_ID,
  chatProjection,
  listedRefRow,
  referencedAgent,
  createReferenceHostClient,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __setChatStreamClientFactoryForTests,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { readChatTileSurfaceOwner } from "@/lib/chats/chat-tile-surface-owner";
import { fireEvent } from "@testing-library/react";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
const runnerHost = new MockRunnerHost({
  signInUrl: "https://example.com",
  authnBaseUrl: "https://auth.example.com",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

export const HOST = "default-host";
export const TASK = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
export const OWNER = "test-user";
export const TARGET = "pending-target";
export const SOURCE = "pending-source";
export const CHAT = "pending-chat";
export const INSTANCE = "pending-instance";
export const TITLE = "Pending agent";
export const OTHER_OWNER = "other-owner";
const SPEC = "pending-spec";
const BOT = "pending-bot";
export const MISMATCH =
  "Another agent in this task shares this one's id, so it could not be opened safely. Try opening it from the list again.";
const settleSession = () => Promise.resolve("settled");
const resolveRequest = vi.fn(() =>
  Promise.resolve({
    result: {
      match: "agent",
      agent: referencedAgent({
        taskId: TASK,
        chatId: CHAT,
        publicId: AGENT_ID,
        ownerHostId: HOST,
        ownerUserId: OWNER,
        title: TITLE,
      }),
    },
  }),
);
const referenceClient = createReferenceHostClient(resolveRequest, HOST);
vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => {
    throw new Error("this fixture deletes no worktrees");
  },
}));
vi.mock(
  "@/components/command-palette/command-palette-context",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/command-palette/command-palette-context")
    >()),
    useCommandPaletteRouter: () => ({
      getPathname: () => "/",
      navigate: () => undefined,
    }),
  }),
);

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (id: string | null) =>
    id === "default-host" ? activeHostEntry : null,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-reactive-host-readiness")
  >()),
  useReactiveHostReadiness: () => ({
    hostId: "default-host",
    canExecute: true,
    isReady: true,
    hasRpcEndpoint: true,
    requestContextUserId: "test-user",
  }),
}));

/** Lanes that serve the task, loaded and empty, once they open. */
export function servedTaskLanes(
  onOpened: (epicId: string) => void,
): LaneSessionDriver {
  const lanes: LaneSessionDriver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: TASK,
        title: `Epic ${TASK}`,
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: (epicId) => {
      onOpened(epicId);
      queueMicrotask(() => {
        lanes.serve(laneTask({ title: "", permissionRole: "editor" }));
      });
    },
  });
  return lanes;
}

function openHeader(tabId: string, epicId: string): void {
  if (
    tabCommandCoordinator.activateTab({
      kind: "epic",
      epicId,
      tabId,
      name: tabId,
    }) === null
  )
    throw new Error("header did not activate");
}

export function tile(): void {
  useEpicCanvasStore.getState().openTileInTab(
    TARGET,
    makeOpenableNodeRef({
      type: "chat",
      instanceId: INSTANCE,
      id: CHAT,
      hostId: HOST,
      name: TITLE,
    }),
  );
}

export function selectedTargetInstance(): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TARGET];
  if (canvas?.root?.kind !== "pane") throw new Error("target pane missing");
  return canvas.root.activeTabId;
}

function snapshot(callbacks: ChatStreamCallbacks, owner: string): void {
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: TASK,
    chatId: CHAT,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT,
        parentId: null,
        userId: owner,
        hostId: HOST,
        title: TITLE,
        createdAt: 0,
        updatedAt: 0,
        isTitleEditedByUser: false,
        settings: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: owner, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

beforeAll(preloadEpicSurface);

beforeEach(() => {
  __resetChatOpenExpectationsForTests();
  resolveRequest.mockReset();
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  tabCommandCoordinator.resetReconciliationForTesting();
  __getOpenEpicRegistryForTests().disposeAll();
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER, userName: "Test", email: "test@example.com" },
      { userId: OWNER, username: "test" },
      [],
    );
  mountTestSelectionAuthority({
    hosts: [{ hostId: HOST, kind: "remote", teamOwned: false, route: "relay" }],
    readyComputers: [HOST],
    pool: "disabled",
  });
  recordNegotiatedHostMethods(HOST, ["agent.resolveReference"]);
  recordNegotiatedStreamMethodVersions(
    HOST,
    new Map([["chat.subscribe", { major: 1, minor: 49 }]]),
  );
});

afterEach(() => {
  cleanup();
  assistantTask.epicId = null;
  __resetChatOpenExpectationsForTests();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  getChatSessionRegistry().disposeAll();
  __setChatStreamClientFactoryForTests(null);
  __getOpenEpicRegistryForTests().disposeAll();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  tabCommandCoordinator.resetReconciliationForTesting();
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

export function listAs(
  handle: OpenEpicStoreHandle,
  publicId: string | null,
): void {
  act(() => {
    answerListWith(handle, [
      {
        ...listedRefRow({
          chatId: CHAT,
          ownerUserId: OWNER,
          publicId,
          title: TITLE,
        }),
        originHostId: HOST,
      },
    ]);
  });
}

export function showSpec(): void {
  act(() => {
    useEpicCanvasStore.getState().openTileInTab(
      TARGET,
      makeOpenableNodeRef({
        type: "spec",
        id: SPEC,
        instanceId: SPEC,
        name: "Other tile",
        hostId: HOST,
      }),
    );
  });
}

function readOwner(): string | null {
  return readChatTileSurfaceOwner({
    epicId: TASK,
    hostId: HOST,
    chatId: CHAT,
    instanceId: INSTANCE,
    ownerUserId: undefined,
  });
}

/** Every tile of the chat, by header. */
export function chatTiles(): Array<[string, string | undefined]> {
  return Object.entries(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    ([header, canvas]) =>
      Object.values(canvas?.tilesByInstanceId ?? {})
        .filter((ref) => ref?.id === CHAT)
        .map((ref): [string, string | undefined] => [header, ref?.instanceId]),
  );
}

/** From here the task is the person's assistant task, or no task is. */
export function makeAssistantTask(epicId: string | null): void {
  assistantTask.epicId = epicId;
}

/** The agent a lookup of the chat's public id names. */
export const PENDING_AGENT = referencedAgent({
  taskId: TASK,
  chatId: CHAT,
  publicId: AGENT_ID,
  ownerHostId: HOST,
  ownerUserId: OWNER,
  title: TITLE,
});

type TileState = "loaded" | "loading" | "reconnecting" | "unmounted";

/**
 * The app over the task, `TARGET` in front with the tiles `seed` puts in it,
 * once the task's stream has opened. A chat is loading until `state` says
 * otherwise.
 */
async function mountApp(state: TileState, seed: () => void) {
  const chatStreams: ChatStreamCallbacks[] = [];
  const taskStreams: string[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(
      servedTaskLanes((epicId) => taskStreams.push(epicId)).factories,
    ).createWorker(),
  );
  __setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
    if (chatId === CHAT) chatStreams.push(callbacks);
    queueMicrotask(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      if (chatId === CHAT && state !== "loading") {
        snapshot(callbacks, OWNER);
      }
    });
    return {
      sendAction() {},
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange() {},
      requestResnapshot() {},
      heldRecordsLine: () => null,
      close() {},
    };
  });
  openHeader(TARGET, TASK);
  seed();
  if (state === "unmounted") showSpec();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function ChipFromTask() {
    const handle = __getOpenEpicRegistryForTests().get(TASK);
    return handle === null
      ? null
      : createElement(
          EpicSessionContext,
          { value: handle },
          createElement(AgentReferenceChip, {
            agentId: AGENT_ID,
            display: "text",
          }),
        );
  }
  const app = (withChip: boolean) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(RunnerHostProvider, {
        runnerHost,
        children: createElement(
          TooltipProvider,
          null,
          createElement(
            TestRouterProvider,
            null,
            createElement(EpicSessionControllerBridge, null),
            createElement(TopLevelTabHost, null),
            withChip ? createElement(ChipFromTask, null) : null,
          ),
        ),
      }),
    );
  const view = render(app(false));
  // The tile subscribes its chat only once the task lists it.
  await waitFor(() => expect(taskStreams).toContain(TASK), { timeout: 5000 });
  await waitFor(() =>
    expect(screen.getAllByTestId("tile-canvas").length).toBeGreaterThan(0),
  );
  const handle = __getOpenEpicRegistryForTests().get(TASK);
  if (handle === null) throw new Error("no task session");
  return { app, view, handle, chatStreams };
}

/**
 * The chat's tile mounted live in `TARGET`, in the state asked for, then hidden:
 * behind a spec in the same pane, or in a header retained behind another. The
 * chip is rendered beside it. The host answers no lookup unless `answers`.
 */
export async function mountHiddenTile(input: {
  readonly state: TileState;
  readonly behind: "pane" | "header";
}) {
  const { app, view, handle, chatStreams } = await mountApp(input.state, tile);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: {
            ...chatProjection(CHAT, TITLE),
            userId: OWNER,
            hostId: HOST,
          },
        },
      },
    });
  });
  listAs(handle, AGENT_ID);
  if (input.state !== "unmounted")
    await waitFor(() => expect(chatStreams).toHaveLength(1));
  const stream = chatStreams[0];
  if (input.state === "loading" || input.state === "unmounted")
    expect(readOwner()).toBeNull();
  else await waitFor(() => expect(readOwner()).toBe(OWNER));
  if (input.behind === "pane") {
    showSpec();
    expect(selectedTargetInstance()).not.toBe(INSTANCE);
  } else act(() => openHeader(SOURCE, TASK));
  if (input.state === "reconnecting") {
    act(() => stream.onConnectionStatus("reconnecting", null, null, null));
    await waitFor(() => expect(readOwner()).toBeNull());
  }
  view.rerender(app(true));
  // The agent's chip, not another control that names the same chat (the
  // task's own row for it, on this branch).
  const chip = await waitFor(() => {
    const found = screen
      .getAllByRole("button", { name: TITLE })
      .find((element) => element.hasAttribute("data-agent-reference"));
    if (found === undefined) throw new Error("the agent's chip is not drawn");
    return found;
  });
  return { chip, handle, stream, chatStreams };
}

/**
 * The task as the assistant's screen, its bot's chat under a modal that shows
 * the worker's chat, still loading.
 */
export async function mountModalTile() {
  makeAssistantTask(TASK);
  const { handle, chatStreams } = await mountApp("loading", () => undefined);
  const worker = {
    ...chatProjection(CHAT, TITLE),
    userId: OWNER,
    hostId: HOST,
  };
  act(() => {
    handle.store.setState({
      chats: {
        allIds: [BOT, CHAT],
        byId: {
          [BOT]: {
            ...chatProjection(BOT, "Tracy"),
            chatKind: "bot",
            userId: OWNER,
            hostId: HOST,
          },
          [CHAT]: { ...worker, parentId: BOT, parentKind: "chat" },
        },
      },
    });
  });
  listAs(handle, AGENT_ID);
  act(() => {
    useEpicCanvasStore.getState().placeTileInModalFromSource(
      TARGET,
      makeOpenableNodeRef({
        type: "chat",
        instanceId: INSTANCE,
        id: CHAT,
        hostId: HOST,
        name: TITLE,
      }),
      "direct_ui",
      undefined,
    );
  });
  await waitFor(() => expect(chatStreams).toHaveLength(1));
  const instanceId = tileModalView(
    useEpicCanvasStore.getState().modalCanvasByTabId[TARGET],
  )?.tile.instanceId;
  if (instanceId === undefined) throw new Error("no modal is open");
  return { handle, stream: chatStreams[0], instanceId };
}

/** The stream opens and sends its current baseline, showing `owner`. */
export function sendBaseline(stream: ChatStreamCallbacks, owner: string): void {
  act(() => {
    stream.onConnectionStatus("open", null, null, null);
    snapshot(stream, owner);
  });
}

/** The tile's stream delivers its current baseline, showing `owner`. */
export async function baselineArrives(
  stream: ChatStreamCallbacks,
  owner: string,
): Promise<void> {
  sendBaseline(stream, owner);
  await waitFor(() => expect(readOwner()).toBe(owner));
}

export function expectNothingOpenedOrFiled(): void {
  expect(chatTiles()).toEqual([[TARGET, INSTANCE]]);
  expect(
    readChatOpenExpectation({ epicId: TASK, chatId: CHAT, hostId: HOST }),
  ).toBeNull();
}

/** Clicks the chip with the lookup unanswered, and waits for the tile to be selected. */
export async function clickToPendingTile(chip: HTMLElement): Promise<void> {
  resolveRequest.mockImplementation(() => new Promise(() => undefined));
  const lookupsAtSelection: number[] = [];
  const stop = useEpicCanvasStore.subscribe(() => {
    if (
      lookupsAtSelection.length === 0 &&
      selectedTargetInstance() === INSTANCE
    )
      lookupsAtSelection.push(resolveRequest.mock.calls.length);
  });
  onTestFinished(stop);
  fireEvent.click(chip);
  await waitFor(() => expect(selectedTargetInstance()).toBe(INSTANCE));
  expect(lookupsAtSelection).toEqual([0]);
}
