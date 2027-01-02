import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ListPinnedTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  invalidateTaskListsAfterTaskChange,
  useEpicSetTaskKind,
} from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { AuthService } from "@/lib/auth/auth-service";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query/query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  historyReplicaAddress,
  historyReplicaService,
  rememberHistoryFirstPage,
} from "@/lib/view-replica/history-replica";
import {
  LIST_PINNED_TASKS_REQUEST,
  pinnedReplicaAddress,
  pinnedReplicaService,
  rememberPinnedList,
} from "@/lib/view-replica/pinned-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  historyPage,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const VIEWER = "user-1";
const OTHER_USER = "user-2";
const HOST_A = "host-a";

interface SetTaskKindFixture {
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly dispose: () => void;
}

async function createSetTaskKindFixture(): Promise<SetTaskKindFixture> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "set-kind-req-1",
    handlers: {
      "epic.setTaskKind": () => ({}),
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.example.invalid/sign-in",
    authnBaseUrl: "https://auth.example.invalid",
    localHost: {
      hostId: HOST_A,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "2.0.0",
      pid: 1,
      systemHostName: "Workstation",
      displayName: "Workstation",
      availability: "available",
    },
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => HOST_A,
    servingDecision: () =>
      readHostServingDecision((hostId) => directory.findById(hostId)),
  });
  runtime.start();
  runtime.hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test",
      identity: { userId: VIEWER, username: VIEWER, providerHandle: VIEWER },
    }),
  );
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  return {
    queryClient,
    Wrapper,
    dispose: () => {
      runtime.dispose();
      directory.dispose();
    },
  };
}

beforeEach(async () => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "Viewer", email: "viewer@example.com" },
      { userId: VIEWER, username: "viewer" },
      [],
    );
  await viewReplicaStore.warm(VIEWER);
  await viewReplicaStore.warm(OTHER_USER);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
  await viewReplicaStore.evict({ kind: "identity-retired" });
});

describe("invalidateTaskListsAfterTaskChange", () => {
  it("replaces a task's first lookup that was asked before the change", async () => {
    const queryClient = new QueryClient();
    const before = Promise.withResolvers<string>();
    const lookup = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(before.promise)
      .mockResolvedValueOnce("new owner");
    const queryKey = [
      ...hostQueryKeys.method(HOST_A, "epic.getTaskContexts", {
        taskIds: ["epic-1"],
      }),
      VIEWER,
    ];
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: lookup,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      invalidateTaskListsAfterTaskChange(queryClient, VIEWER, "epic-1");
      before.resolve("old owner");
      await vi.waitFor(() =>
        expect(queryClient.getQueryState(queryKey)).toMatchObject({
          fetchStatus: "idle",
          data: "new owner",
        }),
      );
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});

describe("useEpicSetTaskKind", () => {
  it("invalidates cached epic.listPinned, History, and matching epic.getTaskContexts entries for the signed-in viewer across any serving tier on success", async () => {
    const fixture = await createSetTaskKindFixture();
    try {
      const { queryClient, Wrapper } = fixture;
      const poolPinnedKey = [
        ...hostQueryKeys.method(
          POOL_HOST_ID,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        VIEWER,
      ];
      const hostPinnedKey = [
        ...hostQueryKeys.method(
          HOST_A,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        VIEWER,
      ];
      const otherUserPinnedKey = [
        ...hostQueryKeys.method(
          POOL_HOST_ID,
          "epic.listPinned",
          LIST_PINNED_TASKS_REQUEST,
        ),
        OTHER_USER,
      ];
      const viewerHistoryKey = cloudEpicTasksQueryKey(
        HOST_A,
        VIEWER,
        LIST_CLOUD_TASKS_REQUEST,
      );
      const otherUserHistoryKey = cloudEpicTasksQueryKey(
        HOST_A,
        OTHER_USER,
        LIST_CLOUD_TASKS_REQUEST,
      );
      const matchingContextsKey = [
        ...hostQueryKeys.method(HOST_A, "epic.getTaskContexts", {
          taskIds: ["epic-1"],
        }),
        VIEWER,
      ];
      const unrelatedContextsKey = [
        ...hostQueryKeys.method(HOST_A, "epic.getTaskContexts", {
          taskIds: ["epic-2"],
        }),
        VIEWER,
      ];
      const pinnedPage: ListPinnedTasksResponse = {
        version: "5",
        tasks: [taskLight("epic-1", null)],
      };
      const firstHistoryPage = historyPage([taskLight("epic-1", null)]);
      queryClient.setQueryData(poolPinnedKey, pinnedPage);
      queryClient.setQueryData(hostPinnedKey, pinnedPage);
      queryClient.setQueryData(otherUserPinnedKey, pinnedPage);
      queryClient.setQueryData(viewerHistoryKey, firstHistoryPage);
      queryClient.setQueryData(otherUserHistoryKey, firstHistoryPage);
      queryClient.setQueryData(matchingContextsKey, { tasks: {} });
      queryClient.setQueryData(unrelatedContextsKey, { tasks: {} });

      const rendered = renderHook(() => useEpicSetTaskKind(), {
        wrapper: Wrapper,
      });

      await act(async () => {
        await rendered.result.current.mutateAsync({
          epicId: "epic-1",
          hostId: HOST_A,
          kind: "factory",
          appearance: { color: "green", mascot: null },
        });
      });

      expect(queryClient.getQueryState(poolPinnedKey)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(hostPinnedKey)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(otherUserPinnedKey)?.isInvalidated).toBe(
        false,
      );
      expect(queryClient.getQueryState(viewerHistoryKey)?.isInvalidated).toBe(
        true,
      );
      expect(
        queryClient.getQueryState(otherUserHistoryKey)?.isInvalidated,
      ).toBe(false);
      expect(
        queryClient.getQueryState(matchingContextsKey)?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(unrelatedContextsKey)?.isInvalidated,
      ).toBe(false);
    } finally {
      fixture.dispose();
    }
  });

  it("raises History and Pinned replica write floors on success so pre-write replicas and in-flight answers cannot overwrite the new kind", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const viewerHistoryAddress = historyReplicaAddress(
      VIEWER,
      HOST_A,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const otherHistoryAddress = historyReplicaAddress(
      OTHER_USER,
      HOST_A,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (viewerHistoryAddress === null || otherHistoryAddress === null) {
      throw new Error("expected unfiltered History replica addresses");
    }
    const viewerPinnedAddress = pinnedReplicaAddress(VIEWER, POOL_HOST_ID);
    const otherPinnedAddress = pinnedReplicaAddress(OTHER_USER, POOL_HOST_ID);

    const staleTaskRow = {
      ...taskLight("epic-1", null),
      kind: "task" as const,
      appearance: null,
    };
    rememberHistoryFirstPage({
      accountId: VIEWER,
      hostId: HOST_A,
      request: LIST_CLOUD_TASKS_REQUEST,
      page: historyPage([staleTaskRow]),
      observedAt: 1_000,
    });
    rememberPinnedList({
      accountId: VIEWER,
      servingTier: POOL_HOST_ID,
      page: { version: "5", tasks: [staleTaskRow] },
      observedAt: 1_000,
    });
    rememberHistoryFirstPage({
      accountId: OTHER_USER,
      hostId: HOST_A,
      request: LIST_CLOUD_TASKS_REQUEST,
      page: historyPage([staleTaskRow]),
      observedAt: 1_000,
    });
    rememberPinnedList({
      accountId: OTHER_USER,
      servingTier: POOL_HOST_ID,
      page: { version: "5", tasks: [staleTaskRow] },
      observedAt: 1_000,
    });

    expect(
      viewReplicaStore.read(historyReplicaService, viewerHistoryAddress),
    ).not.toBeNull();
    expect(
      viewReplicaStore.read(pinnedReplicaService, viewerPinnedAddress),
    ).not.toBeNull();

    const fixture = await createSetTaskKindFixture();
    try {
      const rendered = renderHook(() => useEpicSetTaskKind(), {
        wrapper: fixture.Wrapper,
      });

      // An in-flight read began at t=1_500 before the kind write landed at t=2_000.
      const preWriteFetchStartedAt = 1_500;
      now = 2_000;
      await act(async () => {
        await rendered.result.current.mutateAsync({
          epicId: "epic-1",
          hostId: HOST_A,
          kind: "factory",
          appearance: { color: "green", mascot: null },
        });
      });

      // Pre-write replicas for VIEWER are immediately hidden; OTHER_USER is untouched.
      expect(
        viewReplicaStore.read(historyReplicaService, viewerHistoryAddress),
      ).toBeNull();
      expect(
        viewReplicaStore.read(pinnedReplicaService, viewerPinnedAddress),
      ).toBeNull();
      expect(
        viewReplicaStore.read(historyReplicaService, otherHistoryAddress),
      ).not.toBeNull();
      expect(
        viewReplicaStore.read(pinnedReplicaService, otherPinnedAddress),
      ).not.toBeNull();

      // Late settlement of the pre-write in-flight fetch still cannot paint.
      now = 3_000;
      rememberHistoryFirstPage({
        accountId: VIEWER,
        hostId: HOST_A,
        request: LIST_CLOUD_TASKS_REQUEST,
        page: historyPage([staleTaskRow]),
        observedAt: preWriteFetchStartedAt,
      });
      rememberPinnedList({
        accountId: VIEWER,
        servingTier: POOL_HOST_ID,
        page: { version: "5", tasks: [staleTaskRow] },
        observedAt: preWriteFetchStartedAt,
      });
      expect(
        viewReplicaStore.read(historyReplicaService, viewerHistoryAddress),
      ).toBeNull();
      expect(
        viewReplicaStore.read(pinnedReplicaService, viewerPinnedAddress),
      ).toBeNull();

      // Post-write refetch carrying the new factory kind saves and reads back.
      const updatedFactoryRow = {
        ...taskLight("epic-1", null),
        kind: "factory" as const,
        appearance: { color: "green", mascot: null },
      };
      now = 4_000;
      rememberHistoryFirstPage({
        accountId: VIEWER,
        hostId: HOST_A,
        request: LIST_CLOUD_TASKS_REQUEST,
        page: historyPage([updatedFactoryRow]),
        observedAt: now,
      });
      rememberPinnedList({
        accountId: VIEWER,
        servingTier: POOL_HOST_ID,
        page: { version: "6", tasks: [updatedFactoryRow] },
        observedAt: now,
      });
      expect(
        viewReplicaStore.read(historyReplicaService, viewerHistoryAddress)?.page
          .tasks[0],
      ).toMatchObject({
        kind: "factory",
        appearance: { color: "green", mascot: null },
      });
      expect(
        viewReplicaStore.read(pinnedReplicaService, viewerPinnedAddress)?.page
          .tasks[0],
      ).toMatchObject({
        kind: "factory",
        appearance: { color: "green", mascot: null },
      });
    } finally {
      fixture.dispose();
    }
  });
});
