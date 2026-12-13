import { createPortal } from "react-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  ChatLowerDock,
  type DockRowHotspot,
} from "@/components/chat/chat-lower-dock";
import {
  ChatDockCompactStripProvider,
  type ChatDockCompactChipModel,
} from "@/components/chat/chat-dock-compact-strip";
import { ChatDockRowLeadContext } from "@/components/chat/chat-dock-compact-context";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  CourierBotDoingContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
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
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  setScopedWorkerListOpen,
  setWorkerListOpen,
} from "@/stores/task-bots/working-agents-open-store";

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

type ChipListId = WorkerList | Exclude<ChatDockSection, "activeAgents">;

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
  const lead = (
    <CourierWorkingLine
      epicId={props.epicId}
      chatId={props.chatId}
      workers={WORKERS}
      stopTargets={[]}
      working={false}
    />
  );
  return (
    <LazyMotion features={domAnimation}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider delayDuration={0}>
          <CourierSkinContext value={true}>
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
                    restore={SAMPLE_RESTORE}
                    queue={EMPTY_QUEUE}
                    folded={new Set<ChatDockSection>(DOCK_PILL_SECTIONS)}
                    dockOrder={DOCK_PILL_SECTIONS}
                    hotspots={{
                      filesChanged: hotspot(true),
                      activeAgents: hotspot(false),
                      background: hotspot(true),
                      sandboxes: hotspot(true),
                      todo: hotspot(true),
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
                    queueResumeRequested={false}
                    queueKeepPausedRequested={false}
                    readOnly={false}
                    editingQueueItemId={null}
                    topSpacing="normal"
                    scrollRegionMaxHeightClass="max-h-96"
                    onQueuePause={() => null}
                    onQueueResume={() => null}
                    onQueueEdit={() => undefined}
                    onQueueCancel={() => undefined}
                    onQueueAbortSteer={() => undefined}
                    onQueueReorder={() => undefined}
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
  expect(chips.length).toBe(WORKER_LISTS.length + DOCK_PILL_SECTIONS.length);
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
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  coolAllEpics();
  useChatDockOpenStore.setState({ openByChat: new Map() });
  useSettingsStore.setState({ chatDockPanelHeight: 0.33 });
  useThemeLibraryStore.setState({ panelAnimations: true });
  useLayoutStore.getState().replaceAll(DEFAULT_LAYOUT_SNAPSHOT);
});

describe("store key-mapping and single-value invariant", () => {
  it("replaces dock section and scoped worker list atomically in one store slot per (epicId, chatId)", () => {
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
          CHAT_ID,
          EPIC_ID,
        ),
      ).toBeNull();

      setScopedWorkerListOpen(EPIC_ID, CHAT_ID, "working");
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
          CHAT_ID,
          EPIC_ID,
        ),
      ).toBeNull();

      setScopedWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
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

  it("keeps legacy 1-arg setWorkerListOpen and chatDockKey in agreement for the same chat", () => {
    const key = chatDockKey(EPIC_ID, CHAT_ID);

    setWorkerListOpen(CHAT_ID, "working");
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        EPIC_ID,
      ),
    ).toEqual({ list: "working", shown: true });

    // Opening a dock section clears the unscoped worker list.
    useChatDockOpenStore.getState().toggleSection(key, "todo");
    expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
    expect(useChatDockOpenStore.getState().openByChat.get(key)).toBe("todo");
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        EPIC_ID,
      ),
    ).toBeNull();
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        null,
      ),
    ).toBeNull();

    // Opening an unscoped worker list clears the scoped dock section.
    setWorkerListOpen(CHAT_ID, "failed");
    expect(useChatDockOpenStore.getState().openByChat.size).toBe(1);
    expect(useChatDockOpenStore.getState().openByChat.get(key)).toBeUndefined();
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        EPIC_ID,
      ),
    ).toEqual({ list: "failed", shown: true });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        null,
      ),
    ).toEqual({ list: "failed", shown: true });
  });

  it("does not cross-close when clearing the opposite kind", () => {
    const key = chatDockKey(EPIC_ID, CHAT_ID);

    useChatDockOpenStore.getState().toggleSection(key, "sandboxes");
    setWorkerListOpen(CHAT_ID, null);
    setScopedWorkerListOpen(EPIC_ID, CHAT_ID, null);
    expect(useChatDockOpenStore.getState().openByChat.get(key)).toBe(
      "sandboxes",
    );

    setScopedWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    useChatDockOpenStore.getState().closeSection(key);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        EPIC_ID,
      ),
    ).toEqual({ list: "working", shown: true });

    setWorkerListOpen(CHAT_ID, "failed");
    useChatDockOpenStore.getState().closeSection(key);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        CHAT_ID,
        null,
      ),
    ).toEqual({ list: "failed", shown: true });
  });

  it("isolates two different epicIds sharing the same chatId under scoped APIs", () => {
    const keyA = chatDockKey("epic-alpha", "shared-chat");
    const keyB = chatDockKey("epic-beta", "shared-chat");

    useChatDockOpenStore.getState().toggleSection(keyA, "filesChanged");
    setScopedWorkerListOpen("epic-beta", "shared-chat", "working");

    expect(useChatDockOpenStore.getState().openByChat.get(keyA)).toBe(
      "filesChanged",
    );
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        "shared-chat",
        "epic-alpha",
      ),
    ).toBeNull();
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        "shared-chat",
        "epic-beta",
      ),
    ).toEqual({ list: "working", shown: true });

    setScopedWorkerListOpen("epic-beta", "shared-chat", null);
    expect(useChatDockOpenStore.getState().openByChat.get(keyA)).toBe(
      "filesChanged",
    );
    expect(
      useChatDockOpenStore.getState().openByChat.get(keyB),
    ).toBeUndefined();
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
    render(<UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />);
    const chip = focusAndClickChip("filesChanged");
    const actionsHost = screen.getByTestId("chat-dock-pill-actions");
    const undoAll = screen.getByTestId("accumulated-undo-all");
    expect(actionsHost.contains(undoAll)).toBe(true);
    undoAll.focus();

    fireEvent.keyDown(undoAll, { key: "Escape" });

    assertOnlyListMounted(null, false);
    expect(document.activeElement).toBe(chip);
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

  it("does not close the open dock panel when Escape is pressed inside a portalled dialog in document.body", () => {
    function DockWithPortalDialog() {
      return (
        <>
          <UnifiedChipDockHarness epicId={EPIC_ID} chatId={CHAT_ID} />
          {createPortal(
            <div role="dialog" aria-label="Sample dialog">
              <button type="button" data-testid="portalled-dialog-button">
                Confirm
              </button>
            </div>,
            document.body,
          )}
        </>
      );
    }

    render(<DockWithPortalDialog />);
    focusAndClickChip("filesChanged");
    const dialogButton = screen.getByTestId("portalled-dialog-button");
    dialogButton.focus();

    fireEvent.keyDown(dialogButton, { key: "Escape" });

    assertOnlyListMounted("filesChanged", true);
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
    view.rerender(<ChromeProbe courierSkin={true} />);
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

    const view = render(<WorkersSkinHarness courierSkin={true} />);
    act(() => {
      setScopedWorkerListOpen(EPIC_ID, botId, "working");
    });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        botId,
        EPIC_ID,
      ),
    ).toEqual({ list: "working", shown: true });

    // Switch to detailed view: the worker list is cleared from the store.
    view.rerender(<WorkersSkinHarness courierSkin={false} />);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        botId,
        EPIC_ID,
      ),
    ).toBeNull();
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, botId)),
    ).toBeUndefined();
  });
});
