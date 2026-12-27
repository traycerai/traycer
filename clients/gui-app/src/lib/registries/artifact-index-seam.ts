/**
 * Whole-list projection guards and the lifetime of an injected artifact
 * index reader. The host transport offers the whole-list state line.
 */
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { EpicIndexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import {
  EpicIndexStreamClient,
  type EpicIndexStreamClientOptions,
} from "@traycer-clients/shared/host-transport/epic-index-stream-client";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session";
import { indexHeldRowCount } from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexAccount } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { ensureProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { TASK_STATE_SELECTION_SUPPORTED } from "@traycer-clients/shared/host-transport/served-stream-majors";

type TaskArtifactMode = Pick<OpenEpicState, "artifactRecordMode">;

export function projectionHasArtifactRecords(
  state: TaskArtifactMode | null,
): boolean {
  return (
    !TASK_STATE_SELECTION_SUPPORTED ||
    state?.artifactRecordMode?.pair === "state1"
  );
}

/** An already projected whole list remains drawable while its lane is held. */
export function projectionDisplaysArtifactRecords(
  state: Pick<
    OpenEpicState,
    "artifactRecordMode" | "artifactRecordDisplayMode"
  > | null,
): boolean {
  return (
    projectionHasArtifactRecords(state) ||
    (state?.artifactRecordMode === null &&
      state.artifactRecordDisplayMode?.pair === "state1")
  );
}

/**
 * Whether only the index can say which artifacts the open task has: it is
 * read through the index lane, or how it is read is not known yet. A reader
 * with nothing from the index then waits, where an empty projection would
 * read as a task with no artifacts.
 */
export function artifactsAwaitIndex(
  state: Pick<
    OpenEpicState,
    | "artifactRecordMode"
    | "artifactRecordDisplayMode"
    | "accessLost"
    | "epicDeleted"
  > | null,
): boolean {
  return (
    state !== null &&
    !state.accessLost &&
    state.epicDeleted === null &&
    !projectionDisplaysArtifactRecords(state)
  );
}

/** Where a task session's index lane comes from. */
export interface ArtifactIndexLaneSource {
  /**
   * Whether the session on `client` reads its artifacts through the index
   * lane: `null` while its transport cannot say yet.
   */
  readonly serves: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
    state: TaskArtifactMode | null,
  ) => boolean | null;
  /** The stream client the session's index lane subscribes on. */
  readonly streamClientFor: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
  ) => EpicIndexStreamClientOptions["wsStreamClient"];
}

/** Index lane subscriptions on `streamClient`. */
export function indexLaneOn(
  streamClient: EpicIndexStreamClientOptions["wsStreamClient"],
): EpicIndexStreamClientFactory {
  return (laneEpicId, callbacks) =>
    new EpicIndexStreamClient({
      wsStreamClient: streamClient,
      epicId: laneEpicId,
      callbacks,
    });
}

/**
 * An index session for `epicId` on `streamClient`, its rows counted in the
 * process's memory telemetry and its bytes charged to `account` (the task's
 * book), until it is disposed. A session with no account is not charged.
 */
export function openArtifactIndexSession(
  epicId: string,
  streamClient: EpicIndexStreamClientOptions["wsStreamClient"],
  account: ArtifactIndexAccount | null,
): ArtifactIndexSession {
  const session = createArtifactIndexSession({
    epicId,
    streamClientFactory: indexLaneOn(streamClient),
    schedule: queueMicrotask,
    now: () => performance.now(),
  });
  const stopCounting = ensureProcessMemoryRuntime(
    createRendererRuntimeEnvironment(),
  ).artifactIndexes.attach(() => indexHeldRowCount(session.store.getState()));
  const stopCharging =
    account === null ? () => undefined : chargeToBook(session, account);
  return {
    ...session,
    dispose: () => {
      stopCharging();
      stopCounting();
      session.dispose();
    },
  };
}

/**
 * Charge what `session` holds to its task's book: once now, and once after
 * each run of changes to it, as the coverage flush batches them.
 */
function chargeToBook(
  session: ArtifactIndexSession,
  account: ArtifactIndexAccount,
): () => void {
  const charge = account.charge(session);
  let scheduled = false;
  const unsubscribe = session.subscribeMemory(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      charge.settle();
    });
  });
  charge.settle();
  return () => {
    unsubscribe();
    charge.release();
  };
}
