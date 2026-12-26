const reactFlowMock = vi.hoisted(() => vi.fn((_props: unknown) => null));
const registerFindAdapterMock = vi.hoisted(() =>
  vi.fn<(adapter: TileFindAdapter) => void>(),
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

vi.mock("@/lib/epic-selectors", () => ({
  useEpicAgentActivityTiers: () => new Map(),
  useEpicNodeHostId: () => null,
  useEpicNodeOwnerKind: () => null,
  useRegisteredEpicNodeArchived: () => false,
  useRegisteredEpicAgentActivityTiers: () => new Map(),
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  screen,
} from "@testing-library/react";
import dagre from "@dagrejs/dagre";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type {
  ReactFlowInstance,
  ReactFlowProps,
  Viewport,
} from "@xyflow/react";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import { commGraphEdgeInteraction } from "@/components/epic-canvas/comm-graph/comm-graph-edge-interaction";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import type { CommGraphAgentFlowNode } from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import type { CommGraphFlowEdge } from "@/components/epic-canvas/comm-graph/comm-graph-edge";
import {
  COMM_GRAPH_NODE_HEIGHT,
  COMM_GRAPH_NODE_WIDTH,
} from "@/lib/comm-graph/comm-graph-layout";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPeerTaskFallbackLabel,
  commGraphPeerTaskStubs,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphPulse } from "@/lib/comm-graph/comm-graph-timeline";
import type { TileFindAdapter } from "@/stores/tile-find";
import { DEFAULT_COMM_GRAPH_VIEW } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";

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

/**
 * This suite drives the NODE-GRAPH rendering, so it names that mode
 * explicitly - the schema default is the office floor, which renders no React
 * Flow at all.
 */
const GRAPH_DEFAULT_VIEW: CommGraphTileViewState = {
  ...DEFAULT_COMM_GRAPH_VIEW,
  mode: "graph",
};

interface RenderCanvasOptions {
  readonly playing: boolean;
  readonly pulse: CommGraphPulse | null;
}

const STATIC_CANVAS: RenderCanvasOptions = { playing: false, pulse: null };

/** What the canvas draws from: the agents and the rows behind them. */
interface CanvasGraph {
  /** Every agent of the task, with a place or not. */
  readonly epicAgents: ReadonlyArray<CommGraphAgentNode>;
  readonly agents: ReadonlyArray<CommGraphAgentNode>;
  readonly agentIds: ReadonlySet<string>;
  /** Rows up to the cursor. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** Rows just ahead of the cursor too. */
  readonly placedEvents: ReadonlyArray<CommGraphEvent>;
  /** Every held row up to the cursor, older than the drawn ones too. */
  readonly asOfEvents: ReadonlyArray<CommGraphEvent>;
}

const LONE_AGENT_GRAPH: CanvasGraph = {
  epicAgents: [AGENT],
  agents: [AGENT],
  agentIds: new Set([AGENT.id]),
  events: [],
  placedEvents: [],
  asOfEvents: [],
};

function canvas(view: CommGraphTileViewState, options: RenderCanvasOptions) {
  return graphCanvas(view, options, LONE_AGENT_GRAPH);
}

function graphCanvas(
  view: CommGraphTileViewState,
  options: RenderCanvasOptions,
  graph: CanvasGraph,
) {
  return (
    <CommGraphCanvas
      epicId="epic-1"
      tileInstanceId="comm-graph-instance-1"
      epicAgents={graph.epicAgents}
      agents={graph.agents}
      agentIds={graph.agentIds}
      events={graph.events}
      foreignEndOf={commGraphForeignEndAmong(
        new Set(graph.epicAgents.map((agent) => agent.id)),
      )}
      held={heldFeedOf({})}
      placedEvents={graph.placedEvents}
      asOfEvents={graph.asOfEvents}
      hosts={[]}
      initialHistoryCaughtUp={false}
      playing={options.playing}
      pulse={options.pulse}
      pulseKey={null}
      modeToggle={null}
      notice={null}
      position={null}
      view={view}
      onCameraChange={vi.fn()}
      canOpenAgentForEvent={() => true}
      canJump={() => false}
      onJump={vi.fn()}
      canJumpToSender={() => false}
      onJumpToSender={vi.fn()}
      canJumpToCreated={() => false}
      onJumpToCreated={vi.fn()}
      onOpenAgent={vi.fn()}
    />
  );
}

function renderCanvas(
  view: CommGraphTileViewState,
  options: RenderCanvasOptions,
) {
  return render(canvas(view, options));
}

function latestReactFlowProps(): ReactFlowProps<
  CommGraphAgentFlowNode,
  CommGraphFlowEdge
> {
  const props = reactFlowMock.mock.lastCall?.[0];
  if (typeof props !== "object" || props === null) {
    throw new Error("ReactFlow was not rendered");
  }
  return props;
}

function firstFlowNode(): CommGraphAgentFlowNode {
  const nodes = latestReactFlowProps().nodes;
  if (nodes === undefined || nodes.length === 0) {
    throw new Error("Expected at least one comm-graph node");
  }
  return nodes[0];
}

type FlowSetCenter = ReactFlowInstance<
  CommGraphAgentFlowNode,
  CommGraphFlowEdge
>["setCenter"];
type FlowFitView = ReactFlowInstance<
  CommGraphAgentFlowNode,
  CommGraphFlowEdge
>["fitView"];

function latestFindAdapter(): TileFindAdapter {
  const adapter = registerFindAdapterMock.mock.lastCall?.[0];
  if (adapter === undefined) throw new Error("Find adapter was not registered");
  return adapter;
}

function createFlowInstanceStub(
  viewport: Viewport,
  setCenter: Mock<FlowSetCenter>,
): ReactFlowInstance<CommGraphAgentFlowNode, CommGraphFlowEdge> {
  const noop = vi.fn();
  const noopArray = vi.fn((): CommGraphAgentFlowNode[] => []);
  const noopEdges = vi.fn((): CommGraphFlowEdge[] => []);
  return {
    getViewport: vi.fn(() => viewport),
    setCenter,
    getNodes: noopArray,
    setNodes: noop,
    addNodes: noop,
    getNode: vi.fn(() => undefined),
    getInternalNode: vi.fn(() => undefined),
    getEdges: noopEdges,
    setEdges: noop,
    addEdges: noop,
    getEdge: vi.fn(() => undefined),
    toObject: vi.fn(() => ({ nodes: [], edges: [], viewport })),
    deleteElements: vi.fn(() =>
      Promise.resolve({ deletedNodes: [], deletedEdges: [] }),
    ),
    getIntersectingNodes: noopArray,
    isNodeIntersecting: vi.fn(() => false),
    updateNode: noop,
    updateNodeData: noop,
    updateEdge: noop,
    updateEdgeData: noop,
    getNodesBounds: vi.fn(() => ({ x: 0, y: 0, width: 0, height: 0 })),
    // oxlint-disable-next-line typescript/no-deprecated -- ReactFlowInstance still requires this legacy member in @xyflow/react 12.
    getHandleConnections: vi.fn(() => []),
    getNodeConnections: vi.fn(() => []),
    fitView: vi.fn(() => Promise.resolve(false)),
    zoomIn: vi.fn(() => Promise.resolve(true)),
    zoomOut: vi.fn(() => Promise.resolve(true)),
    zoomTo: vi.fn(() => Promise.resolve(true)),
    getZoom: vi.fn(() => viewport.zoom),
    setViewport: vi.fn(() => Promise.resolve(true)),
    fitBounds: vi.fn(() => Promise.resolve(true)),
    screenToFlowPosition: vi.fn(() => ({ x: 0, y: 0 })),
    flowToScreenPosition: vi.fn(() => ({ x: 0, y: 0 })),
    viewportInitialized: true,
  };
}

function installFlowInstance(viewport: Viewport): {
  readonly setCenter: Mock<FlowSetCenter>;
  readonly fitView: Mock<FlowFitView>;
} {
  const setCenter = vi.fn<FlowSetCenter>(() => Promise.resolve(true));
  const instance = createFlowInstanceStub(viewport, setCenter);
  act(() => {
    latestReactFlowProps().onInit?.(instance);
  });
  return { setCenter, fitView: instance.fitView as Mock<FlowFitView> };
}

function setCanvasSize(element: HTMLElement): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 600, height: 400 }),
  );
}

function playbackPulse(): CommGraphPulse {
  return {
    kind: "agent",
    agentId: AGENT.id,
    senderAgentId: AGENT.id,
    senderNodeId: "agent:agent-1",
  };
}

function receiverOnlyPulse(senderAgentId: string): CommGraphPulse {
  return {
    kind: "agent",
    agentId: AGENT.id,
    senderAgentId,
    senderNodeId: `agent:${senderAgentId}`,
  };
}

afterEach(() => {
  cleanup();
  reactFlowMock.mockClear();
  registerFindAdapterMock.mockClear();
  vi.restoreAllMocks();
});

describe("CommGraphCanvas viewport", () => {
  it("fits every node on first open and permits a full-graph overview", () => {
    // `GRAPH_DEFAULT_VIEW` differs from the schema default in `mode` alone, so
    // this also pins that a mode toggle is not a framing gesture: counting it
    // would open a never-panned graph at (0, 0) zoom 1 instead of fitting.
    renderCanvas(GRAPH_DEFAULT_VIEW, STATIC_CANVAS);

    expect(reactFlowMock.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        // React Flow gets the three viewport fields, never the tile's `mode`.
        defaultViewport: { x: 0, y: 0, zoom: 1 },
        fitView: true,
        minZoom: 0.1,
      }),
    );
  });

  it("restores a user-positioned viewport instead of fitting it again", () => {
    const persistedView: CommGraphTileViewState = {
      ...GRAPH_DEFAULT_VIEW,
      x: 120,
      y: -80,
      zoom: 0.75,
    };
    renderCanvas(persistedView, STATIC_CANVAS);

    expect(reactFlowMock.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        defaultViewport: { x: 120, y: -80, zoom: 0.75 },
        fitView: false,
        minZoom: 0.1,
      }),
    );
  });

  it("frames a name match without zooming in and marks its node", async () => {
    renderCanvas(GRAPH_DEFAULT_VIEW, STATIC_CANVAS);
    const match = firstFlowNode();
    const { fitView } = installFlowInstance({ x: 20, y: 30, zoom: 0.6 });

    act(() => {
      void latestFindAdapter().search({
        requestId: 9,
        query: "agent",
        matchCase: false,
      });
    });

    await waitFor(() => {
      expect(fitView).toHaveBeenCalledWith({
        nodes: [match],
        padding: 0.35,
        duration: 200,
        minZoom: 0.1,
        maxZoom: 0.6,
      });
      expect(firstFlowNode().data).toEqual(
        expect.objectContaining({
          searchMatched: true,
          searchHighlightNonce: 9,
        }),
      );
    });
  });

  it("centers an offscreen playback sender without changing zoom", async () => {
    const result = renderCanvas(GRAPH_DEFAULT_VIEW, {
      playing: true,
      pulse: playbackPulse(),
    });
    setCanvasSize(result.getByTestId("comm-graph-canvas"));
    const sender = firstFlowNode();
    const { setCenter } = installFlowInstance({
      x: -10_000,
      y: -10_000,
      zoom: 0.75,
    });

    await waitFor(() => {
      expect(setCenter).toHaveBeenCalledWith(
        sender.position.x + COMM_GRAPH_NODE_WIDTH / 2,
        sender.position.y + COMM_GRAPH_NODE_HEIGHT / 2,
        { zoom: 0.75, duration: 250 },
      );
    });
  });

  it("does not pan to the receiver when the sender is not rendered", () => {
    const result = renderCanvas(GRAPH_DEFAULT_VIEW, {
      playing: true,
      pulse: receiverOnlyPulse("offscreen-sender"),
    });
    setCanvasSize(result.getByTestId("comm-graph-canvas"));
    const { setCenter } = installFlowInstance({
      x: -10_000,
      y: -10_000,
      zoom: 0.5,
    });

    expect(setCenter).not.toHaveBeenCalled();
  });

  it("does not move when the playback sender already intersects the viewport", () => {
    const result = renderCanvas(GRAPH_DEFAULT_VIEW, {
      playing: true,
      pulse: playbackPulse(),
    });
    setCanvasSize(result.getByTestId("comm-graph-canvas"));
    const sender = firstFlowNode();
    const { setCenter } = installFlowInstance({
      x: 100 - sender.position.x,
      y: 100 - sender.position.y,
      zoom: 1,
    });

    expect(setCenter).not.toHaveBeenCalled();
  });

  it("stops following after manual interaction and re-arms on the next Play", async () => {
    const firstPulse = playbackPulse();
    const result = renderCanvas(GRAPH_DEFAULT_VIEW, {
      playing: true,
      pulse: firstPulse,
    });
    const canvasElement = result.getByTestId("comm-graph-canvas");
    setCanvasSize(canvasElement);
    const { setCenter } = installFlowInstance({
      x: -10_000,
      y: -10_000,
      zoom: 0.5,
    });
    await waitFor(() => {
      expect(setCenter).toHaveBeenCalledTimes(1);
    });
    setCenter.mockClear();

    fireEvent.pointerDown(canvasElement);
    result.rerender(
      canvas(GRAPH_DEFAULT_VIEW, {
        playing: true,
        pulse: playbackPulse(),
      }),
    );
    expect(setCenter).not.toHaveBeenCalled();

    result.rerender(
      canvas(GRAPH_DEFAULT_VIEW, { playing: false, pulse: null }),
    );
    result.rerender(
      canvas(GRAPH_DEFAULT_VIEW, {
        playing: true,
        pulse: playbackPulse(),
      }),
    );
    await waitFor(() => {
      expect(setCenter).toHaveBeenCalledTimes(1);
    });
  });
});

const STEP_AGENTS: ReadonlyArray<CommGraphAgentNode> = ["a", "b", "c", "d"].map(
  (id, index) => ({ ...AGENT, id, name: id, createdAt: index + 1 }),
);

function message(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
): CommGraphEvent {
  return {
    id,
    timestamp: id * 10,
    hostId: "host-1",
    kind: "a2a_message",
    senderAgentId,
    receiverAgentId,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };
}

const FOREIGN_AGENT_ID = "foreign-agent";

const CROSS_TASK_MESSAGE: CommGraphEvent = {
  ...message(9, FOREIGN_AGENT_ID, "a"),
  peerEpicId: "epic-peer",
};

const FOREIGN_NODE_ID = commGraphPeerTaskStubs(
  [CROSS_TASK_MESSAGE],
  new Set(["a"]),
  commGraphForeignEndAmong(new Set(["a"])),
)[0].nodeId;

/** The graph with the cursor after `events` and `placedEvents` in reach. */
function stepGraph(
  events: ReadonlyArray<CommGraphEvent>,
  placedEvents: ReadonlyArray<CommGraphEvent>,
): CanvasGraph {
  return {
    epicAgents: STEP_AGENTS,
    agents: STEP_AGENTS,
    agentIds: new Set(STEP_AGENTS.map((agent) => agent.id)),
    events,
    placedEvents,
    asOfEvents: events,
  };
}

function stepCanvas(
  graph: CanvasGraph,
  pulse: CommGraphPulse | null,
): ReactElement {
  return graphCanvas(GRAPH_DEFAULT_VIEW, { playing: false, pulse }, graph);
}

function edgePulse(fromAgentId: string, toAgentId: string): CommGraphPulse {
  return {
    kind: "edge",
    edgeId: commGraphPairId(fromAgentId, toAgentId),
    pulseKind: "request",
    fromAgentId,
    toAgentId,
  };
}

function drawnNodes(): ReadonlyMap<string, CommGraphAgentFlowNode> {
  return new Map(
    (latestReactFlowProps().nodes ?? []).map((node) => [node.id, node]),
  );
}

function drawnEdges(): ReadonlyMap<string, CommGraphFlowEdge> {
  return new Map(
    (latestReactFlowProps().edges ?? []).map((edge) => [edge.id, edge]),
  );
}

function positionsOf(ids: Iterable<string>) {
  const nodes = drawnNodes();
  return Array.from(ids, (id) => [id, nodes.get(id)?.position]);
}

describe("CommGraphCanvas playback steps", () => {
  it("moves no drawn node when a step reveals a pair and a stand-in", () => {
    const early = [message(1, "a", "b")];
    const all = [...early, message(2, "a", "c"), CROSS_TASK_MESSAGE];
    const result = render(stepCanvas(stepGraph(early, all), null));
    const drawn = Array.from(drawnNodes().keys());
    const before = positionsOf(drawn);

    result.rerender(stepCanvas(stepGraph(all, all), null));

    expect(drawnNodes().has(FOREIGN_NODE_ID)).toBe(true);
    expect(positionsOf(drawn)).toEqual(before);

    // The premise: a layout of the early rows alone places these elsewhere.
    result.unmount();
    render(stepCanvas(stepGraph(early, early), null));
    expect(positionsOf(drawn)).not.toEqual(before);
  });

  it("replaces only the two edges the pulse moves between", () => {
    const events = [
      message(1, "a", "b"),
      message(2, "b", "c"),
      message(3, "c", "d"),
    ];
    const result = render(
      stepCanvas(stepGraph(events, events), edgePulse("a", "b")),
    );
    const nodesBefore = drawnNodes();
    const edgesBefore = drawnEdges();

    // A step hands the canvas new containers, not only a new pulse.
    result.rerender(
      stepCanvas(stepGraph([...events], events), edgePulse("b", "c")),
    );

    const edgesAfter = drawnEdges();
    for (const id of [
      commGraphPairId("agent:a", "agent:b"),
      commGraphPairId("agent:b", "agent:c"),
    ]) {
      expect(edgesAfter.get(id)).toBeDefined();
      expect(edgesAfter.get(id)).not.toBe(edgesBefore.get(id));
    }
    const untouched = commGraphPairId("agent:c", "agent:d");
    expect(edgesBefore.get(untouched)).toBeDefined();
    expect(edgesAfter.get(untouched)).toBe(edgesBefore.get(untouched));
    expect(drawnNodes().size).toBe(STEP_AGENTS.length);
    for (const [id, node] of drawnNodes()) {
      expect(node).toBe(nodesBefore.get(id));
    }
  });

  it("lays out again for a new pair, not for one more message", () => {
    const layout = vi.spyOn(dagre, "layout");
    const held = [message(1, "a", "b")];
    const result = render(stepCanvas(stepGraph(held, held), null));
    expect(layout).toHaveBeenCalled();
    layout.mockClear();

    const oneMore = [...held, message(2, "b", "a")];
    result.rerender(stepCanvas(stepGraph(oneMore, oneMore), null));
    expect(layout).not.toHaveBeenCalled();

    const newPair = [...oneMore, message(3, "a", "c")];
    result.rerender(stepCanvas(stepGraph(newPair, newPair), null));
    expect(layout).toHaveBeenCalledTimes(1);
  });

  it("pans to a stand-in that sends, and lights up the receiver", async () => {
    const events = [CROSS_TASK_MESSAGE];
    const result = render(
      graphCanvas(
        GRAPH_DEFAULT_VIEW,
        {
          playing: true,
          pulse: {
            kind: "agent",
            agentId: "a",
            senderAgentId: FOREIGN_AGENT_ID,
            senderNodeId: FOREIGN_NODE_ID,
          },
        },
        stepGraph(events, events),
      ),
    );
    setCanvasSize(result.getByTestId("comm-graph-canvas"));
    const standIn = drawnNodes().get(FOREIGN_NODE_ID);
    if (standIn === undefined) throw new Error("Expected the stand-in");
    expect(drawnNodes().get("agent:a")?.data.pulsing).toBe(true);
    expect(drawnNodes().get("agent:b")?.data.pulsing).toBe(false);

    const { setCenter } = installFlowInstance({
      x: -10_000,
      y: -10_000,
      zoom: 0.75,
    });

    await waitFor(() => {
      expect(setCenter).toHaveBeenCalledWith(
        standIn.position.x + COMM_GRAPH_NODE_WIDTH / 2,
        standIn.position.y + COMM_GRAPH_NODE_HEIGHT / 2,
        { zoom: 0.75, duration: 250 },
      );
    });
  });

  it("draws a stand-in only from its first message as of the cursor", () => {
    const early = [message(1, "a", "b")];
    const all = [...early, CROSS_TASK_MESSAGE];
    const result = render(stepCanvas(stepGraph(early, all), null));
    expect(drawnNodes().has(FOREIGN_NODE_ID)).toBe(false);

    result.rerender(stepCanvas(stepGraph(all, all), null));
    expect(drawnNodes().has(FOREIGN_NODE_ID)).toBe(true);
  });

  it("keeps the layout and every node when a stand-in's first row is evicted", () => {
    const later = { ...CROSS_TASK_MESSAGE, id: 10, timestamp: 100 };
    const held = [message(1, "a", "b"), CROSS_TASK_MESSAGE, later];
    const layout = vi.spyOn(dagre, "layout");
    const result = render(stepCanvas(stepGraph(held, held), null));
    const nodesBefore = drawnNodes();
    expect(nodesBefore.has(FOREIGN_NODE_ID)).toBe(true);
    layout.mockClear();

    const left = [held[0], later];
    result.rerender(stepCanvas(stepGraph(left, left), null));

    expect(layout).not.toHaveBeenCalled();
    expect(drawnNodes().size).toBe(nodesBefore.size);
    for (const [id, node] of drawnNodes()) {
      expect(node).toBe(nodesBefore.get(id));
    }
  });

  it("replaces only the object of the node a step changes", () => {
    const events = [message(1, "a", "b")];
    const graph = stepGraph(events, events);
    const result = render(stepCanvas(graph, null));
    const nodesBefore = drawnNodes();

    result.rerender(
      stepCanvas(
        {
          ...graph,
          agents: STEP_AGENTS.map((agent) =>
            agent.id === "c" ? { ...agent, name: "Renamed" } : agent,
          ),
        },
        null,
      ),
    );

    expect(drawnNodes().get("agent:c")?.data.name).toBe("Renamed");
    for (const [id, node] of drawnNodes()) {
      if (id === "agent:c") expect(node).not.toBe(nodesBefore.get(id));
      else expect(node).toBe(nodesBefore.get(id));
    }
  });

  it("closes an agent's panel behind its creation, and reopens it past it", () => {
    const graph = stepGraph([], []);
    const drawCanvas = (agentIds: ReadonlySet<string>) => (
      <WithTestQueryClient>
        <TooltipProvider>
          {stepCanvas({ ...graph, agentIds }, null)}
        </TooltipProvider>
      </WithTestQueryClient>
    );
    const result = render(drawCanvas(graph.agentIds));
    const data = drawnNodes().get("agent:d")?.data;
    if (data?.variant !== "agent") throw new Error("Expected the agent");
    act(() => data.onSelect("d"));
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();

    result.rerender(drawCanvas(new Set(["a", "b", "c"])));
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();

    result.rerender(drawCanvas(graph.agentIds));
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
  });
});

/** `stepGraph` without the agent `id` and the rows that name it. */
function stepGraphWithout(
  id: string,
  events: ReadonlyArray<CommGraphEvent>,
): CanvasGraph {
  const left = events.filter(
    (event) => event.senderAgentId !== id && event.receiverAgentId !== id,
  );
  const agents = STEP_AGENTS.filter((agent) => agent.id !== id);
  return {
    ...stepGraph(left, left),
    agents,
    agentIds: new Set(agents.map((agent) => agent.id)),
  };
}

describe("CommGraphCanvas places", () => {
  const events = [
    message(1, "a", "b"),
    message(2, "b", "c"),
    message(3, "c", "d"),
  ];
  const ALL_IDS = ["agent:a", "agent:b", "agent:c", "agent:d"];
  const STAYING_IDS = ["agent:a", "agent:b", "agent:c"];

  it("moves nobody when an agent leaves, and gives it its place back", () => {
    const layout = vi.spyOn(dagre, "layout");
    const result = render(stepCanvas(stepGraph(events, events), null));
    const before = positionsOf(ALL_IDS);
    const staying = positionsOf(STAYING_IDS);
    layout.mockClear();

    result.rerender(stepCanvas(stepGraphWithout("d", events), null));
    expect(Array.from(drawnNodes().keys())).toEqual(STAYING_IDS);
    expect(positionsOf(STAYING_IDS)).toEqual(staying);

    result.rerender(stepCanvas(stepGraph(events, events), null));
    expect(positionsOf(ALL_IDS)).toEqual(before);
    expect(layout).not.toHaveBeenCalled();
  });

  it.each([
    {
      arrival: "a new agent",
      from: stepGraphWithout("d", events),
      to: stepGraph(events.slice(0, 2), events.slice(0, 2)),
    },
    {
      arrival: "a new parent",
      from: stepGraph(events, events),
      to: {
        ...stepGraph(events, events),
        agents: STEP_AGENTS.map((agent) =>
          agent.id === "d" ? { ...agent, parentId: "a" } : agent,
        ),
      },
    },
  ])("makes one new layout for $arrival", ({ from, to }) => {
    const layout = vi.spyOn(dagre, "layout");
    const result = render(stepCanvas(from, null));
    layout.mockClear();

    result.rerender(stepCanvas(to, null));

    expect(layout).toHaveBeenCalledTimes(1);
  });
});

describe("CommGraphCanvas panels past the picture", () => {
  const older = message(1, "a", "b");
  const fromWorker = message(2, "c", "a");
  const newer = message(3, "a", "b");
  // The picture starts after the two first rows, and has let go of `c`.
  const graph: CanvasGraph = {
    ...stepGraphWithout("c", [newer]),
    asOfEvents: [older, fromWorker, newer],
  };

  function panelCanvas(
    next: CanvasGraph,
    onOpenAgent: (agent: CommGraphAgentNode) => void,
  ) {
    return (
      <WithTestQueryClient>
        <TooltipProvider>
          <CommGraphCanvas
            epicId="epic-1"
            tileInstanceId="comm-graph-instance-1"
            epicAgents={next.epicAgents}
            agents={next.agents}
            agentIds={next.agentIds}
            events={next.events}
            foreignEndOf={commGraphForeignEndAmong(
              new Set(next.epicAgents.map((agent) => agent.id)),
            )}
            held={heldFeedOf({})}
            placedEvents={next.placedEvents}
            asOfEvents={next.asOfEvents}
            hosts={[]}
            initialHistoryCaughtUp
            playing={false}
            pulse={null}
            pulseKey={null}
            modeToggle={null}
            notice={null}
            position={null}
            view={GRAPH_DEFAULT_VIEW}
            onCameraChange={vi.fn()}
            canOpenAgentForEvent={() => true}
            canJump={() => false}
            onJump={vi.fn()}
            canJumpToSender={() => false}
            onJumpToSender={vi.fn()}
            canJumpToCreated={() => false}
            onJumpToCreated={vi.fn()}
            onOpenAgent={onOpenAgent}
          />
        </TooltipProvider>
      </WithTestQueryClient>
    );
  }

  function renderPanels(onOpenAgent: (agent: CommGraphAgentNode) => void) {
    return render(panelCanvas(graph, onOpenAgent));
  }

  function listedRows(): ReadonlyArray<string | undefined> {
    return screen
      .getAllByTestId(/^comm-graph-detail-row-host-1-\d+$/u)
      .map((element) => element.dataset.testid);
  }

  function openAgentPanel(id: string): void {
    const data = drawnNodes().get(`agent:${id}`)?.data;
    if (data?.variant !== "agent") throw new Error("Expected the agent");
    act(() => data.onSelect(id));
  }

  it("lists every held message of an agent, and opens a worker no longer drawn", () => {
    const onOpenAgent = vi.fn<(agent: CommGraphAgentNode) => void>();
    renderPanels(onOpenAgent);
    expect(drawnNodes().has("agent:c")).toBe(false);

    openAgentPanel("a");

    expect(listedRows()).toEqual([
      "comm-graph-detail-row-host-1-1",
      "comm-graph-detail-row-host-1-2",
      "comm-graph-detail-row-host-1-3",
    ]);
    fireEvent.click(screen.getByTestId("comm-graph-detail-host-1-2-sender"));
    expect(onOpenAgent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c" }),
    );
  });

  it("lists every held message of a pair", () => {
    renderPanels(vi.fn());
    const data = drawnEdges().get(commGraphPairId("agent:a", "agent:b"))?.data;
    if (data === undefined) throw new Error("Expected the pair's edge");

    act(() => data.onSelect(data.edgeId));

    expect(listedRows()).toEqual([
      "comm-graph-detail-row-host-1-1",
      "comm-graph-detail-row-host-1-3",
    ]);
  });

  it("leaves a reader of a pair's older messages there when many newer ones arrive", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(720);
    const all = Array.from({ length: 270 }, (_unused, index) =>
      message(index + 1, "a", "b"),
    );
    const held = all.slice(0, 150);
    const drawCanvas = (next: CanvasGraph) => panelCanvas(next, vi.fn());
    const result = render(drawCanvas(stepGraph(held, held)));
    const data = drawnEdges().get(commGraphPairId("agent:a", "agent:b"))?.data;
    if (data === undefined) throw new Error("Expected the pair's edge");
    act(() => data.onSelect(data.edgeId));
    const list = screen.getByTestId("comm-graph-thread-panel-events");
    list.scrollTop = 240;

    result.rerender(drawCanvas(stepGraph(all, all)));

    const listed = listedRows();
    expect([listed.at(0), listed.at(-1)]).toEqual([
      "comm-graph-detail-row-host-1-51",
      "comm-graph-detail-row-host-1-250",
    ]);
    expect(list.scrollTop).toBe(240);
  });

  it("lists every held message with another task, also one older than the picture", () => {
    const left = { ...CROSS_TASK_MESSAGE, id: 1, timestamp: 10 };
    render(
      panelCanvas(
        {
          ...stepGraph([CROSS_TASK_MESSAGE], [CROSS_TASK_MESSAGE]),
          asOfEvents: [left, CROSS_TASK_MESSAGE],
        },
        vi.fn(),
      ),
    );
    const data = drawnEdges().get(
      commGraphPairId("agent:a", FOREIGN_NODE_ID),
    )?.data;
    if (data === undefined) throw new Error("Expected the stand-in's edge");

    act(() => data.onSelect(data.edgeId));

    expect(listedRows()).toEqual([
      "comm-graph-detail-row-host-1-1",
      "comm-graph-detail-row-host-1-9",
    ]);
  });

  it("keeps another task's name on its panel once the graph lets its stand-in go", () => {
    const shown = stepGraph([CROSS_TASK_MESSAGE], [CROSS_TASK_MESSAGE]);
    const drawCanvas = (next: CanvasGraph) => panelCanvas(next, vi.fn());
    const result = render(drawCanvas(shown));
    const data = drawnEdges().get(
      commGraphPairId("agent:a", FOREIGN_NODE_ID),
    )?.data;
    if (data === undefined) throw new Error("Expected the stand-in's edge");
    act(() => data.onSelect(data.edgeId));

    result.rerender(
      drawCanvas({
        ...stepGraph([older], [older]),
        asOfEvents: [CROSS_TASK_MESSAGE, older],
      }),
    );

    expect(drawnNodes().has(FOREIGN_NODE_ID)).toBe(false);
    expect(screen.getByTestId("comm-graph-thread-panel").textContent).toContain(
      `a ⇄ ${commGraphPeerTaskFallbackLabel("epic-peer")}`,
    );
  });

  it("keeps a pair's panel once the picture lets one end go, and opens that agent from it", () => {
    const onOpenAgent = vi.fn<(agent: CommGraphAgentNode) => void>();
    const shownAll = stepGraph([older, fromWorker], [older, fromWorker]);
    const drawCanvas = (next: CanvasGraph) => panelCanvas(next, onOpenAgent);
    const result = render(drawCanvas(shownAll));
    const data = drawnEdges().get(commGraphPairId("agent:a", "agent:c"))?.data;
    if (data === undefined) throw new Error("Expected the pair's edge");
    act(() => data.onSelect(data.edgeId));

    result.rerender(drawCanvas(graph));

    expect(drawnNodes().has("agent:c")).toBe(false);
    expect(screen.getByTestId("comm-graph-thread-panel").textContent).toContain(
      "a ⇄ c",
    );
    expect(listedRows()).toEqual(["comm-graph-detail-row-host-1-2"]);
    fireEvent.click(screen.getByTestId("comm-graph-detail-host-1-2-sender"));
    expect(onOpenAgent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c" }),
    );
  });

  it("keeps the panel of an agent the picture let go of while it has messages", () => {
    const shownAll = stepGraph([older, fromWorker], [older, fromWorker]);
    const drawCanvas = (next: CanvasGraph) => (
      <WithTestQueryClient>
        <TooltipProvider>{stepCanvas(next, null)}</TooltipProvider>
      </WithTestQueryClient>
    );
    const result = render(drawCanvas(shownAll));
    openAgentPanel("c");

    result.rerender(drawCanvas(graph));

    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
    expect(listedRows()).toEqual(["comm-graph-detail-row-host-1-2"]);
  });
});

describe("commGraphEdgeInteraction", () => {
  it("opens by key the id the edge had when its handler was built", () => {
    const onOpen = vi.fn<(edgeId: string) => void>();
    const edge = { id: "built", agentAId: "a", agentBId: "b" };
    const { domAttributes } = commGraphEdgeInteraction(
      onOpen,
      new Map(),
    ).edgeInteraction(edge);
    const result = render(
      <svg>
        <g data-testid="edge" {...domAttributes} />
      </svg>,
    );
    edge.id = "changed";

    fireEvent.keyDown(result.getByTestId("edge"), { key: "Enter" });

    expect(onOpen).toHaveBeenCalledExactlyOnceWith("built");
  });
});
