import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  getEpicSessionController,
  installEpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { TaskAdmission } from "@/lib/registries/task-presentation";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";

const COMPUTER = "host-a";
const EPIC_ID = "epic-slow-pool-successor";
const TAB_ID = "tab-slow-pool-successor";

function grantPool(client: FakeStreamClient, attemptId: string) {
  const session = client.sessions[0];
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  const binding = { attemptId, viewId: "task-view" };
  session.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding,
      subscriberId: "task-state",
      readId: null,
      preview: null,
    },
    null,
  );
  session.emit(
    {
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: { kind: "cloud" },
      environmentId: null,
    },
    null,
  );
}

async function openSeededTask(hostId: string, title: string) {
  const authority = mountTestSelectionAuthority(
    hostId === POOL_HOST_ID
      ? { hosts: [] }
      : {
          hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
          savedPick: hostId,
          readyComputers: [hostId],
        },
  );
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  openTestEpicTab(TAB_ID, EPIC_ID, title);
  controller.attachSurface(EPIC_ID, TAB_ID);
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const outgoing = spy.sessions.at(0);
  seedLanes(outgoing, "outgoing-epoch", title);
  await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
  const outgoingHandle = registry.peek(EPIC_ID);
  assertTestFixture(outgoingHandle, "expected outgoing session handle");
  return { authority, controller, registry, spy, outgoing, outgoingHandle };
}

describe("pool successor records after the establishment deadline", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("gives the replacement of a held pool worker its own admission and transport on Retry", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const clients: FakeStreamClient[] = [];
    installEpicSessionControllerEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      taskAdmission: TaskAdmission,
      openTransport: () => {
        const client = new FakeStreamClient(true);
        clients.push(client);
        const close = () => client.close();
        return { wsStreamClient: client, close, closeWithReason: close };
      },
    });
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    openTestEpicTab(TAB_ID, EPIC_ID, "Bound pool");
    const detach = controller.attachSurface(EPIC_ID, TAB_ID);
    try {
      expect(clients).toHaveLength(1);
      grantPool(clients[0], "first");
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      seedLanes(spy.sessions[0], "initial", "Bound pool");
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const held = registry.peek(EPIC_ID);
      controller.retry(EPIC_ID);
      expect(clients[0].sessions[0].closed).toBe(true);
      expect(clients).toHaveLength(2);
      expect(clients[1].subscribes[0].method).toBe("epic.openView");
      expect(spy.sessions).toHaveLength(1);
      grantPool(clients[1], "replacement");
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      expect(registry.peek(EPIC_ID)).toBe(held);
      seedLanes(spy.sessions[1], "retry", "Bound pool");
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(held));
      expect(registry.peek(EPIC_ID)?.hostId).toBe(POOL_HOST_ID);
      expect(clients).toHaveLength(2);
    } finally {
      detach();
    }
  });

  it("keeps a writable status-admitted candidate alive past deadline and installs it when records arrive", async () => {
    const { authority, controller, registry, spy, outgoingHandle } =
      await openSeededTask(COMPUTER, "Slow pool task");

    act(() => {
      authority.goCold(COMPUTER);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const candidate = spy.sessions.at(1);
    assertPoolTaskLanes(candidate, "expected pool candidate lanes");
    act(() => {
      candidate.status.onConnectionStatus("open", null, null, null);
      candidate.state.onConnectionStatus("open", null, null, null);
      candidate.status.onSnapshot(poolStatusLaneSnapshot("pool-epoch"), true);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1);
    });
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(spy.sessions).toHaveLength(3);
    expect(
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
    ).toMatchObject({
      kind: "failed",
      successorPending: true,
      targetHostId: POOL_HOST_ID,
    });

    act(() =>
      candidate.state.onSnapshot(
        poolStateLaneSnapshot("pool-epoch", "Slow pool task"),
      ),
    );
    await waitFor(() =>
      expect(registry.peek(EPIC_ID)).not.toBe(outgoingHandle),
    );
    expect(registry.peek(EPIC_ID)?.hostId).toBe(POOL_HOST_ID);
    expect(spy.sessions).toHaveLength(3);
  });

  it("reopens a retry slot after repeated losses and lets manual Retry fill it immediately", async () => {
    const { authority, controller, spy } = await openSeededTask(
      COMPUTER,
      "Pool retry slot",
    );
    act(() => {
      authority.goCold(COMPUTER);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(spy.sessions).toHaveLength(3);
    const first = spy.sessions.at(1);
    const second = spy.sessions.at(2);
    assertPoolTaskLanes(first, "expected first candidate");
    assertPoolTaskLanes(second, "expected concurrent candidate");
    const presentation = () =>
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation;
    expect(presentation()).toMatchObject({ retryAtCapacity: true });
    const closeBoth = (session: typeof first) => {
      session.status.onConnectionStatus(
        "closed",
        { kind: "caller" },
        null,
        null,
      );
      session.state.onConnectionStatus(
        "closed",
        { kind: "caller" },
        null,
        null,
      );
    };
    act(() => closeBoth(first));
    await waitFor(() => expect(spy.sessions).toHaveLength(4));
    act(() => closeBoth(second));
    expect(spy.sessions).toHaveLength(4);
    expect(presentation()).toMatchObject({
      successorPending: true,
      retryAtCapacity: false,
    });
    act(() => controller.retry(EPIC_ID));
    expect(spy.sessions).toHaveLength(5);
    expect(presentation()).toMatchObject({ retryAtCapacity: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(spy.sessions).toHaveLength(5);
  });

  it("stops automatic retries after a terminal refusal before status admission", async () => {
    const { authority, controller, spy } = await openSeededTask(
      COMPUTER,
      "Refused pool task",
    );
    act(() => {
      authority.goCold(COMPUTER);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const refused = spy.sessions.at(1);
    assertPoolTaskLanes(refused, "expected refused pool candidate lanes");
    act(() =>
      refused.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_NOT_FOUND",
            reason: "Pool task unavailable",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 5_000);
    });
    expect(spy.sessions).toHaveLength(2);
    const presentation = controller.readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).presentation;
    expect(presentation).toMatchObject({
      kind: "failed",
      targetHostId: POOL_HOST_ID,
    });
    expect(presentation).not.toMatchObject({ successorPending: true });
  });

  it("caps silent pool attempts at two and installs the first even after a long wait", async () => {
    const { registry, spy, outgoing, outgoingHandle } = await openSeededTask(
      POOL_HOST_ID,
      "Silent pool task",
    );
    assertPoolTaskLanes(outgoing, "expected outgoing pool lanes");
    act(() =>
      outgoing.status.onSnapshot(
        poolStatusLaneSnapshot("pool-deploy-epoch"),
        true,
      ),
    );
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const first = spy.sessions.at(1);
    assertPoolTaskLanes(first, "expected first pool candidate lanes");
    act(() => {
      first.status.onConnectionStatus("open", null, null, null);
      first.state.onConnectionStatus("open", null, null, null);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);

    const second = spy.sessions.at(2);
    assertPoolTaskLanes(second, "expected second pool candidate lanes");
    act(() => {
      second.status.onConnectionStatus("open", null, null, null);
      second.state.onConnectionStatus("open", null, null, null);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(spy.sessions).toHaveLength(3);
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(spy.sessions).toHaveLength(3);
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    act(() =>
      second.status.onSnapshot(poolStatusLaneSnapshot("other-epoch"), true),
    );
    seedLanes(first, "pool-deploy-epoch", "Original attempt won");
    await waitFor(() =>
      expect(registry.peek(EPIC_ID)?.store.getState().snapshotLoaded).toBe(
        true,
      ),
    );
    expect(registry.peek(EPIC_ID)).not.toBe(outgoingHandle);
    expect(spy.sessions).toHaveLength(3);
  });
});
