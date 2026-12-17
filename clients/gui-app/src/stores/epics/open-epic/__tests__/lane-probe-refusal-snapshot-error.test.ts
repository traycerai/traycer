import { describe, expect, it, onTestFinished } from "vitest";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import {
  createLaneSessionDriver,
  LIVE_TASK,
  laneStatusSnapshot,
  laneTask,
} from "../test-support/lane-session-fixture";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import { openStoreForTest } from "../test-support/open-store-for-test";

const INCOMPATIBLE_STATUS_CLOSE: StreamCloseReason = {
  kind: "fatalError",
  signInVerdict: null,
  details: {
    code: "INCOMPATIBLE",
    reason: "Incompatible methods: epic.status.subscribe",
    incompatibleMethods: [
      {
        method: "epic.status.subscribe",
        clientCanonical: { major: 1, minor: 0 },
        hostCanonical: null,
        blocking: "host-missing-method",
      },
    ],
    upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
  },
};

function openTask(
  support: (method: string) => "supported" | "unsupported" | "unknown",
) {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-probe-refusal",
    userId: "owner",
    factories: { laneSelection: { ...lanes.factories.laneSelection, support } },
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  return { handle, lanes };
}

describe("required Epic lane refusal", () => {
  it("shows the status probe's incompatibility and retries with only lane subscriptions", async () => {
    const { handle, lanes } = openTask(() => "unknown");
    const firstStatus = lanes.statusCallbacks();
    expect(() => lanes.stateCallbacks()).toThrow(
      "the records lane has not opened",
    );

    firstStatus.onConnectionStatus(
      "closed",
      INCOMPATIBLE_STATUS_CLOSE,
      null,
      null,
    );
    await handle.flush();
    expect(handle.store.getState().snapshotFetchError).toMatchObject({
      code: "INCOMPATIBLE",
      message: "Incompatible methods: epic.status.subscribe",
      upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
    });
    expect(handle.store.getState().snapshotLoaded).toBe(false);
    expect(() => lanes.stateCallbacks()).toThrow(
      "the records lane has not opened",
    );

    handle.requestFreshSnapshot();
    const replacementStatus = lanes.statusCallbacks();
    expect(replacementStatus).not.toBe(firstStatus);
    const task = laneTask({
      title: "Task after upgrade",
      permissionRole: "editor",
    });
    replacementStatus.onConnectionStatus("open", null, null, null);
    replacementStatus.onSnapshot(
      laneStatusSnapshot({
        authorityEpoch: task.authorityEpoch,
        permissionRole: task.permissionRole,
        deletion: LIVE_TASK,
        chatMigrationGeneration: null,
      }),
      true,
    );
    lanes.serve(task);
    await handle.flush();
    expect(handle.store.getState()).toMatchObject({
      installedArm: "lanes",
      snapshotLoaded: true,
      snapshotFetchError: null,
      permissionRole: "editor",
      epic: { title: "Task after upgrade" },
    });
  });

  it.each(EPIC_LANE_METHODS)(
    "keeps a declared refusal of %s on Retry",
    async (method) => {
      const { handle, lanes } = openTask((name) =>
        name === method ? "unsupported" : "supported",
      );

      await handle.flush();
      const refusal = handle.store.getState().snapshotFetchError;
      expect(refusal).toMatchObject({
        code: "INCOMPATIBLE",
        message: `Incompatible methods: ${method}`,
      });
      handle.requestFreshSnapshot();
      await handle.flush();
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);
      expect(handle.store.getState().snapshotLoaded).toBe(false);
      expect(() => lanes.statusCallbacks()).toThrow(
        "the status lane has not opened",
      );
      expect(() => lanes.stateCallbacks()).toThrow(
        "the records lane has not opened",
      );
    },
  );
});
