const fleetIndicators = vi.hoisted(() => ({
  chats: {} as Record<string, object>,
}));
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: ({
    scopes,
    unaskedHostIds,
  }: {
    scopes: ReadonlyArray<{ hostId: string; chatIds: ReadonlyArray<string> }>;
    unaskedHostIds: ReadonlySet<string>;
  }) =>
    scopes.map((scope) => ({
      hostId: scope.hostId,
      chatIds: scope.chatIds,
      dead: false,
      reachable: true,
      asked: !unaskedHostIds.has(scope.hostId),
      data: {
        epics: {},
        chats: Object.fromEntries(
          scope.chatIds.flatMap((chatId) =>
            Object.hasOwn(fleetIndicators.chats, chatId)
              ? [[chatId, fleetIndicators.chats[chatId]]]
              : [],
          ),
        ),
        complete: true,
      },
      hasAnswer: true,
      isPending: false,
      error: null,
    })),
}));
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  publishAgentActivity,
  resetAgentActivity,
} from "@/__tests__/agent-activity-harness";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  beginChatLiveMove,
  failChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import type { SplitDirection } from "@/stores/epics/canvas/types";
import { TestEpicSessionWrapper } from "./test-epic-session";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import {
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "./test-epic-session-harness";

import { anyTooltipHasText } from "@/components/ui/__tests__/tooltip-probe";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    state: { location: { pathname: "/" } },
    history: {},
    navigate: vi.fn(),
  }),
}));

// A terminal tab asks whether its host is a stopped or destroyed sandbox.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));

// `EpicSessionProvider` opens its own durable transport via this factory; the
// fake supplies "no socket in tests". This suite needs no live replica, so it
// keeps the jsdom setup file's coreless worker and does not touch the worker
// seam.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

// `null` support is "still negotiating", which keeps the notification feed -
// and therefore the tab's indicator derivation - on the local host path these
// tests already stub.
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

// Terminal titles resolve through the tab's bound-host client; these tests
// assert chat/artifact titles outside a <HostRuntimeProvider>, so stub the
// host seam (a null client keeps the terminal.list query disabled).
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: () => undefined }),
}));

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({
    setNodeRef: (_element: HTMLElement | null) => undefined,
    listeners: {},
    isDragging: false,
  }),
  useDroppable: () => ({
    setNodeRef: (_element: HTMLElement | null) => undefined,
  }),
}));

// The environment arm is a team environment's own stream: the one source a
// team host's chat title reaches its creator through.
const armRows = vi.hoisted((): { value: readonly CloudChatSummary[] } => ({
  value: [],
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: (taskId: string) =>
    taskId.length === 0 ? [] : armRows.value,
}));

// Intentionally do not mock ChatProgressIcon: title-generation composition
// must exercise real running / notification / idle-default precedence.

const EPIC_ID = "epic-tab-strip-title";
const CHAT_ID = "chat-1";
const GROUP_ID = "group-1";
// These tests assert titles/tooltips/spinners, not activation state, so the
// canvas store is left unseeded - `useTabActivation` returns all-false here.
const VIEW_TAB_ID = "view-tab-1";
const TAB = {
  id: CHAT_ID,
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "New chat",
  hostId: "host-test",
};

const harness = createEpicSessionTestHarness(EPIC_ID);
let queryClient: QueryClient;

// The tab's chat is a bot's agent: a bot's own tab draws its mascot, and
// these tests read the status a chat's tab draws.
const BOT_CHAT_ID = "bot-1";

const CHAT_ROWS = [
  listedChatRecord({
    chatId: BOT_CHAT_ID,
    title: "New chat",
    parentChatId: null,
    ownerUserId: "viewer-1",
    originHostId: TAB.hostId,
    docResident: true,
  }),
  listedChatRecord({
    chatId: CHAT_ID,
    title: "New chat",
    parentChatId: BOT_CHAT_ID,
    ownerUserId: "viewer-1",
    originHostId: TAB.hostId,
    docResident: true,
  }),
];

const SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: CHAT_ROWS,
};

function renderTabStrip(tab: typeof TAB, canRenameTabs: boolean): void {
  const onSelectTab = vi.fn<(groupId: string, tabId: string) => void>();
  const onCloseTab = vi.fn<(groupId: string, tabId: string) => void>();
  const onPromotePreview = vi.fn<(groupId: string) => void>();
  const onSplit = vi.fn<(groupId: string, direction: SplitDirection) => void>();
  const onCloseGroup = vi.fn<(groupId: string) => void>();
  const onOpenBlankTab = vi.fn<(groupId: string) => void>();
  const onMenuTab = vi.fn<(groupId: string, tabId: string) => void>();
  const onMenuGroup = vi.fn<(groupId: string) => void>();
  const onMenuSplit =
    vi.fn<
      (
        groupId: string,
        tabId: string,
        axis: SplitDirection,
        leading: boolean,
      ) => void
    >();
  const onRevealInSidebar = vi.fn<() => void>();

  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        <TabStrip
          epicId={EPIC_ID}
          tabId={VIEW_TAB_ID}
          groupId={GROUP_ID}
          tabs={[tab]}
          activeTabId={tab.instanceId}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onPromotePreview={onPromotePreview}
          onSplit={onSplit}
          onCloseGroup={onCloseGroup}
          onOpenBlankTab={onOpenBlankTab}
          canRenameTabs={canRenameTabs}
          menuHandlers={{
            onClose: onMenuTab,
            onCloseOthers: onMenuTab,
            onCloseRight: onMenuTab,
            onCloseAll: onMenuGroup,
            onSplit: onMenuSplit,
            onRevealInSidebar,
            onRename: () => undefined,
          }}
        />
      </TestEpicSessionWrapper>
    </QueryClientProvider>,
  );
}

async function flushEpicSnapshot(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function markChatWorking(): void {
  publishAgentActivity([
    {
      hostId: "host-a",
      byEpic: { [EPIC_ID]: { working: [CHAT_ID], turn: [CHAT_ID] } },
    },
  ]);
}

/** Lists the tab's chat again with `edit`. A document-resident row changes at its own revision 0. */
function listChatRowEdit(
  edit: Pick<
    ChatRecordSummaryV17,
    "title" | "archived" | "archivedAt" | "updatedAt"
  >,
): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected open epic handle");
  listChatRecords(
    handle,
    CHAT_ROWS.map((row) =>
      row.chatId === CHAT_ID ? { ...row, ...edit } : row,
    ),
  );
}

describe("TabStrip title", () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    harness.install(SEED, "owner");
    fleetIndicators.chats = {};
  });

  afterEach(() => {
    cleanup();
    resetChatLiveMovesForTests();
    queryClient.clear();
    __resetAppLocalNotificationsStoreForTests();
    resetAgentActivity();
    harness.teardown();
    useEpicCanvasStore.getState().clearAllTitleGenerationPending();
    armRows.value = [];
  });

  it("renders projected artifact titles over the canvas tab's opening name", async () => {
    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(screen.getAllByRole("tab", { name: "New chat" })).toHaveLength(1);

    act(() => {
      listChatRowEdit({
        title: "Generated title",
        archived: false,
        archivedAt: null,
        updatedAt: 0,
      });
    });

    await waitFor(() => {
      expect(
        screen.getAllByRole("tab", { name: "Generated title" }),
      ).toHaveLength(1);
    });
    expect(screen.queryAllByRole("tab", { name: "New chat" })).toHaveLength(0);
    expect(screen.getByLabelText("Close Generated title")).not.toBeNull();
  });

  it("adds a tooltip trigger to the canvas tab title", async () => {
    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    const tab = screen.getByTestId(`tab-item-${TAB.instanceId}`);
    const title = screen.getByTestId(`tab-title-${TAB.instanceId}`);

    expect(tab.getAttribute("data-slot")).not.toBe("tooltip-trigger");
    expect(title.getAttribute("data-slot")).toBe("tooltip-trigger");
  });

  it("keeps an archived chat tab open with a faded icon and archive title prefix", async () => {
    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    const title = screen.getByTestId(`tab-title-${TAB.instanceId}`);
    expect(within(title).queryByText("Archived")).toBeNull();

    act(() => {
      listChatRowEdit({
        title: "New chat",
        archived: true,
        archivedAt: 123,
        updatedAt: 0,
      });
    });

    await waitFor(() => {
      expect(within(title).getByText("Archived")).toBeTruthy();
    });
    const archivedIcon = screen.getByTestId("archived-tab-icon");
    expect(archivedIcon.className).toContain("opacity-50");
    expect(within(title).getByText("Archived").className).toContain(
      "font-semibold",
    );
    expect(screen.getByTestId(`tab-item-${TAB.instanceId}`)).toBeTruthy();

    act(() => {
      listChatRowEdit({
        title: "New chat",
        archived: false,
        archivedAt: null,
        updatedAt: 0,
      });
    });

    await waitFor(() => {
      expect(within(title).queryByText("Archived")).toBeNull();
    });
    expect(screen.getByTestId(`tab-item-${TAB.instanceId}`)).toBeTruthy();
  });

  it("shows a spinner while chat title generation is pending", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.getByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
  });

  it("the title spinner ends when the arm row carries a team host chat's title", async () => {
    // A team host keys the chat it creates by its environment: the creator
    // holds an untitled stand-in, and the arm serves the generated title.
    const standIn: ChatProjection = {
      id: CHAT_ID,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: "viewer-1",
      ownedByViewer: true,
      hostId: TAB.hostId,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      settings: null,
      archivedAt: null,
    };
    armRows.value = [
      {
        identity: {
          taskId: EPIC_ID,
          chatId: CHAT_ID,
          ownerUserId: "env-pool",
        },
        ownerHostId: TAB.hostId,
        createdAt: 1,
        visibility: "task",
        title: "E2E Sandbox Test",
        isTitleEditedByUser: false,
        parentChatId: null,
        isArchived: false,
        runSettingsSummary: null,
        metadataUpdatedAt: 2,
        headSha256: null,
        publishedAt: null,
        throughRecordSeq: null,
        isOwnedByViewer: false,
      },
    ];
    renderTabStrip({ ...TAB, name: "Untitled agent" }, true);
    await flushEpicSnapshot();
    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) throw new Error("expected open epic handle");
    // The seeded chat is titled, which would settle a mark made while it is
    // still on screen; the send marks the title pending once its stand-in is
    // held.
    act(() => {
      handle.store.setState({
        chats: { allIds: [CHAT_ID], byId: { [CHAT_ID]: standIn } },
      });
    });
    act(() => {
      useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "");
    });

    await waitFor(() => {
      expect(
        screen.getAllByRole("tab", { name: "E2E Sandbox Test" }),
      ).toHaveLength(1);
    });
    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeNull();
  });

  it.each([BOT_CHAT_ID, CHAT_ID])(
    "labels the running dot Moving until a move fails for %s",
    async (chatId) => {
      renderTabStrip({ ...TAB, id: chatId }, true);
      await flushEpicSnapshot();
      const move = {
        epicId: EPIC_ID,
        chatId,
        sourceHostId: TAB.hostId,
        targetHostId: "new-host",
        targetLabel: null,
        retry: null,
      };
      act(() => {
        beginChatLiveMove({
          ...move,
          carriedMessages: null,
          carriedTranscriptWindow: null,
        });
      });
      const mark = screen.getByRole("status", { name: "Moving" });
      expect(mark.querySelector("[data-testid]")).toBeTruthy();
      expect(anyTooltipHasText("Moving")).toBe(true);
      act(() => {
        failChatLiveMove({ ...move, errorMessage: "Busy" });
      });
      expect(screen.queryByRole("status", { name: "Moving" })).toBeNull();
    },
  );

  it("keeps the title spinner while showing a running dot on first-send overlap", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.getByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();

    act(() => {
      markChatWorking();
    });

    await waitFor(() => {
      expect(
        screen.getByTestId(`chat-tab-state-activity-${CHAT_ID}`),
      ).toBeTruthy();
    });
    expect(anyTooltipHasText("Running")).toBe(true);
    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
  });

  it("shows the chat's pending-approval dot beside the title spinner", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");
    fleetIndicators.chats = {
      [CHAT_ID]: {
        pendingApproval: true,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: false,
      },
    };

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    expect(
      screen.getByTestId(`chat-tab-state-approval-${CHAT_ID}`),
    ).toBeTruthy();
    expect(screen.getByRole("status", { name: "Needs you" })).toBeTruthy();
  });

  it("shows the chat's pending-interview dot beside the title spinner", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");
    fleetIndicators.chats = {
      [CHAT_ID]: {
        pendingApproval: false,
        pendingInterview: true,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: false,
      },
    };

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    expect(
      screen.getByTestId(`chat-tab-state-interview-${CHAT_ID}`),
    ).toBeTruthy();
    expect(screen.getByRole("status", { name: "Needs you" })).toBeTruthy();
  });

  it("shows the chat's unread-failure dot beside the title spinner", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");
    fleetIndicators.chats = {
      [CHAT_ID]: {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: true,
        unreadDone: false,
      },
    };

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    const failure = screen.getByTestId(`chat-tab-state-failure-${CHAT_ID}`);
    expect(failure.getAttribute("data-status-dot")).toBe("failure");
    expect(screen.getByRole("status", { name: "Failed" })).toBeTruthy();
  });

  it("updates the mounted row from an app-local unread failure and clears it when read", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");
    useAppLocalNotificationsStore.getState().activateIdentity("viewer-1");
    renderTabStrip(TAB, true);
    const row = await screen.findByTestId(`tab-item-${TAB.instanceId}`);
    expect(
      screen.getByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();

    act(() => {
      emitChatStreamErrorNotification({
        hostId: TAB.hostId,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        details: {
          code: "CONNECTION_LOST",
          reason: "Connection lost",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    });
    expect(screen.getByTestId(`tab-item-${TAB.instanceId}`)).toBe(row);
    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    expect(
      screen.getByTestId(`chat-tab-state-failure-${CHAT_ID}`),
    ).toBeTruthy();

    act(() => {
      useAppLocalNotificationsStore.getState().markAllAsRead(Date.now());
    });
    expect(
      screen.queryByTestId(`chat-tab-state-failure-${CHAT_ID}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    expect(screen.getByTestId(`tab-item-${TAB.instanceId}`)).toBe(row);
  });

  it("shows the chat's unread-done dot beside the title spinner", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");
    fleetIndicators.chats = {
      [CHAT_ID]: {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: true,
      },
    };

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();
    expect(
      screen
        .getByTestId(`chat-tab-state-done-${CHAT_ID}`)
        .getAttribute("data-status-dot"),
    ).toBe("done");
    expect(screen.getByRole("status", { name: "Unread" })).toBeTruthy();
  });

  it("clears chat title spinner when generation completes with the same title", async () => {
    useEpicCanvasStore.getState().markChatTitlePending(CHAT_ID, "New chat");

    renderTabStrip(TAB, true);
    await flushEpicSnapshot();

    expect(
      screen.getByTestId(`tab-title-generating-${TAB.instanceId}`),
    ).toBeTruthy();

    act(() => {
      listChatRowEdit({
        title: "New chat",
        archived: false,
        archivedAt: null,
        updatedAt: Date.now() + 1_000,
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId(`tab-title-generating-${TAB.instanceId}`),
      ).toBeNull();
    });
  });

  it("hides the canvas tab edit-title menu item when title edits are disabled", async () => {
    renderTabStrip(TAB, true);
    await flushEpicSnapshot();
    fireEvent.contextMenu(screen.getByTestId(`tab-item-${TAB.instanceId}`));

    expect(await screen.findByText("Edit Title")).not.toBeNull();
    cleanup();

    renderTabStrip(TAB, false);
    await flushEpicSnapshot();
    fireEvent.contextMenu(screen.getByTestId(`tab-item-${TAB.instanceId}`));

    expect(screen.queryByText("Edit Title")).toBeNull();
  });

  it("keeps the Edit Title input mounted and focused after the menu closes", async () => {
    renderTabStrip(TAB, true);
    await flushEpicSnapshot();
    fireEvent.contextMenu(screen.getByTestId(`tab-item-${TAB.instanceId}`));
    fireEvent.click(await screen.findByText("Edit Title"));

    // Guards the NON-MODAL tab menu: a modal menu's focus trap pulls focus
    // back as it closes, the input blur-commits and unmounts, and this fails.
    const input = await screen.findByTestId(
      `tab-title-input-${TAB.instanceId}`,
    );
    await waitFor(() => expect(document.activeElement).toBe(input));
  });
});
