import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { CommGraphReaderPlace } from "@/components/epic-canvas/comm-graph/comm-graph-reader-place";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
  type CommGraphDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { CommGraphAgentOpener } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  CommGraphThreadPanel,
  type CommGraphThreadPanelProps,
} from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPairRows,
  type CommGraphPairRows,
} from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphCursorForEvent,
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  useCommGraphCursor,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import {
  DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
  useCommGraphPanelStore,
} from "@/stores/epics/comm-graph-panel-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import { useMemo, useRef, type ReactNode } from "react";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

/**
 * Every link surface below reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

function event(
  overrides: Partial<CommGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): CommGraphEvent {
  return {
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

const AGENT_NAMES: ReadonlyMap<string, string> = new Map([
  ["a", "Orchestrator"],
  ["b", "Reviewer"],
]);

const FOREIGN_END_OF = commGraphForeignEndAmong(new Set(["a", "b"]));
const HELD = heldFeedOf({});
const HELD_LOADING = heldFeedOf({ state: "loading" });

interface PanelHandles {
  readonly onClose: Mock<() => void>;
  readonly onJump: Mock<(event: CommGraphEvent) => void>;
  readonly onJumpToSender: Mock<(event: CommGraphEvent) => void>;
  readonly onJumpToCreated: Mock<(event: CommGraphEvent) => void>;
  readonly onOpenAgentId: Mock<(agentId: string) => void>;
}

/** Which per-kind jump capabilities the rendered panel advertises. */
interface PanelCapabilities {
  readonly senderJump: boolean;
  readonly createdJump: boolean;
  readonly plainOpen?: boolean;
}

const NO_EXTRA_JUMPS: PanelCapabilities = {
  senderJump: false,
  createdJump: false,
};

/** A link for each agent that has a name here. */
function openerTo(open: (agentId: string) => void): CommGraphAgentOpener {
  return (agentId) => (AGENT_NAMES.has(agentId) ? () => open(agentId) : null);
}

/** The rows `a` and `b` sent each other, as the panel is handed them. */
function pairOfAB(events: ReadonlyArray<CommGraphEvent>): CommGraphPairRows {
  const pair = commGraphPairRows(
    events,
    new Set(["a", "b"]),
    commGraphPairId("a", "b"),
    commGraphForeignEndAmong(new Set(["a", "b"])),
  );
  if (pair === null) throw new Error("expected a pair");
  return pair;
}

function renderPanelWithHandles(
  events: ReadonlyArray<CommGraphEvent>,
  canJump: boolean,
): PanelHandles {
  return renderPanelWithCapabilities(events, canJump, NO_EXTRA_JUMPS);
}

function renderPanelWithSenderJump(
  events: ReadonlyArray<CommGraphEvent>,
  canJump: boolean,
  canJumpToSender: boolean,
): PanelHandles {
  return renderPanelWithCapabilities(events, canJump, {
    ...NO_EXTRA_JUMPS,
    senderJump: canJumpToSender,
  });
}

function renderPanelWithCapabilities(
  events: ReadonlyArray<CommGraphEvent>,
  canJump: boolean,
  capabilities: PanelCapabilities,
): PanelHandles {
  const onClose = vi.fn<() => void>();
  const onJump = vi.fn<(event: CommGraphEvent) => void>();
  const onJumpToSender = vi.fn<(event: CommGraphEvent) => void>();
  const onJumpToCreated = vi.fn<(event: CommGraphEvent) => void>();
  const onOpenAgentId = vi.fn<(agentId: string) => void>();
  const pair = pairOfAB(events);
  render(
    <TooltipProvider>
      <CommGraphThreadPanel
        pair={pair}
        endNames={AGENT_NAMES}
        epicId="epic-1"
        agentNames={AGENT_NAMES}
        foreignEndOf={FOREIGN_END_OF}
        held={HELD}
        initialHistoryCaughtUp
        canJump={() => canJump}
        onJump={onJump}
        canJumpToSender={(event) =>
          capabilities.senderJump && event.kind === "a2a_message"
        }
        onJumpToSender={onJumpToSender}
        canJumpToCreated={(event) =>
          capabilities.createdJump && event.kind === "agent_created"
        }
        onJumpToCreated={onJumpToCreated}
        openerOf={
          capabilities.plainOpen === false
            ? () => null
            : openerTo(onOpenAgentId)
        }
        onClose={onClose}
      />
    </TooltipProvider>,
  );
  return {
    onClose,
    onJump,
    onJumpToSender,
    onJumpToCreated,
    onOpenAgentId,
  };
}

function renderPanel(events: ReadonlyArray<CommGraphEvent>): () => void {
  const onClose = vi.fn();
  const pair = pairOfAB(events);
  render(
    // The app mounts one of these at its root (`traycer-app.tsx`), so the panel
    // never renders without it in production - this supplies the real context
    // to a panel rendered in isolation, it does not stub anything out.
    <TooltipProvider>
      <CommGraphThreadPanel
        pair={pair}
        endNames={AGENT_NAMES}
        epicId="epic-1"
        agentNames={AGENT_NAMES}
        foreignEndOf={FOREIGN_END_OF}
        held={HELD}
        initialHistoryCaughtUp
        canJump={() => false}
        onJump={() => undefined}
        canJumpToSender={() => false}
        onJumpToSender={() => undefined}
        canJumpToCreated={() => false}
        onJumpToCreated={() => undefined}
        openerOf={openerTo(() => undefined)}
        onClose={onClose}
      />
    </TooltipProvider>,
  );
  return onClose;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Row expansion is module-global and keyed by `hostId:id`, which every test
  // here reuses - leave it set and the next test starts pre-expanded.
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
  // The panel width is module-global and persisted; a width committed by one
  // test must not leak into the next.
  useCommGraphPanelStore.setState({
    panelWidthPx: DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
  });
});

function messageRows(): ReadonlyArray<HTMLElement> {
  return screen.getAllByTestId(/^comm-graph-detail-row-/u);
}

describe("CommGraphThreadPanel", () => {
  it("lists every contributing row uncollapsed, in capture order", async () => {
    renderPanel([
      event({ id: 1, timestamp: 100, messageText: "first" }),
      event({ id: 2, timestamp: 200, messageText: "second" }),
    ]);

    await screen.findByTestId("comm-graph-detail-row-host-a-1");
    const rows = messageRows();
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("first");
    expect(rows[1].textContent).toContain("second");
  });

  it("opens at the newest row while keeping oldest-to-newest DOM order", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(720);

    renderPanel([
      event({ id: 1, timestamp: 100, messageText: "oldest" }),
      event({ id: 2, timestamp: 200, messageText: "newest" }),
    ]);

    const eventList = screen.getByTestId("comm-graph-thread-panel-events");
    expect(eventList.scrollTop).toBe(720);
    expect(messageRows().map((row) => row.textContent)).toEqual([
      expect.stringContaining("oldest"),
      expect.stringContaining("newest"),
    ]);
  });

  it("waits for streamed initial backlog before positioning at the newest row", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(720);
    const events = [
      event({ id: 1, timestamp: 100, messageText: "snapshot" }),
      event({ id: 2, timestamp: 200, messageText: "backlog" }),
    ];
    const pair = pairOfAB(events);
    const panel = (current: CommGraphPairRows, caughtUp: boolean) => (
      <TooltipProvider>
        <CommGraphThreadPanel
          pair={current}
          endNames={AGENT_NAMES}
          epicId="epic-1"
          agentNames={AGENT_NAMES}
          foreignEndOf={FOREIGN_END_OF}
          held={HELD}
          initialHistoryCaughtUp={caughtUp}
          canJump={() => false}
          onJump={() => undefined}
          canJumpToSender={() => false}
          onJumpToSender={() => undefined}
          canJumpToCreated={() => false}
          onJumpToCreated={() => undefined}
          openerOf={openerTo(() => undefined)}
          onClose={() => undefined}
        />
      </TooltipProvider>
    );
    const { rerender } = render(panel(pair, false));

    const eventList = screen.getByTestId("comm-graph-thread-panel-events");
    expect(eventList.scrollTop).toBe(0);

    rerender(panel(pair, true));

    expect(eventList.scrollTop).toBe(720);
    eventList.scrollTop = 240;
    const withLive = pairOfAB([
      ...events,
      event({ id: 3, timestamp: 300, messageText: "live" }),
    ]);

    rerender(panel(withLive, true));

    expect(eventList.scrollTop).toBe(240);
    rerender(panel({ ...withLive, events: [] }, false));
    expect(screen.queryByTestId("comm-graph-thread-panel-events")).toBeNull();

    rerender(panel(withLive, true));

    expect(screen.getByTestId("comm-graph-thread-panel-events").scrollTop).toBe(
      720,
    );

    rerender(panel({ ...withLive, events: [] }, false));
    rerender(panel({ ...withLive, events: [] }, true));
    rerender(panel(withLive, true));

    expect(screen.getByTestId("comm-graph-thread-panel-events").scrollTop).toBe(
      0,
    );
  });

  it("keeps reused cloud origin sequences as distinct rows and open state", async () => {
    renderPanel([
      event({
        id: 1,
        eventId: "cloud-before-repair",
        timestamp: 100,
        messageText: "first\n\nbody",
      }),
      event({
        id: 1,
        eventId: "cloud-after-repair",
        timestamp: 200,
        messageText: "second\n\nbody",
      }),
    ]);

    const toggles = await screen.findAllByRole("button", {
      name: "Expand message",
    });
    expect(toggles).toHaveLength(2);
    const [firstToggle, secondToggle] = toggles;
    expect(messageRows()).toHaveLength(2);
    expect(firstToggle.getAttribute("aria-label")).toBe("Expand message");
    expect(secondToggle.getAttribute("aria-label")).toBe("Expand message");

    fireEvent.click(firstToggle);
    expect(firstToggle.getAttribute("aria-label")).toBe("Collapse message");
    expect(secondToggle.getAttribute("aria-label")).toBe("Expand message");
  });

  it("interleaves BOTH directions chronologically and labels every row", async () => {
    // The canvas edge is undirected now, so this list is the only place
    // direction is expressed - it has to carry that weight on every row.
    renderPanel([
      event({ id: 1, timestamp: 100, messageText: "ask" }),
      event({
        id: 2,
        timestamp: 200,
        senderAgentId: "b",
        receiverAgentId: "a",
        inReplyTo: "r1",
        messageText: "answer",
      }),
      event({ id: 3, timestamp: 300, messageText: "follow-up" }),
    ]);

    await screen.findByTestId("comm-graph-detail-row-host-a-1");
    const rows = messageRows();
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("ask"),
      expect.stringContaining("answer"),
      expect.stringContaining("follow-up"),
    ]);
    // Each row names its own direction, not the pair's - so the reply reads
    // `Reviewer → Orchestrator` even though it sits on the same edge.
    expect(rows[0].textContent).toMatch(/Orchestrator[\s\S]*Reviewer/u);
    expect(rows[1].textContent).toMatch(/Reviewer[\s\S]*Orchestrator/u);
  });

  it("labels requests, replies, and expect-reply sends", () => {
    renderPanel([
      event({ id: 1, timestamp: 100, expectReply: true }),
      event({ id: 2, timestamp: 200, inReplyTo: "r1" }),
    ]);

    expect(screen.getByText("Request")).toBeDefined();
    expect(screen.getByText("Reply")).toBeDefined();
    expect(screen.getByText("expects reply")).toBeDefined();
  });

  it("renders a created row with its own chip, pointing creator → child", () => {
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        kind: "agent_created",
        responseId: null,
        expectReply: null,
        messageText: null,
      }),
    ]);

    expect(screen.getByText("Created")).toBeDefined();
    // Lineage points the way the spawn happened: creator → the new agent.
    const row = screen.getByTestId("comm-graph-detail-row-host-a-1");
    expect(row.textContent).toMatch(/Orchestrator[\s\S]*Reviewer/u);
  });

  it("renders a known notice reason as a label", () => {
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        noticeReason: "turn-ended",
        messageText: "receiver went idle",
      }),
    ]);

    expect(screen.getByText("Turn ended")).toBeDefined();
  });

  it("shows a notice travelling back to the agent awaiting the reply", () => {
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        noticeReason: "turn-ended",
        messageText: "receiver went idle",
      }),
    ]);

    const row = screen.getByTestId("comm-graph-detail-row-host-a-1");
    expect(row.textContent).toMatch(/Reviewer[\s\S]*Orchestrator/u);
  });

  it("renders an UNKNOWN notice reason raw instead of dropping the row", () => {
    // `noticeReason` is an open string by contract: the broker's reason set is
    // host-owned and grows, and this log is historical.
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        noticeReason: "some-future-reason",
        messageText: "detail",
      }),
    ]);

    expect(screen.getByText("some-future-reason")).toBeDefined();
    expect(screen.getByText("detail")).toBeDefined();
  });

  it("offers expansion when a short preview is visually clamped", async () => {
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(48);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(32);

    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        messageText: "A short source string that wraps in a narrow panel.",
      }),
    ]);

    expect(
      await screen.findByTestId("comm-graph-detail-toggle-host-a-1"),
    ).toBeDefined();
    expect(
      screen.getByTestId("comm-graph-detail-row-host-a-1").dataset.collapsible,
    ).toBe("true");

    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it("is resizable: persisted width applied, keyboard mirrored, reset on double-click", () => {
    renderPanel([event({ id: 1, timestamp: 100 })]);

    const panel = document.querySelector<HTMLElement>(
      "[data-comm-graph-detail-panel]",
    );
    expect(panel?.style.width).toBe(`${DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX}px`);

    // Right-docked panel: ArrowLeft GROWS it (the drag axis is mirrored
    // against the epic sidebar's left-docked handle).
    const handle = screen.getByTestId("comm-graph-detail-resize-handle");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(panel?.style.width).toBe(
      `${DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX + 24}px`,
    );
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(panel?.style.width).toBe(`${DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX}px`);

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.dblClick(handle);
    expect(panel?.style.width).toBe(`${DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX}px`);
    expect(useCommGraphPanelStore.getState().panelWidthPx).toBe(
      DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,
    );
  });

  it("closes on the close control", async () => {
    const onClose = renderPanel([event({ id: 1, timestamp: 100 })]);

    await userEvent.click(
      screen.getByRole("button", { name: "Close details" }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * Message bodies are markdown here, and this panel is epic-scoped across hosts -
 * it has no workspace to resolve a relative path against.
 */
describe("CommGraphThreadPanel markdown bodies", () => {
  it("renders an agent's markdown rather than raw text", async () => {
    renderPanel([
      event({ id: 1, timestamp: 100, messageText: "## Plan\n\n- one\n- two" }),
    ]);

    // Multi-block, so the row starts collapsed - expand before reading it.
    fireEvent.click(
      await screen.findByTestId("comm-graph-detail-toggle-host-a-1"),
    );

    const body = await screen.findByTestId("comm-graph-detail-body-host-a-1");
    expect(body.querySelector("h2")).not.toBeNull();
    expect(body.querySelectorAll("li")).toHaveLength(2);
  });

  it("renders a file link as visibly unresolvable, not as a dead link", async () => {
    // Chat resolves these against its own worktree roots. This panel cannot -
    // the path belongs to whichever agent sent it, on whichever host - so a
    // live-looking anchor that silently swallows the click is the one thing it
    // must not render.
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        // Multiline so the row is collapsible - the framed markdown body only
        // exists once expanded now.
        messageText: "see [source](./src/a.ts) for detail\n\nsecond block",
      }),
    ]);

    fireEvent.click(
      await screen.findByTestId("comm-graph-detail-toggle-host-a-1"),
    );
    const body = await screen.findByTestId("comm-graph-detail-body-host-a-1");
    expect(body.querySelector("a")).toBeNull();
    const marked = screen.getByTestId("comm-graph-unresolvable-link");
    // The text survives - a reader can still see and copy the path.
    expect(marked.textContent).toBe("source");
  });

  it("leaves external links clickable - those it CAN open", async () => {
    renderPanel([
      event({
        id: 1,
        timestamp: 100,
        messageText: "see [docs](https://example.com/x)\n\nsecond block",
      }),
    ]);

    fireEvent.click(
      await screen.findByTestId("comm-graph-detail-toggle-host-a-1"),
    );
    const body = await screen.findByTestId("comm-graph-detail-body-host-a-1");
    expect(body.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/x",
    );
  });
});

/**
 * BOTH endpoints in the heading are reachable, and they do different things
 * because the log supports different things: origin refs are receiver-side, so
 * only the receiver has an anchor to scroll to.
 */
describe("CommGraphThreadPanel heading links", () => {
  const ROW = "comm-graph-detail-host-a-1";

  /**
   * The scroll claim needs a real in-transcript anchor, not merely a jumpable
   * row - `canJump` is also true for rows whose jump degrades to a plain tile
   * open. These are the receiver-side origin fields the capture path writes.
   */
  const ANCHORED = {
    originKind: "gui_message",
    originChatId: "b",
    originRefId: "agent-msg-1",
  } as const;

  it("jumps to the delivered message from the RECEIVER name", async () => {
    const handles = renderPanelWithHandles(
      [event({ id: 1, timestamp: 100, ...ANCHORED })],
      true,
    );

    fireEvent.click(await screen.findByTestId(`${ROW}-receiver`));

    expect(handles.onJump).toHaveBeenCalledTimes(1);
    expect(handles.onOpenAgentId).not.toHaveBeenCalled();
  });

  it("does not render a redundant jump control beside the endpoint links", async () => {
    renderPanelWithHandles([event({ id: 1, timestamp: 100 })], true);

    await screen.findByTestId(`${ROW}-receiver`);
    expect(screen.queryByRole("button", { name: "Open source" })).toBeNull();
  });

  it("jumps the SENDER name to its own Sent-message card when resolvable", async () => {
    // The endpoint readers reach for first. No captured anchor exists for the
    // sender side, so the claim comes from the sender-jump capability (a
    // projected GUI chat whose transcript can resolve the send at jump time).
    const handles = renderPanelWithSenderJump(
      [event({ id: 1, timestamp: 100, ...ANCHORED })],
      true,
      true,
    );

    const sender = await screen.findByTestId(`${ROW}-sender`);
    expect(sender.getAttribute("aria-label")).toBe(
      "Open Orchestrator and scroll to this message",
    );
    fireEvent.click(sender);
    expect(handles.onJumpToSender).toHaveBeenCalledTimes(1);
    expect(handles.onOpenAgentId).not.toHaveBeenCalled();
    // The receiver keeps its own captured-anchor jump, untouched.
    fireEvent.click(screen.getByTestId(`${ROW}-receiver`));
    expect(handles.onJump).toHaveBeenCalledTimes(1);
  });

  it("opens the SENDER's tile with no jump, because it has no anchor", async () => {
    const handles = renderPanelWithHandles(
      [event({ id: 1, timestamp: 100, ...ANCHORED })],
      true,
    );

    fireEvent.click(await screen.findByTestId(`${ROW}-sender`));

    // Deliberately NOT a jump: the sender's transcript carries no captured
    // anchor, and scrolling somewhere approximate would be a fiction.
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("a");
    expect(handles.onJump).not.toHaveBeenCalled();
  });

  it("does not render host-local endpoints when plain opening is unavailable", async () => {
    const handles = renderPanelWithCapabilities(
      [event({ id: 1, timestamp: 100 })],
      false,
      { ...NO_EXTRA_JUMPS, plainOpen: false },
    );

    await screen.findByTestId("comm-graph-detail-row-host-a-1");
    expect(screen.queryByTestId(`${ROW}-sender`)).toBeNull();
    expect(screen.queryByTestId(`${ROW}-receiver`)).toBeNull();
    expect(handles.onOpenAgentId).not.toHaveBeenCalled();
  });

  it("names both endpoints accessibly, and says which one scrolls", async () => {
    renderPanelWithHandles(
      [event({ id: 1, timestamp: 100, ...ANCHORED })],
      true,
    );

    expect(
      (await screen.findByTestId(`${ROW}-sender`)).getAttribute("aria-label"),
    ).toBe("Open Orchestrator");
    expect(
      screen.getByTestId(`${ROW}-receiver`).getAttribute("aria-label"),
    ).toBe("Open Reviewer and scroll to this message");
  });

  it("puts an anchored NOTICE's scroll claim on the waiting sender's endpoint", async () => {
    // A notice anchors in the DB SENDER's transcript (the waiting agent it
    // was delivered to), which the reversed direction projection displays as
    // the arrow's receiver. The claim must follow the anchor's chat, not a
    // fixed side.
    const handles = renderPanelWithHandles(
      [
        event({
          id: 1,
          timestamp: 100,
          kind: "a2a_notice",
          noticeReason: "turn-ended",
          originKind: "gui_message",
          originChatId: "a",
          originRefId: "agent-msg-notice-1",
        }),
      ],
      true,
    );

    // Displayed receiver = DB sender "a" (Orchestrator): anchored, jumps.
    const receiver = await screen.findByTestId(`${ROW}-receiver`);
    expect(receiver.getAttribute("aria-label")).toBe(
      "Open Orchestrator and scroll to this message",
    );
    fireEvent.click(receiver);
    expect(handles.onJump).toHaveBeenCalledTimes(1);

    // Displayed sender = DB receiver "b" (Reviewer): a plain open.
    const sender = screen.getByTestId(`${ROW}-sender`);
    expect(sender.getAttribute("aria-label")).toBe("Open Reviewer");
    fireEvent.click(sender);
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("b");
  });

  it("jumps a Created row's child to its start; the creator is a plain open", async () => {
    const handles = renderPanelWithCapabilities(
      [
        event({
          id: 1,
          timestamp: 100,
          kind: "agent_created",
          responseId: null,
          expectReply: null,
          messageText: null,
        }),
      ],
      true,
      { ...NO_EXTRA_JUMPS, createdJump: true },
    );

    // The created agent (arrow's receiver) lands at its transcript's start.
    const receiver = await screen.findByTestId(`${ROW}-receiver`);
    expect(receiver.getAttribute("aria-label")).toBe(
      "Open Reviewer and scroll to the start",
    );
    fireEvent.click(receiver);
    expect(handles.onJumpToCreated).toHaveBeenCalledTimes(1);

    // The creator stays reachable but claims nothing: its create call has no
    // resolvable anchor, so it is a plain tile open.
    const sender = screen.getByTestId(`${ROW}-sender`);
    expect(sender.getAttribute("aria-label")).toBe("Open Orchestrator");
    fireEvent.click(sender);
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("a");
    expect(handles.onJump).not.toHaveBeenCalled();
  });

  it("opens a Notice row's idle agent plainly - it anchors on nothing", async () => {
    // The idle agent (arrow's sender after the notice reversal) never WROTE
    // this notice: the broker observed it going quiet. Nothing in its
    // transcript is the row, so the endpoint is the same generic open a
    // Created row's creator gets - it must not claim a landing.
    const handles = renderPanelWithHandles(
      [
        event({
          id: 1,
          timestamp: 100,
          kind: "a2a_notice",
          noticeReason: "awaiting-input",
          messageText: "waiting on approval",
        }),
      ],
      false,
    );

    // Displayed sender = DB receiver "b" (Reviewer), the idle agent.
    const sender = await screen.findByTestId(`${ROW}-sender`);
    expect(sender.getAttribute("aria-label")).toBe("Open Reviewer");
    fireEvent.click(sender);
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("b");
    expect(handles.onJump).not.toHaveBeenCalled();
  });

  it("claims no scroll on an anchor-less row - the tile opens, honestly", async () => {
    // A jumpable row whose origin was never captured (every notice today).
    // Its jump would degrade to a plain tile open, so labeling the endpoint
    // "scroll to this message" would promise a landing that never happens -
    // the exact live symptom this pins: click, no scroll, no highlight.
    const handles = renderPanelWithHandles(
      [event({ id: 1, timestamp: 100 })],
      true,
    );

    const receiver = await screen.findByTestId(`${ROW}-receiver`);
    expect(receiver.getAttribute("aria-label")).toBe("Open Reviewer");

    fireEvent.click(receiver);
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("b");
    expect(handles.onJump).not.toHaveBeenCalled();
  });

  it("opens the receiver tile when the row has no captured jump", async () => {
    const handles = renderPanelWithHandles(
      [event({ id: 1, timestamp: 100 })],
      false,
    );

    fireEvent.click(await screen.findByTestId(`${ROW}-receiver`));
    expect(handles.onOpenAgentId).toHaveBeenCalledWith("b");
    expect(handles.onJump).not.toHaveBeenCalled();
  });

  /**
   * The heading's names are buttons now, so the collapse control had to leave
   * the header: a button inside a button is invalid and unusable by assistive
   * tech. The chevron is its own labelled control.
   */
  it("keeps the collapse control out of the heading", async () => {
    renderPanelWithHandles(
      [event({ id: 1, timestamp: 100, messageText: "a\n\nb" })],
      true,
    );

    const toggle = await screen.findByTestId(
      "comm-graph-detail-toggle-host-a-1",
    );
    expect(toggle.getAttribute("aria-label")).toBe("Expand message");
    expect(toggle.querySelector("button")).toBeNull();
    expect(toggle.contains(screen.getByTestId(`${ROW}-sender`))).toBe(false);
  });
});

/** A pair's rows numbered `from` to `to`, oldest first. */
function numberedEvents(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_unused, index) =>
    event({ id: from + index, timestamp: from + index }),
  );
}

interface LongPanelProps {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly initialHistoryCaughtUp: boolean;
  /** Where the position asked for stands. */
  readonly held: CommGraphThreadPanelProps["held"];
}

function LongPanel(props: LongPanelProps) {
  const { events, initialHistoryCaughtUp, held } = props;
  // As on the canvas, the pair's rows are a new list only when the feed's are.
  const pair = useMemo(() => pairOfAB(events), [events]);
  return (
    <TooltipProvider>
      <CommGraphThreadPanel
        pair={pair}
        endNames={AGENT_NAMES}
        epicId="epic-1"
        agentNames={AGENT_NAMES}
        foreignEndOf={FOREIGN_END_OF}
        held={held}
        initialHistoryCaughtUp={initialHistoryCaughtUp}
        canJump={() => false}
        onJump={() => undefined}
        canJumpToSender={() => false}
        onJumpToSender={() => undefined}
        canJumpToCreated={() => false}
        onJumpToCreated={() => undefined}
        openerOf={openerTo(() => undefined)}
        onClose={() => undefined}
      />
    </TooltipProvider>
  );
}

function longPanel(
  events: ReadonlyArray<CommGraphEvent>,
  initialHistoryCaughtUp: boolean,
): ReactNode {
  return (
    <LongPanel
      events={events}
      initialHistoryCaughtUp={initialHistoryCaughtUp}
      held={HELD}
    />
  );
}

/** A ready feed whose rows stand at `position`. */
function heldAt(position: CommGraphTimeCursor | null) {
  return heldFeedOf({ position });
}

/** The panel on the rows up to the epic's play position, as the tile cuts them. */
function ReplayedPanel(props: {
  readonly events: ReadonlyArray<CommGraphEvent>;
}) {
  const cursor = useCommGraphCursor("epic-1");
  return (
    <LongPanel
      events={commGraphEventsAsOfCursor(props.events, cursor)}
      initialHistoryCaughtUp
      held={heldAt(cursor)}
    />
  );
}

/** The play position on the row numbered `id`. */
function cursorOn(id: number): CommGraphTimeCursor {
  return commGraphCursorForEvent(event({ id, timestamp: id }));
}

/** The person's own move of the play position. */
function jumpTo(cursor: CommGraphTimeCursor | null): void {
  act(() => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursor);
  });
}

/** Asserts the drawn rows are exactly `from` to `to`, in that order. */
function expectDrawn(from: number, to: number): void {
  expect(messageRows().map((row) => row.dataset.testid)).toEqual(
    numberedEvents(from, to).map(
      (row) => `comm-graph-detail-row-host-a-${row.id}`,
    ),
  );
}

const LIST_HEIGHT = 400;
const ROW_HEIGHT = 20;
const LIST_TEST_ID = "comm-graph-thread-panel-events";

function eventList(): HTMLElement {
  return screen.getByTestId(LIST_TEST_ID);
}

/** A message the layout below finds too long for its preview. */
const WRAPPING_TEXT = "wraps past its preview";

/**
 * jsdom has no layout. This gives the list a view `LIST_HEIGHT` tall over rows
 * stacked in their order and moved by `scrollTop`, which stays in range as a
 * browser's does. A row is `ROW_HEIGHT` tall, twice that once it has its
 * toggle.
 */
function layOutList(): void {
  const scrollTops = new WeakMap<Element, number>();
  const isList = (element: Element): boolean =>
    element.getAttribute("data-testid") === LIST_TEST_ID;
  const heightOfRow = (row: Element): number =>
    row.getAttribute("data-collapsible") === "true"
      ? ROW_HEIGHT * 2
      : ROW_HEIGHT;
  const heightOfFirst = (list: Element, count: number): number =>
    Array.from(list.children)
      .slice(0, count)
      .reduce((height, row) => height + heightOfRow(row), 0);
  const heightOfRows = (list: Element): number =>
    heightOfFirst(list, list.children.length);
  const scrollTopOf = (element: Element): number => {
    const held = scrollTops.get(element) ?? 0;
    if (!isList(element)) return held;
    const furthest = Math.max(0, heightOfRows(element) - LIST_HEIGHT);
    return Math.min(furthest, Math.max(0, held));
  };
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(
    function (this: Element) {
      return scrollTopOf(this);
    },
  );
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
    this: Element,
    value: number,
  ) {
    scrollTops.set(this, value);
    scrollTops.set(this, scrollTopOf(this));
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
    function (this: Element) {
      return isList(this) ? LIST_HEIGHT : 0;
    },
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    function (this: Element) {
      if (isList(this)) return heightOfRows(this);
      // A message's preview, the one other element measured this way.
      return this.textContent === WRAPPING_TEXT ? ROW_HEIGHT : 0;
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const list = this.parentElement;
      if (list === null || !isList(list)) {
        return DOMRect.fromRect({ height: isList(this) ? LIST_HEIGHT : 0 });
      }
      return DOMRect.fromRect({
        y:
          heightOfFirst(list, Array.from(list.children).indexOf(this)) -
          scrollTopOf(list),
        height: heightOfRow(this),
      });
    },
  );
}

function scrollList(scrollTop: number): void {
  const list = eventList();
  list.scrollTop = scrollTop;
  fireEvent.scroll(list);
}

function rowNumbered(id: number): HTMLElement {
  return screen.getByTestId(`comm-graph-detail-row-host-a-${id}`);
}

/** Puts the drawn row numbered `id` at the top of the view. */
function readAt(id: number): void {
  const list = eventList();
  scrollList(Array.from(list.children).indexOf(rowNumbered(id)) * ROW_HEIGHT);
}

/** Where the row numbered `id` starts, from the top of the view. */
function placeOf(id: number): number {
  return (
    rowNumbered(id).getBoundingClientRect().top -
    eventList().getBoundingClientRect().top
  );
}

/** The `scrollTop` of a list scrolled to its newest row. */
function bottomScrollTop(): number {
  return eventList().scrollHeight - LIST_HEIGHT;
}

describe("CommGraphThreadPanel long threads", () => {
  beforeEach(layOutList);

  afterEach(() => {
    vi.restoreAllMocks();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  it("opens with the newest 100 rows, oldest first", () => {
    render(longPanel(numberedEvents(1, 250), true));

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("asks for details of displayed page rows when the panel is shown", async () => {
    const older = "00000000-0000-7000-8000-000000000001";
    const newest = "00000000-0000-7000-8000-000000000150";
    const events = numberedEvents(1, 150);
    events[0] = {
      ...events[0],
      eventId: older,
      messageText: null,
      detailsMissing: true,
    };
    events[149] = {
      ...events[149],
      eventId: newest,
      messageText: null,
      detailsMissing: true,
    };
    const read = vi.fn<CommGraphDetailsReader>(() =>
      Promise.resolve(
        new Map([
          [
            newest,
            {
              eventId: newest,
              messageText: "Fetched for the open pair panel",
              originKind: null,
              originChatId: null,
              originRefId: null,
            },
          ],
        ]),
      ),
    );
    const source = { scope: {}, read };
    const panel = (shown: boolean): ReactNode => (
      <TabBodySelectedContext value={shown}>
        <CommGraphDetailsContext value={source}>
          {longPanel(events, true)}
        </CommGraphDetailsContext>
      </TabBodySelectedContext>
    );
    const { rerender } = render(panel(false));
    expect(read).not.toHaveBeenCalled();
    rerender(panel(true));

    expect(
      await screen.findByText("Fetched for the open pair panel"),
    ).toBeTruthy();
    expect(read).toHaveBeenCalledExactlyOnceWith([newest], expect.anything());
  });

  it("finishes a detail batch during playback and keeps its text through a relay change", async () => {
    const first = "00000000-0000-7000-8000-000000000001";
    const second = "00000000-0000-7000-8000-000000000002";
    const [a, b] = numberedEvents(1, 2);
    const before = [
      { ...a, eventId: first, detailsMissing: true, messageText: null },
    ];
    const after = [
      ...before,
      { ...b, eventId: second, detailsMissing: true, messageText: null },
    ];
    const pending =
      Promise.withResolvers<
        ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>
      >();
    const read = vi.fn<CommGraphDetailsReader>(() => pending.promise);
    const detail = (
      eventId: string,
      messageText: string,
    ): HostCommunicationGraphEventDetailsV10 => ({
      eventId,
      messageText,
      originKind: null,
      originChatId: null,
      originRefId: null,
    });
    const pool = vi
      .fn<CommGraphDetailsReader>()
      .mockResolvedValue(new Map([[second, detail(second, "Second detail")]]));
    const scope = {};
    const panel = (
      source: CommGraphDetailsSource,
      rows: ReadonlyArray<CommGraphEvent>,
    ) => (
      <CommGraphDetailsContext value={source}>
        {longPanel(rows, true)}
      </CommGraphDetailsContext>
    );
    const { rerender } = render(panel({ scope, read }, before));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    rerender(panel({ scope, read: pool }, after));

    expect(read.mock.calls[0][1].aborted).toBe(false);
    expect(pool).not.toHaveBeenCalled();
    pending.resolve(new Map([[first, detail(first, "First detail")]]));

    expect(await screen.findByText("Second detail")).toBeTruthy();
    expect(screen.getByText("First detail")).toBeTruthy();
    expect(pool).toHaveBeenCalledExactlyOnceWith([second], expect.anything());
  });

  it("retries failed details and clears them when the feed changes", async () => {
    const id = "00000000-0000-7000-8000-000000000001";
    const [row] = numberedEvents(1, 1);
    const events = [
      { ...row, eventId: id, messageText: null, detailsMissing: true },
    ];
    const read = vi
      .fn<CommGraphDetailsReader>()
      .mockRejectedValueOnce(new Error("details unavailable"))
      .mockResolvedValueOnce(
        new Map([
          [
            id,
            {
              eventId: id,
              messageText: "Message after retry",
              originKind: null,
              originChatId: null,
              originRefId: null,
            },
          ],
        ]),
      );
    const panel = (source: CommGraphDetailsSource | null): ReactNode => (
      <CommGraphDetailsContext value={source}>
        {longPanel(events, true)}
      </CommGraphDetailsContext>
    );
    const { rerender } = render(panel({ scope: {}, read }));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Message after retry")).toBeTruthy();
    expect(read.mock.calls.map(([ids]) => ids)).toEqual([[id], [id]]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    rerender(panel(null));

    expect(screen.queryByText("Message after retry")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("draws older rows near the top and keeps the reader's place", () => {
    render(longPanel(numberedEvents(1, 250), true));

    scrollList(LIST_HEIGHT);
    expectDrawn(51, 250);
    expect(eventList().scrollTop).toBe(LIST_HEIGHT + 100 * ROW_HEIGHT);

    scrollList(30);
    expectDrawn(1, 250);
    expect(eventList().scrollTop).toBe(30 + 50 * ROW_HEIGHT);

    scrollList(0);
    expectDrawn(1, 250);
    expect(eventList().scrollTop).toBe(0);
  });

  it("draws nothing more while the reader is further down", () => {
    render(longPanel(numberedEvents(1, 250), true));

    scrollList(LIST_HEIGHT + 1);

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(LIST_HEIGHT + 1);
  });

  it("adds a later arrival below without dropping a row above", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));

    rerender(longPanel(numberedEvents(1, 251), true));

    expectDrawn(151, 251);
  });

  it("leaves the reader in place when 101 newer rows arrive in one snapshot", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    readAt(80);
    const scrollTop = eventList().scrollTop;

    rerender(longPanel(numberedEvents(1, 351), false));
    rerender(longPanel(numberedEvents(1, 351), true));

    expectDrawn(51, 350);
    expect(placeOf(80)).toBe(0);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("opens at the newest rows when a jump goes on by 101 rows", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 351)} />);
    expectDrawn(151, 250);
    readAt(180);

    jumpTo(null);

    expectDrawn(252, 351);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("keeps the reader's row when the rows above it are pruned", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    rerender(longPanel(numberedEvents(161, 250), true));

    expectDrawn(161, 250);
    expect(placeOf(180)).toBe(0);
  });

  it("puts the next row left where the reader's pruned row stood", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);

    rerender(longPanel(numberedEvents(191, 250), true));

    expectDrawn(191, 250);
    expect(placeOf(191)).toBe(0);
  });

  it("keeps every drawn row left of more than a step", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    readAt(120);

    rerender(longPanel(numberedEvents(101, 250), true));

    expectDrawn(101, 250);
    expect(placeOf(120)).toBe(0);
  });

  it("draws around where the drawn rows were when all of them leave the middle", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 350);

    rerender(
      longPanel([...numberedEvents(1, 150), ...numberedEvents(351, 500)], true),
    );

    expectDrawn(51, 150);
  });

  it("ends on the newest drawn row left when the ones after it leave", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 350);

    rerender(
      longPanel([...numberedEvents(1, 300), ...numberedEvents(361, 500)], true),
    );

    expectDrawn(151, 300);
  });

  it("draws on after the last row left before them when those just before the drawn ones leave too", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 500), true));
    expectDrawn(401, 500);

    rerender(
      longPanel([...numberedEvents(1, 350), ...numberedEvents(501, 600)], true),
    );

    expectDrawn(501, 600);
  });

  it("goes on from the oldest row held once every drawn row is pruned", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    readAt(180);
    rerender(longPanel(numberedEvents(1, 500), true));
    expectDrawn(151, 350);

    rerender(longPanel(numberedEvents(361, 500), true));

    expectDrawn(361, 460);
    expect(eventList().scrollTop).toBeLessThan(bottomScrollTop());
  });

  it("draws more than a step of newer rows only as the reader nears the bottom", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    rerender(longPanel(numberedEvents(1, 400), true));
    expectDrawn(151, 350);

    rerender(longPanel(numberedEvents(1, 401), true));
    expectDrawn(151, 350);
    scrollList(bottomScrollTop() - LIST_HEIGHT - 1);
    expectDrawn(151, 350);

    scrollList(bottomScrollTop() - LIST_HEIGHT);
    expectDrawn(151, 401);
  });

  it("keeps the reader in place over a jump of one row", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 251)} />);
    readAt(180);

    jumpTo(null);

    expectDrawn(151, 251);
    expect(placeOf(180)).toBe(0);
  });

  it("does not hold a jump that left its rows alone against later arrivals", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);

    jumpTo(null);
    rerender(<ReplayedPanel events={numberedEvents(1, 351)} />);

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });

  it("measures a jump from the last drawn row, not the last held one", () => {
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);
    rerender(<ReplayedPanel events={numberedEvents(1, 700)} />);
    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);

    // 310 past the last drawn row, so the panel opens at it.
    jumpTo(cursorOn(660));
    expectDrawn(561, 660);
    expect(eventList().scrollTop).toBe(bottomScrollTop());

    // 40 past it, so the reader stays and the rows are added below.
    const scrollTop = eventList().scrollTop;
    jumpTo(null);
    expectDrawn(561, 700);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("keeps the reader when a jump goes 100 rows past the drawn ones", () => {
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(250));
    render(<ReplayedPanel events={numberedEvents(1, 351)} />);
    readAt(180);

    jumpTo(cursorOn(350));

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });

  it("opens at a jump's row 101 past the drawn ones while more are held", () => {
    const { rerender } = render(
      <ReplayedPanel events={numberedEvents(1, 250)} />,
    );
    readAt(180);
    rerender(<ReplayedPanel events={numberedEvents(1, 700)} />);

    jumpTo(cursorOn(451));

    expectDrawn(352, 451);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it("never moves the reader for a jump that brings the panel no other newest row", () => {
    // Two rows of another pair and one far ahead, so that a jump between the
    // two cuts the list anew and still ends it on the same row.
    const elsewhere = (id: number) =>
      event({ id, timestamp: id, senderAgentId: "c", receiverAgentId: "d" });
    const feed = (to: number) => [
      ...numberedEvents(1, to),
      elsewhere(800),
      elsewhere(900),
      ...numberedEvents(1000, 1000),
    ];
    useCommGraphTimelineStore.getState().jumpToCursor("epic-1", cursorOn(800));
    const { rerender } = render(<ReplayedPanel events={feed(250)} />);
    readAt(180);
    rerender(<ReplayedPanel events={feed(700)} />);
    expectDrawn(151, 350);
    const scrollTop = eventList().scrollTop;

    // A later step that is none of this panel's rows.
    jumpTo(cursorOn(900));

    expectDrawn(151, 350);
    expect(eventList().scrollTop).toBe(scrollTop);

    // Nor is the move held against the rows that arrive after it.
    rerender(<ReplayedPanel events={feed(701)} />);

    expectDrawn(151, 350);
    expect(eventList().scrollTop).toBe(scrollTop);
  });

  it("starts again at the newest rows when a replay goes back past them", () => {
    render(<ReplayedPanel events={numberedEvents(1, 250)} />);
    readAt(180);

    jumpTo(cursorOn(120));
    expectDrawn(21, 120);
    expect(eventList().scrollTop).toBe(bottomScrollTop());

    jumpTo(cursorOn(121));
    expectDrawn(21, 121);
  });

  it("fills a step of rows when a replay goes back to just inside them", () => {
    render(<ReplayedPanel events={numberedEvents(1, 250)} />);

    jumpTo(cursorOn(152));

    expectDrawn(53, 152);
  });

  it("draws a late row older than all once every row is drawn", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 150), true));
    scrollList(0);
    expectDrawn(1, 150);

    rerender(longPanel(numberedEvents(0, 150), true));

    expectDrawn(0, 150);
  });

  it("keeps the reader's row when a late row lands above it", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(
      longPanel(
        [
          ...events.slice(0, 180),
          event({ id: 1000, timestamp: 180.5 }),
          ...events.slice(180),
        ],
        true,
      ),
    );

    expect(rowNumbered(1000)).toBeDefined();
    expect(placeOf(200)).toBe(0);
  });

  it("finds the reader's row by measuring a few of many rows", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));
    scrollList(LIST_HEIGHT);
    scrollList(30);
    expectDrawn(1, 250);
    readAt(240);
    // The list is at its bottom, which leaves the row below the top of it.
    const place = placeOf(240);
    const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
    measure.mockClear();

    rerender(longPanel(numberedEvents(1, 251), true));

    const list = eventList();
    const rowsMeasured = measure.mock.contexts.filter(
      (element) => element instanceof Element && element.parentElement === list,
    );
    // Halving 250 rows takes 8, then the reader's row twice. A second pass
    // for the append would double that.
    expect(rowsMeasured.length).toBeGreaterThan(0);
    expect(rowsMeasured.length).toBeLessThanOrEqual(12);
    expect(placeOf(240)).toBe(place);
  });

  /** `numberedEvents(1, 250)` with a long message landing after row 180. */
  function withLateWrappingRow(
    events: ReadonlyArray<CommGraphEvent>,
  ): CommGraphEvent[] {
    const after = events.findIndex((row) => row.id === 180) + 1;
    return [
      ...events.slice(0, after),
      event({ id: 1000, timestamp: 180.5, messageText: WRAPPING_TEXT }),
      ...events.slice(after),
    ];
  }

  it("keeps the reader's row when a row added above grows as its toggle appears", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(longPanel(withLateWrappingRow(events), true));

    expect(rowNumbered(1000).dataset.collapsible).toBe("true");
    expect(placeOf(200)).toBe(0);
  });

  it("does so too when as many rows left above as were added", () => {
    const events = numberedEvents(1, 250);
    const { rerender } = render(longPanel(events, true));
    readAt(200);

    rerender(
      longPanel(
        withLateWrappingRow(events.filter((row) => row.id !== 170)),
        true,
      ),
    );

    expect(rowNumbered(1000).dataset.collapsible).toBe("true");
    expect(placeOf(200)).toBe(0);
  });

  it("keeps the drawn rows while a reconnect catches up", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 250), true));

    rerender(longPanel(numberedEvents(1, 251), false));

    expectDrawn(151, 251);
  });

  it("ends on the newest 100 when rows arrive before the history is in", () => {
    const { rerender } = render(longPanel(numberedEvents(1, 150), false));
    expectDrawn(51, 150);

    rerender(longPanel(numberedEvents(1, 250), false));
    rerender(longPanel(numberedEvents(1, 250), true));

    expectDrawn(151, 250);
  });
});

/**
 * A position asked for counts as a jump at once, and the rows drawn there come
 * later, once the feed holds them.
 */
describe("CommGraphThreadPanel positions still loading", () => {
  beforeEach(layOutList);

  afterEach(() => {
    vi.restoreAllMocks();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  });

  const SHOWN = numberedEvents(1, 250);

  function panel(
    events: ReadonlyArray<CommGraphEvent>,
    held: CommGraphThreadPanelProps["held"],
  ): ReactNode {
    return <LongPanel events={events} initialHistoryCaughtUp held={held} />;
  }

  it("moves nothing until the rows asked for come, then opens at them", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    readAt(180);
    const scrollTop = eventList().scrollTop;

    rerender(panel(SHOWN, HELD_LOADING));
    jumpTo(cursorOn(660));

    expectDrawn(151, 250);
    expect(eventList().scrollTop).toBe(scrollTop);

    rerender(panel(numberedEvents(1, 660), heldAt(cursorOn(660))));

    expectDrawn(561, 660);
    expect(eventList().scrollTop).toBe(bottomScrollTop());
  });

  it.each<{
    readonly way: string;
    /** Where the person stands before the jump, `null` being the end. */
    readonly from: CommGraphTimeCursor | null;
    readonly shown: readonly [number, number];
    readonly readerOn: number;
    readonly asked: CommGraphTimeCursor | null;
    readonly page: readonly [number, number];
  }>([
    {
      way: "on to the end",
      from: cursorOn(250),
      shown: [1, 250],
      readerOn: 180,
      asked: null,
      page: [1001, 1300],
    },
    {
      way: "back",
      from: null,
      shown: [1001, 1300],
      readerOn: 1250,
      asked: cursorOn(250),
      page: [1, 250],
    },
  ])(
    "opens at the newest rows of a page that shares none with the old one, jumping $way",
    ({ from, shown, readerOn, asked, page }) => {
      jumpTo(from);
      const old = numberedEvents(...shown);
      const { rerender } = render(panel(old, heldAt(from)));
      readAt(readerOn);

      rerender(panel(old, HELD_LOADING));
      jumpTo(asked);
      rerender(panel(numberedEvents(...page), heldAt(asked)));

      expectDrawn(page[1] - 99, page[1]);
      expect(eventList().scrollTop).toBe(bottomScrollTop());
    },
  );

  it.each<{
    readonly way: string;
    readonly from: CommGraphTimeCursor | null;
    readonly shown: readonly [number, number];
    readonly readerOn: number;
    readonly asked: CommGraphTimeCursor | null;
    readonly page: readonly [number, number];
  }>([
    {
      way: "on to a later page",
      from: cursorOn(250),
      shown: [1, 250],
      readerOn: 180,
      asked: cursorOn(1300),
      page: [1001, 1300],
    },
    {
      way: "back to an earlier page",
      from: cursorOn(1300),
      shown: [1001, 1300],
      readerOn: 1250,
      asked: cursorOn(250),
      page: [1, 250],
    },
  ])(
    "waits for the rows asked for while the feed still says ready, going $way",
    ({ from, shown, readerOn, asked, page }) => {
      jumpTo(from);
      const old = numberedEvents(...shown);
      const { rerender } = render(panel(old, heldAt(from)));
      readAt(readerOn);
      const drawn = messageRows().map((row) => row.dataset.testid);
      const scrollTop = eventList().scrollTop;

      // The position moves before the feed has heard of it.
      jumpTo(asked);
      rerender(panel(old, heldAt(from)));
      rerender(panel(old, heldFeedOf({ state: "loading", position: from })));

      expect(messageRows().map((row) => row.dataset.testid)).toEqual(drawn);
      expect(eventList().scrollTop).toBe(scrollTop);

      rerender(panel(numberedEvents(...page), heldAt(asked)));

      expectDrawn(page[1] - 99, page[1]);
      expect(eventList().scrollTop).toBe(bottomScrollTop());
    },
  );

  it("does not open for rows that leave while the position loads", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    rerender(panel(numberedEvents(1, 500), HELD));
    expectDrawn(151, 350);

    // The move and the feed's letting go of rows land in one render.
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .jumpToCursor("epic-1", cursorOn(900));
      rerender(panel(numberedEvents(361, 500), HELD_LOADING));
    });

    expectDrawn(361, 460);
  });

  it("is done with a jump that ends on the same rows", () => {
    const { rerender } = render(panel(SHOWN, HELD));
    readAt(180);

    rerender(panel(SHOWN, HELD_LOADING));
    jumpTo(cursorOn(250));
    rerender(panel(SHOWN, heldAt(cursorOn(250))));
    rerender(panel(numberedEvents(1, 351), heldAt(cursorOn(250))));

    expectDrawn(151, 350);
    expect(placeOf(180)).toBe(0);
  });
});

/** The keeper over a list of `rows` plain rows. */
function KeptList(props: { readonly rows: number }) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <CommGraphReaderPlace list={list}>
      <div ref={list}>
        {Array.from({ length: props.rows }, (_unused, index) => (
          <p key={index}>row</p>
        ))}
      </div>
    </CommGraphReaderPlace>
  );
}

describe("CommGraphReaderPlace with no row to keep", () => {
  // jsdom gives every element an empty box, so no row is ever in view.
  it.each([
    ["rows that are all out of view", 3],
    ["an empty list", 0],
  ])("moves nothing over %s", (_case, rows) => {
    const scrolled = vi.spyOn(Element.prototype, "scrollTop", "set");
    const { rerender } = render(<KeptList rows={rows} />);

    rerender(<KeptList rows={rows + 1} />);

    expect(screen.getAllByText("row")).toHaveLength(rows + 1);
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe("the focus as the panel opens", () => {
  /** A tile holding one button, and then the panel beside it. */
  function Tile(props: {
    readonly button: "visible" | "hidden";
    readonly isOpen: boolean;
  }) {
    return (
      <TooltipProvider>
        <div>
          <button type="button" style={{ visibility: props.button }}>
            Opener
          </button>
          {props.isOpen ? (
            <CommGraphThreadPanel
              pair={pairOfAB([event({ id: 1, timestamp: 100 })])}
              endNames={AGENT_NAMES}
              epicId="epic-1"
              agentNames={AGENT_NAMES}
              initialHistoryCaughtUp
              foreignEndOf={FOREIGN_END_OF}
              held={heldFeedOf({})}
              canJump={() => false}
              onJump={() => undefined}
              canJumpToSender={() => false}
              onJumpToSender={() => undefined}
              canJumpToCreated={() => false}
              onJumpToCreated={() => undefined}
              openerOf={openerTo(() => undefined)}
              onClose={() => undefined}
            />
          ) : null}
        </div>
      </TooltipProvider>
    );
  }

  // jsdom leaves the focus on what is hidden, as an engine may.
  it.each([
    { button: "hidden", goesTo: "Close details" },
    { button: "visible", goesTo: "Opener" },
  ] as const)(
    "is on $goesTo where the control in focus is $button",
    ({ button, goesTo }) => {
      const { rerender } = render(<Tile button={button} isOpen={false} />);
      const opener = screen.getByText("Opener");
      opener.focus();
      expect(document.activeElement).toBe(opener);

      rerender(<Tile button={button} isOpen />);

      expect(document.activeElement).toBe(
        goesTo === "Opener"
          ? opener
          : screen.getByRole("button", { name: goesTo }),
      );
    },
  );
});
