import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { DEFAULT_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-transport/transport-config";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  FakePoolEndpoint,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { installRealPoolEndpointEnvironment } from "@/lib/registries/test-support/real-pool-endpoint-environment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
      >();
    return {
      ...actual,
      CLIENT_SERVED_STREAM_MAJORS: {
        ...actual.CLIENT_SERVED_STREAM_MAJORS,
        "epic.state.subscribe": [1, 2],
      },
      TASK_STATE_SELECTION_SUPPORTED: true,
    };
  },
);

const EPIC_ID = "task-state-readiness";
const TAB_ID = "tab-task-state-readiness";
const STATUS = "epic.status.subscribe";
const STATE = "epic.state.subscribe";
const BODY = "artifact.subscribe";
const INDEX = "epic.index.subscribe";

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  resetFakeDurableStreamTransports();
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.useRealTimers();
});

async function openTask(endpoint: FakePoolEndpoint) {
  const rig = installRealPoolEndpointEnvironment(endpoint, null);
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(TAB_ID, EPIC_ID, "");
  const controller = getEpicSessionController();
  await act(async () => {
    controller.attachSurface(EPIC_ID, TAB_ID);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(endpoint.sockets).toHaveLength(1);
  return {
    rig,
    snapshot: () => controller.readTabSnapshot(EPIC_ID, TAB_ID),
  };
}

describe("pool task readiness with task-selected records", () => {
  it.each([
    { name: "body", omitted: [BODY] },
    { name: "state and body", omitted: [STATE, BODY] },
  ])(
    "refuses a manifest missing $name even if status can answer",
    async ({ omitted }) => {
      const endpoint = new FakePoolEndpoint(
        "wss://pool-t8.test/task-state-common-lanes",
        {
          omittedStreamMethods: omitted,
          statusSnapshotsByBackend: {
            "pool-endpoint": poolStatusLaneSnapshot("whole-list"),
          },
          acknowledgeOpen: false,
        },
      );
      endpoint.observer = {
        onSubscribe: (socket, streamId, frame) => {
          if (frame.method === STATE) {
            socket.sendStreamFrame(
              streamId,
              poolStateLaneSnapshot("whole-list", "Task"),
              null,
            );
          }
        },
        onClientStreamFrame: () => {},
      };
      const { snapshot } = await openTask(endpoint);
      const [socket] = endpoint.sockets;
      expect(snapshot().presentation.kind).toBe("establishing");

      await act(async () => {
        socket.sendOpenAck();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(snapshot().presentation.kind).toBe("failed");
      expect(socket.subscriptions).toEqual([]);
      expect(snapshot().handle).toBeNull();
    },
  );

  it("fails a pending task on reconnect to a status-only backend", async () => {
    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/task-state-reconnect",
      {
        omittedStreamMethods: [],
        omittedStreamMethodsByBackend: { "status-only": [STATE, BODY] },
        statusSnapshotsByBackend: {
          "status-only": poolStatusLaneSnapshot("reconnected"),
        },
        acknowledgeOpen: false,
        backendForPhysicalDial: (index) =>
          index === 0 ? "complete" : "status-only",
      },
    );
    const { snapshot } = await openTask(endpoint);
    const [first] = endpoint.sockets;
    await act(async () => {
      first.sendOpenAck();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(first.subscriptions.map(({ method }) => method)).toEqual([STATUS]);

    await act(async () => {
      first.closeFromServer();
      await vi.advanceTimersByTimeAsync(DEFAULT_INITIAL_BACKOFF_MS);
    });
    expect(endpoint.sockets).toHaveLength(2);
    const second = endpoint.sockets[1];
    expect(second.backendId).toBe("status-only");
    expect(snapshot().presentation.kind).toBe("establishing");
    await act(async () => {
      second.sendOpenAck();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(snapshot().presentation.kind).toBe("failed");
    expect(second.clientClosedStreamIds).toEqual(
      second.subscriptions.map(({ streamId }) => streamId),
    );
    expect(snapshot().handle).toBeNull();
  });

  it.each([
    { name: "index", omitted: [INDEX], state: { major: 2, minor: 0 } },
    { name: "state@2", omitted: [], state: { major: 1, minor: 7 } },
  ])(
    "refuses the attested indexed pair when $name is missing",
    async ({ omitted, state }) => {
      const endpoint = new FakePoolEndpoint(
        "wss://pool-t8.test/task-state-selected-lanes",
        {
          omittedStreamMethods: omitted,
          acknowledgeOpen: true,
          streamVersionOverrides: {
            [STATUS]: { major: 1, minor: 4 },
            [STATE]: state,
          },
        },
      );
      const { rig, snapshot } = await openTask(endpoint);
      const [socket] = endpoint.sockets;
      expect(socket.subscriptions.map(({ method }) => method)).toEqual([
        STATUS,
      ]);
      expect(snapshot().presentation.kind).toBe("establishing");
      const [status] = socket.subscriptions;
      const [worker] = rig.workers;
      worker.setDelivery("queued");
      await act(async () => {
        socket.sendStreamFrame(
          status.streamId,
          {
            ...poolStatusLaneSnapshot("indexed"),
            artifactPair: "state2Index1",
          },
          null,
        );
        // The queued bridge yields to a zero-delay timer as it drains.
        await Promise.all([worker.flush(), vi.advanceTimersByTimeAsync(100)]);
      });
      expect(snapshot().presentation.kind).toBe("failed");
      expect(socket.subscriptions.map(({ method }) => method)).toEqual([
        STATUS,
      ]);
      expect(snapshot().handle).toBeNull();
    },
  );
});
