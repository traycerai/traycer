import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  askTeamCommGraphFeedAgain,
  getCommGraphCloudFeeds,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  releaseCommGraphCloudSubscription,
  useCommGraphCloudTask,
  type CommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import {
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionHandlers,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  askedOf,
  CloudFeed,
  feedsUpdate,
} from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  commGraphRowKey,
  useCommGraphRowOpenStore,
} from "@/stores/epics/comm-graph-row-open-store";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";

/** The task as whoever is signed in now reads it. */
function taskOf(epicId: string): CommGraphCloudTask {
  return renderHook(() => useCommGraphCloudTask(epicId)).result.current;
}

function signIn(userId: string): void {
  act(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: "U", email: `${userId}@example.com` },
        { userId, username: "U" },
        [],
      );
  });
}

function row(version: number): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId: `event-${String(version)}`,
    originHostId: "origin-a",
    originSequence: version,
    ingestVersion: version,
    kind: "a2a_message",
    capturedAt: 1_000 + version,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: null,
    inReplyTo: null,
    expectReply: true,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
  };
}

/** The stream brings its history, the rows 1 and 2. */
function readTwoRows(handlers: CommGraphCloudSubscriptionHandlers): void {
  handlers.onStatus("live");
  handlers.onAvailability("available");
  handlers.onSnapshot([row(1), row(2)], 2, null);
  handlers.onCaughtUp({ ingestVersion: 2, eventId: row(2).eventId }, 2);
}

/** A surface's acquire, with `hostIds` the computers of the person's feed. */
function readThrough(
  task: CommGraphCloudTask,
  claim: object,
  opener: CommGraphCloudSubscriptionOpener,
  hostIds: ReadonlyArray<string>,
): void {
  // As a surface does: the feeds are made as it renders, then claimed.
  const feeds = getCommGraphCloudFeeds(task);
  acquireCommGraphCloudSubscription(task, claim, opener);
  feeds.reconcile(
    feedsUpdate(
      { person: askedOf(hostIds) },
      Object.fromEntries(hostIds.map((hostId) => [hostId, "person"])),
    ),
  );
}

/** A surface's acquire of a task whose one feed is a team's, read by `hostId`. */
function readTeamThrough(
  task: CommGraphCloudTask,
  opener: CommGraphCloudSubscriptionOpener,
  hostId: string,
): void {
  const feeds = getCommGraphCloudFeeds(task);
  acquireCommGraphCloudSubscription(task, {}, opener);
  feeds.reconcile(
    feedsUpdate(
      { "team:team-1": askedOf([hostId]) },
      { [hostId]: "team:team-1" },
    ),
  );
}

describe("comm-graph cloud subscription registry", () => {
  beforeEach(() => {
    // Frames publish as they are applied: these cases read the snapshot in
    // the tick they push in.
    __setCommGraphDataCommitWindowMsForTests(0);
    __resetCommGraphCloudRegistryForTests();
  });

  afterEach(() => {
    cleanup();
    __resetCommGraphCloudRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("balances fake transport opens and closes across cleanup and remount", () => {
    const opened = vi.fn();
    const closed = vi.fn();
    const opener: CommGraphCloudSubscriptionOpener = (request) => {
      opened(request.hostId);
      return { close: closed };
    };
    const claim = {};

    getCommGraphCloudFeeds(taskOf("epic-1"));

    // React StrictMode's effect mount → cleanup → remount sequence. The same
    // stable claim is reacquired, and every physical transport is closed once.
    readThrough(taskOf("epic-1"), claim, opener, ["relay-b"]);
    releaseCommGraphCloudSubscription(taskOf("epic-1"), claim);
    readThrough(taskOf("epic-1"), claim, opener, ["relay-b"]);
    releaseCommGraphCloudSubscription(taskOf("epic-1"), claim);

    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenNthCalledWith(1, "relay-b");
    expect(opened).toHaveBeenNthCalledWith(2, "relay-b");
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it("keeps render-selected feeds alive through same-flush cleanup and acquire", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claims = Array.from({ length: 4 }, () => ({}));
    const retained = getCommGraphCloudFeeds(taskOf("epic-1"));

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudFeeds(taskOf(epicId));
      readThrough(taskOf(epicId), claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(taskOf(epicId), claim);
    }

    // Releasing the fourth detached task schedules epic-1 for eviction.
    // React may already have selected those retained feeds during render,
    // then run the old tree's cleanup before the new tree's acquire effect.
    expect(getCommGraphCloudFeeds(taskOf("epic-1"))).toBe(retained);
    readThrough(taskOf("epic-1"), claims[0], opener, ["relay-a"]);
    await Promise.resolve();

    expect(retained.isDisposed()).toBe(false);
    expect(getCommGraphCloudFeeds(taskOf("epic-1"))).toBe(retained);
  });

  it("evicts over-limit detached feeds without an intervening acquire", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claims = Array.from({ length: 4 }, () => ({}));
    const evicted = getCommGraphCloudFeeds(taskOf("epic-1"));

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudFeeds(taskOf(epicId));
      readThrough(taskOf(epicId), claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(taskOf(epicId), claim);
    }
    await Promise.resolve();

    expect(evicted.isDisposed()).toBe(true);
    expect(getCommGraphCloudFeeds(taskOf("epic-1"))).not.toBe(evicted);
  });

  /** The person's and a team's cloud feed, each read by one computer. */
  function twoClouds() {
    const person = new CloudFeed("person", 1);
    const team = new CloudFeed("team", 1);
    const opener: CommGraphCloudSubscriptionOpener = (request) =>
      (request.hostId === "team-computer" ? team : person).open(request);
    return { person, team, opener };
  }

  /** Reads both feeds of a task through one claim. Returns its release. */
  function readBoth(
    epicId: string,
    opener: CommGraphCloudSubscriptionOpener,
  ): () => void {
    const claim = {};
    const task = taskOf(epicId);
    const feeds = getCommGraphCloudFeeds(task);
    acquireCommGraphCloudSubscription(task, claim, opener);
    feeds.reconcile(
      feedsUpdate(
        {
          person: askedOf(["own-computer"]),
          "team:team-1": askedOf(["team-computer"]),
        },
        { "own-computer": "person", "team-computer": "team:team-1" },
      ),
    );
    return () => releaseCommGraphCloudSubscription(task, claim);
  }

  it("keeps or loses all the feeds of a task together, and counts tasks", async () => {
    const { opener } = twoClouds();
    const first = getCommGraphCloudFeeds(taskOf("epic-1"));

    for (const index of [1, 2, 3]) readBoth(`epic-${index}`, opener)();
    await Promise.resolve();

    // Three detached tasks are six feeds, and the limit has not been passed.
    expect(first.isDisposed()).toBe(false);
    expect([...first.getFeeds().keys()]).toEqual(["person", "team:team-1"]);
    expect(first.getSnapshot().events).toHaveLength(2);

    readBoth("epic-4", opener)();
    await Promise.resolve();

    expect(first.isDisposed()).toBe(true);
    expect(getCommGraphCloudFeeds(taskOf("epic-1")).getFeeds().size).toBe(0);
  });

  it("asks a team's computers again for the task that was attached to it", () => {
    const { team, opener } = twoClouds();
    team.refuse();
    readBoth("epic-1", opener);
    team.allow();

    askTeamCommGraphFeedAgain("team-2", "epic-1");
    askTeamCommGraphFeedAgain("team-1", "epic-2");
    expect(team.openedBy).toEqual(["team-computer"]);

    askTeamCommGraphFeedAgain("team-1", "epic-1");

    expect(team.openedBy).toEqual(["team-computer", "team-computer"]);
    expect(
      getCommGraphCloudFeeds(taskOf("epic-1")).getSnapshot().events,
    ).toHaveLength(2);
  });

  describe("when another account signs in", () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claim = {};

    beforeEach(() => {
      signIn("user-a");
    });

    afterEach(() => {
      act(() => useAuthStore.getState().setSignedOut());
    });

    it("disposes a closed task's feeds", () => {
      const task = taskOf("epic-1");
      const feeds = getCommGraphCloudFeeds(task);
      readThrough(task, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(task, claim);

      signIn("user-b");

      expect(feeds.isDisposed()).toBe(true);
    });

    it("disposes an open task's feeds and closes their transport at once", () => {
      const task = taskOf("epic-1");
      const close = vi.fn();
      const feeds = observeCommGraphCloudSubscription(task, {});
      readThrough(task, claim, () => ({ close }), ["relay-a"]);

      signIn("user-b");

      expect([feeds.isDisposed(), close.mock.calls.length]).toEqual([true, 1]);
    });

    /**
     * Two surfaces on A's task, its rows read through the newer one, then B
     * signs in and the newer surface goes before the older.
     */
    function leaveOneByOne(afterTheNewer: () => void) {
      const streams: CommGraphCloudSubscriptionHandlers[] = [];
      const dial = vi.fn<CommGraphCloudSubscriptionOpener>((request) => {
        streams.push(request.handlers);
        return { close: vi.fn() };
      });
      const task = taskOf("epic-1");
      const older = {};
      const newer = {};
      getCommGraphCloudFeeds(task);
      acquireCommGraphCloudSubscription(task, older, dial);
      readThrough(task, newer, dial, ["relay-a", "relay-b"]);
      readTwoRows(streams[0]);

      signIn("user-b");
      afterTheNewer();
      releaseCommGraphCloudSubscription(task, newer);
      const latest = streams[streams.length - 1];
      latest.onEvent(row(3));
      latest.onSnapshot([], 3, 3);
      latest.onStatus("unreachable");
      releaseCommGraphCloudSubscription(task, older);
      return dial;
    }

    it("dials nothing again as A's surfaces leave and A's stream goes on", () => {
      const dial = leaveOneByOne(() => undefined);

      expect(dial).toHaveBeenCalledTimes(1);
    });

    it("leaves a row open that A's stream deletes late", () => {
      const rowKey = commGraphRowKey(normalizeCloudEvent(row(1)));

      leaveOneByOne(() =>
        useCommGraphRowOpenStore.getState().setRowOpen("epic-1", rowKey, true),
      );

      expect(
        useCommGraphRowOpenStore.getState().openRowKeysByEpicId["epic-1"],
      ).toEqual(new Set([rowKey]));
    });

    it("dials nothing for a view that turns up late with A's task, and keeps B's feeds", () => {
      const taskOfA = taskOf("epic-1");
      signIn("user-b");
      const taskOfB = taskOf("epic-1");
      const feedsOfB = getCommGraphCloudFeeds(taskOfB);
      readThrough(taskOfB, {}, opener, ["relay-a"]);
      const dial = vi.fn(opener);

      observeCommGraphCloudSubscription(taskOfA, claim);
      readThrough(taskOfA, claim, dial, ["relay-a"]);

      expect({
        dials: dial.mock.calls.length,
        kept: getCommGraphCloudFeeds(taskOfB) === feedsOfB,
        disposed: feedsOfB.isDisposed(),
      }).toEqual({ dials: 0, kept: true, disposed: false });
    });

    it("attempts no dial through feeds first asked for once A's era has ended", () => {
      const taskOfA = taskOf("epic-1");
      signIn("user-b");
      const feeds = getCommGraphCloudFeeds(taskOfA);

      feeds.reconcile(
        feedsUpdate({ person: askedOf(["relay-a"]) }, { "relay-a": "person" }),
      );
      feeds.attach();

      expect({
        attached: feeds.isAttached(),
        read: [...feeds.getFeeds().keys()],
      }).toEqual({ attached: false, read: [] });
    });

    it("gives A feeds that read from the start after signing out and in, which the old view's end leaves alone", () => {
      const readFrom: (number | null)[] = [];
      const dial: CommGraphCloudSubscriptionOpener = (request) => {
        readFrom.push(request.readSinceCursor()?.ingestVersion ?? null);
        readTwoRows(request.handlers);
        return { close: vi.fn() };
      };
      const observer = {};
      const before = taskOf("epic-1");
      const old = observeCommGraphCloudSubscription(before, observer);
      readThrough(before, claim, dial, ["relay-a"]);

      act(() => useAuthStore.getState().setSignedOut());
      signIn("user-a");
      const after = taskOf("epic-1");
      const feeds = observeCommGraphCloudSubscription(after, observer);
      readThrough(after, claim, dial, ["relay-a"]);
      releaseCommGraphCloudSubscription(before, claim);
      releaseCommGraphCloudObserver(before, observer);

      expect({
        another: feeds !== old,
        readFrom,
        attached: feeds.isAttached(),
        disposed: feeds.isDisposed(),
      }).toEqual({
        another: true,
        readFrom: [null, null],
        attached: true,
        disposed: false,
      });
    });

    it("keeps the feeds and their one dial through a renewal of A's sign-in", () => {
      const dial = vi.fn(opener);
      const task = taskOf("epic-1");
      const feeds = getCommGraphCloudFeeds(task);
      readThrough(task, claim, dial, ["relay-a"]);

      act(() => useAuthStore.getState().setSigningIn("device"));
      signIn("user-a");

      expect({
        kept: getCommGraphCloudFeeds(taskOf("epic-1")) === feeds,
        disposed: feeds.isDisposed(),
        dials: dial.mock.calls.length,
      }).toEqual({ kept: true, disposed: false, dials: 1 });
    });

    it("asks a team's computers of the account signed in now, and none of the one before", () => {
      const teamOfA = new CloudFeed("team-of-a", 1);
      const teamOfB = new CloudFeed("team-of-b", 1);
      teamOfA.refuse();
      teamOfB.refuse();
      const dial: CommGraphCloudSubscriptionOpener = (request) =>
        (request.hostId === "computer-of-a" ? teamOfA : teamOfB).open(request);
      readTeamThrough(taskOf("epic-1"), dial, "computer-of-a");
      signIn("user-b");
      readTeamThrough(taskOf("epic-1"), dial, "computer-of-b");

      askTeamCommGraphFeedAgain("team-1", "epic-1");

      expect({ ofA: teamOfA.openedBy, ofB: teamOfB.openedBy }).toEqual({
        ofA: ["computer-of-a"],
        ofB: ["computer-of-b", "computer-of-b"],
      });
    });
  });
});
