import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  chatContinueHereRequestSchema,
  type ChatContinueHereResponse,
} from "@traycer/protocol/host/chat-serving/index";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type {
  EnvironmentHostBinding,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import type { WorktreeGetBindingResponse } from "@traycer/protocol/host/worktree-schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostRpcRegistry } from "@/lib/host";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ChangeHostDialog } from "@/components/epic-canvas/renderers/change-host-dialog";
import { useChatOfferOwner } from "@/components/epic-canvas/renderers/use-chat-clone-offer";
import {
  type LookupReply,
  listAnswer,
  lookupRow,
  rowsAnswer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { TaskSandboxScope } from "@/lib/sandboxes/task-sandbox-scope";
import {
  getChatLiveMove,
  clearChatLiveMove,
  endPendingChatMove,
  beginChatLiveMove,
  completeChatLiveMoveRequest,
  readNumberedChatMove,
  recordNumberedChatAnswer,
  settleChatLiveMoveFromStream,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { resolveCurrentChatOwnerHostId } from "@/lib/chats/chat-tab-ownership";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  releaseOpenEpicSession,
} from "@/lib/registries/epic-session-registry";
import { chatRecordRefsFromSnapshot } from "@/stores/epics/open-epic/chat-record-refs";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  chatMoveClient,
  chatMoveRunnerHost,
  computer,
  ENVIRONMENTS,
  MOVED_STAY,
  offline,
  PERSONAL_ENVIRONMENT_ID,
  personalBinding,
  personalSandbox,
  registryRows,
  SANDBOX_HOST_ID,
  sandboxRow,
  SOURCE_HOST_ID,
  TARGET_HOST_ID,
  TEAM_ENVIRONMENT_ID,
  TEAM_ID,
  teamComputer,
  VIEWER_ID,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";

/**
 * The Change host dialog over the real destinations and the real move. The
 * stubs are the host lists, the binding read, the host client, the sandbox
 * wake and the clone offer.
 */

const harness = vi.hoisted(() => ({
  directory: [] as HostDirectoryEntry[],
  sandboxes: [] as SandboxSummary[],
  environments: [] as EnvironmentListResponse["environments"],
  bindings: new Map<string, EnvironmentHostBinding>(),
  ownSettingsHostIds: [] as string[],
  failedHostIds: [] as string[],
  retryFailed: vi.fn(),
  runnerHost: null as MockRunnerHost | null,
  client: null as HostClient<HostRpcRegistry> | null,
  sourceClient: null as HostClient<HostRpcRegistry> | null,
  clientHostIds: [] as Array<string | null>,
  owner: "" as string,
  ownerLoading: false,
  openTile: vi.fn<(intent: TileOpenIntent) => null>(),
  toast: vi.fn(),
  toastFromHostError: vi.fn(),
  wake: vi.fn<(hostId: string) => void>(),
  reach: vi.fn<(hostId: string, signal: AbortSignal) => Promise<boolean>>(),
  clone: vi.fn(),
  finishClone: null as (() => void) | null,
  scope: { kind: "unknown", teamId: null } as TaskSandboxScope,
  olderHostId: null as string | null,
}));

vi.mock("@/lib/bots-in-tasks/older-computer-version", () => ({
  useHostReportsOlderTraycer: (hostId: string | null) =>
    hostId !== null && hostId === harness.olderHostId,
}));

vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", () => ({
  useTaskSandboxScope: () => harness.scope,
}));
vi.mock("sonner", () => ({ toast: harness.toast }));
vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: harness.toastFromHostError,
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => harness.runnerHost,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useDerivedEffectiveHostId: () => null,
  useEffectiveHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: harness.directory,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: registryRows(harness.directory) },
    isError: false,
    refetch: () => undefined,
  }),
  useRegisteredHostsPollLiveness: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({
    data: harness.sandboxes,
    isError: false,
    isLoading: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({ useHostLeases: () => [] }));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
  useCloudChatList: () => ({ isLoading: true, failureCount: 0 }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: harness.environments },
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => true,
  useHostEnvironmentBindings: () => ({
    byHostId: harness.bindings,
    ownSettingsHostIds: harness.ownSettingsHostIds,
    failedHostIds: harness.failedHostIds,
    retryFailed: harness.retryFailed,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    harness.clientHostIds.push(hostId);
    if (hostId === SOURCE_HOST_ID && harness.sourceClient)
      return harness.sourceClient;
    return harness.client;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: harness.openTile }),
}));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: (host: { readonly hostId: string }) =>
    harness.wake(host.hostId),
  wakeSandboxOnPickAndReach: (
    host: { readonly hostId: string },
    signal: AbortSignal,
  ) => harness.reach(host.hostId, signal),
}));
vi.mock("@/components/epic-canvas/renderers/use-chat-clone-offer", async () => {
  const { useState } = await import("react");
  return {
    useChatOfferOwner: vi.fn(() => ({
      ownerUserId: harness.owner,
      isLoading: harness.ownerLoading,
    })),
    useChatCloneOffer: () => {
      const [cloning, setCloning] = useState(false);
      return {
        offer: {
          cloning,
          unavailableOnPool: false,
          readUnavailableOnPool: () => false,
          clone: () => {
            harness.clone();
            setCloning(true);
            harness.finishClone = () => setCloning(false);
          },
        },
      };
    },
  };
});

const CHAT = {
  epicId: "epic-1",
  tabId: "tab-1",
  chatId: "chat-1",
  sourceHostId: SOURCE_HOST_ID,
  sourceTileInstanceId: "tile-1",
};

const OPERATION_ID = "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11";
const ELSEWHERE = "Only a computer in Personal can receive this agent.";

let queryClient = new QueryClient();
const closed = vi.fn();
const request = vi.fn<() => Promise<ChatContinueHereResponse>>();

function threadRow(id: string): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: SOURCE_HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    chatKind: "thread",
  };
}

/** Holds the dialog open until it closes itself, as its callers do. */
function Opener(props: {
  readonly chat: typeof CHAT;
  readonly pickedHostId: string | null;
}): ReactNode {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <ChangeHostDialog
      chat={props.chat}
      name="Agent"
      pickedHostId={props.pickedHostId}
      onClose={() => {
        closed();
        setOpen(false);
      }}
    />
  );
}

function openDialogOn(chat: typeof CHAT, pickedHostId: string | null) {
  return render(
    <QueryClientProvider client={queryClient}>
      <Opener chat={chat} pickedHostId={pickedHostId} />
    </QueryClientProvider>,
  );
}

function openDialog(pickedHostId: string | null) {
  return openDialogOn(CHAT, pickedHostId);
}

/** {@link openDialog} on a chat of the viewer's assistant task, signed in. */
function openAssistantTaskDialog(pickedHostId: string | null): void {
  const { contextMetadata } = useAuthStore.getState();
  onTestFinished(() => useAuthStore.setState({ contextMetadata }));
  useAuthStore.setState({
    contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
  });
  openDialogOn(
    { ...CHAT, epicId: assistantTaskIdFor(VIEWER_ID) },
    pickedHostId,
  );
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function openDestinations(): void {
  fireEvent.click(button("Move to"));
}

function pickHost(name: RegExp): void {
  openDestinations();
  fireEvent.click(screen.getByRole("option", { name }));
}

function noButton(name: string): boolean {
  return screen.queryByRole("button", { name }) === null;
}

function refused(
  reason: "other-environment" | "source-live" | "never-published",
): ChatContinueHereResponse {
  return { kind: "refused", reason, ownerHostId: null };
}

function rpcError(
  code: "RPC_ERROR" | "E_HOST_UNSUPPORTED",
  message: string,
): HostRpcError {
  return new HostRpcError({
    code,
    message,
    requestId: "req-1",
    method: "chat.continueHere",
    fatalDetails: null,
  });
}

const ACCEPTED: ChatContinueHereResponse = {
  kind: "accepted",
  operationId: OPERATION_ID,
  ownerHostId: TARGET_HOST_ID,
  ...MOVED_STAY,
};

beforeEach(() => {
  harness.runnerHost = chatMoveRunnerHost();
  harness.directory = [
    computer(SOURCE_HOST_ID, "Old Mac"),
    computer(TARGET_HOST_ID, "This Mac"),
  ];
  harness.sandboxes = [];
  harness.environments = ENVIRONMENTS;
  harness.bindings = new Map([
    [TARGET_HOST_ID, personalBinding(TARGET_HOST_ID)],
  ]);
  harness.ownSettingsHostIds = [];
  harness.failedHostIds = [];
  harness.owner = VIEWER_ID;
  harness.ownerLoading = false;
  harness.clientHostIds.length = 0;
  harness.finishClone = null;
  harness.scope = { kind: "unknown", teamId: null };
  for (const mock of [
    harness.retryFailed,
    harness.openTile,
    harness.toast,
    harness.toastFromHostError,
    harness.wake,
    harness.reach,
    harness.clone,
    closed,
    request,
  ]) {
    mock.mockReset();
  }
  request.mockResolvedValue(ACCEPTED);
  harness.sourceClient = null;
  harness.client = chatMoveClient(request);
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(TARGET_HOST_ID, {
    "chat.continueHere": { major: 1, minor: 2 },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetChatLiveMovesForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getChatSessionRegistryForTests().disposeAll();
});

describe("choosing a computer", () => {
  it.each([
    "unlisted",
    "offline",
    "suspended",
    "failed",
    "destroyed",
    "unreadable",
    "slow",
  ] as const)(
    "moves without waiting for a binding from a source that is %s",
    async (state) => {
      harness.directory = [computer(TARGET_HOST_ID, "This Mac")];
      const reachable = state === "unreadable" || state === "slow";
      if (reachable) {
        harness.directory.push(computer(SOURCE_HOST_ID, "Old Mac"));
        queryClient.setDefaultOptions({ queries: { retry: false } });
      } else if (state === "offline") {
        harness.directory.push(offline(computer(SOURCE_HOST_ID, "Old Mac")));
      } else if (state !== "unlisted") {
        harness.directory.push(
          personalSandbox(SOURCE_HOST_ID, "Old box", state),
        );
        harness.sandboxes = [
          sandboxRow(SOURCE_HOST_ID, { displayName: "Old box", state }),
        ];
      }
      recordNegotiatedHostManifest(TARGET_HOST_ID, {
        "chat.continueHere": { major: 1, minor: 3 },
      });
      const sourceRead = vi.fn(() =>
        state === "unreadable"
          ? Promise.reject(new Error("Binding unavailable"))
          : Promise.withResolvers<never>().promise,
      );
      harness.sourceClient = Object.assign(chatMoveClient(sourceRead), {
        getActiveHostId: () => SOURCE_HOST_ID,
        getRequestContextUserId: () => VIEWER_ID,
        requestWithSignal: sourceRead,
      });
      const targetBinding = Promise.withResolvers<WorktreeGetBindingResponse>();
      const targetRead = vi.fn(() => targetBinding.promise);
      harness.client = Object.assign(chatMoveClient(request), {
        getActiveHostId: () => TARGET_HOST_ID,
        getRequestContextUserId: () => VIEWER_ID,
        requestWithSignal: targetRead,
      });
      vi.useFakeTimers();
      try {
        openDialog(null);
        pickHost(/This Mac/);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        expect(targetRead).toHaveBeenCalledWith(
          "worktree.getBinding",
          expect.objectContaining({ ownerId: CHAT.chatId }),
          expect.anything(),
        );
        expect(button("Move").disabled).toBe(true);
        await act(async () => {
          targetBinding.resolve({ binding: null, missingWorktreePaths: [] });
          await vi.advanceTimersByTimeAsync(4000);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(button("Move").disabled).toBe(false);
      fireEvent.click(button("Move"));
      await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
      expect(harness.openTile.mock.calls[0][0].node).toMatchObject({
        id: CHAT.chatId,
        hostId: TARGET_HOST_ID,
      });
      expect(request.mock.calls).toHaveLength(1);
      expect(request.mock.calls[0]).toEqual(
        expect.arrayContaining([
          "chat.continueHere",
          expect.objectContaining({ chatId: CHAT.chatId }),
        ]),
      );
      expect(request.mock.calls[0]).not.toHaveProperty("1.worktreeIntent");
      expect(sourceRead).toHaveBeenCalledTimes(reachable ? 1 : 0);
    },
  );

  it("asks once before moving, then sends one request to the picked host and opens the chat there", async () => {
    openDialog(null);
    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    pickHost(/This Mac/);

    const confirmation = screen.getByRole("dialog", { name: "Move agent" });
    expect(
      screen.getByText("Update Traycer on This Mac to choose its folders."),
    ).toBeTruthy();
    expect(button("Move to")).toBeTruthy();
    expect(confirmation.textContent).toContain(
      "Commands this chat is running on the current computer will stop. If that computer doesn’t respond, they may keep running and only saved messages will move.",
    );
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(button("Move"));

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(request.mock.calls).toHaveLength(1);
    expect(request.mock.calls[0]).toEqual(
      expect.arrayContaining([
        "chat.continueHere",
        expect.objectContaining({ chatId: "chat-1", force: false }),
      ]),
    );
    expect(request.mock.calls[0]).not.toHaveProperty("1.worktreeIntent");
    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.openTile.mock.calls[0][0].node).toMatchObject({
      id: "chat-1",
      hostId: TARGET_HOST_ID,
    });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("stays open, with Move busy and Cancel off, while the request is out", async () => {
    request.mockReturnValue(Promise.withResolvers<never>().promise);
    openDialog(TARGET_HOST_ID);
    fireEvent.click(button("Move"));

    const pending = await screen.findByRole("button", {
      name: "Move",
      busy: true,
    });
    expect(pending.hasAttribute("disabled")).toBe(true);
    expect(pending.contains(screen.getByTestId("chat-move-spinner"))).toBe(
      true,
    );
    expect(button("Cancel").disabled).toBe(true);
  });

  it("names the chat by its kind", () => {
    const task = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => task.dispose());
    task.store.setState({
      chats: {
        allIds: ["chat-1"],
        byId: { "chat-1": threadRow("chat-1") },
      },
    });

    render(
      <EpicSessionContext.Provider value={task}>
        <QueryClientProvider client={queryClient}>
          <Opener chat={CHAT} pickedHostId={null} />
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );

    expect(screen.getByText("Choose where to move this thread.")).toBeTruthy();
  });

  it("offers only Clone when no host of the environment qualifies, and closes once it has cloned", () => {
    harness.directory = [computer(SOURCE_HOST_ID, "Old Mac")];
    openDialog(null);

    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.click(button("Clone"));
    expect(harness.clone).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();

    act(() => harness.finishClone?.());
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("offers no Clone in the assistant task when no host of the environment qualifies", () => {
    harness.directory = [computer(SOURCE_HOST_ID, "Old Mac")];
    openAssistantTaskDialog(null);

    expect(screen.getByRole("dialog").textContent).toContain(ELSEWHERE);
    expect(noButton("Clone")).toBe(true);
  });

  it("names the team for a team's chat with nowhere to go", () => {
    harness.owner = TEAM_ENVIRONMENT_ID;
    harness.directory = [teamComputer(SOURCE_HOST_ID, TEAM_ID)];
    openDialog(null);

    expect(
      screen.getByText("Only a computer in the team can receive this agent."),
    ).toBeTruthy();
    expect(button("Clone")).toBeTruthy();
  });

  it("says the computers could not be loaded and offers Try again, not Clone", () => {
    harness.bindings = new Map();
    harness.failedHostIds = [TARGET_HOST_ID];
    openDialog(null);

    expect(screen.getByText("Couldn’t load your computers.")).toBeTruthy();
    expect(noButton("Clone")).toBe(true);
    fireEvent.click(button("Try again"));
    expect(harness.retryFailed).toHaveBeenCalledTimes(1);
  });

  it("asks for an update of a source too old to hand the chat over, with no list", () => {
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["host.status"]);
    openDialog(null);

    expect(
      screen.getByText("Update Traycer on Old Mac to move this agent."),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it.each(["native", "converted"])(
    "explains a Local pick immediately for a %s bot while another computer is unanswered",
    async (origin) => {
      const real = await vi.importActual<
        typeof import("@/components/epic-canvas/renderers/use-chat-clone-offer")
      >("@/components/epic-canvas/renderers/use-chat-clone-offer");
      vi.mocked(useChatOfferOwner).mockImplementation(real.useChatOfferOwner);
      onTestFinished(() => {
        vi.mocked(useChatOfferOwner).mockReset();
      });
      const task = openStoreForTest({
        epicId: CHAT.epicId,
        userId: VIEWER_ID,
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      onTestFinished(() => task.dispose());
      const bot: ChatProjection = {
        ...threadRow(CHAT.chatId),
        chatKind: "bot",
        userId: VIEWER_ID,
        oldHistory:
          origin === "converted"
            ? {
                version: 1,
                state: "folded",
                messageId: "last-old-reply",
                at: 1,
              }
            : undefined,
      };
      task.store.setState({
        chats: { allIds: [bot.id], byId: { [bot.id]: bot } },
      });
      harness.bindings.clear();
      harness.ownSettingsHostIds = [TARGET_HOST_ID];
      harness.directory.push(computer("other", "Other"));
      const fork = vi.fn();
      onTestFinished(registerChatCloneOpener(CHAT, fork));
      render(
        <EpicSessionContext.Provider value={task}>
          <QueryClientProvider client={queryClient}>
            <Opener chat={CHAT} pickedHostId={TARGET_HOST_ID} />
          </QueryClientProvider>
        </EpicSessionContext.Provider>,
      );
      expect(
        screen.getByText(/uses its own settings.*receive this bot/),
      ).toBeTruthy();
      fireEvent.click(button("Fork conversation"));
      expect(fork).toHaveBeenCalledTimes(1);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(harness.clone).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("withdraws Fork if only another pane of this chat remains", () => {
    harness.bindings.clear();
    harness.ownSettingsHostIds = [TARGET_HOST_ID];
    const unregister = registerChatCloneOpener(CHAT, vi.fn());
    onTestFinished(unregister);
    onTestFinished(
      registerChatCloneOpener(
        { ...CHAT, sourceTileInstanceId: "tile-2" },
        vi.fn(),
      ),
    );
    openDialog(TARGET_HOST_ID);
    expect(button("Fork conversation")).toBeTruthy();
    act(unregister);
    expect(noButton("Fork conversation")).toBe(true);
  });

  it("keeps alternatives selectable and offers Fork when the pick stays unanswered", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    onTestFinished(registerChatCloneOpener(CHAT, vi.fn()));
    harness.directory.push(computer("other", "Other"));
    openDialog("other");
    openDestinations();
    expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
    expect(noButton("Fork conversation")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText(/check the computer you picked/)).toBeTruthy();
    expect(button("Fork conversation")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /This Mac/ }));
    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the first picked computer when another computer answers between presses", async () => {
    harness.directory.push(computer("host-late", "Late Mac"));
    onTestFinished(registerChatCloneOpener(CHAT, vi.fn()));
    const view = openDialog(null);
    expect(screen.getByText("Checking other computers…")).toBeTruthy();
    pickHost(/This Mac/);

    harness.bindings.set("host-late", personalBinding("host-late"));
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Opener chat={CHAT} pickedHostId={null} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    expect(button("Move to").textContent).toContain("This Mac");
    fireEvent.click(button("Move"));

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(request).toHaveBeenCalledWith(
      "chat.continueHere",
      expect.objectContaining({ chatId: CHAT.chatId }),
    );
  });

  it("keeps the Local explanation when only an unrelated computer is slow", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    onTestFinished(registerChatCloneOpener(CHAT, vi.fn()));
    harness.directory.push(
      computer("local", "Linux"),
      computer("other", "Other"),
    );
    harness.ownSettingsHostIds = ["local"];
    openDialog("local");
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText(/uses its own settings/)).toBeTruthy();
    openDestinations();
    expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
    expect(noButton("Fork conversation")).toBe(true);
  });

  it("bounds an unanswered lookup and accepts a late answer without moving", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    harness.bindings.clear();
    onTestFinished(registerChatCloneOpener(CHAT, vi.fn()));
    const view = openDialog(TARGET_HOST_ID);
    expect(screen.getByText("Looking for computers…")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText(/check which computers/)).toBeTruthy();
    expect(button("Fork conversation")).toBeTruthy();
    expect(noButton("Move")).toBe(true);

    harness.bindings.set(TARGET_HOST_ID, personalBinding(TARGET_HOST_ID));
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Opener chat={CHAT} pickedHostId={TARGET_HOST_ID} />
      </QueryClientProvider>,
    );
    expect(button("Move").disabled).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("goes straight to the question for a host picked elsewhere", () => {
    openDialog(TARGET_HOST_ID);

    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("shows the list, and why, for a picked host outside the environment", () => {
    harness.directory.push(teamComputer("host-team", TEAM_ID));
    openDialog("host-team");

    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    openDestinations();
    expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
    expect(noButton("Clone")).toBe(true);
  });
});

describe("who can receive the chat", () => {
  /** A computer of the person's own that the account puts in the team. */
  function addComputerElsewhere(): void {
    harness.directory.push(computer("host-elsewhere", "Work Mac"));
    harness.bindings.set("host-elsewhere", {
      ...personalBinding("host-elsewhere"),
      environment: ENVIRONMENTS[1],
    });
  }

  it.each([
    { pickedHostId: null, opened: "on the list" },
    {
      pickedHostId: "host-elsewhere",
      opened: "on a pick it cannot take",
    },
  ])(
    "says it once when a computer of the person's own is left out, opened $opened",
    ({ pickedHostId }) => {
      addComputerElsewhere();
      openDialog(pickedHostId);

      openDestinations();
      expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
      expect(screen.queryByRole("option", { name: /Work Mac/ })).toBeNull();
      expect(screen.getAllByText(ELSEWHERE)).toHaveLength(1);
    },
  );

  it("says nothing of it over a list that leaves none of their computers out", () => {
    openDialog(null);

    openDestinations();
    expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
    expect(screen.queryByText(ELSEWHERE)).toBeNull();
  });

  it("names the team under the list of a team's chat", () => {
    harness.owner = TEAM_ENVIRONMENT_ID;
    harness.directory = [
      teamComputer(SOURCE_HOST_ID, TEAM_ID),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
      computer("host-mine", "My Mac"),
    ];
    openDialog(null);

    openDestinations();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(
      screen.getAllByText(
        "Only a computer in the team can receive this agent.",
      ),
    ).toHaveLength(1);
  });

  it("offers nothing until the chat's owner is known, then that owner's computers", () => {
    harness.ownerLoading = true;
    harness.owner = "";
    harness.directory.push(teamComputer("host-team", TEAM_ID));
    const view = openDialog(null);

    expect(screen.getByText("Looking for computers…")).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
    expect(noButton("Clone")).toBe(true);

    harness.ownerLoading = false;
    harness.owner = TEAM_ENVIRONMENT_ID;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Opener chat={CHAT} pickedHostId={null} />
      </QueryClientProvider>,
    );

    expect(screen.queryByText("Looking for computers…")).toBeNull();
    openDestinations();
    const [only, ...others] = screen.getAllByRole("option");
    expect(others).toEqual([]);
    expect(only.textContent).toContain(
      harness.directory.find((entry) => entry.hostId === "host-team")?.label,
    );
  });

  it("says a team's task keeps a person's chat off their own computers", () => {
    harness.scope = { kind: "known", teamId: TEAM_ID };
    openDialog(null);

    expect(
      screen.getByText(
        "This task belongs to a team, so this agent can’t move to your own computers.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("speaks of Personal, not the team, for another person's chat", () => {
    harness.owner = "viewer-2";
    openDialog(null);

    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
    expect(button("Clone")).toBeTruthy();
  });
});

describe("a sleeping destination", () => {
  beforeEach(() => {
    harness.directory = [
      computer(SOURCE_HOST_ID, "Old Mac"),
      personalSandbox(SANDBOX_HOST_ID, "Box", "suspended"),
    ];
    harness.sandboxes = [
      sandboxRow(SANDBOX_HOST_ID, {
        displayName: "Box",
        state: "suspended",
        environmentId: PERSONAL_ENVIRONMENT_ID,
      }),
    ];
  });

  function pickAndMove(): PromiseWithResolvers<boolean> {
    const reached = Promise.withResolvers<boolean>();
    harness.reach.mockReturnValue(reached.promise);
    openDialog(null);
    openDestinations();
    const row = screen.getByRole("option", { name: /Box/ });
    expect(row.textContent).toMatch(/Wakes on selection · .+ while awake/);
    fireEvent.click(row);
    expect(harness.wake.mock.calls).toEqual([[SANDBOX_HOST_ID]]);
    fireEvent.click(button("Move"));
    return reached;
  }

  it("shows its price, wakes it on the pick, and moves once it can be reached", async () => {
    const reached = pickAndMove();
    expect(button("Move").disabled).toBe(true);
    expect(button("Move").getAttribute("aria-busy")).toBe("true");
    expect(request).not.toHaveBeenCalled();

    await act(async () => {
      reached.resolve(true);
      await reached.promise;
    });

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(harness.clientHostIds.at(-1)).toBe(SANDBOX_HOST_ID);
  });

  it("sends nothing when the wake fails", async () => {
    const reached = pickAndMove();

    await act(async () => {
      reached.resolve(false);
      await reached.promise;
    });

    expect(button("Move").disabled).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("sends nothing after Cancel while it waits", async () => {
    const reached = pickAndMove();
    fireEvent.click(button("Cancel"));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(harness.reach.mock.calls[0][1].aborted).toBe(true);

    await act(async () => {
      reached.resolve(true);
      await reached.promise;
    });

    expect(request).not.toHaveBeenCalled();
  });
});

describe("a refused move", () => {
  function moveToPicked(): void {
    openDialog(TARGET_HOST_ID);
    fireEvent.click(button("Move"));
  }

  const NOT_TAKEN =
    "This agent can’t move to This Mac. You can clone it instead.";

  it.each([
    [
      "another environment",
      () => request.mockResolvedValue(refused("other-environment")),
    ],
    [
      "a host that does not serve the method",
      () =>
        request.mockRejectedValue(rpcError("E_HOST_UNSUPPORTED", "refused")),
    ],
  ])(
    "says the host did not take it and offers Clone: %s",
    async (_, arrange) => {
      arrange();
      moveToPicked();

      expect(await screen.findByText(NOT_TAKEN)).toBeTruthy();
      expect(button("Clone")).toBeTruthy();
      expect(getChatLiveMove("epic-1", "chat-1")).toBeNull();
      expect(harness.toast).not.toHaveBeenCalled();
      expect(harness.toastFromHostError).not.toHaveBeenCalled();
    },
  );

  it("says only that the host did not take it in the assistant task, with no Clone", async () => {
    request.mockResolvedValue(refused("other-environment"));
    openAssistantTaskDialog(TARGET_HOST_ID);
    fireEvent.click(button("Move"));

    expect(
      await screen.findByText("This agent can’t move to This Mac."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(noButton("Clone")).toBe(true);
  });

  const HELD = [
    ["source-live", () => request.mockResolvedValue(refused("source-live"))],
    [
      "a kind that was never stated",
      () =>
        request.mockRejectedValue(
          rpcError("RPC_ERROR", "KIND_UNSTATED: Nothing was changed."),
        ),
    ],
  ] as const;

  it.each(HELD)(
    "names the source a person's chat stays on, with no Clone: %s",
    async (_, arrange) => {
      arrange();
      moveToPicked();

      expect(
        await screen.findByText(
          "Open this task on Old Mac first. Then this agent can move.",
        ),
      ).toBeTruthy();
      expect(noButton("Clone")).toBe(true);
      expect(screen.getByRole("dialog").textContent).not.toContain(
        "KIND_UNSTATED",
      );
    },
  );

  it.each(HELD)(
    "asks to update a source on an older Traycer, and offers Clone: %s",
    async (_, arrange) => {
      harness.olderHostId = SOURCE_HOST_ID;
      onTestFinished(() => {
        harness.olderHostId = null;
      });
      arrange();
      moveToPicked();

      expect(
        await screen.findByText(
          "Update Traycer on Old Mac and open this task there first. Then this agent can move. You can clone it instead.",
        ),
      ).toBeTruthy();
      expect(button("Clone")).toBeTruthy();
    },
  );

  it("asks to start a source that sleeps", async () => {
    harness.directory = [
      personalSandbox(SOURCE_HOST_ID, "Old box", "suspended"),
      computer(TARGET_HOST_ID, "This Mac"),
    ];
    harness.sandboxes = [
      sandboxRow(SOURCE_HOST_ID, {
        displayName: "Old box",
        state: "suspended",
      }),
    ];
    request.mockResolvedValue(refused("source-live"));
    moveToPicked();

    expect(
      await screen.findByText(
        "Start Old box and open this task there first. Then this agent can move.",
      ),
    ).toBeTruthy();
  });

  it.each(HELD)("offers Clone for a team's chat: %s", async (_, arrange) => {
    harness.owner = TEAM_ENVIRONMENT_ID;
    harness.directory = [
      offline(teamComputer(SOURCE_HOST_ID, TEAM_ID)),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
    ];
    arrange();
    moveToPicked();

    expect(
      await screen.findByText(
        "This agent can’t move to another computer. You can clone it instead.",
      ),
    ).toBeTruthy();
    expect(button("Clone")).toBeTruthy();
  });

  it("toasts and closes when the chat has nothing saved", async () => {
    request.mockResolvedValue(refused("never-published"));
    moveToPicked();

    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(harness.toast).toHaveBeenCalledWith(
      "This agent has nothing saved to continue from.",
    );
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("is said in a toast, with nothing left moving, once the dialog is gone", async () => {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    request.mockReturnValue(reply.promise);
    const view = openDialog(TARGET_HOST_ID);
    fireEvent.click(button("Move"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    view.unmount();

    reply.resolve(refused("other-environment"));

    await waitFor(() => expect(harness.toast).toHaveBeenCalledWith(NOT_TAKEN));
    expect(getChatLiveMove("epic-1", "chat-1")).toBeNull();
  });

  it("marks any other error as a failed move whose Retry sends again, and closes", async () => {
    request.mockRejectedValueOnce(rpcError("RPC_ERROR", "refused"));
    moveToPicked();

    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(getChatLiveMove("epic-1", "chat-1")?.phase).toBe("failed");

    act(() => getChatLiveMove("epic-1", "chat-1")?.retry?.());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  });
});

describe("moving a bot and selected threads", () => {
  const ready = { ...ACCEPTED, kind: "ready" as const };
  function setup() {
    function readFolders(
      method: string,
      params: { ownerId: string; workspacePaths: string[] },
    ) {
      if (method === "worktree.getBinding") {
        if (params.ownerId === "b")
          return { binding: null, missingWorktreePaths: [] };
        return {
          missingWorktreePaths: [],
          binding: {
            entries: ["keep", "drop"].map((name, index) => ({
              workspacePath: "/" + params.ownerId + "/" + name,
              mode: "local",
              repoIdentifier: null,
              worktreePath: null,
              branch: null,
              isPrimary: index === 0,
              isImported: false,
              setupState: "succeeded",
              setupTerminalSessionId: null,
              setupExitCode: 0,
              setupFailedAt: null,
              createdAt: 1,
              ownedSubmodules: [],
            })),
          },
        };
      }
      if (method === "worktree.listByWorkspacePaths")
        return {
          workspaces: params.workspacePaths.map((workspacePath) => ({
            workspacePath,
            isGitRepo: false,
            repoIdentifier: null,
            resolvedAt: 1,
            presence: "present",
            worktrees: [],
          })),
          scriptsAtRefs: [],
        };
      throw new Error("Unexpected read " + method);
    }

    const read = vi.fn(() =>
      Promise.resolve(
        listAnswer([
          lookupRow("a", {
            originHostId: SOURCE_HOST_ID,
            ownerUserId: VIEWER_ID,
            chatKind: "thread",
            threadOf: CHAT.chatId,
          }),
        ]),
      ),
    );
    harness.client = Object.assign(chatMoveClient(request), {
      getActiveHostId: () => TARGET_HOST_ID,
      getRequestContextUserId: () => VIEWER_ID,
      requestWithSignal: (
        method: string,
        params: { ownerId: string; workspacePaths: string[] },
      ) =>
        method === "epic.listChatRecords"
          ? read()
          : Promise.resolve(readFolders(method, params)),
      requestWithSignalRequiringHostMethodVersion: request,
    });
    const task = openStoreForTest({
      epicId: CHAT.epicId,
      userId: VIEWER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    const { contextMetadata } = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
    });
    getOpenEpicRegistry().acquire(CHAT.epicId, () => task);
    onTestFinished(() => {
      releaseOpenEpicSession(CHAT.epicId);
      useAuthStore.setState({ contextMetadata });
    });
    const bot = {
      ...threadRow(CHAT.chatId),
      title: "Agent",
      chatKind: "bot" as const,
      userId: harness.owner,
    };
    function thread(id: string, title: string): ChatProjection {
      return {
        ...threadRow(id),
        title,
        parentId: bot.id,
        threadOf: bot.id,
        userId: harness.owner,
      };
    }
    const rows = [
      bot,
      thread("a", "Review notes"),
      {
        ...thread("b", "Nested discussion"),
        originThreadId: "a",
        hostId: "third",
      },
      { ...thread("old", "Earlier"), archivedAt: 10 },
      {
        ...thread("already", "On target"),
        hostId: TARGET_HOST_ID,
        externalThread: true,
      },
      {
        ...thread("external", "Outside"),
        external: {
          provider: "slack",
          title: "Support questions",
          conversationId: "outside",
          url: null,
        },
      },
      {
        ...thread("worker", "Worker"),
        chatKind: "agent" as const,
        threadOf: undefined,
      },
      { ...thread("other", "Unrelated"), userId: "another-owner" },
    ];
    const publish = (list: ChatProjection[]) =>
      task.store.setState({
        chats: {
          allIds: list.map((r) => r.id),
          byId: Object.fromEntries(list.map((r) => [r.id, r])),
        },
      });
    publish(rows);
    harness.directory.push(computer("third", "Third computer"));
    harness.bindings.set("third", personalBinding("third"));
    render(
      <EpicSessionContext value={task}>
        <QueryClientProvider client={queryClient}>
          <Opener chat={CHAT} pickedHostId={TARGET_HOST_ID} />
        </QueryClientProvider>
      </EpicSessionContext>,
    );
    function reportOwner(host: string, epoch: number) {
      task.store.setState((state) => ({
        chatRecordRefs: chatRecordRefsFromSnapshot(
          state.chatRecordRefs,
          [botRecord(host, epoch)],
          null,
          true,
        ),
      }));
    }
    return { rows, publish, thread, read, reportOwner };
  }
  function tick(name: string) {
    fireEvent.click(screen.getByRole("checkbox", { name }));
  }
  function start() {
    tick("Review notes");
    tick("Nested discussion");
    fireEvent.click(button("Move bot and 2 threads"));
  }
  function moves() {
    return request.mock.calls.map((args) =>
      chatContinueHereRequestSchema.parse(Reflect.get(args, 1)),
    );
  }
  it("offers individual visible threads, including archived and nested ones, and warns by final location", () => {
    setup();
    expect(button("Move bot only")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(
      0,
    );
    expect(screen.getByText("Third computer")).toBeTruthy();
    expect(screen.getByText("Already there")).toBeTruthy();
    expect(screen.queryByText("Activity unknown")).toBeNull();
    expect(screen.queryByText("Idle")).toBeNull();
    expect(screen.queryByText(/chat service messages/)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "On target" })).toBeNull();
    expect(screen.queryByText("Worker")).toBeNull();
    expect(screen.queryByText("Unrelated")).toBeNull();
    expect(screen.queryByText("Earlier")).toBeNull();
    fireEvent.click(button("1 archived"));
    expect(screen.getByRole("checkbox", { name: "Earlier" })).toBeTruthy();
    tick("Review notes");
    expect(
      screen.getByRole("checkbox", {
        name: "Nested discussion",
        checked: false,
      }),
    ).toBeTruthy();
    expect(button("Move bot and 1 thread")).toBeTruthy();
    expect(screen.getAllByText(/Update Traycer.*folders/)).toHaveLength(2);
    expect(screen.getByText(/Slack.*no answer/)).toBeTruthy();
    tick("Support questions");
    expect(screen.queryByText(/Slack.*no answer/)).toBeNull();
    pickHost(/Third computer/);
    expect(
      screen.queryByRole("checkbox", { name: "Nested discussion" }),
    ).toBeNull();
    expect(screen.getByRole("checkbox", { name: "On target" })).toBeTruthy();
    expect(screen.getByText(/chat service messages/)).toBeTruthy();
  });
  it("warns about commands across computers and reports a bot moved alone", async () => {
    request.mockResolvedValue(ready);
    setup();
    tick("Nested discussion");
    expect(
      screen.getByText(/Commands in the chats you move will stop/),
    ).toBeTruthy();
    tick("Nested discussion");
    fireEvent.click(button("Move bot only"));
    expect(
      await screen.findByRole("dialog", { name: "Moved the bot" }),
    ).toBeTruthy();
    expect(screen.getByText("The bot is now on This Mac.")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("stops after the bot is refused", async () => {
    request.mockResolvedValue(refused("never-published"));
    setup();
    start();
    expect(await screen.findByText(/nothing saved/)).toBeTruthy();
    expect(screen.getByText("Moved 0 of 3 chats")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    expect(harness.openTile).not.toHaveBeenCalled();
  });
  it("keeps an unconfirmed bot separate from success", async () => {
    request.mockResolvedValue(ready).mockResolvedValueOnce(ACCEPTED);
    setup();
    start();
    expect(await screen.findByText("Still checking")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    expect(harness.openTile).not.toHaveBeenCalled();
    const live = getChatLiveMove(CHAT.epicId, CHAT.chatId);
    if (!live) throw new Error("missing live move");
    act(() => settleChatLiveMoveFromStream(live, null));
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(3));
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("continues after one thread fails, then retries just that thread", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(refused("source-live"));
    setup();
    start();
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(2));
    expect(screen.getByText(/Still on Old Mac.*chat type/)).toBeTruthy();
    fireEvent.click(button("Try again for Review notes"));
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(3));
    expect(screen.getByText("Moved 3 of 3 chats")).toBeTruthy();
    expect(screen.getByText("All 3 chats are now on This Mac.")).toBeTruthy();
    expect(moves().map(({ chatId, force }) => ({ chatId, force }))).toEqual(
      [CHAT.chatId, "a", "b", "a"].map((chatId) => ({ chatId, force: false })),
    );
    expect(new Set(moves().map((m) => m.operationId)).size).toBe(4);
    expect(harness.openTile).not.toHaveBeenCalled();
  });
  it("checks the latest placement before retrying", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(refused("source-live"));
    const { read } = setup();
    read.mockResolvedValueOnce(
      rowsAnswer({
        chats: [
          lookupRow("a", {
            originHostId: TARGET_HOST_ID,
            ownerUserId: VIEWER_ID,
            chatKind: "thread",
            threadOf: CHAT.chatId,
          }),
        ],
      }),
    );
    start();
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(2));
    fireEvent.click(button("Try again for Review notes"));
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(3));
    expect(request).toHaveBeenCalledTimes(3);
  });
  function confirmSource() {
    const move = {
      epicId: CHAT.epicId,
      chatId: CHAT.chatId,
      operationId: OPERATION_ID,
      sourceHostId: TARGET_HOST_ID,
      targetHostId: SOURCE_HOST_ID,
      targetLabel: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    };
    const press = beginChatLiveMove(move);
    recordNumberedChatAnswer({
      ...move,
      press,
      stay: {
        ownerUserId: VIEWER_ID,
        ownerHostId: SOURCE_HOST_ID,
        ownerEpoch: 7,
      },
      confirmed: true,
    });
    clearChatLiveMove(CHAT.epicId, CHAT.chatId);
  }
  function botRecord(originHostId: string, ownerEpoch: number) {
    return lookupRow(CHAT.chatId, {
      originHostId,
      ownerUserId: harness.owner,
      chatKind: "bot",
      ownerEpoch,
    });
  }
  it.each(["refusal", "lost reply"])(
    "retains the team's source stay across a %s and an older snapshot",
    async (outcome) => {
      harness.owner = TEAM_ENVIRONMENT_ID;
      harness.directory = [
        teamComputer(SOURCE_HOST_ID, TEAM_ID),
        teamComputer(TARGET_HOST_ID, TEAM_ID),
      ];
      harness.bindings.clear();
      request.mockResolvedValue({
        ...ready,
        ownerUserId: TEAM_ENVIRONMENT_ID,
        ownerEpoch: 8,
      });
      if (outcome === "refusal")
        request.mockResolvedValueOnce(refused("source-live"));
      else request.mockRejectedValueOnce(rpcError("RPC_ERROR", "lost"));
      const { reportOwner, read, rows, publish } = setup();
      act(() => reportOwner(SOURCE_HOST_ID, 7));
      tick("Review notes");
      fireEvent.click(button("Move bot and 1 thread"));
      const retry = await screen.findByRole("button", {
        name: "Try again for Agent",
      });
      act(() => {
        reportOwner(TARGET_HOST_ID, 6);
        if (outcome === "lost reply")
          publish(
            rows.map((row) =>
              row.id === CHAT.chatId ? { ...row, hostId: TARGET_HOST_ID } : row,
            ),
          );
      });
      read.mockResolvedValueOnce(listAnswer([botRecord(TARGET_HOST_ID, 6)]));
      fireEvent.click(retry);
      await screen.findByText(/^(Unconfirmed|Moved 2 of 2 chats)$/);
      expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId]);
      expect(readNumberedChatMove(CHAT.epicId, CHAT.chatId)?.confirmed).toEqual(
        {
          ownerHostId: SOURCE_HOST_ID,
          ownerUserId: TEAM_ENVIRONMENT_ID,
          ownerEpoch: 7,
        },
      );
      expect(screen.getByText("Moved 0 of 2 chats")).toBeTruthy();
    },
  );
  it.each(["first send", "retry"])(
    "reconciles the cloud owner with the numbered source before the %s",
    async (stage) => {
      request.mockResolvedValue({ ...ready, ownerEpoch: 8 });
      const { reportOwner, read } = setup();
      act(() => reportOwner(SOURCE_HOST_ID, 7));
      if (stage === "retry") {
        request.mockResolvedValueOnce(refused("source-live"));
        start();
        await screen.findByRole("button", { name: "Try again for Agent" });
        read.mockResolvedValueOnce(listAnswer([botRecord(SOURCE_HOST_ID, 7)]));
      }
      queryClient.setQueryData(
        cloudChatListQueryKey({
          hostId: TARGET_HOST_ID,
          viewerUserId: VIEWER_ID,
          taskId: CHAT.epicId,
        }),
        {
          chats: [
            {
              identity: {
                taskId: CHAT.epicId,
                chatId: CHAT.chatId,
                ownerUserId: VIEWER_ID,
              },
              ownerHostId: "third",
              isOwnedByViewer: true,
            },
          ],
        },
      );
      expect(
        resolveCurrentChatOwnerHostId({
          queryClient,
          epicId: CHAT.epicId,
          chatId: CHAT.chatId,
          ownerUserId: VIEWER_ID,
          staleHostId: SOURCE_HOST_ID,
        }),
      ).toBe("third");
      if (stage === "retry") fireEvent.click(button("Try again for Agent"));
      else start();
      await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
      expect(request).toHaveBeenCalledTimes(stage === "retry" ? 1 : 0);
      expect(screen.getByText("Moved 0 of 3 chats")).toBeTruthy();
    },
  );
  it.each([
    { id: CHAT.chatId, staleHost: SOURCE_HOST_ID, epoch: 7 },
    { id: "a", staleHost: SOURCE_HOST_ID, epoch: 7 },
    { id: "a", staleHost: TARGET_HOST_ID, epoch: 6 },
  ])(
    "checks the same accepted operation for $id after losing its destination and reading epoch $epoch",
    async ({ id, staleHost, epoch }) => {
      const bot = id === CHAT.chatId;
      const name = bot ? "Agent" : "Review notes";
      const { read } = setup();
      request.mockResolvedValue({ ...ready, ownerEpoch: 8 });
      if (!bot) request.mockResolvedValueOnce({ ...ready, ownerEpoch: 8 });
      request.mockResolvedValueOnce({ ...ACCEPTED, ownerEpoch: 8 });
      start();
      await screen.findByText("Still checking");
      const operationId = moves().at(-1)?.operationId;
      act(() => {
        endPendingChatMove(CHAT.epicId, id, operationId);
        clearChatLiveMove(CHAT.epicId, id);
      });
      await screen.findByText("Unconfirmed");
      const record = (originHostId: string, ownerEpoch: number) =>
        listAnswer([
          bot
            ? botRecord(originHostId, ownerEpoch)
            : lookupRow(id, {
                ownerUserId: VIEWER_ID,
                chatKind: "thread",
                threadOf: CHAT.chatId,
                originHostId,
                ownerEpoch,
              }),
        ]);
      read
        .mockResolvedValueOnce(record(staleHost, epoch))
        .mockResolvedValueOnce(record(TARGET_HOST_ID, 8));
      fireEvent.click(button("Try again for " + name));
      await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
      expect(read).toHaveBeenCalledTimes(1);
      expect(moves().map((m) => m.chatId)).toEqual(
        bot ? [CHAT.chatId] : [CHAT.chatId, "a"],
      );
      expect(readNumberedChatMove(CHAT.epicId, id)?.operationId).toBe(
        operationId,
      );
      expect(screen.getByText("Unconfirmed")).toBeTruthy();
      fireEvent.click(button("Try again for " + name));
      await screen.findByText("Moved 3 of 3 chats");
      expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a", "b"]);
    },
  );
  it("keeps an unknown handoff when the destination cannot wake for the recheck", async () => {
    sleepingTarget();
    harness.reach
      .mockResolvedValue(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockRejectedValueOnce(rpcError("RPC_ERROR", "lost"));
    setup();
    start();
    await screen.findByText("Unconfirmed");
    fireEvent.click(button("Try again for Review notes"));
    await screen.findByText(/couldn’t wake/i);
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a"]);
  });
  it("keeps later threads queued after a lost reply until the original handoff is confirmed", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockRejectedValueOnce(rpcError("RPC_ERROR", "lost"));
    const { read } = setup();
    start();
    await screen.findByText(/^(Unconfirmed|Moved 2 of 3 chats)$/);
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a"]);
    fireEvent.click(button("Try again for Review notes"));
    await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
    expect(read).toHaveBeenCalledTimes(1);
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a"]);
    read.mockResolvedValueOnce(
      listAnswer([
        lookupRow("a", {
          originHostId: TARGET_HOST_ID,
          ownerUserId: VIEWER_ID,
          ownerEpoch: 8,
          chatKind: "thread",
          threadOf: CHAT.chatId,
        }),
      ]),
    );
    fireEvent.click(button("Try again for Review notes"));
    await screen.findByText("Moved 3 of 3 chats");
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a", "b"]);
  });
  it("rechecks the bot after the thread's destination wakes", async () => {
    sleepingTarget();
    const wake = Promise.withResolvers<boolean>();
    harness.reach.mockResolvedValueOnce(true).mockReturnValueOnce(wake.promise);
    request.mockResolvedValue(ready);
    const { reportOwner } = setup();
    tick("Review notes");
    fireEvent.click(button("Move bot and 1 thread"));
    await waitFor(() => expect(harness.reach).toHaveBeenCalledTimes(2));
    act(() => reportOwner(SOURCE_HOST_ID, 2));
    wake.resolve(true);
    await screen.findByText(/^Moved [02] of 2 chats$/);
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText("This chat moved again.")).toBeTruthy();
  });
  it.each(["first", "last"])(
    "rechecks the bot when the %s thread settles after the bot returned to its source",
    async (which) => {
      const { reportOwner } = setup();
      request
        .mockResolvedValue(ready)
        .mockResolvedValueOnce({ ...ready, ownerEpoch: 8 });
      if (which === "last") request.mockResolvedValueOnce(ready);
      request.mockResolvedValueOnce(ACCEPTED);
      start();
      await screen.findByText("Still checking");
      const live = getChatLiveMove(CHAT.epicId, which === "first" ? "a" : "b");
      if (!live) throw new Error("missing live move");
      act(() => {
        reportOwner(SOURCE_HOST_ID, 9);
        settleChatLiveMoveFromStream(live, null);
      });
      await screen.findByText(/^Moved [123] of 3 chats$/);
      expect(
        screen.getByText(
          which === "first" ? "Moved 1 of 3 chats" : "Moved 2 of 3 chats",
        ),
      ).toBeTruthy();
      expect(moves().map((m) => m.chatId)).toEqual(
        which === "first" ? [CHAT.chatId, "a"] : [CHAT.chatId, "a", "b"],
      );
      expect(
        screen.getByRole("button", { name: "Try again for Agent" }),
      ).toBeTruthy();
    },
  );
  it.each([
    { timing: "before", epoch: 6 },
    { timing: "during", epoch: 6 },
    { timing: "before", epoch: 7 },
    { timing: "before", epoch: 8 },
  ])(
    "compares destination epoch $epoch with source epoch 7 confirmed $timing the retry read",
    async ({ timing, epoch }) => {
      if (timing === "before") confirmSource();
      request
        .mockResolvedValue(ready)
        .mockResolvedValueOnce(refused("source-live"));
      const { read } = setup();
      const entered = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<LookupReply>();
      read.mockImplementationOnce(() => {
        entered.resolve();
        return answer.promise;
      });
      start();
      fireEvent.click(
        await screen.findByRole("button", { name: "Try again for Agent" }),
      );
      await entered.promise;
      if (timing === "during") act(confirmSource);
      answer.resolve(listAnswer([botRecord(TARGET_HOST_ID, epoch)]));
      await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
      const confirmed = readNumberedChatMove(
        CHAT.epicId,
        CHAT.chatId,
      )?.confirmed;
      if (epoch > 7) {
        expect(screen.getByText("Moved 3 of 3 chats")).toBeTruthy();
        expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a", "b"]);
        expect(confirmed).toMatchObject({
          ownerHostId: TARGET_HOST_ID,
          ownerEpoch: epoch,
        });
      } else {
        expect(screen.getByText("Moved 0 of 3 chats")).toBeTruthy();
        expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId]);
        expect(confirmed).toMatchObject({
          ownerHostId: SOURCE_HOST_ID,
          ownerEpoch: 7,
        });
      }
    },
  );
  it("does not treat a ready reply older than the confirmed source as a settled move", async () => {
    confirmSource();
    request.mockResolvedValue({ ...ready, ownerEpoch: 6 });
    setup();
    start();
    await screen.findByText("Moved 0 of 3 chats");
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("checks the task's newest owner before sending the bot", async () => {
    request.mockResolvedValue(ready);
    const { reportOwner } = setup();
    act(() => reportOwner("third", 7));
    start();
    await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["retry", "reply"])(
    "keeps the queue closed when a newer source record arrives during the %s",
    async (phase) => {
      const { reportOwner, read } = setup();
      request.mockResolvedValue(ready);
      if (phase === "retry") {
        request.mockResolvedValueOnce(refused("source-live"));
        read.mockImplementationOnce(() => {
          reportOwner(SOURCE_HOST_ID, 9);
          return Promise.resolve(listAnswer([botRecord(TARGET_HOST_ID, 8)]));
        });
        start();
        fireEvent.click(
          await screen.findByRole("button", { name: "Try again for Agent" }),
        );
      } else {
        request.mockImplementationOnce(() => {
          reportOwner(SOURCE_HOST_ID, 9);
          return Promise.resolve({ ...ready, ownerEpoch: 8 });
        });
        start();
      }
      await screen.findByText(/^(Unconfirmed|Moved 3 of 3 chats)$/);
      expect(screen.getByText("Moved 0 of 3 chats")).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
  it("does not warn about waiting threads while checking the last chat", async () => {
    request.mockResolvedValueOnce(ready).mockResolvedValueOnce(ACCEPTED);
    setup();
    tick("Review notes");
    fireEvent.click(button("Move bot and 1 thread"));
    await screen.findByText("Still checking");
    expect(screen.queryByText(/Closing now/)).toBeNull();
  });
  it("does not call a lost confirmation a move or start the waiting threads", async () => {
    setup();
    start();
    await screen.findByText("Still checking");
    act(() => clearChatLiveMove(CHAT.epicId, CHAT.chatId));
    expect(await screen.findByText("Unconfirmed")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("does not release threads for another press's pending destination", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(refused("source-live"));
    setup();
    start();
    const retry = await screen.findByRole("button", { name: /Try again/ });
    act(() => {
      const move = {
        epicId: CHAT.epicId,
        chatId: CHAT.chatId,
        operationId: OPERATION_ID,
        sourceHostId: SOURCE_HOST_ID,
        targetHostId: TARGET_HOST_ID,
        targetLabel: null,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      };
      const press = beginChatLiveMove(move);
      recordNumberedChatAnswer({
        ...move,
        press,
        stay: { ...MOVED_STAY, ownerHostId: TARGET_HOST_ID },
        confirmed: false,
      });
      completeChatLiveMoveRequest({ ...move, ownerHostId: TARGET_HOST_ID });
    });
    fireEvent.click(retry);
    expect(await screen.findByText(/already moving/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Moved")).toBeNull();
  });
  function sleepingTarget() {
    harness.directory = [
      computer(SOURCE_HOST_ID, "Old Mac"),
      personalSandbox(TARGET_HOST_ID, "Box", "suspended"),
    ];
    harness.sandboxes = [
      sandboxRow(TARGET_HOST_ID, {
        displayName: "Box",
        state: "suspended",
        environmentId: PERSONAL_ENVIRONMENT_ID,
      }),
    ];
  }
  it("checks a thread again after the computer wakes", async () => {
    sleepingTarget();
    const wake = Promise.withResolvers<boolean>();
    harness.reach.mockResolvedValueOnce(true).mockReturnValueOnce(wake.promise);
    request.mockResolvedValue(ready);
    const { rows, publish } = setup();
    tick("Review notes");
    fireEvent.click(button("Move bot and 1 thread"));
    await waitFor(() => expect(harness.reach).toHaveBeenCalledTimes(2));
    act(() =>
      publish(
        rows.map((r) =>
          r.id === "a" ? { ...r, chatKind: "bot", threadOf: undefined } : r,
        ),
      ),
    );
    wake.resolve(true);
    expect(await screen.findByText(/no longer a thread/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("does not resend when it cannot read the thread's current computer", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(refused("source-live"));
    const { read } = setup();
    read.mockRejectedValueOnce(new Error("unavailable"));
    start();
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(2));
    fireEvent.click(button("Try again for Review notes"));
    expect(await screen.findByText(/couldn’t check where/i)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("waits for one accepted thread to settle before starting the next", async () => {
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(ACCEPTED);
    setup();
    start();
    expect(await screen.findByText("Still checking")).toBeTruthy();
    expect(screen.getByText("Waiting")).toBeTruthy();
    expect(screen.getByText(/Closing now/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
    const live = getChatLiveMove(CHAT.epicId, "a");
    if (!live) throw new Error("missing live move");
    act(() => settleChatLiveMoveFromStream(live, null));
    await screen.findByText("Moved 3 of 3 chats");
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "a", "b"]);
  });
  it("warns for both a linked thread with no stated kind and a late conversation", () => {
    const { rows, publish, thread } = setup();
    act(() =>
      publish([
        ...rows.map((r) =>
          r.id === "external" ? { ...r, chatKind: undefined } : r,
        ),
        { ...thread("new", "Incoming"), externalThread: true },
      ]),
    );
    const linked = screen.getByRole("checkbox", { name: "Support questions" });
    expect(linked.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Slack.*no answer/)).toBeTruthy();
    expect(screen.getByText(/chat service messages.*no answer/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
    expect(screen.getByText(/Incoming.*added/)).toBeTruthy();
  });
  it("keeps the reason for a selected thread that disappears before the move", async () => {
    request.mockResolvedValue(ready);
    const { rows, publish } = setup();
    tick("Review notes");
    act(() => publish(rows.filter((r) => r.id !== "a")));
    fireEvent.click(button("Move bot only"));
    await screen.findByText("Moved the bot");
    expect(screen.getByText(/Review notes.*no longer available/)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("describes the computer and conversation warning to the checkbox", () => {
    setup();
    expect(
      screen.getByRole("checkbox", {
        name: "Support questions",
        description: /Old Mac.*Slack.*no answer/,
      }),
    ).toBeTruthy();
  });
  it("offers a checked retry only in the group after the reply is lost", async () => {
    request.mockRejectedValueOnce(rpcError("RPC_ERROR", "lost"));
    setup();
    start();
    await screen.findByText("Unconfirmed");
    expect(getChatLiveMove(CHAT.epicId, CHAT.chatId)?.retry).toBeNull();
    expect(
      screen.getByRole("button", { name: /Try again.*Agent/ }),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("keeps edited folders separate through a change of destination and a retry", async () => {
    recordNegotiatedHostManifest(TARGET_HOST_ID, {
      "chat.continueHere": { major: 1, minor: 3 },
    });
    const empty = { binding: null, missingWorktreePaths: [] };
    harness.sourceClient = Object.assign(chatMoveClient(request), {
      getActiveHostId: () => SOURCE_HOST_ID,
      getRequestContextUserId: () => VIEWER_ID,
      requestWithSignal: () => Promise.resolve(empty),
    });
    request
      .mockResolvedValue(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(refused("source-live"));
    setup();
    tick("Review notes");
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Change folders for Review notes",
      }),
    );
    fireEvent.click(button("Move without keep"));
    fireEvent.click(button("Done changing folders for Review notes"));
    pickHost(/Third computer/);
    pickHost(/This Mac/);
    tick("Nested discussion");
    for (const name of ["Agent", "Review notes"]) {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Change folders for " + name,
        }),
      );
      fireEvent.click(button("Move without drop"));
      fireEvent.click(button("Done changing folders for " + name));
    }
    await screen.findByText("No folder");
    fireEvent.click(button("Move bot and 2 threads"));
    await waitFor(() => expect(screen.getAllByText("Moved")).toHaveLength(2));
    fireEvent.click(button("Try again for Review notes"));
    await screen.findByText("Moved 3 of 3 chats");
    expect(
      moves().map((m) => [
        m.chatId,
        m.worktreeIntent?.entries.map((e) => e.workspacePath),
      ]),
    ).toEqual([
      [CHAT.chatId, ["/" + CHAT.chatId + "/keep"]],
      ["a", ["/a/keep"]],
      ["b", []],
      ["a", ["/a/keep"]],
    ]);
  });
  it("moves a team's saved thread and leaves the empty one disabled", async () => {
    harness.owner = TEAM_ENVIRONMENT_ID;
    harness.directory = [
      teamComputer(SOURCE_HOST_ID, TEAM_ID),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
    ];
    harness.bindings.clear();
    request.mockResolvedValue({ ...ready, ownerUserId: TEAM_ENVIRONMENT_ID });
    const { rows, publish } = setup();
    act(() =>
      publish(
        rows.map((row) =>
          row.id === "a" ? { ...row, firstMessageAt: null } : row,
        ),
      ),
    );
    expect(screen.getByText("Nothing saved yet")).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Review notes" })
        .hasAttribute("disabled"),
    ).toBe(true);
    tick("Support questions");
    fireEvent.click(button("Move bot and 1 thread"));
    await screen.findByText("Moved 2 of 2 chats");
    expect(moves().map((m) => m.chatId)).toEqual([CHAT.chatId, "external"]);
  });
  it("reports changed membership while waiting for the bot", async () => {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    request.mockReturnValueOnce(reply.promise);
    const { rows, publish, thread } = setup();
    start();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    act(() =>
      publish([
        ...rows
          .filter((r) => r.id !== "a")
          .map((r) =>
            r.id === "b"
              ? { ...r, chatKind: "bot" as const, threadOf: undefined }
              : r,
          ),
        thread("extra", "New discussion"),
      ]),
    );
    reply.resolve(ready);
    await screen.findByText(/New discussion/);
    await waitFor(() =>
      expect(screen.getAllByText(/no longer/)).toHaveLength(2),
    );
    expect(request).toHaveBeenCalledTimes(1);
  });
});
