import { TaskEnvironmentContext } from "@/components/environments/task-environment-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ListTasksCompleteness,
  ListTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type {
  TaskLabel,
  TaskOrganization,
} from "@traycer/protocol/host/organization/schemas";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { ListCloudTasksRequest } from "@/lib/cloud-epic-tasks-query";
import type { ListedTaskKind } from "@/lib/epics/listed-task-kind";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
} from "@/lib/history-search";
import type { HistorySearchState } from "@/lib/history-search";
import { useHistoryQuery } from "@/hooks/home/use-history-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";

vi.mock(
  "@/components/layout/tabs/side-strip/use-task-list-environments",
  () => ({
    useTaskListEnvironmentsRead: () => ({
      environments: testState.environments,
      answered: testState.environmentsAnswered,
    }),
  }),
);

const testState = vi.hoisted(() => {
  const tasks: ListTaskLight[] = [];
  const response: ListTasksResponse = {
    tasks,
    hasMore: false,
  };
  const organizationView: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    tasks,
    response,
    isFetching: false,
    isRefreshing: false,
    isPlaceholderData: false,
    hasNextPage: false,
    worktreesByEpicId: new Map<string, readonly WorktreeHostEntryV12[]>(),
    worktreeIndex: [] as readonly WorktreeHostEntryV12[],
    worktreeIndexError: null as Error | null,
    activityWorktrees: [] as readonly WorktreeHostEntryV12[],
    activityError: null as Error | null,
    taskContexts: new Map<string, ListTaskLight>(),
    recentAtByTaskId: new Map<string, number>(),
    localHomedTaskIds: new Set<string>(),
    ownerEnvironmentAnsweredTaskIds: new Set<string>(),
    environments: [] as readonly TaskListEnvironmentOption[],
    environmentsAnswered: true,
    taskContextsError: null as Error | null,
    // `useEpicGetTaskContexts`'s `isFetching`, so a test can hold context
    // hydration outstanding independently of the cloud query.
    taskContextsFetching: false,
    // The cloud hook's GUARDED refresh - the one `useHistoryQuery` must expose.
    refetch: vi.fn(),
    // The cloud hook's refresh that keeps the pages loaded with "Show more".
    refetchKeepingPages: vi.fn(),
    // TanStack's raw `query.refetch`, which overrides `enabled` and resets the
    // page identity before the verdict is consulted; History must never hand
    // this one out.
    rawRefetch: vi.fn(),
    fetchNextPage: vi.fn(),
    fetchAllPages:
      vi.fn<
        (signal: AbortSignal) => Promise<readonly ListTaskLight[] | null>
      >(),
    // Independent from `isFetching`/`response`: the producer this models is
    // the caller-owned-tombstone arm, whose page is `{tasks: [], hasMore:
    // false}` with `isFetching` already settled false - not a fetch in
    // progress.
    isCloudPagePending: false,
    completenessOverride: null as ListTasksCompleteness | null,
    initialLegRefused: false,
    // Otherwise-hardcoded `false` in the mock below, so a test asserting the
    // refusal's `isPending: false` has something to distinguish it from -
    // without this, `query.isPending` never varies and that assertion would
    // pass whether or not the hook's own `!initialLegRefused && ...` guard
    // existed at all.
    queryIsPending: false,
    // The serving query has no answer, and the replica's cached page stands
    // in for it: `query.isPending` stays true while `firstPagePending` is not.
    presentsCachedPage: false,
    // The `enabled` argument `useEpicGetTaskContexts` was actually
    // called with, most-recent last. The mock below otherwise ignores it (it
    // always returns `taskContexts` regardless), so asserting on the mock's
    // RESULT would pass whether or not `useHistoryQuery` gated the spend on
    // the cloud-authorization verdict - only capturing the argument proves it.
    taskContextsEnabledCalls: [] as boolean[],
    taskContextsHostIdCalls: [] as Array<string | null | undefined>,
    refetchTaskContexts: vi.fn(() => Promise.resolve()),
    organizationRefresh: vi.fn(() => Promise.resolve()),
    organizationView,
    // Every `request` `useHistoryQuery` derived and handed to the (mocked)
    // cloud hook, in call order - the only way to compare what two SEPARATE
    // consumers (the drawer, the History surface) each computed for the
    // exact same search, since the mock below returns a fixed page and
    // reveals nothing else about its argument.
    requestCalls: [] as ListCloudTasksRequest[],
    // The negotiated `epic.listTasks` version the hook reads; `null` is no
    // handshake yet.
    listTasksVersion: null as SchemaVersion | null | false,
  };
});

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => testState.listTasksVersion,
}));

// The fake cloud applies the request's text query as a title filter, the way
// the real cloud task index does - so a query that only matches local
// worktree strings comes back empty from the "server" and must be satisfied
// by the id-fetched union.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: (request: ListCloudTasksRequest) => {
    testState.requestCalls.push(request);
    const query = request.filters?.query?.trim().toLowerCase() ?? "";
    const tasks =
      query.length === 0
        ? testState.tasks
        : testState.tasks.filter((task) =>
            (task.epic?.light?.title ?? task.phase?.light?.title ?? "")
              .toLowerCase()
              .includes(query),
          );
    const firstPage: ListTasksResponse =
      query.length === 0
        ? testState.response
        : { tasks, hasMore: false, facets: testState.response.facets };
    return {
      hostId: "host-test",
      currentUserId: "user-1",
      tasks,
      firstPage,
      presentsCachedPage: testState.presentsCachedPage,
      firstPagePending:
        testState.queryIsPending && !testState.presentsCachedPage,
      firstPageError: null,
      filterUnsupported: null,
      query: {
        // Facets ride along even on the query branch: the real server computes
        // them for every FIRST page regardless of filters, and this query
        // never carries a cursor. Dropping them here would fake the
        // old-cloud-tier signal the host filter fails closed on.
        data:
          query.length === 0
            ? testState.response
            : { tasks, hasMore: false, facets: testState.response.facets },
        isPending: testState.queryIsPending,
        isLoading: testState.queryIsPending && testState.isFetching,
        isFetching: testState.isFetching,
        isPlaceholderData: testState.isPlaceholderData,
        error: null,
        refetch: testState.rawRefetch,
      },
      refetch: testState.refetch,
      refetchKeepingPages: testState.refetchKeepingPages,
      refetchOnScreen: () => Promise.resolve(),
      isRefreshing: testState.isRefreshing,
      fetchNextPage: testState.fetchNextPage,
      fetchAllPages: testState.fetchAllPages,
      hasNextPage: testState.hasNextPage,
      isFetchingNextPage: false,
      initialLegRefused: testState.initialLegRefused,
      isCloudPagePending: testState.isCloudPagePending,
      // The UNION statement, deliberately independent of `query.data`'s own
      // `completeness` above - `useHistoryQuery` must read this field,
      // not `tasksQuery.data.completeness`, for the exposed `data.completeness`.
      completeness: testState.completenessOverride,
    };
  },
}));

vi.mock("@/hooks/worktree/use-task-worktree-metadata-query", () => ({
  useTaskWorktreeMetadata: () => ({
    worktreesByEpicId: testState.worktreesByEpicId,
    isFetching: false,
    error: null,
  }),
  useWorktreeHostIndex: () => ({
    worktrees: testState.worktreeIndex,
    isFetching: false,
    error: testState.worktreeIndexError,
  }),
  // Mirrors the real hook: when disabled, both underlying queries are off, so
  // it reports no worktrees AND no error. Leaking an error through the
  // disabled path would let an error-handling regression pass unnoticed.
  useWorktreeHostActivityIndex: (enabled: boolean) => ({
    worktrees: enabled ? testState.activityWorktrees : [],
    isFetching: false,
    error: enabled ? testState.activityError : null,
  }),
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: (
    taskIds: readonly string[],
    _userId: string | null,
    options: {
      readonly enabled: boolean;
      readonly hostId?: string | null | undefined;
    },
  ) => {
    testState.taskContextsEnabledCalls.push(options.enabled);
    testState.taskContextsHostIdCalls.push(options.hostId);
    return {
      tasksById: new Map(
        taskIds.flatMap((taskId) => {
          const task = testState.taskContexts.get(taskId);
          if (task === undefined) return [];
          const recentAt = testState.recentAtByTaskId.get(taskId);
          return [
            [
              taskId,
              {
                ...task,
                ...(recentAt === undefined ? {} : { recentAt }),
                listedByPeerId: options.hostId ?? "host-1",
              },
            ] as const,
          ];
        }),
      ),
      // `epic.getTaskContexts`'s sibling home-marker list. Kept on the fake
      // because the projection now READS it - a context-only hit is the one path
      // where nothing else can say the epic is local-homed.
      localHomedTaskIds: testState.localHomedTaskIds,
      ownerEnvironmentAnsweredTaskIds:
        testState.ownerEnvironmentAnsweredTaskIds,
      isFetching: testState.taskContextsFetching,
      error: testState.taskContextsError,
      refetch: testState.refetchTaskContexts,
      refetchBatches: [],
    };
  },
}));

vi.mock("@/hooks/organization/organization-context", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/organization/organization-context")
    >();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganizationTasks: () => ({
      refresh: testState.organizationRefresh,
    }),
    ...organizationViewHookOverrides(
      () => testState.organizationView,
      actual.taskOrganization,
    ),
  };
});

describe("useHistoryQuery", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(
      Date.parse("2026-04-22T12:00:00.000Z"),
    );
    testState.tasks = [
      taskLightWithRecentAt(
        "epic-alpha",
        "Alpha workbench",
        "traycer/gui-app",
        Date.parse("2026-04-22T11:00:00.000Z"),
      ),
      taskLightWithRecentAt(
        "epic-beta",
        "Beta search flow",
        "traycer/server",
        Date.parse("2026-04-22T11:20:00.000Z"),
      ),
    ];
    testState.response = { tasks: testState.tasks, hasMore: false };
    testState.isFetching = false;
    testState.isRefreshing = false;
    testState.isPlaceholderData = false;
    testState.hasNextPage = false;
    testState.worktreesByEpicId = new Map();
    testState.worktreeIndex = [];
    testState.worktreeIndexError = null;
    testState.activityWorktrees = [];
    testState.activityError = null;
    testState.taskContexts = new Map();
    testState.recentAtByTaskId = new Map();
    testState.taskContextsError = null;
    testState.taskContextsFetching = false;
    testState.localHomedTaskIds = new Set<string>();
    testState.ownerEnvironmentAnsweredTaskIds = new Set<string>();
    testState.environments = [];
    testState.environmentsAnswered = true;
    testState.refetch.mockReset();
    testState.refetchKeepingPages.mockReset();
    testState.rawRefetch.mockReset();
    testState.fetchNextPage.mockReset();
    testState.fetchAllPages.mockReset();
    testState.isCloudPagePending = false;
    testState.completenessOverride = null;
    testState.presentsCachedPage = false;
    testState.initialLegRefused = false;
    testState.queryIsPending = false;
    testState.taskContextsEnabledCalls = [];
    testState.taskContextsHostIdCalls = [];
    testState.refetchTaskContexts.mockClear();
    testState.requestCalls = [];
    testState.listTasksVersion = null;
    testState.organizationRefresh.mockReset();
    testState.organizationView = {
      catalog: [],
      groups: { version: "0", groups: [], memberships: [] },
      appearances: [],
      taskLabels: {},
      ready: true,
      authenticationRequired: false,
      pending: [],
      failures: [],
    };
    // `useEpicGetTaskContexts` is gated on `authorizesCloudCapability`, read
    // off the REAL store (not mocked in this file) - default to `signed-in`
    // so every pre-existing test here keeps exercising the id-fetched union
    // exactly as before. The test below overrides this per case.
    useAuthStore.setState({ status: "signed-in" });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    // Zustand stores are module scope, so a status staged here outlives this
    // file inside the same worker.
    useAuthStore.setState({ status: "signed-out" });
  });

  it("maps every loaded page and includes locally matched tasks for bulk selection", async () => {
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        owners: [
          {
            epicId: "local",
            ownerKind: "chat",
            ownerId: "local-chat",
            updatedAt: 1,
          },
          {
            epicId: "epic-alpha",
            ownerKind: "chat",
            ownerId: "alpha-chat",
            updatedAt: 1,
          },
        ],
      },
    ];
    testState.taskContexts = new Map([
      ["local", taskLight("local", "Local match", "traycer/gui-app")],
      [
        "epic-alpha",
        taskLight("epic-alpha", "Local duplicate", "traycer/gui-app"),
      ],
    ]);
    testState.fetchAllPages.mockResolvedValue([
      ...testState.tasks,
      taskLight("later-page", "Later page", "traycer/gui-app"),
    ]);
    const { result } = renderHook(() =>
      useHistoryQuery({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "task-history",
        }),
        nowMs: Date.now(),
        filterOptions: true,
      }),
    );
    expect(result.current.localContextMatchKey).toBe('["epic-alpha","local"]');
    const controller = new AbortController();
    await act(async () => {
      const items = await result.current.fetchAllItems(controller.signal);
      expect(items?.map((item) => item.epicId)).toEqual([
        "epic-alpha",
        "epic-beta",
        "later-page",
        "local",
      ]);
    });
    expect(testState.fetchAllPages).toHaveBeenCalledWith(controller.signal);
  });

  it("refreshes the active organization view together with cloud history", () => {
    // Raw refetch overrides enabled and resets retained cursor pages before
    // a demotion can block the request. The guarded callback checks the
    // verdict at dispatch.
    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(testState.refetch).toHaveBeenCalledTimes(1);
    expect(testState.organizationRefresh).toHaveBeenCalledTimes(1);
    expect(testState.rawRefetch).not.toHaveBeenCalled();
  });

  it("refreshes only the task page, keeping loaded pages, for activity reconciliation", () => {
    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));

    expect(testState.refetchKeepingPages).toHaveBeenCalledTimes(1);
    expect(testState.refetch).not.toHaveBeenCalled();
    expect(testState.organizationRefresh).not.toHaveBeenCalled();
    expect(testState.rawRefetch).not.toHaveBeenCalled();
  });

  it("keeps pending host organization state over the confirmed cloud row", () => {
    const cloudTask = taskLightWithOrganization(
      "epic-alpha",
      "Alpha workbench",
      "traycer/gui-app",
      {
        labels: [taskLabel("cloud-label", "Cloud label")],
        appearance: {
          taskId: "epic-alpha",
          version: "1",
          color: null,
          icon: "CL",
        },
        group: null,
      },
    );
    testState.tasks = [cloudTask];
    testState.response = { tasks: [cloudTask], hasMore: false };
    testState.organizationView = {
      ...testState.organizationView,
      taskLabels: {
        "epic-alpha": {
          labels: [taskLabel("pending-label", "Pending label")],
          removed: [],
        },
      },
      pending: [
        {
          commandIds: ["pending-command"],
          scope: "labels:epic-alpha",
          status: "queued",
        },
      ],
    };

    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    expect(screen.getByTestId("organization-state").textContent).toBe(
      "epic-alpha:Pending label",
    );
  });

  it.each([
    {
      mode: "any",
      selected: ["ìnfra", "🦋"],
      shown: ["both", "butterfly", "infra"],
    },
    { mode: "all", selected: ["ìnfra", "🦋"], shown: ["both"] },
    { mode: "any", selected: ["🐼"], shown: ["panda"] },
  ] as const)(
    "shows $shown for $selected in $mode mode",
    ({ mode, selected, shown }) => {
      // The cached rows stand while the request for the new labels is in
      // flight as placeholder data, so the hook narrows this unacknowledged
      // prior page itself.
      testState.isPlaceholderData = true;
      testState.tasks = [
        labelledTask("infra", ["Infra"]),
        labelledTask("butterfly", ["🦋"]),
        labelledTask("panda", ["🐼"]),
        labelledTask("both", ["Infra", "🦋"]),
      ];
      testState.response = { tasks: testState.tasks, hasMore: false };

      render(
        <HistoryQueryHarness
          search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            labelNames: [...selected],
            labelMode: mode,
          })}
        />,
      );

      expect(
        screen
          .getByRole("status", { name: "History titles" })
          .textContent.split("|")
          .sort(),
      ).toEqual([...shown]);
    },
  );

  it.each<{
    readonly label: string;
    readonly taskKinds: ReadonlyArray<ListedTaskKind>;
    readonly labelNames: ReadonlyArray<string>;
    readonly mode: "any" | "all";
    readonly shown: ReadonlyArray<string>;
  }>([
    {
      label:
        "Factory only excludes plain, legacy custom 'factory' label, local-only, and phases",
      taskKinds: ["factory"],
      labelNames: [],
      mode: "any",
      shown: ["factory-only", "factory-ops"],
    },
    {
      label: "legacy custom 'factory' label never matches real factories",
      taskKinds: [],
      labelNames: ["factory"],
      mode: "any",
      shown: ["legacy-fac"],
    },
    {
      label: "Factory AND Ops with separate Type and Labels semantics",
      taskKinds: ["factory"],
      labelNames: ["Ops"],
      mode: "any",
      shown: ["factory-ops"],
    },
    {
      label: "Factory AND Ops under all-mode",
      taskKinds: ["factory"],
      labelNames: ["Ops"],
      mode: "all",
      shown: ["factory-ops"],
    },
    {
      label:
        "Factory AND legacy custom 'factory' label returns empty when disjoint",
      taskKinds: ["factory"],
      labelNames: ["factory"],
      mode: "all",
      shown: [],
    },
    {
      label: "task kind excludes factories, phases, and local-only epics",
      taskKinds: ["task"],
      labelNames: [],
      mode: "any",
      shown: ["legacy-fac", "plain-ops"],
    },
  ])(
    "filters cached rows locally for taskKinds: $label",
    ({ taskKinds, labelNames, mode, shown }) => {
      testState.isPlaceholderData = true;
      testState.tasks = [
        { ...labelledTask("factory-ops", ["Ops"]), kind: "factory" },
        {
          ...taskLight("factory-only", "factory-only", "traycer/gui-app"),
          kind: "factory",
        },
        { ...labelledTask("plain-ops", ["Ops"]), kind: "task" },
        { ...labelledTask("legacy-fac", ["factory"]), kind: "task" },
        {
          ...taskLight("local-only", "local-only", "traycer/gui-app"),
          home: "local",
          kind: "factory",
        },
        phaseTask("phase-row"),
      ];
      testState.response = { tasks: testState.tasks, hasMore: false };

      render(
        <HistoryQueryHarness
          search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            taskKinds,
            labelNames,
            labelMode: mode,
          })}
        />,
      );

      const titles = screen
        .getByRole("status", { name: "History titles" })
        .textContent.split("|")
        .filter((title) => title.length > 0)
        .sort();
      expect(titles).toEqual([...shown]);
    },
  );

  it.each(["editor", "owner"] as const)(
    "lists a direct %s grant outside joined homes without restoring a lost team task",
    (role) => {
      const unavailableTaskIds = new Set(["epic-alpha", "epic-beta"]);
      testState.tasks = testState.tasks.map((row) => {
        const epic = row.epic;
        if (!epic?.light) throw new Error("Expected an epic");
        const permission =
          epic.light.id === "epic-alpha"
            ? { accessType: "direct" as const, role, userId: "user-1" }
            : {
                accessType: "organization" as const,
                role,
                organizationId: "team",
              };
        return {
          ...row,
          epic: {
            ...epic,
            light: { ...epic.light, createdBy: "maya" },
            permission: { ...permission, grantedBy: "maya", grantedAt: 1 },
          },
          taskHome: {
            taskId: epic.light.id,
            homeEnvironmentId: "foreign",
            homeRevision: "1",
          },
        };
      });
      testState.response = { tasks: testState.tasks, hasMore: false };
      render(
        <TaskEnvironmentContext
          value={{ joined: [], byTask: new Map(), unavailableTaskIds }}
        >
          <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />
        </TaskEnvironmentContext>,
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("Alpha workbench");
    },
  );

  it("drops a revoked task during debounce and while waiting for the replacement page", () => {
    function view(query: string, unavailableTaskIds: Set<string>) {
      return (
        <TaskEnvironmentContext
          value={{ joined: [], byTask: new Map(), unavailableTaskIds }}
        >
          <HistoryQueryHarness
            search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, { query })}
          />
        </TaskEnvironmentContext>
      );
    }
    const { rerender } = render(view("", new Set()));
    const titles = screen.getByRole("status", { name: "History titles" });
    expect(titles.textContent).toContain("Beta search flow");
    const revoked = new Set(["epic-beta"]);
    rerender(view("beta", revoked));
    expect(titles.textContent).toBe("");
    testState.isPlaceholderData = true;
    rerender(view("", revoked));
    expect(titles.textContent).toBe("Alpha workbench");
  });

  it("locally narrows existing rows while a new search query is debouncing", () => {
    const { rerender } = render(
      <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />,
    );

    expect(screen.getByTestId("pending").textContent).toBe("false");
    expect(screen.getByTestId("fetching").textContent).toBe("false");
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow|Alpha workbench");

    rerender(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "beta ",
        })}
      />,
    );

    expect(screen.getByTestId("pending").textContent).toBe("false");
    expect(screen.getByTestId("fetching").textContent).toBe("true");
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow");
  });

  it("preserves the central last-viewed row order", () => {
    testState.tasks = [
      taskLight("epic-beta", "Beta search flow", "traycer/server"),
      taskLight("epic-alpha", "Alpha workbench", "traycer/gui-app"),
    ];
    testState.response = { tasks: testState.tasks, hasMore: false };

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          sort: "last-viewed",
          sortExplicit: true,
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow|Alpha workbench");
  });

  it("does not expose stale facet counts while projecting placeholder rows", () => {
    testState.response = {
      tasks: testState.tasks,
      hasMore: false,
      facets: {
        repos: [
          {
            repoIdentifier: { owner: "traycer", repo: "gui-app" },
            count: 37,
          },
        ],
        workspaces: [
          {
            workspaceIdentifier: {
              hostId: "host-1",
              workspacePath: "/Users/me/gui-app",
            },
            count: 37,
          },
        ],
        ownershipScopes: [
          { value: "mine", count: 37 },
          { value: "shared", count: 2 },
        ],
      },
    };
    testState.isFetching = true;
    testState.isPlaceholderData = true;

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          ownershipScopes: ["shared"],
        })}
      />,
    );

    expect(screen.getByTestId("repo-facets").textContent).toBe("");
    expect(screen.getByTestId("workspace-facets").textContent).toBe("");
    expect(screen.getByTestId("ownership-facets").textContent).toBe("");
  });

  it.each(["84", "#84", "PR #84"])(
    "unions a task matched by PR number %s via id fetch",
    (query) => {
      testState.activityWorktrees = [worktreeWithPullRequest(84)];
      testState.taskContexts = new Map([
        [
          "epic-beta",
          taskLight("epic-beta", "Beta search flow", "traycer/server"),
        ],
      ]);

      render(
        <HistoryQueryHarness
          search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            query,
          })}
        />,
      );

      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("Beta search flow");
    },
  );

  it("keeps pagination available for a settled PR query", () => {
    testState.hasNextPage = true;
    testState.activityWorktrees = [worktreeWithPullRequest(84)];
    testState.taskContexts = new Map([
      [
        "epic-beta",
        taskLight("epic-beta", "Beta search flow", "traycer/server"),
      ],
    ]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "#84",
        })}
      />,
    );

    expect(screen.getByTestId("has-next-page").textContent).toBe("true");
  });

  it("unions a task matched by its worktree branch via id fetch", () => {
    testState.worktreeIndex = [worktreeWithPullRequest(84)];
    testState.taskContexts = new Map([
      [
        "epic-beta",
        taskLight("epic-beta", "Beta search flow", "traycer/server"),
      ],
    ]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "task-history",
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow");
  });

  it("unions a task matched by its worktree directory name via id fetch", () => {
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        branch: null,
        worktreePath: "/worktrees/slot-rework-v2",
      },
    ];
    testState.taskContexts = new Map([
      [
        "epic-beta",
        taskLight("epic-beta", "Beta search flow", "traycer/server"),
      ],
    ]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "slot-rework-v2",
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow");
  });

  it("appends branch-matched extras without hijacking the cloud title search", () => {
    // "flow" is a real title match for epic-beta on the cloud side AND a
    // branch match for epic-alpha's worktree. Both must appear: server rows
    // first, id-fetched extras appended.
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        branch: "flow-experiments",
        owners: [
          {
            epicId: "epic-alpha",
            ownerKind: "chat",
            ownerId: "chat-1",
            updatedAt: 1,
          },
        ],
      },
    ];
    testState.taskContexts = new Map([
      [
        "epic-alpha",
        taskLight("epic-alpha", "Alpha workbench", "traycer/gui-app"),
      ],
    ]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "flow",
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow|Alpha workbench");
  });

  it("orders filtered Recent results across the cloud page and branch-matched union", async () => {
    const recentAt = (hour: number, minute: number): number =>
      Date.parse(
        `2026-04-22T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`,
      );
    testState.tasks = [
      taskLightWithRecentAt(
        "cloud-a",
        "rank cloud A",
        "traycer/gui-app",
        recentAt(11, 5),
      ),
      taskLightWithRecentAt(
        "cloud-b",
        "rank cloud B",
        "traycer/server",
        recentAt(11, 20),
      ),
    ];
    testState.response = { tasks: testState.tasks, hasMore: false };
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        branch: "rank-extras",
        owners: [
          {
            epicId: "context-extra",
            ownerKind: "chat",
            ownerId: "chat-extra",
            updatedAt: 1,
          },
        ],
      },
    ];
    testState.taskContexts = new Map([
      [
        "context-extra",
        taskLightWithUpdatedAt(
          "context-extra",
          "rank extra",
          "traycer/local",
          recentAt(10, 50),
        ),
      ],
    ]);
    // This is the @1.4 sibling map. The row's updatedAt would put the context
    // extra last without it; the viewer activity value puts it between the
    // two cloud rows while remaining later than the task's edit time.
    testState.recentAtByTaskId = new Map([["context-extra", recentAt(11, 10)]]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "rank",
          sort: "recent",
          sortExplicit: true,
        })}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("rank cloud B|rank extra|rank cloud A");
    });
  });

  it("preserves server Recent order when rows omit activity timestamps", async () => {
    // Rows without `recentAt` still arrive in authoritative server activity
    // order. Task edit times can disagree with that order, so fallback sorting
    // corrupts it.
    const serverRecent = taskLightWithUpdatedAt(
      "server-recent",
      "server recent",
      "traycer/gui-app",
      Date.parse("2026-04-22T10:00:00.000Z"),
    );
    const serverOlderActivity = taskLightWithUpdatedAt(
      "server-older-activity",
      "server older activity",
      "traycer/server",
      Date.parse("2026-04-22T11:00:00.000Z"),
    );
    testState.tasks = [serverRecent, serverOlderActivity];
    testState.response = { tasks: testState.tasks, hasMore: false };

    const search = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      sort: "recent",
      sortExplicit: true,
    });
    const { rerender } = render(<HistoryQueryHarness search={search} />);

    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("server recent|server older activity");
    });

    testState.isFetching = true;
    rerender(<HistoryQueryHarness search={search} />);

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("server recent|server older activity");
  });

  it("preserves server Recent order during a fetching text search when recentAt is omitted", async () => {
    // Both rows match, but the exact title should win Fuse relevance and has
    // the newer task edit time. The page order remains the authoritative
    // activity order even while local filtering is active.
    const serverFirst = taskLightWithUpdatedAt(
      "server-first",
      "matching result details",
      "traycer/gui-app",
      Date.parse("2026-04-22T10:00:00.000Z"),
    );
    const strongerMatch = taskLightWithUpdatedAt(
      "stronger-match",
      "match",
      "traycer/server",
      Date.parse("2026-04-22T11:00:00.000Z"),
    );
    testState.tasks = [serverFirst, strongerMatch];
    testState.response = { tasks: testState.tasks, hasMore: false };
    testState.isFetching = true;
    const search = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      query: "match",
      sort: "recent",
      sortExplicit: true,
    });

    render(<HistoryQueryHarness search={search} />);

    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("matching result details|match");
    });
  });

  it("dedups a task matched by both the cloud query and a local worktree string", () => {
    testState.worktreeIndex = [
      { ...worktreeWithPullRequest(84), branch: "beta-live" },
    ];
    testState.taskContexts = new Map([
      [
        "epic-beta",
        taskLight("epic-beta", "Beta search flow", "traycer/server"),
      ],
    ]);

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "beta",
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow");
  });

  it("lifts an optimistically pinned row above unpinned rows in the settled server order", () => {
    // An optimistic pin patch flips the cached row's bit in place, so the
    // settled (non-projecting) path must partition pinned-first itself
    // instead of trusting the raw cached order, which still reflects the
    // pre-pin state.
    testState.tasks = [
      taskLight("epic-alpha", "Alpha workbench", "traycer/gui-app"),
      {
        ...taskLight("epic-beta", "Beta search flow", "traycer/server"),
        pinned: true,
      },
    ];
    testState.response = { tasks: testState.tasks, hasMore: false };

    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow|Alpha workbench");
  });

  it("floats pinned rows above a higher-relevance unpinned match under relevance sort", () => {
    // Relevance sort + a non-empty query is the only path that routes through
    // prioritizePinnedHistoryItems (use-history-query.ts). That local
    // projection only runs while the cloud query is unsettled, so mark it
    // fetching. The unpinned row is the exact-title match, so Fuse ranks it
    // first; the pin must still lift its (weaker-matching) row above it.
    testState.isFetching = true;
    testState.tasks = [
      taskLight("epic-exact", "search", "traycer/gui-app"),
      {
        ...taskLight("epic-pinned", "Beta search flow", "traycer/server"),
        pinned: true,
      },
    ];
    testState.response = { tasks: testState.tasks, hasMore: false };

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "search",
          sort: "relevance",
        })}
      />,
    );

    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow|search");
  });

  it("surfaces a worktree activity failure for a PR-number search", () => {
    testState.activityError = new Error("Worktree activity probe failed");

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "#84",
        })}
      />,
    );

    expect(screen.getByTestId("error").textContent).toBe(
      "Worktree activity probe failed",
    );
  });

  it("degrades quietly when the worktree host index fails", () => {
    // The base index is enabled for EVERY query, so surfacing its failure
    // would put a worktree error on ordinary title searches. Branch matching
    // is an additive bonus: losing it must cost the cloud results nothing.
    testState.worktreeIndexError = new Error("Worktree index failed");

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "beta",
        })}
      />,
    );

    expect(screen.getByTestId("error").textContent).toBe("");
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Beta search flow");
  });

  it("surfaces a task-context fetch failure", () => {
    testState.worktreeIndex = [worktreeWithPullRequest(84)];
    testState.taskContextsError = new Error("Task contexts failed");

    render(
      <HistoryQueryHarness
        search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "task-history",
        })}
      />,
    );

    expect(screen.getByTestId("error").textContent).toBe(
      "Task contexts failed",
    );
  });

  describe("cloud page pending", () => {
    // `cloudPagePending` is passed through from `isCloudPagePending`,
    // independent of `isFetching` and of whether `tasks`/`items` are empty.
    // The producer this models is the host resolver's caller-owned-tombstone
    // arm - a `{tasks: [], hasMore: false}` page for an account nobody has
    // finished asking about, with `isFetching` already settled false (the
    // follow-up revalidation runs under its own ephemeral query key and is
    // invisible to `isFetching`). A pristine cloud-only page would wait
    // for cloud instead of returning these settled empty rows.
    it("stays true while the local-first revalidation leg is outstanding, even with settled empty rows", () => {
      testState.tasks = [];
      testState.response = { tasks: [], hasMore: false };
      testState.isFetching = false;
      testState.isCloudPagePending = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("fetching").textContent).toBe("false");
      expect(screen.getByTestId("cloud-page-pending").textContent).toBe("true");
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("");
    });

    it("clears once the follow-up settles (or fails)", () => {
      testState.isCloudPagePending = false;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("cloud-page-pending").textContent).toBe(
        "false",
      );
    });
  });

  it("reports fetching while the person's own refresh is in flight", () => {
    testState.isFetching = true;
    testState.isRefreshing = true;

    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    expect(screen.getByTestId("fetching").textContent).toBe("true");
  });

  describe("count pending", () => {
    const countPending = (): string =>
      screen.getByTestId("count-pending").textContent;

    it("is false for a settled page", () => {
      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(countPending()).toBe("false");
    });

    it("is true while a new query debounces, though the cached rows project locally", () => {
      const { rerender } = render(
        <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />,
      );

      rerender(
        <HistoryQueryHarness
          search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            query: "beta ",
          })}
        />,
      );

      expect(screen.getByTestId("pending").textContent).toBe("false");
      expect(countPending()).toBe("true");
    });

    it("is true while placeholder data answers the previous request", () => {
      testState.isFetching = true;
      testState.isPlaceholderData = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("pending").textContent).toBe("false");
      expect(countPending()).toBe("true");
    });

    it("stays false through a same-query background refresh", () => {
      testState.isFetching = true;
      testState.isPlaceholderData = false;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("fetching").textContent).toBe("false");
      expect(countPending()).toBe("false");
    });

    it("is true while the query has no data yet", () => {
      testState.queryIsPending = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(countPending()).toBe("true");
    });

    it("is true while the cloud page's follow-up is outstanding", () => {
      testState.isCloudPagePending = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(countPending()).toBe("true");
    });

    it("is true while task-context hydration is outstanding", () => {
      testState.taskContextsFetching = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("pending").textContent).toBe("false");
      expect(countPending()).toBe("true");
    });

    it("is false for a refused initial leg, whatever the never-run query reports", () => {
      testState.initialLegRefused = true;
      testState.queryIsPending = true;
      testState.isPlaceholderData = true;

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(countPending()).toBe("false");
    });
  });

  describe("searching", () => {
    const searching = (): string => screen.getByTestId("searching").textContent;
    const typed = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      query: "beta",
    });

    it("is true while a typed query debounces", () => {
      const { rerender } = render(
        <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />,
      );

      rerender(<HistoryQueryHarness search={typed} />);

      expect(searching()).toBe("true");
    });

    it.each([
      {
        state: "fetches with placeholder data",
        isFetching: true,
        isPlaceholderData: true,
        taskContextsFetching: false,
      },
      {
        state: "hydrates local matches",
        isFetching: false,
        isPlaceholderData: false,
        taskContextsFetching: true,
      },
    ])("is true while a typed query $state", (held) => {
      testState.isFetching = held.isFetching;
      testState.isPlaceholderData = held.isPlaceholderData;
      testState.taskContextsFetching = held.taskContextsFetching;

      render(<HistoryQueryHarness search={typed} />);

      expect(searching()).toBe("true");
    });

    it.each([
      { read: "the list with no query", search: DEFAULT_HISTORY_SEARCH },
      { read: "an already answered query", search: typed },
    ])("is false while $read is re-read", ({ search }) => {
      testState.isFetching = true;

      render(<HistoryQueryHarness search={search} />);

      expect(screen.getByTestId("fetching").textContent).toBe("false");
      expect(searching()).toBe("false");
    });

    it("is false as soon as a typed query is cleared", () => {
      const { rerender } = render(<HistoryQueryHarness search={typed} />);

      rerender(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      // The debounced value still holds the old query.
      expect(screen.getByTestId("fetching").textContent).toBe("true");
      expect(searching()).toBe("false");
    });
  });

  describe("completeness union", () => {
    // `data.completeness` must be the union `useCloudEpicTasksQuery`
    // computes across the first page AND every retained "Show more" tail
    // (`unionCompleteness`/`mergeCompleteness` in
    // `hooks/epics/use-cloud-epic-tasks-query.ts`), never the first page's
    // own `completeness` alone. The mock deliberately gives the first page
    // and the union DIFFERENT statements so a regression that reads
    // `tasksQuery.data.completeness` instead of the hook's `completeness`
    // field would fail this assertion.
    it("exposes the worst-of union rather than the first page's own statement", () => {
      testState.response = {
        tasks: testState.tasks,
        hasMore: false,
        completeness: {
          cloudPage: "settled",
          facets: "server",
          localRows: "none",
          sort: "server",
        },
      };
      testState.completenessOverride = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "truncated",
        sort: "loaded-union",
      };

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("completeness").textContent).toBe(
        "unavailable|partial|truncated|loaded-union",
      );
    });

    it("carries a cached empty page's unavailable statement and is not pending", () => {
      testState.response = {
        tasks: testState.tasks,
        hasMore: false,
        completeness: {
          cloudPage: "unavailable",
          facets: "server",
          localRows: "present",
          sort: "server",
        },
      };
      testState.queryIsPending = true;
      testState.presentsCachedPage = true;
      testState.completenessOverride = {
        cloudPage: "unavailable",
        facets: "server",
        localRows: "present",
        sort: "server",
      };

      render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

      expect(screen.getByTestId("pending").textContent).toBe("false");
      expect(screen.getByTestId("completeness").textContent).toBe(
        "unavailable|server|present|server",
      );
    });

    it("unions a locally-held workspace and repo into the available filter options when the union reports partial facets", () => {
      testState.tasks = [
        taskLight("epic-alpha", "Alpha workbench", "traycer/gui-app"),
      ];
      testState.response = {
        tasks: testState.tasks,
        hasMore: false,
        facets: {
          repos: [
            { repoIdentifier: { owner: "traycer", repo: "gui-app" }, count: 1 },
          ],
          workspaces: [
            {
              workspaceIdentifier: {
                hostId: "host-1",
                workspacePath: "/server-only",
              },
              count: 1,
            },
          ],
          ownershipScopes: [],
        },
      };
      testState.completenessOverride = {
        cloudPage: "unavailable",
        facets: "partial",
        localRows: "truncated",
        sort: "loaded-union",
      };
      testState.worktreeIndex = [
        {
          ...worktreeWithPullRequest(1),
          worktreePath: "/w/local-only",
          branch: "feature/local-only-workspace",
          owners: [
            {
              epicId: "epic-local",
              ownerKind: "chat",
              ownerId: "chat-local",
              updatedAt: 1,
            },
          ],
        },
      ];
      // Local-only labels that sort BEFORE the server counterparts. A fixture
      // that was already alphabetical cannot tell server-first union from a
      // full re-sort, so only this order makes `dedupSortWorkspaces` fail.
      const localTask = taskLight(
        "epic-local",
        "Local only workspace",
        "aaa/local-repo",
      );
      if (localTask.epic === undefined || localTask.epic === null) {
        throw new Error("Expected epic on local task fixture");
      }
      testState.taskContexts = new Map([
        [
          "epic-local",
          {
            ...localTask,
            epic: {
              ...localTask.epic,
              workspaces: [
                {
                  task: null,
                  hostId: "aaa-host",
                  workspacePath: "/aaa-local",
                  createdAt: 0,
                },
              ],
            },
          },
        ],
      ]);

      render(
        <HistoryQueryHarness
          search={patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
            query: "feature/local-only-workspace",
          })}
        />,
      );

      expect(screen.getByTestId("available-workspaces").textContent).toBe(
        "host-1:/server-only|aaa-host:/aaa-local",
      );
      expect(screen.getByTestId("available-repos").textContent).toBe(
        "traycer/gui-app|aaa/local-repo",
      );
    });
  });

  it("answers the same rows with no filter options when the caller draws none", () => {
    testState.response = {
      tasks: testState.tasks,
      hasMore: false,
      facets: {
        repos: [
          { repoIdentifier: { owner: "traycer", repo: "gui-app" }, count: 1 },
        ],
        workspaces: [
          {
            workspaceIdentifier: { hostId: "host-1", workspacePath: "/repo" },
            count: 1,
          },
        ],
        ownershipScopes: [],
      },
    };
    const queried = (filterOptions: boolean) =>
      renderHook(() =>
        useHistoryQuery({
          search: DEFAULT_HISTORY_SEARCH,
          nowMs: Date.now(),
          filterOptions,
        }),
      ).result.current.data;

    const listed = queried(true);
    const bare = queried(false);

    expect(listed?.availableRepos).toEqual(["traycer/gui-app"]);
    expect(listed?.availableWorkspaces).toHaveLength(1);
    expect(bare?.availableRepos).toEqual([]);
    expect(bare?.availableWorkspaces).toEqual([]);
    expect(bare?.items).toEqual(listed?.items);
    expect(bare?.items.map((item) => item.epicId)).toEqual([
      "epic-beta",
      "epic-alpha",
    ]);
  });

  describe("chat-host filter", () => {
    const hostSearch: HistorySearchState = {
      ...DEFAULT_HISTORY_SEARCH,
      chatHosts: ["host-a"],
    };

    it("withholds rows when the first page comes back without the chat-host facet", () => {
      // The cloud tier has no version negotiation of its own: an old server
      // simply drops request keys it does not recognize. A first page that
      // omits the `chatHosts` group is the only evidence of that, and it must
      // fail closed.
      testState.response = {
        tasks: testState.tasks,
        hasMore: false,
        facets: {
          repos: [],
          workspaces: [],
          ownershipScopes: [],
        },
      };
      render(<HistoryQueryHarness search={hostSearch} />);

      expect(screen.getByTestId("chat-host-unsupported").textContent).toBe(
        "true",
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("");
    });

    it("withholds rows when the response carries no facets object at all", () => {
      // This query never carries a cursor - "Show more" pages append through a
      // separate mutation and store - so its response is always a first page.
      // A first page with no facets is a server that never computed them, not
      // a later page that legitimately omits them.
      testState.response = { tasks: testState.tasks, hasMore: false };
      render(<HistoryQueryHarness search={hostSearch} />);

      expect(screen.getByTestId("chat-host-unsupported").textContent).toBe(
        "true",
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("");
    });

    it("serves rows and facet counts when both tiers can apply the filter", () => {
      testState.response = {
        tasks: testState.tasks,
        hasMore: false,
        facets: {
          repos: [],
          workspaces: [],
          ownershipScopes: [],
          chatHosts: [{ hostId: "host-a", count: 2 }],
        },
      };
      render(<HistoryQueryHarness search={hostSearch} />);

      expect(screen.getByTestId("chat-host-unsupported").textContent).toBe(
        "false",
      );
      expect(screen.getByTestId("chat-host-facets").textContent).toBe(
        "host-a:2",
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("Beta search flow|Alpha workbench");
    });

    it("host-filters an id-fetched worktree match instead of dropping the local search", () => {
      // A branch name lives only in local worktree metadata, so this row can
      // only arrive through the id-fetched union - which never passed the
      // server's host filter. The row carries its own visible chat hosts, so
      // the filter is re-applied here rather than the whole local arm being
      // switched off (which would make branch search silently return nothing
      // whenever a host was selected).
      const onHost = taskLight("epic-local", "Local only", "traycer/gui-app");
      testState.taskContexts = new Map([
        ["epic-local", { ...onHost, chatHostIds: ["host-a"] }],
      ]);
      testState.worktreeIndex = [
        {
          ...worktreeWithPullRequest(1),
          worktreePath: "/w/histogram",
          branch: "feature/histogram",
          owners: [
            {
              epicId: "epic-local",
              ownerKind: "chat",
              ownerId: "chat-local",
              updatedAt: 1,
            },
          ],
        },
      ];
      testState.response = {
        tasks: [],
        hasMore: false,
        facets: {
          repos: [],
          workspaces: [],
          ownershipScopes: [],
          chatHosts: [{ hostId: "host-a", count: 1 }],
        },
      };

      const { rerender } = render(
        <HistoryQueryHarness
          search={{ ...hostSearch, query: "feature/histogram" }}
        />,
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("Local only");

      // The same search against a host the row does NOT have drops it.
      rerender(
        <HistoryQueryHarness
          search={{
            ...hostSearch,
            chatHosts: ["host-z"],
            query: "feature/histogram",
          }}
        />,
      );
      expect(
        screen.getByRole("status", { name: "History titles" }).textContent,
      ).toBe("");
    });
  });

  // `epic.getTaskContexts` is a CLOUD spend for the ids an id-fetched
  // worktree/PR match surfaces. `currentUserId` is the WIDENED identity
  // (`unverified` resolves one too, so History keeps rendering this
  // machine's own epics), so it cannot double as this batch's authorization -
  // the hook must gate `enabled` on `authorizesCloudCapability` separately.
  it("gates the task-context batch's enabled flag on the cloud-authorization verdict, not on search activity", () => {
    useAuthStore.setState({ status: "unverified" });
    const { rerender } = render(
      <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />,
    );
    expect(testState.taskContextsEnabledCalls.at(-1)).toBe(false);

    useAuthStore.setState({ status: "signed-in" });
    rerender(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);
    expect(testState.taskContextsEnabledCalls.at(-1)).toBe(true);
  });

  // `useCloudEpicTasksQuery`'s `initialLegRefused` maps to a SETTLED
  // empty result, not `undefined` (which every render site here treats as
  // still loading). Ahead of the `tasksQuery.data === undefined` guard in the
  // `data` memo for exactly that reason - the refusal PRODUCES that
  // `undefined`, so checking it first would misread the refusal as a load in
  // progress and never reach `hostRequiresCloudToList` at all.
  it("settles to an empty, non-pending page and flags hostRequiresCloudToList when the initial leg is refused", () => {
    testState.initialLegRefused = true;
    // The underlying TanStack query for a refused leg is disabled and reports
    // `isPending: true` forever - this models that, so the assertion below
    // proves `useHistoryQuery` overrides it rather than merely inheriting an
    // already-false value from the mock. Passing through the pending state
    // would leave the loading skeleton on screen forever.
    testState.queryIsPending = true;
    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    expect(screen.getByTestId("host-requires-cloud-to-list").textContent).toBe(
      "true",
    );
    expect(screen.getByTestId("pending").textContent).toBe("false");
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("");
  });

  it("shows the cached page when the initial leg is refused, and still refuses without one", () => {
    testState.initialLegRefused = true;
    testState.queryIsPending = true;
    testState.presentsCachedPage = true;
    testState.tasks = [taskLight("cached-epic", "Cached title", "traycer/app")];
    testState.response = { tasks: testState.tasks, hasMore: false };

    const { unmount } = render(
      <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />,
    );

    expect(screen.getByTestId("host-requires-cloud-to-list").textContent).toBe(
      "false",
    );
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("Cached title");
    unmount();

    testState.presentsCachedPage = false;
    render(<HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />);

    expect(screen.getByTestId("host-requires-cloud-to-list").textContent).toBe(
      "true",
    );
    expect(
      screen.getByRole("status", { name: "History titles" }).textContent,
    ).toBe("");
  });

  // The drawer is now the ONLY History warmer on the phone (the tray epics
  // source no longer mounts there, and the epic-tab route loader skips its
  // History prefetch under `isMobileApp()`) - so its `useHistoryQuery` call
  // must derive the exact same cloud request the History surface's own call
  // does for the default search. If it did not, TanStack would key the two
  // under different cache entries and opening History after the drawer
  // warmed it would issue a second fetch instead of reading what is already
  // there.
  it("derives the same cloud request as the drawer and the History surface for the default search", () => {
    render(
      <>
        {/* Mirrors SidebarTaskHistory's call (sidebar-task-history.tsx): nowMs is
            always null there. */}
        <HistoryQueryHarness search={DEFAULT_HISTORY_SEARCH} />
        {/* Mirrors the History surface's call (epics-list-panel.tsx): a real
            sampled `nowMs`, which must NOT be part of the derived request -
            it only feeds local row projection, never the cloud query. */}
        <HistorySurfaceHarness
          search={DEFAULT_HISTORY_SEARCH}
          // Deliberately NOT the mocked Date.now() (12:00:00): a real sampled
          // clock reading differs from whatever the drawer's fallback would
          // compute, and the two requests must still match despite that.
          nowMs={Date.parse("2026-04-22T12:05:00.000Z")}
        />
      </>,
    );

    expect(testState.requestCalls).toHaveLength(2);
    expect(testState.requestCalls[0]).toEqual(testState.requestCalls[1]);
  });

  describe("created-desc sort admission", () => {
    const createdSearch = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      sort: "created-desc",
      sortExplicit: true,
    });

    it("requests and returns recent when epic.listTasks is absent from the negotiated manifest", () => {
      testState.listTasksVersion = false;
      const { result } = renderHook(() =>
        useHistoryQuery({
          search: createdSearch,
          nowMs: null,
          filterOptions: true,
        }),
      );

      expect(testState.requestCalls.at(-1)?.sort).toBe("recent");
      expect(result.current.sort).toBe("recent");
      expect(result.current.createdSortAvailable).toBe(false);
    });

    it("requests created-desc on a host at epic.listTasks 1.11", () => {
      testState.listTasksVersion = { major: 1, minor: 11 };
      const { result } = renderHook(() =>
        useHistoryQuery({
          search: createdSearch,
          nowMs: null,
          filterOptions: true,
        }),
      );

      expect(testState.requestCalls.at(-1)?.sort).toBe("created-desc");
      expect(result.current.sort).toBe("created-desc");
      expect(result.current.createdSortAvailable).toBe(true);
    });
  });

  it("routes context hydration through the serving computer and keeps that peer on the row", async () => {
    settleProcessHostRpcTierPlan(poolEntry);
    const contextHostId = "history-context-computer";
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: contextHostId,
          kind: "local",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      localHostId: contextHostId,
      readyComputers: [contextHostId],
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: contextHostId,
    });
    const contextEpicId = "context-peer-extra";
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        branch: "context-peer-branch",
        owners: [
          {
            epicId: contextEpicId,
            ownerKind: "chat",
            ownerId: "context-peer-chat",
            updatedAt: 1,
          },
        ],
      },
    ];
    testState.taskContexts = new Map([
      [
        contextEpicId,
        taskLight(contextEpicId, "Context peer row", "traycer/gui-app"),
      ],
    ]);

    const { result } = renderHook(() =>
      useHistoryQuery({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "context-peer-branch",
        }),
        nowMs: null,
        filterOptions: true,
      }),
    );

    await waitFor(() => {
      expect(testState.taskContextsEnabledCalls.at(-1)).toBe(true);
      expect(testState.taskContextsHostIdCalls.at(-1)).toBe(contextHostId);
      expect(result.current.data?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            epicId: contextEpicId,
            listedByPeerId: contextHostId,
          }),
        ]),
      );
    });
  });

  it.each([
    ["refreshes task contexts through the serving computer", true],
    ["leaves task contexts alone while no computer serves them", false],
  ])("%s", async (_title, computerServes) => {
    settleProcessHostRpcTierPlan(poolEntry);
    const contextHostId = "history-context-computer";
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: contextHostId,
          kind: "local",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      localHostId: contextHostId,
      readyComputers: computerServes ? [contextHostId] : [],
    });
    testState.worktreeIndex = [
      {
        ...worktreeWithPullRequest(84),
        branch: "context-refresh-branch",
        owners: [
          {
            epicId: "context-refresh-extra",
            ownerKind: "chat",
            ownerId: "context-refresh-chat",
            updatedAt: 1,
          },
        ],
      },
    ];
    const { result } = renderHook(() =>
      useHistoryQuery({
        search: patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
          query: "context-refresh-branch",
        }),
        nowMs: null,
        filterOptions: true,
      }),
    );
    await waitFor(() => {
      expect(testState.taskContextsEnabledCalls.at(-1)).toBe(computerServes);
      expect(result.current.localContextMatchKey).toBe(
        '["context-refresh-extra"]',
      );
    });

    await act(() => result.current.refetch());

    expect(testState.refetch).toHaveBeenCalledTimes(1);
    expect(testState.refetchTaskContexts).toHaveBeenCalledTimes(
      computerServes ? 1 : 0,
    );
  });

  it("uses @1.6 ownerEnvironmentId on worktree context extras to exclude foreign-owned team shares from Team A, and withholds unverified extras on @1.5 peers", async () => {
    testState.environments = [
      {
        id: "personal",
        directoryId: "env_PERSONAL",
        ownerId: "user-1",
        bucket: "personal",
        label: "Personal",
        hostId: null,
      },
      {
        id: "env_TEAM_A",
        directoryId: "env_TEAM_A",
        ownerId: "team-a",
        bucket: "team",
        label: "Team A",
        hostId: null,
      },
    ];
    testState.tasks = [];
    testState.response = { tasks: [], hasMore: false };
    testState.fetchAllPages.mockResolvedValue([]);
    testState.worktreeIndex = [
      {
        worktreePath: "/worktrees/foreign-shared",
        repoLabel: "traycer/gui-app",
        repoIdentifier: { owner: "traycer", repo: "gui-app" },
        branch: "feature/foreign-shared",
        inUse: false,
        uncommittedCount: 0,
        gitRemovable: false,
        scripts: null,
        lastActivityAt: null,
        owners: [
          {
            epicId: "epic-foreign-shared",
            ownerKind: "chat",
            ownerId: "chat-1",
            updatedAt: 1,
          },
          {
            epicId: "epic-legacy-team-a",
            ownerKind: "chat",
            ownerId: "chat-2",
            updatedAt: 1,
          },
        ],
        branchStatus: null,
        createdAt: null,
        prState: null,
        prNumber: null,
        prUrl: null,
        mergedHeadShaMatches: false,
        submodules: [],
        atBaseCommit: false,
      },
    ];
    const teamGrant = {
      role: "editor" as const,
      accessType: "organization" as const,
      organizationId: "team-a",
      grantedBy: "user-2",
      grantedAt: 1,
    };
    const foreignBase = taskLight(
      "epic-foreign-shared",
      "Unrelated Title",
      "traycer/gui-app",
    );
    const legacyBase = taskLight(
      "epic-legacy-team-a",
      "Other Title",
      "traycer/gui-app",
    );
    if (
      foreignBase.epic === null ||
      foreignBase.epic === undefined ||
      legacyBase.epic === null ||
      legacyBase.epic === undefined
    ) {
      throw new Error("Expected epic fixtures");
    }
    const foreignTask: ListTaskLight = {
      ...foreignBase,
      ownerEnvironmentId: "env_FOREIGN",
      epic: { ...foreignBase.epic, permission: teamGrant },
    };
    const legacyTeamTask: ListTaskLight = {
      ...legacyBase,
      epic: { ...legacyBase.epic, permission: teamGrant },
    };
    testState.taskContexts = new Map([
      ["epic-foreign-shared", foreignTask],
      ["epic-legacy-team-a", legacyTeamTask],
    ]);

    // 1. @1.6 answered ownership: foreign-owned row is excluded from Team A, legacy Team A row matches.
    testState.ownerEnvironmentAnsweredTaskIds = new Set([
      "epic-foreign-shared",
      "epic-legacy-team-a",
    ]);
    const search = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      query: "foreign-shared",
      environmentIds: ["env_TEAM_A"],
    });
    const { result, rerender } = renderHook(
      ({ nextSearch }: { readonly nextSearch: HistorySearchState }) =>
        useHistoryQuery({
          search: nextSearch,
          nowMs: Date.now(),
          filterOptions: true,
        }),
      { initialProps: { nextSearch: search } },
    );

    expect(result.current.data?.items.map((item) => item.epicId)).toEqual([
      "epic-legacy-team-a",
    ]);
    const allV16 = await result.current.fetchAllItems(
      new AbortController().signal,
    );
    expect(allV16?.map((item) => item.epicId)).toEqual(["epic-legacy-team-a"]);

    // 2. Old @1.5 peer (no ownerEnvironmentIdByTaskId): withhold unverified extras fail-closed.
    testState.ownerEnvironmentAnsweredTaskIds = new Set();
    testState.taskContexts = new Map([
      [
        "epic-foreign-shared",
        { ...foreignTask, ownerEnvironmentId: undefined },
      ],
      ["epic-legacy-team-a", legacyTeamTask],
    ]);
    rerender({ nextSearch: { ...search } });
    expect(result.current.data?.items).toEqual([]);
    const allV15 = await result.current.fetchAllItems(
      new AbortController().signal,
    );
    expect(allV15).toEqual([]);
  });

  it("keeps isCountPending true while an environment filter is active and the directory has not answered", () => {
    testState.environmentsAnswered = false;
    const search = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
      environmentIds: ["env_TEAM_A"],
    });
    const { result, rerender } = renderHook(
      ({ nextSearch }: { readonly nextSearch: HistorySearchState }) =>
        useHistoryQuery({
          search: nextSearch,
          nowMs: Date.now(),
          filterOptions: true,
        }),
      { initialProps: { nextSearch: search } },
    );

    expect(result.current.isCountPending).toBe(true);

    testState.environmentsAnswered = true;
    rerender({ nextSearch: { ...search } });
    expect(result.current.isCountPending).toBe(false);
  });
});

/**
 * Project an optional list of already-formatted parts into one assertable
 * string. Every readout below is the same "map then join, or say nothing"
 * shape. Sharing the fallback keeps the harness under its complexity limit.
 */
function joined(
  parts: ReadonlyArray<string> | undefined,
  fallback: string,
): string {
  return parts === undefined ? fallback : parts.join("|");
}

function HistoryQueryHarness(props: {
  readonly search: HistorySearchState;
}): ReactElement {
  const result = useHistoryQuery({
    search: props.search,
    nowMs: null,
    filterOptions: true,
  });
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          void result.refetch();
        }}
      >
        Refresh
      </button>
      <button
        type="button"
        onClick={() => {
          void result.refetchTasks(0);
        }}
      >
        Refresh tasks
      </button>
      <div data-testid="pending">{String(result.isPending)}</div>
      <div data-testid="fetching">{String(result.isFetching)}</div>
      <div data-testid="searching">{String(result.isSearching)}</div>
      <div data-testid="host-requires-cloud-to-list">
        {String(result.data?.hostRequiresCloudToList ?? false)}
      </div>
      <div data-testid="error">{result.error?.message ?? ""}</div>
      <div data-testid="organization-state">
        {joined(
          result.data?.items.map(
            (item) =>
              `${item.epicId}:${item.organization?.labels.map((label) => label.name).join(",") ?? ""}`,
          ),
          "",
        )}
      </div>
      <div data-testid="has-next-page">{String(result.hasNextPage)}</div>
      <div role="status" aria-label="History titles">
        {joined(
          result.data?.items.map((item) => item.title),
          "",
        )}
      </div>
      <div data-testid="repo-facets">
        {joined(
          result.data?.facets.repos.map(
            (facet) => `${facet.label}:${facet.count}`,
          ),
          "",
        )}
      </div>
      <div data-testid="workspace-facets">
        {joined(
          result.data?.facets.workspaces.map(
            (facet) =>
              `${facet.workspace.hostId}:${facet.workspace.workspacePath}:${facet.count}`,
          ),
          "",
        )}
      </div>
      <div data-testid="chat-host-unsupported">
        {String(result.data?.chatHostFilterUnsupported ?? false)}
      </div>
      <div data-testid="chat-host-facets">
        {joined(
          result.data?.facets.chatHosts?.map(
            (facet) => `${facet.hostId}:${facet.count}`,
          ),
          "none",
        )}
      </div>
      <div data-testid="ownership-facets">
        {joined(
          result.data?.facets.ownershipScopes.map(
            (facet) => `${facet.value}:${facet.count}`,
          ),
          "",
        )}
      </div>
      <div data-testid="count-pending">{String(result.isCountPending)}</div>
      <div data-testid="cloud-page-pending">
        {String(result.cloudPagePending)}
      </div>
      <div data-testid="completeness">
        {(() => {
          const completeness = result.data?.completeness;
          if (completeness === null || completeness === undefined) return "";
          return [
            completeness.cloudPage,
            completeness.facets,
            completeness.localRows,
            completeness.sort,
          ].join("|");
        })()}
      </div>
      <div data-testid="available-workspaces">
        {joined(
          result.data?.availableWorkspaces.map(
            (workspace) => `${workspace.hostId}:${workspace.workspacePath}`,
          ),
          "",
        )}
      </div>
      <div data-testid="available-repos">
        {joined(result.data?.availableRepos, "")}
      </div>
    </div>
  );
}

/** Mirrors the History surface's call shape (`epics-list-panel.tsx`): a real
 * `nowMs` rather than the drawer's hardcoded `null`. Renders nothing - this
 * harness exists only to drive `useHistoryQuery` a second, independent time
 * so its derived request can be compared against `HistoryQueryHarness`'s. */
function HistorySurfaceHarness(props: {
  readonly search: HistorySearchState;
  readonly nowMs: number;
}): null {
  useHistoryQuery({
    search: props.search,
    nowMs: props.nowMs,
    filterOptions: true,
  });
  return null;
}

function taskLight(id: string, title: string, repo: string): ListTaskLight {
  const [owner, repoName] = repo.split("/");
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
        updatedAt: Date.parse("2026-04-22T11:00:00.000Z"),
        createdBy: "user-1",
        version: "1.0.0",
      },
      permission: null,
      repos: [
        {
          task: { taskId: id, taskType: "epic" },
          repoIdentifier: {
            owner,
            repo: repoName,
          },
          createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
          createdBy: "user-1",
        },
      ],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

function taskLightWithRecentAt(
  id: string,
  title: string,
  repo: string,
  recentAt: number,
): ListTaskLight {
  return { ...taskLight(id, title, repo), recentAt };
}

function taskLightWithUpdatedAt(
  id: string,
  title: string,
  repo: string,
  updatedAt: number,
): ListTaskLight {
  const task = taskLight(id, title, repo);
  const epic = task.epic;
  if (epic === null || epic === undefined || epic.light === null) {
    throw new Error("Expected an epic light test fixture");
  }
  return {
    ...task,
    epic: {
      ...epic,
      light: { ...epic.light, updatedAt },
    },
  };
}

function taskLightWithOrganization(
  id: string,
  title: string,
  repo: string,
  organization: TaskOrganization,
): ListTaskLight & { readonly organization: TaskOrganization } {
  return { ...taskLight(id, title, repo), organization };
}

function labelledTask(
  id: string,
  labelNames: readonly string[],
): ListTaskLight {
  return taskLightWithOrganization(id, id, "traycer/gui-app", {
    labels: labelNames.map((name) => taskLabel(`${id}:${name}`, name)),
    appearance: { taskId: id, version: "1", color: null, icon: null },
    group: null,
  });
}

function phaseTask(id: string): ListTaskLight {
  return {
    epic: null,
    phase: {
      light: {
        id,
        title: id,
        userQuery: "",
        phaseLength: 1,
        status: "draft",
        createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
        updatedAt: Date.parse("2026-04-22T11:00:00.000Z"),
        createdBy: "user-1",
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    kind: "factory",
  };
}

function taskLabel(labelId: string, name: string): TaskLabel {
  return {
    ownerId: "user-1",
    labelId,
    kind: "custom",
    systemKey: null,
    name,
    color: "#112233",
    version: "1",
    assignmentId: `${labelId}-assignment`,
  };
}

function worktreeWithPullRequest(prNumber: number): WorktreeHostEntryV12 {
  return {
    worktreePath: "/worktrees/task-history",
    repoLabel: "traycer/gui-app",
    repoIdentifier: { owner: "traycer", repo: "gui-app" },
    branch: "task-history",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [
      {
        epicId: "epic-beta",
        ownerKind: "chat",
        ownerId: "chat-1",
        updatedAt: 1,
      },
    ],
    branchStatus: null,
    createdAt: null,
    prState: "open",
    prNumber,
    prUrl: `https://github.com/traycer/gui-app/pull/${prNumber}`,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
  };
}
