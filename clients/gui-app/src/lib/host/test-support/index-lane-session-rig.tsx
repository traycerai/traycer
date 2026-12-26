/**
 * A task session served by the artifact index lane, for suites whose
 * components ask `epic.index.*` questions.
 *
 *   const rig = createIndexLaneRig({ epicId, tabId, lane: true });
 *   renderHook(() => ..., { wrapper: rig.Wrapper });
 *   rig.lane.setIndexConfirmed(false); // the lane's `standing`
 *   rig.questions.answer("searchTitles", ...);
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
  fakeArtifactIndexLaneSource,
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
  createLaneSessionDriver,
  servePagedTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export interface IndexLaneRig {
  readonly lane: FakeEpicIndexLane;
  readonly questions: FakeEpicIndexQuestions;
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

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
  setTestArtifactIndexLane(
    args.lane ? fakeArtifactIndexLaneSource(lane) : null,
  );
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
  };
}

export interface AttestedIndexLaneRig extends IndexLaneRig {
  serveCurrentEpoch(): void;
}

let restoreTaskWorker: (() => void) | null = null;

/** A single provider owns both the paged task handle and its confirmed index. */
export function createAttestedIndexLaneRig(args: {
  readonly epicId: string;
  readonly tabId: string;
}): AttestedIndexLaneRig {
  const rig = createIndexLaneRig({ ...args, lane: true });
  const previous = getEpicRuntimeWorkerFactoryOverride();
  let live = true;
  let latest: LaneSessionDriver | null = null;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: () => {
        queueMicrotask(() => {
          if (live) servePagedTask(lanes, rig.lane.authorityEpoch);
        });
      },
    });
    latest = lanes;
    return createInProcessEpicRuntimeWorker(lanes.factories).createWorker();
  });
  restoreTaskWorker = () => {
    live = false;
    __setEpicRuntimeWorkerFactoryForTests(previous);
  };
  setTestArtifactIndexLane({
    streamClientFor: () => rig.lane,
    serves: (_client, state) =>
      state?.artifactRecordMode?.pair === "state2Index1" ? true : null,
  });
  return {
    ...rig,
    serveCurrentEpoch() {
      if (latest === null) throw new Error("the task has not opened");
      servePagedTask(latest, rig.lane.authorityEpoch);
    },
  };
}

export function disposeIndexLaneRig(): void {
  restoreTaskWorker?.();
  restoreTaskWorker = null;
  setTestEpicSessionHostClientResolver(null);
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useSelectionAuthorityStore.getState().reset();
  // The fake's `setEndpoint` installs a directory source in this shared module.
  resetHostConnectionRegistryForTest();
}
