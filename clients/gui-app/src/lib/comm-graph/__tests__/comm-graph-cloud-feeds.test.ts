import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommGraphCloudFeeds } from "@/lib/comm-graph/comm-graph-cloud-feeds";
import type {
  CommGraphCloudSubscriptionOpener,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  askedOf,
  CloudFeed,
  feedsUpdate,
} from "@/lib/comm-graph/__tests__/cloud-feed-test-support";

const TEAM = "team:team-1";

/** The cloud feed that each computer reads, as the case sets it up. */
const cloudByHostId = new Map<string, CloudFeed>();
let pruned: string[][] = [];
/** Every stream's request in the order opened, also once it is closed. */
let requests: CommGraphCloudSubscriptionRequest[] = [];
let feeds: CommGraphCloudFeeds;

const openThrough: CommGraphCloudSubscriptionOpener = (request) => {
  const cloud = cloudByHostId.get(request.hostId);
  if (cloud === undefined) throw new Error(`${request.hostId} reads nothing`);
  requests.push(request);
  return cloud.open(request);
};

/** A cloud feed of `versions` messages, read by the computers `hostIds`. */
function cloudOf(
  name: string,
  versions: number,
  hostIds: ReadonlyArray<string>,
): CloudFeed {
  const cloud = new CloudFeed(name, versions);
  for (const hostId of hostIds) cloudByHostId.set(hostId, cloud);
  return cloud;
}

function shown(): (string | undefined)[] {
  return feeds.getSnapshot().events.map((event) => event.eventId);
}

function statusByHostId(): Record<string, string> {
  return Object.fromEntries(
    feeds.getSnapshot().hosts.map((host) => [host.hostId, host.status]),
  );
}

/** The person's computer `own` and the team's computer `team-a`. */
function readBothFeeds(): void {
  feeds.reconcile(
    feedsUpdate(
      { person: askedOf(["own"]), [TEAM]: askedOf(["team-a"]) },
      { own: "person", "team-a": TEAM },
    ),
  );
}

beforeEach(() => {
  cloudByHostId.clear();
  pruned = [];
  requests = [];
  feeds = new CommGraphCloudFeeds(
    "epic-1",
    openThrough,
    (rowKeys) => {
      pruned.push(Array.from(rowKeys).sort());
    },
    0,
  );
  feeds.attach();
});

afterEach(() => {
  feeds.dispose();
});

describe("a computer that changes owners", () => {
  it("ends its turn in one feed and begins in the other, from that feed's own cursor", () => {
    const person = cloudOf("person", 3, ["moving"]);
    const team = cloudOf("team", 2, ["team-a"]);
    feeds.reconcile(
      feedsUpdate(
        { person: askedOf(["moving"]), [TEAM]: askedOf(["team-a"]) },
        { moving: "person", "team-a": TEAM },
      ),
    );

    cloudByHostId.set("moving", team);
    feeds.reconcile(
      feedsUpdate({ [TEAM]: askedOf(["moving"]) }, { moving: TEAM }),
    );

    expect(person.readers()).toEqual([]);
    expect(team.readers()).toEqual(["moving"]);
    expect(team.openedFrom).toEqual([null, 2]);
    expect(shown()).toEqual([
      "person-1",
      "team-1",
      "person-2",
      "team-2",
      "person-3",
    ]);

    team.deleteBelow(3);

    expect(pruned).toEqual([["team-1", "team-2"]]);
    expect(shown()).toEqual(["person-1", "person-2", "person-3"]);
  });
});

describe("the rows of several feeds", () => {
  it("shows a message that two feeds hold once", () => {
    cloudOf("shared", 2, ["own"]);
    cloudOf("shared", 2, ["team-a"]);

    readBothFeeds();

    expect(shown()).toEqual(["shared-1", "shared-2"]);
  });

  it("tells of a deletion only for rows that no other shown feed holds", () => {
    const person = cloudOf("shared", 3, ["own"]);
    const team = cloudOf("shared", 2, ["team-a"]);
    readBothFeeds();

    person.deleteBelow(4);
    expect(pruned).toEqual([["shared-3"]]);
    expect(shown()).toEqual(["shared-1", "shared-2"]);
    team.deleteBelow(3);

    expect(pruned).toEqual([["shared-3"], ["shared-1", "shared-2"]]);
  });

  it("does not count a hidden feed as holding a deleted row", () => {
    const person = cloudOf("person", 2, ["own"]);
    cloudOf("person", 2, ["team-a"]);
    readBothFeeds();
    feeds.reconcile(
      feedsUpdate(
        {
          person: askedOf(["own"]),
          [TEAM]: { hostIds: [], source: "arm" },
        },
        { own: "person", "team-a": TEAM },
      ),
    );

    person.deleteBelow(3);

    expect(pruned).toEqual([["person-1", "person-2"]]);
  });

  it.each(["arm" as const, "none" as const])(
    "hides what a team's computers brought while its source is %s",
    (source) => {
      cloudOf("person", 1, ["own"]);
      const team = cloudOf("team", 2, ["team-a"]);
      readBothFeeds();

      feeds.reconcile(
        feedsUpdate(
          { person: askedOf(["own"]), [TEAM]: { hostIds: [], source } },
          { own: "person", "team-a": TEAM },
        ),
      );

      expect(shown()).toEqual(["person-1"]);
      expect([...feeds.getFeeds().keys()]).toEqual(["person"]);
      expect(team.readers()).toEqual([]);

      readBothFeeds();

      expect(team.openedFrom).toEqual([null, 2]);
      expect(shown()).toEqual(["person-1", "team-1", "team-2"]);
    },
  );

  it("keeps every feed's rows while detached, and resumes each from its own cursor", () => {
    const person = cloudOf("person", 3, ["own"]);
    const team = cloudOf("team", 2, ["team-a"]);
    readBothFeeds();

    feeds.detach();
    expect(shown()).toHaveLength(5);
    feeds.attach();

    expect(person.openedFrom).toEqual([null, 3]);
    expect(team.openedFrom).toEqual([null, 2]);
  });

  it("publishes once for an update that changes several feeds, and not for one that changes nothing", () => {
    cloudOf("person", 2, ["own"]);
    cloudOf("team", 2, ["team-a"]);
    const listener = vi.fn();
    feeds.subscribe(listener);

    readBothFeeds();
    expect(listener).toHaveBeenCalledTimes(1);
    readBothFeeds();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not follow a newest arrival that goes with its feed by an older one", () => {
    const person = cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 3, ["team-a"]);
    readBothFeeds();
    person.record();
    team.record();
    const newest = (): string | undefined =>
      feeds.getSnapshot().lastArrival?.eventId;
    expect(newest()).toBe("team-4");

    feeds.reconcile(
      feedsUpdate(
        { person: askedOf(["own"]), [TEAM]: { hostIds: [], source: "arm" } },
        { own: "person", "team-a": TEAM },
      ),
    );
    expect(feeds.getSnapshot().lastArrival).toBeNull();
    person.record();
    expect(feeds.getSnapshot().lastArrival).toBeNull();
    person.record();
    person.record();

    expect(newest()).toBe("person-5");
  });

  it("counts an arrival after a reopen that was sent before the last one ahead of the close", () => {
    const person = cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 3, ["team-a"]);
    readBothFeeds();
    team.record();
    expect(feeds.getSnapshot().lastArrival?.eventId).toBe("team-4");

    feeds.detach();
    feeds.attach();
    person.record();

    expect(feeds.getSnapshot().lastArrival?.eventId).toBe("person-2");
  });
});

describe("disposing the feeds", () => {
  it("closes every stream and tells no listener", () => {
    const person = cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 1, ["team-a"]);
    readBothFeeds();
    const listener = vi.fn();
    feeds.subscribe(listener);

    feeds.dispose();

    expect({
      told: listener.mock.calls.length,
      attached: feeds.isAttached(),
      readers: [...person.readers(), ...team.readers()],
    }).toEqual({ told: 0, attached: false, readers: [] });
  });
});

describe("the history of several feeds", () => {
  it("is caught up only once no feed is still on its way", () => {
    cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 1, ["team-a"]);
    team.withhold();

    readBothFeeds();
    expect(feeds.getSnapshot().initialHistoryCaughtUp).toBe(false);
    team.deliver();

    expect(feeds.getSnapshot().initialHistoryCaughtUp).toBe(true);
  });

  it("does not wait for a feed that cannot be reached", () => {
    cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 1, ["team-a"]);
    team.withhold();
    readBothFeeds();

    team.report("unreachable");

    expect(feeds.getSnapshot().initialHistoryCaughtUp).toBe(true);
  });

  it("does not wait for a team's feed that was refused with nothing held", () => {
    cloudOf("person", 1, ["own"]);
    cloudOf("team", 1, ["team-a"]).refuse();

    readBothFeeds();

    expect(feeds.getSnapshot().initialHistoryCaughtUp).toBe(true);
  });

  it("is not caught up with no feed but one that was refused", () => {
    cloudOf("team", 1, ["team-a"]).refuse();

    feeds.reconcile(
      feedsUpdate({ [TEAM]: askedOf(["team-a"]) }, { "team-a": TEAM }),
    );

    expect(feeds.getSnapshot().initialHistoryCaughtUp).toBe(false);
  });
});

describe("what each computer reports", () => {
  it("gives a computer in no feed the status of the person's own", () => {
    const person = cloudOf("person", 1, ["own"]);
    feeds.setOriginHostIds(["origin-a", "origin-b"]);
    feeds.reconcile(
      feedsUpdate({ person: askedOf(["own"]) }, { own: "person" }),
    );

    person.report("reconnecting");

    expect(statusByHostId()).toEqual({
      "origin-a": "reconnecting",
      "origin-b": "reconnecting",
    });
  });

  it("is untouched by a team's refusal that left nothing held", () => {
    cloudOf("person", 1, ["own"]);
    cloudOf("team", 1, ["team-a"]).refuse();
    feeds.setOriginHostIds(["own", "team-a"]);

    readBothFeeds();

    expect(statusByHostId()).toEqual({ own: "live", "team-a": "live" });
  });

  it("is that of a team's feed refused after it brought rows", () => {
    cloudOf("person", 1, ["own"]);
    const team = cloudOf("team", 1, ["team-a"]);
    feeds.setOriginHostIds(["own", "team-a"]);
    readBothFeeds();

    team.refuse();

    expect(statusByHostId()).toEqual({ own: "live", "team-a": "unreachable" });
    expect(shown()).toEqual(["person-1", "team-1"]);
  });
});

describe("a refusal", () => {
  const teamOfTwo = feedsUpdate(
    { [TEAM]: askedOf(["team-a", "team-b"]) },
    { "team-a": TEAM, "team-b": TEAM },
  );

  it("from a team's computer ends the asking until the feed is asked again", () => {
    const team = cloudOf("team", 1, ["team-a", "team-b"]);
    team.refuse();

    feeds.reconcile(teamOfTwo);
    expect(team.openedBy).toEqual(["team-a"]);
    feeds.askAgain(TEAM);

    expect(team.openedBy).toEqual(["team-a", "team-a"]);
  });

  it("is asked again of a team's computer whose readiness changes", () => {
    const team = cloudOf("team", 1, ["team-a", "team-b"]);
    team.refuse();
    feeds.reconcile(teamOfTwo);

    feeds.reconcile({
      ...teamOfTwo,
      readinessKeys: new Map([["team-b", "available:v2"]]),
    });

    expect(team.openedBy).toEqual(["team-a", "team-b"]);
  });

  it("is forgotten once the feed, asked again, is read with no rows", () => {
    const team = cloudOf("team", 0, ["team-a"]);
    team.refuse();
    feeds.reconcile(
      feedsUpdate({ [TEAM]: askedOf(["team-a"]) }, { "team-a": TEAM }),
    );
    team.allow();

    feeds.askAgain(TEAM);

    expect({
      refused: feeds.getFeeds().get(TEAM)?.refused,
      caughtUp: feeds.getSnapshot().initialHistoryCaughtUp,
    }).toEqual({ refused: false, caughtUp: true });
  });

  it("that comes late from a stream whose turn has ended changes nothing", () => {
    const team = cloudOf("team", 1, ["team-a", "team-b"]);
    feeds.reconcile(
      feedsUpdate({ [TEAM]: askedOf(["team-a"]) }, { "team-a": TEAM }),
    );
    feeds.reconcile(
      feedsUpdate({ [TEAM]: askedOf(["team-b"]) }, { "team-b": TEAM }),
    );

    requests[0].handlers.onStatus("denied");

    expect({
      readers: team.readers(),
      refused: feeds.getFeeds().get(TEAM)?.refused,
    }).toEqual({ readers: ["team-b"], refused: false });
  });

  it("is asked again of every computer but one that does not serve the feed", () => {
    const team = cloudOf("team", 1, ["team-a", "team-b"]);
    feeds.reconcile(teamOfTwo);
    requests[0].handlers.onStatus("unsupported");
    requests[1].handlers.onStatus("denied");

    feeds.askAgain(TEAM);

    expect(team.openedBy).toEqual(["team-a", "team-b", "team-b"]);
  });

  it("from one of the person's computers moves on to the next", () => {
    cloudOf("person", 1, ["own"]).refuse();
    const other = cloudOf("person", 1, ["other"]);

    feeds.reconcile(
      feedsUpdate(
        { person: askedOf(["own", "other"]) },
        { own: "person", other: "person" },
      ),
    );

    expect(other.openedBy).toEqual(["other"]);
    expect(shown()).toEqual(["person-1"]);
  });
});
