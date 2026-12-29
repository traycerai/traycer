/**
 * The picture at a position is the same however the position was reached: over
 * a long log of two computers, and through the cloud feed, the transport, the
 * graph canvas and the office canvas with its own scene.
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

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  // A new Map on every render would be a new office status every time.
  const activityTiers = new Map();
  return {
    ...actual,
    useEpicAgentActivityTiers: () => activityTiers,
    useEpicNodeHostId: () => null,
    useEpicNodeOwnerKind: () => null,
    useRegisteredEpicNodeArchived: () => false,
    useRegisteredEpicAgentActivityTiers: () => activityTiers,
  };
});

// The office's floor signs resolve computers' names through the directory.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable" }),
}));

vi.mock("@/components/epic-canvas/sidebar/agent-hover-tooltip", () => ({
  AgentHoverTooltip: (props: { readonly trigger: ReactNode }) => props.trigger,
}));

import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { ReactFlowProps } from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import type { CommGraphAgentFlowNode } from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import type { CommGraphFlowEdge } from "@/components/epic-canvas/comm-graph/comm-graph-edge";
import { useCommGraphKnownAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import {
  useCommGraphTransport,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionHandlers,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  attachCloudManager,
  cloudPagePorts,
} from "@/lib/comm-graph/__tests__/cloud-page-ports";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  personComputer,
  relaysThrough,
} from "@/lib/comm-graph/__tests__/listed-computers";
import {
  aggregateCommGraphNodeEdges,
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import type {
  OfficeSign,
  OfficeSignKind,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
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
import {
  commGraphMessageOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { commGraphCursorIndex } from "@/lib/comm-graph/comm-graph-transport";
import {
  useCommGraphPicture,
  type CommGraphPicture,
} from "@/lib/comm-graph/__tests__/picture-hook";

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
  foreignEndOf: commGraphForeignEndAmong(new Set()),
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
    useCommGraphPicture(EPIC, useHeldWhole(EVENTS, null), AGENTS),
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

function pictureOf(at: CommGraphPicture): Picture {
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

/** The moment message `AT` was sent. */
const AT_MS = AT * 1_000;

/**
 * The task's agents on its two computers. `bot` heads the first, and `w1` the
 * second. Each has a team and solos of the workers talking around `AT`, and the
 * first has a team that says nothing. `kid` and `q-worker` are named by no
 * message of the feed. The last three say nothing either: one is made just
 * before message `AT`, one just after it, and one archived just after it.
 */
const FEED_MEMBERS: ReadonlyArray<{
  readonly id: string;
  readonly hostId: "host-a" | "host-b";
  readonly parentId: string | null;
}> = [
  { id: "bot", hostId: "host-a", parentId: null },
  { id: "w0", hostId: "host-a", parentId: "bot" },
  { id: "w1", hostId: "host-b", parentId: null },
  { id: "w2", hostId: "host-a", parentId: "bot" },
  { id: "w3", hostId: "host-b", parentId: "w1" },
  { id: "w4", hostId: "host-a", parentId: "w2" },
  { id: "w5", hostId: "host-b", parentId: "w3" },
  { id: "w6", hostId: "host-a", parentId: "bot" },
  { id: "w7", hostId: "host-b", parentId: "w1" },
  { id: "w8", hostId: "host-a", parentId: "bot" },
  { id: "w9", hostId: "host-b", parentId: "w1" },
  { id: "w10", hostId: "host-a", parentId: "bot" },
  { id: "ancient", hostId: "host-a", parentId: "bot" },
  { id: "future", hostId: "host-a", parentId: "bot" },
  { id: "kid", hostId: "host-a", parentId: "w6" },
  { id: "q-lead", hostId: "host-a", parentId: "bot" },
  { id: "q-mate", hostId: "host-a", parentId: "q-lead" },
  { id: "q-worker", hostId: "host-a", parentId: "q-lead" },
  { id: "born-before", hostId: "host-b", parentId: "w1" },
  { id: "born-after", hostId: "host-b", parentId: "w1" },
  { id: "gone-later", hostId: "host-b", parentId: "w1" },
];
/** When the two made around message `AT` were. */
const MADE_AT: ReadonlyMap<string, number> = new Map([
  ["born-before", AT_MS - 1],
  ["born-after", AT_MS + 1],
]);
const FEED_WORKERS = [
  ...Array.from({ length: 11 }, (_unused, turn) => `w${turn}`),
  "ancient",
  "future",
  "kid",
  "q-worker",
];
const FOREIGN_END_OF = commGraphForeignEndAmong(
  new Set(["bot", ...FEED_WORKERS]),
);
const FEED_AGENTS = {
  nodes: FEED_MEMBERS.map((member): CommGraphAgentNode => ({
    ...agent(member.id),
    hostId: member.hostId,
    parentId: member.parentId,
    createdAt: MADE_AT.get(member.id) ?? 1,
    archived: member.id === "gone-later",
    archivedAt: member.id === "gone-later" ? AT_MS + 1 : null,
  })),
  namedOnlyIds: new Set(FEED_WORKERS),
  foreignEndOf: FOREIGN_END_OF,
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

/** The manager of the task's cloud feed, with these rows in. */
async function openFeed(
  held: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<Feed> {
  const streams: CommGraphCloudSubscriptionHandlers[] = [];
  const manager = new CommGraphCloudSubscriptionManager(
    EPIC,
    cloudPagePorts((request) => {
      streams.push(request.handlers);
      return { close: () => undefined };
    }),
    () => undefined,
    0,
  );
  manager.reconcileRelays(relaysThrough([personComputer("relay-a")]));
  await attachCloudManager(manager);
  const stream = () => streams[streams.length - 1];
  stream().onSnapshot(held, held.length, null);
  let head = held.length;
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

/** The manager lets go of its feed and takes it up again, and the `held` rows
 * come again along with the `late` ones. */
function reconnect(
  feed: Feed,
  held: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  late: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  act(() => feed.manager.detach());
  act(() => feed.manager.attach());
  const rows = [...held, ...feed.ingest(late)];
  act(() => feed.stream().onSnapshot(rows, held.length + late.length, null));
}

type OfficeViewUnderTest = "building" | "towers";

/** What the screen says at a position. */
interface Screen {
  /** The graph's nodes, those of them that look archived, and its lines. */
  readonly agents: ReadonlyArray<string>;
  readonly archived: ReadonlyArray<string>;
  readonly lines: ReadonlyArray<{
    readonly between: string;
    readonly messages: number;
    readonly waiting: boolean;
  }>;
  readonly office: {
    /** What the floor letters about who is where, with each sign's roster. */
    readonly signs: ReadonlyArray<string>;
    /** Who is drawn in the office. */
    readonly there: ReadonlyArray<string>;
    /** Who waits for an answer, and whom an answer is wanted from. */
    readonly awaiting: ReadonlyArray<string>;
    readonly askedOf: ReadonlyArray<string>;
    readonly archived: ReadonlyArray<string>;
    /** Count boards that do not count whom their own plate names. */
    readonly miscounted: ReadonlyArray<string>;
  };
}

/** The signs that say who is where. */
const LETTERING: ReadonlySet<OfficeSignKind> = new Set([
  "hq-board",
  "plate",
  "room",
  "pod",
]);

/** Read off the scene the office canvas drives. */
function officeOf(
  syncs: MockInstance<typeof OfficeScene.prototype.sync>,
): Screen["office"] {
  const scene = syncs.mock.contexts.at(-1);
  const input = syncs.mock.lastCall?.[0];
  if (!(scene instanceof OfficeScene) || input === undefined) {
    throw new Error("the office never drew");
  }
  const layout = scene.layout();
  if (layout === null) throw new Error("the office has no floor");
  const size = scene.worldSize();
  const frame = scene.frame(1, { x: 0, y: 0, ...size });
  // A sign lists everyone it will ever count, and counts who is shown.
  const rosterOf = (sign: OfficeSign) =>
    sign.agentIds
      .filter((id) => input.visibleAgentIds.has(id))
      .sort()
      .join(" ");
  const nameOf = (sign: OfficeSign) =>
    `${String(sign.hostId)} ${String(sign.ownerAgentId)}: ${rosterOf(sign)}`;
  const plates = new Set(
    layout.signs.filter((sign) => sign.kind === "plate").map(nameOf),
  );
  return {
    signs: layout.signs
      .filter(
        (sign) =>
          LETTERING.has(sign.kind) &&
          (sign.ownerAgentId === null ||
            input.visibleAgentIds.has(sign.ownerAgentId)),
      )
      .map(
        (sign) =>
          `${sign.kind} ${String(sign.hostId)} "${sign.text}" of ${String(sign.ownerAgentId)}: ${rosterOf(sign)}`,
      )
      .sort(),
    there: [
      ...new Set(frame.hitRegions.map((region) => region.agentId)),
    ].sort(),
    awaiting: [...input.statusById]
      .filter(([, status]) => status === "awaiting")
      .map(([id]) => id)
      .sort(),
    archived: [...input.statusById]
      .filter(([, status]) => status === "archived")
      .map(([id]) => id),
    askedOf: [...input.openRequestsByReceiver].map(
      ([id, count]) => `${id} ${String(count)}`,
    ),
    // Which plates have a count board follows from where people sit, and they
    // keep their seats: what a board counts is compared, not whether it is there.
    miscounted: layout.signs
      .filter((sign) => sign.kind === "board")
      .map(nameOf)
      .filter((board) => !plates.has(board)),
  };
}

/** The computers and owners of the count boards. */
function countedOf(
  syncs: MockInstance<typeof OfficeScene.prototype.sync>,
): ReadonlyArray<string> {
  const scene = syncs.mock.contexts.at(-1);
  if (!(scene instanceof OfficeScene)) throw new Error("the office never drew");
  return (scene.layout()?.signs ?? [])
    .filter((sign) => sign.kind === "board")
    .map((sign) => `${String(sign.hostId)} ${String(sign.ownerAgentId)}`);
}

interface Tile {
  readonly transport: () => CommGraphTransport;
  readonly events: () => ReadonlyArray<CommGraphEvent>;
  readonly screen: () => Screen;
  readonly counted: () => ReadonlyArray<string>;
  readonly unmount: () => void;
}

/** The hooks of a tile that draws its bar. */
function useTileBar(held: CommGraphHeldFeed): CommGraphTransport {
  useCommGraphPlayback(EPIC, held);
  return useCommGraphTransport(EPIC, held);
}

/** The transport over the feed, and both canvases drawn from its picture. */
function openTile(feed: Feed, officeView: OfficeViewUnderTest): Tile {
  const syncs = vi.spyOn(OfficeScene.prototype, "sync");
  syncs.mockClear();
  const latest: {
    transport: CommGraphTransport | null;
    projection: CommGraphPicture | null;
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
    const projection = useCommGraphPicture(EPIC, held, FEED_AGENTS);
    const [view] = useState(() => ({
      ...DEFAULT_COMM_GRAPH_VIEW,
      mode: "graph" as const,
    }));
    publish({ transport, projection, events: snapshot.events });
    const shared = {
      epicId: EPIC,
      tileInstanceId: "picture-ways",
      epicAgents: FEED_AGENTS.nodes,
      agents: projection.placedAgents,
      agentIds: projection.visibleAgentIds,
      position: held.position,
      events: projection.drawnEvents,
      placedEvents: projection.placedEvents,
      asOfEvents: projection.asOfEvents,
      foreignEndOf: FOREIGN_END_OF,
      held,
      hosts: [],
      initialHistoryCaughtUp: true,
      playing: projection.playing,
      pulse: projection.pulse,
      pulseKey: projection.pulseEventKey,
      modeToggle: null,
      notice: null,
      onCameraChange: () => undefined,
      canJump: () => false,
      onJump: () => undefined,
      canJumpToSender: () => false,
      onJumpToSender: () => undefined,
      canJumpToCreated: () => false,
      onJumpToCreated: () => undefined,
      openerOf: () => null,
    };
    return (
      <>
        <CommGraphCanvas {...shared} view={view} />
        <CommGraphOfficeCanvas
          {...shared}
          view={{ ...view, mode: "office" }}
          officeView={OFFICE_VIEWS[officeView]}
          ready
          onRegisterFlush={() => undefined}
          viewPicker={null}
        />
      </>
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
    screen: () => screenOf(current().projection, officeOf(syncs)),
    counted: () => countedOf(syncs),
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

function screenOf(
  projection: CommGraphPicture,
  office: Screen["office"],
): Screen {
  const flow = drawnFlow();
  // A line shows no number of its own: this is what stands behind it.
  const behind = new Map(
    aggregateCommGraphNodeEdges(
      projection.drawnEvents,
      new Set(FEED_AGENTS.nodes.map(({ id }) => id)),
      new Set((flow.nodes ?? []).map(({ id }) => id)),
      FOREIGN_END_OF,
    ).map((edge) => [edge.id, edge.events.length]),
  );
  return {
    agents: (flow.nodes ?? []).map((node) => String(node.data.name)),
    archived: (flow.nodes ?? [])
      .filter(({ data }) => data.variant === "agent" && data.archived)
      .map((node) => String(node.data.name)),
    lines: (flow.edges ?? []).map((edge) => ({
      between: String(edge.ariaLabel).replace("Open messages between ", ""),
      messages: behind.get(edge.id) ?? 0,
      waiting: edge.data?.hasOpenThread === true,
    })),
    office,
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

/** Holds the position on message `index`. */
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
  readonly reach: (
    feed: Feed,
    officeView: OfficeViewUnderTest,
    held: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    late: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  ) => Tile;
}> = [
  {
    way: "playing up to it",
    reach: (feed, officeView, _held, late) => {
      vi.useFakeTimers();
      const tile = openTile(feed, officeView);
      seek(tile, AT - 6);
      act(() => tile.transport().togglePlay());
      playUntil(tile, AT - 3);
      arrive(feed, late);
      playUntil(tile, AT);
      act(() => tile.transport().togglePlay());
      return tile;
    },
  },
  {
    way: "jumping to it from live",
    reach: (feed, officeView, _held, late) => {
      const tile = openTile(feed, officeView);
      arrive(
        feed,
        late.filter((row) => row !== LATE.beforeStart),
      );
      seek(tile, AT);
      arrive(
        feed,
        late.filter((row) => row === LATE.beforeStart),
      );
      return tile;
    },
  },
  {
    way: "opening there",
    reach: (feed, officeView, _held, late) => {
      const before = openTile(feed, officeView);
      seek(before, AT);
      before.unmount();
      const tile = openTile(feed, officeView);
      arrive(feed, late);
      return tile;
    },
  },
  {
    way: "stepping back to it",
    reach: (feed, officeView, _held, late) => {
      const tile = openTile(feed, officeView);
      seek(tile, AT + 3);
      act(() => tile.transport().stepBackward());
      arrive(feed, late);
      act(() => tile.transport().stepBackward());
      act(() => tile.transport().stepBackward());
      return tile;
    },
  },
  {
    way: "a reconnect that brings the rows again",
    reach: (feed, officeView, held, late) => {
      const tile = openTile(feed, officeView);
      seek(tile, AT);
      reconnect(feed, held, late);
      return tile;
    },
  },
];

const WORKERS_AT = Array.from({ length: 9 }, (_unused, at) => `w${at + 1}`);
const THREADS_AT = ["q-lead", "q-mate", "born-before", "gone-later"];

/** The graph at message `AT` once the late rows are in. */
const GRAPH_AT: Omit<Screen, "office"> = {
  agents: ["bot", ...WORKERS_AT, ...THREADS_AT],
  archived: [],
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
};

/** Who is drawn at message `AT`. */
const THERE_AT = [
  "born-before",
  "bot",
  "gone-later",
  "q-lead",
  "q-mate",
  ...WORKERS_AT,
];
const ASKS_AT = {
  awaiting: ["w1", "w3", "w5"],
  askedOf: ["bot 3"],
  archived: [],
  miscounted: [],
};

const HQ_BOARDS_AT = [
  'hq-board host-a "HQ" of bot: bot q-lead q-mate w2 w4 w6 w8',
  'hq-board host-b "HQ" of w1: born-before gone-later w1 w3 w5 w7 w9',
];

const OFFICE_AT: Readonly<Record<OfficeViewUnderTest, Screen["office"]>> = {
  building: {
    signs: [
      ...HQ_BOARDS_AT,
      'plate host-a "Bullpen · 2 live solos" of null: w6 w8',
      'plate host-a "bot" of bot: bot',
      'plate host-a "w2" of w2: w2 w4',
      'plate host-b "Bullpen · 2 live solos" of null: w7 w9',
      'plate host-b "w1" of w1: w1',
      'plate host-b "w3" of w3: w3 w5',
    ],
    there: THERE_AT,
    ...ASKS_AT,
  },
  towers: {
    signs: [
      ...HQ_BOARDS_AT,
      'plate host-a "Solo desks" of null: w6 w8',
      'plate host-a "bot" of bot: bot',
      'plate host-a "q-lead" of q-lead: q-lead q-mate',
      'plate host-a "w2" of w2: w2 w4',
      'plate host-b "Solo desks" of null: born-before gone-later w7 w9',
      'plate host-b "w1" of w1: w1',
      'plate host-b "w3" of w3: w3 w5',
    ],
    there: THERE_AT,
    ...ASKS_AT,
  },
};

function screenAt(officeView: OfficeViewUnderTest): Screen {
  return { ...GRAPH_AT, office: OFFICE_AT[officeView] };
}

const VIEWS: ReadonlyArray<OfficeViewUnderTest> = ["building", "towers"];

/** The task with rows after message `AT`, and with it as the newest one. */
const HISTORIES: ReadonlyArray<{
  readonly history: string;
  readonly held: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly late: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly ways: typeof WAYS;
}> = [
  { history: "with rows after it", held: FEED, late: ALL_LATE, ways: WAYS },
  {
    history: "when it is the newest row",
    held: FEED.slice(0, AT + 1),
    late: [LATE.inside, LATE.beforeStart],
    // There is no stepping back to the newest row.
    ways: WAYS.filter(({ way }) => way !== "stepping back to it"),
  },
];

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", AlwaysVisibleObserver);
});

type ObserverCallback = (
  entries: ReadonlyArray<{ readonly isIntersecting: boolean }>,
) => void;

/** The office draws only what is on screen, and here all of it is. */
class AlwaysVisibleObserver {
  private readonly callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.callback = callback;
  }
  observe(): void {
    this.callback([{ isIntersecting: true }]);
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): ReadonlyArray<never> {
    return [];
  }
}

describe("the screen at a message", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe.each(VIEWS)("with the office in %s", (officeView) => {
    describe.each(HISTORIES)("$history", ({ held, late, ways }) => {
      it.each(ways)("says the same by way of $way", async ({ reach }) => {
        const tile = reach(await openFeed(held), officeView, held, late);

        expect(tile.screen()).toEqual(screenAt(officeView));
        expect(tile.counted()).toEqual(
          expect.arrayContaining(["host-a null", "host-a w2", "host-b null"]),
        );
        expect(tile.transport().cursor?.eventId).toBe(feedId(AT));
      });
    });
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
      const feed = await openFeed(FEED);
      const tile = openTile(feed, "building");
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

  it.each(VIEWS)(
    "shows the same thing at the same message until an older message comes in, in %s",
    async (officeView) => {
      const feed = await openFeed(FEED);
      const tile = openTile(feed, officeView);
      seek(tile, AT);
      const before = tile.screen();
      expect(before.lines[6]).toEqual({
        between: "bot and w7",
        messages: 249,
        waiting: true,
      });
      expect(cursorIndex(tile)).toBe(AT);

      arrive(feed, [LATE.newer]);
      expect(tile.screen()).toEqual(before);
      expect(cursorIndex(tile)).toBe(AT);

      arrive(feed, [LATE.beforeStart]);
      expect(tile.screen()).toEqual(before);
      expect(cursorIndex(tile)).toBe(AT + 1);

      arrive(feed, [LATE.inside]);
      expect(tile.screen()).toEqual(screenAt(officeView));
      expect(cursorIndex(tile)).toBe(AT + 2);
      expect(tile.transport().cursor?.eventId).toBe(feedId(AT));
    },
  );

  it("holds the newest message's time again on Back, after Live", async () => {
    vi.useFakeTimers();
    const feed = await openFeed(FEED.slice(0, AT + 1));
    const tile = openTile(feed, "building");
    arrive(feed, [LATE.inside, LATE.beforeStart]);
    seek(tile, AT - 3);
    act(() => tile.transport().togglePlay());
    playUntil(tile, AT);
    act(() => tile.transport().togglePlay());

    act(() => tile.transport().followLive());
    const live = tile.screen();
    expect(live.agents).toContain("born-after");
    expect(live.archived).toEqual(["gone-later"]);
    expect(live.office.there).toContain("born-after");
    expect(live.office.archived).toEqual(["gone-later"]);

    act(() => tile.transport().returnToReplay());
    expect(tile.screen()).toEqual(screenAt("building"));
    expect(tile.transport().cursor?.eventId).toBe(feedId(AT));
  });

  it.each(VIEWS)(
    "changes nothing for a row just ahead until the position reaches it, in %s",
    async (officeView) => {
      const feed = await openFeed(FEED);
      const tile = openTile(feed, officeView);
      seek(tile, AT);
      const before = tile.screen();

      // A child of a shown solo, and a member of the team that says nothing.
      arrive(feed, [
        feedRow("late-ahead-ffffffffffff", 0, {
          capturedAt: AT_MS + 500,
          senderAgentId: "kid",
          receiverAgentId: "q-worker",
        }),
      ]);
      expect(tile.screen()).toEqual(before);
      expect(tile.transport().cursor?.eventId).toBe(feedId(AT));

      act(() => tile.transport().stepForward());
      const after = tile.screen();
      expect(after.agents).toEqual([
        "bot",
        ...WORKERS_AT,
        "kid",
        "q-lead",
        "q-mate",
        "q-worker",
        "born-before",
        "born-after",
        "gone-later",
      ]);
      expect(after.archived).toEqual(["gone-later"]);
      expect(after.office).toEqual(AHEAD_REACHED[officeView]);
    },
  );
});

/** Who is drawn once the position reaches the row that was ahead. */
const THERE_AHEAD = [
  "born-after",
  "born-before",
  "bot",
  "gone-later",
  "kid",
  "q-lead",
  "q-mate",
  "q-worker",
  ...WORKERS_AT,
];
// The answer to `w7` comes late and is not here: it waits too.
const SAID_AHEAD = {
  awaiting: ["w1", "w3", "w5", "w7"],
  askedOf: ["bot 4"],
  archived: ["gone-later"],
  miscounted: [],
};
const HQ_BOARDS_AHEAD = [
  'hq-board host-a "HQ" of bot: bot kid q-lead q-mate q-worker w2 w4 w6 w8',
  'hq-board host-b "HQ" of w1: born-after born-before gone-later w1 w3 w5 w7 w9',
];

const AHEAD_REACHED: Readonly<Record<OfficeViewUnderTest, Screen["office"]>> = {
  building: {
    signs: [
      ...HQ_BOARDS_AHEAD,
      'plate host-a "Bullpen · 1 live solos" of null: w8',
      'plate host-a "bot" of bot: bot',
      'plate host-a "q-lead" of q-lead: q-lead q-mate q-worker',
      'plate host-a "w2" of w2: w2 w4',
      'plate host-a "w6" of w6: kid w6',
      'plate host-b "Bullpen · 2 live solos" of null: w7 w9',
      'plate host-b "w1" of w1: w1',
      'plate host-b "w3" of w3: w3 w5',
    ],
    there: THERE_AHEAD,
    ...SAID_AHEAD,
  },
  towers: {
    signs: [
      ...HQ_BOARDS_AHEAD,
      'plate host-a "Solo desks" of null: w8',
      'plate host-a "bot" of bot: bot',
      'plate host-a "q-lead" of q-lead: q-lead q-mate q-worker',
      // `q-worker` came later and sits in a second room of the team's.
      'plate host-a "q-lead" of q-lead: q-lead q-mate q-worker',
      'plate host-a "w2" of w2: w2 w4',
      'plate host-a "w6" of w6: kid w6',
      'plate host-b "Solo desks" of null: born-after born-before gone-later w7 w9',
      'plate host-b "w1" of w1: w1',
      'plate host-b "w3" of w3: w3 w5',
    ],
    there: THERE_AHEAD,
    ...SAID_AHEAD,
  },
};

describe("an older page of a long feed", () => {
  const WORKER_ID = "carded-worker";
  /**
   * Messages to the bot from a sender nothing tells of, more than a picture
   * is drawn from.
   */
  const BETWEEN = Array.from({ length: 2_200 }, (_unused, index) =>
    commGraphMessageOf({
      id: index + 2,
      senderAgentId: "stranger",
      receiverAgentId: "bot",
    }),
  );
  const OLDEST = commGraphMessageOf({
    id: 1,
    senderAgentId: WORKER_ID,
    receiverAgentId: "bot",
  });
  /** The worker writes to an agent of another task. */
  const ACROSS = commGraphMessageOf({
    id: 5_000,
    senderAgentId: WORKER_ID,
    receiverAgentId: "far-away",
    peerEpicId: "epic-peer",
  });
  /** No agent is listed: each one here is known by its card. */
  const LISTED = { chats: [], hostIds: [] };
  const BOT_CARD = stretchCardOf({
    chatId: "bot",
    taskId: EPIC,
    title: "Bot",
    kind: "bot",
  });
  const CARD = stretchCardOf({
    chatId: WORKER_ID,
    taskId: EPIC,
    title: "Worker",
  });

  function cardOf(chatId: string | null, carriesTheWorkers: boolean) {
    if (chatId === "bot") return BOT_CARD;
    return chatId === WORKER_ID && carriesTheWorkers ? CARD : null;
  }

  /**
   * The graph paused on `ACROSS`, over `events`, the worker's card being on
   * the messages of `carded` alone.
   */
  function graphOver(
    events: ReadonlyArray<CommGraphEvent>,
    carded: ReadonlyArray<CommGraphEvent>,
  ) {
    const held = heldFeedOf({
      events,
      position: commGraphCursorForEvent(ACROSS),
      endOf: (event, end) => ({
        isInOtherTask: event === ACROSS && end === "receiver" ? true : null,
        chat: cardOf(
          end === "sender" ? event.senderAgentId : event.receiverAgentId,
          carded.includes(event),
        ),
      }),
    });
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, commGraphCursorForEvent(ACROSS));
    });
    function Graph() {
      const known = useCommGraphKnownAgents(LISTED, held, {
        placedEvents: useCommGraphPicture(EPIC, held, AGENTS).placedEvents,
        readsModels: false,
      });
      const picture = useCommGraphPicture(EPIC, held, {
        nodes: known.placeableNodes,
        namedOnlyIds: known.namedOnlyIds,
        foreignEndOf: known.foreignEndOf,
      });
      return (
        <CommGraphCanvas
          epicId={EPIC}
          tileInstanceId="older-page"
          epicAgents={known.nodes}
          agents={picture.placedAgents}
          agentIds={picture.visibleAgentIds}
          position={held.position}
          events={picture.drawnEvents}
          placedEvents={picture.placedEvents}
          asOfEvents={picture.asOfEvents}
          foreignEndOf={known.foreignEndOf}
          held={held}
          hosts={[]}
          initialHistoryCaughtUp
          playing={false}
          pulse={null}
          pulseKey={null}
          modeToggle={null}
          notice={null}
          view={DEFAULT_COMM_GRAPH_VIEW}
          onCameraChange={() => undefined}
          canJump={() => false}
          onJump={() => undefined}
          canJumpToSender={() => false}
          onJumpToSender={() => undefined}
          canJumpToCreated={() => false}
          onJumpToCreated={() => undefined}
          openerOf={() => null}
        />
      );
    }
    // A stand-in that is not drawn still takes a place in the layout.
    const laidOut = vi.spyOn(dagre.graphlib.Graph.prototype, "setNode");
    render(
      <WithTestQueryClient>
        <TooltipProvider>
          <Graph />
        </TooltipProvider>
      </WithTestQueryClient>,
    );
    const flow = drawnFlow();
    const drawn = {
      nodes: (flow.nodes ?? []).map((node) => String(node.data.name)),
      standInsLaidOut: new Set(
        laidOut.mock.calls
          .map(([id]) => String(id))
          .filter((id) => id.startsWith("peer:")),
      ).size,
      edges: (flow.edges ?? []).map((edge) => String(edge.ariaLabel)),
    };
    laidOut.mockRestore();
    cleanup();
    return drawn;
  }

  it("adds no node, stand-in or line for a worker carded only there", () => {
    const without = graphOver([...BETWEEN, ACROSS], []);

    const withOlder = graphOver([OLDEST, ...BETWEEN, ACROSS], [OLDEST]);

    expect(without).toEqual({
      nodes: ["Bot"],
      edges: [],
      standInsLaidOut: 0,
    });
    expect(withOlder).toEqual(without);
  });

  it("draws the other task's stand-in once the worker's card is in the picture", () => {
    const drawn = graphOver([...BETWEEN, ACROSS], [ACROSS]);

    expect(drawn.nodes).toEqual(["Bot", "Worker", "Task epic-pee"]);
    expect(drawn.edges).toHaveLength(1);
    expect(drawn.standInsLaidOut).toBe(1);
  });
});
