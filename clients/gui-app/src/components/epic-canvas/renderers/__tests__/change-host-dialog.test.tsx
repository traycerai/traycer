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
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type {
  EnvironmentHostBinding,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostRpcRegistry } from "@/lib/host";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ChangeHostDialog } from "@/components/epic-canvas/renderers/change-host-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetChatLiveMovesForTests } from "@/lib/chats/chat-live-move-state";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  chatMoveClient,
  chatMoveRunnerHost,
  computer,
  ENVIRONMENTS,
  offline,
  PERSONAL_ENVIRONMENT_ID,
  personalBinding,
  personalSandbox,
  registryRows,
  SANDBOX_HOST_ID,
  moveOfSourceTab,
  sandboxRow,
  SOURCE_HOST_ID,
  TARGET_HOST_ID,
  TEAM_ENVIRONMENT_ID,
  TEAM_ID,
  teamComputer,
  VIEWER_ID,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import type { ChatOfferSource } from "../use-chat-clone-offer";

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
  failedHostIds: [] as string[],
  retryFailed: vi.fn(),
  runnerHost: null as MockRunnerHost | null,
  client: null as HostClient<HostRpcRegistry> | null,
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
    ownSettingsHostIds: [],
    failedHostIds: harness.failedHostIds,
    retryFailed: harness.retryFailed,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    harness.clientHostIds.push(hostId);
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
    useChatOfferOwner: () => ({
      ownerUserId: harness.owner,
      isLoading: harness.ownerLoading,
    }),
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
  readonly chat: ChatOfferSource;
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

function openDialogOn(chat: ChatOfferSource, pickedHostId: string | null) {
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
  harness.failedHostIds = [];
  harness.owner = VIEWER_ID;
  harness.ownerLoading = false;
  harness.clientHostIds.length = 0;
  harness.finishClone = null;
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
  harness.client = chatMoveClient(request);
  resetNegotiatedManifests();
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
  it("asks once before moving, then sends one request to the picked host and opens the chat there", async () => {
    openDialog(null);
    expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /This Mac/ }));

    expect(
      screen.getByRole("dialog", { name: "Move to This Mac?" }),
    ).toBeTruthy();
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
    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.openTile.mock.calls[0][0].node).toMatchObject({
      id: "chat-1",
      hostId: TARGET_HOST_ID,
    });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      chat: "a chat nobody names an owner of as the viewer's",
      named: "",
      hosts: [
        computer(SOURCE_HOST_ID, "Old Mac"),
        computer(TARGET_HOST_ID, "This Mac"),
      ],
      boundOwnerId: VIEWER_ID,
      ownerUserId: VIEWER_ID,
    },
    {
      chat: "a chat nobody names an owner of, on a team's computer, as the team's",
      named: "",
      hosts: [
        teamComputer(SOURCE_HOST_ID, TEAM_ID),
        teamComputer(TARGET_HOST_ID, TEAM_ID),
      ],
      boundOwnerId: VIEWER_ID,
      ownerUserId: TEAM_ENVIRONMENT_ID,
    },
    {
      chat: "a chat whose surface names its owner as that owner's",
      named: "owner-a",
      hosts: [
        computer(SOURCE_HOST_ID, "Old Mac"),
        computer(TARGET_HOST_ID, "This Mac"),
      ],
      boundOwnerId: "owner-a",
      ownerUserId: "owner-a",
    },
  ])("moves $chat and opens it so", async (row) => {
    const { named, hosts, boundOwnerId, ownerUserId } = row;
    const binding = personalBinding(TARGET_HOST_ID);
    harness.bindings = new Map([
      [
        TARGET_HOST_ID,
        {
          ...binding,
          environment: { ...binding.environment, ownerId: boundOwnerId },
        },
      ],
    ]);
    harness.owner = named;
    harness.directory = hosts;
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    request.mockReturnValue(reply.promise);
    openDialog(TARGET_HOST_ID);
    fireEvent.click(button("Move"));
    // Soft, so that the owner the chat is opened as is checked either way.
    expect.soft(moveOfSourceTab()?.ownerUserId).toBe(ownerUserId);

    reply.resolve(ACCEPTED);

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(harness.openTile.mock.calls[0][0].chatOwnerUserId).toBe(ownerUserId);
  });

  describe("a chat nobody names an owner of, moved beside another person's chat of the same id", () => {
    afterEach(coolAllEpics);

    const PICKERS = [
      {
        whose: "the signed-in person's",
        hosts: [
          computer(SOURCE_HOST_ID, "Old Mac"),
          computer(TARGET_HOST_ID, "This Mac"),
        ],
        ownerUserId: VIEWER_ID,
      },
      {
        whose: "the team's, on a team's computer",
        hosts: [
          teamComputer(SOURCE_HOST_ID, TEAM_ID),
          teamComputer(TARGET_HOST_ID, TEAM_ID),
        ],
        ownerUserId: TEAM_ENVIRONMENT_ID,
      },
    ];

    /** Another person's tab of this id on the computer the chat moves to. */
    function openTheirTabOnTarget(hosts: HostDirectoryEntry[]) {
      harness.owner = "";
      harness.directory = hosts;
      warmEpicAtHost(
        "epic-1",
        [
          chatProjection("chat-1", {
            userId: "owner-b",
            hostId: TARGET_HOST_ID,
            ownedByViewer: false,
          }),
        ],
        SOURCE_HOST_ID,
      );
      harness.openTile.mockImplementation((intent) => {
        openTileWithNavigation(intent, commitWithoutNavigation, {
          ...MANUAL_TILE_OPEN,
          provenance: "user",
        });
        return null;
      });
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab("epic-1", "Epic");
      const canvas = () => {
        const held = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (held === undefined) throw new Error("expected canvas");
        return held;
      };
      store.openTileInTab(tabId, {
        id: "chat-1",
        instanceId: "their-tab",
        type: "chat",
        name: "Theirs",
        hostId: TARGET_HOST_ID,
        ownerUserId: "owner-b",
      });
      return {
        tabId,
        canvas,
        theirs: canvas().tilesByInstanceId["their-tab"],
        front: () => {
          const [pane] = collectPanes(canvas().root);
          return canvas().tilesByInstanceId[pane.activeTabId ?? ""];
        },
      };
    }

    it.each(PICKERS)(
      "opens the moved copy in front, as $whose, when its tab was closed before the answer",
      async ({ hosts, ownerUserId }) => {
        const open = openTheirTabOnTarget(hosts);
        useEpicCanvasStore.getState().openTileInTab(open.tabId, {
          id: "chat-1",
          instanceId: "source-tab",
          type: "chat",
          name: "Agent",
          hostId: SOURCE_HOST_ID,
        });
        const reply = Promise.withResolvers<ChatContinueHereResponse>();
        request.mockReturnValue(reply.promise);
        openDialog(TARGET_HOST_ID);
        fireEvent.click(button("Move"));
        const [pane] = collectPanes(open.canvas().root);
        act(() =>
          useEpicCanvasStore
            .getState()
            .closeCanvasTab(open.tabId, pane.id, "source-tab"),
        );

        reply.resolve(ACCEPTED);

        await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
        expect(open.front()).toMatchObject({
          type: "published-chat",
          chatId: "chat-1",
          ownerUserId,
          ownerHostId: TARGET_HOST_ID,
        });
        expect(open.canvas().tilesByInstanceId["their-tab"]).toBe(open.theirs);
      },
    );

    it("moves the team chat's open copy from the computer it leaves", async () => {
      const [, team] = PICKERS;
      const open = openTheirTabOnTarget(team.hosts);
      const copy = makePublishedChatTileRef({
        taskId: "epic-1",
        chatId: "chat-1",
        ownerUserId: team.ownerUserId,
        ownerHostId: SOURCE_HOST_ID,
        name: "Agent",
        hostId: SOURCE_HOST_ID,
      });
      useEpicCanvasStore.getState().openTileInTab(open.tabId, copy);
      openDialog(TARGET_HOST_ID);

      fireEvent.click(button("Move"));

      await waitFor(() => {
        expect(
          Object.values(open.canvas().tilesByInstanceId).filter(
            (tile) => tile?.type === "published-chat",
          ),
        ).toEqual([
          expect.objectContaining({
            ownerUserId: team.ownerUserId,
            ownerHostId: TARGET_HOST_ID,
          }),
        ]);
      });
      expect(open.canvas().tilesByInstanceId["their-tab"]).toBe(open.theirs);
    });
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

    expect(
      screen.getByText("Choose a computer to continue this thread."),
    ).toBeTruthy();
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

  it("goes straight to the question for a host picked elsewhere", () => {
    openDialog(TARGET_HOST_ID);

    expect(
      screen.getByRole("dialog", { name: "Move to This Mac?" }),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("shows the list, and why, for a picked host outside the environment", () => {
    harness.directory.push(teamComputer("host-team", TEAM_ID));
    openDialog("host-team");

    expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();
    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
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

      expect(screen.getByRole("option", { name: /This Mac/ })).toBeTruthy();
      expect(screen.queryByRole("option", { name: /Work Mac/ })).toBeNull();
      expect(screen.getAllByText(ELSEWHERE)).toHaveLength(1);
    },
  );

  it("says nothing of it over a list that leaves none of their computers out", () => {
    openDialog(null);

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
    const [only, ...others] = screen.getAllByRole("option");
    expect(others).toEqual([]);
    expect(only.textContent).toContain(
      harness.directory.find((entry) => entry.hostId === "host-team")?.label,
    );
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
      expect(moveOfSourceTab()).toBeNull();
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
    expect(moveOfSourceTab()).toBeNull();
  });

  it("marks any other error as a failed move whose Retry sends again, and closes", async () => {
    request.mockRejectedValueOnce(rpcError("RPC_ERROR", "refused"));
    moveToPicked();

    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(moveOfSourceTab()?.phase).toBe("failed");

    act(() => moveOfSourceTab()?.retry?.());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  });
});
