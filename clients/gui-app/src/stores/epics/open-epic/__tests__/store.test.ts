import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  silentLaneFactories,
} from "../test-support/lane-session-fixture";
import { openStoreForTest } from "../test-support/open-store-for-test";

function openForFocus(epicId: string, userId: string | null) {
  const handle = openStoreForTest({
    epicId,
    userId,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  return handle;
}

function openWithLanes() {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-lane-control",
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  return { lanes, handle };
}

describe("persisted artifact focus", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("writes the focus key under the epic and identity", () => {
    const handle = openForFocus("epic-a", "user-alice");
    handle.store.getState().setLastFocusedArtifactId("art-1");

    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.key(0)).toBe(
      "traycer-gui-app:open-epic:user-alice:epic-a",
    );
  });

  it("restores each identity's last focused artifact independently", () => {
    const alice = openForFocus("epic-shared", "user-alice");
    alice.store.getState().setLastFocusedArtifactId("art-alice");
    alice.dispose();

    const bob = openForFocus("epic-shared", "user-bob");
    expect(bob.store.getState().lastFocusedArtifactId).toBeNull();
    bob.store.getState().setLastFocusedArtifactId("art-bob");
    bob.dispose();

    expect(
      openForFocus("epic-shared", "user-alice").store.getState()
        .lastFocusedArtifactId,
    ).toBe("art-alice");
    expect(
      openForFocus("epic-shared", "user-bob").store.getState()
        .lastFocusedArtifactId,
    ).toBe("art-bob");
  });
});

describe("lane status through the store", () => {
  it("separates optimistic cloud display from current-cycle transport and dirty proof", async () => {
    const { handle, lanes } = openWithLanes();
    const state = handle.store.getState;
    expect(state()).toMatchObject({
      cloudSyncStatus: "connected",
      hasFreshCloudSyncStatus: false,
      hasConnectedOnce: false,
      hostTransportStatus: "connecting",
      connectionStatus: "connecting",
    });

    const task = laneTask({ title: "Current task" });
    lanes.serve(task);
    const snapshot = laneStatusSnapshot({
      authorityEpoch: task.authorityEpoch,
      permissionRole: "editor",
      deletion: LIVE_TASK,
      chatMigrationGeneration: null,
    });
    const status = lanes.statusCallbacks();
    status.onSnapshot({ ...snapshot, dirty: true }, true);
    await handle.flush();

    expect(state()).toMatchObject({
      epic: { title: "Current task" },
      snapshotLoaded: true,
      permissionRole: "editor",
      hostTransportStatus: "open",
      cloudSyncStatus: "connected",
      hasFreshCloudSyncStatus: true,
      hasConnectedOnce: true,
      hasDirtySnapshotForOpenCycle: true,
      rootDirty: true,
    });

    status.onConnectionStatus("reconnecting", null, null, null);
    status.onConnectionStatus("open", null, null, null);
    await handle.flush();
    expect(state()).toMatchObject({
      hostTransportStatus: "open",
      hasFreshCloudSyncStatus: false,
      hasConnectedOnce: true,
      hasDirtySnapshotForOpenCycle: false,
      rootDirty: null,
    });

    status.onSnapshot(
      { ...snapshot, cloudSyncStatus: "disconnected", dirty: null },
      true,
    );
    await handle.flush();
    expect(state()).toMatchObject({
      hostTransportStatus: "open",
      connectionStatus: "reconnecting",
      hasFreshCloudSyncStatus: true,
      hasDirtySnapshotForOpenCycle: false,
      rootDirty: null,
    });

    status.onTransition(
      {
        kind: "dirtyChanged",
        authorityEpoch: task.authorityEpoch,
        hasBinaryPayload: false,
        dirty: false,
      },
      true,
    );
    await handle.flush();
    expect(state()).toMatchObject({
      hasDirtySnapshotForOpenCycle: true,
      rootDirty: false,
    });
  });

  it("invalidates cloud proof when a fresh task snapshot is requested", async () => {
    const { handle, lanes } = openWithLanes();
    lanes.serve(laneTask({}));
    await handle.flush();
    expect(handle.store.getState().hasFreshCloudSyncStatus).toBe(true);

    handle.requestFreshSnapshot();
    await handle.flush();

    expect(handle.store.getState()).toMatchObject({
      hostTransportStatus: "connecting",
      hasFreshCloudSyncStatus: false,
      hasConnectedOnce: false,
      connectionStatus: "connecting",
    });
  });

  it.each([
    [
      "ROOM_UNINITIALIZED",
      "This task cannot be opened because its collaboration room was never initialized.",
    ],
    ["UNAUTHORIZED", "This computer couldn't verify your sign-in. Try again."],
    ["ENTITLEMENT_REQUIRED", "Host refusal detail"],
  ] as const)(
    "retains the task error presentation for %s",
    async (code, message) => {
      const { handle, lanes } = openWithLanes();
      lanes.statusCallbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code,
            reason: "Host refusal detail",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
      await handle.flush();

      expect(handle.store.getState().snapshotFetchError).toMatchObject({
        code,
        message,
      });
      expect(handle.store.getState().migration.status).toBe("idle");
    },
  );

  it("marks only a revoked-host UNAUTHORIZED snapshot error and keeps sanitized sign-in copy", async () => {
    const snapshotError = async (reason: string) => {
      const { handle, lanes } = openWithLanes();
      lanes.statusCallbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
      await handle.flush();
      return handle.store.getState().snapshotFetchError;
    };

    const revoked = await snapshotError("Host access was revoked");
    expect(revoked).toMatchObject({
      code: "UNAUTHORIZED",
      message: "This computer couldn't verify your sign-in. Try again.",
      hostAccessRevoked: true,
    });

    const unrelated = await snapshotError("Credentials expired");
    expect(unrelated).toMatchObject({
      code: "UNAUTHORIZED",
      message: "This computer couldn't verify your sign-in. Try again.",
    });
    expect(unrelated?.hostAccessRevoked).not.toBe(true);
  });
});
