import {
  historyViewportState,
  USER_ID,
  TEAM_HOST_ID,
  PERSONAL_HOST_ID,
  mountServingPeer,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  localHistoryTaskLight,
  historyRenameMessenger,
  stageHistoryRenameMethods,
  titleUpdateCalls,
  beginDesktopHistoryRename,
  commitHistoryRename,
  HistoryTitleRenameProbe,
  renamePhoneHistoryRow,
  renderHistoryPanel,
  targetedTitleWriteError,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostTransportFailureError,
  markTargetAnswer,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { type ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { HistoryTitleRenameContext } from "@/components/epics/history-title-rename";
import { type HistoryItem } from "@/components/home/data/home-page.data";
import { toast } from "sonner";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host-error-toast";
import { resolveHistoryTitleRequester } from "@/lib/epic-title-requester";
import * as rowPeer from "@/lib/history-composition/history-row-peer";
import { settledComputerCloudPageAt16 } from "@/lib/history-composition/test-support/history-wire-fixtures";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

describe("History routes its loader, hook, and retained pages through one answering peer", () => {
  it("renames a pool History row through the pool while its home computer is offline", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      "history-pool-title-offline",
      [
        serverHistoryTaskLight(
          "pool-offline-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    const liveWrites: EpicWriteCommandIntent[] = [];
    const idleLiveTask = registerEditableEpicSession({
      epicId: "pool-offline-title-row",
      title: "Pool offline title row",
      userId: USER_ID,
      hostId: PERSONAL_HOST_ID,
      writes: liveWrites,
    });
    const renameSuccess = vi.spyOn(toast, "success");
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("pool-offline-title-row");
    commitHistoryRename(input, "Renamed on the pool");

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(renameSuccess).toHaveBeenCalledWith("Task renamed");
    });
    const request = titleUpdateCalls(messenger)[0];
    expect(request.hostId).toBe(POOL_HOST_ID);
    expect(request.epicDelta).toMatchObject({
      id: "pool-offline-title-row",
      title: "Renamed on the pool",
    });
    expect(liveWrites).toEqual([]);
    expect(
      idleLiveTask.handle.store.getState().occupiedWriteFields["epic-title"],
    ).toBeUndefined();
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (task) => task.epic?.light?.id === "pool-offline-title-row",
      )?.epic?.light?.title,
    ).toBe("Renamed on the pool");
  });

  it("rereads a pool History row after its exact unknown title answer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const requestId = "history-pool-title-unknown";
    const messenger = historyRenameMessenger(
      requestId,
      [
        serverHistoryTaskLight(
          "pool-unknown-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      () => {
        throw targetedTitleWriteError(
          requestId,
          "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      },
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    const noticesBefore = toast.getToasts().length;
    const renameSuccess = vi.spyOn(toast, "success");
    const renameError = vi.spyOn(toast, "error");
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("pool-unknown-title-row");
    const listReadsBefore = messenger.calls.filter(
      (call) => call.method === "epic.listTasks",
    ).length;
    commitHistoryRename(input, "Unknown desktop title");

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) =>
              "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
          ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter((call) => call.method === "epic.listTasks")
          .length,
      ).toBeGreaterThan(listReadsBefore);
    });
    expect(titleUpdateCalls(messenger)[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      epicDelta: {
        id: "pool-unknown-title-row",
        title: "Unknown desktop title",
      },
    });
    expect(renameSuccess).not.toHaveBeenCalled();
    expect(renameError).not.toHaveBeenCalled();
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (task) => task.epic?.light?.id === "pool-unknown-title-row",
      )?.epic?.light?.title,
    ).toBe("pool-unknown-title-row");
  });

  it("keeps a specific pre-start refusal on a pool History rename", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const requestId = "history-pool-title-not-started";
    const messenger = historyRenameMessenger(
      requestId,
      [
        serverHistoryTaskLight(
          "pool-refused-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      () => {
        throw targetedTitleWriteError(requestId, "E_WRITE_NOT_STARTED");
      },
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    const noticesBefore = toast.getToasts().length;
    const renameSuccess = vi.spyOn(toast, "success");
    const renameError = vi.spyOn(toast, "error");
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("pool-refused-title-row");
    const listReadsBefore = messenger.calls.filter(
      (call) => call.method === "epic.listTasks",
    ).length;
    commitHistoryRename(input, "Refused desktop title");

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(renameError).toHaveBeenCalledWith("Couldn't rename task.");
    });
    expect(titleUpdateCalls(messenger)[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      epicDelta: {
        id: "pool-refused-title-row",
        title: "Refused desktop title",
      },
    });
    expect(renameSuccess).not.toHaveBeenCalled();
    expect(
      toast
        .getToasts()
        .slice(noticesBefore)
        .filter(
          (notice) =>
            "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
        ),
    ).toHaveLength(0);
    expect(
      messenger.calls.filter((call) => call.method === "epic.listTasks"),
    ).toHaveLength(listReadsBefore);
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (task) => task.epic?.light?.id === "pool-refused-title-row",
      )?.epic?.light?.title,
    ).toBe("pool-refused-title-row");
  });

  it("routes a computer-served History row to that computer and reconciles its cache scope", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(
      cloudEpicTasksQueryKey(TEAM_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
      settledComputerCloudPageAt16(
        [
          serverHistoryTaskLight(
            "computer-served-title-row",
            null,
            directOwnerPermission(),
          ),
        ],
        { hasMore: false, nextCursor: undefined },
        USER_ID,
      ),
    );
    const messenger = historyRenameMessenger(
      "history-computer-title",
      [],
      [localHistoryTaskLight("computer-served-title-row", 10)],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const renameSuccess = vi.spyOn(toast, "success");
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("computer-served-title-row");
    commitHistoryRename(input, "Renamed on computer");

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toMatchObject([
        {
          hostId: TEAM_HOST_ID,
          epicDelta: {
            id: "computer-served-title-row",
            title: "Renamed on computer",
          },
        },
      ]);
      expect(renameSuccess).toHaveBeenCalledWith("Task renamed");
    });
    const computerPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(TEAM_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      computerPage?.tasks.find(
        (task) => task.epic?.light?.id === "computer-served-title-row",
      )?.epic?.light?.title,
    ).toBe("Renamed on computer");
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.some(
        (task) => task.epic?.light?.id === "computer-served-title-row",
      ),
    ).toBe(false);
  });

  it("keeps commit-time cloud authorization on a History rename draft", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      "history-cloud-title-auth-revoked",
      [
        serverHistoryTaskLight(
          "cloud-title-auth-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("cloud-title-auth-row");
    useAuthStore.setState({ status: "unverified" });
    commitHistoryRename(input, "Must remain unchanged");

    expect(titleUpdateCalls(messenger)).toEqual([]);
  });

  it("does not dispatch a History draft after its serving scope changes", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      "history-title-scope-changed",
      [
        serverHistoryTaskLight(
          "pool-title-scope-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    const authority = await mountServingPeer(
      { kind: "pool" },
      [TEAM_HOST_ID, PERSONAL_HOST_ID],
      null,
    );
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("pool-title-scope-row");
    fireEvent.change(input, { target: { value: "Must not dispatch" } });
    act(() => {
      expect(authority.connectComputer(PERSONAL_HOST_ID).servingPeer).toEqual({
        kind: "computer",
        hostId: PERSONAL_HOST_ID,
      });
    });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(titleUpdateCalls(messenger)).toEqual([]);
  });

  it("keeps the History rename error toast for an addressed host refusal", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const requestId = "history-addressed-title-refused";
    const messenger = historyRenameMessenger(
      requestId,
      [],
      [localHistoryTaskLight("computer-title-refused-row", 10)],
      () => {
        const error = new HostRpcError({
          code: "RPC_ERROR",
          requestId,
          method: "epic.updateTitle",
          message: "epic.updateTitle refused",
          fatalDetails: null,
        });
        markTargetAnswer(error);
        throw error;
      },
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const renameError = vi.spyOn(toast, "error");
    renderHistoryPanel(queryClient, binding);

    const input = await beginDesktopHistoryRename("computer-title-refused-row");
    commitHistoryRename(input, "Refused rename");

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(renameError).toHaveBeenCalledWith("Couldn't rename task.");
    });
    expect(titleUpdateCalls(messenger)[0]?.hostId).toBe(TEAM_HOST_ID);
  });

  it("routes each row in a composed phone History list to its source peer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      "history-composed-phone-title",
      [
        serverHistoryTaskLight(
          "pool-phone-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [localHistoryTaskLight("computer-phone-title-row", 10)],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer(
      { kind: "computer", hostId: TEAM_HOST_ID },
      [],
      TEAM_HOST_ID,
    );
    const poolWrites: EpicWriteCommandIntent[] = [];
    const computerWrites: EpicWriteCommandIntent[] = [];
    const idlePoolTask = registerEditableEpicSession({
      epicId: "pool-phone-title-row",
      title: "Pool phone title row",
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: poolWrites,
    });
    const idleComputerTask = registerEditableEpicSession({
      epicId: "computer-phone-title-row",
      title: "Computer phone title row",
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: computerWrites,
    });
    historyViewportState.isMobile = true;
    renderHistoryPanel(queryClient, binding);

    await renamePhoneHistoryRow(
      "pool-phone-title-row",
      "Renamed pool phone row",
    );
    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
    });
    useAuthStore.setState({ status: "unverified" });
    await renamePhoneHistoryRow(
      "computer-phone-title-row",
      "Renamed computer phone row",
    );

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(2);
    });
    for (const idle of [idlePoolTask, idleComputerTask]) {
      expect(
        idle.handle.store.getState().occupiedWriteFields["epic-title"],
      ).toBeUndefined();
    }
    expect(poolWrites).toEqual([]);
    expect(computerWrites).toEqual([]);
    expect(titleUpdateCalls(messenger)).toMatchObject([
      {
        hostId: POOL_HOST_ID,
        epicDelta: {
          id: "pool-phone-title-row",
          title: "Renamed pool phone row",
        },
      },
      {
        hostId: TEAM_HOST_ID,
        epicDelta: {
          id: "computer-phone-title-row",
          title: "Renamed computer phone row",
        },
      },
    ]);
  });

  it("rereads a pool History row after its exact unknown phone title answer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const requestId = "history-phone-pool-title-unknown";
    const messenger = historyRenameMessenger(
      requestId,
      [
        serverHistoryTaskLight(
          "phone-pool-unknown-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      () => {
        throw targetedTitleWriteError(
          requestId,
          "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        );
      },
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    historyViewportState.isMobile = true;
    const noticesBefore = toast.getToasts().length;
    const renameSuccess = vi.spyOn(toast, "success");
    const renameError = vi.spyOn(toast, "error");
    renderHistoryPanel(queryClient, binding);
    await screen.findByText("phone-pool-unknown-title-row");
    const listReadsBefore = messenger.calls.filter(
      (call) => call.method === "epic.listTasks",
    ).length;

    await renamePhoneHistoryRow(
      "phone-pool-unknown-title-row",
      "Unknown phone title",
    );

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(
        toast
          .getToasts()
          .slice(noticesBefore)
          .filter(
            (notice) =>
              "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
          ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter((call) => call.method === "epic.listTasks")
          .length,
      ).toBeGreaterThan(listReadsBefore);
    });
    expect(titleUpdateCalls(messenger)[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      epicDelta: {
        id: "phone-pool-unknown-title-row",
        title: "Unknown phone title",
      },
    });
    expect(renameSuccess).not.toHaveBeenCalled();
    expect(renameError).not.toHaveBeenCalled();
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (task) => task.epic?.light?.id === "phone-pool-unknown-title-row",
      )?.epic?.light?.title,
    ).toBe("phone-pool-unknown-title-row");
  });

  it("keeps a specific pre-start refusal on a pool phone History rename", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const requestId = "history-phone-pool-title-not-started";
    const messenger = historyRenameMessenger(
      requestId,
      [
        serverHistoryTaskLight(
          "phone-pool-refused-title-row",
          null,
          directOwnerPermission(),
        ),
      ],
      [],
      () => {
        throw targetedTitleWriteError(requestId, "E_WRITE_NOT_STARTED");
      },
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    historyViewportState.isMobile = true;
    const noticesBefore = toast.getToasts().length;
    const renameSuccess = vi.spyOn(toast, "success");
    const renameError = vi.spyOn(toast, "error");
    renderHistoryPanel(queryClient, binding);
    await screen.findByText("phone-pool-refused-title-row");
    const listReadsBefore = messenger.calls.filter(
      (call) => call.method === "epic.listTasks",
    ).length;

    await renamePhoneHistoryRow(
      "phone-pool-refused-title-row",
      "Refused phone title",
    );

    await waitFor(() => {
      expect(titleUpdateCalls(messenger)).toHaveLength(1);
      expect(renameError).toHaveBeenCalledWith("Couldn't rename task.");
    });
    expect(titleUpdateCalls(messenger)[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      epicDelta: {
        id: "phone-pool-refused-title-row",
        title: "Refused phone title",
      },
    });
    expect(renameSuccess).not.toHaveBeenCalled();
    expect(
      toast
        .getToasts()
        .slice(noticesBefore)
        .filter(
          (notice) =>
            "title" in notice && notice.title === HOST_UNKNOWN_OUTCOME_NOTICE,
        ),
    ).toHaveLength(0);
    expect(
      messenger.calls.filter((call) => call.method === "epic.listTasks"),
    ).toHaveLength(listReadsBefore);
    const poolPage = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(
      poolPage?.tasks.find(
        (task) => task.epic?.light?.id === "phone-pool-refused-title-row",
      )?.epic?.light?.title,
    ).toBe("phone-pool-refused-title-row");
  });

  it("does not dispatch when a local History row records an unavailable peer", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      "history-unavailable-title-peer",
      [],
      [],
      undefined,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    const scope = {
      userId: USER_ID,
      peerId: TEAM_HOST_ID,
      listPeerId: POOL_HOST_ID,
    };
    const item: HistoryItem = {
      id: "unavailable-title-peer-row",
      epicId: "unavailable-title-peer-row",
      taskType: "epic",
      title: "Local task title",
      initialUserPrompt: "",
      createdAtMs: 1,
      updatedAtMs: 1,
      updatedLabel: "today",
      updatedBucket: "today",
      linkedRepos: [],
      linkedWorkspaces: [],
      chatHostIds: null,
      pullRequestNumbers: [],
      worktreeBranches: [],
      worktreePaths: [],
      ownership: "mine",
      permissionRole: "owner",
      isPinned: false,
      isLocalHome: true,
      home: "local",
      listedByPeerId: "unavailable-computer",
    };
    render(
      <QueryClientProvider client={queryClient}>
        <HistoryTitleRenameContext.Provider
          value={{
            scope,
            resolveRequester: (capturedScope, row) =>
              rowPeer.historyActionScopeMatches(capturedScope, scope)
                ? resolveHistoryTitleRequester(
                    binding,
                    capturedScope,
                    rowPeer.historyRowEvidence(row),
                  )
                : null,
          }}
        >
          <HistoryTitleRenameProbe item={item} />
        </HistoryTitleRenameContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Rename title" }));
    const input = screen.getByRole("textbox", { name: "Rename title" });
    commitHistoryRename(input, "Must stay local");

    expect(titleUpdateCalls(messenger)).toEqual([]);
  });
});

describe("a History rename whose sign-in ends before its answer", () => {
  let signIn: RealSignInBinding | null = null;

  afterEach(() => {
    signIn?.dispose();
    signIn = null;
    vi.unstubAllGlobals();
  });

  /** The History panel, its presses taken on a sign-in a test can end. */
  async function renderRenameOnRealSignIn(
    title: string,
    requestId: string,
    updateTitle: (() => Promise<{ updated: true }>) | undefined,
  ) {
    const real = await createRealSignInBinding();
    signIn = real;
    // The auth service signs its own account in; History reads this one's rows.
    useAuthStore.getState().setSignedIn(
      {
        userId: USER_ID,
        userName: "History user",
        email: "history@example.com",
      },
      { userId: USER_ID, username: "history-user" },
      [],
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = historyRenameMessenger(
      requestId,
      [serverHistoryTaskLight(title, null, directOwnerPermission())],
      [],
      updateTitle,
    );
    const binding = await makeBinding(
      queryClient,
      messenger,
      TEAM_HOST_ID,
      undefined,
    );
    stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
    await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
    renderHistoryPanel(queryClient, { ...binding, auth: real.auth });
    const input = await beginDesktopHistoryRename(title);
    const status = (): string | undefined =>
      queryClient.getMutationCache().getAll()[0]?.state.status;
    return { real, queryClient, messenger, input, status };
  }

  it("sends no rename, and says nothing to the next account, when it ends while the write is held", async () => {
    const { real, queryClient, messenger, input, status } =
      await renderRenameOnRealSignIn(
        "pool-held-title-row",
        "history-title-held",
        undefined,
      );
    const noticesBefore = toast.getToasts().length;
    onlineManager.setOnline(false);
    commitHistoryRename(input, "Never sent");
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
        true,
      ),
    );

    await real.switchTo("user-b");
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(status()).toBe("error"));

    expect(titleUpdateCalls(messenger)).toEqual([]);
    expect(toast.getToasts()).toHaveLength(noticesBefore);
    expect(
      queryClient.getQueryState(
        cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
      )?.isInvalidated,
    ).toBe(false);
  });

  it("re-reads the original title scope without an unknown notice when the answer is lost after it ended", async () => {
    const answer = Promise.withResolvers<{ updated: true }>();
    const { real, queryClient, messenger, input, status } =
      await renderRenameOnRealSignIn(
        "pool-lost-title-row",
        "history-title-lost",
        () => answer.promise,
      );
    const noticesBefore = toast.getToasts().length;
    commitHistoryRename(input, "Answer lost");
    await waitFor(() => expect(titleUpdateCalls(messenger)).toHaveLength(1));

    await real.switchTo("user-b");
    answer.reject(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "the answer was lost",
        requestId: "history-title-lost",
        method: "epic.updateTitle",
        fatalDetails: null,
      }),
    );
    await waitFor(() => expect(status()).toBe("error"));

    expect(toast.getToasts()).toHaveLength(noticesBefore);
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          cloudEpicTasksQueryKey(
            POOL_HOST_ID,
            USER_ID,
            LIST_CLOUD_TASKS_REQUEST,
          ),
        )?.isInvalidated,
      ).toBe(true),
    );
  });
});
