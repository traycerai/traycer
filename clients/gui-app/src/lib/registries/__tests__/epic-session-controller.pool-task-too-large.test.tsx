/**
 * A pool task ended by a refusal no retry clears says why only when the pool
 * says no instance can hold it. The controller, the registry and the lane
 * runtime are the real ones; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  openPoolTab,
  seedLanes,
} from "@/lib/registries/test-support/pool-task-tab-fixture";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-pool-task-too-large";
const TAB_ID = "tab-pool-task-too-large";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
const EPOCH = "too-large-epoch-1";

vi.mock("sonner", () => ({ toast: { info: vi.fn() } }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => string | null;
  }) =>
    options.select({
      location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}` },
    }),
}));

describe("a pool task the pool ends for memory", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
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
    vi.restoreAllMocks();
  });

  it("shows the too-large card when only the status lane says so before the records lane reports", async () => {
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the pool lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_OVER_CAPACITY",
            reason: "The pool cannot open this task",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      );
    });

    await waitFor(() =>
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
      ).toMatchObject({ kind: "failed", unserved: "too-large" }),
    );
  });

  it("keeps the too-large cause when the records lane then says the task is not in the cloud", async () => {
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the pool lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
    });

    act(() => {
      session.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_OVER_CAPACITY",
            reason: "The pool cannot open this task",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      );
      session.state.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_NOT_FOUND",
            reason: "The task is not in the cloud yet",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
            taskUnavailable: "not-in-cloud",
          },
          signInVerdict: null,
        },
        null,
        null,
      );
    });

    await waitFor(() =>
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
      ).toMatchObject({ kind: "failed", unserved: "too-large" }),
    );
  });

  it.each([
    {
      name: "a refusal no instance can hold",
      code: "EPIC_OVER_CAPACITY",
      retryable: false,
      status: "unserved",
      unserved: "too-large",
    },
    {
      name: "a refusal another task's memory caused, which redials",
      code: "EPIC_OVER_CAPACITY",
      retryable: true,
      status: "status-ready",
      unserved: null,
    },
    {
      name: "a capacity refusal that leaves retryable out",
      code: "EPIC_OVER_CAPACITY",
      retryable: undefined,
      status: "failed",
      unserved: null,
    },
    {
      name: "a task the pool does not find",
      code: "EPIC_NOT_FOUND",
      retryable: false,
      status: "refused",
      unserved: null,
    },
    {
      name: "any other refusal no retry clears",
      code: "POOL_TASK_UNAVAILABLE",
      retryable: false,
      status: "failed",
      unserved: null,
    },
  ] as const)(
    "reports $name as status $status and cause $unserved",
    async ({ code, retryable, status, unserved }) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const session = spy.sessions.at(0);
      seedLanes(session, EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const handle = registry.peek(EPIC_ID);
      assertTestFixture(handle, "expected the mounted pool handle");
      assertPoolTaskLanes(session, "expected the pool lanes");

      act(() => {
        session.status.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            details: {
              code,
              reason: "The pool cannot open this task",
              incompatibleMethods: null,
              upgradeGuidance: null,
              ...(retryable === undefined ? {} : { retryable }),
            },
            signInVerdict: null,
          },
          null,
          null,
        );
      });

      await waitFor(() =>
        expect(handle.store.getState().poolTaskStatus).toBe(status),
      );
      expect(handle.store.getState().poolTaskUnserved).toBe(unserved);
      if (unserved === "too-large")
        await waitFor(() =>
          expect(
            controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
          ).toMatchObject({ kind: "failed", unserved: "too-large" }),
        );
    },
  );
});
