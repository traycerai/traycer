import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  defaultScheduler,
  notifyManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isWaitingForTaskRetry } from "@/lib/epics/open-task-read-backoff";
import { recordPublications } from "@/lib/test-support/held-query-reads";

/**
 * The two presentation hooks over ONE real QueryClient.
 *
 * The pin controls (`useEpicTaskPinnedStates` +
 * `useRetryUnansweredTaskPinReading`) and the task list
 * (`useHostTaskListRead`) read the same per-task presentation queries, so what
 * one observer settles is what the other sees. Nothing here reaches into
 * query internals: the fake is the host client (the transport), everything
 * above it is real - `useQueries` + `combine`, the structural-sharing merge,
 * the dispatch gates - and every assertion is on what the two hooks return or
 * on what the host was asked.
 *
 * No local-homed epics are registered, so `useLocalHomedOpenTaskRows` and
 * `overlayLocalHomedPinnedStates` run over an empty population and are inert:
 * this drives the CLOUD arm alone.
 */

const HOST_ID = "host-1";
const USER_ID = "user-1";
const WRITE_HOST_ID = "host-2";

interface GetTaskContextsParams {
  readonly taskIds: ReadonlyArray<string>;
}

const transport = vi.hoisted(() => {
  const state: {
    dispatched: Array<{ taskIds: ReadonlyArray<string> }>;
    /** The request-context user the host client reports. */
    contextUserId: string | null;
    /** Route the list and pin views through separate requesters in one case. */
    useRequesterProxies: boolean;
    /** The named computer that actually handled each pin write. */
    writeTargets: string[];
    /** Methods sent through the mock host's real requester boundary. */
    requestMethods: string[];
  } = {
    dispatched: [],
    contextUserId: "user-1",
    useRequesterProxies: false,
    writeTargets: [],
    requestMethods: [],
  };
  return state;
});

/** What the host currently says about a task. A task not named is left out. */
type Reading = { readonly pinned: boolean } | "unknown" | "denied" | "gone";
const world: Partial<Record<string, Reading>> = {};
/** Tasks the host marks local-homed in its answers. */
const homed = new Set<string>();

function listTaskLight(epicId: string, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: epicId,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned,
  };
}

function response(
  entries: Readonly<Record<string, Reading>>,
): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const [epicId, value] of Object.entries(entries)) {
    if (value === "unknown") {
      tasks[epicId] = { status: "unknown", reason: "transport" };
    } else if (value === "denied") {
      tasks[epicId] = { status: "unknown", reason: "denied" };
    } else if (value === "gone") {
      tasks[epicId] = { status: "confirmed-absent" };
    } else {
      tasks[epicId] = {
        status: "found",
        task: listTaskLight(epicId, value.pinned),
      };
    }
  }
  return { tasks, localHomedTaskIds: undefined };
}

/** The host's answer for `taskIds` from the world as it is when asked. */
function answerAbout(
  taskIds: ReadonlyArray<string>,
): Promise<GetTaskContextsResponse> {
  const entries: Record<string, Reading> = {};
  for (const id of taskIds) {
    const reading = world[id];
    if (reading !== undefined) entries[id] = reading;
  }
  const answer = response(entries);
  return Promise.resolve(
    homed.size === 0
      ? answer
      : { ...answer, localHomedTaskIds: taskIds.filter((id) => homed.has(id)) },
  );
}

interface SetPinnedWire {
  readonly epicId: string;
  readonly pinned: boolean;
}

/** `epic.setPinned` answers at once, unless a case holds it to settle by hand. */
const pinWrite: {
  hold: boolean;
  settle: {
    commit: () => void;
    refuse: () => void;
  } | null;
} = { hold: false, settle: null };

function resolveMockHostById(hostId: string) {
  if (hostId === HOST_ID || hostId === WRITE_HOST_ID)
    return { ...mockLocalHostEntry, hostId };
  if (hostId === POOL_HOST_ID)
    return { ...mockLocalHostEntry, hostId, kind: "pool" as const };
  return null;
}

const mockClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: (): string | null => transport.contextUserId,
  resolveHostById: resolveMockHostById,
  request: (
    method: string,
    params: unknown,
  ): Promise<{ readonly pinned: boolean }> => {
    transport.requestMethods.push(method);
    const { pinned } = params as SetPinnedWire;
    if (!pinWrite.hold) return Promise.resolve({ pinned });
    return new Promise((resolve, reject) => {
      pinWrite.settle = {
        commit: () => resolve({ pinned }),
        refuse: () => reject(new Error("epic.setPinned rejected")),
      };
    });
  },
  requestWithSignal: (
    _method: string,
    params: unknown,
    _signal: AbortSignal | undefined,
  ): Promise<GetTaskContextsResponse> => {
    const { taskIds } = params as GetTaskContextsParams;
    transport.dispatched.push({ taskIds });
    return answerAbout(taskIds);
  },
};

/** Distinct routing facades over one host client and authority registry. */
const sharedAuthorityRegistry = Object.freeze({});
function requesterProxy() {
  return {
    getActiveHostId: () => mockClient.getActiveHostId(),
    getRequestContextUserId: () => mockClient.getRequestContextUserId(),
    getAuthorityRegistry: () => sharedAuthorityRegistry,
    request: (...args: Parameters<typeof mockClient.request>) =>
      mockClient.request(...args),
    requestWithSignal: (
      ...args: Parameters<typeof mockClient.requestWithSignal>
    ) => mockClient.requestWithSignal(...args),
  };
}
const listRequester = requesterProxy();
const pinRequester = requesterProxy();
const writeComputerRequester = {
  ...mockClient,
  getActiveHostId: () => WRITE_HOST_ID,
  request: (method: string, params: unknown) => {
    transport.writeTargets.push(WRITE_HOST_ID);
    return mockClient.request(method, params);
  },
};
const poolWriterRequester = {
  ...mockClient,
  getActiveHostId: () => POOL_HOST_ID,
  request: (method: string, params: unknown) => {
    transport.writeTargets.push(POOL_HOST_ID);
    return mockClient.request(method, params);
  },
};
const stableHostClient = {
  ...mockClient,
  getAuthorityRegistry: () => sharedAuthorityRegistry,
  createRequesterForHostId: (hostId: string | null) => {
    if (hostId === POOL_HOST_ID) return poolWriterRequester;
    if (hostId === WRITE_HOST_ID) return writeComputerRequester;
    if (hostId !== HOST_ID) return null;
    if (transport.useRequesterProxies) return listRequester;
    return mockClient;
  },
};
const mockBinding = { hostId: HOST_ID, hostClient: stableHostClient };

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () =>
    transport.useRequesterProxies ? listRequester : mockClient,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useHostClient: () =>
      transport.useRequesterProxies ? pinRequester : mockClient,
    useOptionalHostClient: () => mockClient,
    useHostBinding: () => mockBinding,
  };
});

import {
  useEpicTaskPinnedStates,
  useRetryUnansweredTaskPinReading,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useEpicSetPinned } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { hostTaskReadsOf } from "@/lib/epics/host-task-reads";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  recheckTaskContextAnswers,
  removeDeletedEpicsFromCloudTaskCaches,
  updateEpicTitleInCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Both presentation hooks over one QueryClient, as the window mounts them. */
function renderShared(
  initialIds: ReadonlyArray<string>,
  queryClient: QueryClient,
) {
  const view = renderHook(
    (ids: ReadonlyArray<string>) => {
      const userId = useAuthStore((state) => state.contextMetadata?.userId);
      return {
        pins: useEpicTaskPinnedStates(ids),
        retry: useRetryUnansweredTaskPinReading(ids),
        list: useHostTaskListRead(HOST_ID, ids, userId ?? null),
      };
    },
    { initialProps: initialIds, wrapper: makeWrapper(queryClient) },
  );
  return { ...view, queryClient };
}

/** The ids each request named, sorted so a request's order does not matter. */
function asked(): string[][] {
  return transport.dispatched.map(({ taskIds }) => [...taskIds].sort());
}

function signIn(userId: string): void {
  transport.contextUserId = userId;
  useAuthStore
    .getState()
    .setSignedIn({ ...PROFILE, userId }, { ...CONTEXT, userId }, []);
}

/** Asks the host again about one task, as a pin, rename or home change does. */
function askAgain(queryClient: QueryClient, taskId: string): void {
  act(() => {
    void queryClient.invalidateQueries({
      queryKey: openTaskContextReadKey(HOST_ID, USER_ID, taskId),
    });
  });
}

/** Resolves when one task's real QueryClient entry publishes the requested answer. */
function observeTaskAnswer(
  queryClient: QueryClient,
  taskId: string,
  status: GetTaskContextsResponse["tasks"][string]["status"],
): Promise<void> {
  const key = openTaskContextReadKey(HOST_ID, USER_ID, taskId);
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    const check = (): void => {
      const state = queryClient.getQueryState(key);
      const answer = queryClient.getQueryData<GetTaskContextsResponse>(key);
      if (
        state?.status === "success" &&
        state.fetchStatus === "idle" &&
        answer?.tasks[taskId]?.status === status
      ) {
        unsubscribe();
        resolve();
      }
    };
    unsubscribe = queryClient.getQueryCache().subscribe(check);
    check();
  });
}

beforeEach(() => {
  transport.dispatched.length = 0;
  transport.contextUserId = USER_ID;
  transport.useRequesterProxies = false;
  transport.writeTargets.length = 0;
  transport.requestMethods.length = 0;
  pinWrite.hold = false;
  pinWrite.settle = null;
  useTaskLossRegister.setState({ byUserId: {} });
  useCloudEpicTasksPagesStore.setState({
    pagesByIdentity: {},
    generationByIdentity: {},
    deletedEpicIdsByScope: {},
  });
  homed.clear();
  for (const id of Object.keys(world)) Reflect.deleteProperty(world, id);
  resetNegotiatedManifests();
});

afterEach(() => {
  cleanup();
  useTaskLossRegister.setState({ byUserId: {} });
  useCloudEpicTasksPagesStore.setState({
    pagesByIdentity: {},
    generationByIdentity: {},
    deletedEpicIdsByScope: {},
  });
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

describe("the pin controls and the task list over one QueryClient and overlapping tasks", () => {
  it("withdraws a local pin on a scoped denial and keeps later confirmed absence unhomed", async () => {
    vi.useFakeTimers();
    notifyManager.setScheduler(queueMicrotask);
    try {
      signIn(USER_ID);
      world["epic-a"] = { pinned: true };
      homed.add("epic-a");
      const queryClient = newQueryClient();
      const initiallyFound = observeTaskAnswer(queryClient, "epic-a", "found");
      const view = renderShared(["epic-a"], queryClient);
      await act(async () => {
        await initiallyFound;
      });
      await elapse(0);
      expect(view.result.current.pins.get("epic-a")).toMatchObject({
        pinned: true,
        home: "local",
        pinnedKnown: true,
      });
      expect(view.result.current.list?.localHomedTaskIds).toEqual(["epic-a"]);

      const answers: GetTaskContextsResponse[] = [
        {
          ...response({ "epic-a": "denied" }),
          localHomedTaskIds: [],
        },
        {
          ...response({ "epic-a": "gone" }),
          localHomedTaskIds: [],
        },
      ];
      const requestSpy = vi
        .spyOn(mockClient, "requestWithSignal")
        .mockImplementation((_method, params) => {
          const { taskIds } = params as GetTaskContextsParams;
          transport.dispatched.push({ taskIds });
          const answer = answers.shift();
          return answer === undefined
            ? Promise.reject(new Error("unexpected task-context read"))
            : Promise.resolve(answer);
        });
      try {
        const denied = observeTaskAnswer(queryClient, "epic-a", "unknown");
        recheckTaskContextAnswers(
          queryClient,
          { hostId: HOST_ID, userId: USER_ID },
          ["epic-a"],
        );
        await act(async () => {
          await denied;
        });
        await elapse(0);
        expect(view.result.current.list?.tasks["epic-a"]).toEqual({
          status: "unknown",
          reason: "denied",
        });
        expect(view.result.current.list?.localHomedTaskIds).toEqual([]);
        expect(view.result.current.pins.get("epic-a")).toEqual({
          pinned: false,
          home: undefined,
          hostId: null,
          pinnedKnown: false,
        });

        const absent = observeTaskAnswer(
          queryClient,
          "epic-a",
          "confirmed-absent",
        );
        askAgain(queryClient, "epic-a");
        await act(async () => {
          await absent;
        });
        await elapse(0);
        expect(view.result.current.list?.tasks["epic-a"]).toEqual({
          status: "confirmed-absent",
        });
        expect(view.result.current.list?.localHomedTaskIds).toEqual([]);
        expect(view.result.current.pins.get("epic-a")).toEqual({
          pinned: false,
          home: undefined,
          hostId: null,
          pinnedKnown: false,
        });
        expect(asked()).toEqual([["epic-a"], ["epic-a"], ["epic-a"]]);
      } finally {
        requestSpy.mockRestore();
      }
    } finally {
      cleanup();
      notifyManager.setScheduler(defaultScheduler);
      vi.useRealTimers();
    }
  });

  it("asks once for both hooks, and afterwards only for a task that was added", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, rerender } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );

    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(Object.keys(result.current.list?.tasks ?? {}).sort()).toEqual([
        "epic-a",
        "epic-b",
      ]);
    });
    // Two observers per task, one question.
    expect(asked()).toEqual([["epic-a", "epic-b"]]);

    world["epic-c"] = { pinned: true };
    rerender(["epic-a", "epic-b", "epic-c"]);

    await waitFor(() => {
      expect(result.current.pins.get("epic-c")?.pinned).toBe(true);
      expect(result.current.list?.tasks["epic-c"]?.status).toBe("found");
    });
    // Only the added task was asked, and the answered ones were left alone.
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-c"]]);
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(result.current.pins.get("epic-b")?.pinned).toBe(false);
  });

  it("coalesces list-first and pin reads routed through distinct proxies for one authority", async () => {
    vi.useFakeTimers();
    notifyManager.setScheduler(queueMicrotask);
    try {
      signIn(USER_ID);
      world["epic-a"] = { pinned: true };
      world["epic-b"] = { pinned: false };
      transport.useRequesterProxies = true;
      const queryClient = newQueryClient();
      expect(listRequester).not.toBe(pinRequester);
      expect(listRequester.getAuthorityRegistry()).toBe(
        pinRequester.getAuthorityRegistry(),
      );

      let unsubscribe = (): void => undefined;
      const bothReadsSettled = new Promise<void>((resolve) => {
        const check = (): void => {
          const stateA = queryClient.getQueryState(
            openTaskContextReadKey(HOST_ID, USER_ID, "epic-a"),
          );
          const stateB = queryClient.getQueryState(
            openTaskContextReadKey(HOST_ID, USER_ID, "epic-b"),
          );
          if (
            stateA?.status === "success" &&
            stateA.fetchStatus === "idle" &&
            stateB?.status === "success" &&
            stateB.fetchStatus === "idle"
          ) {
            unsubscribe();
            resolve();
          }
        };
        unsubscribe = queryClient.getQueryCache().subscribe(check);
        check();
      });

      // The list resolves its named host requester; the pin view uses the
      // ambient requester. Both facades share the stable authority registry.
      const list = renderHook(
        () => useHostTaskListRead(HOST_ID, ["epic-a"], USER_ID),
        { wrapper: makeWrapper(queryClient) },
      );
      const pins = renderHook(
        () => useEpicTaskPinnedStates(["epic-a", "epic-b"]),
        {
          wrapper: makeWrapper(queryClient),
        },
      );
      await bothReadsSettled;
      await elapse(0);

      expect(asked()).toEqual([["epic-a", "epic-b"]]);
      expect(list.result.current?.tasks["epic-a"]?.status).toBe("found");
      expect(pins.result.current.get("epic-a")).toMatchObject({
        pinned: true,
        pinnedKnown: true,
      });
      expect(pins.result.current.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
    } finally {
      cleanup();
      notifyManager.setScheduler(defaultScheduler);
      vi.useRealTimers();
    }
  });

  it.each(["incomplete", "wrong embedded id"] as const)(
    "does not treat a %s found row for A as A when B has a valid row",
    async (malformation) => {
      vi.useFakeTimers();
      notifyManager.setScheduler(queueMicrotask);
      try {
        signIn(USER_ID);
        let malformedTask: ListTaskLight;
        if (malformation === "incomplete") {
          malformedTask = {};
        } else {
          malformedTask = listTaskLight("epic-b", true);
        }
        const answer: GetTaskContextsResponse = {
          tasks: {
            "epic-a": { status: "found", task: malformedTask },
            "epic-b": {
              status: "found",
              task: listTaskLight("epic-b", true),
            },
          },
          localHomedTaskIds: ["epic-a", "epic-b"],
        };
        const requestSpy = vi
          .spyOn(mockClient, "requestWithSignal")
          .mockImplementation((_method, params) => {
            const { taskIds } = params as GetTaskContextsParams;
            transport.dispatched.push({ taskIds });
            return Promise.resolve(answer);
          });
        try {
          const queryClient = newQueryClient();
          const answeredB = observeTaskAnswer(queryClient, "epic-b", "found");
          const keyA = openTaskContextReadKey(HOST_ID, USER_ID, "epic-a");
          let unsubscribeA = (): void => undefined;
          const settledA = new Promise<void>((resolve) => {
            const check = (): void => {
              const state = queryClient.getQueryState(keyA);
              if (state?.status === "success" && state.fetchStatus === "idle") {
                unsubscribeA();
                resolve();
              }
            };
            unsubscribeA = queryClient.getQueryCache().subscribe(check);
            check();
          });
          const view = renderShared(["epic-a", "epic-b"], queryClient);
          await act(async () => {
            await Promise.all([settledA, answeredB]);
          });
          await elapse(0);

          expect(asked()).toEqual([["epic-a", "epic-b"]]);
          expect(view.result.current.list?.tasks["epic-a"]).toBeUndefined();
          const reads = hostTaskReadsOf(view.result.current.list);
          expect(reads["epic-a"]).toBeUndefined();
          expect(reads["epic-b"]?.row?.epic?.light?.id).toBe("epic-b");
          expect(reads["epic-b"]?.local).toBe(true);
          expect(view.result.current.pins.get("epic-a")).toEqual({
            pinned: false,
            home: undefined,
            hostId: null,
            pinnedKnown: false,
          });
          expect(view.result.current.pins.get("epic-b")).toEqual({
            pinned: true,
            home: "local",
            hostId: null,
            pinnedKnown: true,
          });
        } finally {
          requestSpy.mockRestore();
        }
      } finally {
        cleanup();
        notifyManager.setScheduler(defaultScheduler);
        vi.useRealTimers();
      }
    },
  );

  it("asks nothing when the same tasks come back reordered or fewer", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, rerender, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(result.current.list?.tasks["epic-b"]?.status).toBe("found");
    });
    const before = asked();

    rerender(["epic-b", "epic-a"]);

    // Nothing started: a refetch would be in flight at once.
    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toEqual(before);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });

    rerender(["epic-b"]);

    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toEqual(before);
    expect(Object.keys(result.current.list?.tasks ?? {})).toEqual(["epic-b"]);
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
  });

  it("keeps the pin controls on the prior pin through a transient unknown, while the list gets the raw latest answer", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");
    });

    // The host cannot decide epic-a this time.
    world["epic-a"] = "unknown";
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "transport",
      });
    });
    // The pin control still shows what was read, and epic-b is untouched.
    expect(result.current.pins.get("epic-a")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    expect(result.current.list?.tasks["epic-b"]?.status).toBe("found");
    // Only the one task was asked again.
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-a"]]);

    // A later real answer replaces the retained reading.
    world["epic-a"] = { pinned: false };
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");
      expect(result.current.pins.get("epic-a")?.pinned).toBe(false);
    });
    expect(result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
  });

  it("withdraws the pin when the host says the account may no longer see the task", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    const { result, queryClient } = renderShared(["epic-a"], newQueryClient());
    await waitFor(() => {
      expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    });

    world["epic-a"] = "denied";
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "denied",
      });
    });
    // A denial is an answer, not a transient failure: no stale Pin control.
    expect(result.current.pins.get("epic-a")).toEqual({
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: false,
    });
  });

  it("re-asks only the task a menu retry names, leaving the answered one alone", async () => {
    signIn(USER_ID);
    // The host answers epic-a and leaves epic-b undecided.
    world["epic-a"] = { pinned: true };
    const { result, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
      // Settled without an answer: the unanswered filler, not absence.
      expect(result.current.pins.get("epic-b")).toEqual({
        pinned: false,
        home: undefined,
        hostId: null,
        pinnedKnown: false,
      });
    });
    expect(asked()).toEqual([["epic-a", "epic-b"]]);

    // Now the host knows it. The menu opens for epic-b only.
    world["epic-b"] = { pinned: true };
    act(() => {
      result.current.retry("epic-b");
    });

    await waitFor(() => {
      expect(result.current.pins.get("epic-b")).toEqual({
        pinned: true,
        home: undefined,
        hostId: null,
        pinnedKnown: true,
      });
    });
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-b"]]);
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);

    // Answered now, so another menu open asks nothing.
    act(() => {
      result.current.retry("epic-b");
      result.current.retry("epic-a");
    });
    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toHaveLength(2);
  });
});

describe("useEpicTaskPinnedStates while a changed task list is being asked", () => {
  /** Holds every `epic.getTaskContexts` request until the case answers it. */
  function holdRequests(): Array<(value: GetTaskContextsResponse) => void> {
    const held: Array<(value: GetTaskContextsResponse) => void> = [];
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        transport.dispatched.push({
          taskIds: (params as GetTaskContextsParams).taskIds,
        });
        return new Promise<GetTaskContextsResponse>((resolve) => {
          held.push(resolve);
        });
      },
    );
    return held;
  }

  async function renderAnswered() {
    signIn(USER_ID);
    const held = holdRequests();
    const view = renderShared(["epic-a", "epic-b"], newQueryClient());
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => {
      held[0]?.({
        ...response({
          "epic-a": { pinned: true },
          "epic-b": { pinned: false },
        }),
        localHomedTaskIds: ["epic-a", "epic-b"],
      });
    });
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
    });
    return { ...view, held };
  }

  it("keeps the open tasks' readings until the new task answers, and asks only about it", async () => {
    const { result, rerender, held } = await renderAnswered();

    rerender(["epic-a", "epic-b", "epic-c"]);

    await waitFor(() => expect(held).toHaveLength(2));
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-c"]]);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-c")).toBeUndefined();

    act(() => {
      held[1]?.(response({ "epic-c": { pinned: true } }));
    });
    await waitFor(() => {
      expect(result.current.pins.get("epic-c")?.pinned).toBe(true);
    });
    // The answered tasks were not asked again, so their readings stand.
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(result.current.pins.get("epic-b")?.pinned).toBe(false);
  });

  it("leaves a newly opened task absent while the host cannot run the batch", async () => {
    const { result, rerender, held } = await renderAnswered();
    // No request context, as mid-reconnect: the new task's read is disabled.
    vi.spyOn(mockClient, "getRequestContextUserId").mockReturnValue(null);

    rerender(["epic-a", "epic-b", "epic-c"]);

    expect(held).toHaveLength(1);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    // Nobody was asked, so the menu keeps loading rather than "unknown".
    expect(result.current.pins.get("epic-c")).toBeUndefined();
  });

  it("never stands in an answer the account got through another host", async () => {
    signIn(USER_ID);
    const held = holdRequests();
    const queryClient = newQueryClient();
    queryClient.setQueryData(
      openTaskContextReadKey("host-2", USER_ID, "epic-a"),
      response({ "epic-a": { pinned: true } }),
    );

    const { result } = renderShared(["epic-a"], queryClient);

    await waitFor(() => expect(held).toHaveLength(1));
    expect(result.current.pins.size).toBe(0);
    expect(result.current.list).toBeUndefined();
  });

  it("never stands one account's readings in for another's", async () => {
    const { result, held } = await renderAnswered();
    expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");

    // The host client now serves the second account too.
    act(() => {
      signIn("user-2");
    });

    await waitFor(() => expect(held).toHaveLength(2));
    expect(asked()).toEqual([
      ["epic-a", "epic-b"],
      ["epic-a", "epic-b"],
    ]);
    expect(result.current.pins.size).toBe(0);
    expect(result.current.list).toBeUndefined();
  });
});

/** Fake time for a case that waits on a retry or a freshness window. */
function useControlledTime(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    // Deliver observer notifications inside the current act, without
    // advancing the clock to a retry or a cache-collection timer.
    notifyManager.setScheduler(queueMicrotask);
  });
  afterEach(() => {
    cleanup();
    notifyManager.setScheduler(defaultScheduler);
    vi.useRealTimers();
  });
}

/** Lets what is due by now run, and what that starts. */
async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function observerCount(
  queryClient: QueryClient,
  taskId: string,
): number | undefined {
  return queryClient
    .getQueryCache()
    .find({ queryKey: openTaskContextReadKey(HOST_ID, USER_ID, taskId) })
    ?.getObserversCount();
}

interface PinSnapshot {
  readonly title: string | undefined;
  readonly pinned: boolean | undefined;
}

function pinSnapshot(answer: GetTaskContextsResponse): PinSnapshot | undefined {
  const row = answer.tasks["epic-b"];
  if (!isFoundTaskContext(row)) return undefined;
  return {
    title: row.task.epic?.light?.title,
    pinned: row.task.pinned,
  };
}

function titledResponse(
  epicId: string,
  title: string,
  pinned: boolean,
): GetTaskContextsResponse {
  const task = listTaskLight(epicId, pinned);
  const epic = task.epic;
  const light = epic?.light;
  if (
    epic === undefined ||
    epic === null ||
    light === undefined ||
    light === null
  )
    throw new Error("The test task must have epic light fields.");
  return {
    tasks: {
      [epicId]: {
        status: "found",
        task: { ...task, epic: { ...epic, light: { ...light, title } } },
      },
    },
    localHomedTaskIds: undefined,
  };
}

function configurePoolWithServingAndWritingComputers(): void {
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "local", teamOwned: false, route: "direct" },
      {
        hostId: WRITE_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "direct",
      },
    ],
    localHostId: HOST_ID,
    savedPick: HOST_ID,
    readyComputers: [HOST_ID, WRITE_HOST_ID],
    pool: "ready",
  });
  recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
}

function holdTaskContextReads() {
  const answers: Array<(answer: GetTaskContextsResponse) => void> = [];
  const requestSpy = vi
    .spyOn(mockClient, "requestWithSignal")
    .mockImplementation(
      () =>
        new Promise<GetTaskContextsResponse>((resolve) => {
          answers.push(resolve);
        }),
    );
  return { answers, restore: () => requestSpy.mockRestore() };
}

function holdDeferredTaskContextReads() {
  const deferreds = [
    Promise.withResolvers<GetTaskContextsResponse>(),
    Promise.withResolvers<GetTaskContextsResponse>(),
    Promise.withResolvers<GetTaskContextsResponse>(),
  ];
  const pending = [...deferreds];
  const requestSpy = vi
    .spyOn(mockClient, "requestWithSignal")
    .mockImplementation((_method, params) => {
      const { taskIds } = params as GetTaskContextsParams;
      transport.dispatched.push({ taskIds });
      const next = pending.shift();
      if (next === undefined)
        return Promise.reject(new Error("No held task answer was prepared."));
      return next.promise;
    });
  return {
    deferreds,
    restore: () => requestSpy.mockRestore(),
  };
}

function renderComputerPinReaders(queryClient: QueryClient) {
  return renderHook(
    () => ({
      pins: useEpicTaskPinnedStates(["epic-b"]),
      list: useHostTaskListRead(HOST_ID, ["epic-b"], USER_ID),
      setPinned: useEpicSetPinned(),
      setTaskKind: useEpicSetTaskKind(),
    }),
    { wrapper: makeWrapper(queryClient) },
  );
}

async function pendingComputerPinCase(
  retryPolicy: ((failureCount: number, error: Error) => boolean) | null,
) {
  signIn(USER_ID);
  configurePoolWithServingAndWritingComputers();
  world["epic-b"] = { pinned: true };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: retryPolicy ?? false } },
  });
  const key = openTaskContextReadKey(HOST_ID, USER_ID, "epic-b");
  const publications = recordPublications(queryClient);
  const held = holdTaskContextReads();
  const view = renderComputerPinReaders(queryClient);
  await elapse(0);
  expect(held.answers).toHaveLength(1);
  expect(
    queryClient.getQueryData<GetTaskContextsResponse>(key),
  ).toBeUndefined();
  return { queryClient, key, publications, view, held };
}

async function readyComputerPinCase(
  initial: { readonly pinned: true } | "unknown",
  retryPolicy: ((failureCount: number, error: Error) => boolean) | null,
) {
  signIn(USER_ID);
  configurePoolWithServingAndWritingComputers();
  world["epic-b"] = initial;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: retryPolicy ?? false } },
  });
  const key = openTaskContextReadKey(HOST_ID, USER_ID, "epic-b");
  const publications = recordPublications(queryClient);
  let firstStatus: GetTaskContextsResponse["tasks"][string]["status"];
  if (initial === "unknown") firstStatus = "unknown";
  else firstStatus = "found";
  const firstAnswer = observeTaskAnswer(queryClient, "epic-b", firstStatus);
  const view = renderComputerPinReaders(queryClient);
  await act(async () => {
    await firstAnswer;
  });
  await elapse(0);
  expect(asked()).toEqual([["epic-b"]]);
  if (typeof initial === "object") {
    expect(view.result.current.pins.get("epic-b")).toMatchObject({
      pinned: initial.pinned,
      pinnedKnown: true,
    });
  } else {
    expect(view.result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: false,
    });
  }
  // The initial dispatch can happen in a queued microtask. Install the hold
  // only after its successful publication so it captures refreshes alone.
  const held = holdTaskContextReads();
  return { queryClient, key, publications, view, held };
}

describe("a computer B pin while computer A serves the window", () => {
  useControlledTime();

  it.each([
    ["a found row", { pinned: true }, false, true],
    ["a transient unknown", "unknown", true, false],
  ] as const)(
    "keeps A's refreshed title with B's acknowledged pin after %s when A replies with its old bit",
    async (_initialLabel, initial, acknowledgedPin, stalePin) => {
      const { queryClient, key, publications, view, held } =
        await readyComputerPinCase(initial, null);
      try {
        if (initial === "unknown") {
          expect(view.result.current.list?.tasks["epic-b"]).toEqual({
            status: "unknown",
            reason: "transport",
          });
        }
        askAgain(queryClient, "epic-b");
        await elapse(0);
        expect(held.answers).toHaveLength(1);

        await act(async () => {
          await view.result.current.setPinned.mutateAsync({
            epicId: "epic-b",
            pinned: acknowledgedPin,
            isLocalHome: false,
            hostId: WRITE_HOST_ID,
          });
        });
        expect(transport.writeTargets).toEqual([WRITE_HOST_ID]);
        await elapse(0);
        expect(held.answers).toHaveLength(2);
        const acknowledgedAt =
          publications.dataFor<GetTaskContextsResponse>(key).length;
        const oldRefresh = held.answers.at(0);
        const resumedRefresh = held.answers.at(1);
        if (oldRefresh === undefined || resumedRefresh === undefined)
          throw new Error("The host refreshes were not both held.");

        const resumedAnswer = observeTaskAnswer(queryClient, "epic-b", "found");
        oldRefresh(
          initial === "unknown"
            ? response({ "epic-b": "unknown" })
            : response({ "epic-b": { pinned: true } }),
        );
        resumedRefresh(titledResponse("epic-b", "new-title", stalePin));
        await act(async () => {
          await resumedAnswer;
        });
        await elapse(0);

        expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
          status: "found",
          task: {
            pinned: acknowledgedPin,
            epic: { light: { title: "new-title" } },
          },
        });
        expect(view.result.current.pins.get("epic-b")).toMatchObject({
          pinned: acknowledgedPin,
          pinnedKnown: true,
        });
        expect(
          publications
            .dataFor<GetTaskContextsResponse>(key)
            .slice(acknowledgedAt)
            .map(pinSnapshot)
            .every((publication) => publication?.pinned === acknowledgedPin),
        ).toBe(true);
        expect(
          publications
            .dataFor<GetTaskContextsResponse>(key)
            .slice(acknowledgedAt)
            .map(pinSnapshot)
            .some((publication) => publication?.title === "new-title"),
        ).toBe(true);
      } finally {
        for (const answer of held.answers)
          answer(response({ "epic-b": { pinned: true } }));
        await elapse(0);
        held.restore();
        publications.unsubscribe();
      }
    },
  );

  it.each([
    ["without a kind change", false],
    ["after a factory kind change", true],
  ] as const)(
    "restarts A's held replacement after the generated-title cache patch %s",
    async (_label, changeKind) => {
      const { queryClient, key, publications, view, held } =
        await readyComputerPinCase({ pinned: true }, null);
      try {
        askAgain(queryClient, "epic-b");
        await elapse(0);
        expect(held.answers).toHaveLength(1);

        await act(async () => {
          await view.result.current.setPinned.mutateAsync({
            epicId: "epic-b",
            pinned: false,
            isLocalHome: false,
            hostId: WRITE_HOST_ID,
          });
        });
        await elapse(0);
        expect(held.answers).toHaveLength(2);
        const acknowledgedAt =
          publications.dataFor<GetTaskContextsResponse>(key).length;
        const heldBeforeTitle = changeKind ? 3 : 2;
        if (changeKind) {
          await act(async () => {
            await view.result.current.setTaskKind.mutateAsync({
              hostId: WRITE_HOST_ID,
              epicId: "epic-b",
              kind: "factory",
              appearance: null,
            });
          });
          await elapse(0);
          expect(transport.writeTargets).toEqual([
            WRITE_HOST_ID,
            WRITE_HOST_ID,
          ]);
          expect(transport.requestMethods).toEqual([
            "epic.setPinned",
            "epic.setTaskKind",
          ]);
          expect(held.answers).toHaveLength(heldBeforeTitle);
        }

        act(() => {
          updateEpicTitleInCloudTaskCaches(
            queryClient,
            { hostId: HOST_ID, userId: USER_ID },
            "epic-b",
            "generated-title",
          );
        });
        await elapse(0);
        expect(held.answers).toHaveLength(heldBeforeTitle + 1);

        const refreshedAnswer = held.answers.at(heldBeforeTitle);
        const interruptedRefreshes = held.answers.slice(0, heldBeforeTitle);
        if (refreshedAnswer === undefined)
          throw new Error("The title patch did not restart A's held refresh.");

        const refreshed = observeTaskAnswer(queryClient, "epic-b", "found");
        act(() => {
          for (const interruptedRefresh of interruptedRefreshes)
            interruptedRefresh(
              titledResponse("epic-b", "late-interrupted", true),
            );
          refreshedAnswer(titledResponse("epic-b", "generated-title", true));
        });
        await act(async () => {
          await refreshed;
        });
        await elapse(0);

        expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
          status: "found",
          task: {
            pinned: false,
            epic: { light: { title: "generated-title" } },
          },
        });
        expect(view.result.current.pins.get("epic-b")).toMatchObject({
          pinned: false,
          pinnedKnown: true,
        });
        expect(
          publications
            .dataFor<GetTaskContextsResponse>(key)
            .slice(acknowledgedAt)
            .map(pinSnapshot)
            .every((publication) => publication?.pinned === false),
        ).toBe(true);
        expect(
          publications
            .dataFor<GetTaskContextsResponse>(key)
            .slice(acknowledgedAt)
            .map(pinSnapshot)
            .some((publication) => publication?.title === "generated-title"),
        ).toBe(true);
      } finally {
        for (const answer of held.answers)
          answer(titledResponse("epic-b", "cleanup", true));
        await elapse(0);
        held.restore();
        publications.unsubscribe();
      }
    },
  );

  it("keeps the pool writer's acknowledged pin and generated title across A reconciliation", async () => {
    const { queryClient, key, publications, view, held } =
      await readyComputerPinCase({ pinned: true }, null);
    try {
      const poolWrite = view.result.current.setPinned
        .mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: POOL_HOST_ID,
        })
        .then(
          () => "settled" as const,
          () => "refused" as const,
        );
      await elapse(0);
      expect(transport.writeTargets).toEqual([POOL_HOST_ID]);
      expect(held.answers).toHaveLength(1);
      expect(view.result.current.setPinned.isPending).toBe(true);
      const acknowledgedAt =
        publications.dataFor<GetTaskContextsResponse>(key).length;

      act(() => {
        updateEpicTitleInCloudTaskCaches(
          queryClient,
          { hostId: HOST_ID, userId: USER_ID },
          "epic-b",
          "pool-generated-title",
        );
      });
      await elapse(0);
      expect(held.answers).toHaveLength(2);
      await expect(poolWrite).resolves.toBe("settled");

      const poolReconciliation = held.answers.at(0);
      const titleRestart = held.answers.at(1);
      if (poolReconciliation === undefined || titleRestart === undefined)
        throw new Error(
          "The pool write and title patch did not hold A's reads.",
        );

      const refreshed = observeTaskAnswer(queryClient, "epic-b", "found");
      act(() => {
        poolReconciliation(titledResponse("epic-b", "late-pool", true));
        titleRestart(titledResponse("epic-b", "pool-generated-title", true));
      });
      await act(async () => {
        await refreshed;
      });
      await elapse(0);

      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: {
          pinned: false,
          epic: { light: { title: "pool-generated-title" } },
        },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(acknowledgedAt)
          .map(pinSnapshot)
          .every((publication) => publication?.pinned === false),
      ).toBe(true);
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(acknowledgedAt)
          .map(pinSnapshot)
          .some((publication) => publication?.title === "pool-generated-title"),
      ).toBe(true);
    } finally {
      for (const answer of held.answers)
        answer(titledResponse("epic-b", "cleanup", true));
      await elapse(0);
      held.restore();
      publications.unsubscribe();
    }
  });

  it("keeps the acknowledged B pin after a refused Undo and A's stale replacement", async () => {
    const { queryClient, key, publications, view, held } =
      await readyComputerPinCase({ pinned: true }, null);
    try {
      askAgain(queryClient, "epic-b");
      await elapse(0);
      expect(held.answers).toHaveLength(1);

      await act(async () => {
        await view.result.current.setPinned.mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        });
      });
      await elapse(0);
      expect(held.answers).toHaveLength(2);
      const acknowledgedAt =
        publications.dataFor<GetTaskContextsResponse>(key).length;

      pinWrite.hold = true;
      const undo = view.result.current.setPinned
        .mutateAsync({
          epicId: "epic-b",
          pinned: true,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        })
        .then(
          () => "committed" as const,
          () => "refused" as const,
        );
      await elapse(0);
      expect(transport.writeTargets).toEqual([WRITE_HOST_ID, WRITE_HOST_ID]);
      expect(view.result.current.setPinned.isPending).toBe(true);
      expect(pinWrite.settle).not.toBeNull();
      act(() => {
        pinWrite.settle?.refuse();
      });
      await expect(undo).resolves.toBe("refused");
      pinWrite.hold = false;
      pinWrite.settle = null;
      await elapse(0);
      expect(held.answers).toHaveLength(3);

      const originalRefresh = held.answers.at(0);
      const acknowledgedRefresh = held.answers.at(1);
      const afterRollbackRefresh = held.answers.at(2);
      if (
        originalRefresh === undefined ||
        acknowledgedRefresh === undefined ||
        afterRollbackRefresh === undefined
      )
        throw new Error("A's refreshes did not remain held through the Undo.");

      const refreshed = observeTaskAnswer(queryClient, "epic-b", "found");
      act(() => {
        originalRefresh(titledResponse("epic-b", "late-before-ack", true));
        acknowledgedRefresh(titledResponse("epic-b", "late-before-undo", true));
        afterRollbackRefresh(titledResponse("epic-b", "after-undo", true));
      });
      await act(async () => {
        await refreshed;
      });
      await elapse(0);

      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: { pinned: false, epic: { light: { title: "after-undo" } } },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(acknowledgedAt)
          .map(pinSnapshot)
          .every((publication) => publication?.pinned === false),
      ).toBe(true);
    } finally {
      pinWrite.hold = false;
      pinWrite.settle?.refuse();
      pinWrite.settle = null;
      for (const answer of held.answers)
        answer(titledResponse("epic-b", "cleanup", true));
      await elapse(0);
      held.restore();
      publications.unsubscribe();
    }
  });

  it("restarts A's first held read when B writes and ignores A's stale pin", async () => {
    const { queryClient, key, publications, view, held } =
      await pendingComputerPinCase(null);
    try {
      await act(async () => {
        await view.result.current.setPinned.mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        });
      });
      expect(transport.writeTargets).toEqual([WRITE_HOST_ID]);
      await elapse(0);
      expect(held.answers).toHaveLength(2);
      const acknowledgedAt =
        publications.dataFor<GetTaskContextsResponse>(key).length;
      const interruptedFirstRead = held.answers.at(0);
      const replacementRead = held.answers.at(1);
      if (interruptedFirstRead === undefined || replacementRead === undefined)
        throw new Error("B's successful write did not restart A's first read.");

      const refreshed = observeTaskAnswer(queryClient, "epic-b", "found");
      act(() => {
        interruptedFirstRead(titledResponse("epic-b", "late-first", true));
        replacementRead(titledResponse("epic-b", "first-read-restarted", true));
      });
      await act(async () => {
        await refreshed;
      });
      await elapse(0);

      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: {
          pinned: false,
          epic: { light: { title: "first-read-restarted" } },
        },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(acknowledgedAt)
          .map(pinSnapshot)
          .every((publication) => publication?.pinned === false),
      ).toBe(true);
    } finally {
      for (const answer of held.answers)
        answer(titledResponse("epic-b", "cleanup", true));
      await elapse(0);
      held.restore();
      publications.unsubscribe();
    }
  });

  it("keeps B's pin through recovery that cancels A's retry wait, then releases it for a later read", async () => {
    const retryPolicy = (failureCount: number, error: Error): boolean =>
      failureCount === 0 &&
      error instanceof HostRpcError &&
      error.code === "RPC_ERROR";
    const {
      queryClient,
      key,
      publications,
      view,
      held: firstRead,
    } = await pendingComputerPinCase(retryPolicy);
    firstRead.restore();
    const attempts = holdDeferredTaskContextReads();
    const retryAfterMs = 1_000;
    const actualReadKey = queryClient.getQueryCache().find({
      queryKey: key,
      exact: true,
    })?.queryKey;
    if (actualReadKey === undefined)
      throw new Error("The open task read was not mounted.");
    try {
      await act(async () => {
        await view.result.current.setPinned.mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        });
      });
      expect(transport.writeTargets).toEqual([WRITE_HOST_ID]);
      await elapse(0);
      expect(transport.dispatched).toEqual([{ taskIds: ["epic-b"] }]);
      const acknowledgedAt =
        publications.dataFor<GetTaskContextsResponse>(key).length;

      attempts.deferreds[0]?.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host did not answer.",
          requestId: "req-recovery-1",
          method: "epic.getTaskContexts",
          fatalDetails: null,
        }),
      );
      await elapse(0);
      expect(isWaitingForTaskRetry(actualReadKey)).toBe(true);
      await elapse(retryAfterMs / 2);
      expect(isWaitingForTaskRetry(actualReadKey)).toBe(true);

      act(() => {
        createHostQueryInvalidator(queryClient).invalidateHostScope(HOST_ID, {
          refetchActive: true,
          recovery: "reconnect",
        });
      });
      await elapse(0);
      expect(transport.dispatched).toEqual([
        { taskIds: ["epic-b"] },
        { taskIds: ["epic-b"] },
      ]);
      expect(isWaitingForTaskRetry(actualReadKey)).toBe(false);
      const recovered = observeTaskAnswer(queryClient, "epic-b", "found");
      attempts.deferreds[1]?.resolve(
        titledResponse("epic-b", "recovered-title", true),
      );
      await act(async () => {
        await recovered;
      });
      await elapse(0);

      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: {
          pinned: false,
          epic: { light: { title: "recovered-title" } },
        },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      const afterRecovery =
        publications.dataFor<GetTaskContextsResponse>(key).length;
      const recoveredPublications = publications
        .dataFor<GetTaskContextsResponse>(key)
        .slice(acknowledgedAt, afterRecovery)
        .map(pinSnapshot);
      expect(
        recoveredPublications.every(
          (publication) =>
            publication?.pinned === false &&
            publication.title === "recovered-title",
        ),
      ).toBe(true);

      askAgain(queryClient, "epic-b");
      await elapse(0);
      expect(transport.dispatched).toEqual([
        { taskIds: ["epic-b"] },
        { taskIds: ["epic-b"] },
        { taskIds: ["epic-b"] },
      ]);
      const independent = observeTaskAnswer(queryClient, "epic-b", "found");
      attempts.deferreds[2]?.resolve(
        titledResponse("epic-b", "independent-title", true),
      );
      await act(async () => {
        await independent;
      });
      await elapse(0);
      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: {
          pinned: true,
          epic: { light: { title: "independent-title" } },
        },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: true,
        pinnedKnown: true,
      });
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(afterRecovery)
          .map(pinSnapshot)
          .some(
            (publication) =>
              publication?.pinned === true &&
              publication.title === "independent-title",
          ),
      ).toBe(true);
    } finally {
      await act(async () => {
        await queryClient.cancelQueries({ queryKey: key }, { revert: true });
      });
      firstRead.answers[0]?.(response({ "epic-b": { pinned: true } }));
      for (const attempt of attempts.deferreds)
        attempt.resolve(titledResponse("epic-b", "cleanup", true));
      await elapse(0);
      attempts.restore();
      publications.unsubscribe();
    }
  });

  it("does not let A's older refresh restore the prior acknowledgment after a newer B write", async () => {
    const { queryClient, key, publications, view, held } =
      await readyComputerPinCase({ pinned: true }, null);
    try {
      askAgain(queryClient, "epic-b");
      await elapse(0);
      expect(held.answers).toHaveLength(1);

      await act(async () => {
        await view.result.current.setPinned.mutateAsync({
          epicId: "epic-b",
          pinned: false,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        });
      });
      await elapse(0);
      expect(held.answers).toHaveLength(2);

      // A's resumed read is out with the first acknowledged value. B then
      // commits a newer value before that held answer is allowed to land.
      await act(async () => {
        await view.result.current.setPinned.mutateAsync({
          epicId: "epic-b",
          pinned: true,
          isLocalHome: false,
          hostId: WRITE_HOST_ID,
        });
      });
      expect(transport.writeTargets).toEqual([WRITE_HOST_ID, WRITE_HOST_ID]);
      await elapse(0);
      expect(held.answers).toHaveLength(3);
      const newestAcknowledgedAt =
        publications.dataFor<GetTaskContextsResponse>(key).length;
      const oldRefresh = held.answers[0];
      const firstAcknowledgedRefresh = held.answers[1];
      const newestRefresh = held.answers[2];

      const newestAnswer = observeTaskAnswer(queryClient, "epic-b", "found");
      oldRefresh(response({ "epic-b": { pinned: true } }));
      firstAcknowledgedRefresh(titledResponse("epic-b", "old-ack", false));
      newestRefresh(titledResponse("epic-b", "latest-title", true));
      await act(async () => {
        await newestAnswer;
      });
      await elapse(0);

      expect(view.result.current.list?.tasks["epic-b"]).toMatchObject({
        status: "found",
        task: { pinned: true, epic: { light: { title: "latest-title" } } },
      });
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: true,
        pinnedKnown: true,
      });
      expect(
        publications
          .dataFor<GetTaskContextsResponse>(key)
          .slice(newestAcknowledgedAt)
          .map(pinSnapshot)
          .every((publication) => publication?.pinned === true),
      ).toBe(true);
    } finally {
      for (const answer of held.answers)
        answer(response({ "epic-b": { pinned: true } }));
      await elapse(0);
      held.restore();
      publications.unsubscribe();
    }
  });
});

describe("a task list remounted while the pin controls stay mounted", () => {
  useControlledTime();

  it("refreshes its old answer once the title window has passed, on the key the pin controls hold", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const ids = ["epic-a", "epic-b"];
    const queryClient = newQueryClient();
    const wrapper = makeWrapper(queryClient);
    const renderList = () =>
      renderHook(() => useHostTaskListRead(HOST_ID, ids, USER_ID), { wrapper });
    const strip = renderHook(() => useEpicTaskPinnedStates(ids), { wrapper });
    const first = renderList();
    await elapse(0);
    expect(asked()).toEqual([ids]);
    expect(strip.result.current.get("epic-a")?.pinned).toBe(true);
    first.unmount();

    // The host moves on while no list is mounted.
    world["epic-a"] = { pinned: false };
    await elapse(TASK_CONTEXT_TITLE_STALE_TIME_MS - 1);
    const early = renderList();
    await elapse(0);
    expect(asked()).toEqual([ids]);
    expect(early.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: true },
    });
    early.unmount();

    await elapse(1);
    const remounted = renderList();
    await elapse(0);

    // One more question, for both tasks together, on the keys already held.
    expect(asked()).toEqual([ids, ids]);
    expect(remounted.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: false },
    });
    expect(strip.result.current.get("epic-a")?.pinned).toBe(false);
    expect(observerCount(queryClient, "epic-a")).toBe(2);
    expect(observerCount(queryClient, "epic-b")).toBe(2);

    // Time passing alone asks nothing: only a mount does.
    await elapse(2 * TASK_CONTEXT_TITLE_STALE_TIME_MS);
    expect(asked()).toHaveLength(2);
  });

  it("keeps the combined list object through a held refresh with identical data", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const queryClient = newQueryClient();
    const held: Array<(answer: GetTaskContextsResponse) => void> = [];
    let holdNext = false;
    const requestSpy = vi
      .spyOn(mockClient, "requestWithSignal")
      .mockImplementation((_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        if (holdNext) {
          holdNext = false;
          return new Promise<GetTaskContextsResponse>((resolve) =>
            held.push(resolve),
          );
        }
        return answerAbout(taskIds);
      });
    try {
      const view = renderShared(["epic-a", "epic-b"], queryClient);
      await elapse(0);
      expect(view.result.current.list?.tasks["epic-a"]?.status).toBe("found");
      const settledList = view.result.current.list;
      expect(settledList).toBeDefined();

      holdNext = true;
      askAgain(queryClient, "epic-a");
      await elapse(0);
      expect(held).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(1);
      expect(view.result.current.list).toBe(settledList);

      act(() => {
        held[0]?.(
          response({
            "epic-a": { pinned: true },
            "epic-b": { pinned: false },
          }),
        );
      });
      await elapse(0);
      expect(queryClient.isFetching()).toBe(0);
      expect(view.result.current.list).toBe(settledList);
    } finally {
      requestSpy.mockRestore();
    }
  });
});

describe("the pin controls after one failed read of a full batch, on the app's query defaults", () => {
  useControlledTime();

  const ids = Array.from(
    { length: GET_TASK_CONTEXTS_MAX_IDS },
    (_value, index) => `epic-${String(index).padStart(2, "0")}`,
  );
  const RETRY_AFTER_MS = 1_000;

  function rpcError(): Error {
    return new HostRpcError({
      code: "RPC_ERROR",
      message: "The host did not answer.",
      requestId: "req-1",
      method: "epic.getTaskContexts",
      fatalDetails: null,
    });
  }

  /** The first request fails with `firstError`; later ones answer. */
  function failFirstRequest(firstError: () => Error): void {
    let failed = false;
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        if (failed) return answerAbout(taskIds);
        failed = true;
        return Promise.reject(firstError());
      },
    );
  }

  /** One app client for the whole render, so the hook reads its retry policy. */
  function renderStrip(
    initialIds: ReadonlyArray<string>,
    firstError: () => Error,
  ) {
    signIn(USER_ID);
    for (const id of ids) world[id] = { pinned: false };
    failFirstRequest(firstError);
    const queryClient = createAppQueryClient();
    return {
      ...renderHook(
        (taskIds: ReadonlyArray<string>) => useEpicTaskPinnedStates(taskIds),
        {
          initialProps: initialIds,
          wrapper: makeWrapper(queryClient),
        },
      ),
      queryClient,
    };
  }

  it("retries once, as one request for every task it still shows", async () => {
    const { result } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS - 1);
    expect(asked()).toHaveLength(1);
    await elapse(1);

    expect(asked()).toEqual([ids, ids]);
    expect(result.current.size).toBe(ids.length);
    await elapse(10 * 60_000);
    expect(asked()).toHaveLength(2);
  });

  it("leaves a task that is no longer shown out of the retry", async () => {
    const { rerender } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    rerender(ids.slice(0, 40));
    await elapse(RETRY_AFTER_MS / 2);

    expect(asked()).toEqual([ids, ids.slice(0, 40)]);
  });

  it("asks the whole batch again at once when the host recovers during the wait, and not again at the old deadline", async () => {
    const { result, queryClient } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    act(() => {
      createHostQueryInvalidator(queryClient).invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery: "reconnect",
      });
    });
    await elapse(0);

    expect(asked()).toEqual([ids, ids]);
    expect(result.current.size).toBe(ids.length);

    // Past the deadline the abandoned wait would have fired at.
    await elapse(RETRY_AFTER_MS);
    await elapse(10 * 60_000);
    expect(asked()).toHaveLength(2);
  });

  it.each([
    [
      "a host below the minimum version",
      () =>
        new HostBelowMinimumError({
          requestId: "req-1",
          method: "epic.getTaskContexts",
        }),
    ],
    [
      "a request the coordinator cancelled",
      () => new HostRequestControlFlowError("waiter-cancelled"),
    ],
  ])(
    "treats %s as a cancelled read: not retried, and no error left on any task",
    async (_name, makeError) => {
      const { result, queryClient } = renderStrip(ids, makeError);
      await elapse(0);
      await elapse(10 * 60_000);

      expect(asked()).toEqual([ids]);
      expect(result.current.size).toBe(0);
      for (const id of ids) {
        const state = queryClient.getQueryState(
          openTaskContextReadKey(HOST_ID, USER_ID, id),
        );
        expect(state?.error).toBeNull();
        expect(state?.status).toBe("pending");
        expect(state?.fetchStatus).toBe("idle");
      }
    },
  );

  it("does not retry once every task is gone", async () => {
    const { unmount } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    unmount();
    await elapse(10 * 60_000);

    expect(asked()).toEqual([ids]);
  });
});

describe("a pin write over a task the host has since failed to decide", () => {
  /** The pin control retained its reading, and the list holds the raw answer. */
  async function renderRetained() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    const queryClient = newQueryClient();
    const view = renderHook(
      () => ({
        pins: useEpicTaskPinnedStates(["epic-a"]),
        list: useHostTaskListRead(HOST_ID, ["epic-a"], USER_ID),
        setPinned: useEpicSetPinned(),
      }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    });
    world["epic-a"] = "unknown";
    askAgain(queryClient, "epic-a");
    await waitFor(() => {
      expect(view.result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "transport",
      });
    });
    expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    return {
      ...view,
      writePin(pinned: boolean) {
        act(() => {
          view.result.current.setPinned.mutate({
            epicId: "epic-a",
            pinned,
            hostId: null,
            isLocalHome: false,
          });
        });
      },
      expectListStillRaw() {
        expect(view.result.current.list?.tasks["epic-a"]).toEqual({
          status: "unknown",
          reason: "transport",
        });
      },
    };
  }

  it("shows the written bit while the write is held and once it commits, and the bit an undo writes back", async () => {
    const view = await renderRetained();
    const askedBefore = asked();
    pinWrite.hold = true;

    view.writePin(false);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(false);
    });
    expect(view.result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
    view.expectListStillRaw();

    act(() => {
      pinWrite.settle?.commit();
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isSuccess).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    view.expectListStillRaw();

    // Undo is the inverse write.
    pinWrite.hold = false;
    view.writePin(true);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isSuccess).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
    view.expectListStillRaw();
    expect(asked()).toEqual(askedBefore);
  });

  it("returns the menu to the retained reading when the write is refused", async () => {
    const view = await renderRetained();
    pinWrite.hold = true;

    view.writePin(false);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(false);
    });

    act(() => {
      pinWrite.settle?.refuse();
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isError).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    view.expectListStillRaw();
  });
});

describe("a task the account has lost after the pin controls and the list read it", () => {
  const IDS = ["epic-a", "epic-b", "epic-c"];
  const DENIED = { status: "unknown", reason: "denied" } as const;
  const GONE = { status: "confirmed-absent" } as const;
  const WITHDRAWN = {
    pinned: false,
    home: undefined,
    hostId: null,
    pinnedKnown: false,
  };

  it("keeps a batched first read alive through a scoped deletion and rejects its late row", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const queryClient = newQueryClient();
    const held: Array<(answer: GetTaskContextsResponse) => void> = [];
    const requestSpy = vi
      .spyOn(mockClient, "requestWithSignal")
      .mockImplementation((_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        return new Promise<GetTaskContextsResponse>((resolve) =>
          held.push(resolve),
        );
      });
    const otherHostKey = openTaskContextReadKey("host-2", USER_ID, "epic-a");
    const otherAccountKey = openTaskContextReadKey(HOST_ID, "user-2", "epic-a");
    queryClient.setQueryData(
      otherHostKey,
      response({ "epic-a": { pinned: true } }),
    );
    queryClient.setQueryData(
      otherAccountKey,
      response({ "epic-a": { pinned: false } }),
    );
    const view = renderShared(["epic-a", "epic-b"], queryClient);
    await waitFor(() => expect(held).toHaveLength(1));
    expect(asked()).toEqual([["epic-a", "epic-b"]]);
    try {
      const taskKey = openTaskContextReadKey(HOST_ID, USER_ID, "epic-a");
      act(() => {
        removeDeletedEpicsFromCloudTaskCaches(
          queryClient,
          { hostId: HOST_ID, userId: USER_ID },
          ["epic-a"],
        );
      });

      // This first request has no data yet for deletion to patch.
      expect(queryClient.getQueryData(taskKey)).toBeUndefined();
      expect(queryClient.getQueryState(taskKey)).toMatchObject({
        fetchStatus: "fetching",
      });
      expect(view.result.current.list?.tasks["epic-a"]?.status).not.toBe(
        "found",
      );
      expect(view.result.current.pins.get("epic-a")?.pinnedKnown).not.toBe(
        true,
      );
      expect(view.result.current.pins.get("epic-a")?.pinned).not.toBe(true);
      expect(asked()).toEqual([["epic-a", "epic-b"]]);

      act(() => {
        held[0]?.({
          ...response({
            "epic-a": { pinned: true },
            "epic-b": { pinned: false },
          }),
          localHomedTaskIds: ["epic-a", "epic-b"],
        });
      });
      await waitFor(() => {
        expect(view.result.current.list?.tasks["epic-a"]).toEqual({
          status: "confirmed-absent",
        });
      });
      expect(view.result.current.list?.tasks["epic-b"]?.status).toBe("found");
      expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      expect(view.result.current.list?.localHomedTaskIds).toEqual(["epic-b"]);
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        home: "local",
        pinnedKnown: true,
      });
      expect(queryClient.getQueryState(taskKey)?.fetchStatus).toBe("idle");
      expect(queryClient.getQueryData(otherHostKey)).toMatchObject({
        tasks: { "epic-a": { status: "found" } },
      });
      expect(queryClient.getQueryData(otherAccountKey)).toMatchObject({
        tasks: { "epic-a": { status: "found" } },
      });
    } finally {
      requestSpy.mockRestore();
    }
  });

  async function renderRead() {
    signIn(USER_ID);
    for (const id of IDS) {
      world[id] = { pinned: true };
      homed.add(id);
    }
    const view = renderShared(IDS, newQueryClient());
    await waitFor(() => {
      for (const id of IDS) {
        expect(view.result.current.pins.get(id)).toMatchObject({
          pinned: true,
          home: "local",
          pinnedKnown: true,
        });
      }
      expect(view.result.current.list?.tasks["epic-c"]?.status).toBe("found");
    });
    return view;
  }

  it.each([
    ["a denial", "denied", DENIED, false],
    ["a deletion", "gone", GONE, false],
    ["a denial after a transient unknown", "denied", DENIED, true],
    ["a deletion after a transient unknown", "gone", GONE, true],
  ] as const)(
    "withdraws the pin and the row at once on %s, keeping the other tasks' home markers",
    async (_label, loss, answer, afterTransientUnknown) => {
      const view = await renderRead();
      if (afterTransientUnknown) {
        world["epic-a"] = "unknown";
        askAgain(view.queryClient, "epic-a");
        await waitFor(() => {
          expect(view.result.current.list?.tasks["epic-a"]).toEqual({
            status: "unknown",
            reason: "transport",
          });
        });
        // The retained reading is what the loss has to withdraw.
        expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
      }
      const askedBefore = asked();

      act(() => {
        recordTaskLoss({ hostId: HOST_ID, userId: USER_ID }, ["epic-a"], loss);
      });

      await waitFor(() => {
        expect(view.result.current.list?.tasks["epic-a"]).toEqual(answer);
      });
      expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      for (const id of ["epic-b", "epic-c"]) {
        expect(view.result.current.pins.get(id)).toMatchObject({
          pinned: true,
          home: "local",
          pinnedKnown: true,
        });
        expect(view.result.current.list?.tasks[id]?.status).toBe("found");
      }
      expect(view.result.current.list?.localHomedTaskIds).toEqual(
        expect.arrayContaining(["epic-b", "epic-c"]),
      );
      expect(asked()).toEqual(askedBefore);
    },
  );

  describe("with task ids recreated inline", () => {
    useControlledTime();

    it("withdraws only the settled denied task and stays quiet on an unrelated rerender", async () => {
      signIn(USER_ID);
      world["epic-a"] = { pinned: true };
      world["epic-b"] = { pinned: false };
      const queryClient = newQueryClient();
      const answered = observeTaskAnswer(queryClient, "epic-a", "found");
      const view = renderHook(
        (props: { readonly revision: number }) => {
          const taskIds = ["epic-a", "epic-b"];
          const userId = useAuthStore((state) => state.contextMetadata?.userId);
          return {
            revision: props.revision,
            pins: useEpicTaskPinnedStates(taskIds),
            retry: useRetryUnansweredTaskPinReading(taskIds),
            list: useHostTaskListRead(HOST_ID, taskIds, userId ?? null),
          };
        },
        { initialProps: { revision: 0 }, wrapper: makeWrapper(queryClient) },
      );
      await act(async () => {
        await answered;
      });
      await elapse(0);

      expect(asked()).toEqual([["epic-a", "epic-b"]]);
      expect(view.result.current.list?.tasks["epic-a"]?.status).toBe("found");
      expect(view.result.current.pins.get("epic-a")).toMatchObject({
        pinned: true,
        pinnedKnown: true,
      });
      expect(view.result.current.list?.tasks["epic-b"]?.status).toBe("found");
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });

      act(() => {
        recordTaskLoss(
          { hostId: HOST_ID, userId: USER_ID },
          ["epic-a"],
          "denied",
        );
      });

      expect(view.result.current.list?.tasks["epic-a"]).toEqual(DENIED);
      expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      expect(view.result.current.list?.tasks["epic-b"]?.status).toBe("found");
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });

      view.rerender({ revision: 1 });

      expect(view.result.current.list?.tasks["epic-a"]).toEqual(DENIED);
      expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      expect(view.result.current.list?.tasks["epic-b"]?.status).toBe("found");
      expect(view.result.current.pins.get("epic-b")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(queryClient.isFetching()).toBe(0);
      expect(asked()).toEqual([["epic-a", "epic-b"]]);
    });
  });

  it("withdraws a task only for the account and host that lost it", async () => {
    const view = await renderRead();

    act(() => {
      recordTaskLoss({ hostId: HOST_ID, userId: "user-2" }, ["epic-a"], "gone");
      recordTaskLoss(
        { hostId: "host-2", userId: USER_ID },
        ["epic-a"],
        "denied",
      );
      // A loss learned on every host reaches this one.
      recordTaskLoss({ hostId: null, userId: USER_ID }, ["epic-b"], "gone");
    });

    await waitFor(() => {
      expect(view.result.current.list?.tasks["epic-b"]).toEqual(GONE);
    });
    expect(view.result.current.pins.get("epic-b")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]?.status).toBe("found");
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      home: "local",
      pinnedKnown: true,
    });
  });
});

describe("a menu retry after a chip withdrew a task the host has since granted again", () => {
  useControlledTime();
  const scope = { hostId: HOST_ID, userId: USER_ID };
  const WITHDRAWN = {
    pinned: false,
    home: undefined,
    hostId: null,
    pinnedKnown: false,
  };

  async function renderRead() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: true };
    const view = renderShared(["epic-a", "epic-b"], newQueryClient());
    await elapse(0);
    expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(asked()).toEqual([["epic-a", "epic-b"]]);
    return view;
  }

  /** Holds every later request until the case releases it. */
  function holdRequests(): Array<() => void> {
    const held: Array<() => void> = [];
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        return new Promise<GetTaskContextsResponse>((resolve) => {
          held.push(() => void answerAbout(taskIds).then(resolve));
        });
      },
    );
    return held;
  }

  it.each([
    ["a denial", "denied"],
    ["a recheck", "recheck"],
  ] as const)(
    "reads the new answer after %s, shows it, and asks nothing on later menus",
    async (_label, loss) => {
      const view = await renderRead();
      act(() => {
        recordTaskLoss(scope, ["epic-a"], loss);
      });
      await elapse(0);
      if (loss === "denied") {
        expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      }

      // The host now says the account may read it, with a bit the first read
      // did not have.
      world["epic-a"] = { pinned: false };
      act(() => {
        view.result.current.retry("epic-a");
      });
      await elapse(0);

      expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-a"]]);
      expect(view.result.current.pins.get("epic-a")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(view.result.current.list?.tasks["epic-a"]).toMatchObject({
        status: "found",
        task: { pinned: false },
      });
      expect(
        view.queryClient.getQueryData(
          openTaskContextReadKey(HOST_ID, USER_ID, "epic-a"),
        ),
      ).toMatchObject({ tasks: { "epic-a": { status: "found" } } });

      // The grant is recorded, so each later menu is answered from the cache.
      act(() => {
        view.result.current.retry("epic-a");
        view.result.current.retry("epic-b");
        view.result.current.retry("epic-a");
      });
      await elapse(0);
      expect(asked()).toHaveLength(2);
    },
  );

  it("retains a regranted pin through unknown, then lets a later denial withdraw it", async () => {
    const view = await renderRead();
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);
    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);

    world["epic-a"] = { pinned: true };
    act(() => view.result.current.retry("epic-a"));
    await elapse(0);
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });

    world["epic-a"] = "unknown";
    askAgain(view.queryClient, "epic-a");
    await elapse(0);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "unknown",
      reason: "transport",
    });
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });

    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "unknown",
      reason: "denied",
    });
    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-b"]?.status).toBe("found");
  });

  it("lets a loss learned while the retry is in flight win over its found answer", async () => {
    const view = await renderRead();
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);
    const held = holdRequests();
    world["epic-a"] = { pinned: false };

    act(() => {
      view.result.current.retry("epic-a");
    });
    await elapse(0);
    expect(held).toHaveLength(1);
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    act(() => {
      held[0]();
    });
    await elapse(0);

    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "unknown",
      reason: "denied",
    });
  });

  it("keeps a deleted task gone through a menu retry, a found answer and a later denial", async () => {
    const view = await renderRead();
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "gone");
    });
    await elapse(0);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "confirmed-absent",
    });
    const sendsBeforeGoneRetry = [...transport.dispatched];

    act(() => {
      view.result.current.retry("epic-a");
    });
    await elapse(0);
    expect(transport.dispatched).toEqual(sendsBeforeGoneRetry);
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);

    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "confirmed-absent",
    });
    expect(view.result.current.pins.get("epic-b")?.pinned).toBe(true);
  });
});

describe("a task list remounted or widened after an optimistic pin write", () => {
  useControlledTime();
  const SECOND = 1_000;

  /** The pin controls and the writer stay mounted; the list comes and goes. */
  function renderStripAndList() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: false };
    world["epic-b"] = { pinned: false };
    const queryClient = newQueryClient();
    const wrapper = makeWrapper(queryClient);
    const strip = renderHook(
      () => ({
        pins: useEpicTaskPinnedStates(["epic-a"]),
        setPinned: useEpicSetPinned(),
      }),
      { wrapper },
    );
    const renderList = (initialIds: ReadonlyArray<string>) =>
      renderHook(
        (ids: ReadonlyArray<string>) =>
          useHostTaskListRead(HOST_ID, ids, USER_ID),
        { wrapper, initialProps: initialIds },
      );
    async function pinJustBeforeExpiry(): Promise<void> {
      await elapse(TASK_CONTEXT_TITLE_STALE_TIME_MS - SECOND);
      world["epic-a"] = { pinned: true };
      act(() => {
        strip.result.current.setPinned.mutate({
          epicId: "epic-a",
          pinned: true,
          hostId: null,
          isLocalHome: false,
        });
      });
      await elapse(0);
      expect(strip.result.current.setPinned.isSuccess).toBe(true);
      expect(strip.result.current.pins.get("epic-a")?.pinned).toBe(true);
    }

    return { pinJustBeforeExpiry, renderList };
  }

  it("refreshes a remounted list when the last real read is five minutes old, not the write", async () => {
    const { pinJustBeforeExpiry, renderList } = renderStripAndList();
    const first = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);
    first.unmount();

    await pinJustBeforeExpiry();
    expect(asked()).toEqual([["epic-a"]]);

    // One millisecond short of the window: still fresh.
    await elapse(SECOND - 1);
    const early = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);
    early.unmount();

    await elapse(1);
    const remounted = renderList(["epic-a"]);
    await elapse(0);

    expect(asked()).toEqual([["epic-a"], ["epic-a"]]);
    expect(remounted.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: true },
    });
  });

  it("asks the stale task with the added one when the list widens", async () => {
    const { pinJustBeforeExpiry, renderList } = renderStripAndList();
    const list = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);

    await pinJustBeforeExpiry();
    await elapse(SECOND);
    list.rerender(["epic-a", "epic-b"]);
    await elapse(0);

    expect(asked()).toEqual([["epic-a"], ["epic-a", "epic-b"]]);
  });
});
