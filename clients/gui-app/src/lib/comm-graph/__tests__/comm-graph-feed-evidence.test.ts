import { describe, expect, it } from "vitest";
import { pairCursor } from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphFeedOfRow,
  EMPTY_COMM_GRAPH_LOG,
  settledCommGraphFeed,
  withCommGraphDeletion,
  withCommGraphProgress,
  type CommGraphFeedEvidence,
} from "@/lib/comm-graph/comm-graph-feed-evidence";

const EMPTY = EMPTY_COMM_GRAPH_LOG.evidence;
const PERSON = "person";
const TEAM = "team:launch";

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
    { read: "from two feeds", feeds: [PERSON, TEAM] },
    { read: "from a feed not known", feeds: [null] },
  ])("counts in none once read $read", ({ feeds }) => {
    expect(settledCommGraphFeed(readFrom(feeds))).toBeNull();
  });

  it("counts in none once another feed has said what is deleted there", () => {
    const evidence = withCommGraphDeletion(readFrom([PERSON]), TEAM, 5);

    expect(settledCommGraphFeed(evidence)).toBeNull();
  });
});

describe("withCommGraphDeletion", () => {
  it("keeps the highest boundary of a feed when a computer that lags says a lower one", () => {
    const evidence = withCommGraphDeletion(EMPTY, PERSON, 9);

    expect(withCommGraphDeletion(evidence, PERSON, 5)).toBe(evidence);
  });
});

describe("commGraphFeedOfRow", () => {
  // The second run begins after the row `b` of ingest version 10.
  const evidence = withCommGraphProgress(readFrom([PERSON]), {
    feed: TEAM,
    after: { ingestVersion: 10, eventId: "b" },
    version: 20,
  });

  it.each([
    { at: "an earlier version", version: 9, eventId: "z", feed: PERSON },
    { at: "the split, before it", version: 10, eventId: "a", feed: PERSON },
    { at: "the split itself", version: 10, eventId: "b", feed: PERSON },
    { at: "the split, after it", version: 10, eventId: "c", feed: TEAM },
    { at: "a later version", version: 11, eventId: "a", feed: TEAM },
  ])("reads a row at $at from $feed", ({ version, eventId, feed }) => {
    expect(commGraphFeedOfRow(evidence, row(version, eventId))).toBe(feed);
  });
});
