import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { autonomousResumeTriggerSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AutonomousResumeSegment } from "@/components/chat/segments/autonomous-resume-segment";

/**
 * Dragging a shell's transcript door - the start card's and every restart
 * card's "Open in tab" button - out onto the canvas, driven as a real pointer
 * gesture through the real `RootDndProvider`.
 *
 * The door became a drag source on the SAME payload the Background-panel row
 * already drops (see `chat-background-panel-drag-out`), so this proves that
 * same contract for a second surface - and its one real difference: a deleted shell's door is
 * not a button at all, so it must not register as a drag source either.
 */

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => null,
}));

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  ChatHostContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
  type ManagedCommandChatSessionStub,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { PaneDropZone } from "@/components/epic-canvas/dnd/pane-drop-zone";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useTabsStore } from "@/stores/tabs/store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { ToolSegment } from "../tool-segment";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const COMMAND_ID = "cmd-1";
const COMMAND_LINE = "tail -f deploy.log";

/** A tile already on the canvas, so the drop has a real pane to land in. */
const SEED_TILE: EpicNodeRef = {
  id: "seed-spec",
  instanceId: "seed-spec-instance",
  type: "spec",
  name: "Seed spec",
  hostId: HOST_ID,
};

const MONITOR: ManagedCommand = {
  id: COMMAND_ID,
  monitoring: true,
  description: "deploy watcher",
  command: COMMAND_LINE,
  cwd: "/work/repo",
  cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
  status: { state: "running", pid: 4410, startedAtMs: 10 },
  chatId: CHAT_ID,
  relaunchOnHostRestart: false,
  createdAtMs: 10,
  updatedAtMs: 10,
};

let epicHandle: OpenedStoreForTest;
let chatSession: ManagedCommandChatSessionStub;

/**
 * The pane's measured box. dnd-kit measures a droppable the moment it
 * registers - and a pane drop zone registers mid-drag - so the stub has to be
 * in place before the gesture starts, not after the element appears.
 */
const PANE_RECT = new DOMRect(200, 0, 400, 400);
// Everything else keeps the all-zero box jsdom lays out anyway.
const EMPTY_RECT = new DOMRect(0, 0, 0, 0);

function stubPaneGeometry(): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function measure(this: HTMLElement): DOMRect {
      return this.dataset.testid === "pane-drop-zone" ? PANE_RECT : EMPTY_RECT;
    },
  );
}

/** The start card: a correlated `traycer_run_shell` call. */
function startCard(): ReactNode {
  return (
    <ToolSegment
      id="tool-1"
      toolName="mcp__traycer_a2a__traycer_run_shell"
      inputSummary={COMMAND_LINE}
      inputDetail={{ kind: "command", command: COMMAND_LINE }}
      error={null}
      agentMessageSend={null}
      managedCommand={{
        event: "started",
        commandId: COMMAND_ID,
        description: "deploy watcher",
        monitoring: true,
        cwd: "/work/repo",
      }}
      agentMessageReceipt={null}
      agentMessageDelivery={null}
      isStreaming={false}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={10}
      durationMs={null}
      imageResults={[]}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      skillChange={null}
      variant="card"
      headerFindUnitId={null}
    />
  );
}

/** The restart card: both cards share the same door component. */
function restartCard(): ReactNode {
  return (
    <ToolSegment
      id="tool-2"
      toolName="mcp__traycer_a2a__traycer_restart_shell"
      inputSummary={null}
      inputDetail={null}
      error={null}
      agentMessageSend={null}
      managedCommand={{
        event: "restarted",
        commandId: COMMAND_ID,
        description: "deploy watcher",
        monitoring: true,
        effectiveCommand: COMMAND_LINE,
        effectiveCwd: "/work/repo",
        commandChanged: false,
        cwdChanged: false,
        outcome: { state: "running", pid: 4410, startedAtMs: 10 },
      }}
      agentMessageReceipt={null}
      agentMessageDelivery={null}
      isStreaming={false}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={10}
      durationMs={null}
      imageResults={[]}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      skillChange={null}
      variant="card"
      headerFindUnitId={null}
    />
  );
}

const queryClient = new QueryClient();

function Harness(props: {
  readonly paneId: string;
  /** `false` renders the card outside any `EpicViewTabContext`, the way a
   *  transcript rendered off-canvas would. */
  readonly withViewTab: boolean;
  readonly card: ReactNode;
}): ReactNode {
  // The root DnD provider reads the app's query client (an RPC-committed
  // sidebar reparent invalidates the moved row's record query), so the
  // harness supplies one the way the app shell does.
  const canvas = (
    <QueryClientProvider client={queryClient}>
      <RootDndProvider>
        <div data-testid="drag-harness" />
        {props.card}
        <PaneDropZone paneId={props.paneId} viewTabId={TAB_ID} tabCount={1} />
      </RootDndProvider>
    </QueryClientProvider>
  );
  return (
    <ChatTranscriptProvider
      value={{ chatId: CHAT_ID, hostId: HOST_ID, payerHostId: HOST_ID }}
    >
      <EpicSessionContext.Provider value={epicHandle}>
        <TabHostProvider hostId={HOST_ID}>
          <TooltipProvider>
            {props.withViewTab ? (
              <EpicViewTabContext.Provider value={TAB_ID}>
                {canvas}
              </EpicViewTabContext.Provider>
            ) : (
              canvas
            )}
          </TooltipProvider>
        </TabHostProvider>
      </EpicSessionContext.Provider>
    </ChatTranscriptProvider>
  );
}

function seedCanvasPane(): string {
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Epic 1");
  useEpicCanvasStore.getState().openTileInTab(TAB_ID, SEED_TILE);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  const paneId = collectPanes(canvas?.root ?? null).at(0)?.id;
  if (paneId === undefined) throw new Error("Expected a seeded pane");
  return paneId;
}

async function renderHarness(
  paneId: string,
  options: { readonly withViewTab: boolean; readonly card: ReactNode },
): Promise<void> {
  const rootRoute = createRootRoute({
    component: () => (
      <Harness
        paneId={paneId}
        withViewTab={options.withViewTab}
        card={options.card}
      />
    ),
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    validateSearch: (
      search: Record<string, unknown>,
    ): { focusedAt: number | undefined } => ({
      focusedAt:
        typeof search.focusedAt === "number" ? search.focusedAt : undefined,
    }),
    component: () => <div data-testid="epic-tab-body" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicTabRoute]),
    history: createMemoryHistory({
      initialEntries: [`/epics/${EPIC_ID}/${TAB_ID}`],
    }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByTestId("drag-harness");
}

/** pointerdown, then a move past the 5px activation distance. */
function startDrag(node: HTMLElement): void {
  act(() => {
    fireEvent.pointerDown(node, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 10,
      clientY: 10,
    });
  });
  act(() => {
    fireEvent.pointerMove(node, {
      isPrimary: true,
      pointerId: 1,
      clientX: 40,
      clientY: 10,
    });
  });
}

/**
 * Two moves deep into the pane's rect: the first only re-measures after the
 * zone mounted, the second resolves the collision the drop commits against.
 */
function moveIntoPane(): void {
  act(() => {
    fireEvent.pointerMove(document, {
      isPrimary: true,
      pointerId: 1,
      clientX: 400,
      clientY: 200,
    });
  });
  act(() => {
    fireEvent.pointerMove(document, {
      isPrimary: true,
      pointerId: 1,
      clientX: 401,
      clientY: 201,
    });
  });
}

function dropOnPane(): void {
  act(() => {
    fireEvent.pointerUp(document, {
      isPrimary: true,
      pointerId: 1,
      clientX: 401,
      clientY: 201,
    });
  });
}

function dragOntoPane(node: HTMLElement): void {
  startDrag(node);
  moveIntoPane();
  dropOnPane();
}

/** The host the open output window for `commandId` is pinned to. */
function openWindowHostFor(commandId: string): string | null {
  const found = findOpenArtifactInTab(TAB_ID, commandId);
  if (found === null) return null;
  const ref =
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
      found.instanceId
    ];
  return ref === undefined || ref.type !== "managed-command-output"
    ? null
    : ref.hostId;
}

beforeEach(() => {
  stubPaneGeometry();
  __resetTabNavigationControllerForTesting();
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  chatSession = installManagedCommandChatSession({
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(async () => {
  // dnd-kit keeps a click-swallowing document listener for 50ms after a drag
  // ends (its own guard against the browser's post-drag click). Without
  // waiting it out, the NEXT test's first click never reaches React.
  await new Promise((resolve) => {
    setTimeout(resolve, 60);
  });
  vi.restoreAllMocks();
  cleanup();
  epicHandle.dispose();
  disposeManagedCommandChatSessions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicDndStore.getState().dragEnded();
});

describe("dragging a shell's transcript door onto the canvas", () => {
  it("is a drag source on the menu/Background rows' own payload, and lands the shell's window", async () => {
    const paneId = seedCanvasPane();
    await renderHarness(paneId, { withViewTab: true, card: startCard() });
    act(() => {
      chatSession.setCommands([MONITOR]);
    });

    const door = screen.getByTestId(`managed-command-start-door-${COMMAND_ID}`);
    expect(door.getAttribute("data-draggable")).toBe("true");

    dragOntoPane(door);

    expect(findOpenArtifactInTab(TAB_ID, COMMAND_ID)).not.toBeNull();
  });

  it("still opens the window on a plain click, not just a drag (restart card)", async () => {
    const paneId = seedCanvasPane();
    await renderHarness(paneId, { withViewTab: true, card: restartCard() });
    act(() => {
      chatSession.setCommands([MONITOR]);
    });

    // dnd-kit's activation distance is what keeps these two gestures apart -
    // the door the card has always been has to survive becoming a drag handle.
    fireEvent.click(
      screen.getByTestId(`managed-command-restart-door-${COMMAND_ID}`),
    );

    expect(findOpenArtifactInTab(TAB_ID, COMMAND_ID)).not.toBeNull();
  });

  it("is not a drag source once the shell is deleted, and dragging it opens nothing", async () => {
    const paneId = seedCanvasPane();
    await renderHarness(paneId, { withViewTab: true, card: startCard() });
    act(() => {
      // Only the owning stream saying OPEN makes the absence below
      // authoritative - see managed-command-start-segment.test.tsx.
      chatSession.setConnectionStatus("open");
      chatSession.setCommands([]);
    });

    const door = screen.getByTestId(`managed-command-start-door-${COMMAND_ID}`);
    expect(door.getAttribute("aria-disabled")).toBe("true");
    // The deleted-shell door is a plain span with no dnd-kit wiring at all -
    // not merely a button with dragging turned off.
    expect(door.hasAttribute("data-draggable")).toBe(false);

    dragOntoPane(door);

    expect(findOpenArtifactInTab(TAB_ID, COMMAND_ID)).toBeNull();
  });

  it("renders a non-draggable door outside a canvas view, but a click still opens the window", async () => {
    const paneId = seedCanvasPane();
    await renderHarness(paneId, { withViewTab: false, card: startCard() });
    act(() => {
      chatSession.setCommands([MONITOR]);
    });

    // No `EpicViewTabContext` in scope - there is no view to scope a drag's
    // dnd id or its drop to, so the source has nothing to drag onto.
    const door = screen.getByTestId(`managed-command-start-door-${COMMAND_ID}`);
    expect(door.getAttribute("data-draggable")).toBe("false");

    fireEvent.click(door);

    expect(findOpenArtifactInTab(TAB_ID, COMMAND_ID)).not.toBeNull();
  });

  it("lands a remote shell's divider door on the shell's own host, not the tab's", async () => {
    const paneId = seedCanvasPane();
    const trigger = autonomousResumeTriggerSchema.parse({
      kind: "monitor",
      status: "completed",
      title: "deploy watcher",
      summary: "",
      blockId: "blk-far",
      managedCommand: {
        commandId: "cmd-far",
        monitoring: true,
        hostId: "host-far",
      },
    });
    await renderHarness(paneId, {
      withViewTab: true,
      card: (
        <AutonomousResumeSegment
          variant="card"
          ending={null}
          folded={[]}
          triggers={[trigger]}
        />
      ),
    });
    // A remote shell is never in this host's chat-session set, so the door
    // stays enabled without any command ever reaching this chat.

    const door = screen.getByTestId("resume-managed-command-door-blk-far");
    expect(door.getAttribute("data-draggable")).toBe("true");

    dragOntoPane(door);

    const found = findOpenArtifactInTab(TAB_ID, "cmd-far");
    expect(found).not.toBeNull();
    // A click already opened on the shell's host; the DRAG must land the
    // tile there too, not on the tab's host A where no such shell exists.
    expect(openWindowHostFor("cmd-far")).toBe("host-far");
  });

  it.each([
    { digest: "null", serving: "holds that command", commands: [MONITOR] },
    { digest: "null", serving: "has no command", commands: [] },
    { digest: "missing", serving: "has no command", commands: [] },
  ])(
    "lands a copy's divider door on the chat's host: digest host $digest, serving chat $serving",
    async ({ digest, commands }) => {
      const paneId = seedCanvasPane();
      const trigger = autonomousResumeTriggerSchema.parse({
        kind: "monitor",
        status: "completed",
        title: "deploy watcher",
        summary: "",
        blockId: "blk-own",
        managedCommand: {
          commandId: COMMAND_ID,
          monitoring: true,
          hostId: null,
        },
      });
      // A body an older line never deep-parsed has no key at all.
      if (digest === "missing" && trigger.managedCommand !== null) {
        Reflect.deleteProperty(trigger.managedCommand, "hostId");
      }
      // The tab is served by `HOST_ID`; the chat itself runs elsewhere.
      await renderHarness(paneId, {
        withViewTab: true,
        card: (
          <ChatHostContext value="host-owner">
            <AutonomousResumeSegment
              variant="card"
              ending={null}
              folded={[]}
              triggers={[trigger]}
            />
          </ChatHostContext>
        ),
      });
      act(() => {
        chatSession.setConnectionStatus("open");
        chatSession.setCommands(commands);
      });

      dragOntoPane(screen.getByTestId("resume-managed-command-door-blk-own"));

      expect(openWindowHostFor(COMMAND_ID)).toBe("host-owner");
    },
  );
});
