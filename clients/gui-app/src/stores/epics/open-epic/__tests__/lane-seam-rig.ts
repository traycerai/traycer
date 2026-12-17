/**
 * The store, its lane overlay and its dispatch hook, over a real runtime
 * worker: a lane write goes from `enqueueWriteCommand` through the worker's
 * queue and back through `dispatchLaneWrite` to a host the test answers.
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
import { createOpenEpicStore } from "@/stores/epics/open-epic/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { createLateBoundProjectionTarget } from "@/stores/epics/open-epic/runtime/worker/late-bound-projection-target";
import type { EpicRuntimeProjection } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import {
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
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
  /** Every request main's last check let through to the host, in order. */
  readonly requests: HostRequest[];
  /** Every `command/enqueue` main let through to the worker, in order. */
  readonly enqueued: unknown[];
  /** Every attempt main's last check refused, in order. */
  readonly refused: { readonly commandId: string; readonly attempt: number }[];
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

export async function openLaneSeam(
  entries: readonly FakeIndexEntry[],
): Promise<LaneSeam> {
  const records = openLaneRecords(entries);
  const epoch = records.authority();
  const requests: HostRequest[] = [];
  const refused: { commandId: string; attempt: number }[] = [];
  const enqueued: unknown[] = [];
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
    { major: 2, statusMinor: 4, waitForRecordsLead: false },
    {
      hostId: SEAM_HOST,
      projection: target.handlers,
      writeCommand: (commandId, intent, attempt) => {
        const narrowed = readWriteCommandIntent(intent);
        const store = handleHolder.current;
        if (narrowed === null || store === null)
          throw new Error("a write reached the host before the store opened");
        const refusal = store.store
          .getState()
          .dispatchLaneWrite(commandId, attempt, narrowed);
        if (refusal !== null) {
          refused.push({ commandId, attempt });
          return Promise.resolve({
            ok: false,
            failure: { kind: "rejected", resolution: refusal },
          });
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
                  : outcome,
              );
            },
          });
        });
      },
    },
  );
  const held: RuntimeCommand[] = [];
  const holding = { on: false };
  const handle = createOpenEpicStore({
    epicId: "epic-lane-writes",
    userId: null,
    hostId: SEAM_HOST,
    onWakeTransport: () => undefined,
    runtime: {
      port: {
        call: (kind, request, transfer) => {
          if (kind === "command/enqueue") enqueued.push(request);
          return worker.handle.port.call(kind, request, transfer);
        },
      },
      command: (command) => {
        if (holding.on && command.kind === "observe-lane-pins")
          held.push(command);
        else worker.handle.command(command);
      },
      awarenessOut: () => undefined,
      currentUser: () => undefined,
      detach: () => undefined,
      dispose: () => undefined,
    },
    accounting: createProcessBackedAccountingPort({
      hostId: SEAM_HOST,
      epicId: "epic-lane-writes",
      environment: createRendererRuntimeEnvironment(),
    }),
    artifactRecords: records.port,
  });
  handleHolder.current = handle;
  target.attach(handle.projection);
  worker.status.emitFrame(statusSnapshot(epoch, "state2Index1"), null);
  worker.latest(RECORDS).emitFrame(stateSnapshot(epoch, "Title"), null);
  await worker.settle();
  await vi.waitFor(() => {
    if (handle.store.getState().artifactRecordMode === null)
      throw new Error("the store has no record mode yet");
  });
  return {
    records,
    worker,
    handle,
    requests,
    enqueued,
    refused,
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
