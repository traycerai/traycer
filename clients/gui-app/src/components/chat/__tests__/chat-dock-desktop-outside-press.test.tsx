import "../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import {
  ChatLowerDock,
  type DockRowHotspot,
} from "@/components/chat/chat-lower-dock";
import {
  ChatDockCompactStripProvider,
  type ChatDockCompactChipModel,
} from "@/components/chat/chat-dock-compact-strip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  SAMPLE_RESTORE,
  SAMPLE_TODO,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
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

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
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

const EPIC_ID = "epic-desktop-outside";
const CHAT_ID = "chat-desktop-outside";
const HOST_ID = "host-desktop-outside";
const PANEL_ID = "dock-panel-desktop-outside";
const EMPTY_QUEUE: ChatSessionState["queue"] = { status: "idle", items: [] };

function hotspot(hasContent: boolean): DockRowHotspot {
  return {
    hotspotRef: () => undefined,
    shown: true,
    hasContent,
    ghost: false,
    editing: false,
  };
}

function chipModel(section: ChatDockSection): ChatDockCompactChipModel {
  return {
    section,
    glyph: section,
    hotspotRef: null,
    working: false,
    text: "2",
    lineDeltas: null,
    awake: false,
    label: `${section} summary`,
    detail: `${section} detail`,
    pulseToken: null,
  };
}

function DesktopDockHarness(props: { readonly onOutsideClick: () => void }) {
  const chatKey = chatDockKey(EPIC_ID, CHAT_ID);
  const openSection = useChatDockOpenSection(chatKey);
  const toggleSection = useChatDockOpenStore((state) => state.toggleSection);
  const sections: ReadonlyArray<ChatDockSection> = ["filesChanged", "todo"];
  return (
    <LazyMotion features={domAnimation}>
      <TooltipProvider>
        <TabHostProvider hostId={HOST_ID}>
          <button
            type="button"
            data-testid="outside-target"
            onClick={props.onOutsideClick}
          >
            Outside target
          </button>
          <button
            type="button"
            data-testid="outside-stopped-target"
            onClick={(event) => {
              event.stopPropagation();
              props.onOutsideClick();
            }}
          >
            Stopped outside target
          </button>
          <div role="menu" data-testid="outside-menu">
            <button type="button" role="menuitem">
              Menu item
            </button>
          </div>
          <ChatDockCompactStripProvider
            value={{
              panelId: PANEL_ID,
              openSection,
              chips: sections.map(chipModel),
              onToggle: (section) => {
                toggleSection(chatKey, section);
              },
            }}
          >
            <ChatLowerDock
              snapshotLoaded
              epicId={EPIC_ID}
              chatId={CHAT_ID}
              viewTabId="view-tab"
              selfAgent={null}
              activeAgents={[]}
              todo={SAMPLE_TODO}
              restore={SAMPLE_RESTORE}
              queue={EMPTY_QUEUE}
              folded={new Set(sections)}
              dockOrder={["filesChanged", "todo"]}
              hotspots={{
                filesChanged: hotspot(true),
                activeAgents: hotspot(false),
                background: hotspot(false),
                sandboxes: hotspot(false),
                todo: hotspot(true),
              }}
              backgroundItems={[]}
              runningManagedCommandCount={0}
              heldManagedCommandCount={0}
              portForwardCount={0}
              sandboxes={[]}
              sandboxRow={() => null}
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
              scrollRegionMaxHeightClass="max-h-40"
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
        </TabHostProvider>
      </TooltipProvider>
    </LazyMotion>
  );
}

function pressAndClick(target: Element): void {
  fireEvent.pointerDown(target, {
    button: 0,
    pointerType: "mouse",
    pointerId: 1,
  });
  fireEvent.pointerUp(target, {
    button: 0,
    pointerType: "mouse",
    pointerId: 1,
  });
  fireEvent.click(target, { button: 0, detail: 1 });
}

describe("desktop outside press on compact dock lists", () => {
  afterEach(() => {
    cleanup();
    useChatDockOpenStore.setState({ openByChat: new Map() });
    useLayoutStore.getState().replaceAll(DEFAULT_LAYOUT_SNAPSHOT);
  });

  it("closes the open list on a press outside the dock and lets the click reach its target without stealing focus", () => {
    useLayoutStore.getState().applyPreset("compact");
    const onOutsideClick = vi.fn();
    render(<DesktopDockHarness onOutsideClick={onOutsideClick} />);

    const filesChip = screen.getByTestId("chat-dock-chip-filesChanged");
    fireEvent.click(filesChip);
    expect(screen.getByTestId("chat-dock-attached-panel")).toBeTruthy();

    const outside = screen.getByTestId("outside-target");
    pressAndClick(outside);

    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBeUndefined();
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(filesChip);
  });

  it("does not close on a press inside the list, toggles once on the chip, and ignores role=menu and inside-to-outside drags", () => {
    useLayoutStore.getState().applyPreset("compact");
    const onOutsideClick = vi.fn();
    render(<DesktopDockHarness onOutsideClick={onOutsideClick} />);

    const filesChip = screen.getByTestId("chat-dock-chip-filesChanged");
    fireEvent.click(filesChip);
    const panel = screen.getByTestId("chat-dock-attached-panel");

    // Inside the list: stays open.
    pressAndClick(panel);
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("filesChanged");

    // Inside a layered role="menu": stays open.
    pressAndClick(screen.getByRole("menuitem", { name: "Menu item" }));
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("filesChanged");

    // Selection drag starting inside the list and releasing outside: stays open.
    const outside = screen.getByTestId("outside-target");
    fireEvent.pointerDown(panel, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.pointerUp(outside, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.click(outside, { button: 0, detail: 1 });
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("filesChanged");

    // Chip itself: toggles closed once (does not close and immediately reopen).
    pressAndClick(filesChip);
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBeUndefined();
  });

  it("ignores a right-click outside so the next keyboard activation still opens or switches", () => {
    useLayoutStore.getState().applyPreset("compact");
    render(<DesktopDockHarness onOutsideClick={vi.fn()} />);

    const filesChip = screen.getByTestId("chat-dock-chip-filesChanged");
    const todoChip = screen.getByTestId("chat-dock-chip-todo");
    const outside = screen.getByTestId("outside-target");

    // Open Files changed, right-click outside (button 2, no click event), then
    // activate Todo with the keyboard (detail: 0).
    pressAndClick(filesChip);
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("filesChanged");

    fireEvent.pointerDown(outside, {
      button: 2,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.contextMenu(outside);
    fireEvent.keyDown(document, { key: "Escape" });

    todoChip.focus();
    fireEvent.click(todoChip, { detail: 0 });
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("todo");

    // Right-click outside again, close via Escape, then reopen via keyboard click.
    fireEvent.pointerDown(outside, {
      button: 2,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.keyDown(screen.getByTestId("chat-dock-attached-panel"), {
      key: "Escape",
    });
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBeUndefined();

    fireEvent.click(todoChip, { detail: 0 });
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("todo");
  });

  it("closes when an outside control calls stopPropagation on click and still runs its handler once", () => {
    useLayoutStore.getState().applyPreset("compact");
    const onOutsideClick = vi.fn();
    render(<DesktopDockHarness onOutsideClick={onOutsideClick} />);

    pressAndClick(screen.getByTestId("chat-dock-chip-filesChanged"));
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBe("filesChanged");

    pressAndClick(screen.getByTestId("outside-stopped-target"));
    expect(
      useChatDockOpenStore
        .getState()
        .openByChat.get(chatDockKey(EPIC_ID, CHAT_ID)),
    ).toBeUndefined();
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
  });
});
