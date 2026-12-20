import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  mountLiveSurface,
  type MountedLiveSurface,
} from "@/lib/chats/__tests__/mounted-surface-fixtures";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  AgentFocusRequestEffects,
  useRouteFocusRequest,
  type RouteFocusRequest,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  __resetChatOpenExpectationsForTests,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  installChatOpenExpectation,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "@/components/chat/located-agent-open";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { createMemoryHistory } from "@tanstack/react-router";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import {
  markExplicitNestedFocusIntent,
  markReturnedToNestedFocusRequest,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";
import type { ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  makeSelectActiveEpicArtifactId,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { markOptionalFocusRequest } from "@/lib/optional-focus-requests";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";

/**
 * The route's focus sync with the question it waits on both real: a route that
 * names an agent by its public id (`focusAgentPublicId`) is asked about by
 * `AgentFocusRequestEffects`, mounted beside the sync as the route's session
 * body mounts it, and the sync opens, waits or refuses by what it published.
 * Only the host's answer, and the surfaces around the canvas, are supplied.
 * A bare id's own cases are `route-focus-opens-requested-artifact.test.tsx`.
 */

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: "spec" | "chat";
  readonly hostId: string;
}

const HOST_ID = "host-1";
const SIBLING_HOST_ID = "host-sibling";
const EPIC_ID = "route-focus-epic";
const OTHER_TASK_ID = "route-focus-elsewhere";
const TAB_ID = "route-focus-tab";
const OTHER_TAB_ID = "route-focus-other-tab";
const PUBLIC_ID = "agt-public-1";
const CHAT_ID = "chat-storage-1";
const OWNER_KEY = "owner-key-1";
const BYSTANDER_ID = "artifact-bystander";

const recordsStore = vi.hoisted(() => {
  let records: ReadonlyArray<TestRecord> = [];
  const listeners = new Set<() => void>();
  return {
    get: () => records,
    set(next: ReadonlyArray<TestRecord>): void {
      records = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

/** Whether the task's snapshot has loaded: the route reads it through the mocked selector. */
const snapshotGate = vi.hoisted(() => {
  let loaded = true;
  const listeners = new Set<() => void>();
  const publish = (next: boolean): void => {
    loaded = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => loaded,
    /** Holds the snapshot back until the returned release is called, as a slow host would. */
    hold(): () => void {
      publish(false);
      return () => publish(true);
    },
    reset: () => publish(true),
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

/** Whether the task's chat list has answered: the route reads it through the mocked selector. */
const listAnswered = vi.hoisted(() => {
  let answered = true;
  const listeners = new Set<() => void>();
  return {
    get: () => answered,
    set(next: boolean): void {
      answered = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const hostMocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  return {
    request,
    client: {
      getActiveHostId: () => "host-1",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
    navigate: vi.fn(() => Promise.resolve() as Promise<unknown>),
  };
});

// The session's host client: only the host's answer is supplied.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hostMocks.client,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  let router: {
    readonly history: object;
    readonly navigate: typeof hostMocks.navigate;
    readonly state: {
      readonly location: { readonly pathname: string; readonly search: object };
    };
  } | null = null;
  return {
    ...actual,
    useNavigate: () => hostMocks.navigate,
    // One object for every render, as the real router is: the route's opening
    // effect lists it, and a fresh one each render would re-run that effect on
    // every render whatever else changed.
    useRouter: () => {
      router ??= {
        history: {},
        navigate: hostMocks.navigate,
        state: {
          location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} },
        },
      };
      return router;
    },
  };
});

// Every install the route makes goes through the real one; only the calls are kept.
vi.mock("@/lib/chats/chat-open-expectations", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/chats/chat-open-expectations")>();
  return {
    ...actual,
    installChatOpenExpectation: vi.fn(actual.installChatOpenExpectation),
  };
});

vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => null,
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-1",
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-reactive-host-readiness")
  >()),
  useReactiveHostReadiness: () => ({
    hostId: "host-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatList: () => ({
      data: { chats: [] as ReadonlyArray<CloudChatSummary> },
      isEnabled: true,
      isSuccess: true,
      isError: false,
      isPending: false,
      isFetching: false,
      error: null,
    }),
  };
});

vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<TestRecord> =>
    useSyncExternalStore(recordsStore.subscribe, recordsStore.get),
  useEpicChatRecordListAuthoritative: () =>
    useSyncExternalStore(listAnswered.subscribe, listAnswered.get),
  useEpicChatRecordListFailed: () => false,
  useEpicLastFocusedArtifactId: () => null,
  useEpicSnapshotLoaded: () =>
    useSyncExternalStore(snapshotGate.subscribe, snapshotGate.get),
}));

function agentAnswer(taskId: string): ReferencedAgent {
  return {
    identity: { taskId, chatId: CHAT_ID, ownerUserId: OWNER_KEY },
    ownerHostId: HOST_ID,
    publicId: PUBLIC_ID,
    title: "Fix the build",
  };
}

/** Answers the question at once, or holds it until the returned function is called. */
function holdAnswer(agent: ReferencedAgent): () => void {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  hostMocks.request.mockImplementation(async () => {
    await held;
    return { result: { match: "agent", agent } };
  });
  return release;
}

function answerNow(agent: ReferencedAgent): void {
  hostMocks.request.mockImplementation(() =>
    Promise.resolve({ result: { match: "agent", agent } }),
  );
}

function openTiles(): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile === undefined ? [] : [tile];
    }),
  );
}

/** Resolves in the commit that first shows the route its request is no longer asking. */
let routeAnswered: PromiseWithResolvers<void>;

/**
 * Waits for the route to hold its answer. {@link RouteAnswerSignal}'s effect
 * runs in the same flush as the route's own opening effect, so the route has
 * handled the answer once this returns.
 */
async function answerHandled(): Promise<void> {
  await act(async () => {
    await routeAnswered.promise;
  });
}

/** The request as the route's answer signal last saw it. */
const seenRequest: { latest: RouteFocusRequest | null } = { latest: null };

function RouteAnswerSignal(props: {
  readonly intent: EpicRouteFocusIntent;
}): null {
  const { intent } = props;
  const request = useRouteFocusRequest({
    epicId: intent.epicId,
    tabId: intent.tabId,
    focusArtifactId: intent.focusArtifactId,
    focusAgentPublicId: intent.focusAgentPublicId,
    focusedAt: intent.focusedAt,
    activeArtifactId: null,
    activeArtifactRef: null,
    boundHostId: null,
  });
  const { asking } = request;
  useEffect(() => {
    seenRequest.latest = request;
  }, [request]);
  useEffect(() => {
    if (!asking) routeAnswered.resolve();
  }, [asking]);
  return null;
}

function activeArtifactId(): string | null {
  return makeSelectActiveEpicArtifactId(TAB_ID)(useEpicCanvasStore.getState());
}

const INTENT: EpicRouteFocusIntent = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  focusedAt: 1,
  focusArtifactId: undefined,
  focusAgentPublicId: PUBLIC_ID,
  focusThreadId: undefined,
  focusPaneId: undefined,
  focusTileInstanceId: undefined,
};

/** A change to the canvas, or to the expectations, made between the answer's publication and the route's open. */
interface TileLeaving {
  /** The request, as the commit first shows it, that sets the change off. */
  readonly when: (request: RouteFocusRequest) => boolean;
  readonly happens: () => void;
}

/** What the route also mounts: set by the tests that change something between the answer and the open. */
const tileLeaves: { armed: TileLeaving | null } = { armed: null };

/**
 * Makes `leaving` happen in the commit that first shows the request as
 * `leaving.when` says. A child's effects run before its parent's, so this lands
 * after the answer is published and before the route's own opening effect
 * reads the canvas.
 */
function TileLeaves(props: {
  readonly intent: EpicRouteFocusIntent;
  readonly leaving: TileLeaving;
}): null {
  const { intent, leaving } = props;
  const request = useRouteFocusRequest({
    epicId: intent.epicId,
    tabId: intent.tabId,
    focusArtifactId: intent.focusArtifactId,
    focusAgentPublicId: intent.focusAgentPublicId,
    focusedAt: intent.focusedAt,
    activeArtifactId: null,
    activeArtifactRef: null,
    boundHostId: null,
  });
  const happened = useRef(false);
  useEffect(() => {
    if (happened.current || !leaving.when(request)) return;
    happened.current = true;
    leaving.happens();
  }, [request, leaving]);
  return null;
}

const beforePublication: { armed: (() => void) | null } = { armed: null };

function BeforeFocusPublication(): null {
  useLayoutEffect(() => {
    const change = beforePublication.armed;
    beforePublication.armed = null;
    change?.();
  }, []);
  return null;
}

/** The answer opens, and the open states an expectation. */
function answerStatesExpectation(request: RouteFocusRequest): boolean {
  return request.agentAnswer !== null && request.agentAnswer.expected !== null;
}

function closeTileIn(tabId: string, instanceId: string): void {
  const store = useEpicCanvasStore.getState();
  const canvas = store.canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  store.closeCanvasTab(tabId, pane.id, instanceId);
}

/** The route's sync, and the component that asks for the agent it names. */
function Route(props: { readonly intent: EpicRouteFocusIntent }): ReactNode {
  useEpicRouteSynchronization(props.intent);
  return props.intent.focusAgentPublicId !== undefined &&
    props.intent.focusArtifactId === undefined ? (
    <>
      {beforePublication.armed === null ? null : <BeforeFocusPublication />}
      <AgentFocusRequestEffects
        epicId={props.intent.epicId}
        tabId={props.intent.tabId}
        publicId={props.intent.focusAgentPublicId}
        focusedAt={props.intent.focusedAt}
      />
      {tileLeaves.armed === null ? null : (
        <TileLeaves intent={props.intent} leaving={tileLeaves.armed} />
      )}
      <RouteAnswerSignal intent={props.intent} />
    </>
  ) : null;
}

/** The record of the chat the host is converting from a terminal agent. */
function convertingRecord(): ChatRecordSummaryV17 {
  return {
    chatId: CHAT_ID,
    ownerUserId: "owner-key-1",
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

const mountedBodies = new Map<string, MountedLiveSurface>();

/** The tile `instanceId`'s body is mounted live and shows `shown`. */
function mountTileSurface(instanceId: string, shown: string): void {
  mountedBodies.get(instanceId)?.unmount();
  mountedBodies.set(
    instanceId,
    mountLiveSurface({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
      instanceId,
      ownerTag: undefined,
      shownOwnerUserId: shown,
      viewerUserId: "user-test",
    }),
  );
}

/** The notices the person sees: one toast per distinct message and id, however often it was raised. */
function distinctNotices(): string[] {
  return [
    ...new Set(
      toastError.mock.calls.map(([message, options]) =>
        JSON.stringify([message, options?.id]),
      ),
    ),
  ];
}

function chatTile(instanceId: string): EpicArtifactRef {
  return makeOpenableNodeRef({
    id: CHAT_ID,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
}

/** The open task's store listing the one chat of the answer, so the task lists that agent. */
function listTheChat(handle: OpenEpicStoreHandle): void {
  listChatForOwner(handle, OWNER_KEY);
}

function listChatForOwner(handle: OpenEpicStoreHandle, owner: string): void {
  handle.store.setState({
    chats: {
      allIds: [CHAT_ID],
      byId: {
        [CHAT_ID]: {
          ...chatProjection(CHAT_ID, "Fix the build"),
          userId: owner,
          hostId: HOST_ID,
        },
      },
    },
  });
}

const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID, hostId: HOST_ID };

function expectationOfTheChat() {
  return readChatOpenExpectation(CHAT_ADDRESS);
}

/** The tiles open in the tab `tabId`, by instance. */
function instancesIn(tabId: string): string[] {
  return Object.keys(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

let queryClient: QueryClient;
const toastError = vi.spyOn(toast, "error");

function mount(intent: EpicRouteFocusIntent): void {
  mountWith(intent, () => undefined);
}

/**
 * `prepare` sets up the open task's store before the route mounts. Returns the
 * route's next navigation: the same mounted route, given another intent.
 */
function mountWith(
  intent: EpicRouteFocusIntent,
  prepare: (handle: OpenEpicStoreHandle) => void,
): (next: EpicRouteFocusIntent) => void {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handleHostIds.set(handle, HOST_ID);
  prepare(handle);
  return mountHandle(intent, handle);
}

/** The route mounted over the open task's `handle`; returns its next navigation. */
function mountHandle(
  intent: EpicRouteFocusIntent,
  handle: OpenEpicStoreHandle,
): (next: EpicRouteFocusIntent) => void {
  return mountSwappable(intent, handle).navigate;
}

/** The route mounted over `handle`, which can be navigated and, in place, handed another task handle. */
function mountSwappable(
  intent: EpicRouteFocusIntent,
  handle: OpenEpicStoreHandle,
): {
  readonly navigate: (next: EpicRouteFocusIntent) => void;
  readonly swap: (next: OpenEpicStoreHandle) => void;
} {
  let at = intent;
  let held = handle;
  const route = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={held}>
        <Route intent={at} />
      </EpicSessionContext>
    </QueryClientProvider>
  );
  const view = render(route());
  return {
    navigate: (next) => {
      at = next;
      view.rerender(route());
    },
    swap: (next) => {
      held = next;
      view.rerender(route());
    },
  };
}

beforeEach(() => {
  routeAnswered = Promise.withResolvers<void>();
  seenRequest.latest = null;
  mountedBodies.clear();
  tileLeaves.armed = null;
  beforePublication.armed = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Route");
  recordsStore.set([]);
  snapshotGate.reset();
  listAnswered.set(true);
  hostMocks.navigate.mockClear();
  toastError.mockClear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  resetNestedFocusNavigationIntentsForTests();
  __resetChatOpenExpectationsForTests();
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  // The line a subscribe on the chat's host negotiates, from its stream
  // handshake: an open that states the expectation is decided on it.
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      [
        "chat.subscribe",
        { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
      ],
    ]),
  );
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  hostMocks.request.mockReset();
  vi.mocked(installChatOpenExpectation).mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a route that names an agent by its public id", () => {
  it("opens one tile at the answered agent's address and files the expectation the tile states", async () => {
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(openTiles()[0]).toMatchObject({ type: "chat", hostId: HOST_ID });
    expect(activeArtifactId()).toBe(CHAT_ID);
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
  });

  it("opens for a second public-id request with the same focusedAt that resolves to the same chat", async () => {
    answerNow(agentAnswer(EPIC_ID));
    const navigateTo = mountWith(INTENT, () => undefined);
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    act(() => {
      closeTileIn(TAB_ID, openTiles()[0].instanceId);
    });
    expect(openTiles()).toEqual([]);

    navigateTo({ ...INTENT, focusAgentPublicId: PUBLIC_ID.toUpperCase() });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(hostMocks.request).toHaveBeenCalledTimes(2);
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["the exact spelling", PUBLIC_ID],
    ["the spelling in capitals", PUBLIC_ID.toUpperCase()],
    ["a mixed spelling", "Agt-Public-1"],
  ])(
    "opens the answered agent's tile and files the expectation for the carried public id in %s",
    async (_spelling, carried) => {
      answerNow(agentAnswer(EPIC_ID));

      mount({ ...INTENT, focusAgentPublicId: carried });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(activeArtifactId()).toBe(CHAT_ID);
      expect(
        readChatOpenExpectation({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: HOST_ID,
        }),
      ).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      });
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("saves the opened tab without the owner: what the canvas persists names the chat and never its owner", async () => {
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });

    const state = useEpicCanvasStore.getState();
    const partialize = useEpicCanvasStore.persist.getOptions().partialize;
    if (partialize === undefined) throw new Error("the canvas persists state");
    const saved = JSON.stringify(partialize(state));
    expect(saved).toContain(CHAT_ID);
    expect(saved).not.toContain(OWNER_KEY);
  });

  it("waits while the question is out, so the landing opens nothing else first, then opens once on the answer", async () => {
    recordsStore.set([
      {
        id: BYSTANDER_ID,
        parentId: null,
        name: "Bystander",
        type: "spec",
        hostId: HOST_ID,
      },
    ]);
    const release = holdAnswer(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(hostMocks.request).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(openTiles()).toEqual([]);

    await act(async () => {
      release();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(hostMocks.request).toHaveBeenCalledTimes(1);
    expect(hostMocks.request).toHaveBeenCalledWith(
      "agent.resolveReference",
      { taskId: EPIC_ID, text: PUBLIC_ID },
      expect.anything(),
    );
  });

  it("opens and navigates to nothing when the active tab already is the agent at that address", async () => {
    // The viewer's own list holds the agent, so the sweep that closes tiles
    // with no record leaves its tile alone while the question is out.
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-same",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    mountTileSurface("inst-same", OWNER_KEY);
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(hostMocks.request).toHaveBeenCalledTimes(1);
    });
    await answerHandled();

    expect(openTiles().map((tile) => tile.instanceId)).toEqual(["inst-same"]);
    // The landing would replace the route's entry to name a tile that is
    // already the active one.
    expect(hostMocks.navigate).not.toHaveBeenCalled();
  });

  it("refuses an answer naming another task with a notice, and lets the landing proceed", async () => {
    recordsStore.set([
      {
        id: BYSTANDER_ID,
        parentId: null,
        name: "Bystander",
        type: "spec",
        hostId: HOST_ID,
      },
    ]);
    answerNow(agentAnswer(OTHER_TASK_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This reference now points to a different agent.",
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  /** The tile at the address was opened under `held`, which a peer has checked. */
  function holdCheckedExpectation(
    held: { readonly ownerUserId: string; readonly publicId: string },
    askedText: string,
  ): ChatOpenExpectationEntry {
    installChatOpenExpectation(CHAT_ADDRESS, held, askedText);
    const entry = expectationOfTheChat();
    if (entry === null) throw new Error("the expectation was not filed");
    markChatOpenExpectationChecked(CHAT_ADDRESS, entry.token);
    const checked = expectationOfTheChat();
    if (checked === null) throw new Error("the expectation was lost");
    return checked;
  }

  describe("with the agent's chat listed by the task and its tile open in the route's tab, beside another tile", () => {
    /** The tab holds the chat's tile, then the bystander's, which is the one active; a second tab of the task is open behind it. */
    function seedTabsHoldingTheChat(shown: string): void {
      recordsStore.set([
        {
          id: CHAT_ID,
          parentId: null,
          name: "Fix the build",
          type: "chat",
          hostId: HOST_ID,
        },
        {
          id: BYSTANDER_ID,
          parentId: null,
          name: "Bystander",
          type: "spec",
          hostId: HOST_ID,
        },
      ]);
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId(OTHER_TAB_ID, EPIC_ID, "Other");
      store.openTileInTab(TAB_ID, chatTile("inst-in-the-tab"));
      mountTileSurface("inst-in-the-tab", shown);
      store.openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: BYSTANDER_ID,
          instanceId: "inst-bystander",
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );
      store.setActiveTab(TAB_ID);
    }

    it("focuses that tile as it is: no new tile, no expectation", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      expect(instancesIn(TAB_ID).sort()).toEqual([
        "inst-bystander",
        "inst-in-the-tab",
      ]);
      expect(instancesIn(OTHER_TAB_ID)).toEqual([]);
      expect(expectationOfTheChat()).toBeNull();
    });

    it("does not publish reuse when a layout effect replaces the listed owner before publication", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      answerNow(agentAnswer(EPIC_ID));
      // Prime this request's cache, so the next mount renders the answer
      // before its sibling layout effect publishes the new list.
      mountWith(INTENT, listTheChat);
      await waitFor(() => expect(activeArtifactId()).toBe(CHAT_ID));
      cleanup();
      const canvas = useEpicCanvasStore.getState();
      canvas.openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: BYSTANDER_ID,
          instanceId: "inst-bystander",
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );

      const reuse = vi.fn();
      mountWith(INTENT, (handle) => {
        listTheChat(handle);
        beforePublication.armed = () =>
          listChatForOwner(handle, "owner-key-other");
        tileLeaves.armed = {
          when: (request) => request.agentAnswer?.expected === null,
          happens: reuse,
        };
      });

      await answerHandled();
      expect(beforePublication.armed).toBeNull();
      expect(reuse).not.toHaveBeenCalled();
      expect(activeArtifactId()).toBe(BYSTANDER_ID);
      expect(toastError).toHaveBeenCalled();
    });

    it("leaves focus and its key alone when the list changes after a reuse answer", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      answerNow(agentAnswer(EPIC_ID));
      let restoreOwner = (): void => {
        throw new Error("no handle for the route");
      };
      mountWith(INTENT, (handle) => {
        listTheChat(handle);
        restoreOwner = () => listTheChat(handle);
        tileLeaves.armed = {
          when: (request) => request.agentAnswer?.expected === null,
          happens: () => listChatForOwner(handle, "owner-key-other"),
        };
      });

      await answerHandled();
      expect(activeArtifactId()).toBe(BYSTANDER_ID);
      expect(toastError).toHaveBeenCalledWith(
        "This agent could not be identified",
        expect.anything(),
      );
      expect(expectationOfTheChat()).toBeNull();

      act(restoreOwner);
      await waitFor(() => expect(activeArtifactId()).toBe(CHAT_ID));
    });

    it("leaves focus and its key alone when the mounted body's connection moves past its baseline after a reuse answer, then focuses once on a current baseline", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      answerNow(agentAnswer(EPIC_ID));
      const session = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        { chatId: CHAT_ID, tileInstanceId: "inst-in-the-tab" },
        HOST_ID,
      );
      if (session === null) throw new Error("the body has no session");
      // The route's own request after the answer is published and before it places.
      tileLeaves.armed = {
        when: (request) => request.agentAnswer?.expected === null,
        happens: () => {
          session.store.setState((state) => ({
            connectionEpoch: state.connectionEpoch + 1,
          }));
        },
      };
      let focusedOnTheChat = 0;
      const stopWatching = useEpicCanvasStore.subscribe((state, previous) => {
        const now = state.canvasByTabId[TAB_ID]?.root;
        const before = previous.canvasByTabId[TAB_ID]?.root;
        if (now !== before && activeArtifactId() === CHAT_ID) {
          focusedOnTheChat += 1;
        }
      });
      onTestFinished(stopWatching);

      mountWith(INTENT, listTheChat);

      await answerHandled();
      await waitFor(() => {
        const { connectionEpoch, transcriptBaselineEpoch } =
          session.store.getState();
        expect(connectionEpoch).toBeGreaterThan(transcriptBaselineEpoch);
      });
      expect(session.store.getState().snapshotLoaded).toBe(true);
      expect(activeArtifactId()).toBe(BYSTANDER_ID);
      expect(expectationOfTheChat()).toBeNull();
      expect(instancesIn(TAB_ID).sort()).toEqual([
        "inst-bystander",
        "inst-in-the-tab",
      ]);

      act(() => {
        session.store.setState((state) => ({
          transcriptBaselineEpoch: state.connectionEpoch,
        }));
      });

      await waitFor(() => expect(activeArtifactId()).toBe(CHAT_ID));
      expect(focusedOnTheChat).toBe(1);
      expect(expectationOfTheChat()).toBeNull();
      expect(instancesIn(TAB_ID).sort()).toEqual([
        "inst-bystander",
        "inst-in-the-tab",
      ]);
    });

    it.each([
      [
        "another owner's",
        { ownerUserId: "owner-key-other", publicId: PUBLIC_ID },
      ],
      [
        "the same owner's, for another public id",
        { ownerUserId: OWNER_KEY, publicId: "agt-public-other" },
      ],
    ])(
      "focuses nothing when %s expectation is held at the address, which the tile's body shows: the active tile and the entry are as they were, and the refusal is said once",
      async (_name, contradicting) => {
        // The tile's body shows the owner the entry names, so the entry is admitted.
        seedTabsHoldingTheChat(contradicting.ownerUserId);
        const held = holdCheckedExpectation(
          contradicting,
          contradicting.publicId,
        );
        const tilesBefore = instancesIn(TAB_ID).sort();
        answerNow(agentAnswer(EPIC_ID));

        mountWith(INTENT, listTheChat);

        await answerHandled();
        await act(async () => {
          await Promise.resolve();
        });
        expect(activeArtifactId()).toBe(BYSTANDER_ID);
        expect(instancesIn(TAB_ID).sort()).toEqual(tilesBefore);
        expect(instancesIn(OTHER_TAB_ID)).toEqual([]);
        expect(expectationOfTheChat()).toEqual(held);
        expect(distinctNotices()).toHaveLength(1);
      },
    );

    it("still focuses the reused tile when the expectation held at the address names the answered agent, and leaves it as it was", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      const held = holdCheckedExpectation(
        { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID.toUpperCase() },
        PUBLIC_ID,
      );
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      expect(instancesIn(TAB_ID).sort()).toEqual([
        "inst-bystander",
        "inst-in-the-tab",
      ]);
      expect(expectationOfTheChat()).toEqual(held);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens a new tile with the expectation filed when that tile leaves the tab after the answer reused it and before the route opens it, and never opens one unexpected", async () => {
      seedTabsHoldingTheChat(OWNER_KEY);
      // The tile that moves to the other tab keeps a mounted body there.
      mountTileSurface("inst-moved", OWNER_KEY);
      tileLeaves.armed = {
        when: (request) => request.agentAnswer?.expected === null,
        happens: () => {
          useEpicCanvasStore
            .getState()
            .openTileInTab(OTHER_TAB_ID, chatTile("inst-moved"));
          closeTileIn(TAB_ID, "inst-in-the-tab");
        },
      };
      // Whatever the canvas holds at any moment: a chat tile in the route's
      // tab is never there without its expectation, unless it is the tile
      // the tab held from the start.
      const unexpected: string[] = [];
      const stopWatching = useEpicCanvasStore.subscribe((state) => {
        for (const instanceId of Object.keys(
          state.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {},
        )) {
          if (
            instanceId !== "inst-in-the-tab" &&
            instanceId !== "inst-bystander" &&
            expectationOfTheChat() === null
          ) {
            unexpected.push(instanceId);
          }
        }
      });
      onTestFinished(stopWatching);
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      stopWatching();
      expect(unexpected).toEqual([]);
      expect(instancesIn(OTHER_TAB_ID)).toEqual(["inst-moved"]);
      const placed = instancesIn(TAB_ID).filter(
        (instanceId) => instanceId !== "inst-bystander",
      );
      expect(placed).toHaveLength(1);
      expect(placed).not.toContain("inst-in-the-tab");
      expect(expectationOfTheChat()).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      });
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("with the agent's chat listed by the task and its only tile open in another header tab", () => {
    const OTHER_TAB_TILE = "inst-in-the-other-tab";
    const OWNED = { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID };

    /** The route's tab holds only another tile, active; the chat's tile is open in a second tab of the task. */
    function seedChatOnlyInAnotherTab(shown: string): void {
      recordsStore.set([
        {
          id: CHAT_ID,
          parentId: null,
          name: "Fix the build",
          type: "chat",
          hostId: HOST_ID,
        },
        {
          id: BYSTANDER_ID,
          parentId: null,
          name: "Bystander",
          type: "spec",
          hostId: HOST_ID,
        },
      ]);
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId(OTHER_TAB_ID, EPIC_ID, "Other");
      store.openTileInTab(OTHER_TAB_ID, chatTile(OTHER_TAB_TILE));
      mountTileSurface(OTHER_TAB_TILE, shown);
      store.openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: BYSTANDER_ID,
          instanceId: "inst-bystander",
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );
      store.setActiveTab(TAB_ID);
    }

    it("opens the listed chat in the destination tab when its connection cannot check the public ID", async () => {
      seedChatOnlyInAnotherTab(OWNER_KEY);
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1 },
          ],
        ]),
      );
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => expect(activeArtifactId()).toBe(CHAT_ID));
      expect(instancesIn(OTHER_TAB_ID)).toEqual([OTHER_TAB_TILE]);
      expect(instancesIn(TAB_ID)).toHaveLength(2);
      expect(expectationOfTheChat()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("installs the expectation for the new tile where it opens, once, though the other tab's tile closed after the answer was published", async () => {
      seedChatOnlyInAnotherTab(OWNER_KEY);
      tileLeaves.armed = {
        when: answerStatesExpectation,
        happens: () => {
          closeTileIn(OTHER_TAB_ID, OTHER_TAB_TILE);
        },
      };
      // What the registry reads for the address whenever a chat tile of it is
      // on the route's tab: the expectation its first subscribe states.
      const heldAtPlacement: Array<ChatOpenExpectationEntry | null> = [];
      const stopWatching = useEpicCanvasStore.subscribe((state) => {
        const placed = Object.values(
          state.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {},
        ).some((ref) => ref?.id === CHAT_ID);
        if (placed) heldAtPlacement.push(expectationOfTheChat());
      });
      onTestFinished(stopWatching);
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      const installed = expectationOfTheChat();
      const navigations = hostMocks.navigate.mock.calls.length;
      // The route's own install notified the store and re-ran its opening
      // effect through the entry it reads: let that settle.
      await answerHandled();
      await act(async () => {
        await Promise.resolve();
      });
      stopWatching();
      expect(expectationOfTheChat()?.token).toBe(installed?.token);
      expect(hostMocks.navigate.mock.calls).toHaveLength(navigations);
      expect(
        new Set(
          instancesIn(TAB_ID).filter(
            (instanceId) => instanceId !== "inst-bystander",
          ),
        ).size,
      ).toBe(1);
      expect(instancesIn(OTHER_TAB_ID)).toEqual([]);
      expect(
        instancesIn(TAB_ID).filter(
          (instanceId) => instanceId !== "inst-bystander",
        ),
      ).toHaveLength(1);
      expect(heldAtPlacement.length).toBeGreaterThan(0);
      for (const held of heldAtPlacement) {
        expect(held).toMatchObject({ expected: OWNED, askedText: PUBLIC_ID });
      }
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens nothing, spends nothing and leaves a different expectation held first byte for byte as it was, and opens on its own, installing its own, once that one goes with its tile", async () => {
      seedChatOnlyInAnotherTab("owner-key-2");
      const held = holdCheckedExpectation(
        { ownerUserId: "owner-key-2", publicId: "agt-public-2" },
        "agt-public-2",
      );
      expect(held.checked).toBe(true);
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);
      await answerHandled();

      expect(instancesIn(TAB_ID)).toEqual(["inst-bystander"]);
      expect(instancesIn(OTHER_TAB_ID)).toEqual([OTHER_TAB_TILE]);
      expect(expectationOfTheChat()).toEqual(held);
      // The refusal is said once, under the request's own id.
      expect(distinctNotices()).toHaveLength(1);
      expect(String(toastError.mock.calls[0]?.[1]?.id)).toMatch(
        /^agent-focus-refused:/,
      );

      // Nothing else happens: that entry goes with the last tile at the
      // address, the refusal is decided again, and the key was not spent.
      act(() => {
        closeTileIn(OTHER_TAB_ID, OTHER_TAB_TILE);
      });

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      expect(expectationOfTheChat()).toMatchObject({
        expected: OWNED,
        askedText: PUBLIC_ID,
        checked: false,
      });
    });

    it("joins an equal expectation held first, even asked by another text and already checked, and leaves it byte for byte as it was", async () => {
      seedChatOnlyInAnotherTab(OWNER_KEY);
      const held = holdCheckedExpectation(OWNED, "an earlier spelling");
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      await answerHandled();
      expect(expectationOfTheChat()).toEqual(held);
      expect(held).toMatchObject({
        checked: true,
        askedText: "an earlier spelling",
      });
      expect(instancesIn(OTHER_TAB_ID)).toEqual([OTHER_TAB_TILE]);
      expect(
        instancesIn(TAB_ID).filter(
          (instanceId) => instanceId !== "inst-bystander",
        ),
      ).toHaveLength(1);
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  it("opens nothing, leaves no expectation at the address and settles, when the chat starts converting between the answer and the open", async () => {
    let session: OpenEpicStoreHandle | null = null;
    tileLeaves.armed = {
      when: answerStatesExpectation,
      happens: () => {
        session?.store.setState({
          chats: {
            allIds: [CHAT_ID],
            byId: {
              [CHAT_ID]: {
                ...chatProjection(CHAT_ID, "Fix the build"),
                userId: OWNER_KEY,
                hostId: HOST_ID,
                pendingMove: true,
              },
            },
          },
        });
      },
    };
    vi.mocked(installChatOpenExpectation).mockClear();
    // Every canvas change: a tile at the address is never there at any moment.
    const placed: string[] = [];
    const stopWatching = useEpicCanvasStore.subscribe((state) => {
      for (const ref of Object.values(
        state.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {},
      )) {
        if (ref?.id === CHAT_ID) placed.push(ref.instanceId);
      }
    });
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, (handle) => {
      session = handle;
      getOpenEpicRegistry().acquire(EPIC_ID, () => handle);
    });
    onTestFinished(() => {
      stopWatching();
      getOpenEpicRegistry().release(EPIC_ID, "discard", null);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        AGENT_NOT_IDENTIFIED_NOTICE,
        expect.anything(),
      );
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(placed).toEqual([]);
    expect(instancesIn(TAB_ID)).toEqual([]);
    expect(expectationOfTheChat()).toBeNull();
    // The pending status is re-read before anything is published, so the route
    // may file nothing at all; whatever it filed is gone, and only the
    // not-identified notice is said, and no checked-open notice.
    expect(toastError).toHaveBeenCalled();
    expect(
      toastError.mock.calls.every(
        ([message]) => message === AGENT_NOT_IDENTIFIED_NOTICE,
      ),
    ).toBe(true);
  });

  it("opens nothing and files no expectation when a tile of another owner arrives at the address between the answer and the open: the route installs nothing, and the request names the other open agent", async () => {
    tileLeaves.armed = {
      when: answerStatesExpectation,
      happens: () => {
        useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
          ...chatTile("inst-of-another-owner"),
          ownerUserId: "owner-key-other",
        });
      },
    };
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    vi.mocked(installChatOpenExpectation).mockClear();
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, listTheChat);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
        expect.anything(),
      );
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    // Only the tile of the other owner is on the canvas, as it arrived.
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
          ?.tilesByInstanceId ?? {},
      ).map((ref) => (ref?.type === "chat" ? ref.ownerUserId : undefined)),
    ).toEqual(["owner-key-other"]);
    expect(expectationOfTheChat()).toBeNull();
    expect(vi.mocked(installChatOpenExpectation)).not.toHaveBeenCalled();
    expect(distinctNotices()).toHaveLength(1);
  });

  it("files no expectation, installs none and names the other open agent, when a tile of another owner is already open at the address in another header tab: the other tab's tile and the active tab are as they were", async () => {
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB_ID, EPIC_ID, "Other");
    store.openTileInTab(OTHER_TAB_ID, {
      ...chatTile("inst-of-another-owner"),
      ownerUserId: "owner-key-other",
    });
    store.setActiveTab(TAB_ID);
    vi.mocked(installChatOpenExpectation).mockClear();
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, listTheChat);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
        expect.anything(),
      );
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[OTHER_TAB_ID]
          ?.tilesByInstanceId ?? {},
      ),
    ).toEqual(["inst-of-another-owner"]);
    expect(useEpicCanvasStore.getState().activeTabId).toBe(TAB_ID);
    expect(expectationOfTheChat()).toBeNull();
    expect(vi.mocked(installChatOpenExpectation)).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("says only the request's own refusal when a tile of another owner forfeits the route's filing before its open places", async () => {
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    const actual = await vi.importActual<
      typeof import("@/lib/chats/chat-open-expectations")
    >("@/lib/chats/chat-open-expectations");
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(OTHER_TAB_ID, EPIC_ID, "Other");
    store.setActiveTab(TAB_ID);
    // The route's filing is installed; before its open places the tile, a
    // tile of another owner arrives at the address in another header tab.
    vi.mocked(installChatOpenExpectation).mockImplementationOnce(
      (address, expected, askedText) => {
        const install = actual.installChatOpenExpectation(
          address,
          expected,
          askedText,
        );
        useEpicCanvasStore.getState().openTileInTab(OTHER_TAB_ID, {
          ...chatTile("inst-of-another-owner"),
          ownerUserId: "owner-key-other",
        });
        return install;
      },
    );
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, listTheChat);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
        expect.anything(),
      );
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    // Only the tile of the other owner is open, in any header tab.
    expect(
      Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
        (canvas) =>
          Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
            tile?.type === "chat" ? [tile.instanceId] : [],
          ),
      ),
    ).toEqual(["inst-of-another-owner"]);
    expect(expectationOfTheChat()).toBeNull();
    // The forfeit and the refused placement are silent.
    expect([
      ...new Set(
        toastError.mock.calls.map(
          ([, options]) => String(options?.id).split("\u0000")[0],
        ),
      ),
    ]).toEqual(["agent-focus-refused:route-focus-epic"]);
  });

  it("says nothing for an open that placed nothing after the route's own checks passed, and takes the expectation back", async () => {
    // The route's header tab is discarded after the answer is published and
    // before the route opens: the canvas holds no tab to place in, and no
    // predicate the route checks beforehand sees that.
    tileLeaves.armed = {
      when: answerStatesExpectation,
      happens: () => {
        useEpicCanvasStore.getState().discardTabState(TAB_ID);
      },
    };
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, listTheChat);

    await answerHandled();
    await waitFor(() => {
      expect(installChatOpenExpectation).toHaveBeenCalled();
      expect(expectationOfTheChat()).toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("stays silent for a chat the task's open session lists converting: the open is refused before the canvas", async () => {
    newEmptyEpicSession(EPIC_ID, HOST_ID)
      .handle.store.getState()
      .applyChatRecords([convertingRecord()], null);
    onTestFinished(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, listTheChat);

    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
          ?.tilesByInstanceId ?? {},
      ),
    ).toEqual([]);
    expect(expectationOfTheChat()).toBeNull();
  });

  it("does not count an active tab with the same chat id on another host as the agent, and opens the address", async () => {
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-sibling",
        type: "chat",
        name: "Same id, another host",
        hostId: SIBLING_HOST_ID,
      }),
    );
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.hostId)).toContain(HOST_ID);
    });
  });
});

describe("placing a published answer the viewer may no longer use", () => {
  const CHANGES = [
    {
      change: "the cloud verdict is lost",
      happens: () => {
        useAuthStore.setState({ status: "unverified" });
      },
      requests: 1,
    },
    {
      change: "another viewer signs in",
      happens: () => {
        // The new viewer's own question is held, so only the answer fetched
        // for the previous viewer could be filed or placed.
        hostMocks.request.mockImplementation(
          () => new Promise(() => undefined),
        );
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-other", userName: "O", email: "o@example.com" },
            { userId: "user-other", username: "O" },
            [],
          );
      },
      requests: 2,
    },
  ];

  it.each(CHANGES)(
    "files and places nothing when $change between publication and the route's open",
    async ({ happens, requests }) => {
      answerNow(agentAnswer(EPIC_ID));
      tileLeaves.armed = { when: answerStatesExpectation, happens };

      mount(INTENT);

      await answerHandled();
      await waitFor(() => {
        expect(hostMocks.request).toHaveBeenCalledTimes(requests);
      });
      expect(installChatOpenExpectation).not.toHaveBeenCalled();
      expect(openTiles()).toEqual([]);
      expect(expectationOfTheChat()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each(CHANGES)(
    "places nothing, and takes back what it filed, when $change between the filing and the placement",
    async ({ happens, requests }) => {
      answerNow(agentAnswer(EPIC_ID));
      const install = vi.mocked(installChatOpenExpectation);
      const file = install.getMockImplementation();
      if (file === undefined) throw new Error("the install has no real body");
      install.mockImplementationOnce((address, expected, askedText) => {
        const filed = file(address, expected, askedText);
        happens();
        return filed;
      });

      mount(INTENT);

      await waitFor(() => {
        expect(installChatOpenExpectation).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(hostMocks.request).toHaveBeenCalledTimes(requests);
      });
      expect(install).toHaveBeenCalledTimes(1);
      expect(openTiles()).toEqual([]);
      expect(expectationOfTheChat()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("an answered agent whose chat the task stops listing, while it lists only unarchived chats", () => {
  /** The task lists only unarchived chats and lists the answered one, as the open is decided on. */
  function listOnlyUnarchived(handle: OpenEpicStoreHandle): void {
    listTheChat(handle);
    handle.store.setState({ chatListCoverage: "unarchived" });
    getOpenEpicRegistry().acquire(EPIC_ID, () => handle);
  }

  /** The chat leaves the list: the task has no row of it and no removal fact, so it may be archived. */
  function chatLeavesList(handle: OpenEpicStoreHandle | null): void {
    handle?.store.setState({ chats: { allIds: [], byId: {} } });
  }

  afterEach(() => {
    getOpenEpicRegistry().release(EPIC_ID, "discard", null);
  });

  it("opens nothing, and files no expectation, when the chat leaves the list between the answer and the route's filing", async () => {
    let session: OpenEpicStoreHandle | null = null;
    let left = false;
    tileLeaves.armed = {
      when: answerStatesExpectation,
      happens: () => {
        left = true;
        chatLeavesList(session);
      },
    };
    answerNow(agentAnswer(EPIC_ID));

    mountWith(INTENT, (handle) => {
      session = handle;
      listOnlyUnarchived(handle);
    });

    await waitFor(() => {
      expect(left).toBe(true);
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(openTiles()).toEqual([]);
    expect(expectationOfTheChat()).toBeNull();
  });

  it("places nothing, and takes back what it filed, when the chat leaves the list between the filing and the placement", async () => {
    let session: OpenEpicStoreHandle | null = null;
    answerNow(agentAnswer(EPIC_ID));
    const install = vi.mocked(installChatOpenExpectation);
    const file = install.getMockImplementation();
    if (file === undefined) throw new Error("the install has no real body");
    install.mockImplementationOnce((address, expected, askedText) => {
      const filed = file(address, expected, askedText);
      chatLeavesList(session);
      return filed;
    });

    mountWith(INTENT, (handle) => {
      session = handle;
      listOnlyUnarchived(handle);
    });

    await waitFor(() => {
      expect(installChatOpenExpectation).toHaveBeenCalled();
    });
    await answerHandled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(install).toHaveBeenCalledTimes(1);
    expect(openTiles()).toEqual([]);
    expect(expectationOfTheChat()).toBeNull();
  });

  it("places nothing for a request the person retired, though a plain refusal of its answer clears and the cached answer opens again, on the same URL and timestamp", async () => {
    let session: OpenEpicStoreHandle | null = null;
    const viewer = useAuthStore.getState().contextMetadata?.userId ?? "";
    const otherOwnersRecord: ChatRecordRefRow = {
      chatId: CHAT_ID,
      ownerUserId: "owner-key-other",
      originHostId: HOST_ID,
      title: "Fix the build",
      publicId: PUBLIC_ID,
      pendingMove: false,
    };
    recordsStore.set([
      {
        id: BYSTANDER_ID,
        parentId: null,
        name: "Bystander",
        type: "spec",
        hostId: HOST_ID,
      },
    ]);
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: BYSTANDER_ID,
        instanceId: "inst-bystander",
        type: "spec",
        name: "Bystander",
        hostId: HOST_ID,
      }),
    );
    const release = holdAnswer(agentAnswer(EPIC_ID));
    const navigate = mountWith(INTENT, (handle) => {
      session = handle;
      listOnlyUnarchived(handle);
    });
    await waitFor(() => {
      expect(hostMocks.request).toHaveBeenCalledTimes(1);
    });

    // The person closes the only other tile; the URL does not change.
    act(() => {
      closeTileIn(TAB_ID, "inst-bystander");
      recordsStore.set([]);
      markExplicitNestedFocusIntent(EPIC_ID, TAB_ID);
    });
    release();
    await waitFor(() => {
      expect(seenRequest.latest?.agentTarget).toMatchObject({ id: CHAT_ID });
    });
    await answerHandled();
    expect(openTiles()).toEqual([]);

    // A plain address collision: another owner's record under the chat's id.
    act(() => {
      session?.store
        .getState()
        .applyChatRecordRefs([otherOwnersRecord], null, true, viewer);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        AGENT_NOT_IDENTIFIED_NOTICE,
        expect.anything(),
      );
    });
    expect(seenRequest.latest?.agentTarget).toBeNull();
    expect(openTiles()).toEqual([]);

    // Only that record goes: the cached answer is eligible to open again.
    act(() => {
      session?.store.getState().applyChatRecordRefs([], null, true, viewer);
    });
    await waitFor(() => {
      expect(seenRequest.latest?.agentTarget).toMatchObject({ id: CHAT_ID });
    });
    expect(openTiles()).toEqual([]);
    expect(expectationOfTheChat()).toBeNull();
    expect(hostMocks.request).toHaveBeenCalledTimes(1);

    // Control: a genuine later request for the same agent is served.
    navigate({ ...INTENT, focusedAt: 2 });
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
  });
});

describe("an optional focus of a chat id the task does not hold, while it lists only unarchived chats", () => {
  const BARE_INTENT: EpicRouteFocusIntent = {
    ...INTENT,
    focusedAt: 9_000,
    focusArtifactId: CHAT_ID,
    focusAgentPublicId: undefined,
  };

  function chatRecord(hostId: string): TestRecord {
    return {
      id: CHAT_ID,
      parentId: null,
      name: "Fix the build",
      type: "chat",
      hostId,
    };
  }

  /** The requested id as a record the task's list supplies, which a landing does not prefer to the bystander. */
  function listedChat(): TestRecord {
    return {
      id: CHAT_ID,
      parentId: null,
      name: "Fix the build",
      type: "spec",
      hostId: HOST_ID,
    };
  }

  /** A chat of the task the landing opens once the request is over. */
  function bystander(): TestRecord {
    return {
      id: BYSTANDER_ID,
      parentId: null,
      name: "Bystander",
      type: "spec",
      hostId: HOST_ID,
    };
  }

  /** The route over a task for the viewer, whose reads by id `answer` serves, for a request bound to `boundHostId`. */
  function mountOptional(
    answer: () => LookupReply | Promise<LookupReply>,
    boundHostId: string | null,
  ) {
    signInLookupViewer(LOOKUP_VIEWER);
    markOptionalFocusRequest(
      { epicId: EPIC_ID, artifactId: CHAT_ID, focusedAt: 9_000 },
      boundHostId,
    );
    const task = openLookupSessionFor(EPIC_ID);
    task.store.setState({ chatRecordListAuthoritative: true });
    handleHostIds.set(task, HOST_ID);
    const host = createLookupHost(13, LOOKUP_VIEWER);
    host.answer = answer;
    const detach = attachChatLookupTransport(task.store, host.transport);
    const { navigate, swap } = mountSwappable(BARE_INTENT, task);
    onTestFinished(() => {
      detach();
      task.dispose();
      host.queryClient.clear();
    });
    return { task, host, navigate, swap };
  }

  /** The task's projection of the chat, as the route's own records follow it. */
  function followProjection(
    task: OpenedStoreForTest,
    record: TestRecord,
  ): void {
    const follow = task.store.subscribe((state) => {
      if (Object.hasOwn(state.chats.byId, CHAT_ID)) {
        act(() => {
          recordsStore.set([bystander(), record]);
        });
      }
    });
    onTestFinished(follow);
  }

  function archivedChatRow(originHostId: string): LookupReply {
    return {
      kind: "rows",
      chats: [
        lookupRow(CHAT_ID, {
          ownerUserId: LOOKUP_VIEWER,
          originHostId,
          title: "Fix the build",
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    };
  }

  it("waits for the read by id and for the task's projection of the chat, and opens the chat once the task holds it", async () => {
    recordsStore.set([bystander()]);
    const gate = Promise.withResolvers<LookupReply>();
    const { task, host } = mountOptional(() => gate.promise, null);
    // The route's records are the task's own: the chat is among them as soon
    // as the task's projection holds it, and not before.
    const follow = task.store.subscribe((state) => {
      if (Object.hasOwn(state.chats.byId, CHAT_ID)) {
        act(() => {
          recordsStore.set([chatRecord(HOST_ID), bystander()]);
        });
      }
    });
    onTestFinished(follow);
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_ID]]);
    });
    expect(openTiles()).toEqual([]);

    gate.resolve({
      kind: "rows",
      chats: [
        lookupRow(CHAT_ID, {
          ownerUserId: LOOKUP_VIEWER,
          originHostId: HOST_ID,
          title: "Fix the build",
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
  });

  it("is over once the host answers it has no chat of the id, so the landing goes on without it", async () => {
    recordsStore.set([bystander()]);
    const { task, host } = mountOptional(() => allAbsent([CHAT_ID]), null);

    await waitFor(() => {
      expect(chatLookupVerdict(task.store, CHAT_ID)).toBe("gone");
    });
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);
  });

  it("reads the chat once for the request: after the read fails, a list that answers again asks nothing more", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const { task, host } = mountOptional(() => {
      throw lookupFailure("RPC_ERROR");
    }, null);

    await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    const requested = host.requests.length;
    expect(requested).toBeGreaterThan(0);
    task.store.setState({
      chatRecordListAnswerSequence:
        task.store.getState().chatRecordListAnswerSequence + 1,
    });
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests).toHaveLength(requested);
    expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
  });

  it("does not drop a request bound to another host the moment a retraction of the bare id arrives, and is over at the wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const { task } = mountOptional(
      () => new Promise<LookupReply>(() => undefined),
      "host-other",
    );
    task.store.setState({ chatRetractions: { [CHAT_ID]: "deleted" } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    });
    expect(openTiles()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
  });

  it("sends a fresh read, and does not drop the request, for a second notification of the chat after its first batch of reads was exhausted and a list answer released it, and lands on the chat once the read brings it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const second = Promise.withResolvers<LookupReply>();
    let failing = true;
    const { task, host, navigate } = mountOptional(() => {
      if (failing) throw lookupFailure("RPC_ERROR");
      return second.promise;
    }, HOST_ID);
    followProjection(task, chatRecord(HOST_ID));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    vi.useRealTimers();
    expect(chatLookupVerdict(task.store, CHAT_ID)).toBe("failed");
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
    failing = false;
    task.store.setState({
      chatRecordListAnswerSequence:
        task.store.getState().chatRecordListAnswerSequence + 1,
    });
    const readsBefore = host.requests.length;

    markOptionalFocusRequest(
      { epicId: EPIC_ID, artifactId: CHAT_ID, focusedAt: 9_500 },
      HOST_ID,
    );
    navigate({ ...BARE_INTENT, focusedAt: 9_500 });

    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(readsBefore);
    });
    expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    second.resolve(archivedChatRow(HOST_ID));

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toContain(CHAT_ID);
    });
  });

  it("reads afresh when the person comes back to the notification's own entry after choosing a tile, though the first visit's read ran past the wait: the chat opens", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const gate = Promise.withResolvers<LookupReply>();
    const { task } = mountOptional(() => gate.promise, null);
    followProjection(task, listedChat());
    act(() => {
      markExplicitNestedFocusIntent(EPIC_ID, TAB_ID);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    vi.useRealTimers();
    gate.resolve(archivedChatRow(HOST_ID));
    await waitFor(() => {
      expect(Object.hasOwn(task.store.getState().chats.byId, CHAT_ID)).toBe(
        true,
      );
    });

    act(() => {
      markReturnedToNestedFocusRequest(EPIC_ID, TAB_ID);
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toContain(CHAT_ID);
    });
  });

  it("reads afresh when Back returns to the notification after another request that held its chat with no read, though the first visit's read ran past the wait and is still out: the chat opens once that read brings it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const HELD_ID = "chat-held-y";
    const heldRecord: TestRecord = {
      id: HELD_ID,
      parentId: null,
      name: "Held",
      type: "chat",
      hostId: HOST_ID,
    };
    recordsStore.set([bystander()]);
    const gate = Promise.withResolvers<LookupReply>();
    const { task, host, navigate } = mountOptional(() => gate.promise, null);
    const follow = task.store.subscribe((state) => {
      if (Object.hasOwn(state.chats.byId, CHAT_ID)) {
        act(() => {
          recordsStore.set([bystander(), heldRecord, listedChat()]);
        });
      }
    });
    onTestFinished(follow);
    act(() => {
      markExplicitNestedFocusIntent(EPIC_ID, TAB_ID);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    vi.useRealTimers();
    task.store
      .getState()
      .applyChatRecords(
        [lookupRow(HELD_ID, { ownerUserId: LOOKUP_VIEWER })],
        null,
      );
    recordsStore.set([bystander(), heldRecord]);
    markOptionalFocusRequest(
      { epicId: EPIC_ID, artifactId: HELD_ID, focusedAt: 9_100 },
      null,
    );
    navigate({ ...BARE_INTENT, focusArtifactId: HELD_ID, focusedAt: 9_100 });
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toContain(HELD_ID);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);

    const history = createMemoryHistory({
      initialEntries: [
        `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=${CHAT_ID}&focusedAt=9000`,
        `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=${HELD_ID}&focusedAt=9100`,
      ],
      initialIndex: 1,
    });
    const unobserve = observeNestedFocusTraversals(history);
    onTestFinished(unobserve);
    act(() => {
      history.back();
    });
    navigate(BARE_INTENT);

    expect(openTiles().map((tile) => tile.id)).not.toContain(CHAT_ID);
    gate.resolve(archivedChatRow(HOST_ID));

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toContain(CHAT_ID);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);
  });

  it("starts again from a replacement store's own coverage: a notification read on a partial store runs no wait against a store that lists every chat, and focuses the chat once that list supplies it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const { host, swap } = mountOptional(
      () => new Promise<LookupReply>(() => undefined),
      null,
    );
    const whole = openLookupSessionFor(EPIC_ID);
    onTestFinished(() => {
      whole.dispose();
    });
    whole.store.setState({ chatListCoverage: "whole" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);
    listAnswered.set(false);

    swap(whole);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS + 1);
    });
    vi.useRealTimers();
    act(() => {
      recordsStore.set([bystander(), listedChat()]);
      listAnswered.set(true);
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toContain(CHAT_ID);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);
  });

  it("stays over when the read that outran the wait brings the chat before the task's snapshot loads: the tab lands as it would have without the request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    recordsStore.set([bystander()]);
    const releaseSnapshot = snapshotGate.hold();
    const gate = Promise.withResolvers<LookupReply>();
    const { task, host } = mountOptional(() => gate.promise, null);
    followProjection(task, chatRecord(HOST_ID));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    vi.useRealTimers();
    expect(host.requests).toEqual([[CHAT_ID]]);
    expect(openTiles()).toEqual([]);

    gate.resolve(archivedChatRow("host-elsewhere"));
    await waitFor(() => {
      expect(Object.hasOwn(task.store.getState().chats.byId, CHAT_ID)).toBe(
        true,
      );
    });
    act(() => {
      releaseSnapshot();
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
  });
});
