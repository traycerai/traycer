/**
 * The picture at a position is the same however the position was reached: over
 * a long log of two computers, and through the cloud feed, the transport and
 * the canvas.
 */
const reactFlowMock = vi.hoisted(() => vi.fn((_props: unknown) => null));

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
  useRegisterTileFindAdapter: () => undefined,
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
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactFlowProps } from "@xyflow/react";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import type { CommGraphAgentFlowNode } from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import type { CommGraphFlowEdge } from "@/components/epic-canvas/comm-graph/comm-graph-edge";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import {
  useCommGraphTransport,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import {
  useCommGraphTimelineProjection,
  type CommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionHandlers,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  aggregateCommGraphNodeEdges,
  openCommGraphRequests,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import { commGraphNamedAgentIds } from "@/lib/comm-graph/comm-graph-picture";
import { agentAppearance } from "@/lib/comm-graph/office/office-appearance";
import { officeModelTier } from "@/lib/comm-graph/office/office-model-tier";
import { partitionOfficePopulation } from "@/lib/comm-graph/office/office-population";
import { DEFAULT_COMM_GRAPH_VIEW } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import {
  commGraphCursorForEvent,
  commGraphEventKey,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  useCommGraphCursor,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { commGraphCursorIndex } from "@/lib/comm-graph/comm-graph-transport";

const EPIC = "epic-picture-ways";
const ROWS = 6_000;
/** Each worker talks for this many rows, one after the other. */
const TURN = 500;

function agent(id: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name: id,
    hostId: "host-a",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

const WORKERS = [
  ...Array.from({ length: ROWS / TURN }, (_unused, turn) => `w${turn}`),
  "soon",
];
const AGENTS = {
  nodes: ["bot", ...WORKERS].map(agent),
  namedOnlyIds: new Set(WORKERS),
};

/** Ids whose random part is scattered, and lowest at row 1440. */
function randomPart(index: number): string {
  if (index === 1_440) return "000000000000";
  return (((index + 1) * 2_654_435_761) % 4_294_967_291)
    .toString(16)
    .padStart(12, "0");
}

/** Two computers' rows. Row 1,300 names a worker ahead of its turn. */
const EVENTS: ReadonlyArray<CommGraphEvent> = Array.from(
  { length: ROWS },
  (_unused, index) => ({
    eventId: `row-${index}-${randomPart(index)}`,
    hostId: index % 2 === 0 ? "host-a" : "host-b",
    id: index,
    ingestVersion: index + 1,
    timestamp: index * 1_000,
    kind: "a2a_message",
    senderAgentId: index === 1_300 ? "soon" : `w${Math.floor(index / TURN)}`,
    receiverAgentId: "bot",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  }),
);

/** `events` held whole, at the position asked for. */
function useHeldWhole(
  events: ReadonlyArray<CommGraphEvent>,
  lastArrival: CommGraphEvent | null,
): CommGraphHeldFeed {
  const position = useCommGraphCursor(EPIC);
  return heldFeedOf({ events, lastArrival, position });
}

function projection() {
  return renderHook(() =>
    useCommGraphTimelineProjection(EPIC, useHeldWhole(EVENTS, null), AGENTS),
  );
}

function moveTo(index: number): void {
  act(() => {
    useCommGraphTimelineStore
      .getState()
      .setCursor(EPIC, commGraphCursorForEvent(EVENTS[index]));
  });
}

interface Picture {
  readonly drawn: ReadonlyArray<string>;
  readonly placed: ReadonlyArray<string>;
  readonly placedAgents: ReadonlyArray<string>;
  readonly shown: ReadonlyArray<string>;
}

function pictureOf(at: CommGraphTimelineProjection): Picture {
  return {
    drawn: at.drawnEvents.map(commGraphEventKey),
    placed: at.placedEvents.map(commGraphEventKey),
    placedAgents: at.placedAgents.map((placed) => placed.id),
    shown: [...at.visibleAgentIds],
  };
}

function turns(from: number, to: number): string[] {
  return Array.from(
    { length: to - from + 1 },
    (_unused, at) => `w${from + at}`,
  );
}

const POSITIONS = [
  {
    index: 1_200,
    shown: ["bot", ...turns(0, 2)],
    placedOnly: ["soon"],
  },
  {
    index: 2_600,
    shown: ["bot", ...turns(1, 5), "soon"],
    placedOnly: [],
  },
  {
    index: 3_000,
    shown: ["bot", ...turns(2, 6), "soon"],
    placedOnly: [],
  },
  {
    index: 5_700,
    shown: ["bot", ...turns(7, 11)],
    placedOnly: [],
  },
];

afterEach(() => {
  cleanup();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("the picture at a position", () => {
  it.each(POSITIONS)(
    "shows the workers talking around row $index, opened there",
    ({ index, shown, placedOnly }) => {
      moveTo(index);
      const view = projection();

      const at = pictureOf(view.result.current);
      expect(at.shown).toEqual(shown);
      expect(at.placedAgents.filter((id) => !at.shown.includes(id))).toEqual(
        placedOnly,
      );
    },
  );

  it("is drawn from at most 2,000 rows, with those ahead placed", () => {
    moveTo(5_700);
    const view = projection();

    const { drawnEvents, placedEvents, asOfEvents } = view.result.current;
    expect(asOfEvents).toHaveLength(5_701);
    expect(drawnEvents).toHaveLength(1_898);
    expect(placedEvents).toHaveLength(1_975);
  });

  it("keeps the placed agents as they are while the same ones have a place", () => {
    moveTo(5_150);
    const view = projection();
    const placed = view.result.current.placedAgents;
    const rows = view.result.current.placedEvents;

    moveTo(5_250);

    expect(view.result.current.placedEvents).not.toEqual(rows);
    expect(view.result.current.placedAgents).toBe(placed);
  });

  it("pulses the cursor's row while playing", () => {
    moveTo(1_200);
    const view = projection();
    act(() => useCommGraphTimelineStore.getState().setPlaying(EPIC, true));
    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1_200]),
    );

    moveTo(1_201);

    expect(view.result.current.pulseEventKey).toBe(
      commGraphEventKey(EVENTS[1_201]),
    );
  });
});

/**
 * A cloud feed of 2,600 messages one second apart, in which worker after worker
 * talks with the bot for 250 of them. Each ends on a question, and every other
 * one is answered by the message after it. The picture at message 2,300 starts
 * at message 400 and has a place for whoever is named up to message 2,400.
 */
const FEED_ROWS = 2_600;
const FEED_TURN = 250;
const AT = 2_300;

function feedRow(
  eventId: string,
  ingestVersion: number,
  overrides: Partial<HostCommunicationGraphCloudFeedEvent>,
): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId,
    originHostId: "host-a",
    originSequence: ingestVersion,
    ingestVersion,
    kind: "a2a_message",
    capturedAt: 0,
    senderAgentId: "bot",
    receiverAgentId: "bot",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
    ...overrides,
  };
}

function feedId(index: number): string {
  if (index === 400 || index === 2_400) return `row-${index}-000000000000`;
  return `row-${index}-${randomPart(index)}`;
}

/** The workers are on two computers, and an answer is on its question's. */
function hostOfWorker(turn: number): string {
  return turn % 2 === 0 ? "host-a" : "host-b";
}

/**
 * Two messages from before the picture's start, between agents that are in it:
 * a question worker 2 never had answered, and a line no later message draws.
 */
const EARLY = new Map<number, Partial<HostCommunicationGraphCloudFeedEvent>>([
  [100, { senderAgentId: "w2", expectReply: true, responseId: "early-ask" }],
  [101, { senderAgentId: "w9", receiverAgentId: "w1" }],
]);

const FEED: ReadonlyArray<HostCommunicationGraphCloudFeedEvent> = Array.from(
  { length: FEED_ROWS },
  (_unused, index) => {
    const early = EARLY.get(index);
    const turn = Math.floor(index / FEED_TURN);
    const asks = index % FEED_TURN === FEED_TURN - 1;
    const answers = index % FEED_TURN === 0 && turn % 2 === 1;
    return feedRow(feedId(index), index + 1, {
      capturedAt: index * 1_000,
      messageText: `message ${index}`,
      originHostId: hostOfWorker(answers ? turn - 1 : turn),
      senderAgentId: answers ? "bot" : `w${turn}`,
      receiverAgentId: answers ? `w${turn - 1}` : "bot",
      expectReply: asks,
      responseId: asks ? `ask-${turn}` : null,
      inReplyTo: answers ? `ask-${turn - 1}` : null,
      ...early,
    });
  },
);

/** Rows that reach the cloud after all of `FEED`, in whichever order. */
const LATE = {
  // Older than the position and inside the picture: the answer to worker 7.
  inside: feedRow("late-inside-ffffffffffff", 0, {
    capturedAt: 1_999_500,
    senderAgentId: "bot",
    receiverAgentId: "w7",
    originHostId: "host-b",
    inReplyTo: "ask-7",
  }),
  beforeStart: feedRow("late-before-ffffffffffff", 0, {
    capturedAt: 10_500,
    senderAgentId: "ancient",
  }),
  newer: feedRow("late-newer-ffffffffffff", 0, {
    capturedAt: 2_350_500,
    senderAgentId: "future",
  }),
};
const ALL_LATE = [LATE.inside, LATE.beforeStart, LATE.newer];

const FEED_WORKERS = [
  ...Array.from({ length: 11 }, (_unused, turn) => `w${turn}`),
  "ancient",
  "future",
];
const FEED_AGENTS = {
  nodes: ["bot", ...FEED_WORKERS].map(agent),
  namedOnlyIds: new Set(FEED_WORKERS),
};

interface Feed {
  readonly manager: CommGraphCloudSubscriptionManager;
  /** The handlers of the stream that is open. */
  readonly stream: () => CommGraphCloudSubscriptionHandlers;
  /** `rows` with the ingest versions of rows that reach the cloud now. */
  readonly ingest: (
    rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  ) => HostCommunicationGraphCloudFeedEvent[];
}

/** The manager of the task's cloud feed, with `FEED` in. */
function openFeed(): Feed {
  const streams: CommGraphCloudSubscriptionHandlers[] = [];
  const manager = new CommGraphCloudSubscriptionManager(
    EPIC,
    (request) => {
      streams.push(request.handlers);
      return { close: () => undefined };
    },
    () => undefined,
    0,
  );
  manager.setRelayHostIds(["relay-a"]);
  manager.attach();
  const stream = () => streams[streams.length - 1];
  stream().onSnapshot(FEED, FEED_ROWS, null);
  let head = FEED_ROWS;
  const ingest = (rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>) =>
    rows.map((row) => ({ ...row, ingestVersion: (head += 1) }));
  return { manager, stream, ingest };
}

function arrive(
  feed: Feed,
  rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  act(() => {
    for (const row of feed.ingest(rows)) feed.stream().onEvent(row);
  });
}

/** The manager lets go of its feed and takes it up again, and `FEED` comes
 * again along with the `late` rows. */
function reconnect(
  feed: Feed,
  late: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  act(() => feed.manager.detach());
  act(() => feed.manager.attach());
  const rows = [...FEED, ...feed.ingest(late)];
  act(() => feed.stream().onSnapshot(rows, FEED_ROWS + late.length, null));
}

/** What the screen says at a position. */
interface Screen {
  readonly agents: ReadonlyArray<string>;
  readonly lines: ReadonlyArray<{
    readonly between: string;
    readonly messages: number;
    readonly waiting: boolean;
  }>;
  readonly office: {
    readonly named: ReadonlyArray<string>;
    readonly placed: ReadonlyArray<string>;
    readonly asking: ReadonlyArray<string>;
  };
}

interface Tile {
  readonly transport: () => CommGraphTransport;
  readonly events: () => ReadonlyArray<CommGraphEvent>;
  readonly screen: () => Screen;
  readonly unmount: () => void;
}

/** The hooks of a tile that draws its bar. */
function useTileBar(held: CommGraphHeldFeed): CommGraphTransport {
  useCommGraphPlayback(EPIC, held);
  return useCommGraphTransport(EPIC, held);
}

/** The transport over the feed, and the graph canvas drawn from its picture. */
function openTile(feed: Feed): Tile {
  const latest: {
    transport: CommGraphTransport | null;
    projection: CommGraphTimelineProjection | null;
    events: ReadonlyArray<CommGraphEvent>;
  } = { transport: null, projection: null, events: [] };
  const publish = (rendered: typeof latest) => Object.assign(latest, rendered);
  function TileUnderTest() {
    const snapshot = useSyncExternalStore(
      (listener) => feed.manager.subscribe(listener),
      () => feed.manager.getSnapshot(),
    );
    const held = useHeldWhole(snapshot.events, snapshot.lastArrival);
    const transport = useTileBar(held);
    const projection = useCommGraphTimelineProjection(EPIC, held, FEED_AGENTS);
    const [view] = useState(() => ({
      ...DEFAULT_COMM_GRAPH_VIEW,
      mode: "graph" as const,
    }));
    publish({ transport, projection, events: snapshot.events });
    return (
      <CommGraphCanvas
        epicId={EPIC}
        tileInstanceId="picture-ways"
        epicAgents={FEED_AGENTS.nodes}
        agents={projection.placedAgents}
        agentIds={projection.visibleAgentIds}
        events={projection.drawnEvents}
        placedEvents={projection.placedEvents}
        asOfEvents={projection.asOfEvents}
        hosts={[]}
        initialHistoryCaughtUp
        playing={projection.playing}
        pulse={projection.pulse}
        pulseKey={projection.pulseEventKey}
        modeToggle={null}
        notice={null}
        position={held.position}
        view={view}
        onCameraChange={() => undefined}
        canOpenAgentForEvent={() => true}
        canJump={() => false}
        onJump={() => undefined}
        canJumpToSender={() => false}
        onJumpToSender={() => undefined}
        canJumpToCreated={() => false}
        onJumpToCreated={() => undefined}
        onOpenAgent={() => undefined}
      />
    );
  }
  const view = render(
    <WithTestQueryClient>
      <TooltipProvider>
        <TileUnderTest />
      </TooltipProvider>
    </WithTestQueryClient>,
  );
  const current = () => {
    const { projection, transport } = latest;
    if (projection === null || transport === null) {
      throw new Error("the tile never rendered");
    }
    return { projection, transport };
  };
  return {
    transport: () => current().transport,
    events: () => latest.events,
    screen: () => screenOf(current().projection),
    unmount: view.unmount,
  };
}

/** What the canvas last handed React Flow. */
function drawnFlow(): ReactFlowProps<
  CommGraphAgentFlowNode,
  CommGraphFlowEdge
> {
  return reactFlowMock.mock.lastCall?.[0] as ReactFlowProps<
    CommGraphAgentFlowNode,
    CommGraphFlowEdge
  >;
}

function screenOf(projection: CommGraphTimelineProjection): Screen {
  const flow = drawnFlow();
  const { drawnEvents, placedAgents, placedEvents, visibleAgentIds } =
    projection;
  // A line shows no number of its own: this is what stands behind it.
  const behind = new Map(
    aggregateCommGraphNodeEdges(
      drawnEvents,
      new Set(FEED_AGENTS.nodes.map(({ id }) => id)),
      new Set((flow.nodes ?? []).map(({ id }) => id)),
    ).map((edge) => [edge.id, edge.events.length]),
  );
  const population = partitionOfficePopulation({
    agents: placedAgents.map((placed) => ({
      ...placed,
      modelTier: officeModelTier(placed.model),
      appearance: agentAppearance(placed.id, placed.kind, placed.harnessId),
    })),
    namedAgentIds: commGraphNamedAgentIds(placedEvents),
  });
  return {
    agents: (flow.nodes ?? []).map((node) => String(node.data.name)),
    lines: (flow.edges ?? []).map((edge) => ({
      between: String(edge.ariaLabel).replace("Open messages between ", ""),
      messages: behind.get(edge.id) ?? 0,
      waiting: edge.data?.hasOpenThread === true,
    })),
    office: {
      named: [...population.members]
        .filter(([, member]) => member.named)
        .map(([id]) => id),
      placed: [...population.members.keys()].filter((id) =>
        visibleAgentIds.has(id),
      ),
      asking: openCommGraphRequests(drawnEvents).map((row) =>
        String(row.senderAgentId),
      ),
    },
  };
}

function cursorIndex(tile: Tile): number {
  return commGraphCursorIndex(tile.events(), tile.transport().cursor);
}

function rowNamed(tile: Tile, eventId: string): CommGraphEvent {
  const found = tile.events().find((event) => event.eventId === eventId);
  if (found === undefined) throw new Error(`no row ${eventId}`);
  return found;
}

function seek(tile: Tile, index: number): void {
  const target = rowNamed(tile, feedId(index));
  act(() => tile.transport().moveTo(commGraphCursorForEvent(target)));
}

/** Lets the playback tick run until the cursor is on message `index`. */
function playUntil(tile: Tile, index: number): void {
  for (let tick = 0; tick < 20; tick += 1) {
    if (tile.transport().cursor?.eventId === feedId(index)) return;
    act(() => {
      vi.advanceTimersToNextTimer();
    });
  }
  throw new Error(`playback never reached message ${index}`);
}

const WAYS: ReadonlyArray<{
  readonly way: string;
  /** Brings a tile to message `AT`, with the late rows arriving meanwhile. */
  readonly reach: (feed: Feed) => Tile;
}> = [
  {
    way: "playing up to it",
    reach: (feed) => {
      vi.useFakeTimers();
      const tile = openTile(feed);
      seek(tile, AT - 6);
      act(() => tile.transport().togglePlay());
      playUntil(tile, AT - 3);
      arrive(feed, ALL_LATE);
      playUntil(tile, AT);
      act(() => tile.transport().togglePlay());
      return tile;
    },
  },
  {
    way: "jumping to it from live",
    reach: (feed) => {
      const tile = openTile(feed);
      arrive(feed, [LATE.inside, LATE.newer]);
      seek(tile, AT);
      arrive(feed, [LATE.beforeStart]);
      return tile;
    },
  },
  {
    way: "opening there",
    reach: (feed) => {
      const before = openTile(feed);
      seek(before, AT);
      before.unmount();
      const tile = openTile(feed);
      arrive(feed, ALL_LATE);
      return tile;
    },
  },
  {
    way: "stepping back to it",
    reach: (feed) => {
      const tile = openTile(feed);
      seek(tile, AT + 3);
      act(() => tile.transport().stepBackward());
      arrive(feed, ALL_LATE);
      act(() => tile.transport().stepBackward());
      act(() => tile.transport().stepBackward());
      return tile;
    },
  },
  {
    way: "a reconnect that brings the rows again",
    reach: (feed) => {
      const tile = openTile(feed);
      seek(tile, AT);
      reconnect(feed, ALL_LATE);
      return tile;
    },
  },
];

const WORKERS_AT = Array.from({ length: 9 }, (_unused, at) => `w${at + 1}`);

/** The screen at message `AT` once the late rows are in. */
const SCREEN_AT: Screen = {
  agents: ["bot", ...WORKERS_AT],
  lines: WORKERS_AT.map((worker) => ({
    between: `bot and ${worker}`,
    messages: {
      w1: 100,
      w2: 251,
      w3: 249,
      w4: 251,
      w5: 249,
      w6: 251,
      w7: 250,
      w8: 251,
      w9: 50,
    }[worker] as number,
    waiting: ["w1", "w3", "w5"].includes(worker),
  })),
  office: {
    named: ["bot", "future", ...WORKERS_AT],
    placed: ["bot", ...WORKERS_AT],
    asking: ["w1", "w3", "w5"],
  },
};

describe("the screen at a message", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(WAYS)("says the same by way of $way", ({ reach }) => {
    const tile = reach(openFeed());

    expect(tile.screen()).toEqual(SCREEN_AT);
    expect(tile.transport().cursor?.eventId).toBe(feedId(AT));
  });

  const PANELS: ReadonlyArray<{
    readonly panel: string;
    readonly open: () => void;
    /** The late message's place among the listed ones, and how many. */
    readonly place: number;
    readonly listed: number;
  }> = [
    {
      panel: "the pair's",
      open: () => {
        const line = drawnFlow().edges?.find((edge) =>
          String(edge.ariaLabel).endsWith("bot and w9"),
        );
        line?.data?.onSelect(line.id);
      },
      place: 10,
      listed: 51,
    },
    {
      // With the line it had before the picture's start.
      panel: "the agent's",
      open: () => {
        const node = drawnFlow().nodes?.find(({ data }) => data.name === "w9");
        if (node?.data.variant === "agent") node.data.onSelect("w9");
      },
      place: 11,
      listed: 52,
    },
  ];

  it.each(PANELS)(
    "lists a message that arrives late at its own time in $panel panel",
    async ({ open, place, listed }) => {
      const feed = openFeed();
      const tile = openTile(feed);
      seek(tile, AT);
      act(open);

      arrive(feed, [
        feedRow("late-panel-ffffffffffff", 0, {
          capturedAt: 2_260_500,
          senderAgentId: "w9",
          originHostId: "host-b",
          messageText: "came late",
        }),
      ]);

      // A row's test id ends in its event id; its parts' ids go on from there.
      const rows = () =>
        screen
          .getAllByTestId(/^comm-graph-detail-row-[a-z0-9-]+-[0-9a-f]{12}$/u)
          .map((row) => row.textContent);
      await waitFor(() => {
        expect(rows()[place]).toContain("came late");
      });
      expect(rows()[place - 1]).toContain("message 2260");
      expect(rows()[place + 1]).toContain("message 2261");
      expect(rows()).toHaveLength(listed);
    },
  );

  it("shows the same thing at the same message until an older message comes in", () => {
    const feed = openFeed();
    const tile = openTile(feed);
    seek(tile, AT);
    const before = tile.screen();
    expect(before.office.asking).toEqual(["w1", "w3", "w5", "w7"]);
    expect(cursorIndex(tile)).toBe(AT);

    arrive(feed, [LATE.newer]);
    expect({ ...tile.screen(), office: null }).toEqual({
      ...before,
      office: null,
    });
    expect(cursorIndex(tile)).toBe(AT);

    arrive(feed, [LATE.beforeStart]);
    expect(tile.screen().lines).toEqual(before.lines);
    expect(cursorIndex(tile)).toBe(AT + 1);

    arrive(feed, [LATE.inside]);
    expect(tile.screen()).toEqual(SCREEN_AT);
    expect(cursorIndex(tile)).toBe(AT + 2);
    expect(tile.transport().cursor?.eventId).toBe(feedId(AT));
  });
});
