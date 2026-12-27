/**
 * A task session served by the artifact index lane, for suites whose
 * components ask `epic.index.*` questions.
 *
 *   const rig = createIndexLaneRig({ epicId, tabId, lane: true });
 *   renderHook(() => ..., { wrapper: rig.Wrapper });
 *   rig.lane.setIndexConfirmed(false); // the lane's `standing`
 *   rig.questions.answer("searchTitles", ...);
 *
 * With `lane: true` the task is paged and the index session is published only
 * through the controller's gate (`installPagedIndexLane`), so a test waits for
 * it, and calls `serveCurrentEpoch` after changing the lane's epoch.
 *
 * The suite mocks what `epic-session-provider.artifact-index.test.tsx` mocks
 * (`@/lib/host`, `useHostClientForHostId`, the durable stream transport and
 * `useEffectiveHostId`), and calls `disposeIndexLaneRig` after each test; that
 * also drops the host connection registry's source and listeners.
 * Timers are the suite's: with fake timers, advance them to let the session
 * open.
 */
import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  createFakeEpicIndexQuestions,
  type FakeEpicIndexQuestions,
} from "@/lib/host/test-support/fake-epic-index-questions";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { createAppQueryClient } from "@/lib/query-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  setTestArtifactIndexLane,
  setTestEpicSessionHostClientResolver,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  announcePagedTask,
  createLaneSessionDriver,
  servePagedTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export interface PagedIndexLane {
  /** One per task runtime the sessions have spawned, oldest first. */
  readonly tasks: readonly LaneSessionDriver[];
  /** Serves the latest task at the index lane's current epoch. */
  serveCurrentEpoch(): void;
  restore(): void;
}

/**
 * Sessions opened from here on read their artifacts through `lane` behind the
 * controller's own gate: each task runtime states a paged selection, and the
 * index is published only while its epoch matches that selection and it is
 * confirmed.
 *
 * `"onOpen"` serves every task as its lanes open. `"byHand"` leaves each in
 * `tasks` for the suite to serve with `servePagedTask`.
 */
export function installPagedIndexLane(
  lane: FakeEpicIndexLane,
  serving: "onOpen" | "byHand",
): PagedIndexLane {
  const previous = getEpicRuntimeWorkerFactoryOverride();
  const tasks: LaneSessionDriver[] = [];
  let live = true;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const task: LaneSessionDriver = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: () => {
        if (!tasks.includes(task)) tasks.push(task);
        if (serving === "byHand") return;
        queueMicrotask(() => {
          if (live) servePagedTask(task, lane.authorityEpoch);
        });
      },
    });
    return createInProcessEpicRuntimeWorker(task.factories).createWorker();
  });
  setTestArtifactIndexLane({
    streamClientFor: () => lane,
    serves: (_client, state) =>
      state?.artifactRecordMode?.pair === "state2Index1" ? true : null,
  });
  return {
    tasks,
    serveCurrentEpoch() {
      const task = tasks.at(-1);
      if (task === undefined) throw new Error("the task has not opened");
      if (serving === "onOpen") {
        // A new epoch reopens the records lane, which is served as it opens.
        announcePagedTask(task, lane.authorityEpoch);
      } else {
        servePagedTask(task, lane.authorityEpoch);
      }
    },
    restore() {
      live = false;
      __setEpicRuntimeWorkerFactoryForTests(previous);
    },
  };
}

export interface IndexLaneRig {
  readonly lane: FakeEpicIndexLane;
  readonly questions: FakeEpicIndexQuestions;
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  /** Serves the task at the lane's current epoch, after a test changed it. */
  serveCurrentEpoch(): void;
  /** The latest task's status and records lanes, once it has opened. */
  task(): LaneSessionDriver;
}

let pagedLane: PagedIndexLane | null = null;

/** `lane: false` is a task that reads its own artifacts: no index session opens. */
export function createIndexLaneRig(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly lane: boolean;
}): IndexLaneRig {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  const queryClient = createAppQueryClient();
  const questions = createFakeEpicIndexQuestions(queryClient);
  setTestEpicSessionHostClientResolver(() => questions.hostClient);
  pagedLane?.restore();
  pagedLane = args.lane ? installPagedIndexLane(lane, "onOpen") : null;
  if (!args.lane) setTestArtifactIndexLane(null);
  const paged = pagedLane;
  return {
    lane,
    questions,
    queryClient,
    Wrapper: (props) => (
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab epicId={args.epicId} tabId={args.tabId}>
          {props.children}
        </TestEpicSessionTab>
      </QueryClientProvider>
    ),
    serveCurrentEpoch() {
      if (paged === null) throw new Error("this task reads no index lane");
      paged.serveCurrentEpoch();
    },
    task() {
      const task = paged?.tasks.at(-1);
      if (task === undefined) throw new Error("the task has not opened");
      return task;
    },
  };
}

/** A single provider owns both the paged task handle and its confirmed index. */
export function createAttestedIndexLaneRig(args: {
  readonly epicId: string;
  readonly tabId: string;
}): IndexLaneRig {
  return createIndexLaneRig({ ...args, lane: true });
}

export function disposeIndexLaneRig(): void {
  pagedLane?.restore();
  pagedLane = null;
  setTestEpicSessionHostClientResolver(null);
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useSelectionAuthorityStore.getState().reset();
  // The fake's `setEndpoint` installs a directory source in this shared module.
  resetHostConnectionRegistryForTest();
}
