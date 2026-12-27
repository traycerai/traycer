import { describe, expect, it } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  commGraphFeedOf,
  isPersonCommGraphFeed,
  ownCommGraphFeed,
} from "@/lib/comm-graph/comm-graph-feed";

function computer(
  hostId: string,
  owner: HostDirectoryEntry["owner"],
): HostDirectoryEntry {
  return { ...mockLocalHostEntry, hostId, owner };
}

const DIRECTORY: ReadonlyArray<HostDirectoryEntry> = [
  computer("mine", { kind: "user", id: "viewer" }),
  computer("launch-1", { kind: "team", id: "launch", name: "launch" }),
  computer("launch-2", { kind: "team", id: "launch", name: "launch" }),
  computer("docs", { kind: "team", id: "docs", name: "docs" }),
  computer("unclaimed", null),
  computer("unsaid", undefined),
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
