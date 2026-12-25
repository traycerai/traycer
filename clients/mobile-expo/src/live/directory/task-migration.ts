import {
  ERROR_MIGRATION_SLICE,
  IDLE_MIGRATION_SLICE,
  NOT_ALLOWED_MIGRATION_SLICE,
  type EpicMigrationSlice,
} from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicCloudSyncStatus } from "@traycer/protocol/host/epic/subscribe";

const PREPARING: EpicMigrationSlice = {
  status: "running",
  phase: "prepare",
  chunksDone: 0,
  chunksTotal: 1,
};

/** The migration a frame reports, or undefined for a frame about anything else. */
export function migrationIn(
  frame: EpicStatusTransitionFrame,
): EpicMigrationStatus | undefined {
  switch (frame.kind) {
    case "migrationStarted":
      return { state: "running", progress: null };
    case "migrationProgress": {
      const { phase, chunksDone, chunksTotal } = frame;
      return { state: "running", progress: { phase, chunksDone, chunksTotal } };
    }
    case "migrationFailed":
      return { state: "failed", reason: frame.reason };
    case "migrationNotAllowed":
      return { state: "notAllowed" };
    default:
      return undefined;
  }
}

function sliceOf(migration: EpicMigrationStatus | null): EpicMigrationSlice {
  switch (migration?.state) {
    case undefined:
      return IDLE_MIGRATION_SLICE;
    case "running":
      return migration.progress === null
        ? PREPARING
        : { status: "running", ...migration.progress };
    case "failed":
      // Traycer is still erasing something in the task and goes on by itself.
      return migration.reason === "ERASURE"
        ? PREPARING
        : { ...ERROR_MIGRATION_SLICE, failureCode: migration.reason };
    case "notAllowed":
      return NOT_ALLOWED_MIGRATION_SLICE;
  }
}

/** The task's conversion to the current format, as the reference draws it. */
export function migrationSlice(
  migration: EpicMigrationStatus | null,
  reconnecting: boolean,
  cloudSync: EpicCloudSyncStatus,
): EpicMigrationSlice {
  const slice = sliceOf(migration);
  const waiting =
    slice.status === "running" &&
    (reconnecting ||
      (slice.phase === "prepare" && cloudSync === "reconnecting"));
  return waiting ? { ...slice, waitingForConnection: true } : slice;
}
