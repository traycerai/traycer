/**
 * The peer-task stand-in node: drawn on the canvas for a cross-task message's
 * foreign endpoint (see `commGraphPeerTaskStubs`), and its own rendering as a
 * `CommGraphAgentNodeView` variant.
 *
 * Split from `comm-graph-viewport.test.tsx` because the node-level cases need
 * a different mock set (`@tanstack/react-router`, `@/lib/epic-selectors`,
 * `@/lib/tab-navigation`) than the canvas-level ones need.
 */
const reactFlowMock = vi.hoisted(() => vi.fn((_props: unknown) => null));
const registerFindAdapterMock = vi.hoisted(() =>
  vi.fn<(adapter: TileFindAdapter) => void>(),
);
const navigateMock = vi.hoisted(() => vi.fn());
const navigateToTabIntentMock = vi.hoisted(() => vi.fn());
const openOrFocusEpicIntentMock = vi.hoisted(() =>
  vi.fn((input: { readonly epicId: string; readonly focus: undefined }) => ({
    kind: "open-epic" as const,
    ...input,
  })),
);
const useRegisteredEpicTitleMock = vi.hoisted(() =>
  vi.fn((): string | null => null),
);

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return { ...actual, ReactFlow: reactFlowMock };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: registerFindAdapterMock,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicAgentActivityTiers: () => new Map(),
  useRegisteredEpicTitle: useRegisteredEpicTitleMock,
  useEpicNodeHostId: () => null,
  useEpicNodeOwnerKind: () => null,
  useRegisteredEpicNodeArchived: () => false,
  useRegisteredEpicAgentActivityTiers: () => new Map(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: navigateToTabIntentMock,
  openOrFocusEpicIntent: openOrFocusEpicIntentMock,
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import {
  COMM_GRAPH_AGENT_NODE_TYPE,
  CommGraphAgentNodeView,
  type CommGraphAgentFlowNode,
  type CommGraphPeerTaskNodeData,
} from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import type { CommGraphFlowEdge } from "@/components/epic-canvas/comm-graph/comm-graph-edge";
import {
  commGraphForeignEndAmong,
  commGraphPeerTaskStubs,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { DEFAULT_COMM_GRAPH_VIEW } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TileFindAdapter } from "@/stores/tile-find";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const AGENT: CommGraphAgentNode = {
  id: "agent-1",
  kind: "chat",
  name: "Agent",
  hostId: "host-1",
  parentId: null,
  harnessId: null,
  model: null,
  archived: false,
  archivedAt: null,
  createdAt: 1,
};

const PEER_EPIC_ID = "epic-peer-123456789";
const FOREIGN_SENDER_ID = "foreign-agent-1";

function event(overrides: Partial<CommGraphEvent>): CommGraphEvent {
  return {
    id: 1,
    timestamp: 10,
    hostId: "host-1",
    kind: "a2a_message",
    senderAgentId: AGENT.id,
    receiverAgentId: AGENT.id,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

const CROSS_TASK_EVENT = event({
  id: 1,
  timestamp: 10,
  senderAgentId: FOREIGN_SENDER_ID,
  receiverAgentId: AGENT.id,
  peerEpicId: PEER_EPIC_ID,
});

const SAME_TASK_EVENT = event({
  id: 2,
  timestamp: 20,
  senderAgentId: AGENT.id,
  receiverAgentId: AGENT.id,
  peerEpicId: null,
});

/** The node id the canvas gives the stand-in for the sender above. */
const STAND_IN_ID = commGraphPeerTaskStubs(
  [CROSS_TASK_EVENT],
  new Set([AGENT.id]),
  commGraphForeignEndAmong(new Set([AGENT.id])),
)[0].nodeId;

/** The canvas over `AGENT` alone, with `events` as its whole feed. */
function renderCanvas(events: ReadonlyArray<CommGraphEvent>) {
  return renderCanvasOf([AGENT], events, null);
}

function renderCanvasOf(
  agents: ReadonlyArray<CommGraphAgentNode>,
  events: ReadonlyArray<CommGraphEvent>,
  position: CommGraphTimeCursor | null,
) {
  return render(
    canvasElement(
      agents,
      new Set(agents.map((agent) => agent.id)),
      events,
      position,
    ),
  );
}

function canvasElement(
  agents: ReadonlyArray<CommGraphAgentNode>,
  shownIds: ReadonlySet<string>,
  events: ReadonlyArray<CommGraphEvent>,
  position: CommGraphTimeCursor | null,
) {
  return (
    <WithTestQueryClient>
      <TooltipProvider>
        <CommGraphCanvas
          epicId="epic-1"
          tileInstanceId="comm-graph-instance-1"
          epicAgents={agents}
          agents={agents}
          agentIds={shownIds}
          events={events}
          foreignEndOf={commGraphForeignEndAmong(
            new Set(agents.map((agent) => agent.id)),
          )}
          held={heldFeedOf({})}
          placedEvents={events}
          asOfEvents={events}
          hosts={[]}
          initialHistoryCaughtUp={false}
          playing={false}
          pulse={null}
          pulseKey={null}
          modeToggle={null}
          notice={null}
          position={position}
          view={DEFAULT_COMM_GRAPH_VIEW}
          onCameraChange={vi.fn()}
          canJump={() => false}
          onJump={vi.fn()}
          canJumpToSender={() => false}
          onJumpToSender={vi.fn()}
          canJumpToCreated={() => false}
          onJumpToCreated={vi.fn()}
          openerOf={(agentId) =>
            agents.some((agent) => agent.id === agentId) ? vi.fn() : null
          }
        />
      </TooltipProvider>
    </WithTestQueryClient>
  );
}

interface DrawnFlowProps {
  readonly nodes: ReadonlyArray<CommGraphAgentFlowNode>;
  readonly edges: ReadonlyArray<CommGraphFlowEdge>;
  readonly onNodeClick: (event: null, node: CommGraphAgentFlowNode) => void;
}

function latestReactFlowProps(): DrawnFlowProps {
  const props = reactFlowMock.mock.lastCall?.[0];
  if (typeof props !== "object" || props === null) {
    throw new Error("ReactFlow was not rendered");
  }
  return props as DrawnFlowProps;
}

afterEach(() => {
  cleanup();
  reactFlowMock.mockClear();
  registerFindAdapterMock.mockClear();
  useRegisteredEpicTitleMock.mockReset();
  useRegisteredEpicTitleMock.mockReturnValue(null);
  navigateToTabIntentMock.mockClear();
  openOrFocusEpicIntentMock.mockClear();
  vi.restoreAllMocks();
});

describe("CommGraphCanvas peer-task stand-in", () => {
  it("finds a registered peer by its title and drops the id fallback", async () => {
    const { handle } = newEmptyEpicSession(PEER_EPIC_ID, "host-1");
    try {
      useRegisteredEpicTitleMock.mockReturnValue(
        handle.store.getState().epic.title,
      );
      renderCanvas([CROSS_TASK_EVENT]);
      const adapter = registerFindAdapterMock.mock.lastCall?.[0];
      if (adapter === undefined)
        throw new Error("Find adapter was not registered");
      await act(() =>
        adapter.search({ requestId: 1, query: "Epic test", matchCase: false }),
      );
      expect(adapter.getSnapshot().activeUnitId).toBe(STAND_IN_ID);
      await act(() =>
        adapter.search({ requestId: 2, query: "epic-pee", matchCase: false }),
      );
      expect(adapter.getSnapshot().total).toBe(0);
    } finally {
      getOpenEpicRegistry().releaseMounted(PEER_EPIC_ID);
    }
  });

  it("draws a stand-in node and an edge for a cross-task row's foreign endpoint", () => {
    renderCanvas([CROSS_TASK_EVENT, SAME_TASK_EVENT]);

    const { nodes, edges } = latestReactFlowProps();
    const stub = nodes.find((node) => node.id === STAND_IN_ID);
    if (stub === undefined) {
      throw new Error("Expected a peer-task stand-in node");
    }
    expect(stub.data).toEqual(
      expect.objectContaining({
        variant: "peer-task",
        peerEpicId: PEER_EPIC_ID,
        name: "Task epic-pee",
      }),
    );

    const stubEdge = edges.find(
      (edge) =>
        new Set([edge.source, edge.target]).size === 2 &&
        [edge.source, edge.target].includes(STAND_IN_ID) &&
        [edge.source, edge.target].includes("agent:agent-1"),
    );
    expect(stubEdge).toBeDefined();
  });

  it("draws no stand-in beside an agent with a place until it is shown", () => {
    const events = [CROSS_TASK_EVENT];
    const view = render(canvasElement([AGENT], new Set(), events, null));
    const drawn = () => latestReactFlowProps().nodes.map((node) => node.id);
    expect(drawn()).toEqual([]);

    view.rerender(canvasElement([AGENT], new Set([AGENT.id]), events, null));

    expect(drawn()).toEqual(["agent:agent-1", STAND_IN_ID]);
  });
});

/** One agent id, held by a different agent in each of two other tasks. */
const FROM_B = event({
  id: 3,
  timestamp: 30,
  senderAgentId: "x",
  peerEpicId: "B",
});
const FROM_C = event({
  id: 4,
  timestamp: 40,
  senderAgentId: "x",
  peerEpicId: "C",
});

/** The stand-in node of `peerEpicId`, as the canvas last drew it. */
function standInData(peerEpicId: string): CommGraphPeerTaskNodeData {
  for (const node of latestReactFlowProps().nodes) {
    if (node.data.variant !== "peer-task") continue;
    if (node.data.peerEpicId === peerEpicId) return node.data;
  }
  throw new Error(`Expected a stand-in for task ${peerEpicId}`);
}

function rowIds(): ReadonlyArray<string | undefined> {
  return screen
    .getAllByTestId(/^comm-graph-detail-row-host-1-\d+$/)
    .map((row) => row.dataset.testid);
}

describe("CommGraphCanvas with one agent id in two other tasks", () => {
  it("draws a node for each, opening its own task", () => {
    renderCanvas([FROM_B, FROM_C]);
    const standIns = [standInData("B"), standInData("C")];
    expect(standIns[0].nodeId).not.toBe(standIns[1].nodeId);
    cleanup();

    for (const data of standIns) {
      render(
        <ReactFlowProvider>
          <CommGraphAgentNodeView {...nodeProps(data)} />
        </ReactFlowProvider>,
      );
      fireEvent.click(
        screen.getByTestId(`comm-graph-peer-task-node-${data.nodeId}`),
      );
      expect(openOrFocusEpicIntentMock).toHaveBeenLastCalledWith({
        epicId: data.peerEpicId,
        focus: undefined,
      });
      cleanup();
    }
  });

  it.each([
    ["B", FROM_B],
    ["C", FROM_C],
  ])("lists task %s's rows alone on its edge", (peerEpicId, row) => {
    renderCanvas([FROM_B, FROM_C]);
    const { nodeId } = standInData(peerEpicId);
    const edge = latestReactFlowProps().edges.find((candidate) =>
      [candidate.source, candidate.target].includes(nodeId),
    );
    const data = edge?.data;
    if (data === undefined) throw new Error("Expected an edge");

    act(() => data.onSelect(data.edgeId));

    expect(rowIds()).toEqual([`comm-graph-detail-row-host-1-${row.id}`]);
  });

  it("names each row's task in the agent panel, as text and not a link", () => {
    renderCanvas([FROM_B, FROM_C]);
    const agent = latestReactFlowProps().nodes.find(
      (node) => node.id === "agent:agent-1",
    );
    if (agent?.data.variant !== "agent") throw new Error("Expected the agent");
    const data = agent.data;

    act(() => data.onSelect(AGENT.id));

    for (const [row, label] of [
      [FROM_B, "Task B"],
      [FROM_C, "Task C"],
    ] as const) {
      const testId = `comm-graph-detail-row-host-1-${row.id}`;
      const sender = within(screen.getByTestId(testId)).getByText(label);
      expect(sender.closest("button")).toBeNull();
      const endpoint = `comm-graph-detail-host-1-${row.id}`;
      expect(screen.queryByTestId(`${endpoint}-sender`)).toBeNull();
      // The local end is a link, so the row does offer them.
      expect(screen.getByTestId(`${endpoint}-receiver`)).toBeDefined();
    }
  });
});

/** A local agent whose id reads as the node id of task B's `x`. */
const LOOKALIKE_AGENTS: ReadonlyArray<CommGraphAgentNode> = [
  { ...AGENT, id: "a", name: "Alpha" },
  { ...AGENT, id: "peer:1:B:x", name: "Lookalike", createdAt: 2 },
];
const FROM_LOOKALIKE = event({
  id: 5,
  timestamp: 50,
  senderAgentId: "peer:1:B:x",
  receiverAgentId: "a",
});
const FROM_B_TO_ALPHA = event({
  id: 6,
  timestamp: 60,
  senderAgentId: "x",
  receiverAgentId: "a",
  peerEpicId: "B",
});

describe("CommGraphCanvas with a local agent's id spelled like a stand-in's", () => {
  function renderLookalikes(): void {
    renderCanvasOf(LOOKALIKE_AGENTS, [FROM_LOOKALIKE, FROM_B_TO_ALPHA], null);
  }

  function drawnNode(id: string): CommGraphAgentFlowNode {
    const node = latestReactFlowProps().nodes.find(
      (candidate) => candidate.id === id,
    );
    if (node === undefined) throw new Error(`Expected node ${id}`);
    return node;
  }

  it("draws three nodes, the local one under its own name", () => {
    renderLookalikes();

    expect(
      latestReactFlowProps().nodes.map((node) => [node.id, node.data.name]),
    ).toEqual([
      ["agent:a", "Alpha"],
      ["agent:peer:1:B:x", "Lookalike"],
      ["peer:1:B:x", "Task B"],
    ]);
  });

  it("opens the local agent's own panel when its node is clicked", () => {
    renderLookalikes();

    act(() =>
      latestReactFlowProps().onNodeClick(null, drawnNode("agent:peer:1:B:x")),
    );

    const panel = screen.getByTestId("comm-graph-agent-panel");
    expect(within(panel).getAllByText("Lookalike")).not.toHaveLength(0);
    expect(rowIds()).toEqual(["comm-graph-detail-row-host-1-5"]);
  });

  it.each([
    ["agent:peer:1:B:x", "Alpha", "Lookalike", 5],
    ["peer:1:B:x", "Alpha", "Task B", 6],
  ])(
    "names the edge to %s by its two ends and lists its own message",
    (otherNodeId, first, second, rowId) => {
      renderLookalikes();
      const edge = latestReactFlowProps().edges.find((candidate) =>
        [candidate.source, candidate.target].includes(otherNodeId),
      );
      const data = edge?.data;
      if (data === undefined) throw new Error("Expected an edge");
      expect(edge?.ariaLabel).toBe(
        `Open messages between ${first} and ${second}`,
      );

      act(() => data.onSelect(data.edgeId));

      expect(
        screen.getByTestId("comm-graph-thread-panel").textContent,
      ).toContain(`${first} ⇄ ${second}`);
      expect(rowIds()).toEqual([`comm-graph-detail-row-host-1-${rowId}`]);
      expect(
        screen.getByTestId(`comm-graph-detail-host-1-${rowId}-receiver`)
          .textContent,
      ).toBe("Alpha");
    },
  );

  it("names the other task by its task and the local agent by name, as a link", () => {
    renderLookalikes();
    act(() => latestReactFlowProps().onNodeClick(null, drawnNode("agent:a")));

    const sender = within(
      screen.getByTestId("comm-graph-detail-row-host-1-6"),
    ).getByText("Task B");
    expect(sender.closest("button")).toBeNull();
    expect(
      screen.queryByTestId("comm-graph-detail-host-1-6-sender"),
    ).toBeNull();
    expect(
      screen.getByTestId("comm-graph-detail-host-1-5-sender").textContent,
    ).toBe("Lookalike");
  });
});

function nodeProps(
  data: CommGraphAgentFlowNode["data"],
): NodeProps<CommGraphAgentFlowNode> {
  return {
    id: "node",
    data,
    type: COMM_GRAPH_AGENT_NODE_TYPE,
    dragging: false,
    zIndex: 0,
    selectable: false,
    deletable: false,
    selected: false,
    draggable: false,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
}

const PEER_TASK_DATA: CommGraphPeerTaskNodeData = {
  variant: "peer-task",
  nodeId: STAND_IN_ID,
  peerEpicId: PEER_EPIC_ID,
  name: "Task epic-pee",
  searchMatched: false,
  searchHighlightNonce: 0,
  pulsing: false,
};

function renderPeerTaskNode() {
  return render(
    <ReactFlowProvider>
      <CommGraphAgentNodeView {...nodeProps(PEER_TASK_DATA)} />
    </ReactFlowProvider>,
  );
}

describe("CommGraphCanvas with an archived agent", () => {
  const ARCHIVED_AT = 500;
  const ARCHIVED_AGENT: CommGraphAgentNode = {
    ...AGENT,
    archived: true,
    archivedAt: ARCHIVED_AT,
  };

  it.each([
    { where: "held before it was archived", ms: 400, archived: "false" },
    { where: "held after it was archived", ms: 600, archived: "true" },
    { where: "live", ms: null, archived: "true" },
  ])("marks its node $archived for Archived, $where", ({ ms, archived }) => {
    renderCanvasOf(
      [ARCHIVED_AGENT],
      [],
      ms === null ? null : { timestamp: ms, hostId: "host-1", id: 1 },
    );
    const node = latestReactFlowProps().nodes[0];
    cleanup();

    render(
      <WithTestQueryClient>
        <ReactFlowProvider>
          <CommGraphAgentNodeView {...nodeProps(node.data)} />
        </ReactFlowProvider>
      </WithTestQueryClient>,
    );

    expect(
      screen
        .getByTestId(`comm-graph-node-${AGENT.id}`)
        .getAttribute("data-archived"),
    ).toBe(archived);
  });
});

describe("CommGraphAgentNodeView peer-task variant", () => {
  it("shows the registered task's title when this client knows it", () => {
    useRegisteredEpicTitleMock.mockReturnValue("Reviewer Task");
    renderPeerTaskNode();

    expect(screen.getByText("Reviewer Task")).toBeDefined();
    expect(screen.queryByText("Task epic-pee")).toBeNull();
  });

  it("falls back to the id-prefix label when the task title is not known here", () => {
    useRegisteredEpicTitleMock.mockReturnValue(null);
    renderPeerTaskNode();

    expect(screen.getByText("Task epic-pee")).toBeDefined();
  });

  it("opens the peer task on click", () => {
    useRegisteredEpicTitleMock.mockReturnValue(null);
    renderPeerTaskNode();

    fireEvent.click(
      screen.getByTestId(`comm-graph-peer-task-node-${STAND_IN_ID}`),
    );

    expect(openOrFocusEpicIntentMock).toHaveBeenCalledWith({
      epicId: PEER_EPIC_ID,
      focus: undefined,
    });
    expect(navigateToTabIntentMock).toHaveBeenCalledWith(
      navigateMock,
      openOrFocusEpicIntentMock.mock.results[0]?.value,
      undefined,
    );
  });
});
