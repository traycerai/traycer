/**
 * The store and its lane overlay over a real runtime worker: a lane write goes
 * from `enqueueWriteCommand` through the worker's queue and back through
 * `laneWriteStanding` to a host the test answers, which takes each request
 * through `laneWriteHandedOff`.
 *
 * Main's evidence is the real overlay's, and reaches the worker as the store
 * sends it. A test can hold it back to leave the worker not having heard a
 * change main has, which is what main's last check is for.
 */
import { vi } from "vitest";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import type {
  RuntimeCommand,
  WriteCommandOutcome,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createOpenEpicStore } from "@/stores/epics/open-epic/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { createLateBoundProjectionTarget } from "@/stores/epics/open-epic/runtime/worker/late-bound-projection-target";
import type { EpicRuntimeProjection } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import {
  readWriteCommandIntent,
  RelayedWriteCommandFailureError,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import { stoppedUnsent } from "@/stores/epics/open-epic/runtime/epic-write-command-dispatch";
import {
  RECORDS,
  openOn,
  openRecordsWorkerWith,
  resumeState,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "@/stores/epics/open-epic/runtime/worker/__tests__/records-worker-rig";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

export const SEAM_HOST = "seam-host";

/** One request that reached the host, and the answer the test owes it. */
export interface HostRequest {
  readonly commandId: string;
  readonly attempt: number;
  readonly intent: unknown;
  readonly answer: (outcome: WriteCommandOutcome) => void;
}

export interface LaneSeam {
  readonly records: LaneRecords;
  readonly worker: RecordsWorker;
  readonly handle: OpenEpicStoreHandle;
  /** Every request the host's transport took, in order. */
  readonly requests: HostRequest[];
  /** Every `command/enqueue` main let through to the worker, in order. */
  readonly enqueued: unknown[];
  /** Every `command/adopt-replacement` main posted to the worker, in order. */
  readonly adoptions: unknown[];
  /** Every attempt main's last check stopped, held ones included, in order. */
  readonly refused: { readonly commandId: string; readonly attempt: number }[];
  /**
   * Holds each `command/enqueue` request from now on before it reaches the
   * worker: main has reserved the write's field, but the worker has not
   * named the command, so nothing is stamped over the pin yet.
   */
  holdEnqueue(): void;
  /** Forwards the enqueue requests held, in order, and stops holding. */
  releaseEnqueue(): void;
  /** Holds main's evidence back from the worker until released. */
  holdEvidence(): void;
  releaseEvidence(): void;
  /** Main's evidence held back is lost on its way, as a worker that advanced drops it. */
  dropHeldEvidence(): void;
  /** The worker's own record of a command. */
  commandOf(commandId: string): CommandRecord<EpicWriteCommandIntent>;
  /** A same-epoch re-declare: the worker mints a new cycle. */
  redeclare(): Promise<void>;
  dispose(): void;
}

export const COMMITTED_AT_SEAM: WriteCommandOutcome = {
  ok: true,
  hostId: SEAM_HOST,
  lane: null,
};

/** Where a seam's worker sits: the host it answers for, and the epoch its lane is on. */
export interface SeamPlace {
  readonly hostId: string;
  /** The authority the index lane answers for, `null` for the lane's own. */
  readonly epoch: string | null;
  /** The signed-in viewer a pool session carries writes for, `null` off the pool. */
  readonly viewer: string | null;
}

export function openLaneSeam(
  entries: readonly FakeIndexEntry[],
): Promise<LaneSeam> {
  return openSeamAt(entries, { hostId: SEAM_HOST, epoch: null, viewer: null });
}

/** A pool session: the same seam on the pool host, its lane on `epoch`, ready to adopt a replaced session's writes. */
export function openPoolSeam(
  entries: readonly FakeIndexEntry[],
  epoch: string,
  viewer: string,
): Promise<LaneSeam> {
  return openSeamAt(entries, { hostId: POOL_HOST_ID, epoch, viewer });
}

async function openSeamAt(
  entries: readonly FakeIndexEntry[],
  place: SeamPlace,
): Promise<LaneSeam> {
  const records = openLaneRecords(entries);
  if (place.epoch !== null) {
    records.lane.changeAuthorityEpoch(place.epoch);
    records.settle();
  }
  const epoch = records.authority();
  const requests: HostRequest[] = [];
  const refused: { commandId: string; attempt: number }[] = [];
  const enqueued: unknown[] = [];
  const adoptions: unknown[] = [];
  const handleHolder: { current: OpenEpicStoreHandle | null } = {
    current: null,
  };
  const target = createLateBoundProjectionTarget<
    Partial<EpicRuntimeProjection>
  >(
    (value) => (typeof value === "object" && value !== null ? value : null),
    () => undefined,
  );
  const worker = await openRecordsWorkerWith(
    { major: 2, statusMinor: 4, waitForRecordsLead: true },
    {
      hostId: place.hostId,
      projection: target.handlers,
      writeCommand: (commandId, intent, attempt, fieldValues) => {
        const narrowed = readWriteCommandIntent(intent);
        const store = handleHolder.current;
        if (narrowed === null || store === null)
          throw new Error("a write reached the host before the store opened");
        const standing = store.store
          .getState()
          .laneWriteStanding(commandId, narrowed, fieldValues);
        if (standing !== "send") {
          refused.push({ commandId, attempt });
          return Promise.resolve(
            store.store
              .getState()
              .writeCommandFailure(
                commandId,
                narrowed,
                stoppedUnsent(standing),
              ),
          );
        }
        return new Promise<WriteCommandOutcome>((resolve) => {
          requests.push({
            commandId,
            attempt,
            intent,
            // The host applied the attempt before its reply goes back.
            answer: (outcome) => {
              // As the factory does, main's sighting rides the ok reply.
              resolve(
                outcome.ok
                  ? {
                      ...outcome,
                      lane: store.store
                        .getState()
                        .laneWriteApplied(commandId, attempt),
                    }
                  : store.store
                      .getState()
                      .writeCommandFailure(
                        commandId,
                        narrowed,
                        new RelayedWriteCommandFailureError(
                          outcome.failure,
                          outcome.mayHaveRun === true,
                          outcome.attemptDidNotRun === true,
                        ),
                      ),
              );
            },
          });
          store.store
            .getState()
            .laneWriteHandedOff(commandId, attempt, narrowed);
        });
      },
    },
  );
  const held: RuntimeCommand[] = [];
  const holding = { on: false };
  const enqueueHold: { on: boolean; readonly waiting: (() => void)[] } = {
    on: false,
    waiting: [],
  };
  const whenReleased = <T>(run: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      enqueueHold.waiting.push(() => {
        run().then(resolve, reject);
      });
    });
  const handle = createOpenEpicStore({
    epicId: "epic-lane-writes",
    userId: place.viewer,
    hostId: place.hostId,
    onWakeTransport: () => undefined,
    runtime: {
      port: {
        call: (kind, request, transfer) => {
          if (kind === "command/enqueue") enqueued.push(request);
          if (kind === "command/adopt-replacement") adoptions.push(request);
          if (kind === "command/enqueue" && enqueueHold.on)
            return whenReleased(() =>
              worker.handle.port.call(kind, request, transfer),
            );
          return worker.handle.port.call(kind, request, transfer);
        },
      },
      command: (command) => {
        if (holding.on && command.kind === "observe-lane-pins")
          held.push(command);
        else worker.handle.command(command);
      },
      awarenessOut: () => undefined,
      currentUser: (userId, viewerEpoch) =>
        worker.handle.currentUser(userId, viewerEpoch),
      detach: () => undefined,
      dispose: () => undefined,
    },
    accounting: createProcessBackedAccountingPort({
      hostId: place.hostId,
      epicId: "epic-lane-writes",
      environment: createRendererRuntimeEnvironment(),
    }),
    artifactRecords: records.port,
  });
  handleHolder.current = handle;
  target.attach(handle.projection);
  // The records stream opens only behind this epoch's status lead.
  worker.status.emitFrame(statusSnapshot(epoch, "state2Index1"), null);
  await worker.settle();
  openOn(worker.latest(RECORDS), 2, 0);
  worker.latest(RECORDS).emitFrame(stateSnapshot(epoch, "Title"), null);
  await worker.settle();
  await vi.waitFor(() => {
    if (handle.store.getState().artifactRecordMode === null)
      throw new Error("the store has no record mode yet");
  });
  if (place.viewer !== null) {
    await vi.waitFor(() => {
      if (worker.view().poolTaskStatus !== "status-ready")
        throw new Error("the pool session is not ready");
    });
  }
  return {
    records,
    worker,
    handle,
    requests,
    enqueued,
    adoptions,
    refused,
    holdEnqueue: () => {
      enqueueHold.on = true;
    },
    releaseEnqueue: () => {
      enqueueHold.on = false;
      for (const release of enqueueHold.waiting.splice(0)) release();
    },
    holdEvidence: () => {
      holding.on = true;
    },
    releaseEvidence: () => {
      holding.on = false;
      for (const command of held.splice(0)) worker.handle.command(command);
    },
    dropHeldEvidence: () => {
      holding.on = false;
      held.splice(0);
    },
    commandOf: (commandId) => {
      const found = (worker.view().writeCommands ?? []).find(
        (command) => command.commandId === commandId,
      );
      if (found === undefined) throw new Error(`no command ${commandId}`);
      return found;
    },
    redeclare: async () => {
      const lead = worker.latest(RECORDS);
      lead.emitStatus("reconnecting", null);
      await worker.settle();
      openOn(lead, 2, 0);
      worker.status.emitFrame(statusSnapshot(epoch, "state2Index1"), null);
      await worker.settle();
      resumeState(lead, epoch, 4);
      await worker.settle();
    },
    dispose: () => {
      handle.dispose();
      worker.handle.dispose();
      records.dispose();
    },
  };
}
