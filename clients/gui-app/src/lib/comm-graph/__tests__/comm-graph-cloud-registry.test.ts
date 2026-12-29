import { EMPTY_GRAPH_RESUME } from "@/lib/comm-graph/__tests__/cloud-page-ports";
import { acquirePagedCloudSubscription } from "@/lib/comm-graph/__tests__/cloud-registry-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  __resetCommGraphCloudRegistryForTests,
  getCommGraphCloudSubscriptionManager,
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
import { personComputer, relaysThrough } from "./listed-computers";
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

/** Makes the task's manager know its relays' feeds, so that it dials them. */
function tellRelayFeeds(task: CommGraphCloudTask): void {
  getCommGraphCloudSubscriptionManager(task).reconcileRelays({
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
    cleanup();
    __resetCommGraphCloudRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("balances fake transport opens and closes across cleanup and remount", async () => {
    const opened = vi.fn();
    const closed = vi.fn();
    const opener: CommGraphCloudSubscriptionOpener = (request) => {
      opened(request.hostId);
      return { close: closed };
    };
    const claim = {};

    tellRelayFeeds(taskOf("epic-1"));

    // React StrictMode's effect mount → cleanup → remount sequence. The same
    // stable claim is reacquired, and every physical transport is closed once.
    acquirePagedCloudSubscription(taskOf("epic-1"), claim, opener, ["relay-b"]);
    await waitFor(() =>
      expect(opened.mock.calls.length).toBeGreaterThan(
        closed.mock.calls.length,
      ),
    );
    releaseCommGraphCloudSubscription(taskOf("epic-1"), claim);
    acquirePagedCloudSubscription(taskOf("epic-1"), claim, opener, ["relay-b"]);
    await waitFor(() =>
      expect(opened.mock.calls.length).toBeGreaterThan(
        closed.mock.calls.length,
      ),
    );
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
      acquirePagedCloudSubscription(taskOf(epicId), claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(taskOf(epicId), claim);
    }

    // Releasing the fourth detached manager schedules epic-1 for eviction.
    // React may already have selected that retained instance during render,
    // then run the old tree's cleanup before the new tree's acquire effect.
    expect(getCommGraphCloudSubscriptionManager(taskOf("epic-1"))).toBe(
      retained,
    );
    acquirePagedCloudSubscription(taskOf("epic-1"), claims[0], opener, [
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
      acquirePagedCloudSubscription(taskOf(epicId), claim, opener, ["relay-a"]);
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
      act(() => useAuthStore.getState().setSignedOut());
    });

    it("disposes a closed task's manager", () => {
      const task = taskOf("epic-1");
      const manager = getCommGraphCloudSubscriptionManager(task);
      acquirePagedCloudSubscription(task, claim, opener, ["relay-a"]);
      releaseCommGraphCloudSubscription(task, claim);

      signIn("user-b");

      expect(manager.isDisposed()).toBe(true);
    });

    it("disposes an open task's manager and closes its transport at once", async () => {
      const task = taskOf("epic-1");
      const close = vi.fn();
      const manager = observeCommGraphCloudSubscription(task, {});
      tellRelayFeeds(task);
      acquirePagedCloudSubscription(task, claim, () => ({ close }), [
        "relay-a",
      ]);

      await waitFor(() =>
        expect(manager.getPublishedGraph().window).not.toBeNull(),
      );
      signIn("user-b");

      expect([manager.isDisposed(), close.mock.calls.length]).toEqual([
        true,
        1,
      ]);
    });

    /**
     * Two surfaces on A's task, its rows read through the newer one, then B
     * signs in and the newer surface goes before the older.
     */
    async function leaveOneByOne(afterTheNewer: () => void) {
      const streams: CommGraphCloudSubscriptionHandlers[] = [];
      const dial = vi.fn<CommGraphCloudSubscriptionOpener>((request) => {
        streams.push(request.handlers);
        return { close: vi.fn() };
      });
      const task = taskOf("epic-1");
      const older = {};
      const newer = {};
      tellRelayFeeds(task);
      acquirePagedCloudSubscription(task, older, dial, []);
      acquirePagedCloudSubscription(task, newer, dial, ["relay-a", "relay-b"]);
      await waitFor(() => expect(streams).toHaveLength(1));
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

    it("dials nothing again as A's surfaces leave and A's stream goes on", async () => {
      const dial = await leaveOneByOne(() => undefined);

      expect(dial).toHaveBeenCalledTimes(1);
    });

    it("leaves a row open that A's stream deletes late", async () => {
      const rowKey = commGraphRowKey(normalizeCloudEvent(row(1)));

      await leaveOneByOne(() =>
        useCommGraphRowOpenStore.getState().setRowOpen("epic-1", rowKey, true),
      );

      expect(
        useCommGraphRowOpenStore.getState().openRowKeysByEpicId["epic-1"],
      ).toEqual(new Set([rowKey]));
    });

    it("dials nothing for a view that turns up late with A's task, and keeps B's manager", () => {
      const taskOfA = taskOf("epic-1");
      signIn("user-b");
      const taskOfB = taskOf("epic-1");
      const managerOfB = getCommGraphCloudSubscriptionManager(taskOfB);
      tellRelayFeeds(taskOfB);
      acquirePagedCloudSubscription(taskOfB, {}, opener, ["relay-a"]);
      const dial = vi.fn(opener);

      observeCommGraphCloudSubscription(taskOfA, claim);
      acquirePagedCloudSubscription(taskOfA, claim, dial, ["relay-a"]);

      expect({
        dials: dial.mock.calls.length,
        kept: getCommGraphCloudSubscriptionManager(taskOfB) === managerOfB,
        disposed: managerOfB.isDisposed(),
      }).toEqual({ dials: 0, kept: true, disposed: false });
    });

    it("gives A a manager that reads from the start after signing out and in, which the old view's end leaves alone", async () => {
      const readFrom: (number | null)[] = [];
      const dial: CommGraphCloudSubscriptionOpener = (request) => {
        readFrom.push(request.readSinceCursor()?.ingestVersion ?? null);
        readTwoRows(request.handlers);
        return { close: vi.fn() };
      };
      const observer = {};
      const before = taskOf("epic-1");
      const old = observeCommGraphCloudSubscription(before, observer);
      tellRelayFeeds(before);
      acquirePagedCloudSubscription(before, claim, dial, ["relay-a"]);
      await waitFor(() => expect(readFrom).toHaveLength(1));

      act(() => useAuthStore.getState().setSignedOut());
      signIn("user-a");
      const after = taskOf("epic-1");
      const manager = observeCommGraphCloudSubscription(after, observer);
      tellRelayFeeds(after);
      acquirePagedCloudSubscription(after, claim, dial, ["relay-a"]);
      releaseCommGraphCloudSubscription(before, claim);
      releaseCommGraphCloudObserver(before, observer);
      await waitFor(() => expect(readFrom).toHaveLength(2));

      expect({
        another: manager !== old,
        readFrom,
        attached: manager.isAttached(),
        disposed: manager.isDisposed(),
      }).toEqual({
        another: true,
        readFrom: [
          EMPTY_GRAPH_RESUME.ingestVersion,
          EMPTY_GRAPH_RESUME.ingestVersion,
        ],
        attached: true,
        disposed: false,
      });
    });

    it("keeps the manager and its one dial through a renewal of A's sign-in", async () => {
      const dial = vi.fn(opener);
      const task = taskOf("epic-1");
      const manager = getCommGraphCloudSubscriptionManager(task);
      tellRelayFeeds(task);
      acquirePagedCloudSubscription(task, claim, dial, ["relay-a"]);

      await waitFor(() => expect(dial).toHaveBeenCalledTimes(1));
      act(() => useAuthStore.getState().setSigningIn("device"));
      signIn("user-a");
      await waitFor(() =>
        expect(manager.getPublishedGraph().window).not.toBeNull(),
      );

      expect({
        kept:
          getCommGraphCloudSubscriptionManager(taskOf("epic-1")) === manager,
        disposed: manager.isDisposed(),
        dials: dial.mock.calls.length,
      }).toEqual({ kept: true, disposed: false, dials: 1 });
    });
  });
});
