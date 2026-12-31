import {
  canonicalIndexLevelKey,
  currentIndexPinAnswer,
  indexLevelOf,
  indexPinOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
/**
 * Where a task read through the index lane lands, driven through the REAL
 * `useEpicRouteSynchronization`, `useLandingIndexArtifacts`, auto-open
 * resolver, canvas store and a real session served by the fake index lane.
 *
 * A lane task holds no artifact list: its records are chats only. The landing
 * pins the artifacts it is asked for, reads the root level's total, and asks
 * `epic.index.firstOpenable` only once it reaches that step. What is faked is
 * the serving computer (`FakeEpicIndexLane` and the fake questions); the
 * router, the cloud chat list and the record selectors are stubbed at their
 * hook boundary.
 */
import { EPIC_INDEX_MAX_PINS } from "@traycer/protocol/host/epic/index-subscribe";
import { useLandingFirstOpenable } from "../hooks/use-landing-index-artifacts";
import {
  FirstLandingContext,
  RememberedLandingFocusContext,
  useFirstLanding,
} from "../first-landing-state";
import type { RememberedLandingFocus } from "../remembered-landing-focus";
import { FirstLanding, FirstLandingWait } from "../first-landing";
import { EpicRouteSessionBody } from "../epic-route-session-body";
import { FirstChatScope } from "../first-chat-wait";
import { useFirstChatPending } from "../first-chat-pending";
import { useBotListPresentation } from "@/components/task-bots/task-panel/task-rail-context";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import {
  act,
  cleanup,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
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
  Profiler,
  use,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  installPagedIndexLane,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { QueryClientProvider } from "@tanstack/react-query";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  laneStateSnapshot,
  laneStatusSnapshot,
  LIVE_TASK,
  servePagedTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useTabsStore } from "@/stores/tabs/store";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
} from "@/stores/tabs/layout";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  resolveTabEpicIdentity,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  clearCommentEditorRegistryForTests,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import {
  markExplicitNestedFocusIntent,
  markReturnedToNestedFocusRequest,
  nestedFocusRequestIdentity,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

const EPIC_ID = "epic-index-landing";
const TAB_ID = "tab-index-landing";
const OTHER_TAB = "tab-index-landing-elsewhere";

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: "chat" | "spec";
  readonly status: null;
  readonly hostId: string;
}

// The task's own records: a lane task holds chats only.
const recordsStore = vi.hoisted(() => {
  let records: ReadonlyArray<unknown> = [];
  const listeners = new Set<() => void>();
  return {
    get: () => records,
    set(next: ReadonlyArray<unknown>): void {
      records = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
const rememberedFocus = vi.hoisted(() => ({ id: null as string | null }));
const useStoredFocus = vi.hoisted(() => ({ enabled: false }));
const cloudListPending = vi.hoisted(() => ({ value: false }));
const emptyCloudAnswer = vi.hoisted(() => ({ chats: [] }));
const readRealSnapshot = vi.hoisted(() => ({ enabled: false }));
const navigateMock = vi.hoisted(() =>
  vi.fn(() => Promise.resolve() as Promise<unknown>),
);

const viewport = vi.hoisted(() => ({ twoTilesFit: false }));

vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => viewport.twoTilesFit,
}));
vi.mock("@/components/epic-canvas/epic-shell", () => ({
  EpicShell: ({ tabId }: { readonly tabId: string }) =>
    tabId === TAB_ID ? (
      <FirstChatScope epicId={EPIC_ID} tabId={tabId} enabled>
        <LandingPicture />
        <SidebarLandingWait />
      </FirstChatScope>
    ) : null,
}));
vi.mock("@/hooks/chats/use-epic-chat-records", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-epic-chat-records")
  >()),
  useEpicSyncChatRecords: () => null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const router = {
    history: {},
    navigate: navigateMock,
    state: {
      get location() {
        return { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} };
      },
    },
  };
  return {
    ...(await importOriginal<typeof import("@tanstack/react-router")>()),
    useNavigate: () => navigateMock,
    useRouter: () => router,
  };
});
vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-test",
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({
    data: emptyCloudAnswer,
    isEnabled: true,
    isSuccess: !cloudListPending.value,
    isError: false,
    isPending: cloudListPending.value,
    isFetching: cloudListPending.value,
    failureCount: 0,
    error: null,
  }),
  useCloudChatHasCloudAuthorization: () => true,
}));
vi.mock("@/hooks/environment/use-environment-arms", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChatState: () => ({ chats: [], settled: true }),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    epicNodeRecency: () => ({}),
    useEpicArtifactRecords: (): ReadonlyArray<never> =>
      useSyncExternalStore(
        recordsStore.subscribe,
        recordsStore.get,
      ) as ReadonlyArray<never>,
    useEpicChatRecordListAuthoritative: () => true,
    useEpicChatRecordListFailed: () => false,
    useEpicLastFocusedArtifactId: () => {
      const stored = actual.useEpicLastFocusedArtifactId();
      return useStoredFocus.enabled ? stored : rememberedFocus.id;
    },
    useEpicSnapshotLoaded: () =>
      actual.useEpicSnapshotLoaded() || !readRealSnapshot.enabled,
    useEpicShown: () => actual.useEpicShown() || !readRealSnapshot.enabled,
  };
});

let rig: IndexLaneRig;

function intent(over: Partial<EpicRouteFocusIntent>): EpicRouteFocusIntent {
  return {
    epicId: EPIC_ID,
    tabId: TAB_ID,
    focusedAt: 1,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    focusPaneId: undefined,
    focusTileInstanceId: undefined,
    ...over,
  };
}

/** Commits of the mounted landing; React stops a loop of them with an error. */
const landingCommits = { count: 0 };
const LANDING_COMMIT_CAP = 300;

function Landing(props: { readonly intent: EpicRouteFocusIntent }): ReactNode {
  // A loop fails here, bounded, rather than exhausting the worker.
  if (landingCommits.count > LANDING_COMMIT_CAP) {
    throw new Error("The landing committed without settling.");
  }
  useEpicRouteSynchronization(props.intent);
  return null;
}

/** The hook reads the open task, so it mounts once the session has opened it. */
function WhenSessionOpen(props: {
  readonly intent: EpicRouteFocusIntent;
}): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : (
    <Profiler
      id="landing"
      onRender={() => {
        landingCommits.count += 1;
      }}
    >
      <Landing intent={props.intent} />
    </Profiler>
  );
}

function LandingPicture() {
  return useFirstLanding() ? <FirstLandingWait /> : null;
}

function SidebarLandingWait() {
  const artifactsWaiting = useFirstChatPending(EPIC_ID, TAB_ID);
  const bots = useBotListPresentation({
    epicId: EPIC_ID,
    tabId: TAB_ID,
    first: "chat-ready",
    rowCount: 1,
  });
  return (
    <>
      <output aria-label="Bots landing wait">{String(bots.pending)}</output>
      <output aria-label="Artifacts landing wait">
        {String(artifactsWaiting)}
      </output>
    </>
  );
}

function expectSidebarLandingWait(waiting: boolean) {
  expect(screen.getByLabelText("Bots landing wait").textContent).toBe(
    String(waiting),
  );
  expect(screen.getByLabelText("Artifacts landing wait").textContent).toBe(
    String(waiting),
  );
}

function mountFirstLanding() {
  return mountLandingWithProbe(null);
}

function mountLandingWithProbe(probe: ReactNode) {
  return render(
    <EpicSurfaceActiveContext value>
      <FirstLanding epicId={EPIC_ID} tabId={TAB_ID}>
        {probe}
        <FirstChatScope epicId={EPIC_ID} tabId={TAB_ID} enabled>
          <LandingPicture />
          <SidebarLandingWait />
          <WhenSessionOpen intent={intent({})} />
        </FirstChatScope>
      </FirstLanding>
    </EpicSurfaceActiveContext>,
    { wrapper: rig.Wrapper },
  );
}

function landingSurfaces(active: boolean, second: boolean) {
  return (
    <>
      <EpicSurfaceActiveContext value={active}>
        <EpicRouteSessionBody epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSurfaceActiveContext>
      {second ? (
        <EpicSessionProvider epicId={EPIC_ID} tabId={OTHER_TAB}>
          <EpicSurfaceActiveContext value={!active}>
            <EpicRouteSessionBody epicId={EPIC_ID} tabId={OTHER_TAB} />
          </EpicSurfaceActiveContext>
        </EpicSessionProvider>
      ) : null}
    </>
  );
}

function mount(over: Partial<EpicRouteFocusIntent>) {
  return render(<WhenSessionOpen intent={intent(over)} />, {
    wrapper: rig.Wrapper,
  });
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Every artifact or chat the canvas has held a tile for, in the order each
 * first appeared. What the landing opened is read from this, not from the
 * tiles left standing: a person may close them, and on the index lane a
 * landed tile stays open while its pin is live.
 */
let opened: string[] = [];
let stopWatchingCanvas: () => void = () => undefined;

function watchCanvas(): void {
  opened = [];
  stopWatchingCanvas = useEpicCanvasStore.subscribe((state) => {
    const canvas = state.canvasByTabId[TAB_ID];
    if (canvas === undefined) return;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile !== undefined && !opened.includes(tile.id)) {
        opened.push(tile.id);
      }
    }
  });
}

function openIds(): string[] {
  return [...opened];
}

function seedActiveHeaderTab(): void {
  const ref = { kind: "epic" as const, id: TAB_ID };
  const layout = {
    ...emptyTabStripLayout(),
    items: [{ kind: "tab" as const, id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    activationHistory: [ref],
  };
  useTabsStore.setState({
    ...layout,
    stripOrder: flattenLayoutRefs(layout),
  });
}

function rootChat(id: string): TestRecord {
  return {
    id,
    parentId: null,
    name: id,
    type: "chat",
    status: null,
    hostId: "host-test",
  };
}

/**
 * Answers the oldest frame the queued lane holds and no other: the root level
 * is watched before the remembered artifact is pinned, so this gives the
 * level's total while the pin is still unanswered.
 */
async function answerOldestQueuedFrame(): Promise<void> {
  const session = rig.lane.session;
  const frame = session.queued.shift();
  if (frame === undefined) throw new Error("expected a frame the lane holds");
  await act(async () => {
    rig.lane.answer(session, frame);
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function answerQueuedPin(artifactId: string): Promise<void> {
  const wire = rig.lane.session;
  const index = wire.queued.findIndex(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((pin) => pin.artifactId === artifactId),
  );
  if (index < 0) throw new Error("expected a queued pin");
  const [frame] = wire.queued.splice(index, 1);
  act(() => rig.lane.answer(wire, frame));
  await settle(0);
}

async function answerHeldPin(artifactId: string): Promise<void> {
  const wire = rig.lane.session;
  const pin = wire.sentFrames.findLast(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((entry) => entry.artifactId === artifactId),
  );
  if (pin?.kind !== "pin") throw new Error("expected a sent pin");
  act(() =>
    wire.deliver({
      kind: "pins",
      hasBinaryPayload: false,
      authorityEpoch: rig.lane.authorityEpoch,
      generation: pin.generation,
      answers: [{ artifactId, grade: "row", answer: { state: "held" } }],
    }),
  );
  await settle(0);
}

function firstOpenableCount(): number {
  return rig.questions.requests("firstOpenable").length;
}

describe("where a task read through the index lane lands", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Index landing");
    landingCommits.count = 0;
    watchCanvas();
    seedActiveHeaderTab();
    recordsStore.set([]);
    rememberedFocus.id = null;
    useStoredFocus.enabled = false;
    cloudListPending.value = false;
    readRealSnapshot.enabled = false;
    navigateMock.mockClear();
    resetNestedFocusNavigationIntentsForTests();
  });

  afterEach(() => {
    cleanup();
    stopWatchingCanvas();
    disposeIndexLaneRig();
    vi.useRealTimers();
    useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
  });

  it("keeps the first picture through the one recovery ask, then releases it", async () => {
    const finish = vi.fn();
    const artifact = entryOf("spec-first", { title: "First spec" }).artifact;
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    const initial = rig.questions.holdNext("firstOpenable");
    const recovery = rig.questions.holdNext("firstOpenable");
    render(
      <FirstLandingContext value={finish}>
        <WhenSessionOpen intent={intent({})} />
      </FirstLandingContext>,
      { wrapper: rig.Wrapper },
    );
    await settle(0);
    await settle(0);
    expect(firstOpenableCount()).toBe(1);
    expect(finish).not.toHaveBeenCalled();
    initial.release({ kind: "unavailable", reason: "loading" });
    await settle(0);
    await settle(100);
    expect(firstOpenableCount()).toBe(2);
    expect(finish).not.toHaveBeenCalled();
    recovery.release({ kind: "answer", artifact });
    await settle(100);
    expect(openIds()).toEqual(["spec-first"]);
    expect(finish).toHaveBeenCalled();
  });

  it.each(["loading", "notOpen"] as const)(
    "releases the first picture on an exhausted %s answer",
    async (reason) => {
      const finish = vi.fn();
      rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
      rig.questions.answer("firstOpenable", { kind: "unavailable", reason });
      render(
        <FirstLandingContext value={finish}>
          <WhenSessionOpen intent={intent({})} />
        </FirstLandingContext>,
        { wrapper: rig.Wrapper },
      );
      await settle(0);
      await settle(100);
      expect(firstOpenableCount()).toBe(reason === "loading" ? 2 : 1);
      expect(finish).toHaveBeenCalled();
      expect(openIds()).toEqual([]);
    },
  );

  it("opens the first openable artifact of a task with no chats, asking only once the root total is known", async () => {
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-first", { title: "First spec" }).artifact,
    });
    rig.lane.mode = "queued";

    mount({});
    await settle(0);

    // The lane has not answered the root level: nothing is asked yet.
    expect(firstOpenableCount()).toBe(0);
    expect(openIds()).toEqual([]);

    await act(async () => {
      rig.lane.flush();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(0);

    expect(firstOpenableCount()).toBe(1);
    expect(openIds()).toEqual(["spec-first"]);
  });

  it("asks nothing and opens nothing for a task whose root total is 0", async () => {
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });

    mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(0);
    expect(openIds()).toEqual([]);
  });

  it("lands on a root chat without asking for the first openable artifact", async () => {
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-first", { title: "First spec" }).artifact,
    });
    recordsStore.set([rootChat("chat-root")]);

    mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(0);
    expect(openIds()).toEqual(["chat-root"]);
  });

  it("places the ready chat when the first standing is unconfirmed and never reopens the remembered id", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    recordsStore.set([rootChat("chat-root")]);
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.setIndexConfirmed(false);
    Object.defineProperty(rig.lane, "autoConnect", { value: false });
    mountFirstLanding();
    await settle(0);
    expect(openIds()).toEqual([]);
    expect(screen.getByText("Loading conversation…")).toBeDefined();

    act(() => rig.lane.session.connect());
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();

    act(() => rig.lane.setIndexConfirmed(true));
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected a confirmed index");
    const release = session.acquirePin(remembered, "row");
    try {
      await settle(0);
      expect(session.pinAnswerConfirmed(remembered)).toBe(true);
      expect(openIds()).toEqual(["chat-root"]);
    } finally {
      act(release);
    }
  });

  it("waits for the root before placing a ready chat on cold acquisition without remembered focus", async () => {
    recordsStore.set([rootChat("chat-root")]);
    Object.defineProperty(rig.lane, "autoConnect", { value: false });
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    expect(openIds()).toEqual([]);
    act(() => rig.lane.session.connect());
    await settle(0);
    expect(openIds()).toEqual([]);
    await answerOldestQueuedFrame();
    expect(openIds()).toEqual(["chat-root"]);
  });

  it("releases the first picture if the index stream ends during acquisition", async () => {
    rememberedFocus.id = "spec-remembered";
    recordsStore.set([rootChat("chat-root")]);
    Object.defineProperty(rig.lane, "autoConnect", { value: false });
    mountFirstLanding();
    await settle(0);
    expect(openIds()).toEqual([]);
    expect(screen.getByText("Loading conversation…")).toBeDefined();

    act(() => rig.lane.session.closeFatally());
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
  });

  it.each(["before", "with", "after"] as const)(
    "settles a remembered pin refused %s the root reply without asking again",
    async (order) => {
      const remembered = "spec-remembered";
      rememberedFocus.id = remembered;
      recordsStore.set([rootChat("chat-root")]);
      rig.lane.mode = "queued";
      mountFirstLanding();
      await settle(0);
      const wire = rig.lane.session;
      const pin = wire.queued.find((frame) => frame.kind === "pin");
      if (pin?.kind !== "pin") throw new Error("expected a queued pin");
      const countAsks = () =>
        wire
          .sentOfKind("pin")
          .flatMap((frame) =>
            frame.pins.filter(({ artifactId }) => artifactId === remembered),
          ).length;
      const refuse = () =>
        wire.deliver({
          kind: "refused",
          hasBinaryPayload: false,
          authorityEpoch: rig.lane.authorityEpoch,
          refusal: {
            target: "coverage",
            frame: "pin",
            generation: pin.generation,
          },
          reason: { reason: "budget", budget: "pins" },
        });
      expect(countAsks()).toBe(1);
      expectSidebarLandingWait(true);
      if (order === "after") await answerOldestQueuedFrame();
      if (order === "with") {
        const root = wire.queued.shift();
        if (root?.kind !== "watch") throw new Error("expected the root watch");
        act(() => {
          refuse();
          rig.lane.answer(wire, root);
        });
      } else {
        act(refuse);
      }
      await settle(0);
      if (order === "before") {
        expect(openIds()).toEqual([]);
        expectSidebarLandingWait(true);
        await answerOldestQueuedFrame();
      }
      expect(openIds()).toEqual(["chat-root"]);
      expect(countAsks()).toBe(1);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);
    },
  );

  it.each([false, true])(
    "does not re-pin a generation-rejected landing when a separate holder is %s",
    async (holdsRemembered) => {
      const remembered = "spec-remembered";
      const ordinary = "spec-ordinary";
      rememberedFocus.id = remembered;
      recordsStore.set([rootChat("chat-root")]);
      rig.lane.upsert([entryOf(ordinary, { title: "Ordinary" })]);
      rig.lane.mode = "queued";
      mountFirstLanding();
      await settle(0);
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected the initial index");
      const releaseOrdinary = session.acquirePin(ordinary, "row");
      const releaseRemembered = holdsRemembered
        ? session.acquirePin(remembered, "row")
        : () => undefined;
      try {
        await settle(0);
        const old = rig.lane.session;
        expect(old.queued.some(({ kind }) => kind === "watch")).toBe(true);
        const pin = old
          .sentOfKind("pin")
          .find((frame) =>
            frame.pins.some(({ artifactId }) => artifactId === remembered),
          );
        if (pin === undefined) throw new Error("expected the remembered pin");
        expectSidebarLandingWait(true);
        act(() =>
          old.deliver({
            kind: "refused",
            hasBinaryPayload: false,
            authorityEpoch: rig.lane.authorityEpoch,
            refusal: {
              target: "coverage",
              frame: "pin",
              generation: pin.generation,
            },
            reason: { reason: "generationNotIncreasing" },
          }),
        );
        await settle(0);
        const replacement = rig.lane.session;
        expect(replacement).not.toBe(old);
        expect(old.closed).toBe(true);
        const count = (id: string) =>
          replacement
            .sentOfKind("pin")
            .flatMap((frame) =>
              frame.pins.filter(({ artifactId }) => artifactId === id),
            ).length;
        expect(count(remembered)).toBe(holdsRemembered ? 1 : 0);
        expect(count(ordinary)).toBe(1);
        await answerOldestQueuedFrame();
        expect(openIds()).toEqual(["chat-root"]);
        expect(screen.queryByText("Loading conversation…")).toBeNull();
        expectSidebarLandingWait(false);
        await answerQueuedPin(ordinary);
        expect(session.pinAnswerConfirmed(ordinary)).toBe(true);
        expect(count(remembered)).toBe(holdsRemembered ? 1 : 0);
        expect(count(ordinary)).toBe(1);
      } finally {
        act(() => {
          releaseRemembered();
          releaseOrdinary();
        });
      }
    },
  );

  it.each([
    { order: "refusal while standing", reason: "budget", timing: "split" },
    {
      order: "refusal during hold with split return",
      reason: "budget",
      timing: "split",
    },
    {
      order: "refusal during hold with plan flush before return",
      reason: "budget",
      timing: "flush-before-return",
    },
    {
      order: "refusal and return in one batch",
      reason: "budget",
      timing: "batch-return",
    },
    {
      order: "loss, refusal and return in one batch",
      reason: "budget",
      timing: "batch-all",
    },
    {
      order: "return then refusal before the plan flush",
      reason: "budget",
      timing: "return-before-refusal",
    },
    {
      order: "generation cancellation during hold with split return",
      reason: "generationNotIncreasing",
      timing: "split",
    },
    {
      order: "generation cancellation and return in one batch",
      reason: "generationNotIncreasing",
      timing: "batch-return",
    },
    { order: "standing loss without refusal", reason: "none", timing: "split" },
  ] as const)(
    "keeps the landing decision across $order",
    async ({ order, reason, timing }) => {
      const remembered = "spec-remembered";
      rememberedFocus.id = remembered;
      cloudListPending.value = true;
      rig.lane.mode = "queued";
      rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
      mountFirstLanding();
      await settle(0);
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected the initial index");
      const release = session.acquirePin(remembered, "row");
      let released = false;
      try {
        const originalWire = rig.lane.session;
        const original = originalWire
          .sentOfKind("pin")
          .find((frame) =>
            frame.pins.some(({ artifactId }) => artifactId === remembered),
          );
        if (original === undefined)
          throw new Error("expected the remembered pin");
        const reject = () => {
          const index = originalWire.queued.indexOf(original);
          if (index < 0) throw new Error("expected the pending pin");
          originalWire.queued.splice(index, 1);
          originalWire.deliver({
            kind: "refused",
            hasBinaryPayload: false,
            authorityEpoch: rig.lane.authorityEpoch,
            refusal: {
              target: "coverage",
              frame: "pin",
              generation: original.generation,
            },
            reason:
              reason === "generationNotIncreasing"
                ? { reason: "generationNotIncreasing" }
                : { reason: "budget", budget: "pins" },
          });
        };
        if (order === "refusal while standing") {
          act(reject);
          await settle(0);
        }
        if (timing === "batch-all") {
          await act(async () => {
            rig.lane.setIndexConfirmed(false);
            reject();
            rig.lane.setIndexConfirmed(true);
            await vi.advanceTimersByTimeAsync(0);
          });
        } else {
          act(() => rig.lane.setIndexConfirmed(false));
          await settle(0);
          expect(
            getEpicSessionController().readArtifactIndexSession(EPIC_ID),
          ).toBeNull();
          if (timing === "batch-return") {
            await act(async () => {
              reject();
              rig.lane.setIndexConfirmed(true);
              await vi.advanceTimersByTimeAsync(0);
            });
          } else if (timing === "return-before-refusal") {
            await act(async () => {
              rig.lane.setIndexConfirmed(true);
              reject();
              await vi.advanceTimersByTimeAsync(0);
            });
          } else {
            if (reason !== "none" && order !== "refusal while standing")
              act(reject);
            if (timing === "flush-before-return") await settle(0);
            act(() => rig.lane.setIndexConfirmed(true));
            await settle(0);
          }
        }
        expect(openIds()).toEqual([]);
        await act(async () => {
          rig.lane.flush();
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(session.pinAnswerConfirmed(remembered)).toBe(true);
        cloudListPending.value = false;
        act(() => recordsStore.set([rootChat("chat-root")]));
        await settle(0);
        expect(openIds()).toEqual([
          reason === "none" ? remembered : "chat-root",
        ]);
        expect(screen.queryByText("Loading conversation…")).toBeNull();
        expectSidebarLandingWait(false);
        act(release);
        released = true;
        await settle(0);
        if (reason !== "none")
          expect(indexPinOf(session.store.getState(), remembered)).toBeNull();
      } finally {
        if (!released) act(release);
      }
    },
  );

  it("releases a ready chat on a batched hold refusal while another holder is pending", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    cloudListPending.value = true;
    rig.lane.mode = "queued";
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    mountFirstLanding();
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the initial index");
    const wire = rig.lane.session;
    const root = wire
      .sentOfKind("watch")[0]
      ?.levels.find(({ key }) => key.position.kind === "root");
    if (root === undefined) throw new Error("expected the root watch");
    const rootHold = session.holdLevel(root.key);
    const release = session.acquirePin(remembered, "row");
    try {
      await answerOldestQueuedFrame();
      const original = wire
        .sentOfKind("pin")
        .find((frame) =>
          frame.pins.some(({ artifactId }) => artifactId === remembered),
        );
      if (original === undefined)
        throw new Error("expected the remembered pin");
      act(() => rig.lane.setIndexConfirmed(false));
      await settle(0);
      const at = wire.queued.indexOf(original);
      if (at < 0) throw new Error("expected the pending pin");
      wire.queued.splice(at, 1);
      await act(async () => {
        wire.deliver({
          kind: "refused",
          hasBinaryPayload: false,
          authorityEpoch: rig.lane.authorityEpoch,
          refusal: {
            target: "coverage",
            frame: "pin",
            generation: original.generation,
          },
          reason: { reason: "budget", budget: "pins" },
        });
        rig.lane.setIndexConfirmed(true);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(session.pinAnswerConfirmed(remembered)).toBe(false);
      expect(wire.sentOfKind("pin")).toHaveLength(2);
      cloudListPending.value = false;
      act(() => recordsStore.set([rootChat("chat-root")]));
      await settle(0);
      expect(openIds()).toEqual(["chat-root"]);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);
      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(session.pinAnswerConfirmed(remembered)).toBe(true);
      expect(openIds()).toEqual(["chat-root"]);
    } finally {
      act(() => {
        release();
        rootHold.release();
      });
    }
  });

  it("places a ready chat when standing alone is lost after the root answered", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    cloudListPending.value = true;
    rig.lane.mode = "queued";
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    mountFirstLanding();
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the initial index");
    const rootHold = session.holdLevel({
      position: { kind: "root" },
      sort: { field: "updated", direction: "desc" },
    });
    const release = session.acquirePin(remembered, "row");
    try {
      await answerOldestQueuedFrame();
      cloudListPending.value = false;
      act(() => recordsStore.set([rootChat("chat-root")]));
      await settle(0);
      expect(openIds()).toEqual([]);
      expect(screen.getByText("Loading conversation…")).toBeDefined();
      expectSidebarLandingWait(true);

      act(() => rig.lane.setIndexConfirmed(false));
      await settle(0);
      expect(openIds()).toEqual(["chat-root"]);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);
      act(() => rig.lane.setIndexConfirmed(true));
      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(session.pinAnswerConfirmed(remembered)).toBe(true);
      expect(openIds()).toEqual(["chat-root"]);
    } finally {
      act(() => {
        release();
        rootHold.release();
      });
    }
  });

  it("asks a remembered pin again in a new epoch if no placement has run", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    cloudListPending.value = true;
    rig.lane.mode = "queued";
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    mountFirstLanding();
    await settle(0);
    const original = rig.lane.session;
    const pin = original
      .sentOfKind("pin")
      .find((frame) =>
        frame.pins.some(({ artifactId }) => artifactId === remembered),
      );
    if (pin === undefined) throw new Error("expected the remembered pin");
    const at = original.queued.indexOf(pin);
    if (at < 0) throw new Error("expected the pending pin");
    original.queued.splice(at, 1);
    act(() =>
      original.deliver({
        kind: "refused",
        hasBinaryPayload: false,
        authorityEpoch: rig.lane.authorityEpoch,
        refusal: {
          target: "coverage",
          frame: "pin",
          generation: pin.generation,
        },
        reason: { reason: "budget", budget: "pins" },
      }),
    );
    await settle(0);
    expect(openIds()).toEqual([]);

    const previousAsks = original.sentOfKind("pin").length;
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(0);
    const wire = rig.lane.session;
    expect(
      wire
        .sentOfKind("pin")
        .slice(wire === original ? previousAsks : 0)
        .some((frame) =>
          frame.pins.some(({ artifactId }) => artifactId === remembered),
        ),
    ).toBe(true);
    await act(async () => {
      rig.lane.flush();
      await vi.advanceTimersByTimeAsync(0);
    });
    cloudListPending.value = false;
    act(() => recordsStore.set([rootChat("chat-root")]));
    await settle(0);
    expect(openIds()).toEqual([remembered]);
  });

  it("releases the retired pin session from a surface that has already placed its chat", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    recordsStore.set([rootChat("chat-root")]);
    rig.lane.mode = "queued";
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    const capture: { current: RememberedLandingFocus | null } = {
      current: null,
    };
    function CaptureFocus() {
      const focus = use(RememberedLandingFocusContext);
      useLayoutEffect(() => {
        capture.current = focus;
      }, [focus]);
      return null;
    }
    mountLandingWithProbe(<CaptureFocus />);
    await settle(0);
    await answerOldestQueuedFrame();
    const controller = getEpicSessionController();
    const firstSession = controller.readArtifactIndexSession(EPIC_ID);
    if (firstSession === null) throw new Error("expected the initial index");
    const oldWire = rig.lane.session;
    const pin = oldWire
      .sentOfKind("pin")
      .find(({ pins }) =>
        pins.some(({ artifactId }) => artifactId === remembered),
      );
    if (pin === undefined) throw new Error("expected the remembered pin");
    const at = oldWire.queued.indexOf(pin);
    if (at === -1) throw new Error("expected a pending pin");
    oldWire.queued.splice(at, 1);
    act(() =>
      oldWire.deliver({
        kind: "refused",
        hasBinaryPayload: false,
        authorityEpoch: rig.lane.authorityEpoch,
        refusal: {
          target: "coverage",
          frame: "pin",
          generation: pin.generation,
        },
        reason: { reason: "budget", budget: "pins" },
      }),
    );
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
    expectSidebarLandingWait(false);
    const focus = capture.current;
    if (focus === null) throw new Error("expected the mounted surface");
    expect(focus.store.getState().uncovered?.session).toBe(firstSession);

    const sentBefore = oldWire.sentOfKind("pin").length;
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(0);
    const replacement = controller.readArtifactIndexSession(EPIC_ID);
    if (replacement === null)
      throw new Error("expected a confirmed replacement");
    expect(replacement).not.toBe(firstSession);
    expect(replacement.store.getState().authorityEpoch).toBe("epoch-2");
    expect(capture.current).toBe(focus);
    expect(focus.store.getState().uncovered).toBeNull();
    expect(focus.store.getState().passed.has(remembered)).toBe(true);
    const wire = rig.lane.session;
    expect(
      wire.sentOfKind("pin").slice(wire === oldWire ? sentBefore : 0),
    ).toEqual([]);
    await act(async () => {
      rig.lane.flush();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(openIds()).toEqual(["chat-root"]);
    expectSidebarLandingWait(false);
  });

  it("stops the landing plan when its live subscription closes before the root reply", async () => {
    rememberedFocus.id = "spec-remembered";
    recordsStore.set([rootChat("chat-root")]);
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    const wire = rig.lane.session;
    expect(wire.queued.some(({ kind }) => kind === "watch")).toBe(true);
    expectSidebarLandingWait(true);
    act(() => wire.closeFatally());
    await settle(0);
    const sentAtClose = wire.sentFrames.length;
    expect(openIds()).toEqual(["chat-root"]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expectSidebarLandingWait(false);
    await settle(10_000);
    expect(wire.sentFrames).toHaveLength(sentAtClose);
    expect(firstOpenableCount()).toBe(0);
  });

  it("places a cold remembered chat without waiting for standing or root", async () => {
    rememberedFocus.id = "chat-root";
    recordsStore.set([rootChat("chat-root")]);
    Object.defineProperty(rig.lane, "autoConnect", { value: false });
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    act(() => rig.lane.session.connect());
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
    expect(firstOpenableCount()).toBe(0);
  });

  it("redeclares an externally held remembered pin on false and true replacement standing", async () => {
    const remembered = "spec-remembered";
    cloudListPending.value = true;
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the initial index");
    const release = session.acquirePin(remembered, "row");
    try {
      await answerOldestQueuedFrame();
      const wire = rig.lane.session;
      const countAsks = () =>
        wire
          .sentOfKind("pin")
          .flatMap((frame) =>
            frame.pins.filter(({ artifactId }) => artifactId === remembered),
          ).length;
      expect(countAsks()).toBe(1);
      act(() => wire.drop());
      act(() => {
        rig.lane.setIndexConfirmed(false);
        wire.connect();
      });
      await settle(0);
      expect(session.store.getState().indexConfirmed).toBe(false);
      expect(countAsks()).toBe(2);
      act(() => rig.lane.setIndexConfirmed(true));
      await settle(0);
      expect(countAsks()).toBe(3);
      rememberedFocus.id = remembered;
      cloudListPending.value = false;
      act(() => recordsStore.set([rootChat("chat-root")]));
      await settle(0);
      await act(async () => {
        for (const watch of wire.queued.filter(({ kind }) => kind === "watch"))
          rig.lane.answer(wire, watch);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(openIds()).toEqual([]);
      await answerHeldPin(remembered);
      expect(openIds()).toEqual(["chat-root"]);
      expect(countAsks()).toBe(3);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);
    } finally {
      act(release);
    }
  });

  it("passes a remembered pin that the full coverage budget leaves uncovered", async () => {
    const remembered = "spec-remembered";
    cloudListPending.value = true;
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected a confirmed index");
    const releases = Array.from({ length: EPIC_INDEX_MAX_PINS }, (_, index) =>
      session.acquirePin(`occupied-${index}`, "row"),
    );
    let releaseRemembered: () => void = () => undefined;
    try {
      await settle(0);
      releaseRemembered = session.acquirePin(remembered, "row");
      await settle(0);
      rememberedFocus.id = remembered;
      cloudListPending.value = false;
      act(() => recordsStore.set([rootChat("chat-root")]));
      await settle(0);
      await answerOldestQueuedFrame();
      await settle(0);
      expect(indexPinOf(session.store.getState(), remembered)).toMatchObject({
        grade: null,
        answer: null,
      });
      expect(openIds()).toEqual(["chat-root"]);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
    } finally {
      act(() => {
        releaseRemembered();
        releases.forEach((release) => release());
      });
    }
  });

  describe.each(["initial", "replacement"] as const)(
    "a remembered pin on the %s subscription",
    (subscription) => {
      it.each(["live", "held", "deleted", "unknownId"] as const)(
        "waits for %s before placing",
        async (answer) => {
          const remembered = "spec-remembered";
          rememberedFocus.id = remembered;
          if (answer === "live" || answer === "held") {
            rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
          } else if (answer === "deleted") {
            rig.lane.remove([markerOf(remembered)]);
          }
          rig.lane.mode = "queued";
          mountFirstLanding();
          await settle(0);
          const wire = rig.lane.session;
          if (subscription === "replacement") {
            act(() => {
              rig.lane.setIndexConfirmed(false);
              wire.drop();
              rig.lane.setIndexConfirmed(true);
              wire.connect();
            });
            await settle(0);
          }
          await answerOldestQueuedFrame();
          act(() => recordsStore.set([rootChat("chat-root")]));
          await settle(0);
          expect(openIds()).toEqual([]);
          expect(screen.getByText("Loading conversation…")).toBeDefined();

          if (answer === "held") {
            await answerHeldPin(remembered);
          } else {
            await answerQueuedPin(remembered);
          }
          expect(openIds()).toEqual([
            answer === "live" ? remembered : "chat-root",
          ]);
          expect(screen.queryByText("Loading conversation…")).toBeNull();
        },
      );
    },
  );

  it("takes live after held only if it arrives before placement", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    cloudListPending.value = true;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    await answerOldestQueuedFrame();
    await answerHeldPin(remembered);
    expect(openIds()).toEqual([]);
    await answerQueuedPin(remembered);
    expect(openIds()).toEqual([remembered]);
  });

  it("passes a pin that changes from live to held before placement", async () => {
    const remembered = "spec-remembered";
    const entry = entryOf(remembered, { title: "Remembered" });
    rememberedFocus.id = remembered;
    recordsStore.set([rootChat("chat-root")]);
    rig.lane.upsert([entry]);
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    await answerOldestQueuedFrame();
    expect(openIds()).toEqual([]);
    const wire = rig.lane.session;
    const pin = wire.sentFrames.findLast((frame) => frame.kind === "pin");
    if (pin?.kind !== "pin") throw new Error("expected a sent pin");
    const envelope = {
      kind: "pins" as const,
      hasBinaryPayload: false as const,
      authorityEpoch: rig.lane.authorityEpoch,
      generation: pin.generation,
    };
    act(() =>
      wire.deliverAll([
        {
          ...envelope,
          answers: [
            {
              artifactId: remembered,
              grade: "row",
              answer: {
                state: "live",
                row: { artifact: entry.artifact, childCount: 0, ancestors: [] },
              },
            },
          ],
        },
        {
          ...envelope,
          answers: [
            { artifactId: remembered, grade: "row", answer: { state: "held" } },
          ],
        },
      ]),
    );
    await settle(0);
    expect(openIds()).toEqual(["chat-root"]);
  });

  it("keeps a live tile and its row when its pin becomes held", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    await answerOldestQueuedFrame();
    await answerQueuedPin(remembered);
    expect(openIds()).toEqual([remembered]);

    await answerHeldPin(remembered);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    expect(Object.values(canvas?.tilesByInstanceId ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: remembered, name: "Remembered" }),
      ]),
    );
  });

  it("does not reopen a passed-over held pin when its live answer arrives", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected a confirmed index");
    const release = session.acquirePin(remembered, "row");
    try {
      expectSidebarLandingWait(true);
      await answerOldestQueuedFrame();
      await answerHeldPin(remembered);
      expect(
        currentIndexPinAnswer(
          session.store.getState(),
          indexPinOf(session.store.getState(), remembered),
        ),
      ).toEqual({ state: "held" });
      expect(session.pinAnswerConfirmed(remembered)).toBe(false);
      expect(firstOpenableCount()).toBe(1);
      expect(openIds()).toEqual([]);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);

      await answerQueuedPin(remembered);
      expect(session.pinAnswerConfirmed(remembered)).toBe(true);
      expect(openIds()).toEqual([]);
      act(() => recordsStore.set([rootChat("chat-arrived")]));
      await settle(0);
      expect(openIds()).toEqual(["chat-arrived"]);
    } finally {
      act(release);
    }
  });

  describe.each(["continued", "replaced"] as const)(
    "when the first picture finishes during a hold and the subscription is %s",
    (subscription) => {
      it.each(["silent", "live"] as const)(
        "lands the ready chat with a %s remembered pin on recovery",
        async (reply) => {
          const remembered = "spec-remembered";
          rememberedFocus.id = remembered;
          rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
          rig.lane.mode = "queued";
          mountFirstLanding();
          await settle(0);

          const controller = getEpicSessionController();
          const session = controller.readArtifactIndexSession(EPIC_ID);
          if (session === null) throw new Error("expected a confirmed index");
          const wire = rig.lane.session;
          expect(wire.sentOfKind("pin")[0]?.pins).toEqual([
            { artifactId: remembered, grade: "row" },
          ]);
          expect(screen.getByText("Loading conversation…")).toBeDefined();
          expectSidebarLandingWait(true);

          act(() => rig.lane.setIndexConfirmed(false));
          await settle(0);
          expect(controller.readArtifactIndexSession(EPIC_ID)).toBeNull();
          expect(screen.queryByText("Loading conversation…")).toBeNull();
          expectSidebarLandingWait(false);
          expect(openIds()).toEqual([]);

          // Keep a second holder so a live answer can still reach the store.
          const release = session.acquirePin(remembered, "row");
          try {
            act(() => {
              if (subscription === "replaced") wire.drop();
              rig.lane.setIndexConfirmed(true);
              if (subscription === "replaced") wire.connect();
            });
            await settle(0);
            expect(controller.readArtifactIndexSession(EPIC_ID)).toBe(session);

            if (reply === "live") {
              await act(async () => {
                rig.lane.flush();
                await vi.advanceTimersByTimeAsync(0);
              });
              expect(session.pinAnswerConfirmed(remembered)).toBe(true);
              expect(openIds()).toEqual([]);
            } else {
              await act(async () => {
                for (const watch of wire.queued.filter(
                  ({ kind }) => kind === "watch",
                )) {
                  rig.lane.answer(wire, watch);
                }
                await vi.advanceTimersByTimeAsync(0);
              });
              expect(session.pinAnswerConfirmed(remembered)).toBe(false);
            }

            act(() => recordsStore.set([rootChat("chat-ready")]));
            await settle(0);
            expect(openIds()).toEqual(["chat-ready"]);
            expect(screen.queryByText("Loading conversation…")).toBeNull();
            expectSidebarLandingWait(false);
          } finally {
            act(release);
          }
        },
      );
    },
  );

  it.each([
    { reply: "held", surface: "retained", expected: "chat-later" },
    { reply: "live", surface: "retained", expected: "chat-later" },
    { reply: "live", surface: "new", expected: "spec-remembered" },
  ] as const)(
    "returns to a $surface surface after a $reply remembered pin",
    async ({ reply, surface, expected }) => {
      const remembered = "spec-remembered";
      rememberedFocus.id = remembered;
      rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
      rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
      rig.lane.mode = "queued";

      const route = (active: boolean, key: string) => (
        <EpicSurfaceActiveContext value={active}>
          <EpicRouteSessionBody key={key} epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSurfaceActiveContext>
      );
      const view = render(route(true, "original"), { wrapper: rig.Wrapper });
      await settle(0);
      const controller = getEpicSessionController();
      const session = controller.readArtifactIndexSession(EPIC_ID);
      const handle = controller.readTabSnapshot(EPIC_ID, TAB_ID).handle;
      if (session === null || handle === null)
        throw new Error("expected the live task");
      expect(screen.getByText("Loading conversation…")).toBeDefined();
      expectSidebarLandingWait(true);

      // The sidebar can keep these readers alive while the route effects unmount.
      const releasePin = session.acquirePin(remembered, "row");
      const rootHold = session.holdLevel({
        position: { kind: "root" },
        sort: { field: "updated", direction: "desc" },
      });

      try {
        await answerOldestQueuedFrame();
        await answerHeldPin(remembered);
        await settle(0);
        expect(firstOpenableCount()).toBe(1);
        expect(screen.queryByText("Loading conversation…")).toBeNull();
        expectSidebarLandingWait(false);
        expect(openIds()).toEqual([]);

        view.rerender(route(false, "original"));
        await settle(0);
        if (reply === "live") {
          await act(async () => {
            rig.lane.flush();
            await vi.advanceTimersByTimeAsync(0);
          });
        }
        expect(session.pinAnswerConfirmed(remembered)).toBe(reply === "live");
        act(() => recordsStore.set([rootChat("chat-later")]));
        await settle(0);
        expect(openIds()).toEqual([]);

        view.rerender(route(true, surface === "new" ? "new" : "original"));
        await settle(0);
        expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).handle).toBe(handle);
        expect(controller.readArtifactIndexSession(EPIC_ID)).toBe(session);
        expect(openIds()).toEqual([expected]);
        expect(screen.queryByText("Loading conversation…")).toBeNull();
        expectSidebarLandingWait(false);
      } finally {
        act(() => {
          releasePin();
          rootHold.release();
        });
      }
    },
  );

  it("places the ready chat when the surface lost activation before the root answered", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.mode = "queued";
    const view = render(landingSurfaces(true, false), { wrapper: rig.Wrapper });
    await settle(0);
    const controller = getEpicSessionController();
    const session = controller.readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("expected the live index");
    expect(screen.getByText("Loading conversation…")).toBeDefined();
    expectSidebarLandingWait(true);
    expect(rig.lane.session.queued.map(({ kind }) => kind)).toEqual([
      "watch",
      "pin",
    ]);
    const releasePin = session.acquirePin(remembered, "row");
    const rootHold = session.holdLevel({
      position: { kind: "root" },
      sort: { field: "updated", direction: "desc" },
    });
    try {
      view.rerender(landingSurfaces(false, false));
      await settle(0);
      await answerOldestQueuedFrame();
      await answerHeldPin(remembered);
      act(() => recordsStore.set([rootChat("chat-later")]));
      expect(firstOpenableCount()).toBe(0);
      expect(openIds()).toEqual([]);
      view.rerender(landingSurfaces(true, false));
      await settle(0);
      expect(session.pinAnswerConfirmed(remembered)).toBe(false);
      expect(openIds()).toEqual(["chat-later"]);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expectSidebarLandingWait(false);
    } finally {
      act(() => {
        releasePin();
        rootHold.release();
      });
    }
  });

  it.each(["held", "live"] as const)(
    "places the ready record with a %s focus chosen in a second tab",
    async (reply) => {
      const remembered = "spec-remembered";
      const other = "spec-chosen-elsewhere";
      rememberedFocus.id = remembered;
      rig.lane.upsert([
        entryOf(remembered, { title: "Remembered" }),
        entryOf(other, { title: "Chosen elsewhere" }),
      ]);
      rig.lane.mode = "queued";
      rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
      const view = render(landingSurfaces(true, false), {
        wrapper: rig.Wrapper,
      });
      await settle(0);
      const controller = getEpicSessionController();
      const session = controller.readArtifactIndexSession(EPIC_ID);
      const handle = controller.readTabSnapshot(EPIC_ID, TAB_ID).handle;
      if (session === null || handle === null)
        throw new Error("expected the live task");
      act(() => handle.store.getState().setLastFocusedArtifactId(remembered));
      const rootHold = session.holdLevel({
        position: { kind: "root" },
        sort: { field: "updated", direction: "desc" },
      });
      const releaseOther = session.acquirePin(other, "row");
      try {
        await answerOldestQueuedFrame();
        await answerHeldPin(remembered);
        await settle(100);
        expect(firstOpenableCount()).toBe(1);
        expect(screen.queryByText("Loading conversation…")).toBeNull();
        expect(openIds()).toEqual([]);

        view.rerender(landingSurfaces(false, false));
        act(() => {
          useStoredFocus.enabled = true;
          openTestEpicTab(OTHER_TAB, EPIC_ID, "Second view");
          const focus = useEpicCanvasStore
            .getState()
            .prepareOpenTileInTabFocusTarget(
              OTHER_TAB,
              makeOpenableNodeRef({
                id: other,
                instanceId: "other-focus",
                name: "Chosen elsewhere",
                type: "spec",
                hostId: "host-test",
              }),
            );
          expect(focus).not.toBeNull();
        });
        view.rerender(landingSurfaces(false, true));
        await settle(0);
        expect(controller.readTabSnapshot(EPIC_ID, OTHER_TAB).handle).toBe(
          handle,
        );
        expect(handle.store.getState().lastFocusedArtifactId).toBe(other);
        if (reply === "live") {
          await act(async () => {
            rig.lane.flush();
            await vi.advanceTimersByTimeAsync(0);
          });
        }
        if (reply === "held") await answerHeldPin(other);
        expect(session.pinAnswerConfirmed(other)).toBe(reply === "live");

        act(() => recordsStore.set([rootChat("chat-later")]));
        view.rerender(landingSurfaces(true, true));
        await settle(0);
        const expected = [reply === "live" ? other : "chat-later"];
        expect(openIds()).toEqual(expected);
        expectSidebarLandingWait(false);
        await act(async () => {
          rig.lane.flush();
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(session.pinAnswerConfirmed(other)).toBe(true);
        expect(openIds()).toEqual(expected);
      } finally {
        act(() => {
          releaseOther();
          rootHold.release();
        });
      }
    },
  );

  it("keeps both passed-over pins out of an unplaced surface's next choice", async () => {
    const first = "spec-first";
    const second = "spec-second";
    useStoredFocus.enabled = true;
    rig.lane.upsert([entryOf(first, {}), entryOf(second, {})]);
    rig.lane.mode = "queued";
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
    render(landingSurfaces(true, false), { wrapper: rig.Wrapper });
    await settle(0);
    const controller = getEpicSessionController();
    const session = controller.readArtifactIndexSession(EPIC_ID);
    const handle = controller.readTabSnapshot(EPIC_ID, TAB_ID).handle;
    if (session === null || handle === null)
      throw new Error("expected the live task");
    const releaseFirst = session.acquirePin(first, "row");
    const releaseSecond = session.acquirePin(second, "row");
    const remember = (id: string) =>
      act(() => handle.store.getState().setLastFocusedArtifactId(id));

    try {
      remember(first);
      await answerOldestQueuedFrame();
      await answerHeldPin(first);
      await settle(100);
      expect(firstOpenableCount()).toBe(1);
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expect(openIds()).toEqual([]);

      remember(second);
      await settle(0);
      await answerHeldPin(second);
      expect(session.pinAnswerConfirmed(first)).toBe(false);
      expect(session.pinAnswerConfirmed(second)).toBe(false);
      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(session.pinAnswerConfirmed(first)).toBe(true);
      expect(session.pinAnswerConfirmed(second)).toBe(true);
      expect(openIds()).toEqual([]);
      remember(first);
      await settle(0);
      expect(openIds()).toEqual([]);

      act(() => recordsStore.set([rootChat("chat-later")]));
      await settle(0);
      expect(openIds()).toEqual(["chat-later"]);
    } finally {
      act(() => {
        releaseFirst();
        releaseSecond();
      });
    }
  });

  it("places a remembered artifact when only its pin answers", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    cloudListPending.value = true;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.mode = "queued";
    mountFirstLanding();
    await settle(0);
    await answerOldestQueuedFrame();
    expect(firstOpenableCount()).toBe(0);
    expect(openIds()).toEqual([]);

    await answerQueuedPin(remembered);
    expect(openIds()).toEqual([remembered]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expect(firstOpenableCount()).toBe(0);
  });

  it("places the first openable artifact when only the question answers", async () => {
    const first = entryOf("spec-first", { title: "First" });
    rig.lane.upsert([first]);
    const question = rig.questions.holdNext("firstOpenable");
    mountFirstLanding();
    await settle(0);
    expect(firstOpenableCount()).toBe(1);
    expect(openIds()).toEqual([]);

    question.release({ kind: "answer", artifact: first.artifact });
    await settle(0);
    expect(openIds()).toEqual([first.artifact.id]);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expect(firstOpenableCount()).toBe(1);
  });

  it("keeps the first picture until root, chats and the first-openable question settle", async () => {
    cloudListPending.value = true;
    rig.lane.upsert([entryOf("spec-first", { title: "First" })]);
    rig.lane.mode = "queued";
    const question = rig.questions.holdNext("firstOpenable");
    const view = render(landingSurfaces(true, false), { wrapper: rig.Wrapper });
    await settle(0);
    expect(screen.getByText("Loading conversation…")).toBeDefined();
    expect(firstOpenableCount()).toBe(0);
    await answerOldestQueuedFrame();
    expect(screen.getByText("Loading conversation…")).toBeDefined();
    expect(firstOpenableCount()).toBe(0);

    cloudListPending.value = false;
    view.rerender(landingSurfaces(true, false));
    await settle(0);
    expect(firstOpenableCount()).toBe(1);
    expect(screen.getByText("Loading conversation…")).toBeDefined();
    expectSidebarLandingWait(true);
    expect(openIds()).toEqual([]);

    question.release({ kind: "answer", artifact: null });
    await settle(0);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expectSidebarLandingWait(false);
  });

  it.each(["withdrawn", "held"] as const)(
    "chooses at placement with remembered standing %s after render",
    async (standing) => {
      const remembered = "spec-remembered";
      rememberedFocus.id = remembered;
      rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
      const view = render(<div />, { wrapper: rig.Wrapper });
      await settle(0);
      const controller = getEpicSessionController();
      const session = controller.readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected a confirmed index");
      const release = session.acquirePin(remembered, "row");
      try {
        await settle(0);
        expect(session.pinAnswerConfirmed(remembered)).toBe(true);
        act(() => recordsStore.set([rootChat("chat-ready")]));

        function WithdrawInLayout() {
          useLayoutEffect(() => {
            rig.lane.setIndexConfirmed(false);
          }, []);
          return null;
        }
        view.rerender(
          <>
            {landingSurfaces(true, false)}
            {standing === "withdrawn" ? <WithdrawInLayout /> : null}
          </>,
        );
        await settle(0);
        const expected = [standing === "held" ? remembered : "chat-ready"];
        expect(openIds()).toEqual(expected);
        if (standing === "withdrawn") {
          expect(session.pinAnswerConfirmed(remembered)).toBe(false);
          act(() => {
            rig.lane.remove([markerOf(remembered)]);
            rig.lane.setIndexConfirmed(true);
          });
          await settle(0);
          expect(openIds()).toEqual(expected);
          const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
          if (canvas === undefined)
            throw new Error("expected the placed canvas");
          expect(
            Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
              tile === undefined ? [] : [tile.id],
            ),
          ).toEqual(expected);
        }
      } finally {
        act(release);
      }
    },
  );

  it.each(["withdrawn", "held"] as const)(
    "chooses at placement with the first-openable confirmation %s after render",
    async (standing) => {
      const entry = entryOf("spec-fallback", { title: "First openable" });
      const artifact = entry.artifact;
      rig.lane.upsert([entry]);
      const question = rig.questions.holdNext("firstOpenable");
      const controller = getEpicSessionController();
      const sawAnswer = { current: false };

      function TimedLanding(props: { readonly observe: boolean }) {
        useEpicRouteSynchronization(intent({}));
        const { offered } = useLandingFirstOpenable({
          epicId: EPIC_ID,
          asking: props.observe,
        });
        useLayoutEffect(() => {
          if (offered?.target?.id !== artifact.id || sawAnswer.current) return;
          sawAnswer.current = true;
          if (standing === "withdrawn") rig.lane.setIndexConfirmed(false);
        }, [offered]);
        return null;
      }

      function WhenReady(props: { readonly observe: boolean }) {
        return useMaybeOpenEpicHandle() === null ? null : (
          <TimedLanding {...props} />
        );
      }

      function LandingRoute(props: { readonly observe: boolean }) {
        return (
          <EpicSurfaceActiveContext value>
            <FirstLanding epicId={EPIC_ID} tabId={TAB_ID}>
              <FirstChatScope epicId={EPIC_ID} tabId={TAB_ID} enabled>
                <LandingPicture />
                <WhenReady {...props} />
              </FirstChatScope>
            </FirstLanding>
          </EpicSurfaceActiveContext>
        );
      }

      const view = render(<LandingRoute observe={false} />, {
        wrapper: rig.Wrapper,
      });
      await settle(0);
      expect(firstOpenableCount()).toBe(1);
      expect(openIds()).toEqual([]);
      view.rerender(<LandingRoute observe />);
      await settle(0);
      question.release({ kind: "answer", artifact });
      await settle(0);
      expect(sawAnswer.current).toBe(true);
      if (standing === "held") {
        expect(openIds()).toEqual([artifact.id]);
      } else {
        expect(controller.readArtifactIndexSession(EPIC_ID)).toBeNull();
        expect(openIds()).toEqual([]);
        view.rerender(<LandingRoute observe={false} />);
        act(() => {
          rig.lane.remove([markerOf(artifact.id)]);
          rig.lane.setIndexConfirmed(true);
          recordsStore.set([rootChat("chat-ready")]);
        });
        await settle(0);
        expect(openIds()).toEqual(["chat-ready"]);
        const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
        if (canvas === undefined) throw new Error("expected the placed canvas");
        expect(
          Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
            tile === undefined ? [] : [tile.id],
          ),
        ).toEqual(["chat-ready"]);
      }
      expect(firstOpenableCount()).toBe(1);
    },
  );

  it.each(["standing then pin", "pin then standing", "uninterrupted"] as const)(
    "places an explicit route with standing and pin delivery %s",
    async (delivery) => {
      const requested = "spec-requested";
      const entry = entryOf(requested, { title: "Requested" });
      rig.lane.upsert([entry]);
      const view = render(<div />, { wrapper: rig.Wrapper });
      await settle(0);
      const controller = getEpicSessionController();
      const session = controller.readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected a confirmed index");
      const release = session.acquirePin(requested, "row");
      try {
        await settle(0);
        expect(session.pinAnswerConfirmed(requested)).toBe(true);
        act(() => recordsStore.set([rootChat("chat-ready")]));

        function WithdrawInLayout() {
          useLayoutEffect(() => {
            rig.lane.mode = "queued";
            rig.lane.setIndexConfirmed(false);
          }, []);
          return null;
        }

        view.rerender(
          <>
            <WhenSessionOpen intent={intent({ focusArtifactId: requested })} />
            {delivery === "uninterrupted" ? null : <WithdrawInLayout />}
          </>,
        );
        await settle(0);
        if (delivery !== "uninterrupted") {
          expect(controller.readArtifactIndexSession(EPIC_ID)).toBeNull();
          expect(session.pinAnswerConfirmed(requested)).toBe(false);
          expect(openIds()).toEqual([]);

          if (delivery === "pin then standing") {
            act(() =>
              rig.lane.upsert([
                entryOf(requested, { title: "Heard during hold" }),
              ]),
            );
            await settle(0);
            const answer = indexPinOf(
              session.store.getState(),
              requested,
            )?.answer;
            expect(answer?.state === "live" && answer.row.artifact.title).toBe(
              "Heard during hold",
            );
            expect(session.pinAnswerConfirmed(requested)).toBe(false);
            expect(openIds()).toEqual([]);
          }

          act(() => rig.lane.setIndexConfirmed(true));
          await settle(0);
          expect(controller.readArtifactIndexSession(EPIC_ID)).toBe(session);
          expect(session.pinAnswerConfirmed(requested)).toBe(false);
          expect(openIds()).toEqual([]);

          await answerQueuedPin(requested);
          expect(session.pinAnswerConfirmed(requested)).toBe(true);
        }
        expect(openIds()).toEqual([requested]);
        expect(firstOpenableCount()).toBe(0);
      } finally {
        act(release);
      }
    },
  );

  it.each(["artifact", "thread"] as const)(
    "honors an explicit %s route while the root reply is held",
    async (kind) => {
      const remembered = "spec-remembered";
      const requested = "html-requested";
      rememberedFocus.id = remembered;
      rig.lane.upsert([
        entryOf(remembered, { title: "Remembered" }),
        entryOf(requested, { title: "Requested", kind: "html" }),
      ]);
      rig.lane.mode = "queued";
      recordsStore.set([rootChat("chat-ready")]);
      const threadId = kind === "thread" ? "thread-1" : undefined;
      const active = vi
        .spyOn(useCommentThreadsStore.getState(), "setActiveThread")
        .mockClear();
      mount({ focusArtifactId: requested, focusThreadId: threadId });
      await settle(0);
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      if (session === null) throw new Error("expected a confirmed index");
      const wire = rig.lane.session;
      expect(session.pinAnswerConfirmed(requested)).toBe(false);
      expect(openIds()).toEqual([]);
      await answerQueuedPin(requested);
      expect(session.pinAnswerConfirmed(requested)).toBe(true);
      const root = canonicalIndexLevelKey({
        position: { kind: "root" },
        sort: { field: "updated", direction: "desc" },
      });
      expect(wire.queued[0]?.kind).toBe("watch");
      expect(
        indexLevelOf(session.store.getState(), root)?.total ?? null,
      ).toBeNull();
      expect(openIds()).toEqual([requested]);
      if (threadId === undefined) expect(active).not.toHaveBeenCalled();
      else expect(active).toHaveBeenCalledWith(EPIC_ID, threadId);
    },
  );

  it("restores a thread-only entry while the root reply is held", async () => {
    rememberedFocus.id = "spec-remembered";
    rig.lane.upsert([entryOf("spec-remembered", { title: "Remembered" })]);
    rig.lane.mode = "queued";
    recordsStore.set([rootChat("chat-ready")]);
    mount({ focusThreadId: "thread-1" });
    await settle(0);
    const handle = getEpicSessionController().readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).handle;
    expect(rig.lane.session.queued[0]?.kind).toBe("watch");
    expect(handle?.store.getState().lastFocusedThreadId).toBe("thread-1");
    expect(openIds()).toEqual(["chat-ready"]);
  });

  it("clears the passed set when the mounted tab retargets to another task", async () => {
    const remembered = "spec-remembered";
    const nextEpic = "epic-after-phase-migration";
    rememberedFocus.id = remembered;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    rig.lane.mode = "queued";
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
    const controller = getEpicSessionController();

    function RetargetedRoute(props: { readonly active: boolean }) {
      const epicId = useEpicCanvasStore(
        (state) => state.tabsById[TAB_ID]?.epicId ?? EPIC_ID,
      );
      return (
        <QueryClientProvider client={rig.queryClient}>
          <TestEpicSessionTab epicId={epicId} tabId={TAB_ID}>
            <EpicSurfaceActiveContext value={props.active}>
              <EpicRouteSessionBody epicId={epicId} tabId={TAB_ID} />
            </EpicSurfaceActiveContext>
          </TestEpicSessionTab>
        </QueryClientProvider>
      );
    }

    const view = render(<RetargetedRoute active />);
    await settle(0);
    const original = controller.readArtifactIndexSession(EPIC_ID);
    if (original === null) throw new Error("expected the original index");
    await answerOldestQueuedFrame();
    await answerHeldPin(remembered);
    await settle(100);
    expect(firstOpenableCount()).toBe(1);
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expect(openIds()).toEqual([]);

    view.rerender(<RetargetedRoute active={false} />);
    rig.lane.mode = "sync";
    act(() => resolveTabEpicIdentity(TAB_ID, EPIC_ID, nextEpic));
    await settle(0);
    const next = controller.readArtifactIndexSession(nextEpic);
    if (next === null) throw new Error("expected the retargeted index");
    expect(next).not.toBe(original);
    expect(useEpicCanvasStore.getState().tabsById[TAB_ID]?.epicId).toBe(
      nextEpic,
    );
    const release = next.acquirePin(remembered, "row");
    try {
      await settle(0);
      expect(next.pinAnswerConfirmed(remembered)).toBe(true);
      act(() => recordsStore.set([rootChat("chat-ready")]));
      view.rerender(<RetargetedRoute active />);
      await settle(0);
      expect(openIds()).toEqual([remembered]);
    } finally {
      act(release);
    }
  });

  it("uses the whole-list record if the task leaves paged mode during first acquisition", async () => {
    const remembered = "spec-remembered";
    rememberedFocus.id = remembered;
    rig.lane.upsert([entryOf(remembered, { title: "Remembered" })]);
    Object.defineProperty(rig.lane, "autoConnect", { value: false });
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
    readRealSnapshot.enabled = true;
    const paged = installPagedIndexLane(rig.lane, "byHand");
    try {
      mountFirstLanding();
      await settle(0);
      const task = paged.tasks.at(-1);
      if (task === undefined) throw new Error("expected the task streams");
      act(() => servePagedTask(task, "epoch-1"));
      await settle(0);
      expect(firstOpenableCount()).toBe(0);
      expect(screen.getByText("Loading conversation…")).toBeDefined();
      expect(openIds()).toEqual([]);

      const controller = getEpicSessionController();
      const handle = controller.readTabSnapshot(EPIC_ID, TAB_ID).handle;
      if (handle === null) throw new Error("expected a live task handle");
      act(() => {
        task.statusCallbacks().onSnapshot(
          {
            ...laneStatusSnapshot({
              authorityEpoch: "epoch-2",
              permissionRole: "editor",
              deletion: LIVE_TASK,
              chatMigrationGeneration: null,
            }),
            artifactPair: "state1",
          },
          true,
        );
      });
      await settle(0);
      act(() => {
        task.stateCallbacks().onNegotiatedMajor?.(1);
        task.stateCallbacks().onConnectionStatus("open", null, null, null);
        task.stateCallbacks().onSnapshot(
          laneStateSnapshot({
            authorityEpoch: "epoch-2",
            title: "Whole-list task",
            basis: "cold",
            position: 0,
            artifactRecords: [],
            deletedArtifacts: [],
            commentThreads: [],
          }),
        );
        recordsStore.set([
          rootChat("chat-ready"),
          { ...rootChat(remembered), type: "spec" },
        ]);
      });
      await settle(0);
      expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).handle).toBe(handle);
      expect(handle.store.getState().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: "epoch-2",
      });
      expect(controller.readArtifactIndexSession(EPIC_ID)).toBeNull();
      expect(openIds()).toEqual([remembered]);
    } finally {
      paged.restore();
    }
  });

  describe("a remembered artifact that is not among the task's records", () => {
    it("moves on to the first openable artifact when the remembered pin is deleted", async () => {
      rig.lane.upsert([entryOf("spec-other", { title: "Other" })]);
      rig.lane.remove([markerOf("spec-remembered")]);
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-other", { title: "Other" }).artifact,
      });
      rememberedFocus.id = "spec-remembered";
      rig.lane.mode = "queued";

      mount({});
      await settle(0);

      expect(openIds()).toEqual([]);

      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      await settle(0);

      expect(openIds()).toEqual(["spec-other"]);
      expect(firstOpenableCount()).toBe(1);
    });
  });

  describe("a requested artifact outside the task's records", () => {
    it("opens once its pin is live", async () => {
      rig.lane.upsert([entryOf("spec-requested", { title: "Requested" })]);
      rig.lane.mode = "queued";

      mount({ focusArtifactId: "spec-requested" });
      await settle(0);

      expect(openIds()).toEqual([]);

      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      await settle(0);

      expect(openIds()).toEqual(["spec-requested"]);
    });

    it.each([
      { kind: "html" as const, on: "a desktop", width: 1280, drawer: null },
      { kind: "canvas" as const, on: "a desktop", width: 1280, drawer: null },
      { kind: "html" as const, on: "a phone", width: 390, drawer: TAB_ID },
      { kind: "canvas" as const, on: "a phone", width: 390, drawer: TAB_ID },
    ])(
      "opens Comments for an open $kind artifact's comment deep link on $on once its pin says the kind, even with no place to show it",
      async ({ kind, width, drawer }) => {
        const desktopWidth = window.innerWidth;
        onTestFinished(() => {
          window.innerWidth = desktopWidth;
        });
        window.innerWidth = width;
        useMobileTaskPanelStore.setState(
          useMobileTaskPanelStore.getInitialState(),
          true,
        );
        useCommentThreadsStore.setState(
          useCommentThreadsStore.getInitialState(),
          true,
        );
        rig.lane.upsert([entryOf("page-requested", { title: "Page", kind })]);
        rig.lane.mode = "queued";
        // The tile is already open (restored with the tab), and held by a
        // pending create so the record sweep leaves it.
        useEpicCanvasStore.setState({
          pendingCreateArtifactIds: new Set(["page-requested"]),
        });
        useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
          TAB_ID,
          makeOpenableNodeRef({
            id: "page-requested",
            instanceId: "page-instance",
            type: kind,
            name: "Page",
            hostId: "host-test",
          }),
        );
        useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
        useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
        const reveal = vi.fn((_threadId: string) => false);
        onTestFinished(
          registerCommentEditor({
            epicId: EPIC_ID,
            artifactId: "page-requested",
            tileInstanceId: "page-instance",
            isActive: true,
            isOnScreen: true,
            reveal,
          }),
        );
        const commentsShown = () => ({
          panel: useLeftPanelStore.getState().getActivePanelId(TAB_ID),
          drawer: useMobileTaskPanelStore.getState().openTabId,
          thread: useCommentThreadsStore.getState().activeByEpicId[EPIC_ID],
          flashed:
            useCommentThreadsStore.getState().flashByEpicId[EPIC_ID]?.threadId,
        });
        const untouched = commentsShown();

        mount({ focusArtifactId: "page-requested", focusThreadId: "thread-1" });
        await settle(0);
        await settle(10_000);

        // The pin has not said what kind it is: nothing is opened for it.
        expect(commentsShown()).toEqual(untouched);

        await act(async () => {
          rig.lane.flush();
          await vi.advanceTimersByTimeAsync(0);
        });
        await settle(0);

        expect(commentsShown()).toEqual({
          panel: "comments",
          drawer,
          thread: "thread-1",
          flashed: "thread-1",
        });
        // A desktop's column is expanded; a phone's drawer has none to expand.
        expect(
          useLeftPanelStore.getState().mainCollapsedByTabId[TAB_ID] ?? false,
        ).toBe(drawer !== null);
        expect(reveal).toHaveBeenCalledWith("thread-1");
      },
    );

    it("shows an open file's comment deep link in the panel and asks its surface to scroll there", async () => {
      rig.lane.upsert([
        entryOf("file-requested", { title: "Deck.pdf", kind: "file" }),
      ]);
      useEpicCanvasStore.setState({
        pendingCreateArtifactIds: new Set(["file-requested"]),
      });
      useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: "file-requested",
          instanceId: "file-instance",
          type: "file",
          name: "Deck.pdf",
          hostId: "host-test",
        }),
      );
      useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
      const panel = vi
        .spyOn(useLeftPanelStore.getState(), "revealCommentsPanel")
        .mockClear();
      const scroll = vi.fn((_threadId: string) => true);
      const unregister = registerCommentEditor({
        epicId: EPIC_ID,
        artifactId: "file-requested",
        tileInstanceId: "file-instance",
        isActive: true,
        isOnScreen: true,
        reveal: scroll,
      });
      onTestFinished(unregister);

      mount({ focusArtifactId: "file-requested", focusThreadId: "thread-1" });
      await settle(0);
      await settle(0);

      expect(panel).toHaveBeenCalledWith(TAB_ID);
      expect(scroll.mock.calls).toEqual([["thread-1"]]);
    });

    it("leaves the comment deep link of an open tile whose pin is unknown unspent", async () => {
      useEpicCanvasStore.setState({
        pendingCreateArtifactIds: new Set(["html-gone"]),
      });
      useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: "html-gone",
          instanceId: "html-gone-instance",
          type: "html",
          name: "Gone",
          hostId: "host-test",
        }),
      );
      useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
      const reveal = vi
        .spyOn(useLeftPanelStore.getState(), "revealCommentsPanel")
        .mockClear();
      const active = vi
        .spyOn(useCommentThreadsStore.getState(), "setActiveThread")
        .mockClear();

      mount({ focusArtifactId: "html-gone", focusThreadId: "thread-1" });
      await settle(0);
      await settle(10_000);

      expect(reveal).not.toHaveBeenCalled();
      expect(active).not.toHaveBeenCalled();
    });
  });

  it("ends a waiting thread link once a phone's second side is given up, until a new tap", async () => {
    const originalWidth = window.innerWidth;
    const resetStores = () => {
      useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
      useCommentThreadsStore.setState(
        useCommentThreadsStore.getInitialState(),
        true,
      );
      useMobileTaskPanelStore.setState(
        useMobileTaskPanelStore.getInitialState(),
        true,
      );
    };
    resetStores();
    onTestFinished(() => {
      window.innerWidth = originalWidth;
      viewport.twoTilesFit = false;
      clearCommentEditorRegistryForTests();
      resetStores();
    });
    window.innerWidth = 390;
    viewport.twoTilesFit = true;
    const ids = ["spec-second", "spec-third", "spec-front"];
    rig.lane.upsert(ids.map((id) => entryOf(id, { title: id })));
    rig.lane.mode = "queued";
    // Restored tiles, held by pending creates so the record sweep leaves them.
    useEpicCanvasStore.setState({ pendingCreateArtifactIds: new Set(ids) });
    for (const id of ids) {
      useEpicCanvasStore.getState().openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id,
          instanceId: `${id}-instance`,
          type: "spec",
          name: id,
          hostId: "host-test",
        }),
      );
    }
    const showSecond = (id: string) =>
      act(() => {
        useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, {
          instanceId: `${id}-instance`,
          transient: false,
        });
      });
    const shown = () => ({
      thread: useCommentThreadsStore.getState().activeByEpicId[EPIC_ID] ?? null,
      drawer: useMobileTaskPanelStore.getState().openTabId,
    });
    const link = { focusArtifactId: "spec-second", focusThreadId: "thread-1" };
    showSecond("spec-second");

    const view = mount(link);
    await settle(0);
    expect(shown()).toEqual({ thread: null, drawer: null });
    showSecond("spec-third");
    showSecond("spec-second");
    await act(async () => {
      rig.lane.flush();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(0);

    expect(shown()).toEqual({ thread: null, drawer: null });

    view.rerender(
      <WhenSessionOpen intent={intent({ ...link, focusedAt: 2 })} />,
    );
    await settle(0);

    expect(shown()).toEqual({ thread: "thread-1", drawer: TAB_ID });
    expect(useMobileTaskPanelStore.getState().openedFrom).toBe("secondary");
  });

  describe.each(["html", "canvas", "spec"] as const)(
    "a comment link to a restored %s tile while the index has not answered",
    (kind) => {
      const linked = { id: "linked", instanceId: "linked-tile" };
      const other = { id: "other", instanceId: "other-tile" };

      function goTo(tile: { readonly instanceId: string }): void {
        const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
        const pane = collectPanes(canvas?.root ?? null).find((candidate) =>
          candidate.tabInstanceIds.includes(tile.instanceId),
        );
        if (pane === undefined) throw new Error("expected the open tile");
        act(() => {
          markExplicitNestedFocusIntent(EPIC_ID, TAB_ID);
          useEpicCanvasStore
            .getState()
            .setActiveTileTab(TAB_ID, pane.id, tile.instanceId);
        });
      }

      function goBackToTheLink(): void {
        const request = nestedFocusRequestIdentity({
          focusArtifactId: linked.id,
          focusAgentPublicId: undefined,
          focusedAt: 1,
        });
        if (request === null) throw new Error("expected the link's request");
        act(() => markReturnedToNestedFocusRequest(EPIC_ID, TAB_ID, request));
      }

      it.each([
        { what: "stays", acts: () => undefined, opens: true },
        {
          what: "chooses the same tile again",
          acts: () => goTo(linked),
          opens: false,
        },
        {
          what: "chooses the tile and then goes Back to the link",
          acts: () => {
            goTo(linked);
            goBackToTheLink();
          },
          opens: true,
        },
        {
          what: "goes to another artifact and returns unprompted by the link",
          acts: () => {
            goTo(other);
            goTo(linked);
          },
          opens: false,
        },
      ])("opens it: $opens, as the person $what", async ({ acts, opens }) => {
        useCommentThreadsStore.setState(
          useCommentThreadsStore.getInitialState(),
          true,
        );
        useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
        rig.lane.upsert([
          entryOf(linked.id, { title: "Linked", kind }),
          entryOf(other.id, { title: "Other", kind }),
        ]);
        rig.lane.mode = "queued";
        useEpicCanvasStore.setState({
          pendingCreateArtifactIds: new Set([linked.id, other.id]),
        });
        for (const { id, instanceId } of [other, linked])
          useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
            TAB_ID,
            makeOpenableNodeRef({
              id,
              instanceId,
              type: kind,
              name: id,
              hostId: "host-test",
            }),
          );
        const reveal = vi.fn((_threadId: string) => true);
        onTestFinished(
          registerCommentEditor({
            epicId: EPIC_ID,
            artifactId: linked.id,
            tileInstanceId: linked.instanceId,
            isActive: true,
            isOnScreen: true,
            reveal,
          }),
        );
        mount({ focusArtifactId: linked.id, focusThreadId: "thread-1" });
        await settle(0);

        acts();
        await act(async () => {
          rig.lane.flush();
          await vi.advanceTimersByTimeAsync(0);
        });
        await settle(0);

        expect({
          panel:
            useLeftPanelStore.getState().getActivePanelId(TAB_ID) ===
            "comments",
          thread: useCommentThreadsStore.getState().activeByEpicId[EPIC_ID],
          revealed: reveal.mock.calls,
        }).toEqual(
          opens
            ? { panel: true, thread: "thread-1", revealed: [["thread-1"]] }
            : { panel: false, thread: undefined, revealed: [] },
        );
      });
    },
  );

  it("sends no second ask for the first openable artifact when the index is confirmed again after the landing", async () => {
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-first", { title: "First spec" }).artifact,
    });

    mount({});
    await settle(0);
    await settle(0);

    expect(openIds()).toEqual(["spec-first"]);
    expect(firstOpenableCount()).toBe(1);

    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await vi.advanceTimersByTimeAsync(0);
      rig.lane.setIndexConfirmed(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(firstOpenableCount()).toBe(1);
  });

  it("sends no epic.index request for a task that reads its own artifacts", async () => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });
    recordsStore.set([
      {
        id: "spec-own",
        parentId: null,
        name: "Own spec",
        type: "spec",
        status: null,
        hostId: "host-test",
      } satisfies TestRecord,
    ]);
    rememberedFocus.id = "spec-remembered";

    mount({ focusArtifactId: "spec-own" });
    await settle(0);
    await settle(10_000);

    expect(openIds()).toEqual(["spec-own"]);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("lands a task without an index session and with no chats on its first artifact in tree order", async () => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    recordsStore.set(
      ["spec-first", "spec-second"].map((id): TestRecord => ({
        id,
        parentId: null,
        name: id,
        type: "spec",
        status: null,
        hostId: "host-test",
      })),
    );

    mount({});
    await settle(0);
    await settle(10_000);

    expect(openIds()).toEqual(["spec-first"]);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  describe("a landing that returns to the same confirmed index", () => {
    async function landOnce(): Promise<RenderResult> {
      rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-first", { title: "First spec" }).artifact,
      });
      const view = mount({});
      await settle(0);
      await settle(0);
      expect(openIds()).toEqual(["spec-first"]);
      expect(firstOpenableCount()).toBe(1);
      return view;
    }

    /**
     * The landing unmounts and mounts again over the same open session. The
     * landed tile stays open on the lane while its pin is live, so the person
     * closes it here and the landing returns to an empty canvas.
     */
    async function returnAfter(view: RenderResult, ms: number): Promise<void> {
      view.rerender(null);
      act(() => {
        const store = useEpicCanvasStore.getState();
        const canvas = store.canvasByTabId[TAB_ID];
        if (canvas === undefined) return;
        for (const pane of collectPanes(canvas.root))
          for (const instanceId of pane.tabInstanceIds)
            store.closeCanvasTab(TAB_ID, pane.id, instanceId);
      });
      await settle(ms);
      stopWatchingCanvas();
      watchCanvas();
      view.rerender(<WhenSessionOpen intent={intent({ focusedAt: 2 })} />);
      await settle(0);
      await settle(0);
    }

    it("takes a cached answer that was fresh when the landing began to wait, with no second ask", async () => {
      const view = await landOnce();
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
      });

      await returnAfter(view, 1_000);

      expect(firstOpenableCount()).toBe(1);
      expect(openIds()).toEqual(["spec-first"]);
    });

    describe.each(["notOpen", "loading"] as const)(
      "an `unavailable` answer (%s) the first landing was given",
      (reason) => {
        it("is not asked again by a landing that returns under the same confirmation", async () => {
          rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
          rig.questions.answer("firstOpenable", {
            kind: "unavailable",
            reason,
          });
          const view = mount({});
          await settle(0);
          await settle(10_000);
          const askedByFirstLanding = firstOpenableCount();
          expect(askedByFirstLanding).toBeGreaterThan(0);

          await returnAfter(view, 6_000);
          await settle(10_000);

          expect(firstOpenableCount()).toBe(askedByFirstLanding);
        });
      },
    );

    it("does not take an answer a recovery sweep invalidated, and opens the one that replaces it", async () => {
      const view = await landOnce();
      createHostQueryInvalidator(rig.queryClient).invalidateHostScope(null, {
        refetchActive: true,
        recovery: "reconnect",
      });
      rig.lane.remove([markerOf("spec-first")]);
      rig.lane.upsert([entryOf("spec-second", { title: "Second spec" })]);
      const replacement = rig.questions.holdNext("firstOpenable");

      await returnAfter(view, 1_000);

      expect(openIds()).toEqual([]);

      await act(async () => {
        replacement.release({
          kind: "answer",
          artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      await settle(0);

      expect(openIds()).toEqual(["spec-second"]);
    });

    it("does not take an expired answer while the host is not ready, and asks once it is", async () => {
      const view = await landOnce();
      await settle(6_000);
      act(() => rig.questions.setEndpoint(false));
      rig.lane.remove([markerOf("spec-first")]);
      rig.lane.upsert([entryOf("spec-second", { title: "Second spec" })]);
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
      });

      await returnAfter(view, 1_000);

      expect(openIds()).toEqual([]);

      act(() => rig.questions.setEndpoint(true));
      await settle(0);
      await settle(10_000);

      expect(firstOpenableCount()).toBe(2);
      expect(openIds()).toEqual(["spec-second"]);
    });

    it("asks again once the cached answer is stale, and opens the new answer", async () => {
      const view = await landOnce();
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
      });

      await returnAfter(view, 6_000);

      expect(firstOpenableCount()).toBe(2);
      expect(openIds()).toEqual(["spec-second"]);
    });
  });

  it("settles on an empty first-openable answer, then lands on a chat that arrives", async () => {
    rig.lane.upsert([entryOf("html-only", { title: "Page", kind: "html" })]);
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });

    mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(1);
    expect(openIds()).toEqual([]);

    const commitsWhenSettled = landingCommits.count;
    await settle(60_000);

    expect(landingCommits.count).toBe(commitsWhenSettled);
    expect(firstOpenableCount()).toBe(1);

    act(() => recordsStore.set([rootChat("chat-root")]));
    await settle(0);
    await settle(10_000);

    expect(openIds()).toEqual(["chat-root"]);
    expect(firstOpenableCount()).toBe(1);
  });

  it("asks nothing when a chat wins in the same update that confirms the index", async () => {
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-first", { title: "First spec" }).artifact,
    });
    rig.lane.setIndexConfirmed(false);

    mount({});
    await settle(0);
    await settle(10_000);

    // The landing waits on the first openable artifact, and the gate cannot send.
    expect(firstOpenableCount()).toBe(0);
    expect(openIds()).toEqual([]);

    await act(async () => {
      recordsStore.set([rootChat("chat-root")]);
      rig.lane.setIndexConfirmed(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(openIds()).toEqual(["chat-root"]);
    expect(firstOpenableCount()).toBe(0);
  });

  it("asks nothing when the person opens a tile in the same update that confirms the index", async () => {
    rig.lane.upsert([entryOf("spec-first", { title: "First spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-first", { title: "First spec" }).artifact,
    });
    rig.lane.setIndexConfirmed(false);

    mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(0);

    await act(async () => {
      useEpicCanvasStore.setState({
        pendingCreateArtifactIds: new Set(["spec-held"]),
      });
      useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: "spec-held",
          instanceId: "spec-held-instance",
          type: "spec",
          name: "Held",
          hostId: "host-test",
        }),
      );
      rig.lane.setIndexConfirmed(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(openIds()).toEqual(["spec-held"]);
    expect(firstOpenableCount()).toBe(0);
  });

  it("asks afresh for a new landing key rather than reading the answer the last landing adopted", async () => {
    rig.lane.upsert([entryOf("html-only", { title: "Page", kind: "html" })]);
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });

    const view = mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(1);
    expect(openIds()).toEqual([]);

    rig.lane.upsert([entryOf("spec-second", { title: "Second spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
    });
    view.rerender(<WhenSessionOpen intent={intent({ focusedAt: 2 })} />);
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(2);
    expect(openIds()).toEqual(["spec-second"]);
  });

  it("asks a settled empty landing again when the index is confirmed anew", async () => {
    rig.lane.upsert([entryOf("html-only", { title: "Page", kind: "html" })]);
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });

    mount({});
    await settle(0);
    await settle(10_000);

    expect(firstOpenableCount()).toBe(1);
    expect(openIds()).toEqual([]);

    rig.lane.upsert([entryOf("spec-second", { title: "Second spec" })]);
    rig.questions.answer("firstOpenable", {
      kind: "answer",
      artifact: entryOf("spec-second", { title: "Second spec" }).artifact,
    });
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(firstOpenableCount()).toBe(2);
    expect(openIds()).toEqual(["spec-second"]);
  });

  it("settles again on an empty answer after the index is confirmed anew", async () => {
    rig.lane.upsert([entryOf("html-only", { title: "Page", kind: "html" })]);
    rig.questions.answer("firstOpenable", { kind: "answer", artifact: null });

    mount({});
    await settle(0);
    await settle(10_000);
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(firstOpenableCount()).toBe(2);
    const commitsWhenSettled = landingCommits.count;
    await settle(60_000);

    expect(landingCommits.count).toBe(commitsWhenSettled);
    expect(firstOpenableCount()).toBe(2);
    expect(openIds()).toEqual([]);
  });
});
