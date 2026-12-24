import {
  runWorktreeCleanupMock,
  USER_ID,
  TEAM_HOST_ID,
  PERSONAL_HOST_ID,
  emptyLocalHistory,
  OWNER_DELETE_REFUSAL,
  mountServingPeer,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  teamEditorPermission,
  localHistoryTaskLight,
  settledPoolHistoryPage,
  renderHistoryPanel,
  LOST_DELETE_REPLY,
  waitForDeleteConfirmationReady,
  findBatchDeleteMutation,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { type LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import { type ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { EPIC_DELETE_HOST_UNREACHABLE_MESSAGE } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { toast } from "sonner";
import * as rowPeer from "@/lib/history-composition/history-row-peer";
import {
  completeLocalHistoryRead,
  computerCloudDeleteSuccess,
  computerDeleteOutcomes,
  computerPageWithLocalRowsAt16,
  computerWorktreeEntryAt16,
  computerWorktreePageAt17,
  poolDeleteOutcomes,
  poolDeleteSuccess,
  settledComputerCloudPageAt16,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

describe("History routes its loader, hook, and retained pages through one answering peer", () => {
  it("drops a mixed confirmation when the serving peer changes and refuses a racing press", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-peer-race-delete-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "racing-cloud-row",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": (): LocalHistoryReadResponse =>
          completeLocalHistoryRead(
            [localHistoryTaskLight("racing-local-row", 10)],
            [],
            [],
          ),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.batchDelete": () => {
          throw new Error("unexpected delete after the authority changed");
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
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    const authority = await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [PERSONAL_HOST_ID],
      TEAM_HOST_ID,
    );
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select racing-cloud-row" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select racing-local-row" }),
    );
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    const confirmation = screen.getByTestId("delete-tasks-confirm");

    const scopeMatches = vi.spyOn(rowPeer, "historyActionScopeMatches");
    act(() => {
      authority.connectComputer(PERSONAL_HOST_ID);
      const remaining = authority
        .fleetComputers()
        .filter((host) => host.hostId !== TEAM_HOST_ID);
      expect(authority.publishFleet(remaining, null).servingPeer).toEqual({
        kind: "computer",
        hostId: PERSONAL_HOST_ID,
      });
      expect(confirmation.isConnected).toBe(true);
      scopeMatches.mockClear();
      fireEvent.click(confirmation);
      expect(scopeMatches).toHaveReturnedWith(false);
    });

    await waitFor(() =>
      expect(screen.queryByTestId("delete-tasks-dialog")).toBeNull(),
    );
    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toEqual([]);
  });

  it("keeps a pool row's refused item separate from the other pool success", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-pool-partial-delete-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "pool-refused-row",
                null,
                teamEditorPermission(),
              ),
              serverHistoryTaskLight(
                "pool-success-row",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
        "epic.batchDelete": () =>
          poolDeleteOutcomes(
            ["pool-refused-row", "pool-success-row"],
            ["pool-refused-row"],
          ),
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer({ kind: "pool" }, [], null);
    const warning = vi.spyOn(toast, "warning");
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of ["pool-refused-row", "pool-success-row"])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.status).toBe("success");
      expect(warning).toHaveBeenCalledWith("Deleted 1 of 2; 1 failed.", {
        description: OWNER_DELETE_REFUSAL("pool-refused-row"),
      });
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
        ids: ["pool-refused-row", "pool-success-row"],
      },
    ]);
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete")
        ?.state.data,
    ).toEqual({
      results: [
        {
          taskId: "pool-refused-row",
          success: false,
          home: "cloud",
          errorMessage: OWNER_DELETE_REFUSAL("pool-refused-row"),
        },
        { taskId: "pool-success-row", success: true, home: "cloud" },
      ],
    });
  });

  it("keeps a pool-only delete unknown after a plain RPC_ERROR and refreshes History", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    let pageReads = 0;
    const requestId = "history-pool-delete-rpc-error";
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => requestId,
      handlers: {
        "epic.listTasks": (): ListTasksResponse => {
          pageReads++;
          return settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "pool-delete-rpc-error-row",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          );
        },
        "epic.localHistory.read": () => emptyLocalHistory,
        "epic.batchDelete": () => {
          throw new HostRpcError({
            code: "RPC_ERROR",
            requestId,
            method: "epic.batchDelete",
            message: "epic.batchDelete is unavailable right now",
            fatalDetails: null,
          });
        },
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    await mountServingPeer({ kind: "pool" }, [], null);
    const noticesBefore = toast.getToasts().length;
    renderHistoryPanel(queryClient, binding);
    await screen.findByText("pool-delete-rpc-error-row");
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Select pool-delete-rpc-error-row",
      }),
    );
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(
      await screen.findByText('Delete "pool-delete-rpc-error-row"?'),
    ).toBeTruthy();
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));

    await waitFor(() => {
      expect(findBatchDeleteMutation(queryClient)?.state.status).toBe("error");
      expect(pageReads).toBeGreaterThan(1);
      expect(
        screen.getByRole("checkbox", {
          name: "Select pool-delete-rpc-error-row",
        }),
      ).toBeTruthy();
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) => "title" in notice && notice.title === LOST_DELETE_REPLY,
          ),
      ).toHaveLength(1);
    });
    expect(findBatchDeleteMutation(queryClient)?.state.data).toBeUndefined();
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          params: call.params,
        })),
    ).toEqual([
      {
        hostId: POOL_HOST_ID,
        params: { ids: ["pool-delete-rpc-error-row"] },
      },
    ]);
  });

  it("sends the full page selection to a personal computer serving its own page", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const ids = ["personal-local-row", "personal-page-cloud-row"];
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-personal-delete-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          computerPageWithLocalRowsAt16(
            [
              serverHistoryTaskLight(
                "personal-page-cloud-row",
                null,
                directOwnerPermission(),
              ),
            ],
            [localHistoryTaskLight("personal-local-row", 10)],
            { hasMore: false, nextCursor: undefined },
            USER_ID,
          ),
        "epic.localHistory.read": (): LocalHistoryReadResponse =>
          completeLocalHistoryRead(
            [localHistoryTaskLight("personal-local-row", 10)],
            [],
            [],
          ),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.batchDelete": ({ ids: requestedIds }) =>
          computerDeleteOutcomes(requestedIds, ["personal-local-row"]),
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: PERSONAL_HOST_ID },
      [],
      null,
    );
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of ids)
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();
    fireEvent.click(await screen.findByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.data).toEqual({
        results: [
          { taskId: "personal-local-row", success: true, home: "local" },
          { taskId: "personal-page-cloud-row", success: true, home: "cloud" },
        ],
      });
    });

    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([{ hostId: PERSONAL_HOST_ID, ids }]);
  });

  it("keeps the accepted computer worktree cleanup after its selected row leaves the page", async () => {
    const taskId = "personal-computer-row-leaves-page";
    const worktreePath = `/tmp/history-${taskId}`;
    const branch = "history-task-branch";
    const beforePage = [
      serverHistoryTaskLight(taskId, null, directOwnerPermission()),
      ...Array.from({ length: 19 }, (_, index) =>
        serverHistoryTaskLight(
          `page-before-${index}`,
          null,
          directOwnerPermission(),
        ),
      ),
    ];
    const afterPage = Array.from({ length: 20 }, (_, index) =>
      serverHistoryTaskLight(
        `page-after-${index}`,
        null,
        directOwnerPermission(),
      ),
    );
    let showSelectedTask = true;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-row-leaves-page-worktree-cleanup",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledComputerCloudPageAt16(
            showSelectedTask ? beforePage : afterPage,
            { hasMore: false, nextCursor: undefined },
            USER_ID,
          ),
        "epic.localHistory.read": () => emptyLocalHistory,
        "worktree.listAllForHost": () =>
          computerWorktreePageAt17([computerWorktreeEntryAt16(taskId, branch)]),
        "epic.batchDelete": ({ ids }) => computerCloudDeleteSuccess(ids),
      },
    });
    const binding = await makeBinding(queryClient, messenger, null, undefined);
    recordNegotiatedHostManifest(PERSONAL_HOST_ID, {
      "epic.listTasks": { major: 1, minor: 11 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.batchDelete": { major: 1, minor: 1 },
      "worktree.listAllForHost": { major: 1, minor: 7 },
    });
    await mountServingPeer(
      { kind: "computer", hostId: PERSONAL_HOST_ID },
      [],
      null,
    );
    renderHistoryPanel(queryClient, binding);
    const pageQueryKey = cloudEpicTasksQueryKey(
      PERSONAL_HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    await screen.findByText(taskId);
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${taskId}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText(`Delete "${taskId}"?`)).toBeTruthy();
    const worktreeCheckbox = await screen.findByRole("checkbox", {
      name: `Remove worktree ${branch}`,
    });
    await waitFor(() =>
      expect(
        messenger.calls.some(
          (call) =>
            call.method === "worktree.listAllForHost" &&
            call.authority.endpoint.hostId === PERSONAL_HOST_ID,
        ),
      ).toBe(true),
    );
    expect(worktreeCheckbox.getAttribute("data-state")).not.toBe("checked");

    showSelectedTask = false;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: pageQueryKey, exact: true });
    });
    await screen.findByText("page-after-0");
    expect(
      screen
        .getAllByTestId("epics-list-row-card")
        .some((row) => row.textContent.includes(taskId)),
    ).toBe(false);
    expect(
      screen.getByRole("checkbox", { name: `Remove worktree ${branch}` }),
    ).toBeTruthy();

    fireEvent.click(worktreeCheckbox);
    expect(worktreeCheckbox.getAttribute("data-state")).toBe("checked");
    await waitForDeleteConfirmationReady();
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() =>
      expect(findBatchDeleteMutation(queryClient)?.state.status).toBe(
        "success",
      ),
    );
    await waitFor(() =>
      expect(runWorktreeCleanupMock).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          hostId: PERSONAL_HOST_ID,
          paths: [worktreePath],
          source: "task_cleanup",
          stopOwnersPaths: new Set(),
        }),
      ),
    );
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.batchDelete")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          ids: (call.params as { readonly ids: ReadonlyArray<string> }).ids,
        })),
    ).toEqual([{ hostId: PERSONAL_HOST_ID, ids: [taskId] }]);
    expect(findBatchDeleteMutation(queryClient)?.state.variables).toMatchObject(
      {
        worktreeCleanup: {
          candidates: [{ worktreePath, ownerEpicIds: [taskId] }],
        },
      },
    );
  });

  it("sends accepted cloud homes to the pool and refuses computer-only homes after History switches to the pool", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "history-remembered-home-delete-request",
      handlers: {
        "epic.listTasks": (): ListTasksResponse =>
          settledPoolHistoryPage(
            [
              serverHistoryTaskLight(
                "accepted-cloud-row",
                null,
                directOwnerPermission(),
              ),
            ],
            false,
            undefined,
          ),
        "epic.localHistory.read": (): LocalHistoryReadResponse =>
          completeLocalHistoryRead(
            [localHistoryTaskLight("accepted-local-row", 10)],
            [],
            [],
          ),
        "worktree.listAllForHost": () => computerWorktreePageAt17([]),
        "epic.batchDelete": ({ ids }) => poolDeleteSuccess(ids),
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
      "epic.batchDelete": { major: 1, minor: 1 },
    });
    const authority = await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    renderHistoryPanel(queryClient, binding);
    await waitFor(() =>
      expect(screen.getAllByTestId("epics-list-row-card")).toHaveLength(2),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select history items" }),
    );
    for (const id of ["accepted-cloud-row", "accepted-local-row"])
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${id}` }));
    fireEvent.click(screen.getByTestId("epics-list-delete-selected"));
    expect(await screen.findByText("Delete 2 tasks?")).toBeTruthy();
    await waitForDeleteConfirmationReady();

    onlineManager.setOnline(false);
    fireEvent.click(screen.getByTestId("delete-tasks-confirm"));
    await waitFor(() => {
      const mutation = queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete");
      expect(mutation?.state.isPaused).toBe(true);
    });
    expect(
      messenger.calls.filter((call) => call.method === "epic.batchDelete"),
    ).toEqual([]);
    expect(authority.publishFleet([], null).servingPeer).toEqual({
      kind: "pool",
    });
    onlineManager.setOnline(true);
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
    ).toEqual([{ hostId: POOL_HOST_ID, ids: ["accepted-cloud-row"] }]);
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .find((entry) => entry.options.mutationKey?.[0] === "epic.batchDelete")
        ?.state.data,
    ).toEqual({
      results: [
        { taskId: "accepted-cloud-row", success: true, home: "cloud" },
        {
          taskId: "accepted-local-row",
          success: false,
          errorMessage: EPIC_DELETE_HOST_UNREACHABLE_MESSAGE,
        },
      ],
    });
  });
});
