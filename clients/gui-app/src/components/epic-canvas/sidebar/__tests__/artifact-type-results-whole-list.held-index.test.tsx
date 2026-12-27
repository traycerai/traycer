/**
 * The Type filter's results of a task served as a whole list
 * (`epic.state.subscribe@1`) while its records stream is held. The page the
 * person was on stays, with the same rows.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  queryOptions,
} from "@tanstack/react-query";
import { useCallback, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  assertTestFixture,
  FakePoolEndpoint,
  poolStatusLaneSnapshot,
  type PoolEndpointSocket,
  type PoolTaskSubscription,
  type PoolWireObserver,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { laneArtifactRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ArtifactSearchBox } from "../epic-sidebar-artifact-search";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
  useTypeResultsView,
} from "../test-support/artifact-type-filter-fixture";
import { ArtifactTypePage } from "../epic-sidebar-artifact-type-results";

const EPIC_ID = "epic-type-whole-list-hold";
const TAB_ID = "tab-type-whole-list-hold";
const USER_ID = "user-type-whole-list-hold";
const AUTHORITY_EPOCH = "type-whole-list-authority";
/** One page of 50 and two more. */
const IDS = Array.from(
  { length: 52 },
  (_, index) => `spec-${String(index).padStart(2, "0")}`,
);

const pool = vi.hoisted(() => ({
  opener: null as ((hostId: string) => unknown) | null,
  client: null as object | null,
}));

/** The text search's side: which surface is mounted, and what a hit opened. */
const search = vi.hoisted(() => ({
  mounted: false,
  intents: [] as TileOpenIntent[],
}));

// The computer's text search behind a real query. It filters by kind as the
// computer does, so only a request with no filter answers the ticket hit.
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: (args: {
    readonly epicId: string;
    readonly query: string;
    readonly enabled: boolean;
    readonly kindFilter?: {
      readonly kinds: readonly string[];
      readonly cacheKeyIdentity: readonly unknown[];
    };
  }) => {
    const query = useQuery(
      queryOptions({
        queryKey: [
          "search-stand-in",
          args.epicId,
          args.query,
          args.kindFilter?.kinds ?? null,
          args.kindFilter?.cacheKeyIdentity ?? null,
        ],
        enabled: args.enabled,
        staleTime: Infinity,
        queryFn: () =>
          Promise.resolve({
            outcome: "ready" as const,
            results: [
              { id: "spec-00", kind: "spec" as const },
              { id: "spec-01", kind: "spec" as const },
              { id: "ticket-hit", kind: "ticket" as const },
            ]
              .filter(
                (hit) => args.kindFilter?.kinds.includes(hit.kind) ?? true,
              )
              .map((hit) => ({
                artifactId: hit.id,
                kind: hit.kind,
                title: `Title ${hit.id}`,
                status: null,
                relativePath: `${hit.id}.md`,
                breadcrumb: [],
                sources: ["title" as const],
                score: 1,
                snippets: [],
              })),
            truncated: false,
          }),
      }),
    );
    return Object.assign(query, { computerNeeded: false });
  },
}));
// The pool mock negotiates no manifest: a current computer, which takes every
// kind in the filter.
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersion: () => null,
  }),
);
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      search.intents.push(intent);
      return null;
    },
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : pool.client,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => {
  // The provider's acquire effect depends on the opener's identity.
  const opener = (hostId: string): unknown => {
    if (pool.opener === null) throw new Error("no pool endpoint installed");
    return pool.opener(hostId);
  };
  return {
    ...(await importOriginal<
      typeof import("@/lib/host/use-durable-stream-transport")
    >()),
    useDurableStreamTransportFactory: () => opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "traycer-cloud-pool",
  useDerivedEffectiveHostId: () => "traycer-cloud-pool",
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function openHandle(): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  assertTestFixture(handle, "expected the task's open session");
  return handle;
}

interface ServedSubscription extends PoolTaskSubscription {
  readonly socket: PoolEndpointSocket;
}

interface SubscribeWatch {
  readonly count: (method: string) => number;
  /** Ask before the act that causes it. */
  readonly next: (method: string) => Promise<ServedSubscription>;
}

/** The subscribes the pool receives, as it receives them. */
function watchSubscribes(endpoint: FakePoolEndpoint): SubscribeWatch {
  const methods: string[] = [];
  const waiting = new Map<string, (subscription: ServedSubscription) => void>();
  const observer: PoolWireObserver = {
    onSubscribe: (socket, streamId, json) => {
      const method = json.method;
      if (typeof method !== "string") return;
      methods.push(method);
      waiting.get(method)?.({ socket, streamId, method });
      waiting.delete(method);
    },
    onClientStreamFrame: () => undefined,
  };
  endpoint.observer = observer;
  return {
    count: (method) => methods.filter((seen) => seen === method).length,
    next: (method) =>
      new Promise((resolve) => {
        waiting.set(method, resolve);
      }),
  };
}

/** Settles on the store publication that makes `reached` true. */
function storeReaches(
  reached: (state: OpenEpicState) => boolean,
): Promise<void> {
  const { store } = openHandle();
  if (reached(store.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = store.subscribe((state) => {
      if (!reached(state)) return;
      stop();
      resolve();
    });
  });
}

function TypePage(): ReactNode {
  const { results } = useTypeResultsView(EPIC_ID);
  return (
    <ArtifactTypePage page={results}>
      {results.results.map((hit) => (
        <p key={hit.artifactId}>{hit.title}</p>
      ))}
    </ArtifactTypePage>
  );
}

function SearchSlot(): ReactNode {
  const register = usePanelHeaderSearchStore((s) => s.registerSearchSlot);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) register(TAB_ID, "artifacts", element);
    },
    [register],
  );
  return <div ref={setRef} />;
}

function TextSearch(): ReactNode {
  if (useMaybeOpenEpicHandle() === null) return null;
  return (
    <>
      <SearchSlot />
      <ArtifactSearchBox
        epicId={EPIC_ID}
        tabId={TAB_ID}
        searchQuery="title"
        debouncedQuery="title"
      />
    </>
  );
}

/** What the page draws: its rows, its Previous button and its spinner. */
function drawn() {
  return {
    titles: screen.queryAllByText(/^Title /).map((row) => row.textContent),
    offPageOne: screen.queryByRole("button", { name: "Previous" }) !== null,
    loading: screen.queryByText("Loading artifacts…") !== null,
  };
}

function wholeList() {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch: AUTHORITY_EPOCH,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: {
      revision: 0,
      meta: { title: "Whole list task", updatedAt: 1000 },
    },
    artifactRecords: IDS.map((id) =>
      laneArtifactRecord({
        id,
        kind: "spec",
        title: `Title ${id}`,
        parentId: null,
        revision: 1,
      }),
    ),
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

interface ServedTask {
  readonly wire: SubscribeWatch;
  readonly status: ServedSubscription;
  readonly records: ServedSubscription;
}

/** Mounts the Type results over the pool transport and serves it the whole list. */
async function serveWholeListTask(): Promise<ServedTask> {
  const endpoint = new FakePoolEndpoint("wss://pool.test/whole-list-hold", {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  const wire = watchSubscribes(endpoint);
  const statusOpened = wire.next("epic.status.subscribe");
  const recordsOpened = wire.next("epic.state.subscribe");
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory row");
  pool.client = {
    request: vi.fn(() => new Promise(() => undefined)),
    getActiveHost: () => entry,
    getActiveHostId: () => POOL_HOST_ID,
    getRequestContextUserId: () => USER_ID,
    getRequestContext: () => null,
    onChange: () => () => undefined,
  };
  const bearerSource = {
    identity: { userId: USER_ID },
    getBearerToken: () => "whole-list-bearer",
  };
  pool.opener = () =>
    endpoint.openTransport(USER_ID, () => bearerSource).durableTransport;

  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        })
      }
    >
      <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
        {search.mounted ? <TextSearch /> : <TypePage />}
      </TestEpicSessionTab>
    </QueryClientProvider>,
  );

  const status = await act(() => statusOpened);
  act(() =>
    status.socket.sendStreamFrame(
      status.streamId,
      poolStatusLaneSnapshot(AUTHORITY_EPOCH),
      null,
    ),
  );
  const records = await act(() => recordsOpened);
  act(() =>
    records.socket.sendStreamFrame(records.streamId, wholeList(), null),
  );
  await (search.mounted
    ? screen.findByTestId("epic-artifact-search-result-spec-00")
    : screen.findByText("Title spec-00"));
  return { wire, status, records };
}

function retryableRefusal(socket: PoolEndpointSocket, streamId: number): void {
  socket.sendFatal(streamId, {
    code: "TASK_READ_UNAVAILABLE",
    reason: "Cloud task access could not be confirmed",
    retryable: true,
    incompatibleMethods: null,
    upgradeGuidance: null,
  });
}

/** Ends the records stream alone and leaves its replacement unanswered. */
async function holdRecords(task: ServedTask): Promise<void> {
  const reopened = task.wire.next("epic.state.subscribe");
  act(() => retryableRefusal(task.records.socket, task.records.streamId));
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.records.streamId);
  // A build that names no mode for this status has none to withdraw.
  await act(() => storeReaches((state) => state.artifactRecordMode === null));
  expect(task.wire.count("epic.status.subscribe")).toBe(1);
}

/** Page two of the whole list, drawn, with the records held. */
async function heldOnPageTwo(): Promise<ServedTask> {
  // The page draws nothing until a type is chosen.
  toggleArtifactKindInAct(EPIC_ID, "spec");
  const task = await serveWholeListTask();
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  await screen.findByText("Title spec-50");
  await holdRecords(task);
  return task;
}

beforeEach(() => {
  window.localStorage.clear();
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createProxiedInProcessEpicRuntimeWorker().createWorker(),
  );
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: USER_ID, email: USER_ID },
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  clearArtifactTypeFilters([EPIC_ID]);
  search.mounted = false;
  search.intents.length = 0;
});

afterEach(() => {
  cleanup();
  clearArtifactTypeFilters([EPIC_ID]);
  __getOpenEpicRegistryForTests().disposeAll();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  useSelectionAuthorityStore.getState().reset();
  resetNegotiatedManifests();
  pool.opener = null;
  pool.client = null;
});

describe("a whole-list task's Type results through a records-only hold", () => {
  it("keeps the second page and its rows", async () => {
    // The page draws nothing until a type is chosen.
    toggleArtifactKindInAct(EPIC_ID, "spec");
    const task = await serveWholeListTask();
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    const pageTwo = {
      titles: ["Title spec-50", "Title spec-51"],
      offPageOne: true,
      loading: false,
    };
    await screen.findByText("Title spec-50");
    expect(drawn()).toEqual(pageTwo);

    await holdRecords(task);

    expect(openHandle().store.getState().artifactRecordDisplayMode?.pair).toBe(
      "state1",
    );
    expect(drawn()).toEqual(pageTwo);
  });

  it("turns pages during the hold, the rows being local", async () => {
    await heldOnPageTwo();

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(drawn().titles).toHaveLength(50);
    expect(drawn().titles.at(0)).toBe("Title spec-00");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(drawn().titles).toEqual(["Title spec-50", "Title spec-51"]);
  });

  it.each([
    {
      end: "access to the task is lost",
      frame: {
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: AUTHORITY_EPOCH,
        securityEpoch: 2,
        permissionRole: null,
      },
      ended: (state: OpenEpicState) => state.accessLost,
    },
    {
      end: "the task is deleted",
      frame: {
        kind: "epicDeleted",
        hasBinaryPayload: false,
        authorityEpoch: AUTHORITY_EPOCH,
        attribution: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
      ended: (state: OpenEpicState) => state.epicDeleted !== null,
    },
  ])("drops the rows once $end", async ({ frame, ended }) => {
    const task = await heldOnPageTwo();
    const { store } = openHandle();

    act(() =>
      task.status.socket.sendStreamFrame(task.status.streamId, frame, null),
    );
    await act(
      () =>
        new Promise<void>((resolve) => {
          if (ended(store.getState())) {
            resolve();
            return;
          }
          const stop = store.subscribe((state) => {
            if (!ended(state)) return;
            stop();
            resolve();
          });
        }),
    );

    expect(drawn().titles).toEqual([]);
  });
});

describe("a whole-list task's text search through a records-only hold", () => {
  const TICKET = "epic-artifact-search-result-ticket-hit";

  function hitRows(): HTMLElement[] {
    return screen.queryAllByRole("option");
  }

  function expectNoWaitingLine(): void {
    expect(screen.queryByText("Searching artifacts…")).toBeNull();
    expect(screen.queryByText("No artifacts match your search.")).toBeNull();
    expect(screen.queryByText("Loading artifacts…")).toBeNull();
  }

  it.each([
    { filter: "no Type filter", filtered: false, count: 3 },
    { filter: "a Type filter", filtered: true, count: 2 },
  ])("keeps the same hit rows under $filter", async ({ filtered, count }) => {
    search.mounted = true;
    if (filtered) toggleArtifactKindInAct(EPIC_ID, "spec");
    const task = await serveWholeListTask();
    const before = hitRows();
    expect(before).toHaveLength(count);

    await holdRecords(task);

    const after = hitRows();
    expect(after).toHaveLength(count);
    for (const [index, row] of after.entries()) expect(row).toBe(before[index]);
    expect(screen.queryByTestId(TICKET) === null).toBe(filtered);
    expectNoWaitingLine();
  });

  it("opens a hit from its local record during the hold", async () => {
    search.mounted = true;
    const task = await serveWholeListTask();
    await holdRecords(task);

    fireEvent.click(screen.getByTestId("epic-artifact-search-result-spec-00"));

    expect(screen.queryByText("This artifact no longer exists.")).toBeNull();
    expect(screen.queryByText("That artifact no longer exists.")).toBeNull();
    expect(
      search.intents.flatMap((intent) =>
        "node" in intent ? [intent.node.id] : [],
      ),
    ).toEqual(["spec-00"]);
  });
});
