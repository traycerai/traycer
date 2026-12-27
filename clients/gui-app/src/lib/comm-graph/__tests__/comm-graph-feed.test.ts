import { describe, expect, it } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  commGraphFeedsOf,
  isListedTeamCommGraphFeed,
  isPersonCommGraphFeed,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  listedComputer,
  personComputer,
  teamComputer,
} from "./listed-computers";

const DIRECTORY: ReadonlyArray<HostDirectoryEntry> = [
  personComputer("mine"),
  teamComputer("launch-1", "launch"),
  teamComputer("launch-2", "launch"),
  teamComputer("docs", "docs"),
  listedComputer("unclaimed", null),
  listedComputer("unsaid", undefined),
];

/** The feed `hostId` reads, which the test expects to be known. */
function knownFeed(hostId: string): string {
  const feed = commGraphFeedsOf(DIRECTORY).get(hostId);
  if (feed === undefined) throw new Error(`no feed is known for ${hostId}`);
  return feed;
}

describe("commGraphFeedsOf", () => {
  it.each([
    { of: "a person's computer", hostId: "mine" },
    { of: "a computer with no owner", hostId: "unclaimed" },
    { of: "a computer whose owner is not said", hostId: "unsaid" },
  ])("reads the pool's feed with $of", ({ hostId }) => {
    expect(knownFeed(hostId)).toBe(knownFeed(POOL_HOST_ID));
  });

  it("reads one feed with the computers of a team, and another for each team", () => {
    expect(knownFeed("launch-2")).toBe(knownFeed("launch-1"));
    expect(knownFeed("docs")).not.toBe(knownFeed("launch-1"));
    expect(knownFeed("launch-1")).not.toBe(knownFeed("mine"));
  });

  it("has no feed for a computer the directory does not list", () => {
    expect(commGraphFeedsOf(DIRECTORY).has("elsewhere")).toBe(false);
  });

  it("knows only the pool's feed until the list of computers is read", () => {
    expect(commGraphFeedsOf(null)).toEqual(
      new Map([[POOL_HOST_ID, knownFeed(POOL_HOST_ID)]]),
    );
  });
});

describe("isPersonCommGraphFeed", () => {
  it.each([
    { of: "the pool", feed: knownFeed(POOL_HOST_ID), own: true },
    { of: "a person's computer", feed: knownFeed("mine"), own: true },
    { of: "a team's computer", feed: knownFeed("launch-1"), own: false },
  ])("answers $own for the feed of $of", ({ feed, own }) => {
    expect(isPersonCommGraphFeed(feed)).toBe(own);
  });
});

describe("isListedTeamCommGraphFeed", () => {
  it.each([
    {
      of: "a team with a computer listed",
      feed: knownFeed("docs"),
      directory: DIRECTORY,
      listed: true,
    },
    {
      of: "a team with none",
      feed: knownFeed("docs"),
      directory: [teamComputer("launch-1", "launch")],
      listed: false,
    },
    {
      of: "a team while the list of computers is not read",
      feed: knownFeed("docs"),
      directory: null,
      listed: true,
    },
    {
      of: "the person",
      feed: knownFeed("mine"),
      directory: null,
      listed: false,
    },
  ])("answers $listed for the feed of $of", ({ feed, directory, listed }) => {
    expect(isListedTeamCommGraphFeed(feed, directory)).toBe(listed);
  });
});
