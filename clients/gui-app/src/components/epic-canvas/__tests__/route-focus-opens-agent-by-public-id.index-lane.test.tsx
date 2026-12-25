import { useEffect, useRef, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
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
import {
  createMemoryHistory,
  type RouterHistory,
  type UseNavigateResult,
} from "@tanstack/react-router";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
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
  latchedAgentFocusMatch,
  useRouteFocusRequest,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  laneOf,
  openLaneListing,
  untilPinAnswered,
  untilRecordIs,
  type LaneListing,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import { AGENT_ARTIFACT_RECORD_WAIT_MS } from "@/components/chat/agent-artifact-record-hold";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  navigateNestedFocus,
  type NestedFocusNavigationRouter,
} from "@/lib/epic-nested-focus-navigation";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import {
  markExplicitNestedFocusIntent,
  markReturnedToNestedFocusRequest,
  nestedFocusRequestIdentity,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
} from "@/lib/chats/ensure-chats-held";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  answerListUnchanged,
  lookupFailure,
  lookupRow,
  signInLookupViewer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * The route's focus sync on a task read through the index lane: the request
 * holds the answered chat id's record until the route has placed the tile,
 * and opens only once the lane has said no artifact holds the id. The host's
 * answer and the surfaces around the canvas are supplied; the store, the
 * record port, the index session and the route are real.
 */

const HOST_ID = "host-1";
const EPIC_ID = "route-focus-lane-epic";
const TAB_ID = "route-focus-lane-tab";
const PUBLIC_ID = "agt-public-1";
const CHAT_ID = "chat-storage-1";
const OWNER_KEY = "owner-key-1";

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
    useRouter: () => {
      router ??= {
        history: {},
        navigate: hostMocks.navigate,
        state: {
          location: {
            pathname: `/epics/route-focus-lane-epic/route-focus-lane-tab`,
            search: {},
          },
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

// Only nullness matters to `nestedFocusEnabled`: a case turns nested history on.
const historyState = vi.hoisted(() => ({ enabled: false }));

// The attach attempt run on the serving peer when its line is not known yet:
// it settles at once, or, where a case holds it, never.
const attemptState = vi.hoisted(() => {
  const state = { held: false };
  return {
    state,
    settle: (
      _hostId: string,
      _signal: AbortSignal,
    ): Promise<"settled" | "not-shared"> =>
      state.held
        ? new Promise<"settled" | "not-shared">(() => undefined)
        : Promise.resolve("settled"),
  };
});

vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/use-durable-stream-transport")
  >()),
  useSharedSessionAttempt: () => attemptState.settle,
}));

vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => (historyState.enabled ? {} : null),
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

const NO_RECORDS = vi.hoisted((): ReadonlyArray<never> => []);

interface LandingRecord {
  readonly id: string;
  readonly type: "chat";
  readonly name: string;
  readonly parentId: null;
  readonly hostId: string;
}

/** Whether the task's snapshot has loaded: the route places nothing until it has. */
const snapshotState = vi.hoisted(() => ({ loaded: true }));

/** The task's artifact and chat records a landing chooses among: none unless a case lists some. */
const recordsState = vi.hoisted(() => ({
  records: [] as ReadonlyArray<LandingRecord>,
}));

vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<LandingRecord> =>
    recordsState.records,
  useEpicChatRecordListAuthoritative: () => true,
  useEpicChatRecordListFailed: () => false,
  useEpicLastFocusedArtifactId: () => null,
  useEpicSnapshotLoaded: () => snapshotState.loaded,
  useEpicShown: () => snapshotState.loaded,
}));

const LIVE_ENTRY = entryOf(CHAT_ID, { kind: "spec" });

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

const toastError = vi.spyOn(toast, "error");
let queryClient: QueryClient;
let listing: LaneListing | null = null;
const listings: LaneListing[] = [];
let view: RenderResult | null = null;
/** Resolves in the commit that first shows the route its request is no longer asking. */
let routeAnswered: PromiseWithResolvers<void>;

function agentAnswer(): ReferencedAgent {
  return {
    identity: { taskId: EPIC_ID, chatId: CHAT_ID, ownerUserId: OWNER_KEY },
    ownerHostId: HOST_ID,
    publicId: PUBLIC_ID,
    title: "Fix the build",
  };
}

function answerWith(agent: ReferencedAgent): void {
  hostMocks.request.mockImplementation(() =>
    Promise.resolve({ result: { match: "agent", agent } }),
  );
}

function answerNow(): void {
  answerWith(agentAnswer());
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

function RouteAnswerSignal(props: {
  readonly intent: EpicRouteFocusIntent;
}): null {
  const { intent } = props;
  const { asking } = useRouteFocusRequest({
    epicId: intent.epicId,
    tabId: intent.tabId,
    focusArtifactId: intent.focusArtifactId,
    focusAgentPublicId: intent.focusAgentPublicId,
    focusedAt: intent.focusedAt,
    activeArtifactId: null,
    activeArtifactRef: null,
    boundHostId: null,
  });
  useEffect(() => {
    if (!asking) routeAnswered.resolve();
  }, [asking]);
  return null;
}

/** What happens in the commit that first shows the request answered, before the route opens. */
const whenAnswered: { run: (() => void) | null } = { run: null };

function ChangeWhenAnswered(props: {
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
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current || request.agentAnswer === null) return;
    fired.current = true;
    whenAnswered.run?.();
  }, [request]);
  return null;
}

function Route(props: { readonly intent: EpicRouteFocusIntent }): ReactNode {
  useEpicRouteSynchronization(props.intent);
  return (
    <>
      <AgentFocusRequestEffects
        epicId={props.intent.epicId}
        tabId={props.intent.tabId}
        publicId={PUBLIC_ID}
        focusedAt={props.intent.focusedAt}
      />
      <ChangeWhenAnswered intent={props.intent} />
      <RouteAnswerSignal intent={props.intent} />
    </>
  );
}

interface TaskInput {
  readonly readsThroughLane: boolean | null;
  readonly lane: FakeEpicIndexLane | null;
  readonly arm: "lanes" | null;
}

/** A task that lists the answered chat and holds no artifact in its projection. */
function openTask(input: TaskInput, register: boolean): LaneListing {
  const task = openLaneListing({
    epicId: EPIC_ID,
    hostId: HOST_ID,
    chats: [
      {
        ...chatProjection(CHAT_ID, "Fix the build"),
        userId: OWNER_KEY,
        hostId: HOST_ID,
      },
    ],
    ...input,
    register,
  });
  listing = task;
  listings.push(task);
  return task;
}

function routeOn(task: LaneListing, intent: EpicRouteFocusIntent): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={task.handle}>
        <Route intent={intent} />
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function mountOnLane(input: TaskInput): LaneListing {
  const task = openTask(input, true);
  answerNow();
  view = render(routeOn(task, INTENT));
  return task;
}

/** A hold the request took on a task's record, and whether it has been released. */
interface TrackedHold {
  released: boolean;
}

/** Records every hold taken on the task's handle from now on. */
function trackHolds(task: LaneListing): TrackedHold[] {
  const holds: TrackedHold[] = [];
  const takeHold = task.handle.holdArtifactRecord;
  vi.spyOn(task.handle, "holdArtifactRecord").mockImplementation((id) => {
    const hold: TrackedHold = { released: false };
    holds.push(hold);
    const release = takeHold(id);
    return () => {
      hold.released = true;
      release();
    };
  });
  return holds;
}

/** {@link mountOnLane}, recording the holds the request takes. */
function mountTracked(input: TaskInput): {
  readonly task: LaneListing;
  readonly holds: TrackedHold[];
} {
  const task = openTask(input, true);
  const holds = trackHolds(task);
  answerNow();
  view = render(routeOn(task, INTENT));
  return { task, holds };
}

/** How many `pin` frames the lane's session was sent for the chat id. */
function pinFramesFor(lane: FakeEpicIndexLane): number {
  return lane.session.sentFrames.filter(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((pin) => pin.artifactId === CHAT_ID),
  ).length;
}

/** The task lists the answered chat under another owner: a conflict the request decides again as facts move. */
function mountWithOtherOwnersChat(): {
  readonly task: LaneListing;
  readonly holds: TrackedHold[];
} {
  const task = openTask(
    { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
    true,
  );
  task.handle.store.setState({
    chats: {
      allIds: [CHAT_ID],
      byId: {
        [CHAT_ID]: {
          ...chatProjection(CHAT_ID, "Fix the build"),
          userId: "owner-other",
          hostId: HOST_ID,
        },
      },
    },
  });
  const holds = trackHolds(task);
  answerNow();
  view = render(routeOn(task, INTENT));
  return { task, holds };
}

/** The task's handle replaced as production does: the registry lets it go, and the next is acquired and provided. */
function replaceTask(input: TaskInput): LaneListing {
  const mounted = view;
  if (mounted === null || listing === null)
    throw new Error("no route is mounted");
  listing.leaveRegistry();
  const next = openTask(input, true);
  mounted.rerender(routeOn(next, INTENT));
  return next;
}

/** The task's handle replaced by `next`, which was opened without the registry: the old one is let go, `next` acquired and provided. */
function swapInto(previous: LaneListing, next: LaneListing): void {
  const mounted = view;
  if (mounted === null) throw new Error("no route is mounted");
  previous.leaveRegistry();
  getOpenEpicRegistry().acquire(EPIC_ID, () => next.handle);
  mounted.rerender(routeOn(next, INTENT));
}

/** The route of an ordinary visit to the task: no request, no wait. */
function PlainRoute(props: { readonly intent: EpicRouteFocusIntent }): null {
  useEpicRouteSynchronization(props.intent);
  return null;
}

function plainRouteOn(
  task: LaneListing,
  intent: EpicRouteFocusIntent,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={task.handle}>
        <PlainRoute intent={intent} />
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

/** The identity a return to `intent`'s request stamps, as the traversal observer names it. */
function requestIdentityOf(intent: EpicRouteFocusIntent): string {
  const identity = nestedFocusRequestIdentity(intent);
  if (identity === null) throw new Error("the intent names no request");
  return identity;
}

const ROUTE_PATH = `/epics/${EPIC_ID}/${TAB_ID}`;
/** Two visits to one agent's request: the same public id, asked at two moments. */
const REQUEST_A_HREF = `${ROUTE_PATH}?focusAgentPublicId=${PUBLIC_ID}&focusedAt=1`;
const REQUEST_B_HREF = `${ROUTE_PATH}?focusAgentPublicId=${PUBLIC_ID}&focusedAt=2`;
const INTENT_B: EpicRouteFocusIntent = { ...INTENT, focusedAt: 2 };
const REQUEST_SEARCH = { focusAgentPublicId: PUBLIC_ID, focusedAt: 1 };
const OTHER_CHAT_ID = "chat-other";
const LATER_CHAT_ID = "chat-later";

interface NavigateCallOptions {
  readonly search?:
    | ((prev: Record<string, unknown>) => Record<string, unknown>)
    | Record<string, unknown>;
}

/**
 * The person selects the other chat's tile: opened through the real canvas
 * store and committed through the real nested-focus boundary, which stamps
 * their gesture and writes the route. Nested history is on.
 */
function selectAnotherTile(): {
  readonly paneId: string;
  readonly tileInstanceId: string;
} {
  const navigate = vi.fn();
  navigate.mockImplementation((_options: NavigateCallOptions) =>
    Promise.resolve(),
  );
  const router: NestedFocusNavigationRouter = {
    history: createMemoryHistory({
      initialEntries: [`${ROUTE_PATH}?focusAgentPublicId=${PUBLIC_ID}`],
    }),
    navigate: navigate as UseNavigateResult<string>,
    getLocation: () => ({ pathname: ROUTE_PATH, search: REQUEST_SEARCH }),
  };
  const target = navigateNestedFocus(
    router,
    { epicId: EPIC_ID, tabId: TAB_ID },
    () =>
      useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: OTHER_CHAT_ID,
          instanceId: "inst-other",
          type: "chat",
          name: "Other",
          hostId: HOST_ID,
        }),
      ),
    "user",
  );
  if (target === null || target.tileInstanceId === undefined) {
    throw new Error("no tile was selected");
  }
  return { paneId: target.paneId, tileInstanceId: target.tileInstanceId };
}

/** The chats the bots pane holds, `null` while the canvas has none. */
function botsPaneChatIds(): ReadonlyArray<string> | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) return null;
  const pane = findPaneByRole(canvas.root, "bots");
  if (pane === null) return null;
  return pane.tabInstanceIds.map(
    (instanceId) => canvas.tilesByInstanceId[instanceId]?.id ?? instanceId,
  );
}

function landingRecordOf(id: string): LandingRecord {
  return { id, type: "chat", name: id, parentId: null, hostId: HOST_ID };
}

/** The task lists `ids` as settled bots, the last the newest, with their chat records. */
function listSettledBots(task: LaneListing, ids: ReadonlyArray<string>): void {
  task.handle.store.setState({
    chats: {
      allIds: [...ids],
      byId: Object.fromEntries(
        ids.map((id, index) => [
          id,
          {
            ...chatProjection(id, id),
            chatKind: "bot" as const,
            userId: OWNER_KEY,
            hostId: HOST_ID,
            updatedAt: index + 1,
          },
        ]),
      ),
    },
  });
  recordsState.records = ids.map(landingRecordOf);
}

/** Whether the request had answered, once the fake clock has run `ms`. */
async function stillAskingAfter(ms: number): Promise<boolean> {
  let answered = false;
  void routeAnswered.promise.then(() => {
    answered = true;
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  return !answered;
}

/**
 * The route on request A (`focusedAt=1`) of a task with a queued lane, whose
 * history is observed, once A's wait has run out: one notice, A's match
 * latched, its hold and pin released.
 */
async function mountLatchedRequestA(): Promise<{
  readonly task: LaneListing;
  readonly lane: FakeEpicIndexLane;
  readonly holds: TrackedHold[];
  readonly history: RouterHistory;
}> {
  historyState.enabled = true;
  const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
  onTestFinished(observeNestedFocusTraversals(history));
  const lane = laneOf([], "queued");
  const { task, holds } = mountTracked({
    readsThroughLane: true,
    lane,
    arm: "lanes",
  });
  await waitFor(() => {
    expect(holds).toHaveLength(1);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
  });
  await waitFor(() => {
    expect(toastError).toHaveBeenCalledTimes(1);
  });
  expect(holds[0].released).toBe(true);
  expect(openTiles()).toEqual([]);
  return { task, lane, holds, history };
}

/** The host's methods as `beforeEach` records them: the resolver is supported. */
function restoreResolver(): void {
  act(() => {
    recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  });
}

/**
 * The cold landing's request A (records present, the refused chat the newest
 * settled bot, no saved layout) on a queued lane: its wait ran out and
 * latched, its lookup was then disabled, and a real Back has returned to it.
 * The renewed wait holds a pin the lane has not answered.
 */
interface LatchedColdRequest {
  readonly task: LaneListing;
  readonly lane: FakeEpicIndexLane;
  readonly holds: TrackedHold[];
  readonly session: ArtifactIndexSession;
  readonly history: RouterHistory;
}

async function latchedColdRequestBack(
  disableLookup: boolean,
): Promise<LatchedColdRequest> {
  historyState.enabled = true;
  const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
  onTestFinished(observeNestedFocusTraversals(history));
  const lane = laneOf([], "queued");
  const task = openTask({ readsThroughLane: true, lane, arm: "lanes" }, true);
  listSettledBots(task, [CHAT_ID]);
  const holds = trackHolds(task);
  const session = task.session();
  if (session === null) throw new Error("no index session is open");
  answerNow();
  view = render(routeOn(task, INTENT));
  await waitFor(() => {
    expect(holds).toHaveLength(1);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
  });
  await waitFor(() => {
    expect(toastError).toHaveBeenCalledTimes(1);
  });
  if (disableLookup) {
    // The lookup can no longer be asked.
    act(() => {
      resetNegotiatedManifests();
    });
  }
  act(() => {
    history.push(
      `${REQUEST_A_HREF}&focusPaneId=pane-moved&focusTileInstanceId=inst-moved`,
    );
  });
  act(() => {
    view?.rerender(
      routeOn(task, {
        ...INTENT,
        focusPaneId: "pane-moved",
        focusTileInstanceId: "inst-moved",
      }),
    );
  });
  act(() => {
    history.back();
  });
  act(() => {
    view?.rerender(routeOn(task, INTENT));
  });
  await waitFor(() => {
    expect(holds).toHaveLength(2);
  });
  return { task, lane, holds, session, history };
}

/** {@link latchedColdRequestBack} with the lookup disabled before the Back. */
function backToLatchedColdRequest(): Promise<LatchedColdRequest> {
  return latchedColdRequestBack(true);
}

beforeEach(() => {
  routeAnswered = Promise.withResolvers<void>();
  whenAnswered.run = null;
  historyState.enabled = false;
  attemptState.state.held = false;
  snapshotState.loaded = true;
  recordsState.records = NO_RECORDS;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Route");
  hostMocks.navigate.mockClear();
  toastError.mockClear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  resetNestedFocusNavigationIntentsForTests();
  __resetChatOpenExpectationsForTests();
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  for (const task of listings.splice(0)) task.dispose();
  listing = null;
  view = null;
  vi.useRealTimers();
  hostMocks.request.mockReset();
  vi.mocked(installChatOpenExpectation).mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a route that names an agent by its public id, on a task read through the index lane", () => {
  it("opens the tile on an unknownId answer, holding the record until the tile is placed and releasing it after", async () => {
    const task = mountOnLane({
      readsThroughLane: true,
      lane: laneOf([], "sync"),
      arm: "lanes",
    });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    const holds: { released: boolean }[] = [];
    const takeHold = task.handle.holdArtifactRecord;
    vi.spyOn(task.handle, "holdArtifactRecord").mockImplementation((id) => {
      const hold = { released: false };
      holds.push(hold);
      const release = takeHold(id);
      return () => {
        hold.released = true;
        release();
      };
    });
    const heldWhenPlaced: boolean[] = [];
    const stopWatching = useEpicCanvasStore.subscribe(() => {
      if (
        heldWhenPlaced.length === 0 &&
        openTiles().some((tile) => tile.id === CHAT_ID)
      ) {
        heldWhenPlaced.push(
          holds.some((hold) => !hold.released) &&
            task.isPinned(session, CHAT_ID),
        );
      }
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    stopWatching();

    expect(heldWhenPlaced).toEqual([true]);
    expect(toastError).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(holds.every((hold) => hold.released)).toBe(true);
      expect(task.isPinned(session, CHAT_ID)).toBe(false);
    });
  });

  it.each([
    {
      name: "the lane undecided",
      readsThroughLane: null,
      decided: (task: LaneListing): void => {
        task.decide(true);
        task.bind(laneOf([LIVE_ENTRY], "sync"));
      },
    },
    {
      name: "the lane chosen and its session not open",
      readsThroughLane: true,
      decided: (task: LaneListing): void => {
        task.bind(laneOf([LIVE_ENTRY], "sync"));
      },
    },
  ])(
    "stays asking cold with $name, a matching chat listed and the projection empty, then refuses on a live pin of the same id",
    async ({ readsThroughLane, decided }) => {
      const task = mountOnLane({ readsThroughLane, lane: null, arm: null });

      expect(await stillAskingAfter(AGENT_ARTIFACT_RECORD_WAIT_MS / 4)).toBe(
        true,
      );
      expect(openTiles()).toEqual([]);
      expect(toastError).not.toHaveBeenCalled();
      act(() => {
        decided(task);
      });

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(openTiles()).toEqual([]);
    },
  );

  it("refuses when the one budget runs out on a pin never answered, releasing the pin while the route stays mounted, and a late unknownId answer does not reopen it", async () => {
    const lane = laneOf([], "queued");
    const task = mountOnLane({ readsThroughLane: true, lane, arm: "lanes" });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    expect(await stillAskingAfter(AGENT_ARTIFACT_RECORD_WAIT_MS / 4)).toBe(
      true,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    const refusal = toastError.mock.calls[0];
    await waitFor(() => {
      expect(task.isPinned(session, CHAT_ID)).toBe(false);
    });
    act(() => {
      lane.flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });

    expect(openTiles()).toEqual([]);
    expect(toastError.mock.calls).toEqual([refusal]);
  });

  it("opens as it always did on a session that does not read through the lane, holding nothing", async () => {
    mountOnLane({ readsThroughLane: false, lane: null, arm: null });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("counts one budget for the request across a replacement of the task's handle, and refuses once the original budget runs out", async () => {
    mountOnLane({
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      arm: "lanes",
    });
    expect(await stillAskingAfter(AGENT_ARTIFACT_RECORD_WAIT_MS * 0.4)).toBe(
      true,
    );

    replaceTask({
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      arm: "lanes",
    });

    expect(await stillAskingAfter(AGENT_ARTIFACT_RECORD_WAIT_MS * 0.2)).toBe(
      true,
    );
    expect(toastError).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 0.5);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);
  });

  it("places no tile and keeps no expectation when the pin turns pending after the route installed the expectation and before the tile is placed", async () => {
    const real = vi.mocked(installChatOpenExpectation).getMockImplementation();
    if (real === undefined) throw new Error("the install is not wrapped");
    let installed = false;
    vi.mocked(installChatOpenExpectation).mockImplementation(
      (address, expected, askedText) => {
        const install = real(address, expected, askedText);
        const task = listing;
        if (task === null) throw new Error("no task is open");
        task.bind(laneOf([], "queued"));
        installed = true;
        return install;
      },
    );

    mountOnLane({
      readsThroughLane: true,
      lane: laneOf([], "sync"),
      arm: "lanes",
    });
    await waitFor(() => {
      expect(installed).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
    });

    expect(openTiles()).toEqual([]);
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it("refuses at the original deadline when the pin turns pending again after its first answer and before the tile is placed, and a genuinely fresh late answer, with a second holder keeping the pin, does not reopen it", async () => {
    const lane = laneOf([], "sync");
    const real = vi.mocked(installChatOpenExpectation).getMockImplementation();
    if (real === undefined) throw new Error("the install is not wrapped");
    let installed = false;
    vi.mocked(installChatOpenExpectation).mockImplementation(
      (address, expected, askedText) => {
        const install = real(address, expected, askedText);
        lane.setIndexConfirmed(false);
        installed = true;
        return install;
      },
    );
    const task = openTask({ readsThroughLane: true, lane, arm: "lanes" }, true);
    const index = task.session();
    if (index === null) throw new Error("no index session is open");
    task.handle.holdArtifactRecord(CHAT_ID);
    answerNow();
    view = render(routeOn(task, INTENT));
    await waitFor(() => {
      expect(installed).toBe(true);
    });
    const noticesBefore = toastError.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });
    await waitFor(() => {
      expect(toastError.mock.calls.length).toBeGreaterThan(noticesBefore);
    });
    const noticesAtDeadline = toastError.mock.calls.length;
    act(() => {
      lane.setIndexConfirmed(true);
      index.reanswerPin(CHAT_ID);
      index.flush();
    });
    await untilRecordIs(task.handle, CHAT_ID, "unknown");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });

    expect(openTiles()).toEqual([]);
    expect(toastError).toHaveBeenCalledTimes(noticesAtDeadline);
  });

  describe("a request answered against a handle that no longer serves the task", () => {
    it.each([
      {
        name: "replaced in the registry before the install",
        late: false,
        change: (task: LaneListing): void => {
          task.leaveRegistry();
          openTask(
            { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
            true,
          );
        },
      },
      {
        name: "replaced in the registry between the install and the placement",
        late: true,
        change: (task: LaneListing): void => {
          task.leaveRegistry();
          openTask(
            { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
            true,
          );
        },
      },
      {
        name: "without access before the install",
        late: false,
        change: (task: LaneListing): void => {
          task.handle.store.setState({ accessLost: true });
        },
      },
      {
        name: "without access between the install and the placement",
        late: true,
        change: (task: LaneListing): void => {
          task.handle.store.setState({ accessLost: true });
        },
      },
    ])(
      "places no tile and keeps no expectation when the route's handle is $name, whatever the old handle's lane reads",
      async ({ late, change }) => {
        const task = openTask(
          { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
          true,
        );
        let changed = false;
        const happen = (): void => {
          change(task);
          changed = true;
        };
        if (late) {
          const real = vi
            .mocked(installChatOpenExpectation)
            .getMockImplementation();
          if (real === undefined) throw new Error("the install is not wrapped");
          vi.mocked(installChatOpenExpectation).mockImplementation(
            (address, expected, askedText) => {
              const install = real(address, expected, askedText);
              happen();
              return install;
            },
          );
        } else {
          whenAnswered.run = happen;
        }
        answerNow();
        view = render(routeOn(task, INTENT));

        await waitFor(() => {
          expect(changed).toBe(true);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });

        expect(openTiles()).toEqual([]);
        expect(
          readChatOpenExpectation({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            hostId: HOST_ID,
          }),
        ).toBeNull();
      },
    );
  });

  it("places no tile when the wait expires and latches between the install and the placement, though a fresh answer reads the record open again", async () => {
    const lane = laneOf([], "sync");
    const task = openTask({ readsThroughLane: true, lane, arm: "lanes" }, true);
    const index = task.session();
    if (index === null) throw new Error("no index session is open");
    task.handle.holdArtifactRecord(CHAT_ID);
    const real = vi.mocked(installChatOpenExpectation).getMockImplementation();
    if (real === undefined) throw new Error("the install is not wrapped");
    let installed = false;
    vi.mocked(installChatOpenExpectation).mockImplementation(
      (address, expected, askedText) => {
        const install = real(address, expected, askedText);
        vi.setSystemTime(Date.now() + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
        lane.setIndexConfirmed(false);
        lane.setIndexConfirmed(true);
        index.reanswerPin(CHAT_ID);
        index.flush();
        installed = true;
        return install;
      },
    );
    answerNow();
    view = render(routeOn(task, INTENT));
    await waitFor(() => {
      expect(installed).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
    });

    expect(openTiles()).toEqual([]);
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it("refuses when the handle is replaced just before the deadline and its successor first sees an answer after it, and the successor holds nothing", async () => {
    const { task: first, holds } = mountTracked({
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      arm: "lanes",
    });
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    const startedAt = Date.now();
    const next = openTask(
      { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
      false,
    );
    next.handle.holdArtifactRecord(CHAT_ID);
    await untilRecordIs(next.handle, CHAT_ID, "unknown");
    const nextHolds = trackHolds(next);

    act(() => {
      vi.setSystemTime(startedAt + AGENT_ARTIFACT_RECORD_WAIT_MS - 1_000);
      swapInto(first, next);
      vi.setSystemTime(startedAt + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);
    expect(nextHolds.some((hold) => !hold.released)).toBe(false);
  });

  it("refuses when the handle is replaced just before the deadline, though the old one had answered and confirmed its pin while the request still waited to place, and its successor first sees an answer after it", async () => {
    // The route does not place before the snapshot has loaded, so the answered request keeps its hold.
    snapshotState.loaded = false;
    const { task: first, holds } = mountTracked({
      readsThroughLane: true,
      lane: laneOf([], "sync"),
      arm: "lanes",
    });
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    await untilRecordIs(first.handle, CHAT_ID, "unknown");
    expect(openTiles()).toEqual([]);
    expect(holds[0].released).toBe(false);
    const startedAt = Date.now();
    const next = openTask(
      { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
      false,
    );
    next.handle.holdArtifactRecord(CHAT_ID);
    await untilRecordIs(next.handle, CHAT_ID, "unknown");
    const nextHolds = trackHolds(next);

    act(() => {
      vi.setSystemTime(startedAt + AGENT_ARTIFACT_RECORD_WAIT_MS - 1_000);
      swapInto(first, next);
      vi.setSystemTime(startedAt + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);
    expect(nextHolds.some((hold) => !hold.released)).toBe(false);
  });

  it("opens inside the budget on a deleted answer that arrived under no confirmation, through one re-pin once the index is confirmed", async () => {
    const lane = laneOf([], "sync");
    lane.setIndexConfirmed(false);
    lane.remove([markerOf(CHAT_ID)]);
    const { task, holds } = mountTracked({
      readsThroughLane: true,
      lane,
      arm: "lanes",
    });
    const index = task.session();
    if (index === null) throw new Error("no index session is open");
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    await untilPinAnswered(index, CHAT_ID);
    expect(openTiles()).toEqual([]);
    const before = pinFramesFor(lane);

    act(() => {
      lane.setIndexConfirmed(true);
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(pinFramesFor(lane) - before).toBe(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("releases the hold when the person acts and the answer then opens, and a return to the request holds again with a fresh budget, opening it though the first wait is long past", async () => {
    const lane = laneOf([], "queued");
    const { holds } = mountTracked({
      readsThroughLane: true,
      lane,
      arm: "lanes",
    });
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    act(() => {
      markExplicitNestedFocusIntent(EPIC_ID, TAB_ID);
    });

    act(() => {
      lane.flush();
    });

    await waitFor(() => {
      expect(holds[0].released).toBe(true);
    });
    expect(openTiles()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 2);
    });
    act(() => {
      markReturnedToNestedFocusRequest(
        EPIC_ID,
        TAB_ID,
        requestIdentityOf(INTENT),
      );
    });
    await waitFor(() => {
      expect(holds).toHaveLength(2);
    });
    act(() => {
      lane.flush();
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
  });

  it("refuses a request whose deadline is past, though no timer ran, when the handle is replaced by one that already reads the record answered, and the new handle takes no hold", async () => {
    const { task: first, holds } = mountTracked({
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      arm: "lanes",
    });
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    const next = openTask(
      { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
      false,
    );
    next.handle.holdArtifactRecord(CHAT_ID);
    await untilRecordIs(next.handle, CHAT_ID, "unknown");
    const taken = vi.spyOn(next.handle, "holdArtifactRecord");

    act(() => {
      vi.setSystemTime(Date.now() + AGENT_ARTIFACT_RECORD_WAIT_MS + 1_000);
      swapInto(first, next);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);
    expect(taken).not.toHaveBeenCalled();
  });

  it("takes no hold again on a replacement of the handle once the request has expired", async () => {
    const { task: first, holds } = mountTracked({
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      arm: "lanes",
    });
    await waitFor(() => {
      expect(holds).toHaveLength(1);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    const next = openTask(
      { readsThroughLane: true, lane: laneOf([], "queued"), arm: "lanes" },
      false,
    );
    const nextHolds = trackHolds(next);
    const nextSession = next.session();
    if (nextSession === null) throw new Error("no index session is open");

    act(() => {
      swapInto(first, next);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
    });

    expect(nextHolds).toEqual([]);
    expect(next.isPinned(nextSession, CHAT_ID)).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "another public id", publicId: "other-public-id" },
    { name: "no public id", publicId: null },
  ])(
    "holds nothing for an answer of the task with $name",
    async ({ publicId }) => {
      const task = openTask(
        { readsThroughLane: true, lane: laneOf([], "queued"), arm: "lanes" },
        true,
      );
      const holds = trackHolds(task);
      answerWith({ ...agentAnswer(), publicId });
      view = render(routeOn(task, INTENT));

      await act(async () => {
        await routeAnswered.promise;
      });

      expect(holds).toEqual([]);
    },
  );

  it("latches a live artifact's collision: the request is refused, its pin released at once with the route mounted, and a later deletion reopens nothing and takes no pin again", async () => {
    const lane = laneOf([LIVE_ENTRY], "sync");
    const { task, holds } = mountTracked({
      readsThroughLane: true,
      lane,
      arm: "lanes",
    });
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    await act(async () => {
      await routeAnswered.promise;
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    const refused = toastError.mock.calls.length;
    await waitFor(() => {
      expect(holds[0].released).toBe(true);
    });
    await waitFor(() => {
      expect(task.isPinned(session, CHAT_ID)).toBe(false);
    });

    act(() => {
      lane.remove([markerOf(CHAT_ID)]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 3);
    });

    expect(toastError).toHaveBeenCalledTimes(refused);
    expect(openTiles()).toEqual([]);
    expect(holds).toHaveLength(1);
  });

  describe("a refusal on a chat row another owner holds, which can be retried", () => {
    it.each([
      {
        name: "a new request",
        unpinned: false,
        exit: (task: LaneListing): void => {
          view?.rerender(routeOn(task, { ...INTENT, focusedAt: 2 }));
        },
      },
      {
        name: "a replacement of the handle",
        unpinned: true,
        exit: (_task: LaneListing): void => {
          replaceTask({
            readsThroughLane: true,
            lane: laneOf([], "sync"),
            arm: "lanes",
          });
        },
      },
      {
        name: "an unmount",
        unpinned: true,
        exit: (_task: LaneListing): void => {
          view?.unmount();
        },
      },
    ])(
      "stands, holding the pin, long past the budget, and $name releases the hold",
      async ({ unpinned, exit }) => {
        const { task, holds } = mountWithOtherOwnersChat();
        const session = task.session();
        if (session === null) throw new Error("no index session is open");
        await act(async () => {
          await routeAnswered.promise;
        });
        await waitFor(() => {
          expect(toastError).toHaveBeenCalled();
        });
        const refused = toastError.mock.calls.length;

        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 3);
        });

        expect(toastError).toHaveBeenCalledTimes(refused);
        expect(openTiles()).toEqual([]);
        expect(holds.some((hold) => !hold.released)).toBe(true);
        expect(task.isPinned(session, CHAT_ID)).toBe(true);

        act(() => {
          exit(task);
        });

        await waitFor(() => {
          expect(holds[0].released).toBe(true);
        });
        if (unpinned) {
          await waitFor(() => {
            expect(task.isPinned(session, CHAT_ID)).toBe(false);
          });
        }
      },
    );
  });

  describe("a request the person moved away from, with nested history on", () => {
    it("releases the hold and the pin when the person selects another tile through the router and its nested target keeps the landing from running, so the answer that then arrives opens nothing", async () => {
      historyState.enabled = true;
      const lane = laneOf([], "queued");
      const { task, holds } = mountTracked({
        readsThroughLane: true,
        lane,
        arm: "lanes",
      });
      const session = task.session();
      if (session === null) throw new Error("no index session is open");
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });

      const chosen = selectAnotherTile();
      act(() => {
        view?.rerender(
          routeOn(task, {
            ...INTENT,
            focusPaneId: chosen.paneId,
            focusTileInstanceId: chosen.tileInstanceId,
          }),
        );
      });
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(holds[0].released).toBe(true);
      });
      await waitFor(() => {
        expect(task.isPinned(session, CHAT_ID)).toBe(false);
      });
      expect(openTiles().some((tile) => tile.id === CHAT_ID)).toBe(false);
      expect(holds).toHaveLength(1);
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("a refusal the request's wait latched, on a task with no saved layout whose newest settled bot is the refused chat", () => {
    it.each([
      {
        name: "a live artifact at the chat id",
        lane: (): FakeEpicIndexLane => laneOf([LIVE_ENTRY], "sync"),
        waitRunsOut: false,
      },
      {
        name: "a wait that ran out",
        lane: (): FakeEpicIndexLane => laneOf([], "queued"),
        waitRunsOut: true,
      },
    ])(
      "holds the landing for $name: no tile, no bot seeded, one notice, no pin held, through a rerender, late chat records, a lookup that can no longer be asked and a peer that does not state the resolver, and the person's own tile choice still opens",
      async ({ lane, waitRunsOut }) => {
        const task = openTask(
          { readsThroughLane: true, lane: lane(), arm: "lanes" },
          true,
        );
        listSettledBots(task, [CHAT_ID]);
        const holds = trackHolds(task);
        const session = task.session();
        if (session === null) throw new Error("no index session is open");
        answerNow();
        view = render(routeOn(task, INTENT));
        if (waitRunsOut) {
          await waitFor(() => {
            expect(holds).toHaveLength(1);
          });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
          });
        } else {
          await act(async () => {
            await routeAnswered.promise;
          });
        }
        await waitFor(() => {
          expect(toastError).toHaveBeenCalledTimes(1);
        });
        await waitFor(() => {
          expect(task.isPinned(session, CHAT_ID)).toBe(false);
        });
        const held = (): void => {
          expect(openTiles()).toEqual([]);
          expect(botsPaneChatIds() ?? []).toEqual([]);
          expect(toastError).toHaveBeenCalledTimes(1);
          expect(holds.some((hold) => !hold.released)).toBe(false);
        };
        held();

        act(() => {
          view?.rerender(routeOn(task, INTENT));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        held();

        act(() => {
          listSettledBots(task, [CHAT_ID, OTHER_CHAT_ID]);
          view?.rerender(routeOn(task, INTENT));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        held();

        // The lookup can no longer be asked: the host's methods are not known.
        act(() => {
          resetNegotiatedManifests();
        });
        act(() => {
          listSettledBots(task, [CHAT_ID, OTHER_CHAT_ID, LATER_CHAT_ID]);
          view?.rerender(routeOn(task, INTENT));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        held();

        // The peer's handshake states no resolver. Under the latch only the
        // latched refusal is published and said: this one is neither.
        act(() => {
          recordNegotiatedHostMethods(HOST_ID, ["epic.listCloudChats"]);
        });
        act(() => {
          view?.rerender(routeOn(task, INTENT));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        held();

        act(() => {
          useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
            TAB_ID,
            makeOpenableNodeRef({
              id: OTHER_CHAT_ID,
              instanceId: "inst-other",
              type: "chat",
              name: "Other",
              hostId: HOST_ID,
            }),
          );
        });
        expect(openTiles().map((tile) => tile.id)).toEqual([OTHER_CHAT_ID]);
      },
    );

    it("says the latched refusal once, though the lookup is disabled and then comes back with no return to the request, and opens and seeds nothing", async () => {
      const task = openTask(
        { readsThroughLane: true, lane: laneOf([], "queued"), arm: "lanes" },
        true,
      );
      listSettledBots(task, [CHAT_ID]);
      const holds = trackHolds(task);
      answerNow();
      view = render(routeOn(task, INTENT));
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      const quiet = async (): Promise<void> => {
        act(() => {
          view?.rerender(routeOn(task, INTENT));
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(botsPaneChatIds() ?? []).toEqual([]);
        expect(openTiles()).toEqual([]);
      };

      act(() => {
        resetNegotiatedManifests();
      });
      await quiet();
      restoreResolver();
      await quiet();
      expect(holds).toHaveLength(1);
    });

    it("seeds the bots pane with the newest settled bot on an ordinary visit that names no agent", async () => {
      const task = openTask(
        { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
        true,
      );
      listSettledBots(task, [CHAT_ID]);

      view = render(
        plainRouteOn(task, { ...INTENT, focusAgentPublicId: undefined }),
      );

      await waitFor(() => {
        expect(botsPaneChatIds()).toEqual([CHAT_ID]);
      });
    });
  });

  describe("a return to a request whose wait latched a refusal", () => {
    it("decides the request again once, with a fresh budget, when a history traversal comes back to its entry although the refusal held the landing, and a rerender, a handle swap and a history notification without movement decide it no more", async () => {
      historyState.enabled = true;
      const requestHref = `${ROUTE_PATH}?focusAgentPublicId=${PUBLIC_ID}&focusedAt=1`;
      const history = createMemoryHistory({ initialEntries: [requestHref] });
      onTestFinished(observeNestedFocusTraversals(history));
      const lane = laneOf([], "queued");
      const { task, holds } = mountTracked({
        readsThroughLane: true,
        lane,
        arm: "lanes",
      });
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(holds[0].released).toBe(true);
      expect(openTiles()).toEqual([]);

      act(() => {
        history.push(
          `${requestHref}&focusPaneId=pane-moved&focusTileInstanceId=inst-moved`,
        );
      });
      act(() => {
        view?.rerender(
          routeOn(task, {
            ...INTENT,
            focusPaneId: "pane-moved",
            focusTileInstanceId: "inst-moved",
          }),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 2);
      });
      expect(holds).toHaveLength(1);

      act(() => {
        history.back();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(2);
      });
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);

      const next = openTask(
        { readsThroughLane: true, lane: laneOf([], "sync"), arm: "lanes" },
        false,
      );
      const nextHolds = trackHolds(next);
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      act(() => {
        history.back();
      });
      act(() => {
        swapInto(task, next);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 2);
      });

      expect(holds).toHaveLength(2);
      expect(nextHolds).toEqual([]);
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });

  describe("a return to one of two requests for the same agent, asked at different moments", () => {
    it("restores only the request the history landed on: a Back whose destination the route has not rendered yet does not release the request still on screen, and the destination, rendered, is a fresh visit that opens", async () => {
      const { task, lane, holds, history } = await mountLatchedRequestA();
      act(() => {
        history.push(REQUEST_B_HREF);
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT_B));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(2);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(2);
      });
      expect(holds[1].released).toBe(true);

      act(() => {
        history.back();
      });
      act(() => {
        lane.flush();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(holds, "B is not asked again").toHaveLength(2);
      expect(toastError).toHaveBeenCalledTimes(2);
      expect(openTiles()).toEqual([]);
      expect(holds.some((hold) => !hold.released)).toBe(false);

      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(3);
      });
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(holds).toHaveLength(3);
      expect(toastError).toHaveBeenCalledTimes(2);
    });

    it("gives the request the route comes back to a fresh budget when the request between never took a hold", async () => {
      const { task, lane, holds, history } = await mountLatchedRequestA();
      // B's lookup is never answered, so B takes no hold.
      hostMocks.request.mockImplementation(
        () => new Promise<unknown>(() => undefined),
      );
      act(() => {
        history.push(REQUEST_B_HREF);
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT_B));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 2);
      });
      expect(holds).toHaveLength(1);

      answerNow();
      act(() => {
        history.back();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(2);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 2);
      });
      expect(holds[1].released, "the first wait's budget is not reused").toBe(
        false,
      );
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });

  describe("a request retired by the person's tile choice while its answer was ready", () => {
    it("stays retired through a Back to another request the route has not rendered yet, and the request Back lands on is a fresh visit", async () => {
      const { task, lane, holds, history } = await mountLatchedRequestA();
      act(() => {
        history.push(REQUEST_B_HREF);
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT_B));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(2);
      });
      const chosen = selectAnotherTile();
      act(() => {
        history.push(
          `${REQUEST_B_HREF}&focusPaneId=${chosen.paneId}&focusTileInstanceId=${chosen.tileInstanceId}`,
        );
      });
      act(() => {
        view?.rerender(
          routeOn(task, {
            ...INTENT_B,
            focusPaneId: chosen.paneId,
            focusTileInstanceId: chosen.tileInstanceId,
          }),
        );
      });
      // B's answer is ready; the chosen tile's nested target keeps it from placing.
      act(() => {
        lane.flush();
      });
      await waitFor(() => {
        expect(holds[1].released).toBe(true);
      });
      expect(openTiles().some((tile) => tile.id === CHAT_ID)).toBe(false);

      act(() => {
        history.go(-2);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(openTiles().some((tile) => tile.id === CHAT_ID)).toBe(false);
      expect(holds, "B is not asked again").toHaveLength(2);

      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(3);
      });
      act(() => {
        lane.flush();
      });
      await waitFor(() => {
        expect(openTiles().some((tile) => tile.id === CHAT_ID)).toBe(true);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });

  describe("a return to a cold-landing refusal that held the landing", () => {
    it("seeds no bot in the commit where the return releases the latch, nor while the request asks again, and opens the chat when the record answers", async () => {
      historyState.enabled = true;
      const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
      onTestFinished(observeNestedFocusTraversals(history));
      const lane = laneOf([], "queued");
      const task = openTask(
        { readsThroughLane: true, lane, arm: "lanes" },
        true,
      );
      listSettledBots(task, [CHAT_ID]);
      const holds = trackHolds(task);
      answerNow();
      view = render(routeOn(task, INTENT));
      await waitFor(() => {
        expect(holds).toHaveLength(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(botsPaneChatIds() ?? []).toEqual([]);

      act(() => {
        history.push(
          `${REQUEST_A_HREF}&focusPaneId=pane-moved&focusTileInstanceId=inst-moved`,
        );
      });
      act(() => {
        view?.rerender(
          routeOn(task, {
            ...INTENT,
            focusPaneId: "pane-moved",
            focusTileInstanceId: "inst-moved",
          }),
        );
      });
      act(() => {
        history.back();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(holds).toHaveLength(2);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      act(() => {
        lane.flush();
      });
      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      // The request's own open filed its expectation: the bot was not seeded
      // ahead of it, which would have left it a tile to focus as it is.
      expect(vi.mocked(installChatOpenExpectation)).toHaveBeenCalled();
    });

    it("keeps the landing held through a real Back to the refused request while its lookup cannot be asked, whether the renewed pin is pending, answered or pending again, and after the renewed wait runs out", async () => {
      const { task, lane, holds, session } = await backToLatchedColdRequest();
      const held = (): void => {
        expect(botsPaneChatIds() ?? []).toEqual([]);
        expect(openTiles()).toEqual([]);
        expect(toastError).toHaveBeenCalledTimes(1);
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      expect(holds[1].released).toBe(false);
      held();

      // The queued answer arrives while the lookup still cannot be asked.
      act(() => {
        lane.flush();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      held();

      // The answer stops counting: the pin reads pending again.
      act(() => {
        lane.setIndexConfirmed(false);
      });
      await untilRecordIs(task.handle, CHAT_ID, "pending");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      held();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS);
      });

      await waitFor(() => {
        expect(holds[1].released).toBe(true);
      });
      await waitFor(() => {
        expect(task.isPinned(session, CHAT_ID)).toBe(false);
      });
      held();
      expect(holds).toHaveLength(2);
    });

    it("decides the renewed request once, and opens it with no bot seeded first and no second notice, when the lookup comes back and the answer counts again", async () => {
      const { task, lane, holds } = await backToLatchedColdRequest();
      act(() => {
        lane.flush();
      });
      act(() => {
        lane.setIndexConfirmed(false);
      });
      await untilRecordIs(task.handle, CHAT_ID, "pending");

      // The lookup comes back while the answer still does not count.
      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds[1].released).toBe(false);

      // The stale negative is asked again once confirmation returns; the
      // re-pin reaches the queued lane on the session's next flush.
      const before = pinFramesFor(lane);
      act(() => {
        lane.setIndexConfirmed(true);
      });
      await waitFor(() => {
        expect(pinFramesFor(lane) - before).toBe(1);
      });
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds).toHaveLength(2);
    });

    it("keeps the latch when the lookup becomes unaskable in the render that sees the pin answered, and decides the renewed request once when it comes back", async () => {
      const { task, lane, holds } = await latchedColdRequestBack(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);

      // The verdict moves from asking to not asking in the same render in
      // which the record is answered.
      act(() => {
        resetNegotiatedManifests();
        lane.flush();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds[1].released).toBe(false);

      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds).toHaveLength(2);
    });

    it("withdraws a renewed open that placement refused on a pending pin when the lookup drops, holds the landing while the lookup is down even with the answer back, and opens once the lookup returns", async () => {
      const { task, lane, holds } = await latchedColdRequestBack(false);
      // In the commit where the renewed open reaches the route, before it
      // places: the answer stops counting and the lookup drops.
      whenAnswered.run = () => {
        lane.setIndexConfirmed(false);
        resetNegotiatedManifests();
      };
      const quiet = async (): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        expect(openTiles()).toEqual([]);
        expect(botsPaneChatIds() ?? []).toEqual([]);
        expect(toastError).toHaveBeenCalledTimes(1);
      };

      act(() => {
        lane.flush();
      });
      await quiet();
      await quiet();

      // The answer counts again, the lookup is still down: the withdrawn open
      // is not placed.
      const before = pinFramesFor(lane);
      act(() => {
        lane.setIndexConfirmed(true);
      });
      await waitFor(() => {
        expect(pinFramesFor(lane) - before).toBe(1);
      });
      act(() => {
        lane.flush();
      });
      await quiet();

      // Something the route's auto-open effect depends on changes while the
      // lookup is still down: the task's records arrive as a new list
      // (`listSettledBots` sets a fresh `recordsState.records`, which the
      // rerender hands the route as `records`, and through it `landingRecords`).
      // The effect runs again and must read the held refusal, not the stale open.
      act(() => {
        listSettledBots(task, [CHAT_ID]);
        view?.rerender(routeOn(task, INTENT));
      });
      await quiet();

      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds).toHaveLength(2);
    });

    it("latches pending again when the renewed wait runs out after a withdrawn open, says the refusal once more, and keeps the landing held", async () => {
      const { task, lane } = await latchedColdRequestBack(false);
      // Only the answer stops counting; the lookup stays up.
      whenAnswered.run = () => {
        lane.setIndexConfirmed(false);
      };
      act(() => {
        lane.flush();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS * 2);
      });

      expect(openTiles()).toEqual([]);
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(
        latchedAgentFocusMatch({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          publicId: PUBLIC_ID,
          focusedAt: 1,
        }),
      ).toBe("pending");
      // Publishing the open forgot the first notice: the renewed refusal says
      // its reason once.
      expect(toastError).toHaveBeenCalledTimes(2);

      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      expect(openTiles()).toEqual([]);
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(2);
    });

    it("leaves a renewed open that was placed alone when the lookup drops afterwards", async () => {
      const { task, lane } = await latchedColdRequestBack(false);
      act(() => {
        lane.flush();
      });
      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });

      act(() => {
        resetNegotiatedManifests();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      expect(toastError).toHaveBeenCalledTimes(1);
    });

    it("places nothing on a second Back to a request whose renewed open was published while it was retired, until the lookup returns", async () => {
      const { task, lane, history } = await latchedColdRequestBack(false);
      // The person chooses another tile before the renewed pin answers: the
      // request is retired.
      const chosen = selectAnotherTile();
      act(() => {
        history.push(
          `${REQUEST_A_HREF}&focusPaneId=${chosen.paneId}&focusTileInstanceId=${chosen.tileInstanceId}`,
        );
      });
      act(() => {
        view?.rerender(
          routeOn(task, {
            ...INTENT,
            focusPaneId: chosen.paneId,
            focusTileInstanceId: chosen.tileInstanceId,
          }),
        );
      });
      // Another holder keeps the pin, so its negative stays answered after the
      // request's own hold is released.
      task.handle.holdArtifactRecord(CHAT_ID);

      // The renewed open publishes while the request is retired: the route
      // marks it applied and places nothing.
      act(() => {
        lane.flush();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });
      const placed = (): boolean =>
        openTiles().some((tile) => tile.id === CHAT_ID);
      expect(placed()).toBe(false);
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);

      act(() => {
        resetNegotiatedManifests();
      });
      // A second real Back to the request's entry.
      act(() => {
        history.back();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(placed()).toBe(false);
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);

      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await waitFor(() => {
        expect(placed()).toBe(true);
      });
      expect(openTiles().filter((tile) => tile.id === CHAT_ID)).toHaveLength(1);
    });

    it("keeps the latch when the peer turns out not to state the resolver in the render that sees the renewed pin answered, and opens once the peer states it again", async () => {
      const { task, lane, holds, session } =
        await latchedColdRequestBack(false);

      // The first standing that sees the answered record is the peer's
      // refusal of the lookup.
      act(() => {
        recordNegotiatedHostMethods(HOST_ID, ["epic.listCloudChats"]);
        lane.flush();
      });
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      expect(holds[1].released).toBe(false);
      expect(task.isPinned(session, CHAT_ID)).toBe(true);

      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(holds).toHaveLength(2);
    });

    it("keeps the latch while the renewed request waits on the serving line, though the lookup then drops and the answer stops counting, and opens once the line is recorded and the lookup and answer are back", async () => {
      const { task, lane, holds } = await latchedColdRequestBack(false);
      // The chat's serving peer states no line yet, and the attach attempt on
      // it is held: the answered request waits on the line.
      resetNegotiatedStreamVersions();
      attemptState.state.held = true;
      const quiet = async (): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
        });
        expect(botsPaneChatIds() ?? []).toEqual([]);
        expect(openTiles()).toEqual([]);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(holds[1].released).toBe(false);
      };

      act(() => {
        lane.flush();
      });
      await quiet();

      act(() => {
        resetNegotiatedManifests();
      });
      act(() => {
        lane.setIndexConfirmed(false);
      });
      await untilRecordIs(task.handle, CHAT_ID, "pending");
      await quiet();

      restoreResolver();
      act(() => {
        recordNegotiatedStreamMethodVersions(
          HOST_ID,
          new Map([
            [
              "chat.subscribe",
              { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
            ],
          ]),
        );
      });
      const before = pinFramesFor(lane);
      act(() => {
        lane.setIndexConfirmed(true);
      });
      await waitFor(() => {
        expect(pinFramesFor(lane) - before).toBe(1);
      });
      act(() => {
        lane.flush();
      });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(holds).toHaveLength(2);
    });

    it("says nothing more when the lookup comes back during a renewal whose pin is still queued", async () => {
      const { task, holds } = await backToLatchedColdRequest();

      restoreResolver();
      act(() => {
        view?.rerender(routeOn(task, INTENT));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_ARTIFACT_RECORD_WAIT_MS / 4);
      });

      expect(toastError).toHaveBeenCalledTimes(1);
      expect(botsPaneChatIds() ?? []).toEqual([]);
      expect(openTiles()).toEqual([]);
      expect(holds[1].released).toBe(false);
    });
  });

  describe("the route re-reads the record the request decided on", () => {
    it.each([
      {
        name: "nothing changes",
        change: (): void => undefined,
        placed: 1,
      },
      {
        name: "a pin turns live",
        change: (_task: LaneListing, lane: FakeEpicIndexLane): void => {
          lane.upsert([LIVE_ENTRY]);
        },
        placed: 0,
      },
      {
        name: "a pin is pending again, its session replaced",
        change: (task: LaneListing): void => {
          task.bind(laneOf([], "queued"));
        },
        placed: 0,
      },
    ])(
      "places $placed tile when $name between the request's answer and the route's open",
      async ({ change, placed }) => {
        const lane = laneOf([], "sync");
        let changed = false;
        whenAnswered.run = () => {
          const task = listing;
          if (task === null) throw new Error("no task is open");
          change(task, lane);
          changed = true;
        };
        mountOnLane({ readsThroughLane: true, lane, arm: "lanes" });

        if (placed === 1) {
          await waitFor(() => {
            expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
          });
        } else {
          await waitFor(() => {
            expect(changed).toBe(true);
          });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(
              AGENT_ARTIFACT_RECORD_WAIT_MS / 4,
            );
          });
          expect(openTiles()).toEqual([]);
        }
      },
    );
  });
});

describe("an agent opened by its address while its task lists only unarchived chats", () => {
  /**
   * The task holds no row of the answered chat, so the request waits for both
   * the index lane, on `lane`, and its one read by id, which `answerRead`
   * answers.
   */
  function mountAwaitingBoth() {
    signInLookupViewer(LOOKUP_VIEWER);
    const lane = laneOf([], "queued");
    const task = openLaneListing({
      epicId: EPIC_ID,
      hostId: HOST_ID,
      chats: [],
      readsThroughLane: true,
      lane,
      register: true,
      arm: "lanes",
    });
    listings.push(task);
    task.handle.store.setState({
      requestedChatListCoverage: "unarchived",
      chatListCoverage: "unarchived",
      chatRecordListAuthoritative: true,
      snapshotLoaded: true,
    });
    const host = createLookupHost(17, LOOKUP_VIEWER);
    // One per read the host is sent; a case answers the latest.
    const reads: PromiseWithResolvers<LookupReply>[] = [];
    host.answer = () => {
      const read = Promise.withResolvers<LookupReply>();
      reads.push(read);
      return read.promise;
    };
    const detach = attachChatLookupTransport(task.handle.store, host.transport);
    onTestFinished(() => {
      detach();
      host.queryClient.clear();
    });
    const agent = agentAnswer();
    answerWith({
      ...agent,
      identity: { ...agent.identity, ownerUserId: LOOKUP_VIEWER },
    });
    const holds = trackHolds(task);
    view = render(routeOn(task, INTENT));
    const session = task.session();
    if (session === null) throw new Error("no index session is open");
    return {
      task,
      lane,
      holds,
      host,
      answerLane: async (): Promise<void> => {
        const answered = untilRecordIs(task.handle, CHAT_ID, "unknown");
        await waitFor(() => {
          expect(task.isPinned(session, CHAT_ID)).toBe(true);
        });
        act(() => {
          lane.flush();
        });
        await act(() => answered);
      },
      answerRead: async (): Promise<void> => {
        act(() => {
          reads.at(-1)?.resolve({
            kind: "rows",
            chats: [
              lookupRow(CHAT_ID, {
                publicId: PUBLIC_ID,
                originHostId: HOST_ID,
                title: "Fix the build",
                archived: true,
                archivedAt: 5,
              }),
            ],
            absent: [],
            notChat: [],
          });
        });
        await waitFor(() => {
          expect(
            Object.hasOwn(task.handle.store.getState().chats.byId, CHAT_ID),
          ).toBe(true);
        });
      },
    };
  }

  it.each([
    { first: "the lane", second: "the read by id", laneFirst: true },
    { first: "the read by id", second: "the lane", laneFirst: false },
  ])(
    "opens nothing when $first answers and $second is still out, and opens the chat once both have",
    async ({ laneFirst }) => {
      const { host, answerLane, answerRead } = mountAwaitingBoth();
      await waitFor(() => {
        expect(host.requests).toEqual([[CHAT_ID]]);
      });

      await (laneFirst ? answerLane() : answerRead());

      expect(await stillAskingAfter(AGENT_ARTIFACT_RECORD_WAIT_MS / 4)).toBe(
        true,
      );
      expect(openTiles()).toEqual([]);

      await (laneFirst ? answerRead() : answerLane());

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("reads again on a return to the request, and opens the chat that arrived after its read and its index wait ran out", async () => {
    historyState.enabled = true;
    const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
    onTestFinished(observeNestedFocusTraversals(history));
    const { task, lane, holds, host } = mountAwaitingBoth();
    await waitFor(() => {
      expect(host.requests).toEqual([[CHAT_ID]]);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        Math.max(AGENT_ARTIFACT_RECORD_WAIT_MS, CHAT_READ_WAIT_MS),
      );
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);

    act(() => {
      task.handle.store.setState({
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: {
              ...chatProjection(CHAT_ID, "Fix the build"),
              userId: LOOKUP_VIEWER,
              hostId: HOST_ID,
            },
          },
        },
      });
    });
    act(() => {
      history.push(
        `${REQUEST_A_HREF}&focusPaneId=pane-moved&focusTileInstanceId=inst-moved`,
      );
    });
    act(() => {
      view?.rerender(
        routeOn(task, {
          ...INTENT,
          focusPaneId: "pane-moved",
          focusTileInstanceId: "inst-moved",
        }),
      );
    });
    act(() => {
      history.back();
    });
    act(() => {
      view?.rerender(routeOn(task, INTENT));
    });
    await waitFor(() => {
      expect(holds).toHaveLength(2);
    });
    act(() => {
      lane.flush();
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  /** The task's list comes to hold the answered chat. */
  function arrive(task: LaneListing): void {
    act(() => {
      task.handle.store.setState({
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: {
              ...chatProjection(CHAT_ID, "Fix the build"),
              userId: LOOKUP_VIEWER,
              hostId: HOST_ID,
            },
          },
        },
      });
    });
  }

  /** The person leaves the request's entry and comes back with Back. */
  function leaveAndReturn(task: LaneListing, history: RouterHistory): void {
    act(() => {
      history.push(
        `${REQUEST_A_HREF}&focusPaneId=pane-moved&focusTileInstanceId=inst-moved`,
      );
    });
    act(() => {
      view?.rerender(
        routeOn(task, {
          ...INTENT,
          focusPaneId: "pane-moved",
          focusTileInstanceId: "inst-moved",
        }),
      );
    });
    act(() => {
      history.back();
    });
    act(() => {
      view?.rerender(routeOn(task, INTENT));
    });
  }

  /** The lane says no artifact has the id, then the read by id runs out. */
  async function refusedForTheReadAlone() {
    historyState.enabled = true;
    const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
    onTestFinished(observeNestedFocusTraversals(history));
    const mounted = mountAwaitingBoth();
    await waitFor(() => {
      expect(mounted.host.requests).toEqual([[CHAT_ID]]);
    });
    await mounted.answerLane();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(openTiles()).toEqual([]);
    return { ...mounted, history };
  }

  /** Waits for the chat's tile, answering whatever the lane is asked meanwhile. */
  async function opened(lane: FakeEpicIndexLane): Promise<void> {
    await waitFor(() => {
      act(() => {
        lane.flush();
      });
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
  }

  it("opens the chat that arrived after its read alone ran out, on a return to the request", async () => {
    const { task, lane, history } = await refusedForTheReadAlone();
    arrive(task);

    leaveAndReturn(task, history);

    await opened(lane);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("sends no second read on a return while the first is still out, and opens the chat when it answers", async () => {
    const { task, lane, host, answerRead, history } =
      await refusedForTheReadAlone();

    leaveAndReturn(task, history);
    await act(async () => {
      lane.flush();
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS / 4);
    });
    expect(host.requests).toEqual([[CHAT_ID]]);
    await answerRead();

    await opened(lane);
    expect(host.requests).toEqual([[CHAT_ID]]);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("sends another read on a return once the first has failed and the list has answered since", async () => {
    historyState.enabled = true;
    const history = createMemoryHistory({ initialEntries: [REQUEST_A_HREF] });
    onTestFinished(observeNestedFocusTraversals(history));
    const { task, lane, host, answerLane, answerRead } = mountAwaitingBoth();
    const answerWhenAsked = host.answer;
    host.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    await answerLane();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS * 3);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    const failedSends = host.requests.length;
    host.answer = answerWhenAsked;
    act(() => {
      answerListUnchanged(task.handle.store);
    });

    leaveAndReturn(task, history);
    await waitFor(() => {
      act(() => {
        lane.flush();
      });
      expect(host.requests).toHaveLength(failedSends + 1);
    });
    await answerRead();

    await opened(lane);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("opens the chat the whole list brought, without another read, on a return to the request", async () => {
    const { task, lane, host, history } = await refusedForTheReadAlone();
    act(() => {
      task.handle.store.setState({
        requestedChatListCoverage: "whole",
        chatListCoverage: "whole",
      });
    });
    arrive(task);

    leaveAndReturn(task, history);

    await opened(lane);
    expect(host.requests).toEqual([[CHAT_ID]]);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
