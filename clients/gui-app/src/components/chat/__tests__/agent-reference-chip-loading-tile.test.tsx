/**
 * A chip for an agent whose live tile is mounted in the visible header but has
 * no current baseline (loading or reconnecting) selects that tile at once, and
 * judges what it then shows against the agent the chip named.
 */
import * as Y from "yjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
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
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";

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
      BrowserSessionsProvider: (props: { readonly children: ReactNode }) => (
        <BrowserSessionsContext.Provider value={state}>
          {props.children}
        </BrowserSessionsContext.Provider>
      ),
      // One ambient stream here, so the per-host boundaries pass through.
      BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
        props.children,
      BrowserSessionsHostProvider: (props: {
        readonly children: ReactNode;
      }) => (
        <BrowserSessionsContext.Provider value={state}>
          {props.children}
        </BrowserSessionsContext.Provider>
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
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({
      hostClient: activeHostClient,
      directory: hostDirectory,
    }),
    useHostClient: () => activeHostClient,
    useHostDirectory: () => hostDirectory,
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useAuthService: () => ({
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
    }),
    useHostBinding: () => ({
      hostClient: activeHostClient,
      directory: hostDirectory,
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
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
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
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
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
import {
  readChatTileSurfaceOwner,
  readMountedChatTileBinding,
} from "@/lib/chats/chat-tile-surface-owner";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { fireEvent } from "@testing-library/react";
import { toast } from "sonner";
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

const HOST = "default-host";
const TASK = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const OWNER = "test-user";
const TARGET = "pending-target";
const SOURCE = "pending-source";
const CHAT = "pending-chat";
const INSTANCE = "pending-instance";
const TITLE = "Pending agent";
const OTHER_OWNER = "other-owner";
const SPEC = "pending-spec";
const MISMATCH = "This is a different agent than the one you selected";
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

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function snapshotMeta(epicId: string): SnapshotMetaEpic {
  const hostDoc = new Y.Doc();
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: `Epic ${epicId}`,
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "test-user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(hostDoc)),
  };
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

function tile(): void {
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

function selectedTargetInstance(): string | null {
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
        lastDeliveredRolesDigest: null,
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
    savedPick: HOST,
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

function listAs(handle: OpenEpicStoreHandle, publicId: string | null): void {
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

function showSpec(): void {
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
function chatTiles(): Array<[string, string | undefined]> {
  return Object.entries(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    ([header, canvas]) =>
      Object.values(canvas?.tilesByInstanceId ?? {})
        .filter((ref) => ref?.id === CHAT)
        .map((ref): [string, string | undefined] => [header, ref?.instanceId]),
  );
}

type TileState = "loaded" | "loading" | "reconnecting";

/**
 * The chat's tile mounted live in `TARGET`, in the state asked for, then hidden:
 * behind a spec in the same pane, or in a header retained behind another. The
 * chip is rendered beside it. The host answers no lookup unless `answers`.
 */
async function mountHiddenTile(input: {
  readonly state: TileState;
  readonly behind: "pane" | "header";
}) {
  const chatStreams: ChatStreamCallbacks[] = [];
  const taskStreams: string[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: (epicId, callbacks) => {
        taskStreams.push(epicId);
        queueMicrotask(() => {
          callbacks.onConnectionStatus("open", null, true, null);
          callbacks.onSnapshot(
            snapshotMeta(epicId),
            Y.encodeStateAsUpdate(new Y.Doc()),
          );
        });
        return {
          applyUpdate() {},
          awareness() {},
          applyArtifactRoomUpdate() {},
          artifactRoomAwareness() {},
          retryMigration() {},
          close() {},
        };
      },
      laneSelection: null,
    }).createWorker(),
  );
  __setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
    if (chatId === CHAT) chatStreams.push(callbacks);
    queueMicrotask(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      if (chatId === CHAT && input.state !== "loading") {
        snapshot(callbacks, OWNER);
      }
    });
    return {
      sendAction() {},
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange() {},
      requestResnapshot() {},
      close() {},
    };
  });
  openHeader(TARGET, TASK);
  tile();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function ChipFromTask() {
    const handle = __getOpenEpicRegistryForTests().get(TASK);
    return handle === null ? null : (
      <EpicSessionContext value={handle}>
        <AgentReferenceChip agentId={AGENT_ID} display="text" />
      </EpicSessionContext>
    );
  }
  const app = (withChip: boolean) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <TestRouterProvider>
            <EpicSessionControllerBridge />
            <TopLevelTabHost />
            {withChip ? <ChipFromTask /> : null}
          </TestRouterProvider>
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const view = render(app(false));
  // The tile subscribes its chat only once the task lists it.
  await waitFor(() => expect(taskStreams).toContain(TASK), { timeout: 5000 });
  await waitFor(() =>
    expect(screen.getAllByTestId("tile-canvas").length).toBeGreaterThan(0),
  );
  const handle = __getOpenEpicRegistryForTests().get(TASK);
  if (handle === null) throw new Error("no task session");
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
  await waitFor(() => expect(chatStreams).toHaveLength(1));
  const stream = chatStreams[0];
  if (input.state === "loading") expect(readOwner()).toBeNull();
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

/** The tile's stream delivers its current baseline, showing `owner`. */
async function baselineArrives(
  stream: ChatStreamCallbacks,
  owner: string,
): Promise<void> {
  act(() => {
    stream.onConnectionStatus("open", null, null, null);
    snapshot(stream, owner);
  });
  await waitFor(() => expect(readOwner()).toBe(owner));
}

function expectNothingOpenedOrFiled(): void {
  expect(chatTiles()).toEqual([[TARGET, INSTANCE]]);
  expect(
    readChatOpenExpectation({ epicId: TASK, chatId: CHAT, hostId: HOST }),
  ).toBeNull();
}

/** Clicks the chip with the lookup unanswered, and waits for the tile to be selected. */
async function clickToPendingTile(chip: HTMLElement): Promise<void> {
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

describe("a chip for an agent whose tile in the visible header has no current baseline", () => {
  it.each(["loading", "reconnecting"] as const)(
    "selects the %s tile at once, opening and filing nothing, and says nothing when the baseline matches",
    async (state) => {
      const toastError = vi.spyOn(toast, "error");
      const { chip, stream } = await mountHiddenTile({
        state,
        behind: "pane",
      });

      await clickToPendingTile(chip);
      expectNothingOpenedOrFiled();
      expect(screen.queryByText(MISMATCH)).toBeNull();

      await baselineArrives(stream, OWNER);

      expectNothingOpenedOrFiled();
      expect(screen.queryByText(MISMATCH)).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each(["loading", "reconnecting"] as const)(
    "says in the %s tile that it is a different agent when the baseline shows another owner",
    async (state) => {
      const { chip, stream } = await mountHiddenTile({
        state,
        behind: "pane",
      });
      await clickToPendingTile(chip);

      await baselineArrives(stream, OTHER_OWNER);

      expect(await screen.findByText(MISMATCH)).toBeDefined();
      expect(selectedTargetInstance()).toBe(INSTANCE);
      expectNothingOpenedOrFiled();
    },
  );

  it("says it is a different agent when the same owner's chat is now listed under another public id", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    listAs(handle, "9f9f9f9f-8888-4777-8666-555544443333");
    await baselineArrives(stream, OWNER);

    expect(await screen.findByText(MISMATCH)).toBeDefined();
    expectNothingOpenedOrFiled();
  });

  it("says it is a different agent when the public id changes after a matching baseline, on the tile still selected", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    await baselineArrives(stream, OWNER);
    expect(screen.queryByText(MISMATCH)).toBeNull();

    listAs(handle, "9f9f9f9f-8888-4777-8666-555544443333");

    expect(await screen.findByText(MISMATCH)).toBeDefined();
    expect(selectedTargetInstance()).toBe(INSTANCE);
    expectNothingOpenedOrFiled();
  });

  it("says nothing when the same owner's chat has no public id listed", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    listAs(handle, null);
    await baselineArrives(stream, OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
    expectNothingOpenedOrFiled();
  });

  it("drops the click once the person has moved to another tile: a later mismatch says nothing", async () => {
    const { chip, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);

    showSpec();
    act(tile);
    await baselineArrives(stream, OTHER_OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});

describe("what a chip's selection of a pending tile leaves to the tile", () => {
  function targetText(): string {
    const surface = document.querySelector(
      `[data-testid="top-level-surface-epic-${TARGET}"]`,
    );
    if (surface === null) throw new Error("the header is not mounted");
    return surface.textContent;
  }

  it("shows a reconnecting tile's body and titles as selecting its pane tab does", async () => {
    const { chip } = await mountHiddenTile({
      state: "reconnecting",
      behind: "pane",
    });
    act(tile);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    const selectedByHand = targetText();
    expect(selectedByHand).toContain(TITLE);
    showSpec();

    await clickToPendingTile(chip);

    expect(targetText()).toBe(selectedByHand);
  });

  it("says nothing when the selected tile was closed and its instance id opened again before a mismatching baseline", async () => {
    const { chip, chatStreams } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TARGET];
    if (canvas?.root?.kind !== "pane") throw new Error("target pane missing");
    const paneId = canvas.root.id;

    act(() => {
      useEpicCanvasStore.getState().closeCanvasTab(TARGET, paneId, INSTANCE);
    });
    expect(chatTiles()).toEqual([]);
    act(tile);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    const stream = chatStreams.at(-1);
    if (stream === undefined) throw new Error("the new tile has no stream");
    await baselineArrives(stream, OTHER_OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});

describe("a chip's check after the task's session handle is replaced", () => {
  /** A loaded session of the task that lists the chat as the outgoing one does. */
  function successorSession(): OpenEpicStoreHandle {
    const successor = openStoreForTest({
      epicId: TASK,
      userId: OWNER,
      factories: {
        streamClientFactory: (epicId, callbacks) => {
          queueMicrotask(() => {
            callbacks.onConnectionStatus("open", null, true, null);
            callbacks.onSnapshot(
              snapshotMeta(epicId),
              Y.encodeStateAsUpdate(new Y.Doc()),
            );
          });
          return {
            applyUpdate() {},
            awareness() {},
            applyArtifactRoomUpdate() {},
            artifactRoomAwareness() {},
            retryMigration() {},
            close() {},
          };
        },
        laneSelection: null,
      },
      writeCommand: null,
    });
    handleHostIds.set(successor, HOST);
    return successor;
  }

  it("says nothing when a mismatching baseline arrives after the task's handle was replaced under the same tile", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    const binding = readMountedChatTileBinding(INSTANCE);
    expect(binding).not.toBeNull();
    const successor = successorSession();
    await waitFor(() =>
      expect(successor.store.getState().snapshotLoaded).toBe(true),
    );
    act(() => {
      successor.store.setState({ chats: handle.store.getState().chats });
    });
    listAs(successor, AGENT_ID);

    act(() => {
      expect(
        __getOpenEpicRegistryForTests().replaceMounted(
          TASK,
          handle,
          successor,
          {
            hostStamp: null,
            ownerIdentityKey: null,
            editsTransferredToReplacement: false,
          },
        ),
      ).toBe(true);
    });
    expect(__getOpenEpicRegistryForTests().peek(TASK)).toBe(successor);
    expect(readMountedChatTileBinding(INSTANCE)).toBe(binding);
    await baselineArrives(stream, OTHER_OWNER);

    expect(readMountedChatTileBinding(INSTANCE)).toBe(binding);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});

describe("a chip for an agent whose tile with no current baseline sits in a retained header", () => {
  it.each(["loading", "reconnecting"] as const)(
    "opens a copy in the current tab that joins the %s session and reports a later mismatch on the copy",
    async (state) => {
      const toastError = vi.spyOn(toast, "error");
      const { chip, stream, chatStreams } = await mountHiddenTile({
        state,
        behind: "header",
      });
      const session = getChatSessionRegistry().peek(TASK, CHAT, HOST);
      expect(session).not.toBeNull();

      fireEvent.click(chip);

      await waitFor(() => expect(chatTiles()).toHaveLength(2));
      expect(chatTiles()).toContainEqual([TARGET, INSTANCE]);
      const copy = chatTiles().find(([header]) => header === SOURCE)?.[1];
      if (copy === undefined) throw new Error("no copy in the current tab");
      await waitFor(() =>
        expect(readMountedChatTileBinding(copy)?.handle).toBe(session),
      );
      expect(chatStreams).toHaveLength(1);
      expect(useEpicCanvasStore.getState().activeTabId).toBe(SOURCE);
      expect(screen.queryByText(MISMATCH)).toBeNull();

      await baselineArrives(stream, OTHER_OWNER);

      const notice = await screen.findByText(MISMATCH);
      expect(resolveHostedTileOwnership(notice)?.instanceId).toBe(copy);
      expect(chatTiles()).toHaveLength(2);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});
