/**
 * An agent reference in markdown, drawn through the real path (`TextSegment`
 * -> the reference plugin -> `AgentReferenceChip`, and `LocatedAgentReferenceChip`
 * for a complete id the list does not hold) over a real open-epic store, with
 * only the host's `agent.resolveReference` answers and the tile opener
 * supplied. What a chip draws follows the G/L boundary of the resolver; what a
 * click does follows the re-check with the host.
 */
import {
  mountCopySurface,
  mountLiveSurface,
  type MountedLiveSurface,
} from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import {
  StrictMode,
  startTransition,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type ChatOpenExpectation,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  AGENT_ID,
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  askedParams,
  askedTexts,
  chatProjection,
  createReferenceHost,
  disposeOpenEpicListings,
  answerListWith,
  artifactProjection,
  listedRefRow,
  latestOpenEpicListing,
  openEpicListing,
  referencedAgent,
  resolveCalls,
  signedInViewerId,
  streamedChatRecord,
  type ReferenceAnswer,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  BOT_ID,
  holdThreads,
  threadSummary,
} from "@/components/chat/__tests__/thread-reference-chip-support";
import { TextSegment } from "@/components/chat/segments/text-segment";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __resetChatOpenExpectationsForTests,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  installChatOpenExpectation,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { useCloseRefusedAddressOpen } from "@/components/chat/use-close-refused-address-open";
import {
  ChatServingWitnessContext,
  useChatServingHostId,
  useTakeServingHandoff,
} from "@/lib/chats/chat-serving-witness";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import * as chatServingWitness from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { AgentRolesEnabledContext } from "@/hooks/runner/use-runner-feature-settings-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import {
  makeOpenableNodeRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const PUBLIC_A = AGENT_ID;
const CHAT_A_ID = "b1c2d3e4-1111-4222-8333-444455556666";
const CHAT_B_ID = "c7d8e9f0-aaaa-4bbb-8ccc-ddddeeeeffff";
const CHAT_C_ID = "d3e4f5a6-1111-4222-8333-444455556666";
const CLAIM_SUFFIX = "-aaaa-4bbb-8ccc-ddddeeeeffff";
const NOTHING_ID = "9f9f9f9f-8888-4777-8666-555544443333";

const mocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  // The same host, recording the signal each request was handed.
  const requestWithSignal = vi.fn<
    (
      method: string,
      params: unknown,
      signal: AbortSignal | undefined,
    ) => Promise<unknown>
  >((method, params) => request(method, params));
  return {
    request,
    requestWithSignal,
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal,
    },
    openTile: vi.fn<(intent: unknown, source: unknown) => void>(),
    // The attach attempt a click runs on the serving peer when its line is
    // not known yet: a test makes it record the peer's handshake and end.
    settleAttempt:
      vi.fn<
        (
          hostId: string,
          signal: AbortSignal,
        ) => Promise<"settled" | "not-shared">
      >(),
    navigateToTabIntent:
      vi.fn<(navigate: unknown, intent: unknown, source: unknown) => void>(),
    readiness: { ready: true, listeners: new Set<() => void>() },
    agentRoles: { enabled: true, listeners: new Set<() => void>() },
    drawLegacyAgent: false,
    freezeDrawnClaim: false,
    roleClaims: {
      current: {},
    },
  };
});

/**
 * Where an open goes. `real`: through the app's own tile navigation and the
 * canvas store's placement. `double`: a stand-in that places the node as a
 * tile, focusing the chat's tile where one is open already. `aside`: the
 * same, but a chat already open is placed again in a tab of its own.
 * `nowhere`: an open that places nothing.
 */
const navigation = vi.hoisted(
  (): {
    mode: "real" | "double" | "aside" | "nowhere";
    /** Runs inside the real executor's navigation, immediately before it prepares the open. */
    beforeOpen: (() => void) | null;
    /** Runs inside the real executor's navigation, right after the open placed. */
    afterOpen: ((placement: TilePlacement) => void) | null;
  } => ({
    mode: "double",
    beforeOpen: null,
    afterOpen: null,
  }),
);

// The open chat's own host as the directory lists it, whether the build has a
// pool, and the witness the click asks: nothing is asked about a chat's serving
// peer unless all three are set.
const serving = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    openRefHostId: string | null;
    pool: boolean;
    witness: PoolChatServingWitness | null;
    readonly directoryListeners: Set<() => void>;
  } => ({
    entry: null,
    openRefHostId: null,
    pool: false,
    witness: null,
    directoryListeners: new Set(),
  }),
);

function setHostReady(ready: boolean): void {
  mocks.readiness.ready = ready;
  for (const listener of mocks.readiness.listeners) listener();
}

function setAgentRolesEnabled(enabled: boolean): void {
  mocks.agentRoles.enabled = enabled;
  for (const listener of mocks.agentRoles.listeners) listener();
}

function subscribeAgentRoles(listener: () => void): () => void {
  mocks.agentRoles.listeners.add(listener);
  return () => {
    mocks.agentRoles.listeners.delete(listener);
  };
}

// The directory entry a tile's serving reader sees for the chat's host: the
// one the click's own directory holds.
vi.mock("@/hooks/host/use-host-directory-entry", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHostDirectoryEntry: (hostId: string | null): HostDirectoryEntry | null =>
      useSyncExternalStore(
        (listener: () => void) => {
          serving.directoryListeners.add(listener);
          return () => {
            serving.directoryListeners.delete(listener);
          };
        },
        () => (hostId === "host-test" ? serving.entry : null),
      ),
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => mocks.client,
  useHostBinding: () =>
    serving.entry === null
      ? null
      : {
          directory: {
            hasConcludedDiscovery: () => false,
            hasFailedDiscovery: () => false,
            findById: (hostId: string) =>
              hostId === "host-test" ? serving.entry : null,
            onChange: (listener: () => void) => {
              serving.directoryListeners.add(listener);
              return {
                dispose: () => {
                  serving.directoryListeners.delete(listener);
                },
              };
            },
          },
        },
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { poolEntry } =
      await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        serving.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.readProcessHostRpcTierPlan(),
    };
  },
);

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useSharedSessionAttempt: () => mocks.settleAttempt,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => mocks.client,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useReactiveHostReadiness: () => {
      const isReady = useSyncExternalStore(
        (listener) => {
          mocks.readiness.listeners.add(listener);
          return () => {
            mocks.readiness.listeners.delete(listener);
          };
        },
        () => mocks.readiness.ready,
      );
      return {
        hostId: "host-test",
        isReady,
        hasRpcEndpoint: true,
        canExecute: isReady,
        requestContextUserId: "user-test",
      };
    },
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/epics" } } }),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: mocks.navigateToTabIntent,
}));

vi.mock(
  "@/components/chat/agent-reference-resolution",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/agent-reference-resolution")
      >();
    return {
      ...actual,
      resolveAgentReference: (
        input: Parameters<typeof actual.resolveAgentReference>[0],
      ) => {
        if (!mocks.drawLegacyAgent) return actual.resolveAgentReference(input);
        const legacy = actual.resolveLegacyAgentReference(input);
        return legacy === null
          ? { kind: "none" }
          : { ...legacy, kind: "legacy" };
      },
    };
  },
);

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicAgentRoleClaimsByAgentId: () => {
      const claims = actual.useEpicAgentRoleClaimsByAgentId();
      return mocks.freezeDrawnClaim ? mocks.roleClaims.current : claims;
    },
  };
});

vi.mock("@/hooks/epic/use-epic-tile-navigation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-tile-navigation")
    >();
  return {
    useEpicTileNavigation: (): EpicTileNavigation => {
      const real = actual.useEpicTileNavigation();
      return {
        openTile: (intent, provenance) => {
          mocks.openTile(intent, provenance);
          return navigation.mode === "real"
            ? real.openTile(intent, provenance)
            : null;
        },
        openTileReportingPlacement: (intent, provenance) => {
          mocks.openTile(intent, provenance);
          if (navigation.mode === "real") {
            navigation.beforeOpen?.();
            const opened = real.openTileReportingPlacement(intent, provenance);
            navigation.afterOpen?.(opened.placement);
            return opened;
          }
          return {
            target: null,
            placement:
              navigation.mode === "nowhere"
                ? { kind: "not-placed" }
                : placeOpenedTile(intent, navigation.mode === "double"),
          };
        },
      };
    },
  };
});

vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: (args: { readonly nodeId: string }) => () => ({
    id: args.nodeId,
    type: "chat",
    hostId: serving.openRefHostId ?? HOST_ID,
  }),
}));

const { reference, answerReference } = createReferenceHost(mocks.request);
const toastError = vi.spyOn(toast, "error");
let queryClient: QueryClient;

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const agentRolesEnabled = useSyncExternalStore(
    subscribeAgentRoles,
    () => mocks.agentRoles.enabled,
  );
  return (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AgentRolesEnabledContext value={agentRolesEnabled}>
          <ChatServingWitnessContext.Provider value={serving.witness}>
            <TooltipProvider>{props.children}</TooltipProvider>
          </ChatServingWitnessContext.Provider>
        </AgentRolesEnabledContext>
      </QueryClientProvider>
    </StrictMode>
  );
}

function messageIn(handle: OpenEpicStoreHandle, markdown: string): ReactNode {
  // The role claims the test names are the store's, which the chip's draw and
  // the legacy lookup at the click both read.
  handle.store.setState({
    agentRoles: { byAgentId: mocks.roleClaims.current },
  });
  return (
    <EpicSessionContext value={handle}>
      <TextSegment
        findUnitId={null}
        markdown={markdown}
        isStreaming={false}
        nextStepActions={null}
      />
    </EpicSessionContext>
  );
}

function renderMarkdown(
  handle: OpenEpicStoreHandle,
  markdown: string,
): RenderResult {
  return render(messageIn(handle, markdown), { wrapper: Providers });
}

/** The list states these public ids and no others, as a snapshot does. */
function statePublicIds(
  handle: OpenEpicStoreHandle,
  rows: ReadonlyArray<{ readonly chatId: string; readonly publicId: string }>,
): void {
  answerListWith(
    handle,
    rows.map((row) =>
      listedRefRow({
        ...row,
        ownerUserId: OWNER_KEY,
        title: handle.store.getState().chats.byId[row.chatId].title,
      }),
    ),
  );
}

/** The task ids each `epic.getTaskContexts` request asked about. */
function askedTaskIds(request: typeof mocks.request): ReadonlyArray<string> {
  return request.mock.calls
    .filter(([method]) => method === "epic.getTaskContexts")
    .flatMap(([, params]) => {
      const { taskIds } = params as { readonly taskIds: readonly string[] };
      return taskIds;
    });
}

function roleClaim(claimId: string, agentId: string): RoleClaim {
  return {
    claimId,
    agentId,
    userId: "user-1",
    role: "reviewer",
    scope: "the change",
    claimedAt: 1_700_000_000_000,
  };
}

function addressOf(chatId: string) {
  return { epicId: OPEN_TASK_ID, chatId, hostId: HOST_ID };
}

const CHAT_A = chatProjection(CHAT_A_ID, "Fix the build");

/** The browser dispatches `auxclick`, and no `click`, for every button but the primary. */
function auxclick(element: Element, button: number): void {
  fireEvent(
    element,
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button }),
  );
}

function onlyChip(container: HTMLElement): HTMLElement {
  const chip = container.querySelector("button");
  if (chip === null) throw new Error("the text drew no chip");
  return chip;
}

async function chipOfChatA(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Fix the build" });
}

const SERVED_CHAT = {
  hostId: HOST_ID,
  epicId: OPEN_TASK_ID,
  chatId: CHAT_A_ID,
} as const;

/** The tile instance the `call`th open placed on the canvas. */
function placedInstanceOf(call: number): string {
  const intent = mocks.openTile.mock.calls[call]?.[0];
  if (
    typeof intent === "object" &&
    intent !== null &&
    "node" in intent &&
    typeof intent.node === "object" &&
    intent.node !== null &&
    "instanceId" in intent.node &&
    typeof intent.node.instanceId === "string"
  ) {
    return intent.node.instanceId;
  }
  throw new Error("the open placed no tile");
}

/** The instances of chat `chatId` that tiles on the canvas hold. */
function chatInstancesOnCanvas(chatId: string): string[] {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
        ref !== undefined && ref.id === chatId ? [ref.instanceId] : [],
      ),
  );
}

/**
 * What the tile navigation does with an open, as a stand-in: places the
 * opened chat as a tile on the canvas, unless `dedupe` and that chat's tile
 * is already open (the navigation focuses that one instead). Without `dedupe`
 * the tile goes to a tab of its own.
 */
function placeOpenedTile(intent: unknown, dedupe: boolean): TilePlacement {
  if (
    typeof intent !== "object" ||
    intent === null ||
    !("node" in intent) ||
    typeof intent.node !== "object" ||
    intent.node === null ||
    !("id" in intent.node) ||
    typeof intent.node.id !== "string" ||
    !("instanceId" in intent.node) ||
    typeof intent.node.instanceId !== "string" ||
    !("hostId" in intent.node) ||
    typeof intent.node.hostId !== "string"
  ) {
    return { kind: "not-placed" };
  }
  const { id, instanceId, hostId } = intent.node;
  const canvas = useEpicCanvasStore.getState();
  const open = chatInstancesOnCanvas(id);
  if (dedupe && open.length > 0) {
    return { kind: "focused-existing", instanceId: open[0] };
  }
  // A tile of a chat already open in a tab is focused by the canvas, never
  // added again: an open to the side goes to another tab.
  const tabId = dedupe ? "tab-open" : `tab-${instanceId}`;
  if (canvas.canvasByTabId[tabId] === undefined) {
    canvas.openEpicTabWithId(tabId, OPEN_TASK_ID, "Task");
  }
  useEpicCanvasStore.getState().openTileInTab(
    tabId,
    makeOpenableNodeRef({
      id,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId,
    }),
  );
  return { kind: "created", instanceId };
}

/**
 * The first reads a tile instance of the opened chat makes of its serving
 * state, as the chat tile makes them: the hosts it would dial, in order, then
 * the take of the state a click parked for that instance.
 */
function mountServingReader(instanceId: string): {
  readonly hosts: ReadonlyArray<string>;
  readonly unmount: () => void;
} {
  const hosts: string[] = [];
  function Reader(): ReactNode {
    const hostId = useChatServingHostId(SERVED_CHAT);
    useTakeServingHandoff(instanceId);
    useEffect(() => {
      hosts.push(hostId);
    });
    return null;
  }
  const view = render(
    <EpicSessionContext value={latestOpenEpicListing()}>
      <Reader />
    </EpicSessionContext>,
    { wrapper: Providers },
  );
  return { hosts, unmount: view.unmount };
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.readiness.ready = true;
  mocks.agentRoles.enabled = true;
  mocks.roleClaims.current = {};
  mocks.freezeDrawnClaim = false;
  mocks.drawLegacyAgent = false;
  mocks.settleAttempt.mockReset();
  // Unless a test says otherwise, the attempt reaches a peer at the line.
  mocks.settleAttempt.mockImplementation((hostId) => {
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, hostId);
    return Promise.resolve("settled");
  });
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  answerReference("none", {});
  toastError.mockClear();
  navigation.mode = "real";
  navigation.beforeOpen = null;
  navigation.afterOpen = null;
  useSettingsStore.setState({ tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS });
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  __resetChatOpenExpectationsForTests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  serving.witness?.dispose();
  serving.witness = null;
  serving.entry = null;
  serving.openRefHostId = null;
  serving.pool = false;
  disposeOpenEpicListings();
  vi.clearAllMocks();
  mocks.request.mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});

describe("a listed chat named by its public id", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  it("is a chip drawn with no request, and a click re-checks with the open task and the text as written before it opens", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    const { container } = renderMarkdown(
      listedByPublicId(),
      `Ask ${PUBLIC_A} now.`,
    );

    const chip = await chipOfChatA();
    expect(container.textContent).toBe("Ask Fix the build now.");
    expect(mocks.request).not.toHaveBeenCalled();

    fireEvent.click(chip);

    expect(mocks.openTile).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(askedParams(mocks.request)).toEqual([
      { taskId: OPEN_TASK_ID, text: PUBLIC_A },
    ]);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
      target: { epicId: OPEN_TASK_ID },
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      askedText: PUBLIC_A,
    });
  });

  it("re-checks before focusing a chat whose tile is already open, and files no expectation", async () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      "tab-open",
      makeOpenableNodeRef({
        id: CHAT_A_ID,
        instanceId: "inst-open",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    mountTileSurface("inst-open", OWNER_KEY, undefined);
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(resolveCalls(mocks.request)).toBe(1);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });
});

/** The record of the chat the host is converting from a terminal agent. */
function convertingRecord(): ChatRecordSummaryV17 {
  return {
    chatId: CHAT_A_ID,
    ownerUserId: OWNER_KEY,
    originHostId: HOST_ID,
    title: "Fix the build",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: true,
  };
}

/** The tile `instanceId`'s body is mounted live, showing `shownOwnerUserId`. */
function mountTileSurface(
  instanceId: string,
  shownOwnerUserId: string,
  ownerTag: string | undefined,
) {
  return mountLiveSurface({
    epicId: OPEN_TASK_ID,
    chatId: CHAT_A_ID,
    hostId: HOST_ID,
    instanceId,
    ownerTag,
    shownOwnerUserId,
    viewerUserId: "user-test",
  });
}

/** The open task's tab holds the chat's tile, tagged with `owner` (untagged for `null`). */
function holdChatTile(owner: string | null): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  const node = makeOpenableNodeRef({
    id: CHAT_A_ID,
    instanceId: "inst-held",
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
  store.openTileInTab(
    "tab-open",
    owner === null ? node : { ...node, ownerUserId: owner },
  );
  if (owner === null || owner === OWNER_KEY) {
    mountTileSurface("inst-held", OWNER_KEY, owner ?? undefined);
  }
}

const BLOCKED_WITH_CLOSE_HINT =
  "A different agent with the same ID is already open in this task. Close it to open this one.";

/** Closes `instanceId` in `tabId` as closing its tab does. */
function closeChatTab(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  act(() => {
    useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
  });
}

describe("a click with the open's tab holding a tile at the chip's address", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  function answerAsTheListedAgent(): void {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
  }

  it("is not checked when the held tile is tagged with another owner than the re-check names: nothing is focused or placed, and no expectation is filed", async () => {
    holdChatTile("owner-key-other");
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
    });
    expect(resolveCalls(mocks.request)).toBe(1);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("names the other agent's open tile as the reason, and the same chip opens once that tile is closed", async () => {
    holdChatTile("owner-key-other");
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();

    fireEvent.click(chip);
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(toastError.mock.calls[0]?.[0]).toBe(BLOCKED_WITH_CLOSE_HINT);
    expect(mocks.openTile).not.toHaveBeenCalled();

    closeChatTab("tab-open", "inst-held");
    toastError.mockClear();
    fireEvent.click(chip);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).not.toContain("inst-held");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says nothing for an open the canvas turned into nothing placed, discarding the expectation it filed", async () => {
    navigation.mode = "nowhere";
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("stays silent for a chat the task's open session now lists converting: the navigation refuses it before the canvas", async () => {
    navigation.mode = "real";
    answerAsTheListedAgent();
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    // The registry's own open session of the task lists the chat converting.
    newEmptyEpicSession(OPEN_TASK_ID, HOST_ID)
      .store.getState()
      .applyChatRecords([convertingRecord()], null);
    onTestFinished(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });

    fireEvent.click(chip);

    // The open and any notice of it are one synchronous step, so the click is
    // decided once the open is seen.
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    ["tagged with the owner the re-check names", OWNER_KEY],
    ["untagged", null],
  ])(
    "focuses the held tile as it always did when it is %s: no expectation, no notice",
    async (_name, tag) => {
      holdChatTile(tag);
      answerAsTheListedAgent();
      renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("an open that states no expectation of its own, with an expectation held at the address", () => {
  const OWNER_B = "owner-key-b";
  const PUBLIC_B = "7c6b5a49-3827-4160-9f5e-4d3c2b1a0f9e";
  const PUBLIC_OTHER = "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9";
  const AGENT_A: ChatOpenExpectation = {
    ownerUserId: OWNER_KEY,
    publicId: PUBLIC_A,
  };
  const AGENT_B: ChatOpenExpectation = {
    ownerUserId: OWNER_B,
    publicId: PUBLIC_B,
  };
  /** A held expectation the click's agent (B) contradicts. */
  const CONTRADICTED = [
    { name: "another owner's", held: AGENT_A },
    {
      name: "the same owner's, for another public id",
      held: { ownerUserId: OWNER_B, publicId: PUBLIC_OTHER },
    },
  ] as const;
  /** A held expectation the click's agent (B) agrees with. */
  const AGREED = [
    { name: "the same owner and public id", held: AGENT_B },
    {
      name: "the same owner, with no public id",
      held: { ownerUserId: OWNER_B, publicId: null },
    },
    {
      name: "the same owner and public id in another letter case",
      held: { ownerUserId: OWNER_B, publicId: PUBLIC_B.toUpperCase() },
    },
  ] as const;

  /** The task's list and its record of the chat name only B under the chat's storage id. */
  function listedAsB(): OpenEpicStoreHandle {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: OWNER_B }],
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_B,
        publicId: PUBLIC_B,
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  /** `held` is filed at the chat's address and a peer has checked it. */
  function holdChecked(held: ChatOpenExpectation): ChatOpenExpectationEntry {
    installChatOpenExpectation(
      addressOf(CHAT_A_ID),
      held,
      held.publicId ?? CHAT_A_ID,
    );
    const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (filed === null) throw new Error("the expectation was not filed");
    markChatOpenExpectationChecked(addressOf(CHAT_A_ID), filed.token);
    const checked = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (checked?.checked !== true) throw new Error("the entry is not checked");
    return checked;
  }

  function tileOf(
    chatId: string,
    instanceId: string,
    owner: string | null,
  ): EpicCanvasTileRef {
    const node = makeOpenableNodeRef({
      id: chatId,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId: HOST_ID,
    });
    return owner === null ? node : { ...node, ownerUserId: owner };
  }

  /** The app's own tile navigation, under the default placement settings. */
  function openThroughTheCanvas(): void {
    const previous = useSettingsStore.getState().tilePlacement;
    useSettingsStore.setState({
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    });
    onTestFinished(() => {
      useSettingsStore.setState({ tilePlacement: previous });
    });
    navigation.mode = "real";
  }

  /** The first header tab holds A's tile of the chat; the second, the active one, is empty. */
  function seedTabOneHoldingA(): void {
    openThroughTheCanvas();
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-first", OPEN_TASK_ID, "Task");
    store.openTileInTab("tab-first", tileOf(CHAT_A_ID, "inst-a", null));
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  }

  /**
   * `held` is filed and checked over the tile `instanceId`, whose body shows
   * the owner the entry names and is on screen before the filing, which admits it.
   */
  function holdCheckedOverTile(
    instanceId: string,
    held: ChatOpenExpectation,
  ): ChatOpenExpectationEntry {
    mountTileSurface(instanceId, held.ownerUserId, undefined);
    return holdChecked(held);
  }

  /** The active header tab holds B's tile of the chat, and another chat's tile focused over it. */
  function seedBTileUnderAnotherTile(): void {
    openThroughTheCanvas();
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    store.openTileInTab("tab-open", tileOf(CHAT_A_ID, "inst-b", null));
    store.openTileInTab("tab-open", tileOf(CHAT_B_ID, "inst-other", null));
  }

  interface CanvasSnapshot {
    readonly activeTabId: string | null;
    readonly canvasByTabId: Readonly<
      Record<string, EpicCanvasState | undefined>
    >;
  }

  /** Every tab's canvas and the active tab: nothing placed, closed or focused leaves it equal. */
  function canvasNow(): CanvasSnapshot {
    const state = useEpicCanvasStore.getState();
    return {
      activeTabId: state.activeTabId,
      canvasByTabId: state.canvasByTabId,
    };
  }

  function tilesOf(tabId: string): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
  }

  /** The tile on show in the one pane `tabId` holds. */
  function activeTileOf(tabId: string): string | null {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) return null;
    const panes = collectPanes(canvas.root);
    return panes.length === 1 ? panes[0].activeTabId : null;
  }

  function expectNotChecked(
    before: CanvasSnapshot,
    held: ChatOpenExpectationEntry,
  ): void {
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      "A different agent with the same ID is already open in this task. Close it to open this one.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(canvasNow()).toEqual(before);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
  }

  describe("on the offline legacy path, clicking B's list chip in an empty second header tab", () => {
    async function clickBOffline(held: ChatOpenExpectation) {
      seedTabOneHoldingA();
      renderMarkdown(listedAsB(), `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      // Filed after the chip drew: the click reads what is held then.
      const entry = holdCheckedOverTile("inst-a", held);
      act(() => setHostReady(false));
      const before = canvasNow();
      fireEvent.click(chip);
      return { before, entry };
    }

    it.each(CONTRADICTED)(
      "opens nothing when $name expectation is held and checked: no tile, the entry and its token as they were, and the notice said once",
      async ({ held }) => {
        const { before, entry } = await clickBOffline(held);

        expectNotChecked(before, entry);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-a"]);
        expect(tilesOf("tab-open")).toEqual([]);
        expect(entry.checked).toBe(true);
      },
    );

    it.each(AGREED)(
      "still joins the expectation held at the address when it names $name: the tile is placed in the empty tab and the entry is untouched",
      async ({ held }) => {
        const { entry } = await clickBOffline(held);

        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(2);
        expect(tilesOf("tab-open")).toHaveLength(1);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
        expect(toastError).not.toHaveBeenCalled();
      },
    );
  });

  describe("on the reuse of B's tile already open in the target tab", () => {
    function answerAsB(): void {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_B,
          publicId: PUBLIC_B,
        }),
        {},
      );
    }

    async function clickB(held: ChatOpenExpectation) {
      seedBTileUnderAnotherTile();
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const entry = holdCheckedOverTile("inst-b", held);
      const before = canvasNow();
      fireEvent.click(chip);
      return { before, entry };
    }

    it.each(CONTRADICTED)(
      "does not focus it when $name expectation is held: the active tile is unchanged, the entry is untouched, and the notice is said once",
      async ({ held }) => {
        const { before, entry } = await clickB(held);

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(
            "A different agent with the same ID is already open in this task. Close it to open this one.",
          );
        });
        expectNotChecked(before, entry);
        expect(tilesOf("tab-open")).toEqual(["inst-b", "inst-other"]);
      },
    );

    it.each(AGREED)(
      "still focuses it when the expectation held names $name: nothing is placed, and the entry is untouched",
      async ({ held }) => {
        const { before, entry } = await clickB(held);

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        await waitFor(() => {
          expect(activeTileOf("tab-open")).toBe("inst-b");
        });
        expect(canvasNow()).not.toEqual(before);
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-b"]);
        expect(tilesOf("tab-open")).toEqual(["inst-b", "inst-other"]);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("names the other agent as the reason when the same owner's check is for another public id, and the same chip opens once that tile is closed", async () => {
      const { entry } = await clickB(CONTRADICTED[1].held);
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(toastError.mock.calls[0]?.[0]).toBe(BLOCKED_WITH_CLOSE_HINT);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(entry);
      expect(mocks.openTile).not.toHaveBeenCalled();

      closeChatTab("tab-open", "inst-b");
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      toastError.mockClear();
      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);
      expect(chatInstancesOnCanvas(CHAT_A_ID)).not.toContain("inst-b");
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
        expected: AGENT_B,
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    it("refuses B's confirmed answer when the tile at the address is a mounted copy of A: nothing is focused and the tile stays A's", async () => {
      seedBTileUnderAnotherTile();
      mountCopySurface({
        epicId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        hostId: HOST_ID,
        instanceId: "inst-b",
        ownerTag: undefined,
        ref: {
          id: `published-chat:${OPEN_TASK_ID}:${OWNER_KEY}:${CHAT_A_ID}`,
          instanceId: "inst-b",
          type: "published-chat",
          name: "Fix the build",
          hostId: HOST_ID,
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          ownerHostId: HOST_ID,
        },
      });
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const before = canvasNow();

      fireEvent.click(chip);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("focuses a mounted live B when the answer and list name B, with no expectation filed", async () => {
      seedBTileUnderAnotherTile();
      mountTileSurface("inst-b", OWNER_B, undefined);
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      expect(activeTileOf("tab-open")).toBe("inst-other");

      fireEvent.click(chip);

      await waitFor(() => {
        expect(activeTileOf("tab-open")).toBe("inst-b");
      });
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-b"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("does not reuse an ordinary tile when the public id changes during the re-check", async () => {
      seedBTileUnderAnotherTile();
      answerAsB();
      const handle = listedAsB();
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      const pending = holdReCheck();
      const before = canvasNow();
      fireEvent.click(chip);

      act(() =>
        answerListWith(handle, [
          listedRefRow({
            chatId: CHAT_A_ID,
            ownerUserId: OWNER_B,
            publicId: PUBLIC_OTHER,
            title: "Fix the build",
          }),
        ]),
      );
      await pending.releaseAndSettle();

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "No agent you can open matches this reference.",
        ),
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
    });

    it("reads the held expectation when it opens, not when the click began: one filed while the re-check was in flight refuses the focus", async () => {
      seedBTileUnderAnotherTile();
      answerAsB();
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);
      const reCheck = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
      });
      // Nothing was held when the click began.
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      const entry = holdCheckedOverTile("inst-b", AGENT_A);
      const before = canvasNow();

      await reCheck.releaseAndSettle();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expectNotChecked(before, entry);
    });
  });

  describe("with a tile tagged with another owner open in another header tab of the task", () => {
    /** The active header tab is empty; the task's other tab holds A's tile, tagged with A's owner. */
    function seedForeignTileInAnotherTab(): void {
      openThroughTheCanvas();
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-second", OPEN_TASK_ID, "Task");
      store.openTileInTab("tab-second", tileOf(CHAT_A_ID, "inst-a", OWNER_KEY));
      store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    }

    function expectRefusedBesideA(before: CanvasSnapshot): void {
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(canvasNow()).toEqual(before);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-a"]);
      expect(tilesOf("tab-open")).toEqual([]);
    }

    it("opens nothing on the offline legacy path: no tile, no entry filed, nothing focused, and the notice said once", async () => {
      seedForeignTileInAnotherTab();
      renderMarkdown(listedAsB(), `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      act(() => setHostReady(false));
      const before = canvasNow();

      fireEvent.click(chip);

      expectRefusedBesideA(before);
    });

    it("opens nothing for a chip the host answered: no tile, no entry filed, nothing focused, and the notice said once", async () => {
      seedForeignTileInAnotherTab();
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_B,
          publicId: PUBLIC_B,
        }),
        {},
      );
      renderMarkdown(listedAsB(), `Ask ${PUBLIC_B} now.`);
      const chip = await chipOfChatA();
      const before = canvasNow();

      fireEvent.click(chip);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expectRefusedBesideA(before);
    });
  });
});

describe("a click with the task's header closed and an expectation held at the address", () => {
  async function clickHolding(
    publicId: string,
  ): Promise<ChatOpenExpectationEntry> {
    answerWithPublicId();
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
    useEpicCanvasStore.getState().closeTab("tab-open");
    installChatOpenExpectation(
      addressOf(CHAT_A_ID),
      { ownerUserId: OWNER_KEY, publicId },
      publicId,
    );
    const held = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (held === null) throw new Error("the expectation was not filed");
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      "tab-open",
    );
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
    fireEvent.click(await chipOfChatA());
    return held;
  }

  it("leaves the header closed when the held expectation names another public id", async () => {
    const held = await clickHolding("agt-public-2");

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task.",
      );
    });
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      "tab-open",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
  });

  it("reveals the header when the held expectation agrees", async () => {
    await clickHolding(PUBLIC_A);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(useEpicCanvasStore.getState().openTabOrder).toContain("tab-open");
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a listed chat's chip gestures", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  beforeEach(() => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
  });

  it("opens with an explicit gesture once the re-check answers", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    fireEvent.click(await chipOfChatA());

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    // A chip is a button: there is no double-click on it to promote a preview,
    // so `single` would leave the tile evictable by the next preview.
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      gesture: "explicit",
      dedupe: true,
    });
    expect(mocks.openTile.mock.calls[0]?.[1]).toBe("user");
  });

  it("opens a middle-click in the background after the re-check, which only auxclick carries", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    auxclick(await chipOfChatA(), 1);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      modifiers: { middle: true },
    });
  });

  it("leaves a right-click to the context menu: nothing opens and nothing is asked", async () => {
    renderMarkdown(listedByPublicId(), `Ask ${PUBLIC_A} now.`);

    auxclick(await chipOfChatA(), 2);

    expect(resolveCalls(mocks.request)).toBe(0);
    expect(mocks.openTile).not.toHaveBeenCalled();
  });
});

describe("a role claim chip", () => {
  const ROLE_CLAIM_ID = `7c1d2e3f${CLAIM_SUFFIX}`;
  const cases = [
    {
      name: "a role claim",
      prefix: "7c1d2e3f",
      openedId: CHAT_B_ID,
      install: (): OpenEpicStoreHandle => {
        mocks.roleClaims.current = {
          [CHAT_B_ID]: [roleClaim(ROLE_CLAIM_ID, CHAT_B_ID)],
        };
        return openEpicListing({
          chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
        });
      },
    },
  ];

  it.each(cases)(
    "is drawn and opened with no agent.resolveReference request when $name is all its prefix names",
    ({ prefix, openedId, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      const chip = container.querySelector("button");
      if (chip === null) throw new Error("the prefix drew no chip");
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: openedId },
        target: { epicId: OPEN_TASK_ID },
      });
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "says no agent is assigned when $name is removed between the draw and the click",
    ({ prefix, install }) => {
      const handle = install();
      const { container } = renderMarkdown(handle, `Ask ${prefix} now.`);
      const chip = onlyChip(container);

      act(() => {
        handle.store.setState({ agentRoles: { byAgentId: {} } });
        fireEvent.click(chip);
      });

      expect(toastError.mock.calls).toEqual([
        ["No agent is assigned to this role."],
      ]);
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "opens $name's chip with an explicit gesture",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      fireEvent.click(onlyChip(container));

      // A chip is a button: there is no double-click on it to promote a
      // preview, so `single` would leave the tile evictable by the next one.
      expect(mocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({ gesture: "explicit", dedupe: true }),
        "user",
      );
    },
  );

  it.each(cases)(
    "opens a middle-click on $name's chip in the background, which only auxclick carries",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      auxclick(onlyChip(container), 1);

      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        modifiers: { middle: true },
      });
    },
  );

  it.each(cases)(
    "leaves a right-click on $name's chip to the context menu",
    ({ prefix, install }) => {
      const { container } = renderMarkdown(install(), `Ask ${prefix} now.`);

      auxclick(onlyChip(container), 2);

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "is plain text once a distinct listed chat's public id begins with the same 8 characters as $name's",
    ({ prefix, install }) => {
      const handle = install();
      handle.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, CHAT_C_ID],
          byId: {
            ...state.chats.byId,
            [CHAT_C_ID]: chatProjection(CHAT_C_ID, "Other chat"),
          },
        },
      }));
      const { container } = renderMarkdown(handle, `Ask ${prefix} now.`);
      expect(container.querySelector("button")).not.toBeNull();

      act(() => {
        statePublicIds(handle, [
          {
            chatId: CHAT_C_ID,
            publicId: `${prefix}-9999-4888-8777-666655554444`,
          },
        ]);
      });

      expect(container.querySelector("button")).toBeNull();
      expect(container.textContent).toBe(`Ask ${prefix} now.`);
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

describe("a tie between a listed chat and a role claim", () => {
  it("is plain text and never asks agent.resolveReference, even for a complete id", async () => {
    const claimedId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(claimedId, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
    });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: claimedId }]);
    const { container } = renderMarkdown(
      handle,
      `Tie ${claimedId} and ${NOTHING_ID}.`,
    );

    // The id that names nothing is asked of the host, so the tie's silence is
    // not a host that never answers.
    await waitFor(() => {
      expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
    });
    expect(container.textContent).toBe(`Tie ${claimedId} and ${NOTHING_ID}.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
    expect(askedTaskIds(mocks.request)).not.toContain(claimedId);
  });

  it("draws the id as written even when a held bot thread has it", () => {
    const claimedId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(claimedId, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [chatProjection(CHAT_B_ID, "Planner"), CHAT_A],
    });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: claimedId }]);
    holdThreads(queryClient, [threadSummary(claimedId, "A held thread")], {
      botId: BOT_ID,
      hostId: HOST_ID,
    });
    const { container } = renderMarkdown(handle, `Tie ${claimedId} now.`);

    // The tie's token never reaches the thread, task or agent lookups, so
    // there is no completion to await: the draw itself is the whole answer.
    expect(container.textContent).toBe(`Tie ${claimedId} now.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("a role claim on a storage id the list holds under one owner", () => {
  /** Begins both the claim's id and the listed row's public id. */
  const SHARED_PREFIX = PUBLIC_A.slice(0, 8);

  /** The list holds chat A under `OWNER_KEY`; the projection's chat A is `owner`'s. */
  function claimedWithProjectionOwner(
    owner: string | null,
  ): OpenEpicStoreHandle {
    mocks.roleClaims.current = {
      [CHAT_A_ID]: [roleClaim(`${SHARED_PREFIX}${CLAIM_SUFFIX}`, CHAT_A_ID)],
    };
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: owner }],
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  it.each([
    ["another owner", "owner-key-2"],
    ["no owner", null],
  ])(
    "is plain text, and nothing is asked of it, when the projection's chat under that id records %s",
    async (_case, owner) => {
      const text = `Tie ${SHARED_PREFIX} and ${NOTHING_ID}.`;
      const { container } = renderMarkdown(
        claimedWithProjectionOwner(owner),
        text,
      );

      // The id that names nothing is asked of the host, so the tie's silence
      // is not a host that never answers.
      await waitFor(() => {
        expect(askedTexts(mocks.request)).toEqual([NOTHING_ID]);
      });
      expect(container.textContent).toBe(text);
      expect(screen.queryByRole("button")).toBeNull();
      expect(askedTaskIds(mocks.request)).not.toContain(SHARED_PREFIX);
    },
  );

  it("is the listed chat's one chip when the projection's chat records the same owner", async () => {
    renderMarkdown(
      claimedWithProjectionOwner(OWNER_KEY),
      `Ask ${SHARED_PREFIX} now.`,
    );

    const chip = await chipOfChatA();

    expect(chip.getAttribute("data-agent-reference")).toBe(CHAT_A_ID);
    expect(chip.getAttribute("data-role-claim-reference")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("two owners' chats under one storage id", () => {
  const SECOND_OWNER = "owner-key-2";

  function listedUnderTwoOwners(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: SECOND_OWNER,
        publicId: "second-public-id",
        title: "Fix the build",
      }),
    ]);
    return handle;
  }

  it.each([
    ["the host is connected", (): void => undefined],
    [
      "the host is not connected",
      (): void => {
        setHostReady(false);
      },
    ],
  ] as const)(
    "draws the storage id as plain text, so there is no click that opens either, when %s",
    (_name, setUp) => {
      act(() => {
        setUp();
      });
      const { container } = renderMarkdown(
        listedUnderTwoOwners(),
        `Ask ${CHAT_A_ID} now.`,
      );

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

describe.each([
  ["the host is not connected", () => setHostReady(false)],
  [
    "the host has no agent.resolveReference",
    () => recordNegotiatedHostMethods(HOST_ID, []),
  ],
] as const)("a click when %s", (_name, goOffline) => {
  function clickOffline(chip: HTMLElement): void {
    act(() => goOffline());
    fireEvent.click(chip);
  }

  it("opens a chat that is the old lookup's winner, with no expectation and no request", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens an ordinary tile for a chat drawn only by its listed public id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens an ordinary tile for a listed chat the old lookup does not single out, because a role claim of that chat also matches", async () => {
    const prefix = CHAT_A_ID.slice(0, 8);
    mocks.roleClaims.current = {
      [CHAT_A_ID]: [roleClaim(`${prefix}${CLAIM_SUFFIX}`, CHAT_A_ID)],
    };
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${prefix} now.`);

    clickOffline(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

// A host without the method draws no such chip: `task-reference-chip.test.tsx`.
describe("a chip the host answered, once the host is not connected", () => {
  it("is drawn as the text as written, so nothing opens and nothing more is asked", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);

    act(() => {
      setHostReady(false);
    });
    // The answer is kept only while the lookup can run: the chip is gone.
    expect(chip.isConnected).toBe(false);
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.click(chip);

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(askedAtDraw);
  });
});

describe("a re-check that cannot answer", () => {
  it.each([
    ["a timeout", "timeout"],
    ["a refusal", "unauthorized"],
  ] as const)(
    "opens an ordinary tile and asks no second time after %s",
    async (_name, failure) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      reference.current = failure;

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(resolveCalls(mocks.request)).toBe(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );
});

describe("a click reads the listed chat as it stands then", () => {
  it("opens a chat with no owner on record directly: no request and no expectation", async () => {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: null }],
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    fireEvent.click(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID },
      target: { epicId: OPEN_TASK_ID },
    });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("checks a pending chat whose owner landed since the chip was drawn, then opens it by address", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: PUBLIC_A,
      }),
      {},
    );
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: null }],
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    // The click lands before the chip is drawn again from the owned row.
    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      });
      fireEvent.click(chip);
    });

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(askedParams(mocks.request)).toEqual([
      { taskId: OPEN_TASK_ID, text: CHAT_A_ID },
    ]);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
    });
  });

  it("opens nothing, and says the agent could not be identified, for a row removed after the chip was drawn", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });
});

describe("a click reads the list's rows as they stand then", () => {
  function listedByPublicId(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    return handle;
  }

  it.each([
    {
      asked: "its storage id, which still names it",
      text: CHAT_A_ID,
      goes: false,
      says: [["No agent you can open matches this reference."]],
    },
    // The text names nothing any more, so the chip and its pending click go.
    {
      asked: "that public id, so the chip goes",
      text: PUBLIC_A,
      goes: true,
      says: [],
    },
  ])(
    "opens nothing once the list no longer states the public id the chip was drawn with, for a chip asked by $asked",
    async ({ text, goes, says }) => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: null,
        }),
        {},
      );
      const handle = listedByPublicId();
      const answered = holdReCheck();
      renderMarkdown(handle, `Ask ${text} now.`);
      const chip = await chipOfChatA();

      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(1);
      });
      const signal = reCheckSignal();

      act(() => {
        answerListWith(handle, [
          listedRefRow({
            chatId: CHAT_A_ID,
            ownerUserId: OWNER_KEY,
            publicId: null,
            title: "Fix the build",
          }),
        ]);
      });
      expect(signal.aborted).toBe(goes);
      await answered.releaseAndSettle();

      expect(toastError.mock.calls).toEqual(says);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

  it("uses the updated list when the public ID is removed before clicking the still-drawn storage-ID chip", async () => {
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        publicId: null,
      }),
      {},
    );
    const handle = listedByPublicId();
    const answered = holdReCheck();
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      answerListWith(handle, [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
          title: "Fix the build",
        }),
      ]);
      fireEvent.click(chip);
    });

    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(1);
    });
    expect(reCheckSignal().aborted).toBe(false);
    await answered.releaseAndSettle();
    expect(toastError.mock.calls).toEqual([
      ["No agent you can open matches this reference."],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("does not open a chip drawn from an owned row directly, or ask the host, once the chat lost its owner", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID],
          byId: { [CHAT_A_ID]: { ...CHAT_A, userId: null } },
        },
      });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });
});

describe("an offline click on the old lookup's winner", () => {
  it("opens nothing when an artifact of the task has the chat's id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    handle.store.setState({
      artifacts: {
        allIds: [CHAT_A_ID],
        byId: { [CHAT_A_ID]: artifactProjection(CHAT_A_ID) },
      },
    });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));

    fireEvent.click(chip);

    expect(toastError).toHaveBeenCalledWith(
      "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing when another owner's chat is listed under the chat's id after the chip was drawn", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));

    act(() => {
      answerListWith(handle, [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: "owner-key-2",
          publicId: null,
          title: "Fix the build",
        }),
      ]);
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("whether the host can be asked is decided before the click", () => {
  it("opens an ordinary tile when the host's support for the method is not known yet", async () => {
    resetNegotiatedManifests();
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    fireEvent.click(await chipOfChatA());

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  describe("when the session peer's handshake states no agent.resolveReference", () => {
    it("is not checked, opening nothing and asking nothing, for the old lookup's winner when a tile of another owner holds the address", async () => {
      holdChatTile("owner-key-other");
      renderMarkdown(
        openEpicListing({ chats: [CHAT_A] }),
        `Ask ${CHAT_A_ID} now.`,
      );
      const chip = await chipOfChatA();
      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });

      fireEvent.click(chip);

      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("a chip for a chat the task lists opens the old lookup's winner unpinned: one tile, no expectation, no notice, and nothing is asked", async () => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();

      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    });

    it("a chip for a chat the task does not list is drawn as the text as written once the handshake states no resolver: nothing to click, nothing opens, nothing is said or asked again", async () => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: PUBLIC_A,
        }),
        {},
      );
      renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);

      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
      });
      fireEvent.click(chip);

      expect(chip.isConnected).toBe(false);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw);
    });
  });

  describe("when the open task's link to the host is not connected, with the method's support cached", () => {
    it.each(["connecting", "reconnecting", "closed"] as const)(
      "takes the offline rule on a %s link: the old lookup's winner opens unpinned, with no request",
      async (status) => {
        const handle = openEpicListing({ chats: [CHAT_A] });
        renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
        const chip = await chipOfChatA();

        act(() => handle.store.setState({ hostTransportStatus: status }));
        fireEvent.click(chip);

        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        expect(mocks.request).not.toHaveBeenCalled();
      },
    );

    it("opens an ordinary tile for a chip drawn only by its public id, with no request", async () => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();

      act(() => handle.store.setState({ hostTransportStatus: "reconnecting" }));
      fireEvent.click(chip);

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.request).not.toHaveBeenCalled();
    });

    it("asks the host again once the link is back", async () => {
      answerReference(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          publicId: PUBLIC_A,
        }),
        {},
      );
      const handle = openEpicListing({ chats: [CHAT_A] });
      statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
      renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      act(() => handle.store.setState({ hostTransportStatus: "reconnecting" }));
      act(() => handle.store.setState({ hostTransportStatus: "open" }));

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(resolveCalls(mocks.request)).toBe(1);
    });
  });

  it.each([
    ["a timeout", "timeout"],
    ["a refusal", "unauthorized"],
    ["the method's own could-not-check", "unchecked"],
  ] as const)(
    "opens the listed chat as an ordinary tile once a re-check started and ended in %s",
    async (_name, failure) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      const chip = await chipOfChatA();
      reference.current = failure;

      fireEvent.click(chip);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: CHAT_A_ID, type: "chat", hostId: HOST_ID },
      });
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(resolveCalls(mocks.request)).toBe(1);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("a listed chat's tooltip", () => {
  it("is its label only, naming neither the storage id nor the public id", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);

    const chip = await chipOfChatA();
    act(() => chip.focus());

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Fix the build");
  });
});

describe("a chip after the signed-in viewer changed", () => {
  const NEXT_VIEWER = "user-next";

  function signInAs(userId: string): void {
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId, username: userId },
        profile: { userId, userName: userId, email: `${userId}@example.com` },
      });
    });
  }

  it("draws the previous viewer's chat as written, by public id and by storage id, and a late snapshot asked for that viewer does not bring it back", async () => {
    const previousViewer = signedInViewerId();
    const handle = openEpicListing({ chats: [] });
    const previousViewersRow = listedRefRow({
      chatId: CHAT_A_ID,
      ownerUserId: previousViewer,
      publicId: PUBLIC_A,
      title: "Fix the build",
    });
    // The chat as the host's list serves it: a record of the signed-in
    // viewer, which the next viewer's projection does not show.
    handle.store.getState().applyChatRecords(
      [
        {
          ...streamedChatRecord(CHAT_A_ID, previousViewer, "Fix the build"),
          docResident: false,
          evicted: false,
        },
      ],
      null,
    );
    answerListWith(handle, [previousViewersRow]);
    const issuedAt = handle.store.getState().chatRecordRefs.seq;
    const text = `Ask ${PUBLIC_A} and ${CHAT_A_ID} now.`;
    const { container } = renderMarkdown(handle, text);
    expect(
      await screen.findAllByRole("button", { name: "Fix the build" }),
    ).toHaveLength(2);

    // The next viewer's list answer is still on its way: nothing of the
    // previous viewer's rows may be matched until it lands.
    signInAs(NEXT_VIEWER);

    await waitFor(() => {
      expect(container.textContent).toBe(text);
      expect(screen.queryByRole("button")).toBeNull();
    });
    // An id the list holds no row for is the host's to answer; it names
    // nothing for the next viewer, so the text stays as written.
    await waitFor(() => {
      expect(askedTexts(mocks.request)).toEqual(
        expect.arrayContaining([PUBLIC_A, CHAT_A_ID]),
      );
    });
    const askedAtSwitch = resolveCalls(mocks.request);

    act(() => {
      handle.store
        .getState()
        .applyChatRecordRefs(
          [previousViewersRow],
          issuedAt,
          true,
          previousViewer,
        );
    });

    expect(container.textContent).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
    expect(resolveCalls(mocks.request)).toBe(askedAtSwitch);
  });
});

describe("a chat recreated under another owner while the list was in flight", () => {
  const SECOND_OWNER = "owner-key-2";

  it("is one chip for the new owner's row, not a tie with the previous owner's row the older snapshot still lists, and opens that owner's chat", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const issuedAt = handle.store.getState().chatRecordRefs.seq;

    // The list request has left; its snapshot will hold (OWNER_KEY, chat).
    handle.store.getState().applyChatRecordRefDelta(
      {
        kind: "remove",
        epicId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        reason: "deleted",
      },
      signedInViewerId(),
    );
    handle.store.getState().applyChatRecordRefDelta(
      {
        kind: "upsert",
        epicId: OPEN_TASK_ID,
        record: {
          ...streamedChatRecord(CHAT_A_ID, SECOND_OWNER, "Fix the build"),
          publicId: PUBLIC_A,
        },
      },
      signedInViewerId(),
    );
    handle.store.getState().applyChatRecordRefs(
      [
        listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
          title: "Fix the build",
        }),
      ],
      issuedAt,
      true,
      signedInViewerId(),
    );
    handle.store.setState({ chats: { allIds: [], byId: {} } });
    answerReference(
      referencedAgent({
        taskId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
        ownerUserId: SECOND_OWNER,
        publicId: PUBLIC_A,
      }),
      {},
    );

    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    // The chip is drawn from the reconciled list, not found by host discovery.
    expect(resolveCalls(mocks.request)).toBe(0);
    fireEvent.click(chip);

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: SECOND_OWNER, publicId: PUBLIC_A },
    });
  });
});

const PREFIX = CHAT_A_ID.slice(0, 8);
const BELOW_EXPECTATION = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1;

/**
 * What a chat.subscribe on `hostId` (the chat's host by default) negotiates,
 * from that host's stream handshake: the unary manifest never holds a stream
 * method, so this is where a click reads the serving peer's line.
 */
function servingChatSubscribe(minor: number, hostId: string): void {
  recordNegotiatedStreamMethodVersions(
    hostId,
    new Map([["chat.subscribe", { major: 1, minor }]]),
  );
}

/** Longer than any wait a click could still hold once its answer is out. */
const PAST_ANY_RE_CHECK_BUDGET_MS = 60_000;

/**
 * The re-check is asked at once and answered only on release. The fake clock
 * is installed here, before the click, so a timer the click schedules is on
 * it: `releaseAndSettle` answers the re-check and runs the clock well past the
 * click's budget, so what has not happened by then does not happen.
 */
function holdReCheck(): {
  readonly release: () => void;
  readonly releaseAndSettle: () => Promise<void>;
} {
  const answer = mocks.request.getMockImplementation();
  if (answer === undefined) throw new Error("the host answers nothing");
  const gate = Promise.withResolvers<void>();
  mocks.request.mockImplementation(async (method, params) => {
    if (method !== "agent.resolveReference") return answer(method, params);
    await gate.promise;
    return answer(method, params);
  });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return {
    release: () => {
      gate.resolve();
    },
    releaseAndSettle: async () => {
      try {
        await act(async () => {
          gate.resolve();
          await vi.advanceTimersByTimeAsync(PAST_ANY_RE_CHECK_BUDGET_MS);
        });
      } finally {
        vi.useRealTimers();
      }
    },
  };
}

function answerWithPublicId(): void {
  answerReference(
    referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      ownerUserId: OWNER_KEY,
      publicId: PUBLIC_A,
    }),
    {},
  );
}

/** Clicks the chip `text` draws for chat A, and holds the re-check it asks. */
async function clickAndHold(
  handle: OpenEpicStoreHandle,
  text: string,
  subscribeMinor: number,
) {
  return clickWithAndHold(handle, text, subscribeMinor, {});
}

/** {@link clickAndHold}, with the mouse event's own fields (`button: 1` is a middle click). */
async function clickWithAndHold(
  handle: OpenEpicStoreHandle,
  text: string,
  subscribeMinor: number,
  init: MouseEventInit,
) {
  servingChatSubscribe(subscribeMinor, HOST_ID);
  answerWithPublicId();
  const held = holdReCheck();
  const view = renderMarkdown(handle, `Ask ${text} now.`);
  const chip = await chipOfChatA();
  if (init.button === undefined) fireEvent.click(chip, init);
  else auxclick(chip, init.button);
  await waitFor(() => {
    expect(resolveCalls(mocks.request)).toBe(1);
  });
  return { ...held, view };
}

/**
 * The signal the click's re-check was handed to the host client with: the
 * first reference request, for a chip drawn from the list, which asks nothing.
 */
function reCheckSignal(): AbortSignal {
  const call = mocks.requestWithSignal.mock.calls.find(
    ([method]) => method === "agent.resolveReference",
  );
  const signal = call?.[2];
  if (signal === undefined) throw new Error("the re-check carried no signal");
  return signal;
}

/**
 * Agent roles on, until the setter it hands out turns them off: a setting a
 * transition can change, which the shared mock's external store cannot be.
 * Reports from the layout pass of the commit that turned them off.
 */
function RoleSetting(props: {
  readonly onSetter: (setEnabled: (enabled: boolean) => void) => void;
  readonly onOffCommitted: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { onSetter, onOffCommitted } = props;
  const [enabled, setEnabled] = useState(true);
  useLayoutEffect(() => {
    onSetter(setEnabled);
  }, [onSetter]);
  useLayoutEffect(() => {
    if (!enabled) onOffCommitted();
  }, [enabled, onOffCommitted]);
  return (
    <AgentRolesEnabledContext value={enabled}>
      {props.children}
    </AgentRolesEnabledContext>
  );
}

describe("a click when the serving host's chat.subscribe is below the open expectation", () => {
  it("opens nothing when agent roles turned on during the re-check make the token a tie, drawn as written before the answer lands", async () => {
    // Roles off: the prefix names chat A alone. Another chat's role claim
    // shares it, which counts once roles are on.
    mocks.agentRoles.enabled = false;
    mocks.roleClaims.current = {
      [CHAT_B_ID]: [roleClaim(`${PREFIX}${CLAIM_SUFFIX}`, CHAT_B_ID)],
    };
    const handle = openEpicListing({
      chats: [CHAT_A, chatProjection(CHAT_B_ID, "Review it")],
    });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);

    act(() => {
      setAgentRolesEnabled(true);
    });
    expect(held.view.container.querySelector("button")).toBeNull();
    expect(held.view.container.textContent).toContain(`Ask ${PREFIX} now.`);
    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens an ordinary tile when the chat was removed and listed again with a public id while the re-check was pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
      handle.store.getState().applyChatRecordRefDelta(
        {
          kind: "upsert",
          epicId: OPEN_TASK_ID,
          record: {
            ...streamedChatRecord(CHAT_A_ID, OWNER_KEY, "Fix the build"),
            publicId: PUBLIC_A,
          },
        },
        signedInViewerId(),
      );
    });

    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("drops the click of a listed chip, opening nothing and saying nothing, when the text comes to name another chat while its re-check is pending", async () => {
    const OTHER_CHAT_ID = "b1c2d3e4-aaaa-4bbb-8ccc-ddddeeeeffff";
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, "b1c2d3e4", BELOW_EXPECTATION);
    const other = chatProjection(OTHER_CHAT_ID, "Fix the build");
    act(() => {
      handle.store.setState({
        chats: { allIds: [other.id], byId: { [other.id]: other } },
      });
    });

    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    expect(readChatOpenExpectation(addressOf(OTHER_CHAT_ID))).toBeNull();
  });

  it("opens nothing when agent roles were turned off while the re-check was pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      setAgentRolesEnabled(false);
    });

    await held.releaseAndSettle();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      );
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing when the reply lands after the commit that turned agent roles off and before that commit's passive effects", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    servingChatSubscribe(BELOW_EXPECTATION, HOST_ID);
    answerWithPublicId();
    const held = holdReCheck();
    const setters: Array<(enabled: boolean) => void> = [];
    render(
      <RoleSetting
        onSetter={(setEnabled) => setters.push(setEnabled)}
        onOffCommitted={held.release}
      >
        {messageIn(handle, `Ask ${CHAT_A_ID} now.`)}
      </RoleSetting>,
      { wrapper: Providers },
    );
    fireEvent.click(await chipOfChatA());
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(1);
    });
    const turnRoles = setters.at(-1);
    if (turnRoles === undefined) throw new Error("no role setting mounted");

    // Outside `act`, which would run the commit's passive effects before any
    // continuation of the reply: React leaves them to a later task.
    const actEnvironment: unknown = Reflect.get(
      globalThis,
      "IS_REACT_ACT_ENVIRONMENT",
    );
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
    try {
      startTransition(() => {
        turnRoles(false);
      });
      await waitFor(() => {
        expect(
          toastError.mock.calls.length + mocks.openTile.mock.calls.length,
        ).toBe(1);
      });
    } finally {
      Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
    }

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens unpinned for a click made with agent roles off that nothing changes while the re-check is pending", async () => {
    mocks.agentRoles.enabled = false;
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);

    await held.releaseAndSettle();

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens nothing when agent roles were turned on and off again while the re-check was pending", async () => {
    mocks.agentRoles.enabled = false;
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
    act(() => {
      setAgentRolesEnabled(true);
    });
    act(() => {
      setAgentRolesEnabled(false);
    });

    await held.releaseAndSettle();

    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    ["once", [true]],
    ["and changed back", [true, false]],
  ])(
    "opens nothing when agent roles changed %s and the chip was pressed again while the re-check was pending",
    async (_changes, settings) => {
      mocks.agentRoles.enabled = false;
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
      for (const enabled of settings) {
        act(() => {
          setAgentRolesEnabled(enabled);
        });
      }
      fireEvent.click(await chipOfChatA());
      // The second press asked nothing of its own: the first is still out.
      expect(resolveCalls(mocks.request)).toBe(1);

      await held.releaseAndSettle();

      expect(toastError.mock.calls).toEqual([
        ["No agent you can open matches this reference."],
      ]);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

  it("opens nothing, and says nothing, when a second chat sharing the typed prefix turns the chip into a tie while the re-check is pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);
    act(() => {
      const second = chatProjection(
        `${PREFIX}-9999-4888-8777-666655554444`,
        "Other",
      );
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID, second.id],
          byId: { [CHAT_A_ID]: CHAT_A, [second.id]: second },
        },
      });
    });

    expect(held.view.container.querySelector("button")).toBeNull();
    await held.releaseAndSettle();

    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });
});

describe("a click on a chip drawn by a prefix, with another chat listed since the draw", () => {
  const COMPETING = {
    listed: "whose public id shares the prefix",
    publicId: `${PREFIX}-9999-4888-8777-666655554444`,
  };
  const UNRELATED = {
    listed: "whose public id does not share the prefix",
    publicId: CHAT_C_ID,
  };

  /** Lists chat B under an owner; chat A stays the projection's row. */
  function listChatB(handle: OpenEpicStoreHandle, publicId: string): void {
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_B_ID,
        ownerUserId: OWNER_KEY,
        publicId,
        title: "Review it",
      }),
    ]);
  }

  /**
   * Draws chat A's chip by its prefix with the host not connected, then lists
   * chat B and clicks in one commit, so the click meets the chip as drawn.
   */
  async function clickOfflineAsChatBLists(
    ownerUserId: string | null,
    publicId: string,
  ): Promise<void> {
    const handle = openEpicListing({
      chats: [{ ...CHAT_A, userId: ownerUserId }],
    });
    renderMarkdown(handle, `Ask ${PREFIX} now.`);
    const chip = await chipOfChatA();
    act(() => setHostReady(false));
    act(() => {
      listChatB(handle, publicId);
      fireEvent.click(chip);
    });
  }

  /**
   * Chat B enters the store with no subscriber told, so the chip stays drawn
   * and its pending click is decided against a list it has not been redrawn
   * from. A notified change would redraw it as a tie and drop the click.
   */
  async function clickBelowLineAsChatBLists(publicId: string) {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(handle, PREFIX, BELOW_EXPECTATION);
    const withChatB = openEpicListing({ chats: [CHAT_A] });
    listChatB(withChatB, publicId);
    const state = {
      ...handle.store.getState(),
      chatRecordRefs: withChatB.store.getState().chatRecordRefs,
    };
    vi.spyOn(handle.store, "getState").mockReturnValue(state);
    await held.releaseAndSettle();
    return held.view;
  }

  it("opens nothing offline for an owned chip when the chat listed since shares the public-id prefix", async () => {
    await clickOfflineAsChatBLists(CHAT_A.userId, COMPETING.publicId);

    expect(toastError.mock.calls).toEqual([
      [
        "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
      ],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens an owned chip offline when the chat listed since does not share the prefix", async () => {
    await clickOfflineAsChatBLists(CHAT_A.userId, UNRELATED.publicId);

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing below the open expectation when a chat sharing the public-id prefix is listed before the re-check answers", async () => {
    const view = await clickBelowLineAsChatBLists(COMPETING.publicId);

    expect(view.container.querySelector("button")).not.toBeNull();
    expect(toastError.mock.calls).toEqual([
      ["No agent you can open matches this reference."],
    ]);
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens unpinned below the open expectation when the chat listed before the re-check answers does not share the prefix", async () => {
    await clickBelowLineAsChatBLists(UNRELATED.publicId);

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it.each([
    {
      ...COMPETING,
      opens: 0,
      notices: [["This agent could not be identified"]],
    },
    { ...UNRELATED, opens: 1, notices: [] },
  ])(
    "opens an ownerless chip $opens time(s) offline when the chat listed since is one $listed",
    async ({ publicId, opens, notices }) => {
      await clickOfflineAsChatBLists(null, publicId);

      expect(mocks.openTile).toHaveBeenCalledTimes(opens);
      expect(toastError.mock.calls).toEqual(notices);
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );
});

/** Stands where the chip was, and reports as the commit that put it there lands. */
function InTheChipsPlace(props: { readonly onCommitted: () => void }) {
  const { onCommitted } = props;
  useLayoutEffect(() => {
    onCommitted();
  }, [onCommitted]);
  return null;
}

describe("a chat the host is still converting from a terminal agent", () => {
  const CONVERTING = { ...CHAT_A, pendingMove: true };

  function listedRow(pendingMove: boolean) {
    return {
      ...listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
      pendingMove,
    };
  }

  /** Which store plane states the conversion: the projection's chat, or the record list's row. */
  const PLANES = [
    {
      plane: "the projection's chat",
      open: (pendingMove: boolean): OpenEpicStoreHandle =>
        openEpicListing({
          chats: [{ ...CHAT_A, pendingMove }],
        }),
      settle: (handle: OpenEpicStoreHandle): void => {
        handle.store.setState({
          chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
        });
      },
    },
    {
      plane: "the record list's row",
      open: (pendingMove: boolean): OpenEpicStoreHandle => {
        const handle = openEpicListing({ chats: [CHAT_A] });
        answerListWith(handle, [listedRow(pendingMove)]);
        return handle;
      },
      settle: (handle: OpenEpicStoreHandle): void => {
        answerListWith(handle, [listedRow(false)]);
      },
    },
  ];

  it.each(PLANES)(
    "is drawn as written, with no button and nothing asked, with the host not connected ($plane states it)",
    ({ open }) => {
      setHostReady(false);
      const handle = open(true);
      const { container } = renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
    },
  );

  it.each(PLANES)(
    "is drawn as written, and the host is never asked, with the host connected ($plane states it)",
    ({ open }) => {
      const { container } = renderMarkdown(open(true), `Ask ${CHAT_A_ID} now.`);

      expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it.each(PLANES)(
    "draws a button again, and a fresh click opens the chat, once the conversion ends ($plane states it)",
    async ({ open, settle }) => {
      const handle = open(true);
      servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
      answerWithPublicId();
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      expect(screen.queryByRole("button")).toBeNull();

      act(() => {
        settle(handle);
      });
      fireEvent.click(await chipOfChatA());

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
    },
  );

  it("is drawn as written when the list's row is ready but the projection's chat is converting", () => {
    const handle = openEpicListing({ chats: [CONVERTING] });
    answerListWith(handle, [listedRow(false)]);

    const { container } = renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

    expect(container.textContent).toBe(`Ask ${CHAT_A_ID} now.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("opens nothing, and says the agent could not be identified, when the row turns converting between the draw and the click", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
      });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });

  it("draws no chip for a storage id typed in another letter case than the chat's", async () => {
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });

    renderMarkdown(handle, `Ask ${CHAT_A_ID.toUpperCase()} now.`);

    // The list draws no chip for it; the host is asked and finds nothing.
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBeGreaterThan(0);
    });
    expect(
      await screen.findByText(`Ask ${CHAT_A_ID.toUpperCase()} now.`),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fix the build" })).toBeNull();
  });

  it("opens nothing, for a chip drawn from a row with no owner, when its chat turns converting before the click", async () => {
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();

    act(() => {
      handle.store.setState({
        chats: {
          allIds: [CHAT_A_ID],
          byId: { [CHAT_A_ID]: { ...ownerless, pendingMove: true } },
        },
      });
      fireEvent.click(chip);
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(resolveCalls(mocks.request)).toBe(0);
  });

  it.each([
    [
      "another chat's storage id",
      (handle: OpenEpicStoreHandle) => {
        const other = chatProjection(
          "b1c2d3e4-aaaa-4bbb-8ccc-ddddeeeeffff",
          "Other",
        );
        handle.store.setState({
          chats: {
            allIds: [CHAT_A_ID, other.id],
            byId: {
              [CHAT_A_ID]: { ...CHAT_A, userId: null },
              [other.id]: other,
            },
          },
        });
      },
    ],
    [
      "another chat's public id",
      (handle: OpenEpicStoreHandle) => {
        handle.store.getState().applyChatRecordRefDelta(
          {
            kind: "upsert",
            epicId: OPEN_TASK_ID,
            record: {
              ...streamedChatRecord(CHAT_B_ID, OWNER_KEY, "Other"),
              publicId: "b1c2d3e4-9999-4222-8333-444455556666",
            },
          },
          signedInViewerId(),
        );
      },
    ],
  ])(
    "opens nothing, and says it could not identify the agent, for a chip drawn from a row with no owner, when %s comes to share the text before the chip is drawn again",
    async (_other, share) => {
      const ownerless = { ...CHAT_A, userId: null };
      const handle = openEpicListing({ chats: [ownerless] });
      renderMarkdown(handle, "Ask b1c2d3e4 now.");
      const chip = await chipOfChatA();

      act(() => {
        share(handle);
        fireEvent.click(chip);
      });

      expect(toastError).toHaveBeenCalledWith(
        "This agent could not be identified",
      );
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(resolveCalls(mocks.request)).toBe(0);
    },
  );

  it("opens nothing for a chip the host answered when the task's chat turns converting while the re-check is pending", async () => {
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, HOST_ID);
    answerWithPublicId();
    const handle = openEpicListing({ chats: [] });
    renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });

    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
      });
    });
    await held.releaseAndSettle();

    expect(toastError).toHaveBeenCalledWith(
      "No agent you can open matches this reference.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  describe("with chat.subscribe below the open expectation, and a ready list row", () => {
    function listedReady(): OpenEpicStoreHandle {
      const handle = openEpicListing({ chats: [CHAT_A] });
      answerListWith(handle, [listedRow(false)]);
      return handle;
    }

    it("is not checked, opening nothing, when a tile of another owner holds the address", async () => {
      holdChatTile("owner-key-other");
      const held = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        BELOW_EXPECTATION,
      );

      await held.releaseAndSettle();

      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("opens unpinned while nothing is converting", async () => {
      const held = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        BELOW_EXPECTATION,
      );

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("draws the token as text, aborts the click, and says nothing, when the projection's chat turns converting while the re-check is pending", async () => {
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, BELOW_EXPECTATION);
      const signal = reCheckSignal();
      act(() => {
        handle.store.setState({
          chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CONVERTING } },
        });
      });
      expect(screen.queryByRole("button")).toBeNull();
      expect(signal.aborted).toBe(true);

      await held.releaseAndSettle();

      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });
  });
});

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  const AT_THE_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR;

  /** A team sandbox's chat, the pool at `poolMinor`, and the server's state not yet heard. */
  function serveChat(poolMinor: number): FakeStreamClient {
    serving.entry = remoteEntry(HOST_ID, sandboxFacts("team-1"));
    serving.pool = true;
    const client = new FakeStreamClient(true);
    serving.witness = new PoolChatServingWitness();
    serving.witness.setStreamClient(client);
    servingChatSubscribe(poolMinor, POOL_HOST_ID);
    return client;
  }

  function state(client: FakeStreamClient, at: "live" | "at-rest"): void {
    act(() => {
      client.sessions[0]?.emit(
        {
          kind: "serving",
          hasBinaryPayload: false,
          serving: { ownerHostId: HOST_ID, state: at, catchingUp: null },
        },
        null,
      );
    });
  }

  /** The click's re-check answered, and the click now waiting on the witness. */
  async function answered(
    client: FakeStreamClient,
    held: { readonly releaseAndSettle: () => Promise<void> },
  ): Promise<void> {
    await held.releaseAndSettle();
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
  }

  function listedReady(): OpenEpicStoreHandle {
    const handle = openEpicListing({ chats: [CHAT_A] });
    answerListWith(handle, [
      {
        ...listedRefRow({
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: PUBLIC_A,
          title: "Fix the build",
        }),
        pendingMove: false,
      },
    ]);
    return handle;
  }

  it.each(["at-rest", "live"] as const)(
    "waits for a serving answer before opening an ownerless chip on %s",
    async (peer) => {
      const client = serveChat(AT_THE_LINE - 1);
      const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
      fireEvent.click(await chipOfChatA());

      await waitFor(() => expect(client.sessions).toHaveLength(1));
      expect(mocks.openTile).not.toHaveBeenCalled();
      await act(() => {
        state(client, peer);
        return Promise.resolve();
      });
      if (peer === "at-rest") {
        expect(toastError).toHaveBeenCalledWith(
          "This reference doesn’t say whose agent to open.",
        );
        expect(mocks.openTile).not.toHaveBeenCalled();
      } else {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(toastError).not.toHaveBeenCalled();
      }
    },
  );

  it("refuses a role chip without a projection owner when the pool serves", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
    mocks.roleClaims.current = { [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)] };
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${claimId} now.`,
    );
    fireEvent.click(await screen.findByRole("button", { name: "reviewer" }));
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    await act(() => {
      state(client, "at-rest");
      return Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledWith(
      "This reference doesn’t say whose agent to open.",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("refuses a direct chip whose bound host changes during its serving check", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${CHAT_A_ID} now.`,
    );
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    serving.openRefHostId = "different-chat-host";
    await act(() => {
      state(client, "live");
      return Promise.resolve();
    });

    expect(toastError).toHaveBeenCalledWith(
      "This agent could not be identified",
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reads the authoritative role before computer placement, reassigned %s",
    async (reassigned) => {
      const client = serveChat(AT_THE_LINE - 1);
      const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
      mocks.freezeDrawnClaim = true;
      mocks.roleClaims.current = {
        [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)],
      };
      const handle = openEpicListing({
        chats: [
          { ...CHAT_A, userId: null },
          chatProjection(CHAT_B_ID, "Planner"),
        ],
      });
      renderMarkdown(handle, `Ask ${claimId} now.`);
      const chip = await screen.findByRole("button", { name: "reviewer" });
      fireEvent.click(chip);
      await waitFor(() => expect(client.sessions).toHaveLength(1));

      if (reassigned) {
        act(() =>
          handle.store.setState({
            agentRoles: {
              byAgentId: { [CHAT_B_ID]: [roleClaim(claimId, CHAT_B_ID)] },
            },
          }),
        );
      }
      expect(screen.getByRole("button", { name: "reviewer" })).toBe(chip);
      await act(() => {
        state(client, "live");
        return Promise.resolve();
      });

      if (reassigned) {
        expect(toastError).toHaveBeenCalledWith(
          "This reference now points to a different agent.",
        );
        expect(mocks.openTile).not.toHaveBeenCalled();
      } else {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          node: { id: CHAT_A_ID },
        });
        expect(toastError).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["live", OWNER_KEY, true],
    ["live", "replacement-owner", false],
    ["at-rest", OWNER_KEY, true],
    ["at-rest", "replacement-owner", false],
    ["at-rest", null, false],
  ] as const)(
    "keeps the click bound to its known role owner on %s when the owner becomes %s",
    async (peer, owner, opens) => {
      const client = serveChat(AT_THE_LINE - 1);
      const claimId = `7c1d2e3f${CLAIM_SUFFIX}`;
      mocks.roleClaims.current = {
        [CHAT_A_ID]: [roleClaim(claimId, CHAT_A_ID)],
      };
      const handle = openEpicListing({ chats: [CHAT_A] });
      const listOwner = (ownerUserId: string | null) =>
        answerListWith(
          handle,
          ownerUserId === null
            ? []
            : [
                listedRefRow({
                  chatId: CHAT_A_ID,
                  ownerUserId,
                  title: CHAT_A.title,
                  publicId: null,
                }),
              ],
        );
      listOwner(OWNER_KEY);
      renderMarkdown(handle, `Ask ${claimId} now.`);
      const chip = await screen.findByRole("button", { name: "reviewer" });
      fireEvent.click(chip);
      await waitFor(() => expect(client.sessions).toHaveLength(1));

      act(() => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_A_ID],
            byId: { [CHAT_A_ID]: { ...CHAT_A, userId: owner } },
          },
        });
        listOwner(owner);
      });
      expect(screen.getByRole("button", { name: "reviewer" })).toBe(chip);
      await act(() => {
        state(client, peer);
        return Promise.resolve();
      });

      if (opens) {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          node: { id: CHAT_A_ID },
        });
        expect(toastError).not.toHaveBeenCalledWith(
          "This agent could not be identified",
        );
      } else {
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        expect(toastError).toHaveBeenCalledWith(
          "This agent could not be identified",
        );
      }
    },
  );

  it("keeps the claimless legacy direct-open arm on a resting sandbox", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    mocks.drawLegacyAgent = true;
    renderMarkdown(
      openEpicListing({ chats: [{ ...CHAT_A, userId: null }] }),
      `Ask ${CHAT_A_ID} now.`,
    );
    fireEvent.click(await chipOfChatA());
    expect(client.sessions).toHaveLength(0);
    expect(mocks.openTile).toHaveBeenCalledTimes(1);
    expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: CHAT_A_ID },
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses an ownerless prefix that becomes ambiguous during the serving check", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const ownerless = { ...CHAT_A, userId: null };
    const handle = openEpicListing({ chats: [ownerless] });
    renderMarkdown(handle, `Ask ${PREFIX} now.`);
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));

    const other = chatProjection(
      `${PREFIX}abcd-1234-4bbb-8ccc-ddddeeeeffff`,
      "Other name",
    );
    await act(() => {
      handle.store.setState({
        chats: {
          allIds: [ownerless.id, other.id],
          byId: { [ownerless.id]: ownerless, [other.id]: other },
        },
      });
      state(client, "live");
      return Promise.resolve();
    });

    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("hands an ownerless click to the address path when its row gains an owner during the wait", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    recordNegotiatedHostMethods(HOST_ID, []);
    const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    fireEvent.click(await chipOfChatA());
    await waitFor(() => expect(client.sessions).toHaveLength(1));
    act(() =>
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      }),
    );

    state(client, "at-rest");

    await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
    expect(
      readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
    ).toBe(OWNER_KEY);
  });

  it("rechecks on the clicked computer when an owner arrives after its readiness drops", async () => {
    const client = serveChat(AT_THE_LINE);
    answerReference("none", {});
    const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
    renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);
    const chip = await chipOfChatA();
    fireEvent.click(chip);
    await waitFor(() => expect(client.sessions).toHaveLength(1));
    expect(resolveCalls(mocks.request)).toBe(0);

    act(() => setHostReady(false));
    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_A_ID], byId: { [CHAT_A_ID]: CHAT_A } },
      });
    });
    expect(await chipOfChatA()).toBe(chip);
    expect(resolveCalls(mocks.request)).toBe(0);
    state(client, "at-rest");

    await waitFor(() => expect(resolveCalls(mocks.request)).toBe(1));
    expect(mocks.requestWithSignal.mock.calls).toEqual([
      [
        "agent.resolveReference",
        { taskId: OPEN_TASK_ID, text: CHAT_A_ID },
        reCheckSignal(),
      ],
    ]);
    await waitFor(() =>
      expect(toastError.mock.calls).toEqual([
        ["No agent you can open matches this reference."],
      ]),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  const SERVED_FROM = [
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "at-rest",
      opens: "filed",
    },
    { owner: AT_THE_LINE, pool: AT_THE_LINE - 1, at: "live", opens: "filed" },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "at-rest",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "live",
      opens: "unpinned",
    },
  ] as const;

  it.each(SERVED_FROM)(
    "opens the old lookup's winner $opens with the host at 1.$owner, the pool at 1.$pool, and the chat $at",
    async ({ owner, pool, at, opens }) => {
      const client = serveChat(pool);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, owner);
      await answered(client, held);

      state(client, at);

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "unpinned"
          : "filed",
      ).toBe(opens);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      change: "a replacement public id",
      publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9",
    },
    { change: "an unknown id", publicId: null },
    {
      change: "a case-only spelling",
      publicId: PUBLIC_A.toUpperCase(),
    },
  ])(
    "keeps the drawn expectation for $change on a pool without a public-id check",
    async ({ publicId }) => {
      const client = serveChat(AT_THE_LINE - 1);
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);

      act(() => {
        if (publicId === null) answerListWith(handle, []);
        else statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId }]);
      });
      state(client, "at-rest");

      await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected).toEqual({
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
      });
    },
  );

  it("refuses reuse if a tile arrives and the public id changes during the serving wait", async () => {
    const client = serveChat(AT_THE_LINE);
    const handle = listedReady();
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);

    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
      for (const [id, instanceId, name] of [
        [CHAT_A_ID, "held-chat", "Fix the build"],
        [CHAT_B_ID, "bystander", "Another chat"],
      ]) {
        store.openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id,
            instanceId,
            type: "chat",
            name,
            hostId: HOST_ID,
          }),
        );
      }
      statePublicIds(handle, [
        { chatId: CHAT_A_ID, publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9" },
      ]);
    });
    const before = useEpicCanvasStore.getState().canvasByTabId["tab-open"];
    state(client, "at-rest");

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      ),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().canvasByTabId["tab-open"]).toBe(
      before,
    );
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("files the drawn expectation for a host-answered chip even on a 1.48 pool", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await answered(client, held);

    state(client, "at-rest");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens a chip the host answered with the expectation when the chat is live on its host at the line", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await answered(client, held);

    state(client, "live");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
  });

  it("acts on the peer serving the chat when it acts, not on the one it waited for: a list chip whose chat goes live on its owner at the line as the wait ends opens with the expectation", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);
    // Published once the click has been told the pool serves the chat, and
    // before the click carries on with it.
    let published = false;
    const stopWatching = serving.witness?.subscribe(() => {
      if (published) return;
      published = true;
      queueMicrotask(() => {
        state(client, "live");
      });
    });

    state(client, "at-rest");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    stopWatching?.();
    expect(published).toBe(true);
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("files the drawn expectation from the public-id chip on a 1.48 pool", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    const held = await clickAndHold(handle, PUBLIC_A, AT_THE_LINE);
    await answered(client, held);

    state(client, "at-rest");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("decides nothing while the server has not said which peer serves the chat, holding the chat's state subscribed", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

    await answered(client, held);

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(client.sessions[0]?.closed).toBe(false);

    state(client, "at-rest");
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    // The tile this open creates has not read yet: the state is kept for it.
    expect(client.sessions[0]?.closed).toBe(false);
    mountServingReader(placedInstanceOf(0)).unmount();
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
  });

  /**
   * How many times each retain the witness handed out was released: a retain
   * taken and never released reads 0, one released twice reads 2.
   */
  function trackWitnessReleases(): number[] {
    const witness = serving.witness;
    if (witness === null) throw new Error("no witness is served");
    const releases: number[] = [];
    const retain = witness.retain.bind(witness);
    const spy = vi.spyOn(witness, "retain").mockImplementation((chat) => {
      const index = releases.push(0) - 1;
      const release = retain(chat);
      return () => {
        releases[index] = (releases[index] ?? 0) + 1;
        release();
      };
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    return releases;
  }

  /** How many canvas subscriptions the click took, and how many it dropped. */
  interface CanvasSubscriptions {
    readonly subscribed: () => number;
    readonly unsubscribed: () => number;
  }

  function trackCanvasSubscriptions(): CanvasSubscriptions {
    const subscribe = useEpicCanvasStore.subscribe;
    let subscribed = 0;
    let unsubscribed = 0;
    const spy = vi
      .spyOn(useEpicCanvasStore, "subscribe")
      .mockImplementation((listener) => {
        subscribed += 1;
        const off = subscribe(listener);
        return () => {
          unsubscribed += 1;
          off();
        };
      });
    onTestFinished(() => {
      spy.mockRestore();
    });
    return {
      subscribed: () => subscribed,
      unsubscribed: () => unsubscribed,
    };
  }

  function expectEachRetainReleasedOnce(releases: ReadonlyArray<number>): void {
    expect(releases.length).toBeGreaterThan(0);
    expect(releases).toEqual(releases.map(() => 1));
  }

  function everySessionClosed(client: FakeStreamClient): boolean {
    return client.sessions.every((session) => session.closed);
  }

  function everySessionOpen(client: FakeStreamClient): boolean {
    return client.sessions.every((session) => !session.closed);
  }

  /**
   * A chat of another machine than the task's list, whose serving state
   * another surface already reads and the server has said is at rest. That
   * surface lets go of the chat through `releaseOther`.
   */
  async function crossHostChatAtRest(): Promise<{
    readonly client: FakeStreamClient;
    readonly handle: OpenEpicStoreHandle;
    readonly releaseOther: () => void;
    readonly releases: ReadonlyArray<number>;
    readonly canvas: CanvasSubscriptions;
  }> {
    const client = serveChat(AT_THE_LINE - 1);
    serving.entry = remoteEntry(HOST_ID, null);
    const handle = listedReady();
    handleHostIds.set(handle, "host-list");
    const witness = serving.witness;
    if (witness === null) throw new Error("no witness is served");
    const releases = trackWitnessReleases();
    const canvas = trackCanvasSubscriptions();
    const releaseOther = witness.retain(SERVED_CHAT);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    state(client, "at-rest");
    return { client, handle, releaseOther, releases, canvas };
  }

  /** A click on that chat: it decides on the pool, below the line. */
  async function clickedOnThePool() {
    const chat = await crossHostChatAtRest();
    const held = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
    await answered(chat.client, held);
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    return chat;
  }

  /**
   * The same click after the other surface lets go. The parked state keeps
   * the chat's serving decision until the new tile reads it.
   */
  async function openedByReferenceOnThePool() {
    const clicked = await clickedOnThePool();
    expect(
      readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
    ).toBe(OWNER_KEY);
    clicked.releaseOther();
    return clicked;
  }

  it("keeps the serving state an open was decided on for the tile it places: the tile's first read names the pool the click decided on, not the owner at the line", async () => {
    const { client, releases } = await openedByReferenceOnThePool();
    expect(everySessionOpen(client)).toBe(true);

    const tile = mountServingReader(placedInstanceOf(0));

    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("keeps the state for the tile when the chip that clicked is unmounted before the tile mounts", async () => {
    const { client, releases } = await openedByReferenceOnThePool();

    cleanup();

    expect(everySessionOpen(client)).toBe(true);
    const tile = mountServingReader(placedInstanceOf(0));
    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("keeps the state for the tile through another reader of the chat that mounts and unmounts before it", async () => {
    const { client, releases } = await openedByReferenceOnThePool();

    // A reader standing in for a tile of the same chat in another group.
    mountServingReader("instance-in-another-group").unmount();

    expect(everySessionOpen(client)).toBe(true);
    const tile = mountServingReader(placedInstanceOf(0));
    expect(tile.hosts[0]).toBe(POOL_HOST_ID);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it.each([
    [
      "the chat's tile is already open, and the navigation focuses it",
      () => {
        placeOpenedTile(
          {
            node: {
              id: CHAT_A_ID,
              instanceId: "instance-already-open",
              hostId: HOST_ID,
            },
          },
          false,
        );
        mountTileSurface("instance-already-open", OWNER_KEY, undefined);
      },
    ],
    [
      "the open goes elsewhere and places nothing",
      () => {
        navigation.mode = "nowhere";
      },
    ],
  ])(
    "lets the chat's state go at once, once, when %s",
    async (_case, beforeClick) => {
      beforeClick();

      const { client, releaseOther, releases } = await clickedOnThePool();
      releaseOther();

      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    },
  );

  it("lets the chat's state go once, and drops its canvas subscription, when the placed tile leaves the canvas before it reads", async () => {
    const { client, releases, canvas } = await openedByReferenceOnThePool();
    expect(everySessionOpen(client)).toBe(true);
    expect(canvas.subscribed()).toBe(1);
    expect(canvas.unsubscribed()).toBe(0);

    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });

    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expect(canvas.unsubscribed()).toBe(1);
    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-later", OPEN_TASK_ID, "Task");
    });
    expect(canvas.unsubscribed()).toBe(1);
    expectEachRetainReleasedOnce(releases);
  });

  /**
   * The task's tab, active, with one other chat's tile in its pane, under the
   * default placement settings and the app's own tile navigation. With
   * `chatOpenInAnotherTab` the task has a second header tab, opened first and
   * so not the active one, that holds the chat the chip names, opened there
   * with no expectation.
   */
  let otherTabSurface: MountedLiveSurface | null = null;

  /** `held` is filed at the address over the other tab's tile, which shows the owner it names. */
  function fileOverOtherTab(
    held: ChatOpenExpectation,
    askedText: string,
  ): ChatOpenExpectationEntry {
    otherTabSurface?.unmount();
    otherTabSurface = mountTileSurface(
      "instance-in-the-other-tab",
      held.ownerUserId,
      undefined,
    );
    installChatOpenExpectation(addressOf(CHAT_A_ID), held, askedText);
    const entry = readChatOpenExpectation(addressOf(CHAT_A_ID));
    if (entry === null) throw new Error("the expectation was not filed");
    return entry;
  }

  function seedPopulatedPane(chatOpenInAnotherTab: boolean): void {
    const previous = useSettingsStore.getState().tilePlacement;
    useSettingsStore.setState({
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    });
    onTestFinished(() => {
      useSettingsStore.setState({ tilePlacement: previous });
    });
    navigation.mode = "real";
    const store = useEpicCanvasStore.getState();
    if (chatOpenInAnotherTab) {
      store.openEpicTabWithId("tab-elsewhere", OPEN_TASK_ID, "Task");
      store.openTileInTab(
        "tab-elsewhere",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "instance-in-the-other-tab",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("instance-in-the-other-tab", OWNER_KEY, undefined);
    }
    store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
    store.openTileInTab(
      "tab-open",
      makeOpenableNodeRef({
        id: CHAT_B_ID,
        instanceId: "instance-already-in-the-pane",
        type: "chat",
        name: "Another chat",
        hostId: HOST_ID,
      }),
    );
  }

  describe("an open through the app's own tile navigation into a pane that already holds a tile", () => {
    /** The click on the cross-host chat at rest; the other surface lets go once the tile is placed. */
    async function clickedIntoThePane(init: MouseEventInit) {
      seedPopulatedPane(false);
      const chat = await crossHostChatAtRest();
      const held = await clickWithAndHold(
        chat.handle,
        CHAT_A_ID,
        AT_THE_LINE,
        init,
      );
      await answered(chat.client, held);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
      ).toBe(OWNER_KEY);
      // The pane open mints the instance it places; the intent's own id never
      // reaches the canvas.
      const placed = chatInstancesOnCanvas(CHAT_A_ID);
      expect(placed).toHaveLength(1);
      const [instanceId] = placed;
      expect(instanceId).not.toBe(placedInstanceOf(0));
      chat.releaseOther();
      return { ...chat, instanceId };
    }

    it.each([
      ["a plain open", {}],
      ["a background open", { button: 1 }],
    ])(
      "keeps the state the click decided on for the instance the pane minted: the tile's first read names the pool, and it is released once (%s)",
      async (_case, init) => {
        const { client, releases, instanceId } = await clickedIntoThePane(init);
        expect(everySessionOpen(client)).toBe(true);

        const tile = mountServingReader(instanceId);

        expect(tile.hosts[0]).toBe(POOL_HOST_ID);
        tile.unmount();
        await waitFor(() => {
          expect(everySessionClosed(client)).toBe(true);
        });
        expectEachRetainReleasedOnce(releases);
      },
    );

    it("lets the chat's state go at once, once, when the chat's tile is opened some other way while the click waits, and the open focuses it", async () => {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE - 1);
      const releases = trackWitnessReleases();
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id: CHAT_A_ID,
            instanceId: "instance-opened-meanwhile",
            type: "chat",
            name: "Fix the build",
            hostId: HOST_ID,
          }),
        );
        mountTileSurface("instance-opened-meanwhile", OWNER_KEY, undefined);
      });
      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-opened-meanwhile",
      ]);
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    });
  });

  describe("a filed open whose tile a tile tagged with another owner forfeits before the open places it", () => {
    const FOREIGN = "instance-foreign";

    /**
     * The open files B's expectation and places B's tile. `arrival` runs in
     * the canvas write that places it, as a subscriber heard before the
     * entry's watcher, or as the navigation's first step.
     */
    async function clickedWithAArriving(
      arrival: "before-placement" | "at-park",
    ) {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE - 1);
      const releases = trackWitnessReleases();
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-foreign", OPEN_TASK_ID, "Task");
      store.setActiveTab("tab-open");
      const foreignTile = {
        ...makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: FOREIGN,
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
        ownerUserId: "owner-forfeiting",
      } satisfies EpicCanvasTileRef;
      const bringForeign = (): void => {
        act(() => {
          useEpicCanvasStore
            .getState()
            .openTileInTab("tab-foreign", foreignTile);
        });
      };
      if (arrival === "before-placement") {
        mocks.openTile.mockImplementationOnce(bringForeign);
      } else {
        // After the open placed B's tile, as the click parks the chat's
        // state for it: the one step between the placement and the park.
        const park = chatServingWitness.parkServingRetainForTile;
        const spy = vi
          .spyOn(chatServingWitness, "parkServingRetainForTile")
          .mockImplementationOnce((instanceId, release) => {
            bringForeign();
            return park(instanceId, release);
          });
        onTestFinished(() => {
          spy.mockRestore();
        });
      }
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      return { client, releases };
    }

    it("retires the tile the open placed in that write saying nothing: only A's tile is open and no entry is held", async () => {
      await clickedWithAArriving("before-placement");

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([FOREIGN]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("lets the chat's state go at once, once, with no later canvas event, when A's arrival retires the placed tile between the placement and the park", async () => {
      const { client, releases } = await clickedWithAArriving("at-park");

      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([FOREIGN]);
      expect(toastError).not.toHaveBeenCalled();
      expectEachRetainReleasedOnce(releases);
    });
  });

  describe("a chat whose tile is open only in another header tab of the task", () => {
    function tilesOf(tabId: string): string[] {
      return Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
    }

    /** The open is a new tile in the active tab; the other tab and the active tab are as they were. */
    function expectNewTileInTheActiveTab(): string {
      const placed = tilesOf("tab-open")
        .filter((instanceId) => instanceId !== "instance-already-in-the-pane")
        .at(0);
      expect(tilesOf("tab-open")).toHaveLength(2);
      expect(tilesOf("tab-elsewhere")).toEqual(["instance-in-the-other-tab"]);
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-open");
      if (placed === undefined) throw new Error("the open placed no tile");
      return placed;
    }

    it("is a new open there: the expectation is filed for it, as for any chat not open in the tab", async () => {
      seedPopulatedPane(true);
      const client = serveChat(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        checked: false,
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the state the click decided on for the new tile when the reference opens on the pool: the tile's first read names the pool, and it is released once", async () => {
      seedPopulatedPane(true);
      const chat = await crossHostChatAtRest();
      const held = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
      await answered(chat.client, held);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      const instanceId = expectNewTileInTheActiveTab();
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
      ).toBe(OWNER_KEY);
      chat.releaseOther();
      expect(everySessionOpen(chat.client)).toBe(true);

      const tile = mountServingReader(instanceId);

      expect(tile.hosts[0]).toBe(POOL_HOST_ID);
      tile.unmount();
      await waitFor(() => {
        expect(everySessionClosed(chat.client)).toBe(true);
      });
      expectEachRetainReleasedOnce(chat.releases);
    });

    it("joins the expectation the other tab's tile was opened under when the old lookup's winner opens on a peer below 1.49: the entry is untouched, the new tile is placed under it, and the serving state is let go at once", async () => {
      seedPopulatedPane(true);
      // The chip that opened the other tab's tile filed this, and no peer
      // has checked it yet.
      const held = fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      expect(held).toMatchObject({ checked: false, askedText: PUBLIC_A });
      // What the registry reads for the address while the new tile is on the
      // route's tab: the expectation that tile's first subscribe states.
      const readAtPlacement: Array<ChatOpenExpectationEntry | null> = [];
      const stopWatching = useEpicCanvasStore.subscribe((state) => {
        const placed = Object.values(
          state.canvasByTabId["tab-open"]?.tilesByInstanceId ?? {},
        ).some((ref) => ref?.id === CHAT_A_ID);
        if (placed)
          readAtPlacement.push(readChatOpenExpectation(addressOf(CHAT_A_ID)));
      });
      onTestFinished(stopWatching);
      const chat = await crossHostChatAtRest();
      const click = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
      await answered(chat.client, click);
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });

      const instanceId = expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      expect(readAtPlacement.length).toBeGreaterThan(0);
      for (const read of readAtPlacement) expect(read).toEqual(held);
      // The click's own hold on the chat's state is gone: with the other
      // surface's let go, nothing keeps a session open for the new tile.
      expect(everySessionOpen(chat.client)).toBe(true);
      chat.releaseOther();
      await waitFor(() => {
        expect(everySessionClosed(chat.client)).toBe(true);
      });
      expectEachRetainReleasedOnce(chat.releases);
      const tile = mountServingReader(instanceId);
      expect(tile.hosts[0]).not.toBe(POOL_HOST_ID);
      tile.unmount();
    });

    it.each([
      ["a click", {}],
      ["a middle click", { button: 1 }],
    ])(
      "creates a second tile beside the live one under the same token for %s of the old lookup's winner, and keeps the first",
      async (_name, init) => {
        seedPopulatedPane(true);
        const held = fileOverOtherTab(
          { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
          PUBLIC_A,
        );
        const chat = await crossHostChatAtRest();
        const click = await clickWithAndHold(
          chat.handle,
          CHAT_A_ID,
          AT_THE_LINE,
          init,
        );
        await answered(chat.client, click);
        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });

        const instances = chatInstancesOnCanvas(CHAT_A_ID);
        expect(instances).toHaveLength(2);
        expect(instances).toContain("instance-in-the-other-tab");
        expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
          modifiers: { middle: "button" in init && init.button === 1 },
        });
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("refuses the old lookup's create when an entry is filed at the empty address inside the real navigation, just before the open prepares: nothing is placed and the entry is as filed", async () => {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE - 1);
      let interposed: ChatOpenExpectationEntry | null = null;
      navigation.beforeOpen = () => {
        installChatOpenExpectation(
          addressOf(CHAT_A_ID),
          { ownerUserId: "owner-key-2", publicId: "agt-public-2" },
          "agt-public-2",
        );
        interposed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      };
      const click = await clickAndHold(
        listedReady(),
        CHAT_A_ID,
        AT_THE_LINE - 1,
      );
      await answered(client, click);

      state(client, "live");

      // One real placement attempt reached the navigation, and it placed nothing.
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(interposed).not.toBeNull();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(interposed);
    });

    it("lets the click's retain go at once, and parks nothing for the new tile, when a chip the host answered joins the equal entry held at the address", async () => {
      seedPopulatedPane(true);
      fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      if (filed === null) throw new Error("the expectation was not filed");
      markChatOpenExpectationChecked(addressOf(CHAT_A_ID), filed.token);
      const held = readChatOpenExpectation(addressOf(CHAT_A_ID));
      const client = serveChat(AT_THE_LINE);
      const releases = trackWitnessReleases();
      // The real parking boundary: a joined tile's session dials no peer of
      // this decision, so nothing is parked for it.
      const parked: string[] = [];
      const park = chatServingWitness.parkServingRetainForTile;
      const parkSpy = vi
        .spyOn(chatServingWitness, "parkServingRetainForTile")
        .mockImplementation((instanceId, release) => {
          parked.push(instanceId);
          return park(instanceId, release);
        });
      onTestFinished(() => {
        parkSpy.mockRestore();
      });
      servingChatSubscribe(AT_THE_LINE, HOST_ID);
      answerWithPublicId();
      renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);
      const reCheck = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
      });
      await answered(client, reCheck);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      // A real join: the entry is the one that was held, and the chip placed a
      // second tile beside the live one under it.
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      const instances = chatInstancesOnCanvas(CHAT_A_ID);
      expect(instances).toHaveLength(2);
      expect(instances).toContain("instance-in-the-other-tab");
      const created = instances.find(
        (instanceId) => instanceId !== "instance-in-the-other-tab",
      );
      if (created === undefined) throw new Error("the chip placed no tile");
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
      expect(parked).not.toContain(created);
      expect(parked).toEqual([]);
    });

    /** The other tab's tile was opened under this expectation, which a peer has checked. */
    function holdCheckedExpectation(
      held: { readonly ownerUserId: string; readonly publicId: string },
      askedText: string,
    ): ChatOpenExpectationEntry {
      const entry = fileOverOtherTab(held, askedText);
      markChatOpenExpectationChecked(addressOf(CHAT_A_ID), entry.token);
      const checked = readChatOpenExpectation(addressOf(CHAT_A_ID));
      if (checked === null) throw new Error("the expectation was lost");
      return checked;
    }

    it("opens nothing when a different expectation is held at the address: it says it could not check before it asks the peer, and leaves that entry and the tile as they were", async () => {
      seedPopulatedPane(true);
      const held = holdCheckedExpectation(
        { ownerUserId: "owner-key-2", publicId: "agt-public-2" },
        "agt-public-2",
      );
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await click.releaseAndSettle();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
        );
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(client.sessions).toHaveLength(0);
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-in-the-other-tab",
      ]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
    });

    it("joins an equal expectation held at the address, though asked by another text and already checked: the entry is untouched and the chip opens", async () => {
      seedPopulatedPane(true);
      const held = holdCheckedExpectation(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        "an earlier spelling",
      );
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, click);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expectNewTileInTheActiveTab();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
      expect(held).toMatchObject({
        checked: true,
        askedText: "an earlier spelling",
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    /**
     * The task's session, which the open's gate reads, now says the chat is
     * converting from a terminal agent; the chip the click came from still
     * draws it ready.
     */
    function startConverting(): void {
      const converting = openEpicListing({
        chats: [{ ...CHAT_A, pendingMove: true }],
      });
      getOpenEpicRegistry().acquire(OPEN_TASK_ID, () => converting);
      onTestFinished(() => {
        getOpenEpicRegistry().release(OPEN_TASK_ID, "discard", null);
      });
    }

    it("places no tile and takes back the expectation it filed when the chat starts converting between the click's decision and the open", async () => {
      seedPopulatedPane(false);
      const client = serveChat(AT_THE_LINE);
      const releases = trackWitnessReleases();
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, click);
      startConverting();

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      await waitFor(() => {
        expect(everySessionClosed(client)).toBe(true);
      });
      expectEachRetainReleasedOnce(releases);
    });

    it("leaves an equal expectation another tile holds untouched, by token, when its own open places nothing", async () => {
      seedPopulatedPane(true);
      const held = fileOverOtherTab(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        PUBLIC_A,
      );
      expect(held).toMatchObject({ checked: false });
      const client = serveChat(AT_THE_LINE);
      const click = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, click);
      startConverting();

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-in-the-other-tab",
      ]);
      expect(tilesOf("tab-open")).toEqual(["instance-already-in-the-pane"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toEqual(held);
    });

    it("is focused as it is when the tab the open targets holds it: no expectation, no retain, nothing subscribed", async () => {
      seedPopulatedPane(false);
      useEpicCanvasStore.getState().openTileInTab(
        "tab-open",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "instance-open-in-the-tab",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("instance-open-in-the-tab", OWNER_KEY, undefined);
      const client = serveChat(AT_THE_LINE);
      const releases = trackWitnessReleases();
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await held.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });

      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual([
        "instance-open-in-the-tab",
      ]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(client.sessions).toHaveLength(0);
      expect(releases).toEqual([]);
    });
  });

  it("drops the canvas subscription once the tile has taken the state: its later removal releases nothing more", async () => {
    const { client, releases, canvas } = await openedByReferenceOnThePool();

    const tile = mountServingReader(placedInstanceOf(0));

    expect(canvas.unsubscribed()).toBe(1);
    const releasedByTake = [...releases];
    act(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    expect(releases).toEqual(releasedByTake);
    expect(canvas.unsubscribed()).toBe(1);
    tile.unmount();
    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("places one tile for two chips of the chat clicked together, refuses the second as not checked, and hands the chat's state to that tile alone", async () => {
    const { client, handle, releaseOther, releases } =
      await crossHostChatAtRest();
    // The first tile's body mounts as it is placed; the second chip names the
    // same address, which a second unchecked open may not take.
    navigation.afterOpen = (placement) => {
      if (placement.kind === "created") {
        mountTileSurface(placement.instanceId, OWNER_KEY, undefined);
      }
    };
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    const held = holdReCheck();
    renderMarkdown(handle, `Ask ${CHAT_A_ID} and ${PUBLIC_A} now.`);
    const chips = await screen.findAllByRole("button", {
      name: "Fix the build",
    });
    expect(chips).toHaveLength(2);
    for (const chip of chips) fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(2);
    });
    await held.releaseAndSettle();
    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalled();
    });
    releaseOther();
    expect(everySessionOpen(client)).toBe(true);
    expect(chatInstancesOnCanvas(CHAT_A_ID)).toHaveLength(1);

    const only = mountServingReader(chatInstancesOnCanvas(CHAT_A_ID)[0] ?? "");
    expect(only.hosts[0]).toBe(POOL_HOST_ID);
    only.unmount();

    await waitFor(() => {
      expect(everySessionClosed(client)).toBe(true);
    });
    expectEachRetainReleasedOnce(releases);
  });

  it("opens nothing, says nothing, and lets the chat's state go when the chip is unmounted while the click waits for the peer", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    const signal = reCheckSignal();
    await answered(client, held);
    expect(client.sessions[0]?.closed).toBe(false);

    held.view.unmount();
    expect(signal.aborted).toBe(true);
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
    state(client, "at-rest");

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("opens on the pool without an attach attempt when the negotiated line is below 1.49", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    // The unary manifests say 1.49 for both peers; the stream handshakes say
    // what a subscribe would negotiate.
    for (const hostId of [HOST_ID, POOL_HOST_ID]) {
      recordNegotiatedHostManifest(hostId, {
        "agent.resolveReference": { major: 1, minor: 0 },
        "chat.subscribe": { major: 1, minor: AT_THE_LINE },
      });
    }
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await answered(client, held);

    state(client, "at-rest");

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  describe("with the serving peer's line not known yet", () => {
    /** What the attach attempt on the peer records, where a test says it records anything. */
    function attemptRecords(line: number | null): void {
      mocks.settleAttempt.mockImplementation((hostId) => {
        if (line !== null) servingChatSubscribe(line, hostId);
        return Promise.resolve("settled");
      });
    }

    /** A click on a list chip that is the old lookup's winner, its re-check answered. */
    async function clickWinner(client: FakeStreamClient): Promise<void> {
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await answered(client, held);
    }

    /** A click on a chip the host answered, its re-check answered. */
    async function clickAnswered(client: FakeStreamClient): Promise<void> {
      answerWithPublicId();
      renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
      const chip = await chipOfChatA();
      const askedAtDraw = resolveCalls(mocks.request);
      const held = holdReCheck();
      fireEvent.click(chip);
      await waitFor(() => {
        expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
      });
      await answered(client, held);
    }

    it("opens on the pool before its line is known, keeping the expectation unchecked", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      await clickWinner(client);

      state(client, "at-rest");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
        checked: false,
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    it("runs the attempt on the chat's own host while it is live, for a chip the host answered", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      await clickAnswered(client);

      state(client, "live");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.checked).toBe(
        false,
      );
    });

    it("decides once on the line the attempt records: a peer below the line opens the old lookup's winner without an expectation", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE - 1);
      await clickWinner(client);

      state(client, "live");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("decides once on the line the attempt records: a peer below the line is not checked for a chip the host answered", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE - 1);
      await clickAnswered(client);

      state(client, "live");

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it.each([true, false])(
      "refreshes the task list only when the live agent is absent (%s)",
      async (absent) => {
        const client = serveChat(AT_THE_LINE - 1);
        resetNegotiatedStreamVersions();
        attemptRecords(AT_THE_LINE - 1);
        answerWithPublicId();
        const handle = openEpicListing({ chats: absent ? [] : [CHAT_A] });
        if (!absent) {
          statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
        }
        const listKey = [
          ...hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
          { epicId: OPEN_TASK_ID },
          signedInViewerId(),
          handle.store.getState().ingestFenceIdentity,
        ];
        const readList = vi.fn(() => Promise.resolve([]));
        const list = queryOptions({
          queryKey: listKey,
          queryFn: readList,
          initialData: [],
          staleTime: Infinity,
        });
        function MountedList() {
          useQuery(list);
          return null;
        }
        render(
          <>
            <MountedList />
            {messageIn(handle, `Ask ${PUBLIC_A} now.`)}
          </>,
          { wrapper: Providers },
        );
        const chip = await chipOfChatA();
        const askedAtDraw = resolveCalls(mocks.request);
        const held = holdReCheck();
        fireEvent.click(chip);
        await waitFor(() =>
          expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1),
        );
        await answered(client, held);
        state(client, "live");

        if (absent) {
          await waitFor(() =>
            expect(toastError).toHaveBeenCalledWith(
              "This agent isn’t in this task’s list yet.",
            ),
          );
          expect(mocks.openTile).not.toHaveBeenCalled();
        } else {
          await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
          expect(toastError).not.toHaveBeenCalled();
        }
        expect(readList).toHaveBeenCalledTimes(absent ? 1 : 0);
      },
    );

    it("asks no attempt when the line is already known", async () => {
      const client = serveChat(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await answered(client, held);

      state(client, "live");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
    });

    it.each([
      ["records nothing", () => undefined],
      [
        "records a handshake that names no chat.subscribe line",
        (hostId: string) => {
          recordNegotiatedStreamMethodVersions(
            hostId,
            new Map([["host.status", { major: 1, minor: 0 }]]),
          );
        },
      ],
    ])(
      "opens an ordinary tile, and frees the chip for another press, when the attempt %s",
      async (_title, record) => {
        const client = serveChat(AT_THE_LINE - 1);
        resetNegotiatedStreamVersions();
        mocks.settleAttempt.mockImplementation((hostId) => {
          record(hostId);
          return Promise.resolve("settled");
        });
        await clickWinner(client);

        state(client, "live");

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(toastError).not.toHaveBeenCalled();
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        fireEvent.click(await chipOfChatA());
        await waitFor(() => {
          expect(resolveCalls(mocks.request)).toBe(2);
        });
      },
    );

    it("is not checked when the attempt reports a target that is not shared and records nothing", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      mocks.settleAttempt.mockResolvedValue("not-shared");
      await clickAnswered(client);

      state(client, "live");

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("decides nothing while the attempt is running", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE, hostId);
        return "settled";
      });
      await clickWinner(client);

      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
    });

    it("focuses the agent's proven tile that appeared during an attempt that records no line", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async () => {
        await gate.promise;
        return "settled";
      });
      await clickWinner(client);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      const activeTile = (): string | null => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-open"];
        return canvas === undefined
          ? null
          : collectPanes(canvas.root)[0].activeTabId;
      };
      holdChatTile(OWNER_KEY);
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id: "spec-over-the-chat",
            instanceId: "inst-over-the-chat",
            type: "spec",
            name: "Spec",
            hostId: HOST_ID,
          }),
        );
      });
      expect(activeTile()).toBe("inst-over-the-chat");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => {
        expect(activeTile()).toBe("inst-held");
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens an ordinary tile when the chat moves to the pool while the attempt runs, whatever line the attempt records for the first peer", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE - 1, hostId);
        return "settled";
      });
      await clickWinner(client);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);

      state(client, "at-rest");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
    });

    it("opens an ordinary tile when the chat ends up served by no peer while the attempt runs on its own host, whatever line the attempt records", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      serving.entry = remoteEntry(HOST_ID, null);
      const handle = listedReady();
      act(() => {
        handle.store
          .getState()
          .applyChatRecordEvictions([{ chatId: CHAT_A_ID, evicted: true }]);
      });
      // The tile is continuing the evicted chat on its own host, so the
      // witness answers with that host before any state is heard.
      const releaseHold = holdChatOnItsHost({
        hostId: HOST_ID,
        epicId: OPEN_TASK_ID,
        chatId: CHAT_A_ID,
      });
      try {
        const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
        resetNegotiatedStreamVersions();
        const gate = Promise.withResolvers<void>();
        mocks.settleAttempt.mockImplementation(async (hostId) => {
          await gate.promise;
          servingChatSubscribe(AT_THE_LINE, hostId);
          return "settled";
        });
        await answered(client, held);
        await waitFor(() => {
          expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
        });
        expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);

        // The pool ends the chat's stream before any state, and the tile
        // stops continuing the chat on its own host: nothing serves it now.
        act(() => {
          client.sessions[0]?.emitFatalWithCode(
            "CHAT_NOT_VISIBLE",
            "chat is not published yet",
          );
        });
        act(() => {
          releaseHold();
        });
        await act(async () => {
          gate.resolve();
          await gate.promise;
        });

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(toastError).not.toHaveBeenCalled();
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      } finally {
        releaseHold();
      }
    });

    it("opens an ordinary tile when the chat moves to the pool as the attempt settles, before the click carries on", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      mocks.settleAttempt.mockImplementation((hostId) => {
        servingChatSubscribe(AT_THE_LINE - 1, hostId);
        queueMicrotask(() => {
          state(client, "at-rest");
        });
        return Promise.resolve("settled");
      });
      await clickWinner(client);

      state(client, "live");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("keeps the chat's state retained while the attempt runs, and lets it go once the open is decided", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE, hostId);
        return "settled";
      });
      await clickWinner(client);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(client.sessions[0]?.closed).toBe(false);

      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      // The tile this open creates has not read yet: the state is kept for it.
      expect(client.sessions[0]?.closed).toBe(false);
      mountServingReader(placedInstanceOf(0)).unmount();
      await waitFor(() => {
        expect(client.sessions[0]?.closed).toBe(true);
      });
    });

    it("lets the chat's state go when the chip is unmounted while the attempt runs", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      // Like the real attempt, it settles when its caller aborts.
      mocks.settleAttempt.mockImplementation(async (_hostId, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            resolve();
          });
          void gate.promise.then(() => {
            resolve();
          });
        });
        return "settled";
      });
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await answered(client, held);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(client.sessions[0]?.closed).toBe(false);

      held.view.unmount();

      await waitFor(() => {
        expect(client.sessions[0]?.closed).toBe(true);
      });
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
    });

    it("lets the chat's state go when the open is refused after the attempt", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(null);
      await clickAnswered(client);

      state(client, "live");

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
        );
      });
      expect(client.sessions[0]?.closed).toBe(true);
    });

    it("opens nothing and says nothing when the chip is unmounted while the attempt runs, even if the attempt then records the line", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      let attemptSignal: AbortSignal | null = null;
      mocks.settleAttempt.mockImplementation(async (hostId, signal) => {
        attemptSignal = signal;
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE, hostId);
        return "settled";
      });
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await answered(client, held);
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      held.view.unmount();
      expect((attemptSignal as AbortSignal | null)?.aborted).toBe(true);
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("never lets a refusal of the tile's open clear the expectation, with the chip unmounted and agent roles changed since", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await answered(client, held);
      state(client, "at-rest");
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      expect(filed?.checked).toBe(false);
      held.view.unmount();
      act(() => {
        setAgentRolesEnabled(false);
      });
      const retire = vi.fn();

      renderHook(() =>
        useCloseRefusedAddressOpen({
          poolIdentityMismatch: false,
          tagged: false,
          address: addressOf(CHAT_A_ID),
          instanceId: "observer-tile",
          expectation: readChatOpenExpectation(addressOf(CHAT_A_ID)),
          fatalClose: {
            code: "INCOMPATIBLE",
            reason: "chat.subscribe",
            incompatibleMethods: [
              {
                method: "chat.subscribe",
                clientCanonical: { major: 1, minor: 49 },
                hostCanonical: { major: 1, minor: 48 },
                blocking: "no-bridge",
              },
            ],
            upgradeGuidance: null,
          },
          retire,
        }),
      );

      expect(retire).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBe(filed);
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("a click that cannot go on to an open does not wait for the peer", () => {
    function refuseWith(answer: ReferenceAnswer, expectedNotice: string) {
      return async () => {
        const client = serveChat(AT_THE_LINE - 1);
        const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
        reference.current = answer;

        await held.releaseAndSettle();

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(expectedNotice);
        });
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(client.subscribes).toHaveLength(0);
        expect(mocks.settleAttempt).not.toHaveBeenCalled();
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      };
    }

    it(
      "refuses at once when the re-check answers none",
      refuseWith("none", "No agent you can open matches this reference."),
    );

    it(
      "refuses at once when the re-check answers another address",
      refuseWith(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: "another-chat-9999",
          ownerUserId: OWNER_KEY,
          publicId: PUBLIC_A,
        }),
        "No agent you can open matches this reference.",
      ),
    );

    it(
      "refuses at once when the re-check no longer states the public id",
      refuseWith(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
        }),
        "No agent you can open matches this reference.",
      ),
    );

    it("focuses a tile already open as it is, with no expectation and no wait", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-1", OPEN_TASK_ID, "Task");
      useEpicCanvasStore.getState().openTileInTab(
        "tab-1",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "inst-open",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("inst-open", OWNER_KEY, undefined);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(client.subscribes).toHaveLength(0);
    });
  });

  it("completes a waiting click with an ordinary tile when the pool ends the chat's stream before any state, and frees the chip for another press", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);
    expect(toastError).not.toHaveBeenCalled();

    act(() => {
      client.sessions[0]?.emitFatalWithCode(
        "CHAT_NOT_VISIBLE",
        "chat is not published yet",
      );
    });

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();

    fireEvent.click(await chipOfChatA());
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(2);
    });
  });

  it("lets an evicted machine chat that leaves the evicted set while the click waits decide on its own host, with no state ever heard", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    serving.entry = remoteEntry(HOST_ID, null);
    const handle = listedReady();
    act(() => {
      handle.store
        .getState()
        .applyChatRecordEvictions([{ chatId: CHAT_A_ID, evicted: true }]);
    });
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);
    expect(mocks.openTile).not.toHaveBeenCalled();

    act(() => {
      handle.store
        .getState()
        .applyChatRecordEvictions([{ chatId: CHAT_A_ID, evicted: false }]);
    });

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
    // The tile this open creates has not read yet: the state is kept for it.
    expect(client.sessions[0]?.closed).toBe(false);
    mountServingReader(placedInstanceOf(0)).unmount();
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
  });

  it("reads the task's host when it decides, not before the wait: a chat the list holds with no host of its own collides once the session moved to another host", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const handle = openEpicListing({ chats: [{ ...CHAT_A, hostId: null }] });
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);

    handleHostIds.set(handle, "host-moved-to");
    state(client, "live");

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      );
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("answers from its own host once the chat's host leaves the directory while the click waits", async () => {
    const client = serveChat(AT_THE_LINE - 1);
    const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
    await answered(client, held);

    serving.entry = null;
    act(() => {
      for (const listener of [...serving.directoryListeners]) listener();
    });

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    // The tile this open creates has not read yet: the state is kept for it.
    expect(client.sessions[0]?.closed).toBe(false);
    mountServingReader(placedInstanceOf(0)).unmount();
    await waitFor(() => {
      expect(client.sessions[0]?.closed).toBe(true);
    });
  });
});

describe("a pending re-check and the chip that asked it", () => {
  const SERVING = [
    { minor: BELOW_EXPECTATION, expectation: "none" },
    { minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, expectation: "filed" },
  ] as const;

  it.each(SERVING)(
    "opens once the answer lands while the chip is still drawn (chat.subscribe 1.$minor, expectation $expectation)",
    async ({ minor, expectation }) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, minor);

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "none"
          : "filed",
      ).toBe(expectation);
    },
  );

  it.each(SERVING)(
    "cancels the request and opens nothing once the chip is unmounted (chat.subscribe 1.$minor)",
    async ({ minor }) => {
      const handle = openEpicListing({ chats: [CHAT_A] });
      const held = await clickAndHold(handle, CHAT_A_ID, minor);
      const signal = reCheckSignal();
      expect(signal.aborted).toBe(false);

      held.view.unmount();
      expect(signal.aborted).toBe(true);
      await held.releaseAndSettle();

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    },
  );

  it("has aborted the click by the time a non-discrete commit that replaces the chip lands, before any passive cleanup", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );
    const signal = reCheckSignal();
    const abortedAtCommit: boolean[] = [];

    startTransition(() => {
      held.view.rerender(
        <InTheChipsPlace
          onCommitted={() => abortedAtCommit.push(signal.aborted)}
        />,
      );
    });

    // The first report is the commit's own layout pass, which no passive
    // cleanup precedes; StrictMode's replay of it comes after them.
    expect(abortedAtCommit[0]).toBe(true);
    await held.releaseAndSettle();
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("says nothing for a host refusal that lands after the chip is unmounted", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );
    reference.current = "unauthorized";

    held.view.unmount();
    await held.releaseAndSettle();

    expect(toastError).not.toHaveBeenCalled();
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("opens nothing, and says nothing, once the chat's row is removed while the re-check is pending", async () => {
    const handle = openEpicListing({ chats: [CHAT_A] });
    const held = await clickAndHold(
      handle,
      CHAT_A_ID,
      CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    );

    act(() => {
      handle.store.setState({ chats: { allIds: [], byId: {} } });
    });
    expect(screen.queryByRole("button", { name: "Fix the build" })).toBeNull();
    await held.releaseAndSettle();

    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });
});
