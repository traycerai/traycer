import { useState, type ReactNode } from "react";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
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
  resetNegotiatedManifests,
  recordNegotiatedHostManifest,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostRpcRegistry } from "@/lib/host";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import { ChatDeadTileBannerContainer } from "@/components/epic-canvas/renderers/chat-tile";
import {
  chatMoveClient,
  chatMoveRunnerHost,
  computer,
  ENVIRONMENTS,
  MOVED_STAY,
  offline,
  openMovedChatTab,
  PERSONAL_ENVIRONMENT_ID,
  personalSandbox,
  registryRows,
  SANDBOX_HOST_ID,
  sandboxRow,
  SOURCE_HOST_ID,
  VIEWER_ID,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import type { ChatOfferSource } from "@/components/epic-canvas/renderers/use-chat-clone-offer";
import {
  getChatLiveMove,
  settleChatLiveMoveFromStream,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  openChangeHost,
  useChangeHostDialogStore,
} from "@/stores/chats/change-host-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

/**
 * The dialog drawn by its task tab, not by the control that opened it: the real
 * banner, mount, destinations and move. The stubs are the ones the dialog's own
 * tests use, and the banner's reads of the chat and its sandbox.
 */

const harness = vi.hoisted(() => ({
  directory: [] as HostDirectoryEntry[],
  sandboxes: [] as SandboxSummary[],
  runnerHost: null as MockRunnerHost | null,
  client: null as HostClient<HostRpcRegistry> | null,
  reach: vi.fn<(hostId: string, signal: AbortSignal) => Promise<boolean>>(),
}));

vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", () => ({
  useTaskSandboxScope: () => ({ kind: "unknown", teamId: null }),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/lib/host-error-toast", () => ({ toastFromHostError: vi.fn() }));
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
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    harness.directory.find((entry) => entry.hostId === hostId) ?? null,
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
  useSandboxRow: () => undefined,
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
    data: { environments: ENVIRONMENTS },
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => true,
  useHostEnvironmentBindings: () => ({
    byHostId: new Map<string, EnvironmentHostBinding>(),
    ownSettingsHostIds: [],
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => harness.client,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: () => undefined,
  wakeSandboxOnPickAndReach: (
    host: { readonly hostId: string },
    signal: AbortSignal,
  ) => harness.reach(host.hostId, signal),
}));
vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-chat-sandbox-state")
  >()),
  useChatSandboxState: () => ({ kind: "none" }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/use-chat-clone-on-host-switch")
    >()),
    useChatCloneTargetLabel: () => null,
  }),
);
vi.mock("@/components/epic-canvas/renderers/use-chat-clone-offer", () => ({
  useChatOfferOwner: () => ({ ownerUserId: "viewer-1", isLoading: false }),
  useChatCloneOffer: () => ({
    sourceOwnerUserId: "viewer-1",
    sourceTitle: "Agent",
    chatKind: "bot",
    ownedByViewer: true,
    environmentOwned: false,
    offer: {
      cloning: false,
      unavailableOnPool: false,
      readUnavailableOnPool: () => false,
      clone: () => undefined,
    },
  }),
}));

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
const CHAT = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  chatId: CHAT_ID,
  sourceHostId: SOURCE_HOST_ID,
  sourceOwnerUserId: VIEWER_ID,
};

const request = vi.fn<() => Promise<ChatContinueHereResponse>>();
let queryClient = new QueryClient();

/** The banner stays while its computer is offline; the mount stays either way. */
function TaskTab(props: {
  readonly onBanner: (remove: () => void) => void;
}): ReactNode {
  const [offlineSource, setOfflineSource] = useState(true);
  props.onBanner(() => setOfflineSource(false));
  return (
    <>
      {offlineSource ? (
        <ChatDeadTileBannerContainer
          {...CHAT}
          hostLabel="Old Mac"
          reason="host-offline"
          showsPublishedCopy={false}
          testId="banner"
          renderExtraActions={undefined}
        />
      ) : null}
      <ChangeHostDialogMount tabId={TAB_ID} />
    </>
  );
}

function renderTaskTab(): { readonly removeBanner: () => void } {
  let remove: () => void = () => undefined;
  render(
    <QueryClientProvider client={queryClient}>
      <TaskTab
        onBanner={(next) => {
          remove = next;
        }}
      />
    </QueryClientProvider>,
  );
  return { removeBanner: () => act(() => remove()) };
}

function openChatTab(tabId: string): void {
  openMovedChatTab({
    tabId,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId: SOURCE_HOST_ID,
  });
}

function requestDialog(chat: ChatOfferSource): void {
  openChangeHost({
    chat,
    name: "Agent",
    pickedHostId: null,
    mobileTarget: null,
  });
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

beforeEach(() => {
  recordNegotiatedHostManifest("host-mini", {
    "chat.continueHere": { major: 1, minor: 2 },
  });
  harness.runnerHost = chatMoveRunnerHost();
  harness.directory = [
    offline(computer(SOURCE_HOST_ID, "Old Mac")),
    personalSandbox(SANDBOX_HOST_ID, "Box", "suspended"),
  ];
  harness.sandboxes = [
    sandboxRow(SANDBOX_HOST_ID, {
      displayName: "Box",
      state: "suspended",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    }),
  ];
  harness.reach.mockReset();
  request.mockReset();
  request.mockResolvedValue({
    kind: "accepted",
    operationId: "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11",
    ownerHostId: SANDBOX_HOST_ID,
    ...MOVED_STAY,
  });
  harness.client = chatMoveClient(request);
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  useChangeHostDialogStore.setState(
    useChangeHostDialogStore.getInitialState(),
    true,
  );
  resetNegotiatedManifests();
  resetChatLiveMovesForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getChatSessionRegistryForTests().disposeAll();
});

/** Opens the dialog from the banner and moves to the sleeping sandbox. */
function moveFromBanner(): {
  readonly reached: PromiseWithResolvers<boolean>;
  readonly removeBanner: () => void;
} {
  const reached = Promise.withResolvers<boolean>();
  harness.reach.mockReturnValue(reached.promise);
  openChatTab(TAB_ID);
  const tab = renderTaskTab();
  fireEvent.click(button("Change host"));
  pickHost(/Box/);
  expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
  expect(button("Move to")).toBeTruthy();
  fireEvent.click(button("Move"));
  return { reached, removeBanner: tab.removeBanner };
}

async function answer(reached: PromiseWithResolvers<boolean>): Promise<void> {
  await act(async () => {
    reached.resolve(true);
    await reached.promise;
  });
}

describe("the Change host dialog of a task tab", () => {
  it("keeps waiting for the woken host after its banner goes, then moves once", async () => {
    const { reached, removeBanner } = moveFromBanner();

    removeBanner();

    expect(screen.queryByTestId("banner")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    expect(button("Move").getAttribute("aria-busy")).toBe("true");
    expect(button("Cancel").disabled).toBe(false);
    expect(request).not.toHaveBeenCalled();

    await answer(reached);

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]).toEqual(
      expect.arrayContaining([
        "chat.continueHere",
        expect.objectContaining({ chatId: CHAT_ID }),
      ]),
    );
  });

  it("goes with the chat's tab, ending the wait and sending nothing", async () => {
    const { reached } = moveFromBanner();
    const root =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root ?? null;
    const pane = collectPanes(root).at(0);
    if (pane === undefined) throw new Error("the tab has no pane");

    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(TAB_ID, pane.id, `tile-${CHAT_ID}`);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.reach.mock.calls[0][1].aborted).toBe(true);
    expect(useChangeHostDialogStore.getState().byTabId[TAB_ID]).toBeUndefined();

    await answer(reached);

    expect(request).not.toHaveBeenCalled();
  });

  it("keeps one task tab's wait while the dialog opens in another", async () => {
    const reached = Promise.withResolvers<boolean>();
    harness.reach.mockReturnValue(reached.promise);
    openChatTab(TAB_ID);
    openMovedChatTab({
      tabId: "tab-2",
      epicId: EPIC_ID,
      chatId: "chat-2",
      hostId: SOURCE_HOST_ID,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChangeHostDialogMount tabId={TAB_ID} />
        <ChangeHostDialogMount tabId="tab-2" />
      </QueryClientProvider>,
    );
    act(() => requestDialog(CHAT));
    pickHost(/Box/);
    fireEvent.click(button("Move"));

    act(() => requestDialog({ ...CHAT, tabId: "tab-2", chatId: "chat-2" }));

    expect(harness.reach.mock.calls[0][1].aborted).toBe(false);
    // The second tab's dialog is on its own list, with nothing picked.
    openDestinations();
    expect(screen.getByRole("option", { name: /Box/ })).toBeTruthy();

    await answer(reached);

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]).toEqual(
      expect.arrayContaining([
        "chat.continueHere",
        expect.objectContaining({ chatId: CHAT_ID }),
      ]),
    );
  });

  it("moves a chat open in two task tabs once, to the host picked last", async () => {
    harness.directory = [
      ...harness.directory,
      personalSandbox("host-mini", "Mini", "awake"),
    ];
    harness.sandboxes = [
      ...harness.sandboxes,
      sandboxRow("host-mini", {
        displayName: "Mini",
        state: "awake",
        environmentId: PERSONAL_ENVIRONMENT_ID,
      }),
    ];
    const reached = Promise.withResolvers<boolean>();
    harness.reach.mockReturnValue(reached.promise);
    openChatTab(TAB_ID);
    openChatTab("tab-2");
    render(
      <QueryClientProvider client={queryClient}>
        <ChangeHostDialogMount tabId={TAB_ID} />
        <ChangeHostDialogMount tabId="tab-2" />
      </QueryClientProvider>,
    );
    act(() => requestDialog(CHAT));
    pickHost(/Box/);
    fireEvent.click(button("Move"));

    // The second tab can name another source, as after a failed move.
    act(() =>
      requestDialog({ ...CHAT, tabId: "tab-2", sourceHostId: "host-gone" }),
    );
    openDestinations();
    fireEvent.click(button("Browse all hosts"));
    fireEvent.click(screen.getByRole("option", { name: /Mini/ }));
    fireEvent.click(button("Move"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    await answer(reached);

    expect(request).toHaveBeenCalledTimes(1);
    expect(harness.reach).toHaveBeenCalledTimes(1);
    expect(harness.reach.mock.calls[0]).toEqual([
      SANDBOX_HOST_ID,
      expect.objectContaining({ aborted: true }),
    ]);
  });

  it.each([
    { changed: "chat", next: { ...CHAT, chatId: "chat-2" } },
    {
      changed: "source computer",
      next: { ...CHAT, sourceHostId: "host-gone" },
    },
  ])(
    "starts over when the same task tab asks for another $changed",
    async ({ next }) => {
      openMovedChatTab({
        tabId: TAB_ID,
        epicId: EPIC_ID,
        chatId: "chat-2",
        hostId: SOURCE_HOST_ID,
      });
      const { reached } = moveFromBanner();

      act(() => requestDialog(next));

      expect(harness.reach.mock.calls[0][1].aborted).toBe(true);
      expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
      expect(button("Move").disabled).toBe(true);

      await answer(reached);

      expect(request).not.toHaveBeenCalled();
    },
  );

  it("keeps the wait while its task tab is not the one in front", async () => {
    const reached = Promise.withResolvers<boolean>();
    harness.reach.mockReturnValue(reached.promise);
    openChatTab(TAB_ID);
    const tab = (focused: boolean) => (
      <QueryClientProvider client={queryClient}>
        <SurfacePresentationBoundary visible focused={focused}>
          <ChangeHostDialogMount tabId={TAB_ID} />
        </SurfacePresentationBoundary>
      </QueryClientProvider>
    );
    const view = render(tab(true));
    act(() => requestDialog(CHAT));
    pickHost(/Box/);
    fireEvent.click(button("Move"));

    view.rerender(tab(false));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.reach.mock.calls[0][1].aborted).toBe(false);

    view.rerender(tab(true));
    expect(screen.getByRole("dialog", { name: "Move agent" })).toBeTruthy();
    await answer(reached);

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  });

  it("draws nothing for a request of another task tab", () => {
    openChatTab("tab-2");
    openChatTab(TAB_ID);
    renderTaskTab();

    act(() => {
      openChangeHost({
        chat: { ...CHAT, tabId: "tab-2" },
        name: "Agent",
        pickedHostId: null,
        mobileTarget: null,
      });
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useChangeHostDialogStore.getState().byTabId["tab-2"]).toBeDefined();
  });
});
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

it("keeps the group move after the source tab closes", async () => {
  const task = openStoreForTest({
    epicId: CHAT.epicId,
    userId: VIEWER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  onTestFinished(() => task.dispose());
  const bot: ChatProjection = {
    id: CHAT_ID,
    title: "Bot",
    chatKind: "bot",
    userId: VIEWER_ID,
    hostId: SOURCE_HOST_ID,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    ownedByViewer: true,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
  const thread: ChatProjection = {
    ...bot,
    id: "child",
    title: "Notes",
    parentId: CHAT_ID,
    threadOf: CHAT_ID,
    chatKind: "thread",
  };
  task.store.setState({
    chats: {
      allIds: [CHAT_ID, thread.id],
      byId: { [CHAT_ID]: bot, [thread.id]: thread },
    },
  });
  const reached = Promise.withResolvers<boolean>();
  harness.reach.mockReturnValue(reached.promise);
  openChatTab(TAB_ID);
  openMovedChatTab({
    tabId: "thread-tab",
    epicId: CHAT.epicId,
    chatId: thread.id,
    hostId: SOURCE_HOST_ID,
  });
  requestDialog(CHAT);
  render(
    <EpicSessionContext value={task}>
      <QueryClientProvider client={queryClient}>
        <ChangeHostDialogMount tabId={TAB_ID} />
      </QueryClientProvider>
    </EpicSessionContext>,
  );
  pickHost(/Box/);
  fireEvent.click(screen.getByRole("checkbox", { name: "Notes" }));
  fireEvent.click(button("Move bot and 1 thread"));
  const pane = collectPanes(
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root ?? null,
  ).at(0);
  if (!pane) throw new Error("missing pane");
  act(() => {
    useEpicCanvasStore
      .getState()
      .closeCanvasTab(TAB_ID, pane.id, `tile-${CHAT_ID}`);
  });
  expect(screen.getByRole("dialog")).toBeTruthy();
  await answer(reached);
  expect(await screen.findByText("Still checking")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  const live = getChatLiveMove(CHAT.epicId, CHAT_ID);
  if (!live) throw new Error("missing bot move");
  act(() => settleChatLiveMoveFromStream(live, null));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const moved = useEpicCanvasStore.getState().canvasByTabId["thread-tab"];
  expect(Object.values(moved?.tilesByInstanceId ?? {})).toEqual([
    expect.objectContaining({
      type: "chat",
      id: thread.id,
      hostId: SANDBOX_HOST_ID,
    }),
  ]);
});
