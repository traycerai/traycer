import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HistorySearchState } from "@/lib/history-search";
import {
  DEFAULT_HISTORY_SEARCH,
  parseHistorySearch,
  patchHistorySearch,
} from "@/lib/history-search";
import {
  __resetCloudEpicTasksClientsForTests,
  fetchCloudEpicTasksCursorPageByHostId,
  fetchCloudEpicTasksFirstPageByHostId,
  cloudEpicTasksFirstPageQueryOptions,
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
  listCloudTasksRequestForHistorySearch,
  registerCloudEpicTasksClient,
} from "@/lib/cloud-epic-tasks-query";
import {
  fetchHostLocalHistoryPageByHostId,
  historyPageMethod,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  negotiatedListTasksSortsByCreated,
  negotiatedOrganizationHistorySortsByCreated,
} from "@/lib/cloud-epic-tasks-query/created-sort-admission";
import {
  ORGANIZATION_HISTORY_TASK_KINDS_FLOOR,
  negotiatedOrganizationHistorySupportsTaskKinds,
} from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import { UnsupportedHistoryFilterError } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { HistoryHostContribution } from "@/lib/history-composition/compose-history-page";
import {
  __resetHistoryContributionsForTests,
  noteUnfilteredHistoryContribution,
  startUnfilteredHistoryContributionRead,
  unfilteredHistoryContribution,
} from "@/lib/history-composition/history-local-contribution";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

const USER_ID = "user-1";
const USER_PROFILE = {
  userId: USER_ID,
  userName: "User 1",
  email: "user-1@example.test",
};
const USER_CONTEXT = { userId: USER_ID, username: USER_ID };

function requestContextFor(userId: string) {
  return createRequestContextFixture({
    identity: { userId, username: userId, providerHandle: null },
    origin: "renderer",
  });
}

describe("listCloudTasksRequestForHistorySearch", () => {
  it("checks created sorting against the method serving the request", () => {
    expect(
      negotiatedOrganizationHistorySortsByCreated({ major: 1, minor: 1 }),
    ).toBe(false);
    expect(
      negotiatedOrganizationHistorySortsByCreated({ major: 1, minor: 2 }),
    ).toBe(true);
    expect(negotiatedListTasksSortsByCreated({ major: 1, minor: 1 })).toBe(
      true,
    );
    expect(negotiatedListTasksSortsByCreated(null)).toBe(false);
  });

  it("builds a type-safe server request from typed history search state", () => {
    const search = parseHistorySearch({
      historyQuery: "api",
      historyRepos: ["traycer/gui-app", "invalid/repo/label"],
      historyRepoMode: "all",
      historyWorkspaces: ["host-1:%2FUsers%2Fme%2Fgui-app"],
      historyWorkspaceMode: "all",
      historyOwnership: ["mine"],
      historySort: "title-asc",
    });

    expect(listCloudTasksRequestForHistorySearch(search)).toMatchObject({
      limit: 20,
      sort: "title-asc",
      filters: {
        query: "api",
        repoIdentifiers: [{ owner: "traycer", repo: "gui-app" }],
        repoMatchMode: "all",
        workspaceIdentifiers: [
          {
            hostId: "host-1",
            workspacePath: "/Users/me/gui-app",
          },
        ],
        workspaceMatchMode: "all",
        ownershipScopes: ["mine"],
      },
    });
  });

  it("requests central last-viewed sorting", () => {
    const search = parseHistorySearch({ historySort: "last-viewed" });

    expect(listCloudTasksRequestForHistorySearch(search).sort).toBe(
      "last-viewed",
    );
  });

  it("canonicalizes reverse-order repository and workspace selections to the same request and query key", () => {
    // Mirrors ambient modal state (`withToggledValue` / `withToggledWorkspace`),
    // which preserves toggle order rather than sorting - unlike
    // `parseHistorySearch`, which sorts on every URL round-trip and would mask
    // this. Selecting z/repo then a/repo (and the matching workspaces) must
    // produce the identical request/query key as selecting them in display
    // order, so the two identical filters share one cache identity.
    const forwardOrder: HistorySearchState = {
      ...DEFAULT_HISTORY_SEARCH,
      repos: ["a/repo", "z/repo"],
      workspaces: [
        { hostId: "host-a", workspacePath: "/a" },
        { hostId: "host-z", workspacePath: "/z" },
      ],
      ownershipScopes: ["mine", "shared"],
    };
    const reverseOrder: HistorySearchState = {
      ...DEFAULT_HISTORY_SEARCH,
      repos: ["z/repo", "a/repo"],
      workspaces: [
        { hostId: "host-z", workspacePath: "/z" },
        { hostId: "host-a", workspacePath: "/a" },
      ],
      ownershipScopes: ["shared", "mine"],
    };

    const forwardRequest = listCloudTasksRequestForHistorySearch(forwardOrder);
    const reverseRequest = listCloudTasksRequestForHistorySearch(reverseOrder);

    expect(reverseRequest).toEqual(forwardRequest);
    expect(cloudEpicTasksQueryKey("host-1", "user-1", reverseRequest)).toEqual(
      cloudEpicTasksQueryKey("host-1", "user-1", forwardRequest),
    );

    // Prove the two orders actually resolve to one TanStack Query cache entry
    // (not just deep-equal key arrays): settle rows under the forward-order
    // key, then read them back through the reverse-order key.
    const queryClient = new QueryClient();
    const settledPage: ListTasksResponse = { tasks: [], hasMore: false };
    queryClient.setQueryData(
      cloudEpicTasksQueryKey("host-1", "user-1", forwardRequest),
      settledPage,
    );
    expect(
      queryClient.getQueryData(
        cloudEpicTasksQueryKey("host-1", "user-1", reverseRequest),
      ),
    ).toBe(settledPage);
  });

  it("sends taskKinds separately from labelNames, routes via organization.history, and canonicalizes order", () => {
    const factoryOnly = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, { taskKinds: ["factory"] }),
    );
    expect(factoryOnly.filters).toEqual({ taskKinds: ["factory"] });
    expect(historyPageMethod(factoryOnly)).toBe("organization.history");

    const combined = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
        taskKinds: ["factory"],
        labelNames: ["Ops"],
        labelMode: "all",
      }),
    );
    expect(combined.filters).toEqual({
      taskKinds: ["factory"],
      labelNames: ["Ops"],
      labelMatchMode: "all",
      taskKindsMatchSeparate: true,
    });
    expect(historyPageMethod(combined)).toBe("organization.history");

    const duplicateReverse = listCloudTasksRequestForHistorySearch({
      ...DEFAULT_HISTORY_SEARCH,
      taskKinds: ["task", "factory", "factory"],
    });
    const canonical = listCloudTasksRequestForHistorySearch({
      ...DEFAULT_HISTORY_SEARCH,
      taskKinds: ["factory", "task"],
    });
    expect(duplicateReverse).toEqual(canonical);
    expect(
      cloudEpicTasksQueryKey("host-1", "user-1", duplicateReverse),
    ).toEqual(cloudEpicTasksQueryKey("host-1", "user-1", canonical));
  });

  it("adds Environment and Type separation only when the selections need them", () => {
    const environment = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
        environmentIds: [" env-b ", "env-a", "env-b"],
      }),
    );
    expect(environment.filters).toEqual({ environmentIds: ["env-a", "env-b"] });

    const multipleKinds = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
        taskKinds: ["task", "factory"],
      }),
    );
    expect(multipleKinds.filters).toEqual({
      taskKinds: ["factory", "task"],
      taskKindsMatchSeparate: true,
    });
    const labelOnly = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, { labelNames: ["Ops"] }),
    );
    expect(labelOnly.filters).toEqual({
      labelNames: ["Ops"],
      labelMatchMode: "any",
    });
  });

  it("refetches an invalidated inactive page when History remounts", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const pages: ListTasksResponse[] = [
      { tasks: [], hasMore: false },
      { tasks: [], hasMore: true },
    ];
    let dispatchCount = 0;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "cloud-epic-tasks-query",
      handlers: {
        "epic.listTasks": () => {
          const page = pages.at(dispatchCount);
          dispatchCount += 1;
          if (page === undefined) throw new Error("Unexpected extra fetch");
          return page;
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    const client = spine.createRequester(mockLocalHostEntry);
    const hostId = mockLocalHostEntry.hostId;
    const options = cloudEpicTasksFirstPageQueryOptions(
      hostId,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );

    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(hostId, client);

    try {
      await expect(queryClient.fetchQuery(options)).resolves.toMatchObject(
        pages[0] ?? {},
      );
      expect(dispatchCount).toBe(1);

      const freshObserver = new QueryObserver(queryClient, options);
      const unsubscribeFresh = freshObserver.subscribe(() => {});
      await Promise.resolve();
      expect(dispatchCount).toBe(1);
      unsubscribeFresh();

      await queryClient.invalidateQueries({ queryKey: options.queryKey });
      expect(dispatchCount).toBe(1);
      expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(
        true,
      );

      const remountedObserver = new QueryObserver(queryClient, options);
      const refreshed = new Promise<ListTasksResponse>((resolve, reject) => {
        const unsubscribe = remountedObserver.subscribe((result) => {
          if (result.isError) {
            unsubscribe();
            reject(result.error);
          } else if (
            result.isSuccess &&
            result.data.hasMore &&
            dispatchCount === 2
          ) {
            unsubscribe();
            resolve(result.data);
          }
        });
      });

      await expect(refreshed).resolves.toMatchObject(pages[1] ?? {});
      expect(dispatchCount).toBe(2);
      expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(
        false,
      );
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("the unfiltered History read's contribution state", () => {
  const EMPTY_COMPLETE_ANSWER: LocalHistoryReadResponse = {
    complete: true,
    willComplete: true,
    localHomeRows: [],
    preservedRows: [],
    tombstonedEpicIds: [],
    localRows: "none",
  };

  beforeEach(() => {
    __resetHistoryContributionsForTests();
  });

  it("leaves no pending entry behind when a read that reported incomplete is aborted", async () => {
    const controller = new AbortController();
    const asked: boolean[] = [];
    const queryClient = new QueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "history-contribution",
      handlers: {
        "epic.listTasks": () => ({ tasks: [], hasMore: false }),
        "epic.localHistory.read": (params) => {
          asked.push(params.awaitComplete);
          if (!params.awaitComplete) {
            return {
              complete: false,
              willComplete: true,
              localHomeRows: [],
              preservedRows: [],
              tombstonedEpicIds: [],
              localRows: "truncated",
            };
          }
          controller.abort(new Error("caller gone"));
          return new Promise<never>(() => undefined);
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    const hostId = mockLocalHostEntry.hostId;
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      hostId,
      spine.createRequester(mockLocalHostEntry),
    );

    try {
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(hostId, USER_ID, {
          request: LIST_CLOUD_TASKS_REQUEST,
          abortSignal: controller.signal,
          localFirstPhase: undefined,
          requestContextPolicy: "wait",
          queryClient,
        }),
      ).rejects.toBeDefined();

      expect(asked).toEqual([false, true]);
      expect(unfilteredHistoryContribution(USER_ID, hostId)).toBeUndefined();
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("releases its own pending hold when its answer is older than one that settled meanwhile", async () => {
    const asked: boolean[] = [];
    let releaseIncomplete: () => void = () => undefined;
    const incompleteGate = new Promise<void>((resolve) => {
      releaseIncomplete = resolve;
    });
    const queryClient = new QueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "history-contribution",
      handlers: {
        "epic.listTasks": () => ({ tasks: [], hasMore: false }),
        "epic.localHistory.read": async (params) => {
          asked.push(params.awaitComplete);
          if (!params.awaitComplete) {
            await incompleteGate;
            return {
              complete: false,
              willComplete: true,
              localHomeRows: [],
              preservedRows: [],
              tombstonedEpicIds: [],
              localRows: "truncated",
            };
          }
          return EMPTY_COMPLETE_ANSWER;
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    const hostId = mockLocalHostEntry.hostId;
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      hostId,
      spine.createRequester(mockLocalHostEntry),
    );

    try {
      const read = fetchHostLocalHistoryPageByHostId(hostId, USER_ID, {
        filters: null,
        abortSignal: undefined,
        requestContextPolicy: "wait",
      });
      await waitFor(() => {
        expect(asked).toEqual([false]);
      });

      // A newer read settles while the first is still waiting on its
      // incomplete answer, so no hold exists yet for it to clear.
      const newer: HistoryHostContribution = { kind: "absent" };
      noteUnfilteredHistoryContribution(
        USER_ID,
        hostId,
        newer,
        startUnfilteredHistoryContributionRead(),
      );

      releaseIncomplete();
      await read;

      expect(asked).toEqual([false, true]);
      expect(unfilteredHistoryContribution(USER_ID, hostId)).toEqual(newer);
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("the first page when the pool leg does not answer", () => {
  const EMPTY_COMPLETE_CONTRIBUTION: LocalHistoryReadResponse = {
    complete: true,
    willComplete: true,
    localHomeRows: [],
    preservedRows: [],
    tombstonedEpicIds: [],
    localRows: "none",
  };

  function registerHost(): { readonly listCalls: () => number } {
    let listCalls = 0;
    const queryClient = new QueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "pool-unavailable",
      handlers: {
        "epic.listTasks": () => {
          listCalls += 1;
          throw new HostRpcError({
            code: "RPC_ERROR",
            message: "pool unavailable",
            requestId: "pool-unavailable",
            method: "epic.listTasks",
            fatalDetails: null,
          });
        },
        "epic.localHistory.read": () => EMPTY_COMPLETE_CONTRIBUTION,
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    return { listCalls: () => listCalls };
  }

  function fetchFirstPage(): Promise<ListTasksResponse> {
    return fetchCloudEpicTasksFirstPageByHostId(
      mockLocalHostEntry.hostId,
      USER_ID,
      {
        request: LIST_CLOUD_TASKS_REQUEST,
        abortSignal: undefined,
        localFirstPhase: undefined,
        requestContextPolicy: "require-current",
        queryClient: new QueryClient(),
      },
    );
  }

  beforeEach(() => {
    __resetHistoryContributionsForTests();
  });

  it("settles an unverified session on the host's empty complete answer instead of an error", async () => {
    useAuthStore.getState().setUnverifiedSession(USER_PROFILE, USER_CONTEXT);
    const host = registerHost();

    try {
      await expect(fetchFirstPage()).resolves.toMatchObject({
        tasks: [],
        hasMore: false,
        completeness: { cloudPage: "unavailable", facets: "partial" },
      });
      expect(host.listCalls()).toBe(0);
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("still errors for a verified session whose pool leg fails with nothing local to show", async () => {
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    const host = registerHost();

    try {
      await expect(fetchFirstPage()).rejects.toMatchObject({
        message: "pool unavailable",
      });
      expect(host.listCalls()).toBe(1);
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("the deletion fence after the pool's page", () => {
  function row(id: string): ListTaskLight {
    return {
      epic: {
        light: {
          id,
          title: id,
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
      pinned: false,
    };
  }

  // The deletion ledger is process-wide, so each case deletes its own id.
  function setup(goneId: string, fenceTombstones: readonly string[]) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const reads: boolean[] = [];
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "deletion-fence",
      handlers: {
        "epic.listTasks": () => ({
          tasks: [row("kept"), row(goneId)],
          hasMore: false,
        }),
        "epic.localHistory.read": () => {
          reads.push(true);
          return {
            complete: true,
            willComplete: true,
            localHomeRows: [],
            preservedRows: [],
            // The first read predates the deletion; the fence read is the
            // post-pool one and sees it.
            tombstonedEpicIds: reads.length === 1 ? [] : [...fenceTombstones],
            localRows: "none",
          } satisfies LocalHistoryReadResponse;
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetCloudEpicTasksClientsForTests();
    __resetHistoryContributionsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    const options = cloudEpicTasksFirstPageQueryOptions(
      mockLocalHostEntry.hostId,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    return { queryClient, options, reads };
  }

  function paintedIds(page: ListTasksResponse | undefined): string[] {
    return (page?.tasks ?? []).map((task) => task.epic?.light?.id ?? "");
  }

  it("removes a task the host deleted after its first read from the cached page", async () => {
    const { queryClient, options, reads } = setup("gone-deleted", [
      "gone-deleted",
    ]);
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => undefined);

    try {
      await waitFor(() => {
        expect(reads).toHaveLength(2);
        expect(
          paintedIds(
            queryClient.getQueryData<ListTasksResponse>(options.queryKey),
          ),
        ).toEqual(["kept"]);
      });
    } finally {
      unsubscribe();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("leaves the cached page as it was when the fence tombstones nothing new", async () => {
    const { queryClient, options, reads } = setup("gone-kept", []);
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => undefined);

    try {
      await waitFor(() => {
        expect(reads).toHaveLength(2);
      });
      const settled = queryClient.getQueryData<ListTasksResponse>(
        options.queryKey,
      );
      expect(paintedIds(settled)).toEqual(["kept", "gone-kept"]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(
        queryClient.getQueryData<ListTasksResponse>(options.queryKey),
      ).toBe(settled);
    } finally {
      unsubscribe();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("the deletion fence after a cursor page's pool response", () => {
  function row(id: string): ListTaskLight {
    return {
      epic: {
        light: {
          id,
          title: id,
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
      pinned: false,
    };
  }

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  // The first-page read and its fence are reads 1 and 2; the cursor's own
  // contribution is read 3 and its fence is read 4.
  async function runCursorRace(goneId: string, holdFence: boolean) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const poolCursor = deferred<ListTasksResponse>();
    const fenceReply = deferred<LocalHistoryReadResponse>();
    let reads = 0;
    let tombstones: string[] = [];
    const read = (): LocalHistoryReadResponse => ({
      complete: true,
      willComplete: true,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [...tombstones],
      localRows: "none",
    });
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "cursor-fence",
      handlers: {
        "epic.listTasks": (params) =>
          params.cursor === undefined
            ? { tasks: [row("kept")], hasMore: true, nextCursor: "c1" }
            : poolCursor.promise,
        "epic.localHistory.read": () => {
          reads += 1;
          if (reads === 4 && holdFence) return fenceReply.promise;
          return read();
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetCloudEpicTasksClientsForTests();
    __resetHistoryContributionsForTests();
    const hostId = mockLocalHostEntry.hostId;
    registerCloudEpicTasksClient(
      hostId,
      spine.createRequester(mockLocalHostEntry),
    );

    const options = cloudEpicTasksFirstPageQueryOptions(
      hostId,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    await queryClient.fetchQuery(options);
    await waitFor(() => {
      expect(reads).toBe(2);
    });

    const identity = cloudEpicTasksPageIdentity(
      hostId,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const generation = cloudEpicTasksPageGeneration(identity);
    const cursorPage = fetchCloudEpicTasksCursorPageByHostId(hostId, USER_ID, {
      request: LIST_CLOUD_TASKS_REQUEST,
      cursor: "c1",
      abortSignal: undefined,
      queryClient,
    });
    await waitFor(() => {
      expect(reads).toBe(3);
    });
    // The host deletes the task after the cursor's contribution was read, and
    // the pool's response still lists it.
    tombstones = [goneId];
    poolCursor.resolve({
      tasks: [row(goneId), row("also-kept")],
      hasMore: false,
    });
    const page = await cursorPage;
    return {
      page,
      identity,
      generation,
      fenceReply,
      fenceBody: read,
      retained: () =>
        (useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity] ?? [])
          .flatMap((retainedPage) => retainedPage.tasks)
          .map((task) => task.epic?.light?.id ?? ""),
      reads: () => reads,
    };
  }

  beforeEach(() => {
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
    });
  });

  it("keeps a deleted row out of the retained pages when the fence answers before the append", async () => {
    const race = await runCursorRace("cursor-gone-before", false);
    try {
      await waitFor(() => {
        expect(race.reads()).toBe(4);
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      useCloudEpicTasksPagesStore
        .getState()
        .appendPage(race.identity, race.generation, race.page);

      // The fence advanced the identity's generation, so the late append is
      // refused whole rather than retained with the deleted row.
      expect(race.retained()).not.toContain("cursor-gone-before");
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("removes a deleted row from the retained pages when the fence answers after the append", async () => {
    const race = await runCursorRace("cursor-gone-after", true);
    try {
      await waitFor(() => {
        expect(race.reads()).toBe(4);
      });
      useCloudEpicTasksPagesStore
        .getState()
        .appendPage(race.identity, race.generation, race.page);
      expect(race.retained()).toContain("cursor-gone-after");

      race.fenceReply.resolve({
        ...race.fenceBody(),
        tombstonedEpicIds: ["cursor-gone-after"],
      });

      await waitFor(() => {
        expect(race.retained()).not.toContain("cursor-gone-after");
      });
    } finally {
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("the created-desc sort on a labelled History read", () => {
  it("refuses a serving host whose organization.history predates the sort, sending nothing", async () => {
    let historyCalls = 0;
    const queryClient = new QueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "created-sort-refusal",
      handlers: {
        "organization.history": () => {
          historyCalls += 1;
          return { tasks: [], hasMore: false };
        },
        "epic.localHistory.read": () => ({
          complete: true,
          willComplete: true,
          localHomeRows: [],
          preservedRows: [],
          tombstonedEpicIds: [],
          localRows: "none",
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetHistoryContributionsForTests();
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "organization.history": { major: 1, minor: 1 },
    });

    try {
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request: listCloudTasksRequestForHistorySearch(
              patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
                labelNames: ["urgent"],
                sort: "created-desc",
                sortExplicit: true,
              }),
            ),
            abortSignal: undefined,
            localFirstPhase: undefined,
            requestContextPolicy: "require-current",
            queryClient,
          },
        ),
      ).rejects.toThrow(
        "Update this device to use Newest created with labels or groups.",
      );
      expect(historyCalls).toBe(0);
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});

describe("taskKinds filter admission on organization.history", () => {
  it.each([
    [null, false],
    [false, false],
    [{ major: 1, minor: 0 }, false],
    [{ major: 1, minor: 1 }, false],
    [{ major: 1, minor: 2 }, false],
    [{ major: 2, minor: 3 }, false],
    [{ major: 1, minor: 3 }, true],
    [{ major: 1, minor: 4 }, true],
  ] as const)(
    "negotiatedOrganizationHistorySupportsTaskKinds(%o) is %s",
    (version, expected) => {
      expect(negotiatedOrganizationHistorySupportsTaskKinds(version)).toBe(
        expected,
      );
    },
  );

  it("refuses taskKinds below organization.history@1.3, attaches the @1.3 dispatch floor only when taskKinds is set, and preserves kind and appearance", async () => {
    const dispatched: Array<{
      readonly filters: unknown;
    }> = [];
    const queryClient = new QueryClient();
    const factoryRow: ListTaskLight = {
      epic: {
        light: {
          id: "factory-1",
          title: "Release Bot",
          initialUserPrompt: "Ship releases",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: 100,
          updatedAt: 200,
          createdBy: USER_ID,
          version: "2.0.0",
        },
        permission: null,
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      phase: null,
      kind: "factory",
      appearance: { color: "green" },
    };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "factory-filter-check",
      handlers: {
        "organization.history": (params) => {
          dispatched.push({ filters: params.filters });
          return { tasks: [factoryRow], hasMore: false };
        },
        "epic.localHistory.read": () => ({
          complete: true,
          willComplete: true,
          localHomeRows: [],
          preservedRows: [],
          tombstonedEpicIds: [],
          localRows: "none",
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetHistoryContributionsForTests();
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    const request = listCloudTasksRequestForHistorySearch(
      patchHistorySearch(DEFAULT_HISTORY_SEARCH, { taskKinds: ["factory"] }),
    );

    try {
      recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
        "organization.history": { major: 1, minor: 2 },
      });
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request,
            abortSignal: undefined,
            localFirstPhase: undefined,
            requestContextPolicy: "require-current",
            queryClient,
          },
        ),
      ).rejects.toThrow("Can't filter by Type here");
      expect(dispatched).toHaveLength(0);

      recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
        "organization.history": { major: 1, minor: 3 },
      });
      const page = await fetchCloudEpicTasksFirstPageByHostId(
        mockLocalHostEntry.hostId,
        USER_ID,
        {
          request,
          abortSignal: undefined,
          localFirstPhase: undefined,
          requestContextPolicy: "require-current",
          queryClient,
        },
      );
      expect(dispatched).toEqual([{ filters: { taskKinds: ["factory"] } }]);
      expect(page.tasks).toEqual([
        { ...factoryRow, listedByPeerId: mockLocalHostEntry.hostId },
      ]);

      await fetchCloudEpicTasksFirstPageByHostId(
        mockLocalHostEntry.hostId,
        USER_ID,
        {
          request: listCloudTasksRequestForHistorySearch(
            patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
              labelNames: ["Ops"],
            }),
          ),
          abortSignal: undefined,
          localFirstPhase: undefined,
          requestContextPolicy: "require-current",
          queryClient,
        },
      );
      const historyCalls = messenger.calls.filter(
        (call) => call.method === "organization.history",
      );
      expect(
        historyCalls.map((call) => call.requiredHostMethodVersion),
      ).toEqual([
        { method: "organization.history", version: { major: 1, minor: 3 } },
        null,
      ]);
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  function dispatchFactoryPageWithRejectingMessenger(
    cause: Error,
  ): Promise<ListTasksResponse> {
    const queryClient = new QueryClient();
    const rejecting: IHostMessenger<HostRpcRegistry> = {
      request: () => Promise.reject(cause),
      requestWithResponseTimeout: () => Promise.reject(cause),
    };
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: rejecting,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetHistoryContributionsForTests();
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "organization.history": { major: 1, minor: 3 },
    });
    return fetchCloudEpicTasksFirstPageByHostId(
      mockLocalHostEntry.hostId,
      USER_ID,
      {
        request: listCloudTasksRequestForHistorySearch(
          patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            taskKinds: ["factory"],
          }),
        ),
        abortSignal: undefined,
        localFirstPhase: undefined,
        requestContextPolicy: "require-current",
        queryClient,
      },
    );
  }

  it("maps a mid-session HostMethodVersionUnsatisfiedError rollback to the Factory update message", async () => {
    const rollbackError = new HostMethodVersionUnsatisfiedError({
      requirement: ORGANIZATION_HISTORY_TASK_KINDS_FLOOR,
      negotiated: { major: 1, minor: 2 },
      requestId: "factory-rollback",
      method: "organization.history",
      hostId: mockLocalHostEntry.hostId,
    });
    try {
      await expect(
        dispatchFactoryPageWithRejectingMessenger(rollbackError),
      ).rejects.toThrow("Can't filter by Type here");
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("propagates unrelated dispatch errors on a Factory-filtered request without rewriting them", async () => {
    const rpcError = new HostRpcError({
      code: "RPC_ERROR",
      message: "network down (test)",
      requestId: "factory-network-error",
      method: "organization.history",
      fatalDetails: null,
    });
    try {
      await expect(
        dispatchFactoryPageWithRejectingMessenger(rpcError),
      ).rejects.toBe(rpcError);
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("refuses v1.4 requests fail-closed when the server omits appliedFilterContract on first and cursor pages, with filter-specific reasons", async () => {
    const queryClient = new QueryClient();
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "v14-missing-ack",
      handlers: {
        "epic.localHistory.read": () => ({
          complete: true,
          willComplete: false,
          localHomeRows: [],
          preservedRows: [],
          tombstonedEpicIds: [],
          localRows: "none",
        }),
        "organization.history": () => ({
          tasks: [],
          hasMore: true,
          nextCursor: "cursor-2",
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetHistoryContributionsForTests();
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "organization.history": { major: 1, minor: 4 },
    });

    try {
      const envRequest = listCloudTasksRequestForHistorySearch(
        patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          environmentIds: ["env_TEAM_A"],
        }),
      );
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request: envRequest,
            abortSignal: undefined,
            localFirstPhase: undefined,
            requestContextPolicy: "require-current",
            queryClient,
          },
        ),
      ).rejects.toMatchObject({
        name: "UnsupportedHistoryFilterError",
        reason: "environment",
      });

      await expect(
        fetchCloudEpicTasksCursorPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request: envRequest,
            cursor: "cursor-2",
            abortSignal: undefined,
            queryClient,
          },
        ),
      ).rejects.toBeInstanceOf(UnsupportedHistoryFilterError);

      // Multi-kind without labels must report `"task-kinds"`, never mentioning Labels.
      const multiKindRequest = listCloudTasksRequestForHistorySearch(
        patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          taskKinds: ["task", "factory"],
        }),
      );
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request: multiKindRequest,
            abortSignal: undefined,
            localFirstPhase: undefined,
            requestContextPolicy: "require-current",
            queryClient,
          },
        ),
      ).rejects.toMatchObject({
        name: "UnsupportedHistoryFilterError",
        reason: "task-kinds",
      });

      // Kind + Label must report `"combined-type-labels"`.
      const combinedRequest = listCloudTasksRequestForHistorySearch(
        patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          taskKinds: ["factory"],
          labelNames: ["Ops"],
        }),
      );
      await expect(
        fetchCloudEpicTasksFirstPageByHostId(
          mockLocalHostEntry.hostId,
          USER_ID,
          {
            request: combinedRequest,
            abortSignal: undefined,
            localFirstPhase: undefined,
            requestContextPolicy: "require-current",
            queryClient,
          },
        ),
      ).rejects.toMatchObject({
        name: "UnsupportedHistoryFilterError",
        reason: "combined-type-labels",
      });
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("preserves a newly local-homed task on an unfiltered direct-host cursor page while suppressing it on filtered cursor pages", async () => {
    const queryClient = new QueryClient();
    const makeRow = (id: string, home: "cloud" | "local"): ListTaskLight => ({
      epic: {
        light: {
          id,
          title: `Task ${id}`,
          initialUserPrompt: "",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: 100,
          updatedAt: 200,
          createdBy: USER_ID,
          version: "2.0.0",
        },
        permission: null,
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      phase: null,
      home,
    });

    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "direct-cursor-local-home",
      handlers: {
        "epic.localHistory.read": () => ({
          complete: true,
          willComplete: false,
          localHomeRows: [
            makeRow("local-p1", "local"),
            makeRow("became-local-p2", "local"),
          ],
          preservedRows: [],
          tombstonedEpicIds: [],
          localRows: "present" as const,
        }),
        "epic.listTasks": () => ({
          tasks: [
            makeRow("local-p1", "cloud"),
            makeRow("became-local-p2", "cloud"),
            makeRow("cloud-p2", "cloud"),
          ],
          hasMore: false,
        }),
        "organization.history": () => ({
          tasks: [
            makeRow("became-local-p2", "cloud"),
            makeRow("cloud-p2", "cloud"),
          ],
          hasMore: false,
          appliedFilterContract: "v1.4" as const,
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(requestContextFor(USER_ID));
    useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
    __resetHistoryContributionsForTests();
    __resetCloudEpicTasksClientsForTests();
    registerCloudEpicTasksClient(
      mockLocalHostEntry.hostId,
      spine.createRequester(mockLocalHostEntry),
    );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.listTasks": { major: 1, minor: 7 },
      "organization.history": { major: 1, minor: 4 },
    });

    try {
      const unfilteredReq = listCloudTasksRequestForHistorySearch(
        DEFAULT_HISTORY_SEARCH,
      );
      // Seed cached first page containing only `local-p1` as local-home.
      queryClient.setQueryData(
        cloudEpicTasksQueryKey(
          mockLocalHostEntry.hostId,
          USER_ID,
          unfilteredReq,
        ),
        {
          tasks: [makeRow("local-p1", "local")],
          hasMore: true,
          nextCursor: "c-2",
        },
      );
      const unfilteredPage2 = await fetchCloudEpicTasksCursorPageByHostId(
        mockLocalHostEntry.hostId,
        USER_ID,
        {
          request: unfilteredReq,
          cursor: "c-2",
          abortSignal: undefined,
          queryClient,
        },
      );
      expect(unfilteredPage2.tasks.map((task) => task.epic?.light?.id)).toEqual(
        ["became-local-p2", "cloud-p2"],
      );

      // Organization-filtered cursor page still suppresses all local-home tasks.
      const filteredReq = listCloudTasksRequestForHistorySearch(
        patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          environmentIds: ["env_TEAM_A"],
        }),
      );
      const filteredPage2 = await fetchCloudEpicTasksCursorPageByHostId(
        mockLocalHostEntry.hostId,
        USER_ID,
        {
          request: filteredReq,
          cursor: "c-2",
          abortSignal: undefined,
          queryClient,
        },
      );
      expect(filteredPage2.tasks.map((task) => task.epic?.light?.id)).toEqual([
        "cloud-p2",
      ]);
    } finally {
      resetNegotiatedManifests();
      __resetCloudEpicTasksClientsForTests();
      useAuthStore.getState().setSignedOut();
    }
  });
});
