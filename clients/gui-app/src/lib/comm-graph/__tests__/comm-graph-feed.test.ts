import { describe, expect, it } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  commGraphFeedOf,
  isListedTeamCommGraphFeed,
  isPersonCommGraphFeed,
  ownCommGraphFeed,
  verifiedCommGraphFeed,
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
  const feed = commGraphFeedOf(hostId, DIRECTORY);
  if (feed === null) throw new Error(`no feed is known for ${hostId}`);
  return feed;
}

describe("commGraphFeedOf", () => {
  it("reads one feed with the pool and a person's computer", () => {
    expect(knownFeed("mine")).toBe(knownFeed(POOL_HOST_ID));
  });

  it("reads one feed with the computers of a team, and another for each team", () => {
    expect(knownFeed("launch-2")).toBe(knownFeed("launch-1"));
    expect(knownFeed("docs")).not.toBe(knownFeed("launch-1"));
    expect(knownFeed("launch-1")).not.toBe(knownFeed("mine"));
  });

  it.each([
    { of: "a computer the directory does not list", hostId: "elsewhere" },
    { of: "a computer with no owner", hostId: "unclaimed" },
    { of: "a computer whose owner is not said", hostId: "unsaid" },
  ])("knows no feed for $of", ({ hostId }) => {
    expect(commGraphFeedOf(hostId, DIRECTORY)).toBeNull();
  });

  it("knows only the pool's feed with no directory yet", () => {
    expect(commGraphFeedOf("mine", undefined)).toBeNull();
    expect(commGraphFeedOf(POOL_HOST_ID, undefined)).toBe(
      knownFeed(POOL_HOST_ID),
    );
  });
});

describe("isPersonCommGraphFeed", () => {
  it.each([
    { of: "the pool", feed: knownFeed(POOL_HOST_ID), own: true },
    { of: "a person's computer", feed: knownFeed("mine"), own: true },
    { of: "a team's computer", feed: knownFeed("launch-1"), own: false },
    {
      of: "a computer whose feed is not known",
      feed: ownCommGraphFeed("unclaimed"),
      own: false,
    },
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
      of: "a team while there is no directory yet",
      feed: knownFeed("docs"),
      directory: undefined,
      listed: true,
    },
    {
      of: "the person",
      feed: knownFeed("mine"),
      directory: undefined,
      listed: false,
    },
  ])("answers $listed for the feed of $of", ({ feed, directory, listed }) => {
    expect(isListedTeamCommGraphFeed(feed, directory)).toBe(listed);
  });
});

describe("verifiedCommGraphFeed", () => {
  it("keeps the name of a known feed, whoever its computer belongs to", () => {
    const feed = knownFeed("launch-1");

    expect(verifiedCommGraphFeed(feed, [personComputer("launch-1")])).toBe(
      feed,
    );
  });

  it("names a computer's feed once the directory says that it is the person's", () => {
    expect(verifiedCommGraphFeed(ownCommGraphFeed("mine"), DIRECTORY)).toBe(
      knownFeed("mine"),
    );
  });

  it.each([
    { while: "there is no directory yet", directory: undefined },
    {
      while: "the computer is listed with no owner",
      directory: [listedComputer("mine", null)],
    },
  ])("leaves a computer's feed as it is while $while", ({ directory }) => {
    const feed = ownCommGraphFeed("mine");

    expect(verifiedCommGraphFeed(feed, directory)).toBe(feed);
  });

  it.each([
    { of: "that a known directory does not list", hostId: "elsewhere" },
    { of: "that turns out to be a team's", hostId: "launch-1" },
  ])("has no feed for a computer $of", ({ hostId }) => {
    expect(
      verifiedCommGraphFeed(ownCommGraphFeed(hostId), DIRECTORY),
    ).toBeNull();
  });
});
