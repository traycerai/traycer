import { describe, expect, it } from "vitest";
import { pairCursor } from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphFeedOfRow,
  EMPTY_COMM_GRAPH_LOG,
  namedCommGraphEvidence,
  settledCommGraphFeed,
  withCommGraphDeletion,
  withCommGraphProgress,
  type CommGraphFeedEvidence,
} from "@/lib/comm-graph/comm-graph-feed-evidence";
import { personComputer, teamComputer } from "./listed-computers";

const EMPTY = EMPTY_COMM_GRAPH_LOG.evidence;
const TEAM = "team:launch";
const COMPUTER = "computer:host-a";

/** Evidence whose runs are of `feeds` in turn, one for each ten versions. */
function readFrom(feeds: ReadonlyArray<string | null>): CommGraphFeedEvidence {
  return feeds.reduce<CommGraphFeedEvidence>(
    (evidence, feed, index) =>
      withCommGraphProgress(evidence, {
        feed,
        after: index === 0 ? null : pairCursor(index * 10),
        version: (index + 1) * 10,
      }),
    EMPTY,
  );
}

function row(ingestVersion: number, eventId: string): CommGraphEvent {
  return {
    id: 1,
    eventId,
    hostId: "host-a",
    ingestVersion,
    kind: "a2a_message",
    timestamp: 1_000,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "row",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };
}

describe("settledCommGraphFeed", () => {
  it("counts in the one feed that everything was read from", () => {
    expect(settledCommGraphFeed(readFrom([TEAM]))).toBe(TEAM);
  });

  it.each([
    { read: "from two feeds", feeds: ["person", TEAM] },
    { read: "from a feed not known", feeds: [COMPUTER] },
    { read: "from no feed that can be said", feeds: [null] },
  ])("counts in none once read $read", ({ feeds }) => {
    expect(settledCommGraphFeed(readFrom(feeds))).toBeNull();
  });
});

describe("namedCommGraphEvidence", () => {
  const directory = [teamComputer("host-a", "launch")];

  it("names the runs and boundaries of a computer once its owner is said", () => {
    const evidence = withCommGraphDeletion(readFrom([COMPUTER]), COMPUTER, 5);

    const named = namedCommGraphEvidence(evidence, directory);

    expect(named.runs.map((run) => run.feed)).toEqual([TEAM]);
    expect(named.deletedBelow).toEqual(new Map([[TEAM, 5]]));
  });

  it.each([
    { higher: "the named feed's", own: 9, computer: 5 },
    { higher: "the computer's", own: 5, computer: 9 },
  ])(
    "joins two boundaries of one feed by the higher, $higher",
    ({ own, computer }) => {
      const evidence = withCommGraphDeletion(
        withCommGraphDeletion(EMPTY, TEAM, own),
        COMPUTER,
        computer,
      );

      expect(namedCommGraphEvidence(evidence, directory).deletedBelow).toEqual(
        new Map([[TEAM, 9]]),
      );
    },
  );

  it("leaves known feeds as they are when their computer has another owner", () => {
    const evidence = withCommGraphDeletion(readFrom([TEAM]), TEAM, 5);

    expect(namedCommGraphEvidence(evidence, [personComputer("host-a")])).toBe(
      evidence,
    );
  });
});

describe("commGraphFeedOfRow", () => {
  // The second run begins after the row `b` of ingest version 10.
  const evidence = withCommGraphProgress(readFrom(["person"]), {
    feed: TEAM,
    after: { ingestVersion: 10, eventId: "b" },
    version: 20,
  });

  it.each([
    { at: "an earlier version", version: 9, eventId: "z", feed: "person" },
    { at: "the split, before it", version: 10, eventId: "a", feed: "person" },
    { at: "the split itself", version: 10, eventId: "b", feed: "person" },
    { at: "the split, after it", version: 10, eventId: "c", feed: TEAM },
    { at: "a later version", version: 11, eventId: "a", feed: TEAM },
  ])("reads a row at $at from $feed", ({ version, eventId, feed }) => {
    expect(commGraphFeedOfRow(evidence, row(version, eventId))).toBe(feed);
  });
});
