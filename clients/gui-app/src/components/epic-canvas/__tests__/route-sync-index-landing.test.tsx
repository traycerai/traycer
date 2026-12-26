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
import { FirstLandingContext } from "../first-landing-state";
import {
  act,
  cleanup,
  render,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Profiler, useSyncExternalStore, type ReactNode } from "react";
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
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useTabsStore } from "@/stores/tabs/store";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
} from "@/stores/tabs/layout";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

const EPIC_ID = "epic-index-landing";
const TAB_ID = "tab-index-landing";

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
const navigateMock = vi.hoisted(() =>
  vi.fn(() => Promise.resolve() as Promise<unknown>),
);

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
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateMock,
  useRouter: () => ({
    history: {},
    navigate: navigateMock,
    state: {
      location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} },
    },
  }),
}));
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
    data: { chats: [] },
    isEnabled: true,
    isSuccess: true,
    isError: false,
    isPending: false,
    isFetching: false,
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
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<never> =>
    useSyncExternalStore(
      recordsStore.subscribe,
      recordsStore.get,
    ) as ReadonlyArray<never>,
  useEpicChatRecordListAuthoritative: () => true,
  useEpicChatRecordListFailed: () => false,
  useEpicLastFocusedArtifactId: () => rememberedFocus.id,
  useEpicSnapshotLoaded: () => true,
  useEpicShown: () => true,
}));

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

  describe("a remembered artifact that is not among the task's records", () => {
    it("holds the landing while its pin is pending, then opens it once the pin is live", async () => {
      rig.lane.upsert([
        entryOf("spec-remembered", { title: "Remembered" }),
        entryOf("spec-other", { title: "Other" }),
      ]);
      rig.questions.answer("firstOpenable", {
        kind: "answer",
        artifact: entryOf("spec-other", { title: "Other" }).artifact,
      });
      rememberedFocus.id = "spec-remembered";
      rig.lane.mode = "queued";

      mount({});
      await settle(0);

      expect(openIds()).toEqual([]);
      expect(firstOpenableCount()).toBe(0);

      // The task is known to hold artifacts, and the remembered one's pin is
      // still unanswered: neither opens anything nor asks for another.
      await answerOldestQueuedFrame();
      await settle(10_000);

      expect(openIds()).toEqual([]);
      expect(firstOpenableCount()).toBe(0);

      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      await settle(0);

      expect(openIds()).toEqual(["spec-remembered"]);
      expect(firstOpenableCount()).toBe(0);
    });

    it("moves on to the first openable artifact once its pin is deleted", async () => {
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

    it("keeps an open html artifact's comment deep link waiting for its pin, then shows the thread on the page", async () => {
      rig.lane.upsert([
        entryOf("html-requested", { title: "Page", kind: "html" }),
      ]);
      rig.lane.mode = "queued";
      // The tile is already open (restored with the tab), and held by a
      // pending create so the record sweep leaves it.
      useEpicCanvasStore.setState({
        pendingCreateArtifactIds: new Set(["html-requested"]),
      });
      useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: "html-requested",
          instanceId: "html-instance",
          type: "html",
          name: "Page",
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
      const flash = vi
        .spyOn(useCommentThreadsStore.getState(), "setFlashThread")
        .mockClear();

      mount({ focusArtifactId: "html-requested", focusThreadId: "thread-1" });
      await settle(0);
      await settle(10_000);

      // The pin has not said what kind it is: the panel is not opened for it.
      expect(active).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();

      await act(async () => {
        rig.lane.flush();
        await vi.advanceTimersByTimeAsync(0);
      });
      await settle(0);

      // An html artifact shows its thread on the page, not in the panel.
      expect(reveal).not.toHaveBeenCalled();
      expect(active).toHaveBeenCalledWith(EPIC_ID, "thread-1");
      expect(flash).toHaveBeenCalledWith(EPIC_ID, "thread-1");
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
