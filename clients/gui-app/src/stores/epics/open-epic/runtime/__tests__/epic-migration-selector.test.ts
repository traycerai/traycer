import { describe, expect, it } from "vitest";
import {
  selectEpicMigrationState,
  type EpicMigrationSelectionState,
} from "@/lib/epic-selectors";
import { IDLE_MIGRATION_SLICE } from "../epic-runtime-projection";

function state(
  overrides: Partial<EpicMigrationSelectionState>,
): EpicMigrationSelectionState {
  return {
    migration: IDLE_MIGRATION_SLICE,
    controlTransportStatus: "reconnecting",
    cloudSyncStatus: "connected",
    snapshotLoaded: false,
    accessLost: false,
    epicDeleted: null,
    snapshotFetchError: null,
    ...overrides,
  };
}

describe("selectEpicMigrationState", () => {
  it("shows Prepare locally while an unopened task has no connection", () => {
    expect(selectEpicMigrationState(state({}))).toEqual({
      status: "running",
      phase: "prepare",
      chunksDone: 0,
      chunksTotal: 1,
      waitingForConnection: true,
    });
  });

  it("keeps the wait visible after reconnect until the host reports progress", () => {
    const waiting = {
      status: "running" as const,
      phase: "prepare" as const,
      chunksDone: 0,
      chunksTotal: 1,
    };

    expect(
      selectEpicMigrationState(
        state({
          controlTransportStatus: "open",
          cloudSyncStatus: "disconnected",
          migration: waiting,
        }),
      ),
    ).toMatchObject({ waitingForConnection: true });

    const progress = {
      status: "running" as const,
      phase: "upload" as const,
      chunksDone: 1,
      chunksTotal: 3,
    };
    expect(
      selectEpicMigrationState(
        state({ controlTransportStatus: "open", migration: progress }),
      ),
    ).toBe(progress);
  });

  it("does not replace an access loss or terminal open error with a connection wait", () => {
    expect(selectEpicMigrationState(state({ accessLost: true }))).toBe(
      IDLE_MIGRATION_SLICE,
    );
    expect(selectEpicMigrationState(state({ snapshotLoaded: true }))).toBe(
      IDLE_MIGRATION_SLICE,
    );
    const denied = {
      status: "not-allowed" as const,
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    expect(
      selectEpicMigrationState(state({ accessLost: true, migration: denied })),
    ).toBe(denied);

    const failed = {
      status: "error" as const,
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    expect(
      selectEpicMigrationState(
        state({
          migration: failed,
          snapshotFetchError: {
            code: "INCOMPATIBLE",
            message: "Update required",
            upgradeGuidance: null,
          },
        }),
      ),
    ).toBe(failed);
  });
});
