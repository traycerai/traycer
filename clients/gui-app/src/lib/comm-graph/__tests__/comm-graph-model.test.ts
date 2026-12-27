import { describe, expect, it } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  aggregateCommGraphEdges,
  aggregateCommGraphNodeEdges,
  commGraphAgentNodeId,
  commGraphEventNodes,
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPairRows,
  commGraphPeerTaskFallbackLabel,
  commGraphPeerTaskStubs,
  openCommGraphRequests,
} from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphLayoutCovers,
  commGraphTopology,
  layoutCommGraphNodes,
  type CommGraphLayoutNode,
} from "@/lib/comm-graph/comm-graph-layout";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  COLLIDING_LOCAL_IDS,
  PEER_X_EITHER_WAY,
  peerCollision,
} from "@/lib/comm-graph/__tests__/peer-collision-fixture";

function a2a(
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
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

const AGENT_IDS = new Set(["a", "b"]);

describe("commGraphPairRows", () => {
  it.each([
    { what: "a pair without a row", pairId: commGraphPairId("a", "c") },
    {
      what: "a pair with an agent the task has no record of",
      pairId: commGraphPairId("a", "stranger"),
    },
  ])("has nothing for $what", ({ pairId }) => {
    const events = [
      a2a({ id: 1, timestamp: 10 }),
      a2a({ id: 2, timestamp: 20, receiverAgentId: "stranger" }),
    ];

    expect(
      commGraphPairRows(
        events,
        new Set(["a", "b", "c"]),
        pairId,
        commGraphForeignEndAmong(new Set(["a", "b", "c"])),
      ),
    ).toBeNull();
  });
});

describe("aggregateCommGraphEdges", () => {
  it("draws exactly ONE edge for a pair with traffic in both directions", () => {
    // The canvas invariant: two directed curves per pair turn into unreadable
    // spaghetti, so a pair is one undirected edge no matter which way rows go.
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10 }),
        a2a({ id: 2, timestamp: 20 }),
        a2a({ id: 3, timestamp: 30, senderAgentId: "b", receiverAgentId: "a" }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(edges).toHaveLength(1);
    const pair = edges[0];
    expect(pair.id).toBe("1:a:b");
    // Canonical endpoints, so they do not depend on which direction spoke first.
    expect([pair.agentAId, pair.agentBId]).toEqual(["a", "b"]);
    // Last activity is the newest row on the pair in EITHER direction.
    // Both directions interleaved chronologically - the click-through's list.
    expect(pair.events.map((event) => event.id)).toEqual([1, 2, 3]);
  });

  it("draws the lineage edge from a creation row alone - before any message", () => {
    // The whole point of capturing agent_created: a freshly spawned child is
    // linked to its creator at birth, not only once the first message crosses.
    const edges = aggregateCommGraphEdges(
      [
        a2a({
          id: 1,
          timestamp: 10,
          kind: "agent_created",
          responseId: null,
          expectReply: null,
          messageText: null,
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(edges).toHaveLength(1);
    expect(edges[0].id).toBe(commGraphPairId("a", "b"));
    // Pure lineage: nothing here is an unanswered ask.
    expect(edges[0].hasOpenThread).toBe(false);
  });

  it("yields the same pair id whichever direction spoke first", () => {
    const forwardFirst = aggregateCommGraphEdges(
      [a2a({ id: 1, timestamp: 10 })],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );
    const reverseFirst = aggregateCommGraphEdges(
      [a2a({ id: 1, timestamp: 10, senderAgentId: "b", receiverAgentId: "a" })],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(forwardFirst[0].id).toBe(reverseFirst[0].id);
    expect([reverseFirst[0].agentAId, reverseFirst[0].agentBId]).toEqual([
      "a",
      "b",
    ]);
  });

  it("counts notices separately from messages", () => {
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10 }),
        a2a({
          id: 2,
          timestamp: 20,
          kind: "a2a_notice",
          noticeReason: "turn-ended",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    // Both kinds land on the pair, uncollapsed - the detail view labels each
    // row for itself.
    expect(edges[0].events.map((event) => event.kind)).toEqual([
      "a2a_message",
      "a2a_notice",
    ]);
  });

  it("dashes the pair when EITHER direction is waiting on a reply", () => {
    // The edge says "this conversation has an unanswered ask"; which way it
    // points is the detail view's job, and it keeps that per direction.
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10 }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "b",
          receiverAgentId: "a",
          expectReply: true,
          responseId: "r-b",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    // One edge, dashed because the B→A direction is waiting - the edge says
    // "this conversation has an unanswered ask" and the rows say which way.
    expect(edges).toHaveLength(1);
    expect(edges[0].hasOpenThread).toBe(true);
  });

  it("marks an expectReply send with no later reply as an open thread", () => {
    const edges = aggregateCommGraphEdges(
      [a2a({ id: 1, timestamp: 10, expectReply: true, responseId: "r1" })],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(edges[0].hasOpenThread).toBe(true);
  });

  it("closes the thread once a later reply carries its responseId", () => {
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10, expectReply: true, responseId: "r1" }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "b",
          receiverAgentId: "a",
          inReplyTo: "r1",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(
      edges.find((edge) => edge.id === commGraphPairId("a", "b"))
        ?.hasOpenThread,
    ).toBe(false);
  });

  it("re-opens a reused responseId when every row shares one timestamp", () => {
    // Request, reply, and a re-opening request routinely land in the same
    // millisecond. Wall clock alone cannot order them; the host's monotonic row
    // id can, and both ends of an A2A exchange live on one host.
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 100, expectReply: true, responseId: "r1" }),
        a2a({
          id: 2,
          timestamp: 100,
          senderAgentId: "b",
          receiverAgentId: "a",
          inReplyTo: "r1",
        }),
        a2a({ id: 3, timestamp: 100, expectReply: true, responseId: "r1" }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(
      edges.find((edge) => edge.id === commGraphPairId("a", "b"))
        ?.hasOpenThread,
    ).toBe(true);
  });

  it("closes a same-timestamp request that its reply follows by row id", () => {
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 100, expectReply: true, responseId: "r1" }),
        a2a({
          id: 2,
          timestamp: 100,
          senderAgentId: "b",
          receiverAgentId: "a",
          inReplyTo: "r1",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(
      edges.find((edge) => edge.id === commGraphPairId("a", "b"))
        ?.hasOpenThread,
    ).toBe(false);
  });

  it("does not let one host's reply close another host's identical responseId", () => {
    // Response ids are host-local, and row ids are not comparable across hosts.
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 100, expectReply: true, responseId: "r1" }),
        a2a({
          id: 9,
          timestamp: 200,
          hostId: "host-b",
          senderAgentId: "b",
          receiverAgentId: "a",
          inReplyTo: "r1",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(
      edges.find((edge) => edge.id === commGraphPairId("a", "b"))
        ?.hasOpenThread,
    ).toBe(true);
  });

  it("re-opens a reused responseId when the newest send is unanswered", () => {
    // `responseId` is reused across a directed pair, so "has a reply somewhere"
    // is not enough - the reply must be LATER than the send.
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10, expectReply: true, responseId: "r1" }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "b",
          receiverAgentId: "a",
          inReplyTo: "r1",
        }),
        a2a({ id: 3, timestamp: 30, expectReply: true, responseId: "r1" }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(
      edges.find((edge) => edge.id === commGraphPairId("a", "b"))
        ?.hasOpenThread,
    ).toBe(true);
  });

  it("skips rows whose endpoints have no node to attach to", () => {
    const edges = aggregateCommGraphEdges(
      [a2a({ id: 1, timestamp: 10, receiverAgentId: "ghost" })],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );

    expect(edges).toEqual([]);
  });
});

describe("commGraphPeerTaskStubs", () => {
  const LOCAL_AGENT_IDS = new Set(["a", "b"]);

  it("stubs the foreign sender on a receiver-task row, and the foreign receiver on a sender-task mirror row", () => {
    // Two independent cross-task exchanges, seen from THIS task's log: one
    // where a foreign agent messaged a local one, and one where a local agent
    // messaged a foreign one. Each names its own foreign endpoint.
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "foreign-1",
          receiverAgentId: "a",
          peerEpicId: "epic-x",
        }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "b",
          receiverAgentId: "foreign-2",
          peerEpicId: "epic-y",
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([
      { nodeId: "peer:6:epic-x:foreign-1", peerEpicId: "epic-x" },
      { nodeId: "peer:6:epic-y:foreign-2", peerEpicId: "epic-y" },
    ]);
  });

  it("keeps one stub for a foreign agent named on several rows", () => {
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "foreign-1",
          receiverAgentId: "a",
          peerEpicId: "epic-x",
        }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "foreign-1",
          receiverAgentId: "b",
          peerEpicId: "epic-x",
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([
      { nodeId: "peer:6:epic-x:foreign-1", peerEpicId: "epic-x" },
    ]);
  });

  it("ignores rows with no peerEpicId - a same-task row names no foreign task", () => {
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "a",
          receiverAgentId: "b",
          peerEpicId: null,
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([]);
  });

  it("never stubs an id that is one of this task's own agents", () => {
    // A cross-task row whose endpoints both happen to resolve locally (should
    // not occur in practice, but the guard is what makes that safe) produces
    // no stub at all - a real agent id is never shadowed by a stand-in.
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "a",
          receiverAgentId: "b",
          peerEpicId: "epic-x",
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([]);
  });

  it("stubs neither end when BOTH are missing from this task's agents", () => {
    // The local end can be missing for ordinary reasons - the agent was
    // deleted, or the record feed has not caught up with the event feed - and
    // then both ends of a cross-task row look foreign. Stubbing them both drew
    // the LOCAL agent as living in the other task, under that task's title and
    // behind a button that opens it. With nothing to tell the two apart, the
    // row contributes no stub at all.
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "foreign-1",
          receiverAgentId: "deleted-local",
          peerEpicId: "epic-x",
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([]);
  });

  it("still stubs the foreign end of a later row once the local end is known", () => {
    // The lagging-feed case resolves itself: the row that could not be placed
    // contributes nothing, and the next row naming a local end places its
    // foreign partner normally. One unplaceable row does not poison the rest.
    const stubs = commGraphPeerTaskStubs(
      [
        a2a({
          id: 1,
          timestamp: 10,
          senderAgentId: "foreign-1",
          receiverAgentId: "not-yet-known",
          peerEpicId: "epic-x",
        }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "foreign-1",
          receiverAgentId: "a",
          peerEpicId: "epic-x",
        }),
      ],
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(stubs).toEqual([
      { nodeId: "peer:6:epic-x:foreign-1", peerEpicId: "epic-x" },
    ]);
  });

  it("folds a cross-task row onto an edge once the stub id is added to the drawable set", () => {
    // The whole point of the stand-in: with its id added to the set
    // `aggregateCommGraphNodeEdges` draws over, the cross-task row is no longer
    // skipped as an edge to nowhere.
    const events = [
      a2a({
        id: 1,
        timestamp: 10,
        senderAgentId: "foreign-1",
        receiverAgentId: "a",
        peerEpicId: "epic-x",
      }),
    ];
    const stubs = commGraphPeerTaskStubs(
      events,
      LOCAL_AGENT_IDS,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );
    const drawableIds = new Set([
      "agent:a",
      "agent:b",
      ...stubs.map((stub) => stub.nodeId),
    ]);

    const edges = aggregateCommGraphNodeEdges(
      events,
      LOCAL_AGENT_IDS,
      drawableIds,
      commGraphForeignEndAmong(LOCAL_AGENT_IDS),
    );

    expect(edges).toHaveLength(1);
    expect([edges[0].agentAId, edges[0].agentBId]).toEqual([
      "agent:a",
      "peer:6:epic-x:foreign-1",
    ]);
  });
});

describe("commGraphPairId", () => {
  it.each([
    [
      ["a", "b<->c"],
      ["a<->b", "c"],
    ],
    [
      ["1:a", "b"],
      ["1", "a:b"],
    ],
  ])("tells the pair %j from the pair %j", (first, second) => {
    expect(commGraphPairId(first[0], first[1])).not.toBe(
      commGraphPairId(second[0], second[1]),
    );
  });
});

describe("cross-task stand-ins", () => {
  const LOCAL = new Set(["a", "b"]);
  const FROM_B = a2a({
    id: 1,
    timestamp: 10,
    senderAgentId: "x",
    receiverAgentId: "a",
    peerEpicId: "B",
  });
  const FROM_C = a2a({
    id: 2,
    timestamp: 20,
    senderAgentId: "x",
    receiverAgentId: "a",
    peerEpicId: "C",
  });

  /** The edges over this task's agents and the stand-ins `events` call for. */
  function edgesWithStandIns(events: ReadonlyArray<CommGraphEvent>) {
    const stubs = commGraphPeerTaskStubs(
      events,
      LOCAL,
      commGraphForeignEndAmong(LOCAL),
    );
    return {
      stubs,
      edges: aggregateCommGraphNodeEdges(
        events,
        LOCAL,
        new Set(["agent:a", "agent:b", ...stubs.map((stub) => stub.nodeId)]),
        commGraphForeignEndAmong(LOCAL),
      ),
    };
  }

  it.each([
    ["B then C", [FROM_B, FROM_C]],
    ["C then B", [FROM_C, FROM_B]],
  ])(
    "gives the same agent id in two tasks a stand-in and an edge each, %s",
    (_order, events) => {
      const { stubs, edges } = edgesWithStandIns(events);

      expect(stubs.map((stub) => stub.peerEpicId)).toEqual(["B", "C"]);
      expect(edges).toHaveLength(2);
      expect(
        stubs.map(
          (stub) =>
            edges.find(
              (edge) => edge.id === commGraphPairId("agent:a", stub.nodeId),
            )?.events,
        ),
      ).toEqual([[FROM_B], [FROM_C]]);
    },
  );

  it.each([
    ["both ends in this task", "a", "b"],
    ["neither end in this task", "x", "y"],
  ])(
    "keeps the recorded ends of a row with %s",
    (_case, senderAgentId, receiverAgentId) => {
      const row = a2a({
        id: 1,
        timestamp: 10,
        senderAgentId,
        receiverAgentId,
        peerEpicId: "B",
      });

      expect(commGraphEventNodes(row, commGraphForeignEndAmong(LOCAL))).toEqual(
        {
          senderAgentId: `agent:${senderAgentId}`,
          receiverAgentId: `agent:${receiverAgentId}`,
        },
      );
      expect(
        commGraphPeerTaskStubs([row], LOCAL, commGraphForeignEndAmong(LOCAL)),
      ).toEqual([]);
    },
  );

  it("lays a stand-in out beside the agent its rows run to", () => {
    const [{ nodeId }] = commGraphPeerTaskStubs(
      [FROM_B],
      LOCAL,
      commGraphForeignEndAmong(LOCAL),
    );

    const topology = commGraphTopology(
      [{ id: "a", parentId: null, createdAt: 1 }],
      [{ nodeId, peerEpicId: "B" }],
      [FROM_B],
      commGraphForeignEndAmong(LOCAL),
    );

    expect(Array.from(topology.pairs.keys())).toEqual([
      commGraphPairId("agent:a", nodeId),
    ]);
  });

  it("keeps an unknown sender naming no task off the stand-in for that id", () => {
    const sameTask = a2a({
      id: 3,
      timestamp: 30,
      senderAgentId: "x",
      receiverAgentId: "a",
      peerEpicId: null,
    });

    const { edges } = edgesWithStandIns([FROM_B, sameTask]);

    expect(edges.map((edge) => edge.events)).toEqual([[FROM_B]]);
  });
});

describe("a row whose foreign end is told", () => {
  const LOCAL = new Set(["a", "b"]);
  /** Both ids exist here; the sender the row means is the other task's. */
  const ROW = a2a({ id: 1, timestamp: 10, peerEpicId: "B" });
  const toldSender = () => "sender" as const;
  const STAND_IN = "peer:1:B:a";

  it("has no stand-in while the local agent is not known", () => {
    const row = a2a({
      id: 1,
      timestamp: 10,
      senderAgentId: "x",
      receiverAgentId: "not-known",
      peerEpicId: "B",
    });

    expect(commGraphPeerTaskStubs([row], LOCAL, toldSender)).toEqual([]);
  });

  it("runs to the stand-in between two ids that both exist here", () => {
    expect(commGraphPeerTaskStubs([ROW], LOCAL, toldSender)).toEqual([
      { nodeId: STAND_IN, peerEpicId: "B" },
    ]);
    expect(commGraphEventNodes(ROW, toldSender)).toEqual({
      senderAgentId: STAND_IN,
      receiverAgentId: "agent:b",
    });
  });

  it("draws its edge to the stand-in", () => {
    const edges = aggregateCommGraphNodeEdges(
      [ROW],
      LOCAL,
      new Set(["agent:a", "agent:b", STAND_IN]),
      toldSender,
    );

    expect(edges.map((edge) => edge.id)).toEqual([
      commGraphPairId("agent:b", STAND_IN),
    ]);
  });

  it("lays the stand-in out beside the local agent", () => {
    const topology = commGraphTopology(
      [
        { id: "a", parentId: null, createdAt: 1 },
        { id: "b", parentId: null, createdAt: 2 },
      ],
      [{ nodeId: STAND_IN, peerEpicId: "B" }],
      [ROW],
      toldSender,
    );

    expect(Array.from(topology.pairs.keys())).toEqual([
      commGraphPairId("agent:b", STAND_IN),
    ]);
  });
});

describe("commGraphPeerTaskFallbackLabel", () => {
  it("labels a peer task by the first 8 characters of its id", () => {
    expect(commGraphPeerTaskFallbackLabel("epic-peer-123456789")).toBe(
      "Task epic-pee",
    );
  });
});

describe("layoutCommGraphNodes", () => {
  function agent(
    id: string,
    parentId: string | null,
    createdAt: number,
  ): CommGraphAgentNode {
    return {
      id,
      kind: "chat",
      name: id,
      hostId: "host-a",
      parentId,
      harnessId: null,
      model: null,
      archivedAt: null,
      archived: false,
      createdAt,
    };
  }

  it("ranks children below their creator", () => {
    // Lineage is a layout constraint, never a drawn edge - this is the only
    // place it shows up on the canvas.
    const positions = layoutCommGraphNodes(
      [
        agent("root", null, 1),
        agent("child", "root", 2),
        agent("grandchild", "child", 3),
      ],
      [],
    );

    expect(positions.get("child")?.y).toBeGreaterThan(
      positions.get("root")?.y ?? 0,
    );
    expect(positions.get("grandchild")?.y).toBeGreaterThan(
      positions.get("child")?.y ?? 0,
    );
  });

  it("pulls conversing agents together rather than leaving them at opposite ends", () => {
    // Two lineage siblings, only one of which talks to the third agent. Feeding
    // the pair edge to the layout is what stops the talkers reading as
    // unrelated - the old hand-rolled pass placed by lineage order alone.
    const nodes = [
      agent("root", null, 1),
      agent("far", "root", 2),
      agent("near", "root", 3),
      agent("talker", null, 4),
    ];
    const withPair = layoutCommGraphNodes(nodes, [
      { agentAId: "near", agentBId: "talker" },
    ]);

    const nearGap = Math.abs(
      (withPair.get("near")?.x ?? 0) - (withPair.get("talker")?.x ?? 0),
    );
    const farGap = Math.abs(
      (withPair.get("far")?.x ?? 0) - (withPair.get("talker")?.x ?? 0),
    );
    expect(nearGap).toBeLessThan(farGap);
  });

  it("places an identical topology identically, whatever order the pairs arrived in", () => {
    // The aggregation yields pairs in Map insertion order - "whichever spoke
    // first" - so a late row on an existing pair can reorder the layout input
    // for a graph that has not actually changed. Positions must not move under
    // the user because of that.
    const nodes = [
      agent("root", null, 1),
      agent("b", "root", 2),
      agent("c", "root", 3),
    ];
    const oneOrder = layoutCommGraphNodes(nodes, [
      { agentAId: "b", agentBId: "c" },
      { agentAId: "root", agentBId: "c" },
    ]);
    const otherOrder = layoutCommGraphNodes(nodes, [
      { agentAId: "root", agentBId: "c" },
      { agentAId: "b", agentBId: "c" },
    ]);

    for (const id of ["root", "b", "c"]) {
      expect(oneOrder.get(id)).toEqual(otherOrder.get(id));
    }
  });

  it("terminates on a parentId cycle instead of hanging", () => {
    const positions = layoutCommGraphNodes(
      [agent("a", "b", 1), agent("b", "a", 2)],
      [],
    );

    expect(positions.size).toBe(2);
  });
});

describe("commGraphTopology", () => {
  const ROOT: CommGraphLayoutNode = { id: "a", parentId: null, createdAt: 1 };
  const CHILD: CommGraphLayoutNode = { id: "b", parentId: "a", createdAt: 2 };
  const OTHER: CommGraphLayoutNode = { id: "c", parentId: null, createdAt: 3 };
  const NODES = [ROOT, CHILD, OTHER];
  const AB = a2a({ id: 1, timestamp: 10 });
  const AC = a2a({ id: 2, timestamp: 20, receiverAgentId: "c" });
  const BC = a2a({
    id: 3,
    timestamp: 30,
    senderAgentId: "b",
    receiverAgentId: "c",
  });
  const FOREIGN_END_OF = commGraphForeignEndAmong(new Set(["a", "b", "c"]));
  const HELD = commGraphTopology(NODES, [], [AB, AC], FOREIGN_END_OF);

  it("names a pair's endpoints the same way whoever spoke first", () => {
    const topology = commGraphTopology(
      NODES,
      [],
      [a2a({ id: 1, timestamp: 10, senderAgentId: "b", receiverAgentId: "a" })],
      FOREIGN_END_OF,
    );

    expect(Array.from(topology.pairs)).toEqual([
      [
        commGraphPairId("agent:a", "agent:b"),
        { agentAId: "agent:a", agentBId: "agent:b" },
      ],
    ]);
  });

  it("covers the same nodes and pairs in another order", () => {
    const swapped = commGraphTopology(
      [OTHER, CHILD, ROOT],
      [],
      [AC, AB],
      FOREIGN_END_OF,
    );

    expect(commGraphLayoutCovers(HELD, swapped)).toBe(true);
  });

  it.each([
    [
      "a changed parent",
      commGraphTopology(
        [ROOT, { ...CHILD, parentId: null }, OTHER],
        [],
        [AB, AC],
        FOREIGN_END_OF,
      ),
    ],
    [
      "a changed creation time",
      commGraphTopology(
        [ROOT, { ...CHILD, createdAt: 4 }, OTHER],
        [],
        [AB, AC],
        FOREIGN_END_OF,
      ),
    ],
    ["a new pair", commGraphTopology(NODES, [], [AB, AC, BC], FOREIGN_END_OF)],
    [
      "another pair in place of one",
      commGraphTopology(NODES, [], [AB, BC], FOREIGN_END_OF),
    ],
  ])("does not cover %s", (_change, next) => {
    expect(commGraphLayoutCovers(HELD, next)).toBe(false);
  });

  it("does not cover a new node", () => {
    const smaller = commGraphTopology([ROOT, CHILD], [], [AB], FOREIGN_END_OF);

    expect(
      commGraphLayoutCovers(
        smaller,
        commGraphTopology(NODES, [], [AB], FOREIGN_END_OF),
      ),
    ).toBe(false);
  });

  it("covers a pair gone", () => {
    expect(
      commGraphLayoutCovers(
        HELD,
        commGraphTopology(NODES, [], [AB], FOREIGN_END_OF),
      ),
    ).toBe(true);
  });

  it("covers a node gone", () => {
    // `OTHER` is in no pair here, so the pairs are alike and only the nodes
    // differ.
    const withOther = commGraphTopology(NODES, [], [AB], FOREIGN_END_OF);
    const without = commGraphTopology([ROOT, CHILD], [], [AB], FOREIGN_END_OF);

    expect(commGraphLayoutCovers(withOther, without)).toBe(true);
  });
});

/**
 * ADDENDUM 7: an edge carries no statistics - its one adornment is the
 * "awaiting reply" chip (plus dashing), and this flag is the whole of what
 * decides it. React Flow edges do not mount in jsdom, so the flag is where that
 * behaviour is pinned; the chip's own rendering is a dev-app check.
 */
describe("open-thread lifecycle - the edge's only adornment", () => {
  it("leaves a settled pair with nothing to show", () => {
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10 }),
        a2a({ id: 2, timestamp: 20, senderAgentId: "b", receiverAgentId: "a" }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );
    expect(edges[0].hasOpenThread).toBe(false);
  });

  it("marks the pair while a reply is owed", () => {
    const edges = aggregateCommGraphEdges(
      [a2a({ id: 1, timestamp: 10, expectReply: true, responseId: "r9" })],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );
    expect(edges[0].hasOpenThread).toBe(true);
  });

  it("clears it once the reply lands, so the chip disappears", () => {
    const edges = aggregateCommGraphEdges(
      [
        a2a({ id: 1, timestamp: 10, expectReply: true, responseId: "r9" }),
        a2a({
          id: 2,
          timestamp: 20,
          senderAgentId: "b",
          receiverAgentId: "a",
          responseId: "r9",
          inReplyTo: "r9",
        }),
      ],
      AGENT_IDS,
      commGraphForeignEndAmong(AGENT_IDS),
    );
    expect(edges[0].hasOpenThread).toBe(false);
  });
});

/**
 * A cloud row: `ingestVersion` is the order it reached the cloud in, which need
 * not be the order the two were sent in.
 */
function sent(
  eventId: string,
  timestamp: number,
  ingestVersion: number,
  overrides: Partial<CommGraphEvent>,
): CommGraphEvent {
  return a2a({
    id: ingestVersion,
    timestamp,
    eventId,
    ingestVersion,
    ...overrides,
  });
}

const ASK: Partial<CommGraphEvent> = { expectReply: true, responseId: "r1" };
const ANSWER: Partial<CommGraphEvent> = {
  senderAgentId: "b",
  receiverAgentId: "a",
  inReplyTo: "r1",
};

describe("whether an ask is open goes by when its thread's messages were sent", () => {
  const THREADS: ReadonlyArray<{
    readonly thread: string;
    readonly rows: ReadonlyArray<CommGraphEvent>;
    readonly open: ReadonlyArray<string>;
  }> = [
    {
      thread: "answered later, by a reply that was uploaded first",
      rows: [sent("e1", 100, 11, ASK), sent("e2", 200, 10, ANSWER)],
      open: [],
    },
    {
      thread: "asked after a reply that was uploaded last",
      rows: [sent("e1", 200, 10, ASK), sent("e2", 100, 11, ANSWER)],
      open: ["e1"],
    },
    {
      thread: "asked again after the answer, and uploaded before it",
      rows: [
        sent("e1", 100, 10, ASK),
        sent("e2", 200, 12, ANSWER),
        sent("e3", 300, 11, ASK),
      ],
      open: ["e3"],
    },
    {
      thread: "asked again before the answer, and uploaded after it",
      rows: [
        sent("e1", 100, 10, ASK),
        sent("e2", 300, 11, ANSWER),
        sent("e3", 200, 12, ASK),
      ],
      open: [],
    },
    {
      thread: "replied to twice, the later reply uploaded first",
      rows: [
        sent("e1", 200, 10, ASK),
        sent("e2", 100, 12, ANSWER),
        sent("e3", 300, 11, ANSWER),
      ],
      open: [],
    },
    {
      thread: "answered in the same millisecond, by the higher event id",
      rows: [sent("e1", 100, 11, ASK), sent("e2", 100, 10, ANSWER)],
      open: [],
    },
    {
      thread: "asked in the same millisecond, by the higher event id",
      rows: [sent("e2", 100, 10, ASK), sent("e1", 100, 11, ANSWER)],
      open: ["e2"],
    },
  ];

  describe.each(THREADS)("$thread", ({ rows, open }) => {
    it.each([
      { order: "as listed", given: rows },
      { order: "the other way round", given: [...rows].reverse() },
    ])("is read the same from rows given $order", ({ given }) => {
      expect(openCommGraphRequests(given).map((row) => row.eventId)).toEqual(
        open,
      );
      expect(
        aggregateCommGraphEdges(
          given,
          AGENT_IDS,
          commGraphForeignEndAmong(AGENT_IDS),
        ).map((edge) => edge.hasOpenThread),
      ).toEqual([open.length > 0]);
    });
  });
});

/** A local agent may hold, as its id, what reads as a stand-in's. */
describe("an agent's id spelled like a stand-in's node id", () => {
  const LOOKALIKE = "peer:1:B:x";
  const LOCAL = new Set(["a", LOOKALIKE]);
  const LOCAL_PAIR = a2a({
    id: 1,
    timestamp: 10,
    senderAgentId: LOOKALIKE,
    receiverAgentId: "a",
  });
  const FROM_TASK_B = a2a({
    id: 2,
    timestamp: 20,
    senderAgentId: "x",
    receiverAgentId: "a",
    peerEpicId: "B",
  });
  const ROWS = [LOCAL_PAIR, FROM_TASK_B];
  const STAND_INS = [{ nodeId: "peer:1:B:x", peerEpicId: "B" }];

  it("keeps the local agent's node apart from the stand-in", () => {
    expect(commGraphAgentNodeId(LOOKALIKE)).toBe("agent:peer:1:B:x");
    expect(
      commGraphPeerTaskStubs(ROWS, LOCAL, commGraphForeignEndAmong(LOCAL)),
    ).toEqual(STAND_INS);
  });

  it("gives the graph an edge for each, with its own row", () => {
    const edges = aggregateCommGraphNodeEdges(
      ROWS,
      LOCAL,
      new Set(["agent:a", "agent:peer:1:B:x", "peer:1:B:x"]),
      commGraphForeignEndAmong(LOCAL),
    );

    expect(
      edges.map(({ agentAId, agentBId, events }) => ({
        agentAId,
        agentBId,
        events,
      })),
    ).toEqual([
      {
        agentAId: "agent:a",
        agentBId: "agent:peer:1:B:x",
        events: [LOCAL_PAIR],
      },
      { agentAId: "agent:a", agentBId: "peer:1:B:x", events: [FROM_TASK_B] },
    ]);
  });

  it("lays out three nodes and two pairs, a child under its parent's node", () => {
    const topology = commGraphTopology(
      [
        { id: "a", parentId: null, createdAt: 1 },
        { id: LOOKALIKE, parentId: "a", createdAt: 2 },
      ],
      STAND_INS,
      ROWS,
      commGraphForeignEndAmong(LOCAL),
    );

    expect(topology.nodes).toEqual([
      { id: "agent:a", parentId: null, createdAt: 1 },
      { id: "agent:peer:1:B:x", parentId: "agent:a", createdAt: 2 },
      {
        id: "peer:1:B:x",
        parentId: null,
        createdAt: Number.POSITIVE_INFINITY,
      },
    ]);
    expect(Array.from(topology.pairs.values())).toEqual([
      { agentAId: "agent:a", agentBId: "agent:peer:1:B:x" },
      { agentAId: "agent:a", agentBId: "peer:1:B:x" },
    ]);
  });

  it("gives the office, which draws agents alone, the local pair's edge only", () => {
    const edges = aggregateCommGraphEdges(
      ROWS,
      LOCAL,
      commGraphForeignEndAmong(LOCAL),
    );

    expect(edges.map((edge) => edge.events)).toEqual([[LOCAL_PAIR]]);
    expect([edges[0].agentAId, edges[0].agentBId]).toEqual(["a", LOOKALIKE]);
  });

  it("draws one edge between the two local agents when both are in this task, whatever task the row names", () => {
    const row = a2a({
      id: 3,
      timestamp: 30,
      senderAgentId: LOOKALIKE,
      receiverAgentId: "a",
      peerEpicId: "B",
    });

    expect(
      aggregateCommGraphNodeEdges(
        [row],
        LOCAL,
        new Set(["agent:a", "agent:peer:1:B:x"]),
        commGraphForeignEndAmong(LOCAL),
      ).map((edge) => edge.id),
    ).toEqual([commGraphPairId("agent:a", "agent:peer:1:B:x")]);
    expect(
      aggregateCommGraphEdges(
        [row],
        LOCAL,
        commGraphForeignEndAmong(LOCAL),
      ).map((edge) => edge.id),
    ).toEqual([commGraphPairId("a", LOOKALIKE)]);
  });

  it("has no node for an end a row does not name", () => {
    const row = a2a({ id: 4, timestamp: 40, senderAgentId: null });

    expect(
      commGraphEventNodes(row, commGraphForeignEndAmong(new Set(["b"]))),
    ).toEqual({
      senderAgentId: null,
      receiverAgentId: "agent:b",
    });
    expect(
      commGraphEventNodes(
        a2a({ id: 5, timestamp: 50, receiverAgentId: null }),
        commGraphForeignEndAmong(LOCAL),
      ),
    ).toEqual({ senderAgentId: "agent:a", receiverAgentId: null });
  });
});

describe("a message with another task's agent of a local agent's id", () => {
  it.each(PEER_X_EITHER_WAY)(
    "makes no line or pair between the two local agents, $way",
    ({ foreign }) => {
      const { message, foreignEndOf } = peerCollision(foreign);
      const events = [message({ id: 1 })];

      expect(
        aggregateCommGraphEdges(events, COLLIDING_LOCAL_IDS, foreignEndOf),
      ).toEqual([]);
      expect(
        commGraphPairRows(
          events,
          COLLIDING_LOCAL_IDS,
          commGraphPairId("X", "B"),
          foreignEndOf,
        ),
      ).toBeNull();
    },
  );
});
