import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  getCommGraphCloudSubscriptionManager,
  releaseCommGraphCloudSubscription,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { personComputer, relaysThrough } from "./listed-computers";

/** Makes the task's manager know its relays' feeds, so that it dials them. */
function tellRelayFeeds(epicId: string): void {
  getCommGraphCloudSubscriptionManager(epicId).reconcileRelays({
    ...relaysThrough([personComputer("relay-a"), personComputer("relay-b")]),
    hostIds: [],
  });
}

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

    tellRelayFeeds("epic-1");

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
});
