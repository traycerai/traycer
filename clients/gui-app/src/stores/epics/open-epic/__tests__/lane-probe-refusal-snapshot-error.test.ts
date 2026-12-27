import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import {
  createLaneSessionDriver,
  LIVE_TASK,
  laneStatusSnapshot,
  laneStateSnapshot,
  laneTask,
} from "../test-support/lane-session-fixture";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  openStoreForTest,
  openStoreForTestAtHost,
} from "../test-support/open-store-for-test";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClientAtEndpoint,
  type StubStreamWebSocket,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { resetStreamMethodSupportMemo } from "@traycer-clients/shared/host-transport/stream-method-support-registry";
import { buildProxiedStreamFactories } from "../runtime/worker/epic-runtime-composition";

/** The status line the upgraded host serves; `laneStatusSnapshot` builds its frames. */
const STATUS_V13 = { major: 1, minor: 3 };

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
  it("drops a conversion failure when the converted task's epoch arrives", async () => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const handle = openStoreForTest({
      epicId: "epic-converted-later",
      userId: "owner",
      factories: lanes.factories,
      writeCommand: null,
    });
    onTestFinished(() => handle.dispose());
    const snapshotAt = (authorityEpoch: string) =>
      laneStatusSnapshot({
        authorityEpoch,
        permissionRole: "owner",
        deletion: { state: "unknown" },
        chatMigrationGeneration: null,
      });
    const status = lanes.statusCallbacks();
    status.onConnectionStatus("open", null, null, null);
    status.onSnapshot(snapshotAt("unconverted"), true);
    status.onTransition(
      {
        kind: "migrationFailed",
        authorityEpoch: "unconverted",
        hasBinaryPayload: false,
        reason: "TOO_LARGE",
      },
      true,
    );
    await handle.flush();
    expect(handle.store.getState().migration).toMatchObject({
      status: "error",
      failureCode: "TOO_LARGE",
    });

    status.onSnapshot(snapshotAt("converted"), true);
    await handle.flush();

    expect(handle.store.getState().migration.status).toBe("idle");
  });

  it.each([
    "live-failure",
    "snapshot-failure",
    "live-progress",
    "snapshot-progress",
  ] as const)(
    "keeps ERASURE on the Prepare screen and resumes with upload after %s",
    async (delivery) => {
      const retryMigration = vi.fn(() => Promise.resolve());
      const lanes = createLaneSessionDriver({
        unaries: { ...absentLaneUnaries(), retryMigration },
        onLanesOpened: null,
      });
      const handle = openStoreForTest({
        epicId: `epic-erasure-${delivery}`,
        userId: "owner",
        factories: lanes.factories,
        writeCommand: null,
      });
      onTestFinished(() => handle.dispose());
      const authorityEpoch = "migration-hold";
      const held = {
        phase: "prepare",
        chunksDone: 0,
        chunksTotal: 1,
        waitingFor: "removal",
      } as const;
      const initial =
        delivery === "snapshot-progress"
          ? held
          : ({ phase: "upload", chunksDone: 1, chunksTotal: 3 } as const);
      const status = lanes.statusCallbacks();
      status.onConnectionStatus("open", null, null, null);
      status.onSnapshot(
        {
          ...laneStatusSnapshot({
            authorityEpoch,
            permissionRole: null,
            deletion: { state: "unknown" },
            chatMigrationGeneration: null,
          }),
          migration:
            delivery === "snapshot-failure"
              ? { state: "failed", reason: "ERASURE" }
              : { state: "running", progress: initial },
        },
        true,
      );
      if (delivery === "live-progress")
        status.onTransition(
          {
            kind: "migrationProgress",
            authorityEpoch,
            hasBinaryPayload: false,
            ...held,
          },
          true,
        );
      if (delivery === "live-failure")
        status.onTransition(
          {
            kind: "migrationFailed",
            authorityEpoch,
            hasBinaryPayload: false,
            reason: "ERASURE",
          },
          true,
        );
      await handle.flush();
      expect(handle.store.getState().migration).toMatchObject({
        status: "running",
        phase: "prepare",
        waitingFor: "removal",
      });
      expect(handle.store.getState().migration.failureCode).toBeUndefined();
      handle.store.getState().retryMigration();
      expect(retryMigration).not.toHaveBeenCalled();

      status.onTransition(
        {
          kind: "migrationProgress",
          authorityEpoch,
          hasBinaryPayload: false,
          phase: "upload",
          chunksDone: 1,
          chunksTotal: 2,
        },
        true,
      );
      await handle.flush();
      expect(handle.store.getState().migration).toMatchObject({
        status: "running",
        phase: "upload",
        chunksDone: 1,
        chunksTotal: 2,
      });
      expect(handle.store.getState().migration.waitingFor).toBeUndefined();
      expect(retryMigration).not.toHaveBeenCalled();
    },
  );

  it("keeps migration Retry available while the known refusal still applies", async () => {
    let missingArtifact = false;
    const { handle, lanes } = openTask((name) =>
      missingArtifact && name === "artifact.subscribe"
        ? "unsupported"
        : "supported",
    );
    const task = laneTask({ permissionRole: "editor" });
    lanes.serve(task);
    const status = lanes.statusCallbacks();
    status.onSnapshot(
      {
        ...laneStatusSnapshot({
          authorityEpoch: task.authorityEpoch,
          permissionRole: task.permissionRole,
          deletion: LIVE_TASK,
          chatMigrationGeneration: null,
        }),
        migration: { state: "running", progress: null },
      },
      true,
    );
    await handle.flush();
    expect(handle.store.getState().migration.status).toBe("running");

    missingArtifact = true;
    status.onConnectionStatus("closed", INCOMPATIBLE_STATUS_CLOSE, null, null);
    await handle.flush();
    expect(handle.store.getState().migration.status).toBe("error");

    handle.store.getState().retryMigration();
    await handle.flush();
    expect(handle.store.getState().migration.status).toBe("error");
    const probe = lanes.statusCallbacks();
    expect(probe).not.toBe(status);
    probe.onConnectionStatus("open", null, null, null);
    await handle.flush();
    expect(handle.store.getState().migration.status).toBe("error");
    expect(handle.store.getState().snapshotFetchError?.code).toBe(
      "INCOMPATIBLE",
    );
  });

  it.each(["open", "reconnecting"] as const)(
    "retries a failed pre-open migration with records %s and no lead",
    async (recordsStatus) => {
      const retryMigration = vi.fn(() => Promise.resolve());
      const lanes = createLaneSessionDriver({
        unaries: { ...absentLaneUnaries(), retryMigration },
        onLanesOpened: null,
      });
      const handle = openStoreForTest({
        epicId: "epic-pre-open-migration-retry",
        userId: "owner",
        factories: lanes.factories,
        writeCommand: null,
      });
      onTestFinished(() => handle.dispose());
      const initialStatus = lanes.statusCallbacks();
      initialStatus.onConnectionStatus(
        "closed",
        INCOMPATIBLE_STATUS_CLOSE,
        null,
        null,
      );
      await handle.flush();
      handle.requestFreshSnapshot();
      await handle.flush();

      const status = lanes.statusCallbacks();
      const records = lanes.stateCallbacks();
      expect(status).not.toBe(initialStatus);
      status.onConnectionStatus("open", null, null, null);
      records.onConnectionStatus(recordsStatus, null, null, null);
      status.onSnapshot(
        {
          ...laneStatusSnapshot({
            authorityEpoch: "pre-open-migration",
            permissionRole: null,
            deletion: { state: "unknown" },
            chatMigrationGeneration: null,
          }),
          migration:
            recordsStatus === "open"
              ? { state: "running", progress: null }
              : { state: "failed", reason: "Upload failed" },
        },
        true,
      );
      if (recordsStatus === "open")
        status.onTransition(
          {
            kind: "migrationFailed",
            authorityEpoch: "pre-open-migration",
            hasBinaryPayload: false,
            reason: "Upload failed",
          },
          true,
        );
      await handle.flush();
      expect(handle.store.getState()).toMatchObject({
        migration: { status: "error" },
        controlTransportStatus: "open",
        recordsTransportStatus: recordsStatus,
        snapshotLoaded: false,
        permissionRole: null,
      });

      handle.store.getState().retryMigration();
      handle.store.getState().retryMigration();
      handle.requestFreshSnapshot();
      await handle.flush();

      expect(retryMigration).toHaveBeenCalledOnce();
      expect(lanes.statusCallbacks()).toBe(status);
      expect(lanes.stateCallbacks()).toBe(records);
      expect(handle.store.getState()).toMatchObject({
        migration: { status: "running" },
        snapshotLoaded: false,
        permissionRole: null,
      });
      await expect(
        handle.store.getState().enqueueWriteCommand({
          kind: "update-epic-title",
          title: "No authorization yet",
          updatedAt: 2000,
        }),
      ).resolves.toBeNull();
    },
  );

  it.each(["new endpoint", "same endpoint after upgrade"] as const)(
    "finds restored lane support on manual Retry with no live sockets (%s)",
    async (mode) => {
      vi.useFakeTimers();
      resetStreamMethodSupportMemo();
      onTestFinished(() => {
        resetStreamMethodSupportMemo();
        vi.useRealTimers();
      });
      const { factory, sockets } = makeStubSocketFactory();
      const urls: string[] = [];
      let endpoint = { ...mockLocalHostEntry, version: "1.0.0" };
      const client = makeStubSocketStreamClientAtEndpoint(
        {
          create(url, priority) {
            urls.push(url);
            return factory.create(url, priority);
          },
        },
        () => endpoint,
      );
      onTestFinished(() => client.close("task refusal test finished"));
      const factories = buildProxiedStreamFactories({
        streams: client,
        support: (method) => {
          switch (method) {
            case "epic.state.subscribe":
            case "epic.status.subscribe":
            case "artifact.subscribe":
              return client.getMethodSupport(method);
            default:
              return "unknown";
          }
        },
        subscribeSupport: (listener) => client.subscribeMethodSupport(listener),
        unaries: absentLaneUnaries(),
      });
      const handle = openStoreForTestAtHost(
        {
          epicId: "epic-local-required-lane-refusal",
          userId: "owner",
          factories,
          writeCommand: null,
        },
        endpoint.hostId,
      );
      onTestFinished(() => handle.dispose());

      const oldHandshake = (socket: StubStreamWebSocket) => {
        socket.fireOpen();
        socket.fireText({
          kind: "openAck",
          manifest: {
            "epic.status.subscribe": { major: 1, minor: 3 },
            "epic.state.subscribe": { major: 1, minor: 1 },
          },
        });
      };
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(1);
      oldHandshake(sockets[0]);
      await vi.advanceTimersByTimeAsync(1);
      const refusal = handle.store.getState().snapshotFetchError;
      expect(refusal?.code).toBe("INCOMPATIBLE");

      handle.requestFreshSnapshot();
      handle.requestFreshSnapshot();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(2);
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);
      oldHandshake(sockets[1]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets).toHaveLength(2);
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);

      endpoint = {
        ...endpoint,
        version: "1.4.0",
        websocketUrl:
          mode === "new endpoint"
            ? "ws://127.0.0.1:4321"
            : endpoint.websocketUrl,
      };
      if (mode === "new endpoint") {
        client.reconnectAll("host-endpoint-change", {
          probeFirst: false,
          wakeProbe: null,
        });
      } else {
        client.noteHostMayHaveRestarted("host-version-change");
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(2);
      expect(client.getMethodSupport("artifact.subscribe")).toBe(
        mode === "new endpoint" ? "unsupported" : "unknown",
      );

      handle.requestFreshSnapshot();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets).toHaveLength(3);
      expect(urls[2] === urls[0]).toBe(mode === "same endpoint after upgrade");
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);
      const task = laneTask({
        title: "Upgraded task",
        permissionRole: "editor",
      });
      completeHandshakeServing(sockets[2], "epic.status.subscribe", STATUS_V13);
      if (mode === "new endpoint") {
        sockets[2].fireText(
          laneStatusSnapshot({
            authorityEpoch: task.authorityEpoch,
            permissionRole: task.permissionRole,
            deletion: LIVE_TASK,
            chatMigrationGeneration: null,
          }),
        );
      }
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getMethodSupport("artifact.subscribe")).toBe("supported");
      const statusIndex = mode === "new endpoint" ? 3 : 2;
      expect(sockets).toHaveLength(statusIndex + 2);
      expect(handle.store.getState().permissionRole).toBeNull();
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);

      if (statusIndex === 3) {
        completeHandshakeServing(
          sockets[statusIndex],
          "epic.status.subscribe",
          STATUS_V13,
        );
      }
      const records = sockets[statusIndex + 1];
      completeHandshakeServing(records, "epic.state.subscribe", {
        major: 1,
        minor: 7,
      });
      sockets[statusIndex].fireText(
        laneStatusSnapshot({
          authorityEpoch: task.authorityEpoch,
          permissionRole: task.permissionRole,
          deletion: LIVE_TASK,
          chatMigrationGeneration: null,
        }),
      );
      records.fireText(
        laneStateSnapshot({
          authorityEpoch: task.authorityEpoch,
          basis: "cold",
          position: 1,
          title: task.title,
          artifactRecords: [],
          deletedArtifacts: [],
          commentThreads: [],
        }),
      );
      await vi.advanceTimersByTimeAsync(1);
      expect(handle.store.getState()).toMatchObject({
        snapshotLoaded: true,
        snapshotFetchError: null,
        permissionRole: "editor",
      });
    },
  );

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
      expect(() => lanes.statusCallbacks()).toThrow(
        "the status lane has not opened",
      );
      handle.requestFreshSnapshot();
      await handle.flush();
      expect(handle.store.getState().snapshotFetchError).toBe(refusal);
      expect(handle.store.getState().snapshotLoaded).toBe(false);
      expect(() => lanes.stateCallbacks()).toThrow(
        "the records lane has not opened",
      );
    },
  );
});
