import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  commGraphCloudFeedWatch,
  getCommGraphCloudSubscriptionManager,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  releaseCommGraphCloudSubscription,
  tellCommGraphCloudDirectory,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type {
  CommGraphCloudSubscriptionOpener,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { settledCommGraphFeed } from "@/lib/comm-graph/comm-graph-feed-evidence";
import { pairEvent } from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import { personComputer, teamComputer } from "./listed-computers";

describe("comm-graph cloud subscription registry", () => {
  beforeEach(() => {
    // Frames publish as they are applied: these cases read the snapshot in
    // the tick they push in.
    __setCommGraphDataCommitWindowMsForTests(0);
    __resetCommGraphCloudRegistryForTests();
  });

  afterEach(() => {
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

    getCommGraphCloudSubscriptionManager("epic-1");

    // React StrictMode's effect mount → cleanup → remount sequence. The same
    // stable claim is reacquired, and every physical transport is closed once.
    acquireCommGraphCloudSubscription("epic-1", claim, opener, ["relay-b"]);
    releaseCommGraphCloudSubscription("epic-1", claim);
    acquireCommGraphCloudSubscription("epic-1", claim, opener, ["relay-b"]);
    releaseCommGraphCloudSubscription("epic-1", claim);

    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenNthCalledWith(1, "relay-b");
    expect(opened).toHaveBeenNthCalledWith(2, "relay-b");
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it("keeps a render-selected manager alive through same-flush cleanup and acquire", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claims = Array.from({ length: 4 }, () => ({}));
    const retained = getCommGraphCloudSubscriptionManager("epic-1");

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudSubscriptionManager(epicId);
      acquireCommGraphCloudSubscription(epicId, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(epicId, claim);
    }

    // Releasing the fourth detached manager schedules epic-1 for eviction.
    // React may already have selected that retained instance during render,
    // then run the old tree's cleanup before the new tree's acquire effect.
    expect(getCommGraphCloudSubscriptionManager("epic-1")).toBe(retained);
    acquireCommGraphCloudSubscription("epic-1", claims[0], opener, ["relay-a"]);
    await Promise.resolve();

    expect(retained.isDisposed()).toBe(false);
    expect(getCommGraphCloudSubscriptionManager("epic-1")).toBe(retained);
  });

  it("evicts an over-limit detached manager without an intervening acquire", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claims = Array.from({ length: 4 }, () => ({}));
    const evicted = getCommGraphCloudSubscriptionManager("epic-1");

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudSubscriptionManager(epicId);
      acquireCommGraphCloudSubscription(epicId, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(epicId, claim);
    }
    await Promise.resolve();

    expect(evicted.isDisposed()).toBe(true);
    expect(getCommGraphCloudSubscriptionManager("epic-1")).not.toBe(evicted);
  });

  function sharedRow() {
    return pairEvent({
      id: 1,
      from: "agent-a",
      to: "agent-b",
      messageText: "Shared row",
      originRefId: "receipt-shared",
    });
  }

  /** Makes the task's manager and feeds it one row. Returns its release. */
  function fillSharedFeed(epicId: string): () => void {
    const opener: CommGraphCloudSubscriptionOpener = (request) => {
      request.handlers.onSnapshot([sharedRow()], 1, null);
      return { close: () => undefined };
    };
    // As a surface does: made as it renders, observed once it is on screen.
    getCommGraphCloudSubscriptionManager(epicId);
    const observer = {};
    observeCommGraphCloudSubscription(epicId, observer);
    const claim = {};
    acquireCommGraphCloudSubscription(epicId, claim, opener, ["relay-a"]);
    return () => {
      releaseCommGraphCloudObserver(epicId, observer);
      releaseCommGraphCloudSubscription(epicId, claim);
    };
  }

  it("follows a manager made between the watch and its subscription", () => {
    const watch = commGraphCloudFeedWatch("epic-1");
    getCommGraphCloudSubscriptionManager("epic-1");
    const listener = vi.fn();

    watch.subscribe(listener);
    fillSharedFeed("epic-1");

    expect(listener).toHaveBeenCalled();
    expect(watch.getLog().events).toHaveLength(1);
  });

  it("follows a manager made while it was unsubscribed", () => {
    const watch = commGraphCloudFeedWatch("epic-1");
    watch.subscribe(vi.fn())();
    getCommGraphCloudSubscriptionManager("epic-1");
    const listener = vi.fn();

    watch.subscribe(listener);
    fillSharedFeed("epic-1");

    expect(listener).toHaveBeenCalled();
    expect(watch.getLog().events).toHaveLength(1);
  });

  it("tells the listener no longer once unsubscribed, of a manager that still publishes", () => {
    const opened: CommGraphCloudSubscriptionRequest[] = [];
    getCommGraphCloudSubscriptionManager("epic-1");
    acquireCommGraphCloudSubscription(
      "epic-1",
      {},
      (request) => {
        opened.push(request);
        return { close: () => undefined };
      },
      ["relay-a"],
    );
    const watch = commGraphCloudFeedWatch("epic-1");
    const listener = vi.fn();
    watch.subscribe(listener)();

    opened[0].handlers.onEvent(sharedRow());

    expect(watch.getLog().events).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();
  });

  /** Releases the task's manager and has it evicted. */
  async function evict(release: () => void): Promise<void> {
    release();
    await evictOlderFeeds();
  }

  it("says nothing of a manager made in a render until it is observed", async () => {
    const release = fillSharedFeed("epic-1");
    const watch = commGraphCloudFeedWatch("epic-1");
    const listener = vi.fn();
    watch.subscribe(listener);
    await evict(release);
    listener.mockClear();
    const held = watch.getLog();

    const made = getCommGraphCloudSubscriptionManager("epic-1");
    expect(listener).not.toHaveBeenCalled();
    expect(watch.getLog()).toBe(held);
    observeCommGraphCloudSubscription("epic-1", {});

    expect(listener).toHaveBeenCalledTimes(1);
    expect(watch.getLog()).toBe(made.getLog());
    expect(watch.getLog()).not.toBe(held);
  });

  it("tells nobody when the manager it follows is observed again", () => {
    fillSharedFeed("epic-1");
    const listener = vi.fn();
    commGraphCloudFeedWatch("epic-1").subscribe(listener);

    observeCommGraphCloudSubscription("epic-1", {});

    expect(listener).not.toHaveBeenCalled();
  });

  /** Releases enough other tasks' feeds for an older released one to go. */
  async function evictOlderFeeds(): Promise<void> {
    for (const index of [1, 2, 3, 4]) {
      fillSharedFeed(`other-${index}`)();
    }
    await Promise.resolve();
  }

  it("calls the listener of a watch that subscribed before there was a manager", () => {
    const watch = commGraphCloudFeedWatch("epic-1");
    const listener = vi.fn();
    watch.subscribe(listener);

    fillSharedFeed("epic-1");

    expect(listener).toHaveBeenCalled();
    expect(watch.getLog().events).toHaveLength(1);
  });

  it("tells every watch of a task of a manager made after them", () => {
    const first = commGraphCloudFeedWatch("epic-1");
    const second = commGraphCloudFeedWatch("epic-1");
    const firstListener = vi.fn();
    const secondListener = vi.fn();
    first.subscribe(firstListener);
    second.subscribe(secondListener);

    fillSharedFeed("epic-1");

    expect(firstListener).toHaveBeenCalled();
    expect(secondListener).toHaveBeenCalled();
    expect(first.getLog().events).toHaveLength(1);
    expect(second.getLog().events).toHaveLength(1);
  });

  it("still tells a watch of a new manager once another has unsubscribed", () => {
    const stays = commGraphCloudFeedWatch("epic-1");
    const listener = vi.fn();
    stays.subscribe(listener);
    const unsubscribe = commGraphCloudFeedWatch("epic-1").subscribe(vi.fn());

    unsubscribe();
    fillSharedFeed("epic-1");

    expect(listener).toHaveBeenCalled();
    expect(stays.getLog().events).toHaveLength(1);
  });

  it("reads the rows of a manager that was there before the watch", () => {
    fillSharedFeed("epic-1");

    const watch = commGraphCloudFeedWatch("epic-1");

    expect(watch.getLog().events).toHaveLength(1);
  });

  it("still reads the rows of an evicted manager", async () => {
    const release = fillSharedFeed("epic-1");
    const manager = getCommGraphCloudSubscriptionManager("epic-1");
    const watch = commGraphCloudFeedWatch("epic-1");

    release();
    await evictOlderFeeds();

    expect(manager.isDisposed()).toBe(true);
    expect(watch.getLog().events).toHaveLength(1);
  });

  it("keeps the rows of an evicted manager when it is subscribed again", async () => {
    const release = fillSharedFeed("epic-1");
    const manager = getCommGraphCloudSubscriptionManager("epic-1");
    const watch = commGraphCloudFeedWatch("epic-1");
    watch.subscribe(vi.fn())();

    release();
    await evictOlderFeeds();
    watch.subscribe(vi.fn());

    expect(manager.isDisposed()).toBe(true);
    expect(watch.getLog().events).toHaveLength(1);
  });

  it("keeps no manager alive", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const watched = getCommGraphCloudSubscriptionManager("epic-0");
    commGraphCloudFeedWatch("epic-0").subscribe(vi.fn());

    for (const index of [0, 1, 2, 3, 4]) {
      const epicId = `epic-${index}`;
      const claim = {};
      getCommGraphCloudSubscriptionManager(epicId);
      acquireCommGraphCloudSubscription(epicId, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(epicId, claim);
    }
    await Promise.resolve();

    expect(watched.isDisposed()).toBe(true);
  });

  function settledFeedOf(epicId: string): string | null {
    return settledCommGraphFeed(
      commGraphCloudFeedWatch(epicId).getLog().evidence,
    );
  }

  it("tells the directory to a feed that no surface reads", () => {
    fillSharedFeed("epic-1")();

    tellCommGraphCloudDirectory([personComputer("relay-a")]);

    fillSharedFeed("epic-1");
    expect(settledFeedOf("epic-1")).toBe("person");
  });

  it("tells the directory to a feed made afterwards", () => {
    tellCommGraphCloudDirectory([teamComputer("relay-a", "launch")]);

    fillSharedFeed("epic-1");

    expect(settledFeedOf("epic-1")).toBe("team:launch");
  });

  it("makes no manager for a task it watches", () => {
    const opened = vi.fn();
    commGraphCloudFeedWatch("epic-1").subscribe(vi.fn());

    acquireCommGraphCloudSubscription(
      "epic-1",
      {},
      (request) => {
        opened(request.hostId);
        return { close: () => undefined };
      },
      ["relay-a"],
    );

    expect(opened).not.toHaveBeenCalled();
  });
});
