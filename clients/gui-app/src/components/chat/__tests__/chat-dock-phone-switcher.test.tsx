import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useId } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import {
  ChatDockRowLeadContext,
  type ChatDockRowLead,
} from "@/components/chat/chat-dock-compact-context";
import {
  CourierWorkerList,
  CourierWorkingStatus,
} from "@/components/courier/courier-working-line";
import { courierWorkerSections } from "@/components/courier/courier-worker-sections";
import {
  CourierBotDoingContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  SAMPLE_AGENT_DESCENDANTS,
  SAMPLE_BACKGROUND_ITEMS,
  SAMPLE_RESTORE,
  SAMPLE_SANDBOXES,
  SAMPLE_SELF_AGENT,
  SAMPLE_TODO,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import { codexGoal } from "@/components/chat/__tests__/codex-goal-fixture";
import type { ChatDockSection } from "@/lib/chat/chat-dock-sections";
import {
  chatDockKey,
  useChatDockOpenSection,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";

const viewport = vi.hoisted(() => ({ mobile: true }));
vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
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

// The Goal panel's controls send through the tab's host; no case here
// presses one.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: vi.fn(),
}));

const EPIC_ID = "epic-phone-switcher";
const CHAT_ID = "chat-phone-switcher";
const HOST_ID = "host-phone-switcher";
const PANEL_ID = "dock-panel-phone-switcher";
const EMPTY_QUEUE: ChatSessionState["queue"] = { status: "idle", items: [] };
const GOAL_CAPTION = "Ship the release notes";
const queryClient = new QueryClient();

function hotspot(hasContent: boolean): DockRowHotspot {
  return {
    hotspotRef: () => undefined,
    shown: true,
    hasContent,
    ghost: false,
    editing: false,
  };
}

function dockChipModel(
  section: ChatDockSection,
  pulseToken: string | null,
): ChatDockCompactChipModel {
  return {
    section,
    glyph: section,
    hotspotRef: null,
    working: section === "activeAgents",
    text: "2",
    lineDeltas: null,
    awake: false,
    label: `${section} summary`,
    detail: `${section} detail`,
    pulseToken,
    // The Goal pill alone carries a caption, its objective.
    ...(section === "goal" ? { caption: GOAL_CAPTION } : {}),
  };
}

function renderSandboxRow(sandbox: SandboxSummary) {
  return <div data-testid={`sandbox-row-${sandbox.id}`}>{sandbox.id}</div>;
}

interface PhoneDockHarnessProps {
  readonly view: "bots" | "detailed";
  readonly workingWorkers: number;
  readonly failedWorkers: number;
  readonly sections: ReadonlyArray<ChatDockSection>;
  readonly pulseTokens?: Partial<Record<ChatDockSection, string | null>>;
}

function PhoneDockHarness(props: PhoneDockHarnessProps) {
  const chatKey = chatDockKey(EPIC_ID, CHAT_ID);
  const openSection = useChatDockOpenSection(chatKey);
  const toggleSection = useChatDockOpenStore((state) => state.toggleSection);
  const workerListId = useId();
  const openWorkerList = useWorkerListOpen(EPIC_ID, CHAT_ID);
  const workers = courierWorkerLists({
    working: props.workingWorkers,
    waiting: 0,
    failed: props.failedWorkers,
  });
  const shownWorkerList =
    openWorkerList !== null && workers[openWorkerList].length > 0
      ? openWorkerList
      : null;

  const lead: ChatDockRowLead | null =
    props.view === "bots"
      ? {
          status: (
            <CourierWorkingStatus
              working={false}
              workers={workers.working.length}
            />
          ),
          workerSections: courierWorkerSections({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            workers,
            shownList: shownWorkerList,
            listId: workerListId,
          }),
          list:
            shownWorkerList === null ? null : (
              <CourierWorkerList
                epicId={EPIC_ID}
                chatId={CHAT_ID}
                self={SAMPLE_SELF_AGENT}
                surface="dock"
                list={shownWorkerList}
                listId={workerListId}
                workers={workers[shownWorkerList]}
                stopTargets={[]}
              />
            ),
        }
      : null;

  const sectionSet = new Set<ChatDockSection>(props.sections);

  return (
    <LazyMotion features={domAnimation}>
      <QueryClientProvider client={queryClient}>
        <TabHostProvider hostId={HOST_ID}>
          <TooltipProvider delayDuration={0}>
            <CourierSkinContext value={props.view === "bots"}>
              <CourierBotDoingContext value="thinking">
                <ChatDockRowLeadContext value={lead}>
                  <ChatDockCompactStripProvider
                    value={{
                      chips: props.sections.map((section) =>
                        dockChipModel(
                          section,
                          props.pulseTokens?.[section] ?? null,
                        ),
                      ),
                      openSection,
                      panelId: PANEL_ID,
                      onToggle: (section) => {
                        toggleSection(chatKey, section);
                      },
                    }}
                  >
                    <ChatLowerDock
                      snapshotLoaded
                      epicId={EPIC_ID}
                      chatId={CHAT_ID}
                      viewTabId="tab-1"
                      selfAgent={SAMPLE_SELF_AGENT}
                      activeAgents={SAMPLE_AGENT_DESCENDANTS}
                      todo={sectionSet.has("todo") ? SAMPLE_TODO : null}
                      codexGoal={
                        sectionSet.has("goal")
                          ? codexGoal({ status: "active" })
                          : null
                      }
                      restore={SAMPLE_RESTORE}
                      queue={EMPTY_QUEUE}
                      folded={sectionSet}
                      dockOrder={props.sections}
                      queueRegion={{
                        hotspotRef: null,
                        editing: false,
                        folded: false,
                      }}
                      hotspots={{
                        filesChanged: hotspot(sectionSet.has("filesChanged")),
                        activeAgents: hotspot(sectionSet.has("activeAgents")),
                        background: hotspot(sectionSet.has("background")),
                        sandboxes: hotspot(sectionSet.has("sandboxes")),
                        todo: hotspot(sectionSet.has("todo")),
                        goal: hotspot(sectionSet.has("goal")),
                      }}
                      backgroundItems={
                        sectionSet.has("background")
                          ? SAMPLE_BACKGROUND_ITEMS
                          : []
                      }
                      sandboxes={
                        sectionSet.has("sandboxes") ? SAMPLE_SANDBOXES : []
                      }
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
      </QueryClientProvider>
    </LazyMotion>
  );
}

function stripChipButtons(): ReadonlyArray<HTMLButtonElement> {
  const strip = screen.getByTestId("chat-dock-compact-strip");
  return [
    ...strip.querySelectorAll<HTMLButtonElement>("button[data-chat-dock-chip]"),
  ];
}

afterEach(() => {
  cleanup();
  viewport.mobile = true;
  useChatDockOpenStore.setState({ openByChat: new Map() });
  useLayoutStore.getState().replaceAll(DEFAULT_LAYOUT_SNAPSHOT);
});

describe("phone single chip and switcher", () => {
  it("rings the phone chip for a later failure, not the token a chat opens with", () => {
    viewport.mobile = true;
    const props: PhoneDockHarnessProps = {
      view: "detailed",
      workingWorkers: 0,
      failedWorkers: 0,
      sections: ["background", "todo"],
      pulseTokens: { background: "failed:opening" },
    };
    const { rerender } = render(<PhoneDockHarness {...props} />);
    const chip = screen.getByTestId("chat-dock-chip-background");
    expect(chip.getAttribute("data-pulse")).toBeNull();

    rerender(
      <PhoneDockHarness
        {...props}
        pulseTokens={{ background: "failed:arrived" }}
      />,
    );

    expect(chip.getAttribute("data-pulse")).toBe("failure");
  });

  it("remembers a failure while its section is covered and across the phone breakpoint", () => {
    viewport.mobile = true;
    const props: PhoneDockHarnessProps = {
      view: "detailed",
      workingWorkers: 0,
      failedWorkers: 0,
      sections: ["background", "todo"],
      pulseTokens: { background: "failed:background-1" },
    };
    const { rerender } = render(<PhoneDockHarness {...props} />);
    const background = screen.getByTestId("chat-dock-chip-background");
    expect(background.getAttribute("data-pulse")).toBeNull();

    rerender(
      <PhoneDockHarness
        {...props}
        sections={["filesChanged", "background", "todo"]}
      />,
    );
    expect(
      screen
        .getByTestId("chat-dock-chip-filesChanged")
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("filesChanged");

    rerender(<PhoneDockHarness {...props} />);
    expect(
      background
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("background");
    expect(background.getAttribute("data-pulse")).toBeNull();

    viewport.mobile = false;
    rerender(<PhoneDockHarness {...props} />);
    viewport.mobile = true;
    rerender(<PhoneDockHarness {...props} />);
    expect(background.getAttribute("data-pulse")).toBeNull();

    rerender(
      <PhoneDockHarness
        {...props}
        pulseTokens={{ background: "failed:background-2" }}
      />,
    );
    expect(
      screen
        .getByTestId("chat-dock-chip-background")
        .getAttribute("data-pulse"),
    ).toBe("failure");
  });

  it("shows only the failed chip with +3 and accessible name when failed, working, filesChanged and background are present", () => {
    viewport.mobile = true;
    render(
      <PhoneDockHarness
        view="bots"
        workingWorkers={3}
        failedWorkers={2}
        sections={["filesChanged", "background"]}
      />,
    );

    const chips = stripChipButtons();
    expect(chips).toHaveLength(1);
    const chip = chips[0];
    expect(chip.getAttribute("data-testid")).toBe(
      "courier-failed-workers-chip",
    );
    expect(
      chip
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("failed");

    const count = chip.querySelector("[data-chip-count]");
    expect(count?.textContent).toBe("2");
    expect(count?.getAttribute("class") ?? "").toContain("text-destructive");

    const more = chip.querySelector("[data-chip-more]");
    expect(more?.textContent).toBe("+3");
    expect(more?.getAttribute("aria-hidden")).toBe("true");
    expect(chip.getAttribute("aria-label")).toBe(
      "2 failed; also Workers, Files changed, Background",
    );
  });

  it("picks working without failed, activeAgents outside bots view, and todo alone without +N", () => {
    viewport.mobile = true;
    render(
      <PhoneDockHarness
        view="bots"
        workingWorkers={2}
        failedWorkers={0}
        sections={["filesChanged", "background"]}
      />,
    );
    let chips = stripChipButtons();
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("data-testid")).toBe("courier-workers-chip");
    expect(
      chips[0]
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("working");
    expect(chips[0].querySelector("[data-chip-more]")?.textContent).toBe("+2");
    expect(chips[0].getAttribute("aria-label")).toBe(
      "Workers, 2 working; also Files changed, Background",
    );
    cleanup();

    render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["filesChanged", "activeAgents", "todo"]}
      />,
    );
    chips = stripChipButtons();
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("data-testid")).toBe(
      "chat-dock-chip-activeAgents",
    );
    expect(
      chips[0]
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("activeAgents");
    expect(chips[0].querySelector("[data-chip-more]")?.textContent).toBe("+2");
    expect(chips[0].getAttribute("aria-label")).toBe(
      "activeAgents summary; also Files changed, Todo",
    );
    cleanup();

    render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["todo"]}
      />,
    );
    chips = stripChipButtons();
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("data-testid")).toBe("chat-dock-chip-todo");
    expect(
      chips[0]
        .closest("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("todo");
    expect(chips[0].querySelector("[data-chip-more]")).toBeNull();
    expect(chips[0].getAttribute("aria-label")).toBe("todo summary");
  });

  it("opens the chip's list with a switcher in urgency order, swaps in place, closes on chip click, and returns focus on Escape", () => {
    viewport.mobile = true;
    render(
      <PhoneDockHarness
        view="bots"
        workingWorkers={3}
        failedWorkers={2}
        sections={["background", "filesChanged"]}
      />,
    );

    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();

    const phoneChip = screen.getByTestId("courier-failed-workers-chip");
    fireEvent.click(phoneChip);

    const frame = screen.getByTestId("chat-dock-frame");
    const switcher = screen.getByTestId("chat-dock-switcher");
    expect(frame.contains(switcher)).toBe(true);

    const tabs = [...switcher.querySelectorAll<HTMLButtonElement>("button")];
    expect(tabs.map((tab) => tab.getAttribute("data-testid"))).toEqual([
      "chat-dock-switcher-failed",
      "chat-dock-switcher-working",
      "chat-dock-switcher-filesChanged",
      "chat-dock-switcher-background",
    ]);
    expect(screen.getByRole("tablist", { name: "Lists" })).not.toBeNull();
    expect(
      screen
        .getByRole("tab", { name: /Failed/u })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen
        .getByRole("tab", { name: /Files changed/u })
        .getAttribute("aria-selected"),
    ).toBe("false");
    const workerPanel = screen.getByRole("tabpanel");
    expect(workerPanel.getAttribute("aria-labelledby")).toBe(
      screen.getByRole("tab", { name: /Failed/u }).id,
    );
    expect(
      document.querySelectorAll('[data-worker-list="failed"]'),
    ).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveLength(0);

    // Swap to filesChanged in place: one list only, aria-selected moves.
    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-filesChanged"), {
      button: 0,
    });
    expect(
      screen
        .getByTestId("chat-dock-switcher-failed")
        .getAttribute("aria-selected"),
    ).toBe("false");
    expect(
      screen
        .getByTestId("chat-dock-switcher-filesChanged")
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.querySelectorAll("[data-worker-list]")).toHaveLength(0);
    const attachedPanels = document.querySelectorAll(
      '[data-testid="chat-dock-attached-panel"]',
    );
    expect(attachedPanels).toHaveLength(1);
    expect(attachedPanels[0]?.getAttribute("data-dock-section")).toBe(
      "filesChanged",
    );

    // Pressing the phone chip again while any list is open closes it.
    fireEvent.click(phoneChip);
    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();
    expect(document.querySelectorAll("[data-worker-list]")).toHaveLength(0);
    expect(
      document.querySelectorAll('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveLength(0);

    // Reopen, focus a switcher tab, and press Escape: closes and focuses chip.
    fireEvent.click(phoneChip);
    const workingTab = screen.getByTestId("chat-dock-switcher-working");
    workingTab.focus();
    fireEvent.keyDown(workingTab, { key: "Escape" });

    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();
    expect(document.querySelectorAll("[data-worker-list]")).toHaveLength(0);
    expect(document.activeElement).toBe(phoneChip);

    // Escape inside the open attached list's actions bar also returns focus to the phone chip.
    fireEvent.click(phoneChip);
    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-filesChanged"), {
      button: 0,
    });
    const undoAll = screen.getByTestId("accumulated-undo-all");
    undoAll.focus();
    fireEvent.keyDown(undoAll, { key: "Escape" });

    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();
    expect(
      document.querySelectorAll('[data-testid="chat-dock-attached-panel"]'),
    ).toHaveLength(0);
    expect(document.activeElement).toBe(phoneChip);
  });

  it("renders every section as its own segment and no switcher on desktop", () => {
    viewport.mobile = false;
    render(
      <PhoneDockHarness
        view="bots"
        workingWorkers={3}
        failedWorkers={2}
        sections={["filesChanged", "background"]}
      />,
    );

    const chips = stripChipButtons();
    expect(chips.map((chip) => chip.getAttribute("data-testid"))).toEqual([
      "courier-workers-chip",
      "courier-failed-workers-chip",
      "chat-dock-chip-filesChanged",
      "chat-dock-chip-background",
    ]);
    for (const chip of chips) {
      expect(chip.hasAttribute("data-chip-segment")).toBe(true);
    }
    expect(document.querySelector("[data-dock-phone-chip]")).toBeNull();
    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();

    // Opening a list on desktop still renders no switcher.
    fireEvent.click(screen.getByTestId("courier-failed-workers-chip"));
    expect(
      document.querySelectorAll('[data-worker-list="failed"]'),
    ).toHaveLength(1);
    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();
  });

  it("moves an emptied list to the nearest surviving section, preferring the following one on a tie", () => {
    viewport.mobile = true;
    const props: PhoneDockHarnessProps = {
      view: "bots",
      workingWorkers: 2,
      failedWorkers: 0,
      sections: ["filesChanged", "background", "todo"],
    };
    const { rerender } = render(<PhoneDockHarness {...props} />);
    fireEvent.click(screen.getByTestId("courier-workers-chip"));
    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-filesChanged"), {
      button: 0,
    });
    expect(
      screen
        .getByTestId("chat-dock-switcher-filesChanged")
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("chat-dock-attached-panel")
        .getAttribute("data-dock-section"),
    ).toBe("filesChanged");

    rerender(<PhoneDockHarness {...props} sections={["todo"]} />);
    act(() => {
      useChatDockOpenStore
        .getState()
        .closeSection(chatDockKey(EPIC_ID, CHAT_ID));
    });

    const workingTab = screen.getByTestId("chat-dock-switcher-working");
    expect(workingTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("data-worker-list")).toBe(
      "working",
    );

    rerender(<PhoneDockHarness {...props} />);
    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-filesChanged"), {
      button: 0,
    });
    expect(
      screen
        .getByTestId("chat-dock-attached-panel")
        .getAttribute("data-dock-section"),
    ).toBe("filesChanged");
    rerender(<PhoneDockHarness {...props} sections={["background", "todo"]} />);
    act(() => {
      useChatDockOpenStore
        .getState()
        .closeSection(chatDockKey(EPIC_ID, CHAT_ID));
    });
    expect(
      screen
        .getByTestId("chat-dock-switcher-background")
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("moves an emptied list nowhere while its chat is hidden", () => {
    viewport.mobile = true;
    const chat = (
      hidden: boolean,
      sections: PhoneDockHarnessProps["sections"],
    ) => (
      <div
        {...{ [HOSTED_TILE_INSTANCE_ID_ATTRIBUTE]: CHAT_ID }}
        aria-hidden={hidden}
      >
        <PhoneDockHarness
          view="bots"
          workingWorkers={2}
          failedWorkers={0}
          sections={sections}
        />
      </div>
    );
    const { rerender } = render(chat(false, ["filesChanged", "todo"]));
    fireEvent.click(screen.getByTestId("courier-workers-chip"));
    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-filesChanged"), {
      button: 0,
    });

    rerender(chat(true, ["todo"]));
    act(() => {
      useChatDockOpenStore
        .getState()
        .closeSection(chatDockKey(EPIC_ID, CHAT_ID));
    });

    expect(screen.queryByTestId("chat-dock-attached-panel")).toBeNull();
    expect(screen.queryByTestId("chat-dock-switcher")).toBeNull();
  });

  it("takes the goal into the phone's one chip, after the todo, and opens its panel", () => {
    viewport.mobile = true;
    render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["goal", "todo"]}
      />,
    );

    const chips = stripChipButtons();
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("data-testid")).toBe("chat-dock-chip-todo");
    expect(chips[0].querySelector("[data-chip-more]")?.textContent).toBe("+1");
    expect(chips[0].getAttribute("aria-label")).toBe("todo summary; also Goal");

    fireEvent.click(chips[0]);
    const switcher = screen.getByTestId("chat-dock-switcher");
    expect(
      [...switcher.querySelectorAll("button")].map((tab) =>
        tab.getAttribute("data-testid"),
      ),
    ).toEqual(["chat-dock-switcher-todo", "chat-dock-switcher-goal"]);

    fireEvent.mouseDown(screen.getByTestId("chat-dock-switcher-goal"), {
      button: 0,
    });
    const attached = screen.getByTestId("chat-dock-attached-panel");
    expect(attached.getAttribute("data-dock-section")).toBe("goal");
    expect(
      [...attached.querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
    ).toEqual(["Pause", "Edit", "Clear"]);
  });

  // jsdom cannot measure the line, so this pins what lets the phone chip give
  // up width: the caption on it, and the shrinkable wrapper around it.
  it("carries the Goal's caption onto the phone chip, which alone may shrink", () => {
    viewport.mobile = true;
    const wrapperClasses = (): ReadonlyArray<string> =>
      document
        .querySelector("[data-dock-phone-chip]")
        ?.getAttribute("class")
        ?.split(/\s+/) ?? [];
    const { rerender } = render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["goal"]}
      />,
    );

    const goal = screen.getByTestId("chat-dock-chip-goal");
    expect(goal.querySelector("[data-chip-caption]")?.textContent).toBe(
      GOAL_CAPTION,
    );
    expect(wrapperClasses()).toContain("shrink");
    expect(wrapperClasses()).not.toContain("shrink-0");
    expect(wrapperClasses()).not.toContain("min-w-0");

    // With the todo on top, the phone chip is the todo's: no caption, and
    // its width kept.
    rerender(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["goal", "todo"]}
      />,
    );
    expect(document.querySelector("[data-chip-caption]")).toBeNull();
    expect(wrapperClasses()).toContain("shrink-0");
    expect(wrapperClasses()).not.toContain("shrink");
  });

  it("names the activeAgents phone switcher tab and attached panel Workers", () => {
    viewport.mobile = true;
    render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["filesChanged", "activeAgents", "todo"]}
      />,
    );

    fireEvent.click(screen.getByTestId("chat-dock-chip-activeAgents"));

    const workersTab = screen.getByRole("tab", { name: /^Workers/u });
    expect(workersTab.getAttribute("data-testid")).toBe(
      "chat-dock-switcher-activeAgents",
    );
    const tabpanel = screen.getByRole("tabpanel");
    expect(tabpanel.getAttribute("aria-labelledby")).toBe(workersTab.id);
    cleanup();

    // On desktop (no switcher), the attached panel's accessible name is Workers.
    viewport.mobile = false;
    render(
      <PhoneDockHarness
        view="detailed"
        workingWorkers={0}
        failedWorkers={0}
        sections={["filesChanged", "activeAgents", "todo"]}
      />,
    );

    fireEvent.click(screen.getByTestId("chat-dock-chip-activeAgents"));
    expect(screen.getByRole("region", { name: "Workers" })).not.toBeNull();
  });
});
