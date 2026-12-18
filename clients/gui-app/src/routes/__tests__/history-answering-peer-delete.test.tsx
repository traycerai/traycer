import {
  USER_ID,
  TEAM_HOST_ID,
  PERSONAL_HOST_ID,
  emptyLocalHistory,
  personalHost,
  teamHost,
  mountServingPeer,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  localHistoryTaskLight,
  settledPoolHistoryPage,
  renderHistoryPanel,
  renderHistoryPanelWithSearch,
  CONTEXT_CLOUD_ROW_ID,
  CONTEXT_LOCAL_ROW_ID,
  CONTEXT_HISTORY_BRANCH,
  MIXED_HISTORY_IDS,
  LOST_DELETE_REPLY,
  mixedDeleteCases,
  receivedUnsupportedMethodError,
  mixedHistoryMessenger,
  contextHistoryMessenger,
  expectTeamContextLookups,
  waitForDeleteConfirmationReady,
  expectHistorySearchQuery,
  findBatchDeleteMutation,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { type LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import {
  type GetTaskContextsResponse,
  type ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { parseHistorySearch } from "@/lib/history-search";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { toast } from "sonner";
import {
  HOST_UNKNOWN_OUTCOME_NOTICE,
  HOST_UNSUPPORTED_MESSAGE,
} from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys";
import * as rowPeer from "@/lib/history-composition/history-row-peer";
import {
  completeLocalHistoryRead,
  computerLocalDeleteSuccess,
  computerWorktreeEntryAt16,
  computerWorktreePageAt17,
  computerPinAcknowledgementAt11,
  poolDeleteSuccess,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { OWNER_HOST_UNREACHABLE_NOTICE } from "@/lib/owner-host-write-error-toast";

describe("History routes its loader, hook, and retained pages through one answering peer", () => {
  it.each(mixedDeleteCases)(
    "$name",
    async ({
      failingPeerIds,
      summary,
      description,
      unknownCount,
      unsupportedComputer,
      expectedResults,
    }) => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const ids = MIXED_HISTORY_IDS;
      const messenger = mixedHistoryMessenger(
        "history-mixed-delete-request",
        failingPeerIds,
        unsupportedComputer,
        undefined,
      );
      const binding = await makeBinding(
        queryClient,
        messenger,
        TEAM_HOST_ID,
        undefined,
      );
      recordNegotiatedHostManifest(TEAM_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
        "epic.localHistory.read": { major: 1, minor: 0 },
        "epic.batchDelete": { major: 1, minor: 1 },
        "worktree.listAllForHost": { major: 1, minor: 7 },
      });
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
        "epic.batchDelete": { major: 1, minor: 1 },
      });
      await mountServingPeer(
        { kind: "computer", hostId: TEAM_HOST_ID },
        [],
        TEAM_HOST_ID,
      );
      const warning = vi.spyOn(toast, "warning");
      const noticesBefore = toast.getToasts().length;
      const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
      renderHistoryPanel(queryClient, binding);
      await waitFor(() =>
        expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(3),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select history items" }),
      );
      for (const id of ids)
        fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      expect(await screen.findByText("Delete 3 tasks?")).toBeTruthy();
      await waitForDeleteConfirmationReady();
      fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
      await waitFor(() => {
        expect(
          queryClient
            .getMutationCache()
            .getAll()
            .find(
              (mutation) =>
                mutation.options.mutationKey?.[0] === "epic.batchDelete",
            )?.state.status,
        ).toBe("success");
        expect(warning).toHaveBeenCalledWith(summary, { description });
        expect(
          toast
            .getToasts()
            .slice(noticesBefore)
            .filter(
              (notice) =>
                "title" in notice && notice.title === LOST_DELETE_REPLY,
            ),
        ).toHaveLength(unknownCount);
      });

      const requests = messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        }))
        .sort((left, right) => left.hostId.localeCompare(right.hostId));
      expect(requests).toEqual(
        [
          {
            hostId: POOL_HOST_ID,
            ids: ["personal-cloud-row", "team-shared-cloud-row"],
          },
          { hostId: TEAM_HOST_ID, ids: ["computer-local-row"] },
        ].sort((left, right) => left.hostId.localeCompare(right.hostId)),
      );
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .find(
            (mutation) =>
              mutation.options.mutationKey?.[0] === "epic.batchDelete",
          )?.state.data,
      ).toEqual({ results: expectedResults });
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.scope(TEAM_HOST_ID),
      });
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.scope(POOL_HOST_ID),
      });
    },
  );

  it.each([
    {
      code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
      expectedResults: [
        { taskId: "computer-local-row", success: true, home: "local" },
      ],
    },
    {
      code: "E_WRITE_NOT_STARTED",
      expectedResults: [
        {
          taskId: "personal-cloud-row",
          success: false,
          errorMessage: "Couldn't delete tasks.",
        },
        {
          taskId: "team-shared-cloud-row",
          success: false,
          errorMessage: "Couldn't delete tasks.",
        },
        { taskId: "computer-local-row", success: true, home: "local" },
      ],
    },
  ] as const)(
    "keeps the exact pool $code answer distinct beside a known History delete",
    async ({ code, expectedResults }) => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const requestId = `history-pool-delete-${code}`;
      const messenger = mixedHistoryMessenger(requestId, [], false, code);
      const binding = await makeBinding(
        queryClient,
        messenger,
        TEAM_HOST_ID,
        undefined,
      );
      recordNegotiatedHostManifest(TEAM_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
        "epic.localHistory.read": { major: 1, minor: 0 },
        "epic.batchDelete": { major: 1, minor: 1 },
        "worktree.listAllForHost": { major: 1, minor: 7 },
      });
      recordNegotiatedHostManifest(POOL_HOST_ID, {
        "epic.listTasks": { major: 1, minor: 11 },
        "epic.batchDelete": { major: 1, minor: 1 },
      });
      await mountServingPeer(
        { kind: "computer", hostId: TEAM_HOST_ID },
        [],
        TEAM_HOST_ID,
      );
      const warning = vi.spyOn(toast, "warning");
      const noticesBefore = toast.getToasts().length;
      const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
      renderHistoryPanel(queryClient, binding);
      await waitFor(() =>
        expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(3),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select history items" }),
      );
      for (const id of MIXED_HISTORY_IDS)
        fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
      fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
      expect(await screen.findByText("Delete 3 tasks?")).toBeTruthy();
      await waitForDeleteConfirmationReady();
      fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

      await waitFor(() => {
        expect(findBatchDeleteMutation(queryClient)?.state.status).toBe(
          "success",
        );
      });
      expect(findBatchDeleteMutation(queryClient)?.state.data).toEqual({
        results: expectedResults,
      });
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) =>
              "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
          ),
      ).toHaveLength(code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN" ? 1 : 0);
      if (code === "E_WRITE_NOT_STARTED")
        expect(warning).toHaveBeenCalledWith("Deleted 1 of 3; 2 failed.", {
          description: "Couldn't delete tasks.",
        });
      expect(warning).toHaveBeenCalledTimes(
        code === "E_WRITE_NOT_STARTED" ? 1 : 0,
      );

      const requests = messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        }))
        .sort((left, right) => left.hostId.localeCompare(right.hostId));
      expect(requests).toEqual(
        [
          { hostId: POOL_HOST_ID, ids: MIXED_HISTORY_IDS.slice(0, 2) },
          { hostId: TEAM_HOST_ID, ids: ["computer-local-row"] },
        ].sort((left, right) => left.hostId.localeCompare(right.hostId)),
      );
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.scope(POOL_HOST_ID),
      });
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.scope(TEAM_HOST_ID),
      });
      expect(
        screen.getByRole("checkbox", { name: "Select personal-cloud-row" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("checkbox", { name: "Select team-shared-cloud-row" }),
      ).toBeTruthy();
    },
  );

  it("records a missing computer target as a definite failure beside the pool success", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    let remoteHosts: ReadonlyArray<HostDirectoryEntry> = [
      teamHost,
      personalHost,
    ];
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-mixed-missing-computer-target",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "pool-delete-after-computer-loss",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": () =>
          completeLocalHistoryRead(
            [localHistoryTaskLight("computer-delete-after-target-loss", 10)],
            [],
            [],
          ),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.batchDelete": ({ ids }) => {
          expect(ids).toEqual(["pool-delete-after-computer-loss"]);
          return poolDeleteSuccess(ids);
        },
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      null,
      () => remoteHosts,
    );
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.localHistory.read": { major: 1, minor: 0 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: PERSONAL_HOST_ID },
      [],
      null,
    );
    const warning = vi.spyOn(toast, "warning");
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of [
      "pool-delete-after-computer-loss",
      "computer-delete-after-target-loss",
    ])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    act(() => onlineManager.setOnline(false));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() =>
      expect(findBatchDeleteMutation(queryClient)?.state.isPaused).toBe(true),
    );
    expect(
      findBatchDeleteMutation(
        queryClient,
      )?.state.variables?.history?.acceptedRows.get(
        "computer-delete-after-target-loss",
      ),
    ).toEqual({ home: "local", listedByPeerId: PERSONAL_HOST_ID });
    remoteHosts = [teamHost];
    await binding.directory.refresh();
    expect(binding.directory.findById(PERSONAL_HOST_ID)).toBeNull();
    act(() => onlineManager.setOnline(true));

    await waitFor(() => {
      expect(findBatchDeleteMutation(queryClient)?.state.status).toBe(
        "success",
      );
      expect(warning).toHaveBeenCalledWith("Deleted 1 of 2; 1 failed.", {
        description: OWNER_HOST_UNREACHABLE_NOTICE,
      });
    });
    expect(findBatchDeleteMutation(queryClient)?.state.data).toEqual({
      results: [
        {
          taskId: "pool-delete-after-computer-loss",
          success: true,
          home: "cloud",
        },
        {
          taskId: "computer-delete-after-target-loss",
          success: false,
          errorMessage: OWNER_HOST_UNREACHABLE_NOTICE,
        },
      ],
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([
      {
        hostId: POOL_HOST_ID,
        ids: ["pool-delete-after-computer-loss"],
      },
    ]);
  });

  it("retains a computer success when a floor-method delete reaches an older pool", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const poolTaskId = "older-pool-cloud-row";
    const computerTaskId = "computer-local-row";
    let computerTaskPresent = true;
    const requestId = "history-older-pool-delete-request";
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => requestId,
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [serverHistoryTaskLight(poolTaskId, null, directOwnerPermission())],
            false,
            undefined,
          ),
        "epic.localHistory.read": (): LocalHistoryReadResponse =>
          completeLocalHistoryRead(
            computerTaskPresent
              ? [localHistoryTaskLight(computerTaskId, 10)]
              : [],
            [],
            [],
          ),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.batchDelete": ({ ids }) => {
          if (ids.includes(poolTaskId)) {
            throw receivedUnsupportedMethodError(requestId, "epic.batchDelete");
          }
          expect(ids).toEqual([computerTaskId]);
          computerTaskPresent = false;
          return computerLocalDeleteSuccess(ids);
        },
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      // This released-floor method is advertised even when an older pool has
      // no resolver for it and answers the RPC with E_HOST_UNSUPPORTED.
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const warning = vi.spyOn(toast, "warning");
    const error = vi.spyOn(toast, "error");
    const noticesBefore = toast.getToasts().length;
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of [poolTaskId, computerTaskId])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    await waitFor(() => {
      expect(findBatchDeleteMutation(queryClient)?.state.status).toBe(
        "success",
      );
      expect(warning).toHaveBeenCalledWith("Deleted 1 of 2; 1 failed.", {
        description: HOST_UNSUPPORTED_MESSAGE,
      });
    });
    expect(warning).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(toast.getToasts().slice(noticesBefore)).toHaveLength(1);
    expect(findBatchDeleteMutation(queryClient)?.state.data).toEqual({
      results: [
        {
          taskId: poolTaskId,
          success: false,
          errorMessage: HOST_UNSUPPORTED_MESSAGE,
        },
        { taskId: computerTaskId, success: true, home: "local" },
      ],
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        }))
        .sort((left, right) => left.hostId.localeCompare(right.hostId)),
    ).toEqual(
      [
        { hostId: POOL_HOST_ID, ids: [poolTaskId] },
        { hostId: TEAM_HOST_ID, ids: [computerTaskId] },
      ].sort((left, right) => left.hostId.localeCompare(right.hostId)),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("checkbox", { name: `Select ${computerTaskId}` }),
      ).toBeNull();
      expect(
        screen.getByRole("checkbox", { name: `Select ${poolTaskId}` }),
      ).toBeTruthy();
    });
    const refusedCheckbox = screen.getByRole("checkbox", {
      name: `Select ${poolTaskId}`,
    });
    expect(refusedCheckbox.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(refusedCheckbox);
    expect(refusedCheckbox.getAttribute("aria-checked")).toBe("true");
  });

  it("rejects a split delete when both peer answers are unknown", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = mixedHistoryMessenger(
      "history-mixed-delete-unknown-request",
      [TEAM_HOST_ID, POOL_HOST_ID],
      false,
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const noticesBefore = toast.getToasts().length;
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(3),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of MIXED_HISTORY_IDS)
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 3 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.status).toBe("error");
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) => "title" in notice && notice.title === LOST_DELETE_REPLY,
          ),
      ).toHaveLength(2);
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        }))
        .sort((left, right) => left.hostId.localeCompare(right.hostId)),
    ).toEqual(
      [
        { hostId: POOL_HOST_ID, ids: MIXED_HISTORY_IDS.slice(0, 2) },
        { hostId: TEAM_HOST_ID, ids: ["computer-local-row"] },
      ].sort((left, right) => left.hostId.localeCompare(right.hostId)),
    );
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.scope(TEAM_HOST_ID),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.scope(POOL_HOST_ID),
    });
    const mutation = queryClient
      .getMutationCache()
      .getAll()
      .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
    expect(mutation?.state.data).toBeUndefined();
  });

  it("routes a pool-listed local-home row's pin and delete through its serving computer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const localHomeReplies: Array<ReadonlyArray<string>> = [];
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-pool-listed-local-home-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "pool-listed-local-home",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
        "worktree.listAllForHost": () =>
          computerWorktreePageAt17([
            computerWorktreeEntryAt16(
              "pool-listed-local-home",
              CONTEXT_HISTORY_BRANCH,
            ),
          ]),
        "epic.getTaskContexts": ({ taskIds }): GetTaskContextsResponse => {
          expect(taskIds).toContain("pool-listed-local-home");
          localHomeReplies.push(["pool-listed-local-home"]);
          return taskContextsAt14(
            taskIds,
            taskIds.map((taskId) =>
              taskId === "pool-listed-local-home"
                ? {
                    kind: "local-home-found" as const,
                    taskId,
                    title: taskId,
                    userId: USER_ID,
                    recentAt: 10,
                    pinned: false,
                  }
                : { kind: "indeterminate" as const, taskId },
            ),
          );
        },
        "epic.setPinned": ({ pinned }) =>
          computerPinAcknowledgementAt11(pinned, "local"),
        "epic.batchDelete": ({ ids }) => computerLocalDeleteSuccess(ids),
      },
    });
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
      "epic.setPinned": { major: 1, minor: 1 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanelWithSearch(
      queryClient,
      binding,
      parseHistorySearch({ historyQuery: CONTEXT_HISTORY_BRANCH }),
    );
    await expectHistorySearchQuery(CONTEXT_HISTORY_BRANCH);
    await waitFor(() =>
      expect(localHomeReplies).toEqual([["pool-listed-local-home"]]),
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(1),
    );
    const pin = await screen.findByTestId("epics-list-row-pin");
    expect(pin.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(pin);
    await waitFor(() => {
      expect(
        messenger.calls.find((call) => call.method === "epic.setPinned"),
      ).toMatchObject({
        authority: { endpoint: { hostId: TEAM_HOST_ID } },
        params: { epicId: "pool-listed-local-home", pinned: true },
      });
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select pool-listed-local-home" }),
    );
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(
      await screen.findByText('Delete "pool-listed-local-home"?'),
    ).toBeTruthy();
    await waitForDeleteConfirmationReady();
    act(() => onlineManager.setOnline(false));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      expect(findBatchDeleteMutation(queryClient)?.state.isPaused).toBe(true);
      expect(
        findBatchDeleteMutation(
          queryClient,
        )?.state.variables?.history?.acceptedRows.get("pool-listed-local-home"),
      ).toEqual({ home: "local", listedByPeerId: POOL_HOST_ID });
    });
    expect(
      messenger.calls.filter(
        (call) => call.method === "epic.localHistory.read",
      ),
    ).not.toHaveLength(0);
    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toEqual([]);
    act(() => onlineManager.setOnline(true));

    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.status).toBe("success");
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([{ hostId: TEAM_HOST_ID, ids: ["pool-listed-local-home"] }]);
    expect(findBatchDeleteMutation(queryClient)?.state.data).toEqual({
      results: [
        { taskId: "pool-listed-local-home", success: true, home: "local" },
      ],
    });
  });

  it("does not send unknown and local context-only rows to the pool after the computer leaves", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = contextHistoryMessenger(
      "history-context-takeover-request",
      { cloudRowIsLocalHome: false },
      false,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    const authority = await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanelWithSearch(
      queryClient,
      binding,
      parseHistorySearch({ historyQuery: CONTEXT_HISTORY_BRANCH }),
    );
    await expectHistorySearchQuery(CONTEXT_HISTORY_BRANCH);
    await expectTeamContextLookups(messenger);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of [CONTEXT_CLOUD_ROW_ID, CONTEXT_LOCAL_ROW_ID])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();

    act(() => onlineManager.setOnline(false));
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.isPaused).toBe(true);
      expect(
        findBatchDeleteMutation(
          queryClient,
        )?.state.variables?.history?.acceptedRows.get(CONTEXT_CLOUD_ROW_ID),
      ).toEqual({
        home: undefined,
        listedByPeerId: TEAM_HOST_ID,
      });
      expect(
        findBatchDeleteMutation(
          queryClient,
        )?.state.variables?.history?.acceptedRows.get(CONTEXT_LOCAL_ROW_ID),
      ).toEqual({ home: "local", listedByPeerId: TEAM_HOST_ID });
    });
    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toEqual([]);
    act(() => {
      expect(authority.publishFleet([], null).servingPeer).toEqual({
        kind: "pool",
      });
    });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.status).toBe("error");
      expect(mutation?.state.data).toBeUndefined();
    });

    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toEqual([]);
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete")
        ?.state.data,
    ).toBeUndefined();
  });

  it("uses the pool-listed row's local home when confirmation follows a refreshed contribution", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const contextState = { cloudRowIsLocalHome: false };
    const messenger = contextHistoryMessenger(
      "history-context-unverified-takeover-request",
      contextState,
      true,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    recordNegotiatedHostManifest(TEAM_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    const authority = await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanelWithSearch(
      queryClient,
      binding,
      parseHistorySearch({ historyQuery: CONTEXT_HISTORY_BRANCH }),
    );
    await expectHistorySearchQuery(CONTEXT_HISTORY_BRANCH);
    await expectTeamContextLookups(messenger);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Select ${CONTEXT_CLOUD_ROW_ID}` }),
    );
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(
      await screen.findByText(`Delete "${CONTEXT_CLOUD_ROW_ID}"?`),
    ).toBeTruthy();
    await waitForDeleteConfirmationReady();
    contextState.cloudRowIsLocalHome = true;
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: hostQueryKeys.methodScope(
          TEAM_HOST_ID,
          "epic.getTaskContexts",
        ),
      });
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.getTaskContexts")
        .some(
          (call) =>
            call.authority.endpoint.hostId === TEAM_HOST_ID &&
            (
              call.params as { readonly taskIds: ReadonlyArray<string> }
            ).taskIds.includes(CONTEXT_CLOUD_ROW_ID),
        ),
    ).toBe(true);
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (row) => row.epic?.light?.id === CONTEXT_CLOUD_ROW_ID,
      ),
    ).not.toHaveProperty("home");
    expect(
      screen.getByRole("heading", {
        name: `Delete "${CONTEXT_CLOUD_ROW_ID}"?`,
      }),
    ).toBeTruthy();
    await waitForDeleteConfirmationReady();

    const scopeMatches = vi.spyOn(rowPeer, "historyActionScopeMatches");
    scopeMatches.mockClear();
    act(() => onlineManager.setOnline(false));
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    expect(scopeMatches).toHaveReturnedWith(true);
    await waitFor(() => {
      const mutation = findBatchDeleteMutation(queryClient);
      expect(mutation?.state.isPaused).toBe(true);
      expect(
        mutation?.state.variables?.history?.acceptedRows.get(
          CONTEXT_CLOUD_ROW_ID,
        ),
      ).toEqual({ home: "local", listedByPeerId: POOL_HOST_ID });
      expect(
        mutation?.state.variables?.isLocalHomedNow(CONTEXT_CLOUD_ROW_ID),
      ).toBe(true);
    });
    expect(binding.hostClient.getRequestContextUserId()).toBe(USER_ID);
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: TEAM_HOST_ID,
    });
    expect(
      findBatchDeleteMutation(queryClient)?.state.variables?.isLocalHomedNow(
        CONTEXT_CLOUD_ROW_ID,
      ),
    ).toBe(true);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => {
      const mutation = findBatchDeleteMutation(queryClient);
      expect(mutation?.state).toMatchObject({ status: "success", error: null });
      expect(mutation?.state.data).toEqual({
        results: [
          { taskId: CONTEXT_CLOUD_ROW_ID, success: true, home: "local" },
        ],
      });
    });
    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toHaveLength(1);
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([{ hostId: TEAM_HOST_ID, ids: [CONTEXT_CLOUD_ROW_ID] }]);
  });
});
