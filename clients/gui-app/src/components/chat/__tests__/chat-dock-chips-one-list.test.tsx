import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { useId } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  ChatLowerDock,
  type DockRowHotspot,
} from "@/components/chat/chat-lower-dock";
import {
  ChatDockCompactStripProvider,
  type ChatDockCompactChipModel,
} from "@/components/chat/chat-dock-compact-strip";
import {
  ChatDockRowLeadContext,
  type ChatDockRowLead,
} from "@/components/chat/chat-dock-compact-context";
import {
  CourierWorkerList,
  CourierWorkingStatus,
} from "@/components/courier/courier-working-line";
import { courierWorkerSections } from "@/components/courier/courier-worker-sections";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  CourierBotDoingContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useChatDockChrome } from "@/components/epic-canvas/renderers/use-chat-dock-chrome";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  SAMPLE_AGENT_DESCENDANTS,
  SAMPLE_BACKGROUND_ITEMS,
  SAMPLE_QUEUE,
  SAMPLE_RESTORE,
  SAMPLE_SANDBOXES,
  SAMPLE_SELF_AGENT,
  SAMPLE_TODO,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatDockSection } from "@/lib/chat/chat-dock-sections";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import {
  chatDockKey,
  selectWorkerListEntry,
  useChatDockOpenSection,
  useChatDockOpenStore,
  type WorkerList,
} from "@/stores/chats/chat-dock-open-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  setWorkerListOpen,
  useWorkerListOpen,
} from "@/stores/task-bots/working-agents-open-store";

vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: (props: { readonly label: string }) => (
    <button type="button">{props.label}</button>
  ),
}));

vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStart: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStop: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAll: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDelete: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandConfigureIsPending: () => false,
    useManagedCommandRelaunchOnHostRestart: (
      _target: unknown,
      streamed: { relaunchOnHostRestart: boolean },
    ) => streamed.relaunchOnHostRestart,
    useManagedCommandConfigure: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAllIsPending: () => false,
    useManagedCommandDeliverHeld: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeldIsPending: () => false,
  }),
);

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: vi.fn(),
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

const EPIC_ID = "epic-one-list";
const CHAT_ID = "chat-one-list";
const HOST_ID = "host-one-list";
const PANEL_ID = "dock-panel-one-list";

const WORKER_LISTS: ReadonlyArray<WorkerList> = ["working", "failed"];
const DOCK_PILL_SECTIONS: ReadonlyArray<
  Exclude<ChatDockSection, "activeAgents">
> = ["filesChanged", "background", "sandboxes", "todo"];

type ChipListId = WorkerList | ChatDockSection;

const EMPTY_QUEUE: ChatSessionState["queue"] = { status: "idle", items: [] };
const WORKERS = courierWorkerLists({ working: 2, waiting: 1, failed: 2 });

function hotspot(hasContent: boolean): DockRowHotspot {
  return {
    hotspotRef: () => undefined,
    shown: true,
    hasContent,
    ghost: false,
    editing: false,
  };
}

function dockChipModel(section: ChatDockSection): ChatDockCompactChipModel {
  return {
    section,
    glyph: section,
    hotspotRef: null,
    working: false,
    text: "1",
    lineDeltas: null,
    awake: false,
    label: `${section} pill`,
    detail: `${section} detail`,
    pulseToken: null,
  };
}

function chipTestId(id: ChipListId): string {
  if (id === "working") return "courier-workers-chip";
  if (id === "failed") return "courier-failed-workers-chip";
  return `chat-dock-chip-${id}`;
}

function isWorkerChip(id: ChipListId): id is WorkerList {
  return id === "working" || id === "failed";
}

function renderSandboxRow(sandbox: SandboxSummary) {
  return <div data-testid={`sandbox-row-${sandbox.id}`}>{sandbox.id}</div>;
}

function UnifiedChipDockHarness(props: {
  readonly epicId: string;
  readonly chatId: string;
}) {
  const chatKey = chatDockKey(props.epicId, props.chatId);
  const openSection = useChatDockOpenSection(chatKey);
  const toggleSection = useChatDockOpenStore((state) => state.toggleSection);
  const workerListId = useId();
  const openWorkerList = useWorkerListOpen(props.epicId, props.chatId);
  const shownWorkerList =
    openWorkerList !== null && WORKERS[openWorkerList].length > 0
      ? openWorkerList
      : null;
  const lead: ChatDockRowLead = {
    status: (
      <CourierWorkingStatus working={false} workers={WORKERS.working.length} />
    ),
    workerSections: courierWorkerSections({
      epicId: props.epicId,
      chatId: props.chatId,
      workers: WORKERS,
      shownList: shownWorkerList,
      listId: workerListId,
    }),
    list:
      shownWorkerList === null ? null : (
        <CourierWorkerList
          epicId={props.epicId}
          chatId={props.chatId}
          self={SAMPLE_SELF_AGENT}
          surface="dock"
          list={shownWorkerList}
          listId={workerListId}
          workers={WORKERS[shownWorkerList]}
          stopTargets={[]}
        />
      ),
  };
  return (
    <LazyMotion features={domAnimation}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider delayDuration={0}>
          <CourierSkinContext value>
            <CourierBotDoingContext value="thinking">
              <ChatDockRowLeadContext value={lead}>
                <ChatDockCompactStripProvider
                  value={{
                    chips: DOCK_PILL_SECTIONS.map(dockChipModel),
                    openSection,
                    panelId: PANEL_ID,
                    onToggle: (section) => {
                      toggleSection(chatKey, section);
                    },
                  }}
                >
                  <ChatLowerDock
                    snapshotLoaded
                    epicId={props.epicId}
                    chatId={props.chatId}
                    viewTabId="tab-1"
                    selfAgent={SAMPLE_SELF_AGENT}
                    activeAgents={SAMPLE_AGENT_DESCENDANTS}
                    todo={SAMPLE_TODO}
                    codexGoal={null}
                    restore={SAMPLE_RESTORE}
                    queue={EMPTY_QUEUE}
                    folded={new Set<ChatDockSection>(DOCK_PILL_SECTIONS)}
                    dockOrder={DOCK_PILL_SECTIONS}
                    queueRegion={{
                      hotspotRef: null,
                      editing: false,
                      folded: false,
                    }}
                    hotspots={{
                      filesChanged: hotspot(true),
                      activeAgents: hotspot(false),
                      background: hotspot(true),
                      sandboxes: hotspot(true),
                      todo: hotspot(true),
                      goal: hotspot(false),
                    }}
                    backgroundItems={SAMPLE_BACKGROUND_ITEMS}
                    sandboxes={SAMPLE_SANDBOXES}
                    sandboxRow={renderSandboxRow}
                    runningManagedCommandCount={0}
                    portForwardCount={0}
                    heldManagedCommandCount={0}
                    backgroundStopPendingTaskIds={new Set()}
                    backgroundStopAllPending={false}
                    backgroundSessionStopPending={false}
                    activeTurnStatus={null}
                    canAct
                    readOnly={false}
                    editingQueueItemId={null}
                    topSpacing="normal"
                    scrollRegionMaxHeightClass="max-h-96"
                    onQueueEdit={() => undefined}
                    onQueueCancel={() => undefined}
                    onQueueAbortSteer={() => undefined}
                    onQueueReorder={() => undefined}
                    onQueueLegacyResume={null}
                    onQueueSteerNow={() => undefined}
                    onBackgroundItemClick={() => undefined}
                    onBackgroundItemStop={() => null}
                    onBackgroundItemsStopAll={() => null}
                    onBackgroundSessionStop={() => null}
                  />
                </ChatDockCompactStripProvider>
              </ChatDockRowLeadContext>
            </CourierBotDoingContext>
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </LazyMotion>
  );
}

const DETAILED_DRAG_SECTIONS: ReadonlyArray<ChatDockSection> = [
  "activeAgents",
  "filesChanged",
];

function DetailedActiveAgentsDock(props: {
  readonly epicId: string;
  readonly chatId: string;
}) {
  const chatKey = chatDockKey(props.epicId, props.chatId);
  const openSection = useChatDockOpenSection(chatKey);
  const toggleSection = useChatDockOpenStore((state) => state.toggleSection);
  return (
    <LazyMotion features={domAnimation}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider delayDuration={0}>
          <CourierSkinContext value={false}>
            <RootDndProvider>
              <ChatDockCompactStripProvider
                value={{
                  chips: DETAILED_DRAG_SECTIONS.map(dockChipModel),
                  openSection,
                  panelId: PANEL_ID,
                  onToggle: (section) => {
                    toggleSection(chatKey, section);
                  },
                }}
              >
                <ChatLowerDock
                  snapshotLoaded
                  epicId={props.epicId}
                  chatId={props.chatId}
                  viewTabId="tab-1"
                  selfAgent={SAMPLE_SELF_AGENT}
                  activeAgents={SAMPLE_AGENT_DESCENDANTS}
                  todo={null}
                  codexGoal={null}
                  restore={SAMPLE_RESTORE}
                  queue={EMPTY_QUEUE}
                  folded={new Set<ChatDockSection>(DETAILED_DRAG_SECTIONS)}
                  dockOrder={DETAILED_DRAG_SECTIONS}
                  queueRegion={{
                    hotspotRef: null,
                    editing: false,
                    folded: false,
                  }}
                  hotspots={{
                    filesChanged: hotspot(true),
                    activeAgents: hotspot(true),
                    background: hotspot(false),
                    sandboxes: hotspot(false),
                    todo: hotspot(false),
                    goal: hotspot(false),
                  }}
                  backgroundItems={[]}
                  sandboxes={[]}
                  sandboxRow={renderSandboxRow}
                  runningManagedCommandCount={0}
                  portForwardCount={0}
                  heldManagedCommandCount={0}
                  backgroundStopPendingTaskIds={new Set()}
                  backgroundStopAllPending={false}
                  backgroundSessionStopPending={false}
                  activeTurnStatus={null}
                  canAct
                  readOnly={false}
                  editingQueueItemId={null}
                  topSpacing="normal"
                  scrollRegionMaxHeightClass="max-h-96"
                  onQueueEdit={() => undefined}
                  onQueueCancel={() => undefined}
                  onQueueAbortSteer={() => undefined}
                  onQueueReorder={() => undefined}
                  onQueueLegacyResume={null}
                  onQueueSteerNow={() => undefined}
                  onBackgroundItemClick={() => undefined}
                  onBackgroundItemStop={() => null}
                  onBackgroundItemsStopAll={() => null}
                  onBackgroundSessionStop={() => null}
                />
              </ChatDockCompactStripProvider>
            </RootDndProvider>
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </LazyMotion>
  );
}

async function renderDetailedActiveAgentsDock(): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <DetailedActiveAgentsDock epicId={EPIC_ID} chatId={CHAT_ID} />
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByTestId("chat-dock-chip-activeAgents");
}

function allChipButtons(): ReadonlyArray<HTMLButtonElement> {
  const row = screen.getByTestId("chat-dock-chip-row");
  return [
    ...row.querySelectorAll<HTMLButtonElement>(
      '[data-testid="courier-workers-chip"], [data-testid="courier-failed-workers-chip"], [data-testid^="chat-dock-chip-"]',
    ),
  ];
}

function assertChipAriaInvariants(openId: ChipListId | null): void {
  const chips = allChipButtons();
  expect(chips.length).toBeGreaterThanOrEqual(2);
  const pressed = chips.filter(
    (chip) => chip.getAttribute("aria-pressed") === "true",
  );
  const withControls = chips.filter(
    (chip) => chip.getAttribute("aria-controls") !== null,
  );
  if (openId === null) {
    expect(pressed).toHaveLength(0);
    expect(withControls).toHaveLength(0);
    return;
  }
  const expectedChip = screen.getByTestId(chipTestId(openId));
  expect(pressed).toEqual([expectedChip]);
  expect(withControls).toEqual([expectedChip]);
  const controlsId = expectedChip.getAttribute("aria-controls");
  expect(controlsId).not.toBeNull();
  if (controlsId !== null) {
    expect(document.getElementById(controlsId)).not.toBeNull();
  }
}

function assertOnlyListMounted(
  openId: ChipListId | null,
  requireNoLeavingGhost: boolean,
): void {
  const workerLists = document.querySelectorAll("[data-worker-list]");
  const dockSlots = document.querySelectorAll(
    '[data-testid="chat-dock-attached-panel-slot"]',
  );
  const liveDockPanels = document.querySelectorAll(
    '[data-testid="chat-dock-attached-panel"]',
  );
  const leavingGhosts = document.querySelectorAll("[data-panel-leaving]");

  if (requireNoLeavingGhost) {
    expect(leavingGhosts).toHaveLength(0);
  }
  if (openId === null) {
    expect(workerLists).toHaveLength(0);
    expect(liveDockPanels).toHaveLength(0);
  } else if (isWorkerChip(openId)) {
    expect(workerLists).toHaveLength(1);
    expect(workerLists[0]?.getAttribute("data-worker-list")).toBe(openId);
    expect(dockSlots).toHaveLength(0);
    expect(liveDockPanels).toHaveLength(0);
  } else {
    expect(workerLists).toHaveLength(0);
    expect(dockSlots).toHaveLength(1);
    expect(liveDockPanels).toHaveLength(1);
    expect(liveDockPanels[0]?.getAttribute("data-dock-section")).toBe(openId);
  }
  assertChipAriaInvariants(openId);
}

function focusAndClickChip(id: ChipListId): HTMLButtonElement {
  const chip = screen.getByTestId(chipTestId(id));
  if (!(chip instanceof HTMLButtonElement)) {
    throw new Error(`expected button for ${id}`);
  }
  chip.focus();
  fireEvent.click(chip);
  return chip;
}

function stubPanelScrolling(): void {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: Element) {
      return this.hasAttribute("data-dock-panel-body") ? 500 : 0;
    },
  );
}

function stubPointerCapture(): void {
  if (typeof HTMLElement.prototype.setPointerCapture !== "function") {
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  }
  if (typeof HTMLElement.prototype.hasPointerCapture !== "function") {
    Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
      configurable: true,
      writable: true,
      value: () => false,
    });
  }
  if (typeof HTMLElement.prototype.releasePointerCapture !== "function") {
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  }
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  coolAllEpics();
  useChatDockOpenStore.setState({ openByChat: new Map() });
  useEpicDndStore.setState({ activeSource: null });
  useSettingsStore.setState({ chatDockPanelHeight: 0.33 });
  useThemeLibraryStore.setState({ panelAnimations: true });
  useLayoutStore.getState().replaceAll(DEFAULT_LAYOUT_SNAPSHOT);
});

describe("store key-mapping and single-value invariant", () => {
  it("replaces dock section and worker list atomically in one store slot per (epicId, chatId)", () => {
    const key = chatDockKey(EPIC_ID, CHAT_ID);
    let updates = 0;
    const unsubscribe = useChatDockOpenStore.subscribe(() => {
      updates += 1;
    });
    try {
      useChatDockOpenStore.getState().toggleSection(key, "filesChanged");
      expect(updates).toBe(1);
      expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
      expect(useChatDockOpenStore.getState().openByChat.get(key)).toBe(
        "filesChanged",
      );
      expect(
        selectWorkerListEntry(
          useChatDockOpenStore.getState().openByChat,
          EPIC_ID,
          CHAT_ID,
        ),
      ).toBeNull();

      setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
      expect(updates).toBe(2);
      expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
      expect(useChatDockOpenStore.getState().openByChat.get(key)).toEqual({
        list: "working",
        shown: true,
      });

      useChatDockOpenStore.getState().toggleSection(key, "background");
      expect(updates).toBe(3);
      expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
      expect(useChatDockOpenStore.getState().openByChat.get(key)).toBe(
        "background",
      );
      expect(
        selectWorkerListEntry(
          useChatDockOpenStore.getState().openByChat,
          EPIC_ID,
          CHAT_ID,
        ),
      ).toBeNull();

      setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
      expect(updates).toBe(4);
      expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
      expect(useChatDockOpenStore.getState().openByChat.get(key)).toEqual({
        list: "failed",
        shown: true,
      });
    } finally {
      unsubscribe();
    }
  });

  it("does not cross-close when clearing the opposite kind", () => {
    const key = chatDockKey(EPIC_ID, CHAT_ID);

    useChatDockOpenStore.getState().toggleSection(key, "sandboxes");
    setWorkerListOpen(EPIC_ID, CHAT_ID, null);
    expect(useChatDockOpenStore.getState().openByChat.get(key)).toBe(
      "sandboxes",
    );

    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    useChatDockOpenStore.getState().closeSection(key);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC_ID,
        CHAT_ID,
      ),
    ).toEqual({ list: "working", shown: true });
  });

  it("isolates two different tasks sharing the same chatId when opening a worker list", () => {
    const taskA = "epic-alpha";
    const taskB = "epic-beta";
    const sharedChatId = "shared-chat";
    const keyA = chatDockKey(taskA, sharedChatId);
    const keyB = chatDockKey(taskB, sharedChatId);

    useChatDockOpenStore.getState().toggleSection(keyA, "filesChanged");
    useChatDockOpenStore.getState().toggleSection(keyB, "todo");

    setWorkerListOpen(taskA, sharedChatId, "working");

    // Task A switched to its working list; task B still holds todo and has no worker list open.
    expect(useChatDockOpenStore.getState().openByChat.get(keyA)).toEqual({
      list: "working",
      shown: true,
    });
    expect(useChatDockOpenStore.getState().openByChat.get(keyB)).toBe("todo");
    expect(
      renderHook(() => useWorkerListOpen(taskA, sharedChatId)).result.current,
    ).toBe("working");
    expect(
      renderHook(() => useWorkerListOpen(taskB, sharedChatId)).result.current,
    ).toBeNull();

    setWorkerListOpen(taskA, sharedChatId, null);
    expect(
      useChatDockOpenStore.getState().openByChat.get(keyA),
    ).toBeUndefined();
    expect(useChatDockOpenStore.getState().openByChat.get(keyB)).toBe("todo");
  });
});

describe("cross-group and same-group chip switching", () => {
  const crossGroupPairs: ReadonlyArray<readonly [ChipListId, ChipListId]> = [
    ...WORKER_LISTS.flatMap((worker) =>
      DOCK_PILL_SECTIONS.map((section) => [worker, section] as const),
    ),
    ...DOCK_PILL_SECTIONS.flatMap((section) =>
      WORKER_LISTS.map((worker) => [section, worker] as const),
    ),
  ];

  it.each(crossGroupPairs)(
    "replaces %s with %s with only one list mounted, no leaving ghost, and focus on the new chip",
    (fromId, toId) => {
      render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);

      const firstChip = focusAndClickChip(fromId);
      assertOnlyListMounted(fromId, true);
      expect(document.activeElement).toBe(firstChip);

      const secondChip = focusAndClickChip(toId);
      assertOnlyListMounted(toId, true);
      expect(document.activeElement).toBe(secondChip);
    },
  );

  it("switches within the worker group and closes when toggling the open worker chip", () => {
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);

    const workingChip = focusAndClickChip("working");
    assertOnlyListMounted("working", true);
    expect(document.activeElement).toBe(workingChip);

    const failedChip = focusAndClickChip("failed");
    assertOnlyListMounted("failed", true);
    expect(document.activeElement).toBe(failedChip);

    focusAndClickChip("working");
    assertOnlyListMounted("working", true);

    focusAndClickChip("working");
    assertOnlyListMounted(null, true);
  });

  it("switches within the dock group and closes when toggling the open dock chip", () => {
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);

    const filesChip = focusAndClickChip("filesChanged");
    assertOnlyListMounted("filesChanged", true);
    expect(document.activeElement).toBe(filesChip);

    const backgroundChip = focusAndClickChip("background");
    assertOnlyListMounted("background", false);
    expect(document.activeElement).toBe(backgroundChip);

    focusAndClickChip("filesChanged");
    assertOnlyListMounted("filesChanged", false);

    focusAndClickChip("filesChanged");
    assertOnlyListMounted(null, false);
  });
});

describe("Escape and focus for both panel kinds", () => {
  it.each(WORKER_LISTS)(
    "closes the %s worker list on Escape inside the list and returns focus to its chip",
    (list) => {
      render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
      const chip = focusAndClickChip(list);
      const panel = document.querySelector(`[data-worker-list="${list}"]`);
      if (panel === null) throw new Error(`missing worker list ${list}`);
      const rowButton = panel.querySelector("button");
      if (!(rowButton instanceof HTMLButtonElement)) {
        throw new Error(`missing row button in ${list}`);
      }
      rowButton.focus();

      fireEvent.keyDown(rowButton, { key: "Escape" });

      assertOnlyListMounted(null, true);
      expect(document.activeElement).toBe(chip);
    },
  );

  it.each(WORKER_LISTS)(
    "closes the %s worker list on Escape on its chip and keeps focus on the chip",
    (list) => {
      render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
      const chip = focusAndClickChip(list);

      fireEvent.keyDown(chip, { key: "Escape" });

      assertOnlyListMounted(null, true);
      expect(document.activeElement).toBe(chip);
    },
  );

  it("closes an open attached dock panel on Escape inside the panel and returns focus to its chip", () => {
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    const panel = screen.getByTestId("chat-dock-attached-panel");
    const innerButton = panel.querySelector("button");
    const target = innerButton ?? panel;
    if (target instanceof HTMLElement) target.focus();

    fireEvent.keyDown(target, { key: "Escape" });

    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
  });

  it("closes an open attached dock panel on Escape pressed on its open chip", () => {
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("background");

    fireEvent.keyDown(chip, { key: "Escape" });

    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
  });

  it("closes an open attached dock panel on Escape inside chat-dock-pill-actions and returns focus to its chip", () => {
    const { rerender } = render(
      <UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />,
    );
    const chip = focusAndClickChip("filesChanged");
    const slot = screen.getByTestId("chat-dock-attached-panel-slot");
    const actionsHost = screen.getByTestId("chat-dock-pill-actions");
    const undoAll = screen.getByTestId("accumulated-undo-all");
    expect(slot.contains(actionsHost)).toBe(true);
    expect(actionsHost.contains(undoAll)).toBe(true);
    undoAll.focus();

    fireEvent.keyDown(undoAll, { key: "Escape" });

    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);

    rerender(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    assertOnlyListMounted(null, false);
  });

  it("cancels an active resize drag on Escape while keeping the panel open, then closes on a second Escape", () => {
    stubPanelScrolling();
    stubPointerCapture();
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    const handle = screen.getByTestId("chat-dock-attached-panel-resize");
    handle.focus();

    fireEvent.pointerDown(handle, { clientY: 240, pointerId: 1 });
    fireEvent.keyDown(handle, { key: "Escape" });

    // Drag cancelled, panel remains open.
    assertOnlyListMounted("filesChanged", true);

    // Not dragging anymore: Escape closes the panel and returns focus to the chip.
    fireEvent.keyDown(handle, { key: "Escape" });

    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
  });

  it("cancels an active resize drag on Escape even after focus moves to the open chip and saves no height change on pointerUp", () => {
    stubPanelScrolling();
    stubPointerCapture();
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    const handle = screen.getByTestId("chat-dock-attached-panel-resize");
    const initialHeight = useSettingsStore.getState().chatDockPanelHeight;

    fireEvent.pointerDown(handle, { clientY: 240, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 140, pointerId: 1 });
    // Simulate Shift+Tab moving focus to the open chip mid-drag.
    chip.focus();
    expect(document.activeElement).toBe(chip);

    // First Escape cancels only the resize drag and leaves the panel open.
    fireEvent.keyDown(chip, { key: "Escape" });
    assertOnlyListMounted("filesChanged", true);

    // Releasing the pointer afterward saves no height change.
    fireEvent.pointerUp(handle, { clientY: 140, pointerId: 1 });
    expect(useSettingsStore.getState().chatDockPanelHeight).toBe(initialHeight);

    // Second Escape closes the panel and keeps focus on the chip.
    fireEvent.keyDown(chip, { key: "Escape" });
    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
  });

  it("cancels an active resize drag when a modal dialog opens and lets a single Escape close the dialog", () => {
    stubPanelScrolling();
    stubPointerCapture();
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    focusAndClickChip("filesChanged");
    const handle = screen.getByTestId("chat-dock-attached-panel-resize");
    const initialHeight = useSettingsStore.getState().chatDockPanelHeight;
    expect(handle.getAttribute("aria-valuenow")).toBe("33");

    fireEvent.pointerDown(handle, { clientY: 240, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 140, pointerId: 1 });
    expect(handle.getAttribute("aria-valuenow")).not.toBe("33");

    // Open the real Undo all confirm dialog mid-resize; focus moves into the dialog.
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    const dialog = screen.getByRole("dialog");
    expect(handle.getAttribute("aria-valuenow")).toBe("33");

    // A single Escape inside the dialog closes it immediately while Files changed stays open.
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    assertOnlyListMounted("filesChanged", true);

    // Releasing the pointer afterward saves no height change.
    fireEvent.pointerUp(handle, { clientY: 140, pointerId: 1 });
    expect(useSettingsStore.getState().chatDockPanelHeight).toBe(initialHeight);
  });

  it("cancels an active resize drag on lostpointercapture and window blur so the next Escape is never swallowed", () => {
    stubPanelScrolling();
    stubPointerCapture();
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    const initialHeight = useSettingsStore.getState().chatDockPanelHeight;

    // 1. lostpointercapture without pointerUp.
    let handle = screen.getByTestId("chat-dock-attached-panel-resize");
    expect(handle.getAttribute("aria-valuenow")).toBe("33");
    fireEvent.pointerDown(handle, { clientY: 240, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 140, pointerId: 1 });
    expect(handle.getAttribute("aria-valuenow")).not.toBe("33");

    fireEvent(handle, new Event("lostpointercapture", { bubbles: true }));
    expect(handle.getAttribute("aria-valuenow")).toBe("33");
    expect(useSettingsStore.getState().chatDockPanelHeight).toBe(initialHeight);

    // First Escape closes the panel immediately (not swallowed by a stale drag).
    chip.focus();
    fireEvent.keyDown(chip, { key: "Escape" });
    assertOnlyListMounted(null, false);

    // 2. window blur without pointerUp.
    focusAndClickChip("filesChanged");
    handle = screen.getByTestId("chat-dock-attached-panel-resize");
    expect(handle.getAttribute("aria-valuenow")).toBe("33");
    fireEvent.pointerDown(handle, { clientY: 240, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 140, pointerId: 1 });
    expect(handle.getAttribute("aria-valuenow")).not.toBe("33");

    fireEvent.blur(window);
    expect(handle.getAttribute("aria-valuenow")).toBe("33");
    expect(useSettingsStore.getState().chatDockPanelHeight).toBe(initialHeight);

    // First Escape closes the panel immediately (not swallowed by a stale drag).
    chip.focus();
    fireEvent.keyDown(chip, { key: "Escape" });
    assertOnlyListMounted(null, false);
  });

  it("yields Escape to an active keyboard drag on a Workers row, then closes once the drag ends", async () => {
    await renderDetailedActiveAgentsDock();
    const chip = focusAndClickChip("activeAgents");
    assertOnlyListMounted("activeAgents", true);

    const agentButton = screen.getByRole("button", {
      name: "Open Sample reviewer",
    });
    agentButton.focus();

    vi.useFakeTimers();
    try {
      // Start a real dnd-kit keyboard drag with Space; KeyboardSensor attaches
      // its document keydown listener inside a zero-delay timer.
      act(() => {
        fireEvent.keyDown(agentButton, { key: " ", code: "Space" });
        vi.runOnlyPendingTimers();
      });
      expect(useEpicDndStore.getState().activeSource?.kind).toBe(
        "active-agent",
      );

      // Escape cancels the active drag without closing the attached panel.
      act(() => {
        fireEvent.keyDown(agentButton, { key: "Escape", code: "Escape" });
      });
      expect(useEpicDndStore.getState().activeSource).toBeNull();
      assertOnlyListMounted("activeAgents", true);

      // Once the drag is cleared, Escape closes the panel and returns focus to the chip.
      fireEvent.keyDown(agentButton, { key: "Escape", code: "Escape" });
      assertOnlyListMounted(null, false);
      expect(document.activeElement).toBe(chip);
    } finally {
      vi.useRealTimers();
    }
  });

  it("yields Escape to an active pointer drag on a Workers row, then closes once the drag ends", async () => {
    await renderDetailedActiveAgentsDock();
    const chip = focusAndClickChip("activeAgents");
    assertOnlyListMounted("activeAgents", true);

    const agentButton = screen.getByRole("button", {
      name: "Open Sample reviewer",
    });
    agentButton.focus();

    vi.useFakeTimers();
    try {
      // Start a real dnd-kit pointer drag past the 5px activation distance.
      act(() => {
        fireEvent.pointerDown(agentButton, {
          pointerId: 1,
          isPrimary: true,
          button: 0,
          clientX: 10,
          clientY: 10,
        });
        fireEvent.pointerMove(document, {
          pointerId: 1,
          isPrimary: true,
          button: 0,
          clientX: 30,
          clientY: 10,
        });
      });
      expect(useEpicDndStore.getState().activeSource?.kind).toBe(
        "active-agent",
      );

      // Escape cancels the pointer drag without closing the attached panel.
      act(() => {
        fireEvent.keyDown(agentButton, { key: "Escape", code: "Escape" });
        fireEvent.pointerUp(document, { pointerId: 1 });
        // Flush dnd-kit's trailing click-suppression timer so later clicks work.
        vi.runOnlyPendingTimers();
      });
      expect(useEpicDndStore.getState().activeSource).toBeNull();
      assertOnlyListMounted("activeAgents", true);

      // Once the drag is cleared, Escape closes the panel and returns focus to the chip.
      fireEvent.keyDown(agentButton, { key: "Escape", code: "Escape" });
      assertOnlyListMounted(null, false);
      expect(document.activeElement).toBe(chip);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Files changed open when Escape closes the real Undo all confirm dialog, then closes on a second Escape", () => {
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    assertOnlyListMounted("filesChanged", true);

    // Open the real portalled Undo all confirm dialog from chat-dock-pill-actions.
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toBeNull();

    // Escape inside the dialog dismisses the dialog while keeping Files changed open.
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    assertOnlyListMounted("filesChanged", true);

    // Escape inside the Files changed panel closes it and returns focus to its chip.
    const panel = screen.getByTestId("chat-dock-attached-panel");
    const innerButton = panel.querySelector("button");
    const target = innerButton ?? panel;
    if (target instanceof HTMLElement) target.focus();

    fireEvent.keyDown(target, { key: "Escape" });
    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
  });
});

describe("a message sent as the open list empties", () => {
  it("leaves the Message queue open in its place", () => {
    useLayoutStore.getState().applyPreset("compact");
    const sample = SAMPLE_QUEUE.items.find((item) => item.kind === "prompt");
    if (sample === undefined) throw new Error("the sample queue has no prompt");
    const sent = { ...sample, queueItemId: optimisticQueuedItemId("send-1") };
    useChatDockOpenStore
      .getState()
      .openSection(chatDockKey(EPIC_ID, CHAT_ID), "filesChanged");
    const { result, rerender } = renderHook(
      ({ restore, queue }) =>
        useChatDockChrome({
          snapshotLoaded: true,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          restore,
          selfAgent: null,
          activeAgents: [],
          activeAgentsVisible: false,
          backgroundVisible: false,
          backgroundItems: [],
          runningManagedCommands: [],
          heldManagedCommands: [],
          backgroundFailureToken: null,
          portForwardCount: 0,
          sandboxes: [],
          queue,
          todo: null,
          codexGoal: null,
        }),
      { initialProps: { restore: SAMPLE_RESTORE, queue: EMPTY_QUEUE } },
    );
    expect(result.current.openSection).toBe("filesChanged");

    rerender({
      restore: { ...SAMPLE_RESTORE, accumulatedFileChanges: [] },
      queue: { status: "running", items: [sent] },
    });

    expect(result.current.openSection).toBe("queue");
  });
});

describe("skin switch clears hidden lists from the store", () => {
  it("clears activeAgents when switching from detailed view to bots skin so switching back keeps it closed", () => {
    useLayoutStore.getState().applyPreset("compact");
    const chatKey = chatDockKey(EPIC_ID, CHAT_ID);

    function ChromeProbe(props: { readonly courierSkin: boolean }) {
      return (
        <CourierSkinContext value={props.courierSkin}>
          <ChromeReader />
        </CourierSkinContext>
      );
    }

    function ChromeReader() {
      const chrome = useChatDockChrome({
        snapshotLoaded: true,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        restore: SAMPLE_RESTORE,
        selfAgent: SAMPLE_SELF_AGENT,
        activeAgents: SAMPLE_AGENT_DESCENDANTS,
        activeAgentsVisible: true,
        backgroundVisible: false,
        backgroundItems: [],
        runningManagedCommands: [],
        heldManagedCommands: [],
        backgroundFailureToken: null,
        portForwardCount: 0,
        sandboxes: [],
        queue: EMPTY_QUEUE,
        todo: null,
        codexGoal: null,
      });
      return (
        <div>
          <span data-testid="chrome-open">{chrome.openSection ?? "none"}</span>
          <span data-testid="chrome-chips">
            {chrome.strip.chips.map((entry) => entry.section).join(",")}
          </span>
          <button
            type="button"
            data-testid="toggle-active-agents"
            onClick={() => {
              chrome.strip.onToggle("activeAgents");
            }}
          >
            Toggle active agents
          </button>
        </div>
      );
    }

    const view = render(<ChromeProbe courierSkin={false} />);
    expect(screen.getByTestId("chrome-chips").textContent).toContain(
      "activeAgents",
    );

    fireEvent.click(screen.getByTestId("toggle-active-agents"));
    expect(screen.getByTestId("chrome-open").textContent).toBe("activeAgents");
    expect(useChatDockOpenStore.getState().openByChat.get(chatKey)).toBe(
      "activeAgents",
    );

    // Switch to bots skin: activeAgents is hidden and cleared from the store.
    view.rerender(<ChromeProbe courierSkin />);
    expect(screen.getByTestId("chrome-open").textContent).toBe("none");
    expect(screen.getByTestId("chrome-chips").textContent).not.toContain(
      "activeAgents",
    );
    expect(
      useChatDockOpenStore.getState().openByChat.get(chatKey),
    ).toBeUndefined();

    // Switch back to detailed view: activeAgents stays closed (not resurrected).
    view.rerender(<ChromeProbe courierSkin={false} />);
    expect(screen.getByTestId("chrome-open").textContent).toBe("none");
    expect(
      useChatDockOpenStore.getState().openByChat.get(chatKey),
    ).toBeUndefined();
  });

  it("clears an open worker list when CourierWorkersProvider switches from bots skin to detailed view", () => {
    const botId = "bot-skin-switch";
    const workerId = "worker-skin-switch";
    const indicators = createNotificationIndicatorsStore({
      epics: {},
      chats: {},
    });
    warmEpic(EPIC_ID, [
      chatProjection(botId, { chatKind: "bot", hostId: HOST_ID }),
      chatProjection(workerId, {
        chatKind: "agent",
        parentId: botId,
        hostId: HOST_ID,
      }),
    ]);
    act(() => {
      __setAgentActivityStateForTests(
        {
          [EPIC_ID]: {
            working: [workerId],
            turn: [workerId],
          },
        },
        "local",
        "connected",
      );
    });
    const session = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (session === null) throw new Error("expected warmed epic session");

    function WorkersSkinHarness(props: { readonly courierSkin: boolean }) {
      return (
        <NotificationIndicatorsContext value={indicators}>
          <EpicSessionContext value={session}>
            <CourierSkinContext value={props.courierSkin}>
              <CourierWorkersProvider epicId={EPIC_ID} chatId={botId}>
                <div data-testid="workers-child" />
              </CourierWorkersProvider>
            </CourierSkinContext>
          </EpicSessionContext>
        </NotificationIndicatorsContext>
      );
    }

    const view = render(<WorkersSkinHarness courierSkin />);
    act(() => {
      setWorkerListOpen(EPIC_ID, botId, "working");
    });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC_ID,
        botId,
      ),
    ).toEqual({ list: "working", shown: true });

    // Switch to detailed view: the worker list is cleared from the store.
    view.rerender(<WorkersSkinHarness courierSkin={false} />);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC_ID,
        botId,
      ),
    ).toBeNull();
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, botId)),
    ).toBeUndefined();
  });
});
