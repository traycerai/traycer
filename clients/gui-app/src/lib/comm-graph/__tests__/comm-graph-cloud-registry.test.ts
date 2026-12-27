import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  getCommGraphCloudSubscriptionManager,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  releaseCommGraphCloudSubscription,
  type CommGraphCloudSubscriptionClaim,
  type CommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useAuthStore } from "@/stores/auth/auth-store";

/** A task as it is read with nobody signed in. */
function taskOf(epicId: string): CommGraphCloudTask {
  return { accountId: null, epicId };
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "U", email: `${userId}@example.com` },
      { userId, username: "U" },
      [],
    );
}

const TASK_OF_A: CommGraphCloudTask = { accountId: "user-a", epicId: "epic-1" };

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

    getCommGraphCloudSubscriptionManager(taskOf("epic-1"));

    // React StrictMode's effect mount → cleanup → remount sequence. The same
    // stable claim is reacquired, and every physical transport is closed once.
    acquireCommGraphCloudSubscription(taskOf("epic-1"), claim, opener, [
      "relay-b",
    ]);
    releaseCommGraphCloudSubscription(taskOf("epic-1"), claim);
    acquireCommGraphCloudSubscription(taskOf("epic-1"), claim, opener, [
      "relay-b",
    ]);
    releaseCommGraphCloudSubscription(taskOf("epic-1"), claim);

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
    const retained = getCommGraphCloudSubscriptionManager(taskOf("epic-1"));

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudSubscriptionManager(taskOf(epicId));
      acquireCommGraphCloudSubscription(taskOf(epicId), claim, opener, [
        "relay-a",
      ]);
      releaseCommGraphCloudSubscription(taskOf(epicId), claim);
    }

    // Releasing the fourth detached manager schedules epic-1 for eviction.
    // React may already have selected that retained instance during render,
    // then run the old tree's cleanup before the new tree's acquire effect.
    expect(getCommGraphCloudSubscriptionManager(taskOf("epic-1"))).toBe(
      retained,
    );
    acquireCommGraphCloudSubscription(taskOf("epic-1"), claims[0], opener, [
      "relay-a",
    ]);
    await Promise.resolve();

    expect(retained.isDisposed()).toBe(false);
    expect(getCommGraphCloudSubscriptionManager(taskOf("epic-1"))).toBe(
      retained,
    );
  });

  it("evicts an over-limit detached manager without an intervening acquire", async () => {
    const opener: CommGraphCloudSubscriptionOpener = () => ({
      close: vi.fn(),
    });
    const claims = Array.from({ length: 4 }, () => ({}));
    const evicted = getCommGraphCloudSubscriptionManager(taskOf("epic-1"));

    for (const [index, claim] of claims.entries()) {
      const epicId = `epic-${index + 1}`;
      getCommGraphCloudSubscriptionManager(taskOf(epicId));
      acquireCommGraphCloudSubscription(taskOf(epicId), claim, opener, [
        "relay-a",
      ]);
      releaseCommGraphCloudSubscription(taskOf(epicId), claim);
    }
    await Promise.resolve();

    expect(evicted.isDisposed()).toBe(true);
    expect(getCommGraphCloudSubscriptionManager(taskOf("epic-1"))).not.toBe(
      evicted,
    );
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
      useAuthStore.getState().setSignedOut();
    });

    it("disposes a closed task's manager", () => {
      const manager = getCommGraphCloudSubscriptionManager(TASK_OF_A);
      acquireCommGraphCloudSubscription(TASK_OF_A, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(TASK_OF_A, claim);

      signIn("user-b");

      expect(manager.isDisposed()).toBe(true);
    });

    it("keeps a manager that is still observed until its observer is released", () => {
      const observer = {};
      const manager = observeCommGraphCloudSubscription(TASK_OF_A, observer);
      acquireCommGraphCloudSubscription(TASK_OF_A, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(TASK_OF_A, claim);

      signIn("user-b");
      const whileObserved = manager.isDisposed();
      releaseCommGraphCloudObserver(TASK_OF_A, observer);

      expect([whileObserved, manager.isDisposed()]).toEqual([false, true]);
    });

    /** Two surfaces on A's task, its stream opened through the newer one. */
    function claimTwiceThroughNewer(
      dial: CommGraphCloudSubscriptionOpener,
    ): CommGraphCloudSubscriptionClaim {
      const newer = {};
      getCommGraphCloudSubscriptionManager(TASK_OF_A);
      acquireCommGraphCloudSubscription(TASK_OF_A, {}, dial, []);
      acquireCommGraphCloudSubscription(TASK_OF_A, newer, dial, ["relay-a"]);
      return newer;
    }

    it("dials again through the other claim while the account is the same", () => {
      const dial = vi.fn(opener);
      const newer = claimTwiceThroughNewer(dial);

      releaseCommGraphCloudSubscription(TASK_OF_A, newer);

      expect(dial).toHaveBeenCalledTimes(2);
    });

    it("dials nothing again as one of two claims is released", () => {
      const dial = vi.fn(opener);
      const newer = claimTwiceThroughNewer(dial);

      signIn("user-b");
      releaseCommGraphCloudSubscription(TASK_OF_A, newer);

      expect(dial).toHaveBeenCalledTimes(1);
    });

    it("disposes a claimed manager as its claim is released", () => {
      const manager = getCommGraphCloudSubscriptionManager(TASK_OF_A);
      acquireCommGraphCloudSubscription(TASK_OF_A, claim, opener, ["relay-a"]);

      signIn("user-b");
      const whileClaimed = manager.isDisposed();
      releaseCommGraphCloudSubscription(TASK_OF_A, claim);

      expect([whileClaimed, manager.isDisposed()]).toEqual([false, true]);
    });
  });
});
