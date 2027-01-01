/**
 * The artifact index seam: the one place that decides, per task session,
 * whether the session reads its artifacts through the index lane
 * (`epic.index.subscribe`). When it does, the session controller opens an
 * index session (`stores/epics/artifact-index/artifact-index-session.ts`)
 * beside the task session and disposes it with that session, and the tab's
 * providers hand it to the components under the task
 * (`ArtifactIndexSessionContext`).
 *
 * The worker's authorized task mode decides the source. State@2 carries
 * no artifact rows, so awaiting that mode or its index cannot prove absence.
 */
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { EpicIndexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import { EpicIndexStreamClient } from "@traycer-clients/shared/host-transport/epic-index-stream-client";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import type { ArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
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

/** A resume confirms the connection, before all already-written rows can arrive. */
export function projectionHasCurrentArtifactMembership(
  state: Pick<
    OpenEpicState,
    "artifactRecordMode" | "artifactMembershipNeedsSnapshot"
  >,
): boolean {
  return (
    projectionHasArtifactRecords(state) &&
    !state.artifactMembershipNeedsSnapshot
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

/** A live row can be used during a hold. Only a marker or a current list can prove absence. */
export function wholeListArtifactAnswer(
  state: Pick<
    OpenEpicState,
    | "artifacts"
    | "deletedArtifacts"
    | "snapshotLoaded"
    | "artifactRecordMode"
    | "artifactRecordDisplayMode"
    | "artifactMembershipNeedsSnapshot"
  > | null,
  artifactId: string,
): "live" | "deleted" | "unanswered" {
  if (state === null) return "unanswered";
  if (Object.hasOwn(state.deletedArtifacts.byId, artifactId)) return "deleted";
  if (!projectionDisplaysArtifactRecords(state)) return "unanswered";
  if (Object.hasOwn(state.artifacts.byId, artifactId)) return "live";
  return state.snapshotLoaded && projectionHasCurrentArtifactMembership(state)
    ? "deleted"
    : "unanswered";
}

/** Whether the open task may still be read: not deleted, nor access to it lost. */
export function taskIsReadable(
  state: Pick<OpenEpicState, "accessLost" | "epicDeleted">,
): boolean {
  return !state.accessLost && state.epicDeleted === null;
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
    taskIsReadable(state) &&
    !projectionDisplaysArtifactRecords(state)
  );
}

export interface ArtifactIndexLaneSource {
  /**
   * Whether the session on `client` reads its artifacts through the index
   * lane: `null` while its transport cannot say yet.
   */
  readonly serves: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
    state: TaskArtifactMode | null,
  ) => boolean | null;
  readonly streamClientFor: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
  ) => IStreamClient<HostStreamRpcRegistry>;
}

/**
 * Index support is useful only for the worker's current indexed task selection.
 * A missing or unanswered lane is a waiting source for that selection.
 */
export function artifactIndexLaneServed(
  client: IHostStreamClient<HostStreamRpcRegistry>,
  state: TaskArtifactMode | null,
): boolean | null {
  if (projectionHasArtifactRecords(state)) return false;
  return state?.artifactRecordMode?.pair === "state2Index1" &&
    client.getMethodSupport("epic.index.subscribe") === "supported"
    ? true
    : null;
}

/** The app's source: the lane rides the task session's own transport. */
export const SESSION_ARTIFACT_INDEX_LANE: ArtifactIndexLaneSource = {
  serves: artifactIndexLaneServed,
  streamClientFor: (client) => client,
};

export function indexLaneOn(
  streamClient: IStreamClient<HostStreamRpcRegistry>,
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
  streamClient: IStreamClient<HostStreamRpcRegistry>,
  account: ArtifactIndexAccount | null,
  pages: ArtifactPageSession | null,
): ArtifactIndexSession {
  return accountForIndexSession(
    createArtifactIndexSession({
      epicId,
      streamClientFactory: indexLaneOn(streamClient),
      schedule: queueMicrotask,
      now: () => performance.now(),
    }),
    account,
    pages,
  );
}

export function openArtifactPageReaders(
  epicId: string,
  pages: ArtifactPageSession,
  account: ArtifactIndexAccount | null,
): ArtifactIndexSession {
  return accountForIndexSession(
    createArtifactPageReaders(epicId, pages),
    account,
    null,
  );
}

function accountForIndexSession(
  session: ArtifactIndexSession,
  account: ArtifactIndexAccount | null,
  separatePages: ArtifactPageSession | null,
): ArtifactIndexSession {
  const stopCounting = ensureProcessMemoryRuntime(
    createRendererRuntimeEnvironment(),
  ).artifactIndexes.attach(() => indexHeldRowCount(session.store.getState()));
  const stopCharging =
    account === null
      ? () => undefined
      : chargeToBook(session, account, separatePages);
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
  pages: ArtifactPageSession | null,
): () => void {
  const charge = account.charge(
    pages === null
      ? session
      : {
          memory() {
            const stream = session.memory();
            const paged = pages.memory();
            return {
              heapBytes: stream.heapBytes + paged.heapBytes,
              cacheBytes: stream.cacheBytes + paged.cacheBytes,
              pinBytes: stream.pinBytes + paged.pinBytes,
            };
          },
          shedCache(bytes) {
            const freed = pages.shedCache(bytes);
            return freed + session.shedCache(Math.max(0, bytes - freed));
          },
        },
  );
  let scheduled = false;
  const settleSoon = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      charge.settle();
    });
  };
  const stopStream = session.subscribeMemory(settleSoon);
  const stopPages = pages?.store.subscribe((state, before) => {
    if (state.cache !== before.cache) settleSoon();
  });
  charge.settle();
  return () => {
    stopStream();
    stopPages?.();
    charge.release();
  };
}
