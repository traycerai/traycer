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
  it.each(["connected", "disconnected", "reconnecting"] as const)(
    "keeps migration idle when the computer is unreachable and cloud sync is %s",
    (cloudSyncStatus) => {
      expect(selectEpicMigrationState(state({ cloudSyncStatus }))).toBe(
        IDLE_MIGRATION_SLICE,
      );
    },
  );

  it("shows offline Prepare when the host is open but cloud access is reconnecting", () => {
    expect(
      selectEpicMigrationState(
        state({
          controlTransportStatus: "open",
          cloudSyncStatus: "reconnecting",
          migration: {
            status: "running",
            phase: "prepare",
            chunksDone: 0,
            chunksTotal: 1,
          },
        }),
      ),
    ).toMatchObject({
      status: "running",
      phase: "prepare",
      waitingForConnection: true,
    });
  });

  it.each([
    { phase: "prepare", chunksDone: 0, chunksTotal: 1 },
    { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    { phase: "finalize", chunksDone: 0, chunksTotal: 1 },
  ] as const)(
    "preserves host-reported $phase while cloud remains disconnected",
    (progress) => {
      const migration = { status: "running" as const, ...progress };
      expect(
        selectEpicMigrationState(
          state({
            controlTransportStatus: "open",
            cloudSyncStatus: "disconnected",
            migration,
          }),
        ),
      ).toBe(migration);
    },
  );

  it("shows the wait only until the control connection returns during Upload", () => {
    const migration = {
      status: "running",
      phase: "upload",
      chunksDone: 2,
      chunksTotal: 5,
    } as const;
    const disconnected = state({ cloudSyncStatus: "disconnected", migration });
    expect(selectEpicMigrationState(disconnected).waitingForConnection).toBe(
      true,
    );
    expect(
      selectEpicMigrationState({
        ...disconnected,
        controlTransportStatus: "open",
      }),
    ).toBe(migration);
  });

  it.each([
    { phase: "upload", chunksDone: 2, chunksTotal: 5 },
    { phase: "finalize", chunksDone: 0, chunksTotal: 1 },
  ] as const)(
    "keeps $phase and its counts while the host connection is reconnecting, and marks the wait",
    (progress) => {
      const reconnecting = state({
        migration: { status: "running", ...progress },
      });
      expect(selectEpicMigrationState(reconnecting)).toEqual({
        status: "running",
        ...progress,
        waitingForConnection: true,
      });
      expect(reconnecting.migration.waitingForConnection).toBeUndefined();
      expect(
        selectEpicMigrationState({
          ...reconnecting,
          controlTransportStatus: "open",
        }),
      ).toBe(reconnecting.migration);
    },
  );

  it("keeps the local Prepare wait for a running Prepare and leaves a failure as it is", () => {
    const prepare = {
      status: "running",
      phase: "prepare",
      chunksDone: 0,
      chunksTotal: 1,
    } as const;
    expect(selectEpicMigrationState(state({ migration: prepare }))).toEqual({
      ...prepare,
      waitingForConnection: true,
    });
    const failed = {
      status: "error" as const,
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    expect(selectEpicMigrationState(state({ migration: failed }))).toBe(failed);
  });

  it.each([
    ["the snapshot has loaded", { snapshotLoaded: true }],
    ["access is lost", { accessLost: true }],
    [
      "the task is deleted",
      {
        epicDeleted: {
          deletedByTraycerUserId: null,
          deletedByDisplayName: null,
        },
      },
    ],
    [
      "opening failed for good",
      {
        snapshotFetchError: {
          code: "INCOMPATIBLE",
          message: "Update required",
          upgradeGuidance: null,
        },
      },
    ],
  ] satisfies ReadonlyArray<[string, Partial<EpicMigrationSelectionState>]>)(
    "adds no connection wait to a running migration once %s",
    (_title, ended) => {
      const migration = {
        status: "running",
        phase: "prepare",
        chunksDone: 0,
        chunksTotal: 1,
      } as const;
      expect(
        selectEpicMigrationState(state({ migration })).waitingForConnection,
      ).toBe(true);
      expect(selectEpicMigrationState(state({ migration, ...ended }))).toBe(
        migration,
      );
    },
  );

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
