import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { EpicArtifactRecord } from "@traycer/protocol/host/epic/state-subscribe";
import type { WirePermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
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
import {
  clearHarnessRecordLists,
  holdHarnessRecordList,
  installHarnessRecordList,
} from "./test-epic-session-record-list";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

/** What the harness's host serves for the task. */
export interface EpicHarnessSeed {
  readonly title: string;
  readonly artifactRecords: readonly EpicArtifactRecord[];
  /** Rows the record list answers with. */
  readonly chats: readonly CompatibleChatRecordSummary[];
}

export interface TestEpicHarness {
  readonly lanes: () => LaneSessionDriver;
  /**
   * `seed` is what the host serves; `null` serves an empty task named
   * `Epic <epicId>` whose record list answers with no chats. A `null` role
   * serves a task whose role is not known. The record list is answered into
   * the session a `TestEpicSessionWrapper` surface reads, when this harness's
   * worker serves it: a session a case opens over another worker gets no rows.
   */
  readonly install: (
    seed: EpicHarnessSeed | null,
    permissionRole: WirePermissionRole | null,
  ) => void;
  /**
   * Holds back the record list until the returned release is called, as a
   * slow host would. Call it after `install` and before the session opens.
   */
  readonly holdRecordList: () => () => void;
  readonly teardown: () => void;
}

/**
 * Test seam: install lane factories that serve the seeded task when the
 * provider first acquires its handle - the status and records snapshots, the
 * workspace context and the record list - so any consumer hook reading the
 * per-Epic store state observes `snapshotLoaded === true` from the first
 * render.
 *
 * Call `install()` in `beforeEach` BEFORE rendering, and `teardown()` in
 * `afterEach` to clear the factory + dispose the registry so subsequent
 * tests start from a clean slate.
 */
export function createEpicSessionTestHarness(epicId: string): TestEpicHarness {
  let current: LaneSessionDriver | null = null;
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  return {
    lanes: () => {
      if (!current) throw new Error("Task lanes have not opened");
      return current;
    },
    install: (
      seed: EpicHarnessSeed | null,
      permissionRole: WirePermissionRole | null,
    ) => {
      // THE WORKER SEAM, not the stream one. A stream factory built here
      // lives on MAIN and cannot cross `postMessage` to a runtime that lives in
      // the worker, which is why the stream override was deleted. What a suite
      // supplies now is the worker's whole composition, built over its factory
      // - the same construction `openStoreForTest` uses, through the one shared
      // helper.
      previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
      // A FRESH helper per spawn. One instance owns one bridge pair and one
      // composition, so a shared one would hand two sessions the same runtime
      // - and would hand a re-acquired session a pipe its predecessor's
      // `terminate()` already severed. Constructing per call is also what the
      // deleted stream override did: the provider called it once per session.
      const title = seed === null ? `Epic ${epicId}` : seed.title;
      const buildWorker = (): RuntimeWorkerLike => {
        const driver: LaneSessionDriver = createLaneSessionDriver({
          unaries: answeringWorkspaceContext({
            ...emptyWorkspaceContext({ epicId, title, permissionRole }),
            ...(permissionRole === null ? { epicLight: null } : {}),
          }),
          // Served on the next macrotask so the per-Epic store's `create()`
          // has fully returned. Tests await one act() tick after render to
          // flush this.
          onLanesOpened: () => {
            setTimeout(() => {
              driver.serve(
                laneTask({
                  title,
                  permissionRole,
                  artifactRecords: seed === null ? [] : seed.artifactRecords,
                }),
              );
            }, 0);
          },
        });
        current = driver;
        return createInProcessEpicRuntimeWorker(
          driver.factories,
        ).createWorker();
      };
      __setEpicRuntimeWorkerFactoryForTests(buildWorker);
      installHarnessRecordList(
        epicId,
        seed === null ? [] : seed.chats,
        buildWorker,
      );
    },
    holdRecordList: () => holdHarnessRecordList(epicId),
    teardown: () => {
      current = null;
      // RESTORED to whatever was installed before, which for every jsdom suite
      // is the setup file's coreless worker. `null` would mean "use the
      // production constructor" - the one form jsdom cannot execute - so a
      // teardown that nulled this would break the next test in the file rather
      // than reset it.
      __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
      previousWorkerFactory = null;
      clearHarnessRecordLists();
      __getOpenEpicRegistryForTests().disposeAll();
    },
  };
}
