import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  deliverTestLegacyEpicSnapshot,
  installTestLegacyEpicStreamFactory,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  type ControlledTestEpicStream,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { abandonTaskOpen, selectRoute } from "@/lib/perf/task-open";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";

const EPIC_ID = "epic-task-open-controller";
const TAB_ID = "tab-task-open-controller";

function fatalClose(
  code: "INTERNAL_ERROR" | "INCOMPATIBLE",
): StreamCloseReason {
  return {
    kind: "fatalError",
    details: {
      code,
      reason: `The status stream reported ${code}`,
      incompatibleMethods: null,
      upgradeGuidance:
        code === "INCOMPATIBLE"
          ? { clientShouldUpgrade: false, hostShouldUpgrade: true }
          : null,
      retryable: code === "INTERNAL_ERROR",
    },
    signInVerdict: null,
  };
}

function taskOpenStages(warn: MockInstance): string[] {
  const stages: string[] = [];
  for (const [line] of warn.mock.calls) {
    if (typeof line !== "string" || !line.startsWith("[traycer-perf] "))
      continue;
    let value: unknown;
    try {
      value = JSON.parse(line.slice("[traycer-perf] ".length));
    } catch {
      continue;
    }
    if (
      value === null ||
      typeof value !== "object" ||
      !("name" in value) ||
      value.name !== "task.open" ||
      !("fields" in value) ||
      value.fields === null ||
      typeof value.fields !== "object" ||
      !("stage" in value.fields) ||
      typeof value.fields.stage !== "string"
    )
      continue;
    stages.push(value.fields.stage);
  }
  return stages;
}

describe("task-open session-controller signals", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let warn: MockInstance | undefined;
  let detachSurface: (() => void) | undefined;

  const stages = (): string[] => {
    if (!warn) throw new Error("expected the performance log spy");
    return taskOpenStages(warn);
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("traycer:perf:telemetry", "1");
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    abandonTaskOpen();
    detachSurface?.();
    detachSurface = undefined;
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    window.localStorage.clear();
    warn?.mockRestore();
    warn = undefined;
  });

  async function publishFirstSession() {
    const authority = mountTestSelectionAuthority({
      hosts: ["host-a", "host-b"].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      savedPick: "host-a",
      readyComputers: ["host-a", "host-b"],
      pool: "disabled",
    });
    const streams: ControlledTestEpicStream[] = [];
    installTestLegacyEpicStreamFactory(streams);
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    openTestEpicTab(TAB_ID, EPIC_ID, "Task open controller");
    selectRoute({ epicId: EPIC_ID, tabId: TAB_ID }, "link");
    detachSurface = controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => expect(streams).toHaveLength(1));
    const first = streams[0];
    act(() => deliverTestLegacyEpicSnapshot(first, "task-open-room-a"));
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const published = registry.peek(EPIC_ID);
    if (published === null)
      throw new Error("expected the first session handle");

    return { authority, streams, first, registry, published };
  }

  it("records the published host reconnect, ignores its stale refusal, and records loss on the replacement", async () => {
    const {
      authority,
      streams,
      first,
      registry,
      published: stale,
    } = await publishFirstSession();
    console.warn("unrelated controller diagnostic");
    expect(stages()).toContain("intent");
    act(() => {
      first.callbacks.onConnectionStatus("reconnecting", null, false, null);
    });
    expect(stale.store.getState().hostTransportStatus).toBe("reconnecting");
    expect(stages().filter((stage) => stage === "reconnect")).toHaveLength(1);

    await act(async () => {
      await authority.activate("host-b");
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    const replacementStream = streams[1];
    act(() =>
      deliverTestLegacyEpicSnapshot(replacementStream, "task-open-room-b"),
    );
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(stale));
    const published: OpenEpicStoreHandle | null = registry.peek(EPIC_ID);
    if (published === null) throw new Error("expected the replacement handle");

    act(() => stale.store.setState({ accessLost: true }));
    expect(stages()).not.toContain("refused");
    act(() => published.store.setState({ accessLost: true }));
    expect(stages().filter((stage) => stage === "refused")).toHaveLength(1);
  });

  it("classifies a published incompatible snapshot after an earlier transient failure", async () => {
    const { first: stream, published } = await publishFirstSession();
    act(() => {
      stream.callbacks.onConnectionStatus(
        "closed",
        fatalClose("INTERNAL_ERROR"),
        false,
        null,
      );
    });
    expect(published.store.getState().snapshotFetchError?.code).toBe(
      "INTERNAL_ERROR",
    );
    expect(stages().filter((stage) => stage === "task-failure")).toHaveLength(
      1,
    );

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, false, null);
      stream.callbacks.onConnectionStatus("open", null, false, null);
      stream.callbacks.onConnectionStatus(
        "closed",
        fatalClose("INCOMPATIBLE"),
        false,
        null,
      );
    });
    expect(published.store.getState().snapshotFetchError?.code).toBe(
      "INCOMPATIBLE",
    );
    expect(stages().filter((stage) => stage === "unsupported")).toHaveLength(1);
    expect(stages().filter((stage) => stage === "task-failure")).toHaveLength(
      1,
    );
  });
});
