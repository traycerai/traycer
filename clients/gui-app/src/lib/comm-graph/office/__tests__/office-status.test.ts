import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import { describe, expect, it } from "vitest";
import type { AgentActivityTier } from "@/lib/agent-activity";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  OFFICE_STATUS_IS_HOT,
  isOfficeHotStatus,
  officeAgentStatuses,
  officeOpenRequestCounts,
} from "@/lib/comm-graph/office/office-status";
import {
  COLLIDING_LOCAL_IDS,
  PEER_X_EITHER_WAY,
  peerCollision,
} from "@/lib/comm-graph/__tests__/peer-collision-fixture";

function event(
  overrides: Partial<CommGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): CommGraphEvent {
  return {
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "alpha",
    receiverAgentId: "beta",
    responseId: "thread-1",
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

const ALPHA = { id: "alpha", archivedAt: null };
const BETA = { id: "beta", archivedAt: null };
const ARCHIVED_AT = 500;
const ARCHIVED_ALPHA = { id: "alpha", archivedAt: ARCHIVED_AT };

const NO_TIERS: ReadonlyMap<string, AgentActivityTier> = new Map();
const NO_ATTENTION: ReadonlySet<string> = new Set<string>();
const NO_FAILURE: ReadonlySet<string> = new Set<string>();
const NO_FOREIGN_END: CommGraphForeignEndOf = () => null;
const BOTH_VISIBLE: ReadonlySet<string> = new Set(["alpha", "beta"]);

describe("officeAgentStatuses", () => {
  it("reports idle for an agent with nothing going on", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("idle");
    expect(statuses.get("beta")).toBe("idle");
  });

  it("marks the SENDER of an unanswered request as awaiting", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("awaiting");
    // The receiver owes an answer; it is not the one waiting for one.
    expect(statuses.get("beta")).toBe("idle");
  });

  it("clears awaiting once the thread is answered", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [
        event({ id: 1, timestamp: 10, expectReply: true }),
        event({
          id: 2,
          timestamp: 11,
          senderAgentId: "beta",
          receiverAgentId: "alpha",
          inReplyTo: "thread-1",
        }),
      ],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("idle");
  });

  it("re-opens awaiting when the thread is asked again after a reply", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [
        event({ id: 1, timestamp: 10, expectReply: true }),
        event({
          id: 2,
          timestamp: 11,
          senderAgentId: "beta",
          receiverAgentId: "alpha",
          inReplyTo: "thread-1",
        }),
        event({ id: 3, timestamp: 12, expectReply: true }),
      ],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("awaiting");
  });

  it("puts a failure above every other reading, attention included", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: null,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([["alpha", "turn"]]),
      attentionAgentIds: new Set(["alpha"]),
      failureAgentIds: new Set(["alpha"]),
    });

    expect(statuses.get("alpha")).toBe("failure");
  });

  it("leaves this moment's failure, attention and turn out of the past", () => {
    // These live signals have no recorded history. Only the event prefix
    // can still tell us who was awaiting a reply.
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: 20,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([["beta", "turn"]]),
      attentionAgentIds: new Set(["beta"]),
      failureAgentIds: new Set(["beta"]),
    });

    expect(statuses.get("alpha")).toBe("awaiting");
    expect(statuses.get("beta")).toBe("idle");
  });

  it("has nothing to say about a failure on an agent off the floor", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [],
      visibleAgentIds: new Set(["beta"]),
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: new Set(["alpha"]),
    });

    expect(statuses.has("alpha")).toBe(false);
    expect(statuses.get("beta")).toBe("idle");
  });

  it("puts attention above every other reading", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA],
      cursorMs: null,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([["alpha", "turn"]]),
      attentionAgentIds: new Set(["alpha"]),
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("attention");
  });

  it("ranks awaiting above an active turn", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA],
      cursorMs: null,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([["alpha", "turn"]]),
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("awaiting");
  });

  it("separates a turn from background work", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([
        ["alpha", "turn"],
        ["beta", "background"],
      ]),
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("working");
    expect(statuses.get("beta")).toBe("background");
  });

  it("shows archived over background and idle, but never over a turn", () => {
    const quiet = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });
    expect(quiet.get("alpha")).toBe("archived");

    const background = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([
        ["alpha", "background"],
      ]),
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });
    expect(background.get("alpha")).toBe("archived");

    // An archived agent should not be mid-turn; if the record says it is, the
    // floor shows what the record says rather than hiding it.
    const working = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: new Map<string, AgentActivityTier>([["alpha", "turn"]]),
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });
    expect(working.get("alpha")).toBe("working");
  });

  // Apply archival at its timestamp so status agrees with the scene
  // when the cursor moves back before that moment.
  it("does not call an agent archived before it was archived", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: ARCHIVED_AT - 1,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("idle");
  });

  it("calls it archived from the moment it was archived", () => {
    const atTheMoment = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: ARCHIVED_AT,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });
    // The boundary is inclusive, the same way the scene's is.
    expect(atTheMoment.get("alpha")).toBe("archived");

    const after = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: ARCHIVED_AT + 1,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });
    expect(after.get("alpha")).toBe("archived");
  });

  it("calls it archived on a live floor, where there is no cursor", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ARCHIVED_ALPHA],
      cursorMs: null,
      events: [],
      visibleAgentIds: BOTH_VISIBLE,
      activityTiers: NO_TIERS,
      attentionAgentIds: NO_ATTENTION,
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.get("alpha")).toBe("archived");
  });

  it("never calls a live record archived, wherever the cursor is", () => {
    for (const cursorMs of [null, 0, ARCHIVED_AT, Number.MAX_SAFE_INTEGER]) {
      const statuses = officeAgentStatuses({
        foreignEndOf: NO_FOREIGN_END,
        agents: [ALPHA],
        cursorMs,
        events: [],
        visibleAgentIds: BOTH_VISIBLE,
        activityTiers: NO_TIERS,
        attentionAgentIds: NO_ATTENTION,
        failureAgentIds: NO_FAILURE,
      });
      expect(statuses.get("alpha"), String(cursorMs)).toBe("idle");
    }
  });

  it("keeps an archived agent awaiting the answer it asked for", () => {
    const statusAt = (
      cursorMs: number | null,
      events: ReadonlyArray<CommGraphEvent>,
    ) =>
      officeAgentStatuses({
        foreignEndOf: NO_FOREIGN_END,
        agents: [ARCHIVED_ALPHA],
        cursorMs,
        events,
        visibleAgentIds: BOTH_VISIBLE,
        activityTiers: NO_TIERS,
        attentionAgentIds: NO_ATTENTION,
        failureAgentIds: NO_FAILURE,
      }).get("alpha");
    const asked = [event({ id: 1, timestamp: 100, expectReply: true })];

    for (const cursorMs of [ARCHIVED_AT, null]) {
      expect(statusAt(cursorMs, asked), String(cursorMs)).toBe("awaiting");
      // The archive does apply at this moment; only the request outranks it.
      expect(statusAt(cursorMs, []), String(cursorMs)).toBe("archived");
    }
  });

  it("has nothing to say about an agent that does not exist yet", () => {
    const statuses = officeAgentStatuses({
      foreignEndOf: NO_FOREIGN_END,
      agents: [ALPHA, BETA],
      cursorMs: null,
      events: [event({ id: 1, timestamp: 10, expectReply: true })],
      visibleAgentIds: new Set(["beta"]),
      activityTiers: new Map<string, AgentActivityTier>([["alpha", "turn"]]),
      attentionAgentIds: new Set(["alpha"]),
      failureAgentIds: NO_FAILURE,
    });

    expect(statuses.has("alpha")).toBe(false);
    // The open request's sender is off the floor, so nobody inherits its wait.
    expect(statuses.get("beta")).toBe("idle");
  });
});

describe("a request and a reply that reached the cloud the other way round", () => {
  const reached = { first: { ingestVersion: 2 }, second: { ingestVersion: 1 } };
  const request = { expectReply: true };
  const reply = {
    senderAgentId: "beta",
    receiverAgentId: "alpha",
    responseId: null,
    inReplyTo: "thread-1",
  };

  it.each([
    {
      sent: "a reply after its request",
      first: request,
      second: reply,
      status: "idle",
      owed: [],
    },
    {
      sent: "a request after the reply",
      first: reply,
      second: request,
      status: "awaiting",
      owed: [["beta", 1]],
    },
  ])(
    "goes by when they were sent: $sent",
    ({ first, second, status, owed }) => {
      const events = [
        event({
          ...first,
          ...reached.first,
          id: 1,
          timestamp: 10,
          eventId: "event-1",
        }),
        event({
          ...second,
          ...reached.second,
          id: 2,
          timestamp: 20,
          eventId: "event-2",
        }),
      ];
      const statuses = officeAgentStatuses({
        foreignEndOf: NO_FOREIGN_END,
        agents: [ALPHA, BETA],
        cursorMs: null,
        events,
        visibleAgentIds: BOTH_VISIBLE,
        activityTiers: NO_TIERS,
        attentionAgentIds: NO_ATTENTION,
        failureAgentIds: NO_FAILURE,
      });

      expect(statuses.get("alpha")).toBe(status);
      expect([
        ...officeOpenRequestCounts(events, BOTH_VISIBLE, NO_FOREIGN_END),
      ]).toEqual(owed);
    },
  );
});

describe("officeOpenRequestCounts", () => {
  it("counts nothing when no request is waiting on an answer", () => {
    const counts = officeOpenRequestCounts(
      [event({ id: 1, timestamp: 10 })],
      BOTH_VISIBLE,
      NO_FOREIGN_END,
    );

    expect(counts.size).toBe(0);
  });

  it("piles every unanswered request on its RECEIVER's desk", () => {
    const counts = officeOpenRequestCounts(
      [
        event({ id: 1, timestamp: 10, expectReply: true }),
        event({
          id: 2,
          timestamp: 11,
          responseId: "thread-2",
          expectReply: true,
        }),
        event({
          id: 3,
          timestamp: 12,
          responseId: "thread-3",
          senderAgentId: "beta",
          receiverAgentId: "alpha",
          expectReply: true,
        }),
      ],
      BOTH_VISIBLE,
      NO_FOREIGN_END,
    );

    // The sender is the one AWAITING; the pile belongs to whoever owes the
    // answer, which is the other end of the same open request.
    expect(counts.get("beta")).toBe(2);
    expect(counts.get("alpha")).toBe(1);
  });

  it("drops a request once its thread is answered", () => {
    const counts = officeOpenRequestCounts(
      [
        event({ id: 1, timestamp: 10, expectReply: true }),
        event({
          id: 2,
          timestamp: 11,
          senderAgentId: "beta",
          receiverAgentId: "alpha",
          inReplyTo: "thread-1",
        }),
      ],
      BOTH_VISIBLE,
      NO_FOREIGN_END,
    );

    expect(counts.size).toBe(0);
  });

  it("keeps a pile off a desk that is not on the floor", () => {
    const counts = officeOpenRequestCounts(
      [event({ id: 1, timestamp: 10, expectReply: true })],
      new Set(["alpha"]),
      NO_FOREIGN_END,
    );

    expect(counts.has("beta")).toBe(false);
  });
});

describe("isOfficeHotStatus", () => {
  it("calls failure, attention, awaiting, working and background hot, and archived, idle and undefined cold", () => {
    // Use independent expectations so a wrong table entry fails the test.
    expect(isOfficeHotStatus("failure")).toBe(true);
    expect(isOfficeHotStatus("attention")).toBe(true);
    expect(isOfficeHotStatus("awaiting")).toBe(true);
    expect(isOfficeHotStatus("working")).toBe(true);
    expect(isOfficeHotStatus("background")).toBe(true);
    expect(isOfficeHotStatus("archived")).toBe(false);
    expect(isOfficeHotStatus("idle")).toBe(false);
    expect(isOfficeHotStatus(undefined)).toBe(false);
  });

  it("lists exactly the union's seven members and no others", () => {
    // The type catches stale keys. This runtime list also flags newly
    // classified statuses for review.
    expect([...Object.keys(OFFICE_STATUS_IS_HOT)].sort()).toEqual([
      "archived",
      "attention",
      "awaiting",
      "background",
      "failure",
      "idle",
      "working",
    ]);
  });
});

describe("a request with another task's agent of a local agent's id", () => {
  it.each(PEER_X_EITHER_WAY)(
    "leaves the local X neither waiting nor owing a reply, $way",
    ({ foreign }) => {
      const { message, foreignEndOf } = peerCollision(foreign);
      const events = [message({ id: 1, expectReply: true, responseId: "r1" })];
      const statuses = officeAgentStatuses({
        agents: [
          { id: "X", archivedAt: null },
          { id: "B", archivedAt: null },
        ],
        cursorMs: null,
        events,
        foreignEndOf,
        visibleAgentIds: COLLIDING_LOCAL_IDS,
        activityTiers: NO_TIERS,
        attentionAgentIds: NO_ATTENTION,
        failureAgentIds: NO_FAILURE,
      });

      expect(statuses.get("X")).toBe("idle");
      expect(statuses.get("B")).toBe(
        foreign === "sender" ? "idle" : "awaiting",
      );
      expect([
        ...officeOpenRequestCounts(events, COLLIDING_LOCAL_IDS, foreignEndOf),
      ]).toEqual(foreign === "sender" ? [["B", 1]] : []);
    },
  );
});
